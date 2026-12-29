import Foundation
import GradeCore
import XCTest
import os

private final class TestWorker: URLProtocol, @unchecked Sendable {
    struct Reply: Sendable {
        let path: String
        let data: Data
        let status: Int
        let beforeReply: (@Sendable () async -> Void)?
    }

    struct Script: Sendable {
        var pending: [Reply] = []
        var paths: [String] = []
    }

    static let scripts = OSAllocatedUnfairLock(initialState: [String: Script]())

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let url = request.url!
        let path = String(url.path.dropFirst("/api/".count))
        let reply = Self.scripts.withLock { scripts -> Reply? in
            let host = url.host!
            scripts[host]?.paths.append(path)
            guard scripts[host]?.pending.first?.path == path else { return nil }
            return scripts[host]?.pending.removeFirst()
        }
        guard let reply else {
            XCTFail("Unexpected Worker request: \(path)")
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        if let check = reply.beforeReply {
            Task { @Sendable [self, reply, url] in
                await check()
                respond(reply, url: url)
            }
        } else {
            respond(reply, url: url)
        }
    }

    private func respond(_ reply: Reply, url: URL) {
        let path = reply.path
        var headers = ["Content-Type": "application/json"]
        if path == "auth/login" || path == "auth/invite/accept" {
            headers["Set-Cookie"] = "__Host-gradeviewer-hosted=fixture; Path=/; Secure; HttpOnly"
        }
        let response = HTTPURLResponse(url: url, statusCode: reply.status, httpVersion: nil, headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: reply.data)
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor
private struct Fixture {
    let host = UUID().uuidString.lowercased() + ".invalid"
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let user = HostedUser(id: "u_test", email: "member@example.invalid", role: .member, features: .memberDefault)
    let session: URLSession
    let store: GradeViewerStore
    var repo: LocalRepository { store.repository }
    var sync: SyncCoordinator { store.sync }
    var uid: String { user.id }
    var paths: [String] { TestWorker.scripts.withLock { $0[host]!.paths } }
    var status: HostedStatus {
        HostedStatus(authenticated: true, connected: true, schoologyConnected: true, user: user, account: "sample")
    }

    init() {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [TestWorker.self]
        config.httpCookieStorage = nil
        config.urlCache = nil
        session = URLSession(configuration: config)
        let api = HostedAPIClient(baseURL: URL(string: "https://" + host)!, tokenStore: InMemorySessionStore(), session: session)
        store = GradeViewerStore(api: api, repository: LocalRepository(rootDirectory: root))
        TestWorker.scripts.withLock { [host] in $0[host] = .init() }
    }

    func close() {
        session.invalidateAndCancel()
        let script = TestWorker.scripts.withLock { $0.removeValue(forKey: host) }
        XCTAssertEqual(script?.pending.map(\.path), [])
        if FileManager.default.fileExists(atPath: root.path) {
            XCTAssertNoThrow(try FileManager.default.removeItem(at: root))
        }
    }

    func reply(_ path: String, _ value: some Encodable, status: Int = 200,
               beforeReply: (@Sendable () async -> Void)? = nil) throws {
        let data = try JSONEncoder().encode(value)
        let reply = TestWorker.Reply(path: path, data: data, status: status, beforeReply: beforeReply)
        TestWorker.scripts.withLock { $0[host]!.pending.append(reply) }
    }

    func signIn(invite: Bool = false, connected: Bool = false) throws {
        try reply(invite ? "auth/invite/accept" : "auth/login", VerifyCodeResponse(user: user, sessionExpires: 4e12))
        var current = status
        current.schoologyConnected = connected
        current.connected = connected
        try reply("refresh/start", RefreshStart(status: current))
    }

    func login() async throws {
        try signIn()
        await store.login(email: user.email, password: "fixture password")
        XCTAssertEqual(store.user, user)
        XCTAssertNil(store.authError)
    }

    func scan(_ input: SectionPayload, id: String, reuse: Bool = false, lostCommit: Bool = false) async throws -> SavedState {
        let previous = try await repo.loadActive(userId: uid)
        let start = SnapshotStart(scan: id, account: "sample", revision: "before")
        try reply("refresh/start", RefreshStart(status: status, schoology: .ok(value: start, generation: nil)))
        let sections = ScanPage(data: ["section": .array([.object(input.section)])], next: false)
        let grades = ScanPage(data: input.grades, next: false)
        try reply("scan/roots", ScanRootsResponse(sections: sections, grades: .ok(value: grades, generation: nil)))
        if reuse {
            try reply("scan/reuse", OkResponse())
        } else {
            let rows: [JSONRow] = [
                input.section, ["assignment": .array(input.items.map(JSONValue.object))],
                ["grading_category": .array(input.categories.map(JSONValue.object))],
                ["grading_period": .array(input.periods.map(JSONValue.object))],
            ]
            let results = rows.map { ApiResult.ok(value: ScanPage(data: $0, next: false), generation: nil) }
            try reply("scan/read-batch", ["results": results])
        }
        if lostCommit {
            try reply("scan/commit", JSONRow())
        } else {
            try reply("scan/commit", ScanCommitResponse(ok: true))
        }
        let (refresh, generation) = try await sync.beginRefresh(userId: uid, previous: previous)
        return try await sync.readSnapshotWithCooldown(userId: uid, previous: previous, status: refresh.status,
            initial: refresh.schoology, expectedGeneration: generation).state
    }

    func waitForPersistence() async throws {
        let expected = store.saved.scenarios
        for _ in 0..<200 {
            if try await repo.loadActive(userId: uid).scenarios == expected { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTFail("Scenario changes did not reach local storage")
    }
}

@MainActor
final class StoreAndSyncTests: XCTestCase {
    func testScanCachesAndReusesMetadata() async throws {
        let f = Fixture()
        defer { f.close() }
        let example = try Golden.load().schoology[0]
        let first = try await f.scan(example.input, id: "first")
        XCTAssertEqual(Set(first.courses.map(\.id)), Set(example.courses.map(\.id)))
        for expected in example.courses {
            let actual = try XCTUnwrap(first.courses.first { $0.id == expected.id })
            XCTAssertEqual(actual.grade, expected.grade)
            XCTAssertEqual(actual.assignments, expected.assignments)
            XCTAssertEqual(actual.fields["user_id"], "sample")
        }
        let cache = try await f.repo.loadMetadata(userId: f.uid)
        XCTAssertEqual(cache?["100"]?.payload.items, example.input.items)
        XCTAssertFalse(try XCTUnwrap(cache?["100"]?.fingerprint).isEmpty)
        let second = try await f.scan(example.input, id: "second", reuse: true)
        XCTAssertEqual(second.metadata, cache)
        XCTAssertEqual(second.courses.map(\.history), first.courses.map(\.history))
        XCTAssertEqual(f.paths, ["refresh/start", "scan/roots", "scan/read-batch", "scan/commit",
                                 "refresh/start", "scan/roots", "scan/reuse", "scan/commit"])
    }

    func testRolloverArchivesMissingCourseAndMigratesAliases() async throws {
        let f = Fixture()
        defer { f.close() }
        let g = try Golden.load()
        var old = g.engine.courses[0]
        let current = old.assignments[0].id
        let legacy = old.id + ":legacy"
        old.assignments[0].id = legacy
        old.assignments[0].fields["matched_item_alias"] = old.assignments[0].fields["matched_item"]
        old.assignments[0].fields["matched_item"] = "assignment:legacy"
        old.removed = [legacy, current]
        old.order = 7
        let archived = Course(source: g.schoology[1].courses[0])
        let scenario = Scenario(scores: [legacy: 12], possiblePoints: [legacy: 15], ignored: [legacy, current])
        try await f.repo.save(.init(account: g.account, courses: [old, archived], scenarios: [old.id: scenario]), userId: f.uid)
        let result = try await f.scan(g.schoology[0].input, id: "rollover")
        XCTAssertEqual(result.archivedSchoology?.map(\.id), [archived.id])
        XCTAssertEqual(result.archivedSchoology?.first?.assignments, archived.assignments)
        let active = try XCTUnwrap(result.courses.first { $0.id == old.id })
        XCTAssertEqual(active.order, 7)
        XCTAssertEqual(active.removed, [current])
        XCTAssertEqual(result.scenarios[old.id], Scenario(scores: [current: 12], possiblePoints: [current: 15], ignored: [current]))
    }

    func testLostCommitRecoveryIsIdempotent() async throws {
        let f = Fixture()
        defer { f.close() }
        do {
            _ = try await f.scan(Golden.load().schoology[0].input, id: "lost", lostCommit: true)
            XCTFail("Malformed commit response accepted")
        } catch let error as RequestError {
            XCTAssertEqual(error.code, "invalidResponse")
        }
        let pending = try await f.repo.loadPending(userId: f.uid)
        XCTAssertEqual(pending?.scan, "lost")
        let before = try await f.repo.loadActive(userId: f.uid)
        XCTAssertTrue(before.courses.isEmpty)
        var status = f.status
        status.committedScan = "lost"
        let recovered = try await f.sync.recoverPendingIfCommitted(userId: f.uid, status: status)
        let saved = try await f.repo.load(userId: f.uid)
        XCTAssertEqual(saved, recovered)
        XCTAssertFalse(saved.courses.isEmpty)
        XCTAssertNotNil(saved.metadata?["100"])
        let second = try await f.sync.recoverPendingIfCommitted(userId: f.uid, status: status)
        XCTAssertNil(second)
        XCTAssertEqual(f.paths.filter { $0 == "scan/commit" }.count, 1)
    }

    func testRateLimitSchedulesOnlyOnePersistedRetry() async throws {
        let f = Fixture()
        defer { f.close() }
        let failure: JSONRow = ["error": "rateLimited", "retryAfter": 1]
        try f.signIn(connected: true)
        try f.reply("scan/start", failure, status: 429)
        await f.store.login(email: f.user.email, password: "fixture password")
        XCTAssertEqual(f.paths, ["auth/login", "refresh/start", "scan/start"])
        let repo = LocalRepository(rootDirectory: f.root)
        let waiting = try await repo.loadRefreshRetry(userId: f.uid)
        XCTAssertEqual(waiting?.phase, .waiting)
        XCTAssertEqual(f.store.refreshRetry, waiting)
        let due = try XCTUnwrap(f.store.cooldownUntil)
        XCTAssertGreaterThan(due.timeIntervalSinceNow, 0)
        try f.reply("refresh/start", RefreshStart(status: f.status)) { [uid = f.uid] in
            XCTAssertGreaterThanOrEqual(Date(), due.addingTimeInterval(-0.01))
            let attempted = try? await repo.loadRefreshRetry(userId: uid)
            XCTAssertEqual(attempted?.phase, .attempted)
        }
        try f.reply("scan/start", failure, status: 429)
        let deadline = ContinuousClock.now + .seconds(10)
        while f.store.refreshRetry?.phase != .failed && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(25))
        }
        let failed = try await repo.loadRefreshRetry(userId: f.uid)
        XCTAssertEqual(failed?.phase, .failed)
        XCTAssertEqual(f.store.refreshRetry, failed)
        let again = try await repo.markRetryAttempted(userId: f.uid, account: "sample")
        XCTAssertFalse(again)
        XCTAssertEqual(f.paths.filter { $0 == "scan/start" }.count, 2)
    }

    func testPortalRefreshAndDisconnectAreProviderScoped() async throws {
        let f = Fixture()
        defer { f.close() }
        let g = try Golden.load()
        var state = try await f.repo.save(.init(account: g.account, courses: g.engine.courses), userId: f.uid)
        let providers: [(PortalProvider, Golden.Portal)] = [(.campus, g.campus), (.carmen, g.canvas[0])]
        for (provider, example) in providers {
            try f.reply(provider.rawValue + "/snapshot", PortalSnapshot(account: g.account, courses: example.courses))
            let connected = PortalStatus(connected: true, needsReconnect: false, selected: example.selected ?? [])
            state = try await f.sync.refreshPortal(userId: f.uid, previous: state, status: connected, provider: provider)
            let rows = state.courses.filter { $0.fields["provider"] == provider.rawValue }
            XCTAssertEqual(Set(rows.map(\.id)), Set(example.courses.map(\.id)))
            state.scenarios[try XCTUnwrap(rows.first).id] = Scenario(scores: ["a": 1])
        }
        XCTAssertEqual(state.campusSelected, g.campus.selected)
        try await f.repo.save(state, userId: f.uid)
        for (provider, _) in providers {
            let reconnect = PortalStatus(connected: false, needsReconnect: true)
            let retained = try await f.sync.refreshPortal(userId: f.uid, previous: state, status: reconnect, provider: provider)
            XCTAssertEqual(retained, state)
            let disconnected = PortalStatus(connected: false, needsReconnect: false)
            let expected = state.courses.filter { $0.fields["provider"] != provider.rawValue }
            state = try await f.sync.refreshPortal(userId: f.uid, previous: state, status: disconnected, provider: provider)
            XCTAssertEqual(state.courses, expected)
            XCTAssertNil(state.campusSelected)
            XCTAssertFalse(state.scenarios.keys.contains { $0.hasPrefix(provider.rawValue + ":") })
            XCTAssertEqual(state.scenarios.count, provider == .campus ? 1 : 0)
        }
        XCTAssertEqual(f.paths, ["campus/snapshot", "carmen/snapshot"])
    }

    func testPasswordLoginAndLogoutLockLocalAccess() async throws {
        let f = Fixture()
        defer { f.close() }
        try await f.login()
        let signedIn = await f.store.api.hasSessionToken()
        XCTAssertTrue(signedIn)
        let receipt = try await f.repo.loadAccessReceipt(userId: f.uid)
        XCTAssertEqual(receipt?.locked, false)
        try f.reply("auth/logout", OkResponse())
        try f.reply("status", HostedStatus(authenticated: false, connected: false))
        try await f.store.logout()
        let signedOut = await f.store.api.hasSessionToken()
        XCTAssertFalse(signedOut)
        let locked = try await f.repo.loadAccessReceipt(userId: f.uid)
        XCTAssertEqual(locked?.locked, true)
        XCTAssertNil(f.store.user)
        XCTAssertEqual(f.store.phase, .signedOut)
        XCTAssertEqual(f.store.saved, .empty())
    }

    func testFragmentInviteInspectionAndAcceptance() async throws {
        let f = Fixture()
        defer { f.close() }
        let invite = InviteInspectResponse(email: f.user.email, expiresAt: 4e12, mode: .activate)
        try f.reply("auth/invite/inspect", invite)
        f.store.handleIncomingURL(try XCTUnwrap(URL(string: "https://example.invalid/#invite=synthetic-invite-123456789")))
        for _ in 0..<200 where f.store.inviteInfo == nil && f.store.inviteError == nil {
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTAssertEqual(f.store.inviteInfo, invite)
        try f.signIn(invite: true)
        await f.store.acceptInvite(password: "fixture password")
        XCTAssertEqual(f.store.user, f.user)
        XCTAssertNil(f.store.pendingInviteToken)
        XCTAssertNil(f.store.inviteInfo)
        XCTAssertEqual(f.paths, ["auth/invite/inspect", "auth/invite/accept", "refresh/start"])
    }

    func testWhatIfEditsProjectAndPersistWithoutHTTP() async throws {
        let f = Fixture()
        defer { f.close() }
        let g = try Golden.load()
        try await f.repo.save(.init(account: g.account, courses: g.engine.courses), userId: f.uid)
        try f.signIn(connected: true)
        try f.reply("scan/start", ["error": "providerUnavailable"], status: 503)
        await f.store.login(email: f.user.email, password: "fixture password")
        let requests = f.paths
        let store = f.store
        let c = try XCTUnwrap(store.saved.courses.first { $0.id == g.engine.id })
        XCTAssertFalse(store.projection(for: c).hasChanges)
        store.setWhatIfScore(courseID: c.id, assignmentID: c.assignments[0].id, earned: 6, possible: 20)
        let edited = try XCTUnwrap(store.projection(for: c).periodProjection)
        XCTAssertLessThan(edited.percent, try XCTUnwrap(c.grade.percent))
        try await f.waitForPersistence()
        store.toggleWhatIfIgnored(courseID: c.id, assignmentID: c.assignments[1].id)
        let ignored = store.projection(for: c)
        XCTAssertNotEqual(ignored.periodProjection, edited)
        XCTAssertEqual(try XCTUnwrap(ignored.overallProjection?.percent), g.engine.projection.overallProjection.percent, accuracy: 1e-10)
        try await f.waitForPersistence()
        store.addWhatIfAssignment(courseID: c.id, title: " Practice ", categoryID: c.assignments[0].categoryID,
                                  earned: 0, possible: 20)
        let added = try XCTUnwrap(store.scenario(for: c.id).added.first)
        XCTAssertEqual(added.title, "Practice")
        XCTAssertNotEqual(store.projection(for: c).periodProjection, ignored.periodProjection)
        try await f.waitForPersistence()
        store.removeWhatIfAssignment(courseID: c.id, assignmentID: added.id)
        XCTAssertEqual(store.projection(for: c), ignored)
        try await f.waitForPersistence()
        store.resetWhatIf(for: c)
        XCTAssertFalse(store.projection(for: c).hasChanges)
        XCTAssertFalse(store.hasAnyWhatIfChanges)
        try await f.waitForPersistence()
        XCTAssertEqual(f.paths, requests)
    }

    func testFriendFeatureGatesAndFilteredImportThenClear() async throws {
        let f = Fixture()
        defer { f.close() }
        try await f.login()
        XCTAssertFalse(f.store.features.carmen)
        XCTAssertFalse(f.store.features.osuGpa)
        XCTAssertFalse(f.store.features.admin)
        let before = f.paths
        await f.store.loadAdminOverview()
        await f.store.setPrimaryLms(.carmen)
        XCTAssertEqual(f.paths, before)
        XCTAssertEqual(f.store.activeGpaPolicy, .dublin)
        XCTAssertFalse(f.store.canSwitchPrimaryLms)

        let g = try Golden.load()
        let carmen = Course(source: g.canvas[0].courses[0])
        var input = try XCTUnwrap(g.payload.local?.saved)
        input.primaryLms = .carmen
        input.courses.append(carmen)
        input.scenarios[carmen.id] = Scenario(scores: ["a": 1])
        input.carmenGpa = GpaSettings()
        input.gpa = GpaSettings(weighting: .credits)
        let payload = MigrationPayload(exportedAt: g.now, local: .init(saved: input, appearance: .init(theme: "dark", gradeOrder: "letter")),
                                       credentials: .init(carmen: .init(portal: "https://example.invalid", selected: [], jar: [:])))
        let raw = try encryptMigrationBackup(payload, passphrase: "fixture ☀")
        try f.reply("status", f.status)
        _ = try await f.store.importGvpack(rawText: raw, passphrase: "fixture ☀")
        XCTAssertEqual(f.paths, before + ["status"])
        XCTAssertEqual(f.store.saved.courses, g.payload.local?.saved?.courses)
        XCTAssertFalse(try XCTUnwrap(f.store.saved.courses.first).history.isEmpty)
        XCTAssertEqual(f.store.saved.scenarios, g.payload.local?.saved?.scenarios)
        XCTAssertEqual(f.store.saved.primaryLms, .schoology)
        XCTAssertEqual(f.store.saved.gpa, input.gpa)
        XCTAssertNil(f.store.saved.carmenGpa)
        XCTAssertEqual(f.store.activeGpaPolicy, .dublin)
        XCTAssertFalse(f.store.canSwitchPrimaryLms)
        XCTAssertEqual(f.store.appearance.theme, .dark)
        XCTAssertEqual(f.store.appearance.gradeOrder, .letter)
        let appearance = try await f.repo.loadAppearance(userId: f.uid)
        XCTAssertEqual(appearance, f.store.appearance)
        let restored = try await f.repo.load(userId: f.uid)
        XCTAssertEqual(restored, f.store.saved)

        _ = try await f.repo.planRetry(userId: f.uid, account: g.account, retryAfter: 60)
        try f.reply("account/clear-data", ClearDataResponse(resetId: "reset"))
        try f.reply("status", f.status)
        try await f.store.clearAllUserData()
        XCTAssertEqual(f.store.saved, .empty())
        let cleared = try await f.repo.load(userId: f.uid)
        let retry = try await f.repo.loadRefreshRetry(userId: f.uid)
        let receipt = try await f.repo.loadAccessReceipt(userId: f.uid)
        XCTAssertEqual(cleared, .empty())
        XCTAssertNil(retry)
        XCTAssertNil(receipt)
        XCTAssertNil(f.store.refreshRetry)
        XCTAssertNil(f.store.cooldownUntil)
    }
}
