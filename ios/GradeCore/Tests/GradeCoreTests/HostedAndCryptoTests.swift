import XCTest
import GradeCore

final class HostedAndCryptoTests: XCTestCase {
    func testWebCryptoArchive() throws {
        let raw = #"{"format":"gradeviewer-backup","version":1,"createdAt":123,"kdf":{"name":"PBKDF2-SHA256","iterations":100000,"salt":"MDEyMzQ1Njc4OWFiY2RlZg=="},"cipher":{"name":"AES-256-GCM","iv":"MTIzNDU2Nzg5MDEy","aad":"gradeviewer-backup-v1","data":"pXhjWFf7HRhNxyT5XxmpukwXpYRiPQ8hAihJPxUI5Vbp61ROXqytrkYdUXEF"}}"#
        let payload = try decryptMigrationBackup(raw, passphrase: "☀ fixture")
        XCTAssertEqual(payload.exportedAt, 123)
    }

    func testArchiveRoundTripAndTampering() throws {
        let payload = MigrationPayload(
            exportedAt: 123, local: .init(saved: .init(account: "example"), appearance: .init(theme: "dark")),
            credentials: .init(campus: .init(portal: "https://example.org", selected: ["choice"], jar: ["version": 1]))
        )
        let password = "  test 🔑\u{0}suffix"
        let raw = try encryptMigrationBackup(payload, passphrase: password)
        let decoded = try decryptMigrationBackup(raw, passphrase: password)
        XCTAssertTrue(decoded == payload)
        XCTAssertFalse(raw.contains("example"))
        let archive = try JSONDecoder().decode(MigrationArchive.self, from: Data(raw.utf8))
        XCTAssertEqual(archive.kdf.iterations, 310_000)
        XCTAssertEqual(Data(base64Encoded: archive.cipher.iv)?.count, 12)
        XCTAssertThrowsError(try decryptMigrationBackup(raw, passphrase: "wrong")) {
            XCTAssertEqual($0 as? MigrationError, .invalidBackupPassword)
        }
        func reject(_ modified: MigrationArchive, _ expected: MigrationError) throws {
            let text = String(decoding: try JSONEncoder().encode(modified), as: UTF8.self)
            XCTAssertThrowsError(try decryptMigrationBackup(text, passphrase: password)) {
                XCTAssertEqual($0 as? MigrationError, expected)
            }
        }
        let bytes = try XCTUnwrap(Data(base64Encoded: archive.cipher.data))
        for index in [0, bytes.count - 1] {
            var changed = archive
            var altered = bytes
            altered[index] ^= 1
            changed.cipher.data = altered.base64EncodedString()
            try reject(changed, .invalidBackupPassword)
        }
        var changed = archive
        changed.cipher.aad += "!"
        try reject(changed, .invalidBackupFile)
        for count in [99_999, 1_000_001] {
            changed = archive
            changed.kdf.iterations = count
            try reject(changed, .invalidBackupFile)
            XCTAssertThrowsError(try encryptMigrationBackup(payload, passphrase: password, iterations: count))
        }
        changed = archive
        changed.cipher.iv = "AAAA"
        try reject(changed, .invalidBackupFile)
        changed = archive
        changed.kdf.salt = "AAAA"
        try reject(changed, .invalidBackupFile)
    }

    func testArchiveLimitsAndValidation() throws {
        let oversized = String(repeating: "a", count: maxBackupBytes + 1)
        XCTAssertThrowsError(try decryptMigrationBackup(oversized, passphrase: "x")) {
            XCTAssertEqual($0 as? MigrationError, .backupTooLarge)
        }
        XCTAssertThrowsError(try encryptMigrationBackup(.init(exportedAt: 1, sourceOrigin: oversized), passphrase: "x")) {
            XCTAssertEqual($0 as? MigrationError, .backupTooLarge)
        }
        for bad in [" ", String(repeating: "🔑", count: 129)] {
            XCTAssertThrowsError(try decryptMigrationBackup("{}", passphrase: bad)) {
                XCTAssertEqual($0 as? MigrationError, .invalidBackupPassword)
            }
        }
        XCTAssertThrowsError(try decryptMigrationBackup("{}", passphrase: "x")) {
            XCTAssertEqual($0 as? MigrationError, .invalidBackupFile)
        }
        let unsupported = MigrationPayload(exportedAt: 0, local: .init(saved: .init(schema: 2)))
        let encrypted = try encryptMigrationBackup(unsupported, passphrase: "x", iterations: 100_000)
        XCTAssertThrowsError(try decryptMigrationBackup(encrypted, passphrase: "x")) {
            XCTAssertEqual($0 as? MigrationError, .invalidBackupFile)
        }
        XCTAssertEqual(errorMessage(MigrationError.backupTooLarge), "That backup file is too large to import (max 10 MB).")
    }

    func testFeatureFiltering() {
        let courses = ["schoology", "campus", "carmen"].map {
            Course(id: $0 + ":1", title: "", term: .init(id: "t", name: ""), fields: ["provider": $0])
        }
        let original = SavedState(
            primaryLms: .carmen, account: "old", courses: courses, archivedSchoology: courses, campusSelected: ["1"],
            scenarios: Dictionary(uniqueKeysWithValues: courses.map { ($0.id, Scenario()) }),
            gpa: .init(), carmenGpa: .init()
        )
        let member = sanitizeSavedState(original, features: .memberDefault, verifiedAccount: "verified")
        XCTAssertEqual(member.account, "verified")
        XCTAssertEqual(member.courses.map(\.id), ["schoology:1", "campus:1"])
        XCTAssertEqual(member.archivedSchoology?.map(\.id), ["schoology:1"])
        XCTAssertNil(member.scenarios["carmen:1"])
        XCTAssertNil(member.carmenGpa)
        XCTAssertNotNil(member.gpa)
        XCTAssertEqual(member.primaryLms, .schoology)
        var features = UserFeatures.ownerDefault
        features.campus = false
        features.dublinGpa = false
        let owner = sanitizeSavedState(original, features: features)
        XCTAssertNil(owner.gpa)
        XCTAssertNil(owner.campusSelected)
        XCTAssertNotNil(owner.carmenGpa)
        XCTAssertEqual(owner.primaryLms, .carmen)
    }

    func testHealthAndFeedback() {
        XCTAssertEqual(portalHealth(status: nil).label, "Set up")
        var status = PortalStatus(connected: true, needsReconnect: false)
        XCTAssertEqual(portalHealth(status: status).tone, .connected)
        status.needsReconnect = true
        XCTAssertEqual(portalHealth(status: status, provider: .campus).label, "Sign-in needed")
        XCTAssertEqual(portalHealth(status: status).tone, .error)
        status.needsReconnect = false
        status.diagnostics = .init(startedAt: 0, sessionStartedAt: 0, currentFailure: .init(
            at: 1, type: .failure, trigger: .foreground, stage: .profile, sessionAgeMs: 1, category: "timeout"
        ))
        XCTAssertEqual(portalHealth(status: status, provider: .campus).label, "Check delayed")
        XCTAssertEqual(portalHealth(status: status).label, "Disconnected")
        status.diagnostics?.currentFailure?.stage = .assignments
        XCTAssertEqual(portalHealth(status: status).tone, .connected)
        XCTAssertEqual(requestFeedback(RequestError(code: "rateLimited")).tone, .cooldown)
        XCTAssertEqual(requestFeedback(RequestError(code: "networkUnavailable")).message, offlineMessage)
        let result = ApiResult<Int>.failure(error: "portalSessionUnverified", status: 403, retryAfter: nil)
        XCTAssertThrowsError(try resultValue(result, provider: "carmen")) {
            XCTAssertTrue(errorMessage($0).contains("CarmenCanvas"))
        }
    }

    @MainActor
    func testSessionsAndOrigins() async throws {
        let store = InMemorySessionStore()
        let session = WorkerStub.session()
        defer { session.invalidateAndCancel() }
        let client = HostedAPIClient(tokenStore: store, session: session)
        let secure = defaultServerURL.absoluteString
        let local = "http://127.0.0.1:8787"
        for origin in [secure, local] {
            try await client.setBaseURL(URL(string: origin)!)
            let user = try await client.login(email: "test@example.org", password: "fixture")
            XCTAssertEqual(user.user.id, "u_alpha")
            XCTAssertNotNil(store.loadToken(for: origin))
            let status = try await client.status()
            XCTAssertTrue(status.authenticated)
        }
        try await client.logout()
        XCTAssertNil(store.loadToken(for: local))
        XCTAssertNotNil(store.loadToken(for: secure))
        try await client.setBaseURL(defaultServerURL)
        try await client.logoutAll()
        XCTAssertNil(store.loadToken(for: secure))
        do {
            try await client.setBaseURL(URL(string: "http://example.org")!)
            XCTFail("Insecure remote origin accepted")
        } catch let error as RequestError { XCTAssertEqual(error.code, "originRejected") }
    }

    @MainActor
    func testWorkerFailuresAndBatch() async throws {
        let session = WorkerStub.session()
        defer { session.invalidateAndCancel() }
        let client = HostedAPIClient(tokenStore: InMemorySessionStore(), session: session)
        do {
            _ = try await client.portalStart(.carmen)
            XCTFail("Expected Worker error")
        } catch let error as RequestError {
            XCTAssertEqual(error, RequestError(code: "portalUnavailable", retryAfter: 12, status: 503, provider: "carmen"))
            XCTAssertTrue(errorMessage(error).contains("when Carmen is back"))
            XCTAssertFalse(errorMessage(error).contains("Campus"))
        }
        do {
            _ = try await client.portalStart(.campus)
            XCTFail("Partial response accepted")
        } catch let error as RequestError {
            XCTAssertEqual(error, RequestError(code: "invalidResponse", status: 206))
        }
        do {
            _ = try await client.adminOverview()
            XCTFail("Expected network error")
        } catch let error as RequestError { XCTAssertTrue(isOffline(error)) }
        let results = try await client.scanReadBatch(scan: "s", jobs: [.init(resource: "items", section: "1")])
        XCTAssertEqual(results.count, 1)
        XCTAssertFalse(try resultValue(results[0]).next)
    }

    @MainActor
    func testSplitStorageIsolationAndReset() async throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let repo = LocalRepository(rootDirectory: root)
        let a = "u_alpha", b = "u_beta"
        let cache = SectionMetadataCache(account: "one", fetched: 42, fingerprint: "fp",
                                         payload: .init(section: [:], items: [], categories: [], periods: []))
        let state = SavedState(account: "one", metadata: ["s": cache])
        let generation = try await repo.generation(userId: a)
        try await repo.save(state, userId: a, expectedGeneration: generation)
        try await repo.save(.init(account: "two"), userId: b)
        try await repo.save(.init(account: "case"), userId: "u_Alpha")
        let folder = root.appending(path: "users/u_alpha")
        let active = try JSONDecoder().decode(JSONRow.self, from: Data(contentsOf: folder.appending(path: "active.json")))
        XCTAssertNil(active["metadata"])
        let index = try JSONDecoder().decode(JSONRow.self, from: Data(contentsOf: folder.appending(path: "metadata-index.json")))
        XCTAssertEqual(index["s"], ["account": "one", "fetched": 42])
        let summary = try await repo.loadMetadataSummary(userId: a)
        XCTAssertEqual(summary?["s"]?.fetched, 42)
        let other = try await repo.loadMetadata(userId: b)
        XCTAssertNil(other)
        let pending = PendingScan(state: state, account: "one", scan: "s", generation: generation, metadataUnchanged: true)
        try await repo.preparePending(pending, userId: a)
        try await repo.cancelPending(scan: "another", userId: a)
        let prepared = try await repo.loadPending(userId: a)
        XCTAssertEqual(prepared, pending)
        let absent = try await repo.loadPending(userId: b)
        XCTAssertNil(absent)
        try await repo.cancelPending(scan: "s", userId: a)
        let cancelled = try await repo.loadPending(userId: a)
        XCTAssertNil(cancelled)
        var fresh = pending
        fresh.metadataUnchanged = nil
        fresh.state.metadata?["s"]?.fetched = 55
        try await repo.preparePending(fresh, userId: a)
        let separate = try await repo.loadPending(userId: a)
        XCTAssertEqual(separate, fresh)
        try await repo.update(userId: a, account: "one") { $0.primaryLms = .schoology }
        let loaded = try await repo.load(userId: a)
        XCTAssertEqual(loaded.metadata, state.metadata)
        let cleared = try await repo.clear(userId: a, resetId: "r")
        XCTAssertTrue(cleared)
        do {
            try await repo.save(state, userId: a, expectedGeneration: generation)
            XCTFail("Stale write succeeded")
        } catch let error as RepositoryError { XCTAssertEqual(error, .accountChanged) }
        let empty = try await repo.load(userId: a)
        XCTAssertEqual(empty, .empty())
        let removed = try await repo.loadPending(userId: a)
        XCTAssertNil(removed)
        try await repo.save(state, userId: a)
        let reopened = LocalRepository(rootDirectory: root)
        let duplicate = try await reopened.clear(userId: a, resetId: "r")
        XCTAssertFalse(duplicate)
        let preserved = try await reopened.load(userId: a)
        let untouched = try await reopened.load(userId: b)
        XCTAssertEqual(preserved, state)
        XCTAssertEqual(untouched.account, "two")
    }

    @MainActor
    func testReceiptsRetriesAndPreferences() async throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let repo = LocalRepository(rootDirectory: root)
        let a = "u_alpha", b = "u_beta"
        let user = HostedUser(id: a, email: "a@example.org", role: .member, features: .memberDefault)
        let receipt = UserAccessReceipt(userId: a, user: user, expires: 123)
        try await repo.saveAccessReceipt(receipt, userId: a)
        try await repo.setLastUserId(a)
        do {
            try await repo.saveAccessReceipt(receipt, userId: b)
            XCTFail("Mismatched receipt accepted")
        } catch let error as RepositoryError { XCTAssertEqual(error, .accountChanged) }
        let settings = UserAppearanceSettings(biometricLockEnabled: true).applying(
            .init(theme: "dark", gradeOrder: "letter", courseDensity: "compact")
        )
        try await repo.saveAppearance(settings, userId: a)
        try await repo.setOnboardingCompleted(true, userId: a)
        let waiting = try await repo.planRetry(userId: a, account: "one", retryAfter: 10, now: 0)
        XCTAssertEqual(waiting, .init(account: "one", due: 15000, phase: .waiting))
        let claimed = try await repo.markRetryAttempted(userId: a, account: "one")
        XCTAssertTrue(claimed)
        let reopened = LocalRepository(rootDirectory: root)
        let attempted = try await reopened.loadRefreshRetry(userId: a)
        XCTAssertEqual(attempted?.phase, .attempted)
        let failed = try await reopened.planRetry(userId: a, account: "one", retryAfter: 1, now: 5)
        XCTAssertEqual(failed, .init(account: "one", due: 15000, phase: .failed))
        let other = try await reopened.loadRefreshRetry(userId: b)
        XCTAssertNil(other)
        let appearance = try await reopened.loadAppearance(userId: a)
        let defaultSettings = try await reopened.loadAppearance(userId: b)
        let onboarded = try await reopened.isOnboardingCompleted(userId: a)
        let newUser = try await reopened.isOnboardingCompleted(userId: b)
        XCTAssertEqual(appearance, .init(theme: .dark, gradeOrder: .letter, courseDensity: .compact, biometricLockEnabled: true))
        XCTAssertEqual(defaultSettings, .init())
        XCTAssertTrue(onboarded)
        XCTAssertFalse(newUser)
        try await reopened.lockAccess(userId: a)
        let locked = try await reopened.loadAccessReceipt(userId: a)
        let last = try await reopened.lastUserId()
        XCTAssertEqual(locked?.locked, true)
        XCTAssertNil(last)
        let stale = try await reopened.planRetry(userId: a, account: "one", retryAfter: 1, expectedGeneration: 0)
        XCTAssertNil(stale)
        do {
            try await reopened.save(.empty(), userId: a)
            XCTFail("Locked account accepted writes")
        } catch let error as RepositoryError { XCTAssertEqual(error, .accountChanged) }
    }
}

private final class WorkerStub: URLProtocol, @unchecked Sendable {
    static func session() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [WorkerStub.self]
        config.httpCookieStorage = nil
        return URLSession(configuration: config)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let url = request.url!
        let secure = url.scheme == "https"
        let origin = secure ? defaultServerURL.absoluteString : "http://127.0.0.1:8787"
        let name = secure ? "__Host-gradeviewer-hosted" : "gradeviewer-hosted"
        let get = ["/api/status", "/api/admin/overview"].contains(url.path)
        XCTAssertEqual(request.httpMethod, get ? "GET" : "POST")
        if !get {
            XCTAssertEqual(request.value(forHTTPHeaderField: "Origin"), origin)
            XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        }
        XCTAssertEqual(request.timeoutInterval, url.path.hasSuffix("/start") ? 75 : 35)
        var headers = ["Content-Type": "application/json"]
        var status = 200
        let body: String
        switch url.path {
        case "/api/auth/login":
            XCTAssertTrue(request.value(forHTTPHeaderField: "Cookie") == nil)
            headers["sEt-CoOkIe"] = "other=x; Path=/, \(name)=fixture; HttpOnly; Max-Age=3600"
            body = """
            {"ok":true,"sessionExpires":123,"user":{"id":"u_alpha","email":"test@example.org","role":"member",
            "features":{"schoology":true,"campus":true,"carmen":false,"dublinGpa":true,"osuGpa":false,"admin":false}}}
            """
        case "/api/status":
            XCTAssertTrue(request.value(forHTTPHeaderField: "Cookie") == name + "=fixture")
            body = #"{"authenticated":true,"connected":false}"#
        case "/api/auth/logout", "/api/auth/logout-all":
            XCTAssertTrue(request.value(forHTTPHeaderField: "Cookie") == name + "=fixture")
            headers["Set-Cookie"] = secure ? "\(name)=; Path=/"
                : "\(name)=fixture; Expires=Wed, 01 Jan 2031 00:00:00 GMT; Max-Age=0, other=x"
            body = #"{"ok":true}"#
        case "/api/carmen/start":
            status = 503
            body = #"{"error":"portalUnavailable","retryAfter":12}"#
        case "/api/campus/start":
            status = 206
            body = #"{"url":"https://example.org","expires":123}"#
        case "/api/scan/read-batch":
            body = #"{"results":[{"ok":true,"value":{"data":{},"next":false}}]}"#
        case "/api/admin/overview":
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        default:
            XCTFail("Unexpected Worker path")
            status = 404
            body = "{}"
        }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}
