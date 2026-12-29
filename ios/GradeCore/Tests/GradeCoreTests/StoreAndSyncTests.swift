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
        var visibility: [JSONRow] = []
        var workspacePosts: [JSONRow] = []
        var workspaceUsers: [String] = []
    }

    static let scripts = OSAllocatedUnfairLock(initialState: [String: Script]())

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    private let stopped = OSAllocatedUnfairLock(initialState: false)
    override func stopLoading() { stopped.withLock { $0 = true } }

    override func startLoading() {
        let url = request.url!
        let path = String(url.path.dropFirst("/api/".count))
        let reply = Self.scripts.withLock { scripts -> Reply? in
            let host = url.host!
            scripts[host]?.paths.append(path)
            if path == "course-visibility" || path == "workspace" {
                var data = request.httpBody ?? Data()
                if let stream = request.httpBodyStream {
                    stream.open()
                    defer { stream.close() }
                    var bytes = [UInt8](repeating: 0, count: 4096)
                    while stream.hasBytesAvailable {
                        let n = stream.read(&bytes, maxLength: bytes.count)
                        guard n > 0 else { break }
                        data.append(contentsOf: bytes.prefix(n))
                    }
                }
                if path == "course-visibility" {
                    scripts[host]?.visibility.append((try? JSONDecoder().decode(JSONRow.self, from: data)) ?? [:])
                } else {
                    if let userHeader = request.value(forHTTPHeaderField: "X-Workspace-User") {
                        scripts[host]?.workspaceUsers.append(userHeader)
                    }
                    if request.httpMethod == "POST" {
                        scripts[host]?.workspacePosts.append((try? JSONDecoder().decode(JSONRow.self, from: data)) ?? [:])
                    }
                }
            }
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
        guard !stopped.withLock({ $0 }) else { return }
        if reply.status == 0 {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        let path = reply.path
        var headers = ["Content-Type": "application/json"]
        if path == "auth/login" || path == "auth/set-password" {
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

    init(tokens: any SessionTokenStoring = InMemorySessionStore()) {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [TestWorker.self]
        config.httpCookieStorage = nil
        config.urlCache = nil
        session = URLSession(configuration: config)
        let api = HostedAPIClient(baseURL: URL(string: "https://" + host)!, tokenStore: tokens, session: session)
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

    func signIn(setPassword: Bool = false, connected: Bool = false) throws {
        try reply(setPassword ? "auth/set-password" : "auth/login", VerifyCodeResponse(user: user, sessionExpires: 4e12))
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

    func waitForRequest(_ path: String, count: Int = 1) async throws {
        for _ in 0..<200 {
            if paths.filter({ $0 == path }).count >= count { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTFail("Request did not start")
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

private final class FailingDeletionStore: SessionTokenStoring {
    let tokens = InMemorySessionStore()
    func loadToken(for origin: String) -> String? { tokens.loadToken(for: origin) }
    func saveToken(_ token: String, for origin: String) { tokens.saveToken(token, for: origin) }
    func deleteToken(for origin: String) throws { throw RepositoryError.storageFailed }
}

private actor ReplyGate {
    var released = false
    func wait() async {
        while !released { try? await Task.sleep(for: .milliseconds(5)) }
    }
    func release() { released = true }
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

    func testCheckEmailStepsAndInviteRequired() async throws {
        let f = Fixture()
        defer { f.close() }
        let setupReply = CheckEmailResponse(email: f.user.email, step: .setPassword, mode: .setup)
        let passwordReply = CheckEmailResponse(email: f.user.email, step: .password)
        let resetReply = CheckEmailResponse(email: f.user.email, step: .setPassword, mode: .reset)
        try f.reply("auth/check-email", setupReply)
        try f.reply("auth/check-email", passwordReply)
        try f.reply("auth/check-email", resetReply)
        try f.reply("auth/check-email", ["error": "inviteRequired"], status: 403)

        let setup = try await f.store.checkEmail("  \(f.user.email)  ")
        XCTAssertEqual(setup, setupReply)
        XCTAssertNil(f.store.authError)

        let password = try await f.store.checkEmail(f.user.email)
        XCTAssertEqual(password, passwordReply)

        let reset = try await f.store.checkEmail(f.user.email)
        XCTAssertEqual(reset, resetReply)

        do {
            _ = try await f.store.checkEmail("stranger@example.invalid")
            XCTFail("Expected inviteRequired error")
        } catch let error as RequestError {
            XCTAssertEqual(error.code, "inviteRequired")
            XCTAssertEqual(error.status, 403)
        }
        XCTAssertEqual(f.store.authError, errorMessage(RequestError(code: "inviteRequired")))
        XCTAssertEqual(f.paths, ["auth/check-email", "auth/check-email", "auth/check-email", "auth/check-email"])
    }

    func testSetPasswordSuccessAndAlreadySet() async throws {
        let f = Fixture()
        defer { f.close() }
        try f.reply("auth/set-password", ["error": "passwordAlreadySet"], status: 409)
        do {
            try await f.store.setPassword(email: f.user.email, password: "fixture password")
            XCTFail("Expected passwordAlreadySet error")
        } catch let error as RequestError {
            XCTAssertEqual(error.code, "passwordAlreadySet")
            XCTAssertEqual(error.status, 409)
        }
        let hasTokenBefore = await f.store.api.hasSessionToken()
        XCTAssertFalse(hasTokenBefore)
        XCTAssertEqual(f.store.authError, errorMessage(RequestError(code: "passwordAlreadySet")))

        try f.signIn(setPassword: true)
        try await f.store.setPassword(email: f.user.email, password: "fixture password")
        XCTAssertEqual(f.store.user, f.user)
        XCTAssertNil(f.store.authError)
        let hasTokenAfter = await f.store.api.hasSessionToken()
        XCTAssertTrue(hasTokenAfter)
        XCTAssertEqual(f.paths, ["auth/set-password", "auth/set-password", "refresh/start"])
    }

    func testAdminInviteAndAllowPasswordReset() async throws {
        let f = Fixture()
        defer { f.close() }
        var owner = f.user
        owner.role = .owner
        owner.features = .ownerDefault
        var remote = f.status
        remote.user = owner
        remote.schoologyConnected = false
        try f.reply("auth/login", VerifyCodeResponse(user: owner, sessionExpires: 4e12))
        try f.reply("refresh/start", RefreshStart(status: remote))
        await f.store.login(email: owner.email, password: "fixture password")

        let pendingMember = AdminUserSummary(
            id: "u_friend",
            email: "friend@example.invalid",
            role: .member,
            approved: true,
            features: .memberDefault,
            createdAt: 1000,
            hasPassword: false,
            passwordResetAllowed: false
        )
        var resetMember = pendingMember
        resetMember.hasPassword = true
        resetMember.passwordResetAllowed = true
        let overview = AdminOverview(
            deployment: .init(host: f.host, emailDelivery: .unconfigured, originLocked: true),
            maxUsers: 20,
            approvedCount: 2,
            activeConnections: .init(),
            browser: .init(month: "2026-12", usedMs: 0, limitMs: 600_000, activeSessions: 0, maxConcurrent: 3, recoveries: 0, interactiveLogins: 0),
            users: [pendingMember]
        )
        var updatedOverview = overview
        updatedOverview.users = [resetMember]

        try f.reply("admin/users/invite", AdminUserResponse(user: pendingMember))
        try f.reply("admin/overview", overview)
        let invited = try await f.store.inviteUser(email: pendingMember.email, features: .memberDefault)
        XCTAssertEqual(invited, pendingMember)
        XCTAssertEqual(
            f.store.adminNotice,
            "Approved \(pendingMember.email). Share your GradeViewer link — they’ll pick a password when they sign in."
        )
        XCTAssertEqual(f.store.adminOverview, overview)

        try f.reply("admin/users/allow-reset", AdminUserResponse(user: resetMember))
        try f.reply("admin/overview", updatedOverview)
        let updated = try await f.store.allowPasswordReset(userId: pendingMember.id)
        XCTAssertEqual(updated.passwordResetAllowed, true)
        XCTAssertEqual(f.store.adminOverview?.users.first?.passwordResetAllowed, true)
        XCTAssertEqual(
            f.store.adminNotice,
            "Password reset enabled for \(resetMember.email) for 24 hours. Their old sessions were signed out — they’ll choose a new password when they sign in."
        )
        XCTAssertEqual(
            f.paths,
            ["auth/login", "refresh/start", "admin/users/invite", "admin/overview", "admin/users/allow-reset", "admin/overview"]
        )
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

    func testVisibilitySendsSectionAndMergesLocalEdits() async throws {
        let f = Fixture()
        defer { f.close() }
        let g = try Golden.load()
        let course = g.engine.courses[0]
        var remote = f.status
        remote.schoologyVisibility = .init(account: g.account, scope: "scope", revision: 1, hidden: [])
        try f.reply("auth/login", VerifyCodeResponse(user: f.user, sessionExpires: 4e12))
        try f.reply("refresh/start", RefreshStart(status: remote, schoology: .failure(error: "providerUnavailable", status: 503, retryAfter: nil)))
        await f.store.login(email: f.user.email, password: "fixture")
        let key = physicalKey(course)
        let gate = ReplyGate()
        try f.reply("course-visibility", SchoologyVisibility(account: g.account, scope: "scope", revision: 2, hidden: [key])) {
            await gate.wait()
        }
        let hide = Task { await f.store.setCourseHidden(course, hidden: true) }
        try await f.waitForRequest("course-visibility")
        f.store.enableGpa(policy: .dublin)
        f.store.setWhatIfScore(courseID: course.id, assignmentID: "a", earned: 2, possible: 4)
        try await f.waitForPersistence()
        await gate.release()
        await hide.value
        let body = TestWorker.scripts.withLock { $0[f.host]?.visibility.first }
        XCTAssertEqual(body, ["section": .string(key), "hidden": true, "account": .string(g.account), "scope": "scope"])
        let saved = try await f.repo.load(userId: f.uid)
        XCTAssertEqual(saved.hiddenSchoology, [key])
        XCTAssertEqual(saved.scenarios[course.id]?.scores["a"], 2)
        XCTAssertNotNil(saved.gpa)
    }

    func testCookieOnlyBootstrapAndRevocation() async throws {
        let f = Fixture()
        defer { f.close() }
        try f.signIn()
        _ = try await f.store.api.login(email: f.user.email, password: "fixture")
        await f.store.bootstrap()
        XCTAssertEqual(f.store.user, f.user)
        try f.reply("refresh/start", ["error": "signInRequired"], status: 401)
        await f.store.handleForeground()
        let locked = try await f.repo.loadAccessReceipt(userId: f.uid)
        let last = try await f.repo.lastUserId()
        XCTAssertTrue(locked?.locked == true)
        XCTAssertNil(last)
        XCTAssertEqual(f.store.phase, .signedOut)
        try f.reply("status", JSONRow(), status: 0)
        await f.store.bootstrap()
        XCTAssertNil(f.store.user)
    }

    func testDelayedRefreshCannotUndoOfflineLogoutOrAccountSwitch() async throws {
        for switchAccount in [true, false] {
            let f = Fixture()
            defer { f.close() }
            try await f.login()
            let gate = ReplyGate()
            try f.reply("refresh/start", RefreshStart(status: f.status)) { await gate.wait() }
            let refresh = Task { await f.store.refresh(manual: true) }
            try await f.waitForRequest("refresh/start", count: 2)
            var other = f.user
            other.id = "u_other"
            if switchAccount {
                var remote = f.status
                remote.user = other
                remote.schoologyConnected = false
                try f.reply("auth/login", VerifyCodeResponse(user: other, sessionExpires: 4e12))
                try f.reply("refresh/start", RefreshStart(status: remote))
                await f.store.login(email: other.email, password: "fixture")
            } else {
                try f.reply("auth/logout-all", JSONRow(), status: 0)
                do { try await f.store.logout(allDevices: true); XCTFail("Expected network failure") }
                catch { XCTAssertTrue(isOffline(error)) }
                let token = await f.store.api.hasSessionToken()
                XCTAssertFalse(token)
            }
            await gate.release()
            await refresh.value
            XCTAssertEqual(f.store.user, switchAccount ? other : nil)
            let old = try await f.repo.loadAccessReceipt(userId: f.uid)
            let last = try await f.repo.lastUserId()
            XCTAssertEqual(old?.locked, true)
            XCTAssertEqual(last, switchAccount ? other.id : nil)
        }
    }

    func testCampusDeselectionStaleAndMalformedSnapshots() async throws {
        let f = Fixture()
        defer { f.close() }
        let g = try Golden.load()
        var state = try await f.repo.save(.init(account: g.account), userId: f.uid)
        var portal = PortalStatus(connected: true, needsReconnect: false, selected: g.campus.selected ?? [])
        let courses = g.campus.courses
        let fetched = try XCTUnwrap(courses.first?.fetched)
        func apply(_ payload: PortalSnapshot) async throws -> SavedState {
            try await f.sync.refreshPortal(userId: f.uid, previous: state, status: portal, provider: .campus,
                prefetched: .ok(value: payload, generation: nil))
        }
        state = try await apply(.init(account: g.account, courses: courses))
        let original = state.courses
        XCTAssertFalse(original.flatMap(\.history).isEmpty)
        portal.selected = []
        state = try await apply(.init(account: g.account, courses: [], fetched: fetched + 1))
        XCTAssertEqual(state.courses, original)
        XCTAssertTrue(workspaceCourses(state).isEmpty)
        portal.selected = g.campus.selected ?? []
        let stale = try await apply(.init(account: g.account, courses: [], fetched: fetched))
        XCTAssertEqual(stale, state)
        var malformed = courses
        malformed[0].fields["provider"] = "carmen"
        for invalid in [PortalSnapshot(account: g.account, courses: []), .init(account: g.account, courses: malformed)] {
            do { _ = try await apply(invalid); XCTFail("Invalid snapshot accepted") }
            catch let error as RequestError { XCTAssertEqual(error.code, "invalidResponse") }
        }
        state = try await apply(.init(account: g.account, courses: [], fetched: fetched + 2))
        XCTAssertTrue(state.courses.isEmpty)
        let older = try await apply(.init(account: g.account, courses: courses))
        XCTAssertTrue(older.courses.isEmpty)
    }

    func testDisabledCachedProvidersAndRemoteReset() async throws {
        let f = Fixture()
        defer { f.close() }
        let g = try Golden.load()
        var member = f.user
        member.features.campus = false
        let courses = [g.engine.courses[0], Course(source: g.campus.courses[0]), Course(source: g.canvas[0].courses[0])]
        try await f.repo.save(.init(primaryLms: .carmen, account: g.account, courses: courses), userId: f.uid)
        try await f.repo.saveAppearance(.init(theme: .dark), userId: f.uid)
        try await f.repo.saveAccessReceipt(.init(userId: f.uid, user: member, expires: 4e12), userId: f.uid)
        try await f.repo.setLastUserId(f.uid)
        try f.reply("refresh/start", JSONRow(), status: 0)
        await f.store.bootstrap()
        XCTAssertEqual(f.store.workspace, [courses[0]])
        XCTAssertEqual(f.store.saved.courses, courses)
        XCTAssertEqual(f.store.activeGpaPolicy, .dublin)
        XCTAssertEqual(f.store.appearance.theme, .dark)
        var remote = f.status
        remote.resetId = "remote-reset"
        remote.schoologyConnected = false
        remote.account = nil
        try f.reply("refresh/start", RefreshStart(status: remote))
        await f.store.handleForeground()
        XCTAssertEqual(f.store.appearance, .init())
        XCTAssertEqual(f.store.saved, .empty())
        let reopened = try await f.repo.loadAccessReceipt(userId: f.uid)
        let last = try await f.repo.lastUserId()
        XCTAssertEqual(reopened?.locked, false)
        XCTAssertEqual(last, f.uid)
    }

    func testRestoredRetryBlocksManualAndStopsOnNetworkFailure() async throws {
        let f = Fixture()
        defer { f.close() }
        try await f.login()
        let now = Date().timeIntervalSince1970 * 1000
        try await f.repo.planRetry(userId: f.uid, account: "sample", retryAfter: 1, now: now - 5400)
        let reopened = GradeViewerStore(api: f.store.api, repository: f.repo)
        try f.reply("status", f.status)
        try f.reply("status", f.status)
        try f.reply("refresh/start", JSONRow(), status: 0)
        await reopened.bootstrap()
        await reopened.refresh(manual: true)
        XCTAssertEqual(reopened.refreshRetry?.phase, .waiting)
        for _ in 0..<200 where reopened.refreshRetry?.phase != .failed {
            try await Task.sleep(for: .milliseconds(10))
        }
        let retry = try await f.repo.loadRefreshRetry(userId: f.uid)
        XCTAssertEqual(retry?.phase, .failed)
        XCTAssertEqual(f.paths.suffix(3), ["status", "status", "refresh/start"])
        try f.reply("schoology/disconnect", OkResponse())
        var remote = f.status
        remote.schoologyConnected = false
        try f.reply("status", remote)
        try await reopened.disconnectSchoology()
        let cleared = try await f.repo.loadRefreshRetry(userId: f.uid)
        XCTAssertNil(cleared)
    }

    func testBackupConflictsBlockAndNonConflictRestores() async throws {
        let f = Fixture()
        defer { f.close() }
        try await f.login()
        var payload = try Golden.load().payload
        payload.credentials = .init(schoology: .init(key: "fixture", secret: "fixture"))
        let raw = try encryptMigrationBackup(payload, passphrase: "fixture")
        let before = f.store.saved
        let conflict = "disconnectBeforeSwitchingAccounts"
        try f.reply("account/import-backup", ["error": conflict], status: 409)
        try f.reply("account/import-backup", ImportBackupResponse(revision: "one", schoology: .init(status: "failed", error: conflict),
            visibility: .init(status: "none", count: 0), campus: .init(status: "none"), carmen: .init(status: "none")))
        for _ in 0..<2 {
            do { _ = try await f.store.importGvpack(rawText: raw, passphrase: "fixture"); XCTFail("Conflict accepted") }
            catch let error as RequestError { XCTAssertEqual(error.code, conflict) }
            let stored = try await f.repo.load(userId: f.uid)
            XCTAssertEqual(stored, before)
        }
        try f.reply("account/import-backup", ["error": "backupTooLarge"], status: 413)
        try f.reply("status", f.status)
        let rows = try await f.store.importGvpack(rawText: raw, passphrase: "fixture")
        XCTAssertTrue(rows.contains { $0.tone == .warn && $0.text.contains("Reconnect") })
        XCTAssertEqual(f.store.saved.courses, payload.local?.saved?.courses)
    }

    func testOriginValidationRejectedCookieAndRoundTrip() async throws {
        let f = Fixture()
        defer { f.close() }
        try f.reply("auth/login", ["error": "invalidPassword"], status: 403)
        await f.store.login(email: f.user.email, password: "fixture")
        let token = await f.store.api.hasSessionToken()
        XCTAssertFalse(token)
        try await f.login()
        do { try await f.store.updateServerURL("http://untrusted.invalid"); XCTFail("Invalid origin accepted") }
        catch let error as RequestError { XCTAssertEqual(error.code, "originRejected") }
        let stored = try await f.repo.serverURLOverride()
        XCTAssertNil(stored)
        XCTAssertEqual(f.store.user, f.user)
        let gate = ReplyGate()
        try f.reply("auth/login", VerifyCodeResponse(user: f.user, sessionExpires: 4e12)) { await gate.wait() }
        let pending = Task { try await f.store.api.login(email: f.user.email, password: "fixture") }
        try await f.waitForRequest("auth/login", count: 3)
        try await f.store.updateServerURL("https://other.invalid")
        try await f.store.api.setBaseURL(URL(string: "https://" + f.host)!)
        await gate.release()
        do { _ = try await pending.value; XCTFail("Stale cookie accepted") }
        catch let error as RequestError { XCTAssertEqual(error.code, "accountChanged") }
        let oldToken = await f.store.api.hasSessionToken()
        XCTAssertFalse(oldToken)
    }

    func testDistinctScopeQueuesAndEqualScopeCoalesces() async throws {
        let f = Fixture()
        defer { f.close() }
        try await f.login()
        let gate = ReplyGate()
        var remote = f.status
        remote.schoologyConnected = false
        try f.reply("refresh/start", RefreshStart(status: remote)) { await gate.wait() }
        try f.reply("refresh/start", RefreshStart(status: remote))
        let first = Task { await f.store.refresh(manual: false, scope: .schoologyOnly) }
        try await f.waitForRequest("refresh/start", count: 2)
        let duplicate = Task { await f.store.refresh(manual: false, scope: .schoologyOnly) }
        let campus = Task { await f.store.refresh(manual: false, scope: .campus) }
        await Task.yield()
        await gate.release()
        await first.value
        await duplicate.value
        await campus.value
        XCTAssertEqual(f.paths.filter { $0 == "refresh/start" }.count, 3)
        XCTAssertFalse(f.store.isSyncing)
    }

    func testPermissionDowngradeDiscardsLateAdminFailure() async throws {
        let f = Fixture()
        defer { f.close() }
        var admin = f.user
        admin.features.admin = true
        var remote = f.status
        remote.user = admin
        remote.schoologyConnected = false
        try f.reply("auth/login", VerifyCodeResponse(user: admin, sessionExpires: 4e12))
        try f.reply("refresh/start", RefreshStart(status: remote))
        await f.store.login(email: admin.email, password: "fixture")
        let gate = ReplyGate()
        try f.reply("admin/overview", ["error": "adminRequired"], status: 403) { await gate.wait() }
        let loading = Task { await f.store.loadAdminOverview() }
        try await f.waitForRequest("admin/overview")
        remote.user = f.user
        try f.reply("refresh/start", RefreshStart(status: remote))
        await f.store.refresh(manual: false)
        await gate.release()
        await loading.value
        XCTAssertFalse(f.store.features.admin)
        XCTAssertFalse(f.store.adminLoading)
        XCTAssertNil(f.store.adminError)
        XCTAssertNil(f.store.adminOverview)
    }

    func testLeanLocalEditsPreserveMetadataAndNewObservations() async throws {
        let f = Fixture()
        defer { f.close() }
        try await f.login()
        let g = try Golden.load()
        let state = try await f.scan(g.schoology[0].input, id: "new-observation")
        let course = try XCTUnwrap(state.courses.first)
        let lean = try await f.repo.loadActive(userId: f.uid)
        try await f.repo.save(lean, userId: f.uid)
        f.store.setWhatIfScore(courseID: course.id, assignmentID: "one", earned: 2, possible: 3)
        f.store.enableGpa(policy: .dublin)
        f.store.updateGpaSettings(policy: .dublin) { $0.courses["one"] = .init(credits: 2) }
        f.store.updateAppearance { $0.theme = .dark }
        f.store.updateAppearance { $0.gradeOrder = .letter }
        f.store.setWhatIfScore(courseID: course.id, assignmentID: "two", earned: 1, possible: 3)
        try await f.waitForPersistence()
        let latest = try await f.repo.load(userId: f.uid)
        let appearance = try await f.repo.loadAppearance(userId: f.uid)
        XCTAssertEqual(latest.courses, state.courses)
        XCTAssertEqual(latest.metadata, state.metadata)
        XCTAssertEqual(latest.gpa?.courses["one"]?.credits, 2)
        XCTAssertEqual(latest.scenarios[course.id]?.scores.count, 2)
        XCTAssertEqual(appearance, .init(theme: .dark, gradeOrder: .letter))
    }

    func testServerCooldownPreventsFallbackAndManualScan() async throws {
        let f = Fixture()
        defer { f.close() }
        var remote = f.status
        remote.refreshAvailableAt = Date().timeIntervalSince1970 * 1000 + 60_000
        try f.reply("auth/login", VerifyCodeResponse(user: f.user, sessionExpires: 4e12))
        try f.reply("refresh/start", RefreshStart(status: remote))
        try f.reply("status", remote)
        await f.store.login(email: f.user.email, password: "fixture")
        await f.store.refresh(manual: true)
        XCTAssertEqual(f.paths, ["auth/login", "refresh/start", "status"])
        XCTAssertNotNil(f.store.cooldownUntil)
    }

    func testFailedKeychainCleanupBlocksCookieOnlyReopen() async throws {
        let f = Fixture(tokens: FailingDeletionStore())
        defer { f.close() }
        try await f.login()
        try f.reply("auth/logout", JSONRow(), status: 0)
        do { try await f.store.logout(); XCTFail("Local cleanup failure was hidden") }
        catch let error as RepositoryError { XCTAssertEqual(error, .storageFailed) }
        XCTAssertNotNil(f.store.authError)
        let reopened = GradeViewerStore(api: f.store.api, repository: f.repo)
        await reopened.bootstrap()
        XCTAssertEqual(reopened.phase, .signedOut)
        XCTAssertNil(reopened.user)
        XCTAssertNotNil(reopened.authError)
        XCTAssertEqual(f.paths.last, "auth/logout")
    }

    func testRepositoryGenerationRejectsDelayedRefresh() async throws {
        let f = Fixture()
        defer { f.close() }
        try await f.login()
        let gate = ReplyGate()
        try f.reply("refresh/start", RefreshStart(status: f.status)) { await gate.wait() }
        let refresh = Task { await f.store.refresh(manual: false) }
        try await f.waitForRequest("refresh/start", count: 2)
        try await f.repo.lockAccess(userId: f.uid)
        await gate.release()
        await refresh.value
        let receipt = try await f.repo.loadAccessReceipt(userId: f.uid)
        let last = try await f.repo.lastUserId()
        XCTAssertEqual(receipt?.locked, true)
        XCTAssertNil(last)
        XCTAssertFalse(f.store.isSyncing)
        XCTAssertNil(f.store.lastSyncedAt)
    }

    func testLocalOnlyImportSurvivesRelaunchAndDisconnectedBootstrap() async throws {
        let f = Fixture()
        defer { f.close() }
        var disconnected = f.status
        disconnected.connected = false
        disconnected.schoologyConnected = false
        disconnected.account = nil
        try f.reply("auth/login", VerifyCodeResponse(user: f.user, sessionExpires: 4e12))
        try f.reply("refresh/start", RefreshStart(status: disconnected))
        await f.store.login(email: f.user.email, password: "fixture")

        let g = try Golden.load()
        let course = try XCTUnwrap(g.payload.local?.saved?.courses.first)
        let saved = SavedState(
            schema: 1,
            account: "old-student",
            courses: [course],
            scenarios: [course.id: Scenario(scores: ["a-1": 99], ignored: [], added: [])],
            gpa: GpaSettings(weighting: .equal, courses: ["campus:drop": .init(excluded: true), course.id: .init(level: .advanced)])
        )
        let payload = MigrationPayload(
            exportedAt: 1_700_000_000_000,
            local: .init(saved: saved, appearance: .init(theme: "dark", gradeOrder: "letter")),
            credentials: .init(campus: .init(portal: "https://campus.test", account: "c-1", profileAccount: "prof-1", selected: ["s1"]))
        )
        let archive = try encryptMigrationBackup(payload, passphrase: "backup-password-123", iterations: 100_000)
        try f.reply("account/import-backup", ImportBackupResponse(
            revision: "rev-1",
            schoology: .init(status: "skipped"),
            visibility: .init(status: "skipped", count: 0),
            campus: .init(status: "needsReconnect", selectedCount: 1, keptExisting: true),
            carmen: .init(status: "skipped")
        ))
        try f.reply("status", disconnected)
        let rows = try await f.store.importGvpack(rawText: archive, passphrase: "backup-password-123")
        XCTAssertTrue(rows.contains { $0.text.contains("Kept your existing active Infinite Campus connection") })
        XCTAssertEqual(f.store.saved.courses.count, 1)
        XCTAssertNil(f.store.saved.account)

        // Relaunch with a fresh store instance and run full bootstrap against disconnected status
        try f.reply("refresh/start", RefreshStart(status: disconnected))
        let relaunched = GradeViewerStore(api: f.store.api, repository: f.repo)
        await relaunched.bootstrap()
        XCTAssertEqual(relaunched.phase, .ready)
        XCTAssertTrue(relaunched.isShowingImportedGrades)
        XCTAssertEqual(relaunched.saved.courses.count, 1)
        XCTAssertEqual(relaunched.saved.scenarios[course.id]?.scores["a-1"], 99)
        let persisted = try await f.repo.loadActive(userId: f.uid)
        XCTAssertEqual(persisted.courses.count, 1)
    }

    func testAdminDowngradePreservesBiometricLockPreference() async throws {
        let f = Fixture()
        defer { f.close() }
        var admin = f.user
        admin.features.admin = true
        var remote = f.status
        remote.user = admin
        remote.schoologyConnected = false
        try f.reply("auth/login", VerifyCodeResponse(user: admin, sessionExpires: 4e12))
        try f.reply("refresh/start", RefreshStart(status: remote))
        await f.store.login(email: admin.email, password: "fixture")
        f.store.updateAppearance { $0.biometricLockEnabled = true }
        try await f.waitForPersistence()

        remote.user = f.user
        try f.reply("refresh/start", RefreshStart(status: remote))
        await f.store.refresh(manual: false)
        XCTAssertFalse(f.store.features.admin)
        XCTAssertTrue(f.store.appearance.biometricLockEnabled)
    }

    func testBackupRejectsDuplicateAssignmentIDsAnd401StopsImport() async throws {
        let f = Fixture()
        defer { f.close() }
        try await f.login()
        let g = try Golden.load()
        var course = try XCTUnwrap(g.payload.local?.saved?.courses.first)
        if let first = course.assignments.first {
            course.assignments.append(first)
        }
        let dupPayload = MigrationPayload(
            exportedAt: 1_700_000_000_000,
            local: .init(saved: SavedState(schema: 1, courses: [course], scenarios: [:]))
        )
        let dupArchive = try encryptMigrationBackup(dupPayload, passphrase: "backup-password-123", iterations: 100_000)
        XCTAssertThrowsError(try decryptMigrationBackup(dupArchive, passphrase: "backup-password-123")) { error in
            XCTAssertEqual(error as? MigrationError, .invalidBackupFile)
        }

        let validCourse = try XCTUnwrap(g.payload.local?.saved?.courses.first)
        let validPayload = MigrationPayload(
            exportedAt: 1_700_000_000_000,
            local: .init(saved: SavedState(schema: 1, account: "acc", courses: [validCourse], scenarios: [:])),
            credentials: .init(schoology: .init(key: "k", secret: "s", account: "acc"))
        )
        let validArchive = try encryptMigrationBackup(validPayload, passphrase: "backup-password-123", iterations: 100_000)
        try f.reply("account/import-backup", ["error": "signInRequired"], status: 401)
        do {
            _ = try await f.store.importGvpack(rawText: validArchive, passphrase: "backup-password-123")
            XCTFail("Expected 401 to abort import")
        } catch let error as RequestError {
            XCTAssertEqual(error.code, "signInRequired")
        }
        XCTAssertEqual(f.store.phase, .signedOut)
        let persisted = try await f.repo.loadActive(userId: f.uid)
        XCTAssertTrue(persisted.courses.isEmpty)
    }

    func testSanitizeSavedStateFiltersDisabledProviderGpaAndMetadata() async throws {
        var features = UserFeatures.memberDefault
        features.campus = false
        let saved = SavedState(
            schema: 1,
            account: "unverified",
            courses: [],
            scenarios: [:],
            gpa: GpaSettings(weighting: .equal, courses: [
                "[\"s1\",\"campus:123\"]": .init(excluded: true),
                "[\"s1\",\"1001\"]": .init(level: .honors),
            ])
        )
        let cleaned = sanitizeSavedState(saved, features: features, verifiedAccount: nil)
        XCTAssertNil(cleaned.account)
        XCTAssertEqual(Array(cleaned.gpa?.courses.keys ?? [:].keys), ["[\"s1\",\"1001\"]"])
    }

    func testMergeSyncedStateUnionsHistoryArchivesAndRespectsEditPreference() throws {
        let g = try Golden.load()
        let baseCourse = g.engine.courses[0]
        var localCourse = baseCourse
        localCourse.fetched = 100
        localCourse.removed = ["rem-local"]
        localCourse.assignments = [
            Assignment(id: "a1", title: "Quiz 1: Limits", fields: ["matched_item": "m1"]),
            Assignment(id: "a2", title: "Assignment 2"),
        ]
        localCourse.history = [
            GradeObservation(id: "o2", date: 2000, grade: Grade(percent: 90.0), provider: "schoology"),
            GradeObservation(id: "o1", date: 1000, grade: Grade(percent: 88.0, letter: "B+"), provider: "schoology"),
            GradeObservation(id: "o-letter-a", date: 1500, grade: Grade(percent: nil, letter: "A"), provider: "schoology"),
        ]

        var remoteCourse = baseCourse
        remoteCourse.fetched = 200
        remoteCourse.grade = Grade(percent: 94.5, letter: "A")
        remoteCourse.removed = ["rem-local", "rem-remote"]
        remoteCourse.assignments = [
            Assignment(id: "a1", title: "Untitled Assignment", fields: ["matched_item": "m1"]),
            Assignment(id: "a2", title: "Homework 2"),
        ]
        remoteCourse.history = [
            GradeObservation(id: "o2-dup", date: 2000, grade: Grade(percent: 90.0, letter: "A-"), provider: "schoology"),
            GradeObservation(id: "o3", date: 3000, grade: Grade(percent: 94.5, letter: "A"), provider: "schoology"),
            GradeObservation(id: "o-letter-b", date: 1500, grade: Grade(percent: nil, letter: "B"), provider: "schoology"),
        ]

        var archivedLocal = Course(source: g.schoology[1].courses[0])
        archivedLocal.fetched = 50
        archivedLocal.history = [GradeObservation(id: "arc1", date: 500, grade: Grade(percent: 85), provider: "schoology")]
        var archivedRemote = archivedLocal
        archivedRemote.fetched = 90
        archivedRemote.history = [GradeObservation(id: "arc2", date: 600, grade: Grade(percent: 87), provider: "schoology")]
        var activeShadowInArchive = baseCourse
        activeShadowInArchive.fetched = 999

        let local = SavedState(
            account: "sample",
            courses: [localCourse],
            archivedSchoology: [archivedLocal],
            scenarios: [localCourse.id: Scenario(scores: ["a1": 10])],
            gpa: GpaSettings(weighting: .equal, courses: ["k": .init(level: .honors)]),
            carmenGpa: GpaSettings(weighting: .credits, courses: [:]),
            metadata: ["100": .init(account: "sample", fetched: 1, fingerprint: "fp", payload: .init(section: [:], items: [], categories: [], periods: []))]
        )
        let remote = SavedState(
            account: "sample",
            courses: [remoteCourse],
            archivedSchoology: [archivedRemote, activeShadowInArchive],
            scenarios: [remoteCourse.id: Scenario(scores: ["a1": 20])],
            gpa: GpaSettings(weighting: .credits, courses: ["k": .init(level: .advanced)]),
            carmenGpa: nil
        )

        let preferRemote = mergeSyncedState(local: local, remote: remote, preferRemoteEdits: true)
        XCTAssertEqual(preferRemote.courses.count, 1)
        let merged = preferRemote.courses[0]
        XCTAssertEqual(merged.fetched, 200)
        XCTAssertEqual(merged.grade, Grade(percent: 94.5, letter: "A"))
        XCTAssertEqual(merged.assignments.first { $0.id == "a1" }?.title, "Quiz 1: Limits")
        XCTAssertEqual(merged.assignments.first { $0.id == "a2" }?.title, "Homework 2")
        XCTAssertEqual(merged.removed, ["rem-local", "rem-remote"])
        XCTAssertEqual(merged.history.map(\.date), [1000, 1500, 1500, 2000, 3000])
        XCTAssertEqual(merged.history.first { $0.date == 2000 }?.grade.letter, "A-")
        XCTAssertEqual(preferRemote.archivedSchoology?.map(\.id), [archivedLocal.id])
        XCTAssertEqual(preferRemote.archivedSchoology?.first?.history.map(\.date), [500, 600])
        XCTAssertEqual(preferRemote.scenarios[localCourse.id]?.scores["a1"], 20)
        XCTAssertEqual(preferRemote.gpa?.weighting, .credits)
        XCTAssertEqual(preferRemote.carmenGpa?.weighting, .credits)
        XCTAssertNotNil(preferRemote.metadata)

        let preferLocal = mergeSyncedState(local: local, remote: remote, preferRemoteEdits: false)
        XCTAssertEqual(preferLocal.scenarios[localCourse.id]?.scores["a1"], 10)
        XCTAssertEqual(preferLocal.gpa?.weighting, .equal)
        XCTAssertNil(stripForSync(preferLocal).metadata)

        let fresh = SavedState(account: "sample", metadata: local.metadata)
        let adopted = mergeSyncedState(local: fresh, remote: remote, preferRemoteEdits: true)
        XCTAssertEqual(adopted.courses.count, 1)
        XCTAssertNotNil(adopted.metadata)
    }

    func testFreshDevicePullsSyncedWorkspaceAndAppliesAppearance() async throws {
        let f = Fixture()
        defer { f.close() }
        let g = try Golden.load()
        var course = g.engine.courses[0]
        course.history = [GradeObservation(id: "h1", date: 1000, grade: Grade(percent: 92.5, letter: "A-"), provider: "schoology")]
        let archived = Course(source: g.schoology[1].courses[0])
        let remoteSaved = SavedState(
            account: "sample",
            courses: [course],
            archivedSchoology: [archived],
            scenarios: [course.id: Scenario(scores: ["a1": 19])],
            gpa: GpaSettings(weighting: .credits, courses: [:])
        )
        var remoteStatus = f.status
        remoteStatus.schoologyConnected = false
        remoteStatus.connected = false
        remoteStatus.account = nil
        remoteStatus.workspaceRevision = 4

        try f.reply("auth/login", VerifyCodeResponse(user: f.user, sessionExpires: 4e12))
        try f.reply("refresh/start", RefreshStart(status: remoteStatus))
        try f.reply("workspace", SyncedWorkspaceResponse(
            revision: 4,
            updatedAt: 5000,
            saved: remoteSaved,
            appearance: SyncedAppearance(theme: "dark", gradeOrder: "letter", courseDensity: "compact"),
            status: remoteStatus
        ))
        try await f.repo.saveAppearance(.init(biometricLockEnabled: true), userId: f.uid)
        await f.store.login(email: f.user.email, password: "fixture password")

        XCTAssertEqual(f.paths, ["auth/login", "refresh/start", "workspace"])
        XCTAssertEqual(f.store.workspaceRevision, 4)
        let storedRev = try await f.repo.loadWorkspaceRevision(userId: f.uid)
        XCTAssertEqual(storedRev, 4)
        XCTAssertEqual(f.store.saved.courses.map(\.id), [course.id])
        XCTAssertEqual(f.store.saved.archivedSchoology?.map(\.id), [archived.id])
        XCTAssertEqual(f.store.saved.scenarios[course.id]?.scores["a1"], 19)
        XCTAssertEqual(f.store.saved.gpa?.weighting, .credits)
        XCTAssertEqual(f.store.appearance, UserAppearanceSettings(
            theme: .dark, gradeOrder: .letter, courseDensity: .compact, biometricLockEnabled: true
        ))
        XCTAssertEqual(f.store.phase, .ready)
        let users = TestWorker.scripts.withLock { $0[f.host]?.workspaceUsers ?? [] }
        XCTAssertEqual(users, [f.uid])
    }

    func testWorkspacePushOnZeroRevEditsImportConflictRetryAndClearResetsRevision() async throws {
        let f = Fixture()
        defer { f.close() }
        let g = try Golden.load()
        let course = g.engine.courses[0]
        let meta: [String: SectionMetadataCache] = [
            "100": .init(account: "sample", fetched: 1, fingerprint: "fp", payload: .init(section: [:], items: [], categories: [], periods: []))
        ]
        try await f.repo.save(.init(account: "sample", courses: [course], metadata: meta), userId: f.uid)

        var remoteStatus = f.status
        remoteStatus.connected = false
        remoteStatus.schoologyConnected = false
        remoteStatus.account = nil
        remoteStatus.workspaceRevision = 0
        try f.reply("auth/login", VerifyCodeResponse(user: f.user, sessionExpires: 4e12))
        try f.reply("refresh/start", RefreshStart(status: remoteStatus))
        try f.reply("workspace", SaveWorkspaceResponse(revision: 1, updatedAt: 1000))
        await f.store.login(email: f.user.email, password: "fixture password")
        try await f.waitForRequest("workspace", count: 1)
        for _ in 0..<200 where f.store.workspaceRevision != 1 {
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTAssertEqual(f.store.workspaceRevision, 1)
        let firstPost = try XCTUnwrap(TestWorker.scripts.withLock { $0[f.host]?.workspacePosts.first })
        XCTAssertEqual(firstPost["baseRevision"]?.doubleValue, 0)
        XCTAssertNil(firstPost["saved"]?.objectValue?["metadata"])

        // Edit triggers push -> 409 workspaceConflict -> GET + merge (prefer local) + retry POST
        var conflictCourse = course
        conflictCourse.history = [GradeObservation(id: "remote-h", date: 500, grade: Grade(percent: 80), provider: "schoology")]
        let conflictSaved = SavedState(
            account: "sample",
            courses: [conflictCourse],
            scenarios: [course.id: Scenario(scores: ["a1": 5])],
            gpa: GpaSettings(weighting: .credits, courses: [:])
        )
        try f.reply("workspace", ["error": "workspaceConflict", "revision": 2] as JSONRow, status: 409)
        try f.reply("workspace", SyncedWorkspaceResponse(revision: 2, updatedAt: 2000, saved: conflictSaved))
        try f.reply("workspace", SaveWorkspaceResponse(revision: 3, updatedAt: 3000))
        f.store.setWhatIfScore(courseID: course.id, assignmentID: "a1", earned: 17, possible: 20)
        for _ in 0..<200 where f.store.workspaceRevision != 3 {
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTAssertEqual(f.store.workspaceRevision, 3)
        XCTAssertEqual(f.store.saved.scenarios[course.id]?.scores["a1"], 17)
        XCTAssertEqual(f.store.saved.courses.first?.history.map(\.id), ["remote-h"] + course.history.map(\.id))
        let retryPost = try XCTUnwrap(TestWorker.scripts.withLock { $0[f.host]?.workspacePosts.last })
        XCTAssertEqual(retryPost["baseRevision"]?.doubleValue, 2)
        XCTAssertNil(retryPost["saved"]?.objectValue?["metadata"])

        // .gvpack import triggers workspace push
        let payload = MigrationPayload(
            exportedAt: g.now,
            local: .init(saved: SavedState(account: "sample", courses: [course], scenarios: [:]))
        )
        let raw = try encryptMigrationBackup(payload, passphrase: "fixture-password-1")
        var afterImportStatus = remoteStatus
        afterImportStatus.workspaceRevision = 3
        try f.reply("status", afterImportStatus)
        try f.reply("workspace", SaveWorkspaceResponse(revision: 4, updatedAt: 4000))
        _ = try await f.store.importGvpack(rawText: raw, passphrase: "fixture-password-1")
        for _ in 0..<200 where f.store.workspaceRevision != 4 {
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTAssertEqual(f.store.workspaceRevision, 4)

        // clearAllUserData resets persisted workspaceRevision
        try f.reply("account/clear-data", ClearDataResponse(resetId: "reset-ws"))
        try f.reply("status", afterImportStatus)
        try await f.store.clearAllUserData()
        XCTAssertEqual(f.store.workspaceRevision, 0)
        let clearedRev = try await f.repo.loadWorkspaceRevision(userId: f.uid)
        XCTAssertEqual(clearedRev, 0)

        XCTAssertFalse(errorMessage(RequestError(code: "workspaceConflict")).contains("Unable to complete"))
        XCTAssertFalse(errorMessage(RequestError(code: "workspaceAccountMismatch")).contains("Unable to complete"))
        XCTAssertFalse(errorMessage(RequestError(code: "identityMismatch")).contains("Unable to complete"))
    }
}
