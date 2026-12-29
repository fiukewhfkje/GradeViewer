import Foundation
import XCTest
@testable import GradeCore

@MainActor
final class WranglerIntegrationTests: XCTestCase {
    private let environment = ProcessInfo.processInfo.environment

    private func localURL() throws -> URL {
        let urlString = environment["GV_WRANGLER_URL"].flatMap { $0.isEmpty ? nil : $0 }
        try XCTSkipIf(urlString == nil, "Set GV_WRANGLER_URL to run live Wrangler E2E integration tests")
        let url = try XCTUnwrap(urlString.flatMap(URL.init(string:)))
        guard url.scheme == "http", ["127.0.0.1", "localhost"].contains(url.host),
              url.user == nil, url.password == nil, url.port != nil else {
            throw RequestError(code: "originRejected")
        }
        return url
    }

    private func expectError(
        _ code: String, status: Int, file: StaticString = #filePath, line: UInt = #line,
        _ operation: () async throws -> Void
    ) async throws {
        do {
            try await operation()
            XCTFail("Expected \(code)", file: file, line: line)
        } catch let error as RequestError {
            XCTAssertEqual(error.code, code, file: file, line: line)
            XCTAssertEqual(error.status, status, file: file, line: line)
        }
    }

    func testAnonymousStatusAndOriginGuard() async throws {
        let url = try localURL()
        let client = HostedAPIClient(baseURL: url, tokenStore: InMemorySessionStore())
        let status = try await client.status()
        XCTAssertFalse(status.authenticated)
        XCTAssertEqual(status.auth, AuthCapabilities(password: true, emailCode: true))

        var request = URLRequest(url: url.appendingPathComponent("api/auth/login"))
        request.httpMethod = "POST"
        request.httpBody = Data("{}".utf8)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let (body, response) = try await session.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 403)
        let result = try JSONDecoder().decode(JSONRow.self, from: body)
        XCTAssertEqual(result["error"]?.stringValue, "originRejected")
    }

    func testHostedLifecycle() async throws {
        let url = try localURL()
        let ownerTokens = InMemorySessionStore()
        let owner = HostedAPIClient(baseURL: url, tokenStore: ownerTokens)
        _ = try await owner.login(
            email: environment["GV_OWNER_EMAIL"] ?? "owner@example.com",
            password: environment["GV_OWNER_PASSWORD"] ?? "owner-e2e-password-123456"
        )
        let origin = await owner.currentOrigin()
        XCTAssertTrue(ownerTokens.loadToken(for: origin)?.isEmpty == false)
        let initial = try await owner.status()
        XCTAssertTrue(initial.authenticated)
        XCTAssertEqual(initial.user?.role, .owner)
        XCTAssertEqual(initial.user?.features.admin, true)
        XCTAssertEqual(initial.user?.features.carmen, true)
        XCTAssertEqual(initial.user?.features.osuGpa, true)
        let overview = try await owner.adminOverview()
        XCTAssertGreaterThanOrEqual(overview.approvedCount, 1)
        XCTAssertEqual(overview.maxUsers, 20)
        XCTAssertEqual(overview.browser.maxConcurrent, 3)

        let email = "friend-\(UUID().uuidString.lowercased())@example.com"
        let password = "friend-pass-12"
        let invite = try await owner.adminInviteUser(email: email, features: .init(
            schoology: true, campus: true, carmen: false, dublinGpa: true, osuGpa: false
        ))
        let id = invite.user.id
        let tokens = InMemorySessionStore()
        let friend = HostedAPIClient(baseURL: url, tokenStore: tokens)
        let setupCheck = try await friend.checkEmail(email: email)
        XCTAssertEqual(setupCheck.step, .setPassword)
        XCTAssertEqual(setupCheck.mode, .setup)
        XCTAssertEqual(setupCheck.email, email)
        let accepted = try await friend.setPassword(email: email, password: password)
        XCTAssertEqual(accepted.user.id, id)
        try await expectError("passwordAlreadySet", status: 409) {
            _ = try await friend.setPassword(email: email, password: password)
        }
        let passwordCheck = try await friend.checkEmail(email: email)
        XCTAssertEqual(passwordCheck.step, .password)
        let status = try await friend.status()
        XCTAssertEqual(status.user?.features, .memberDefault)
        try await expectError("adminRequired", status: 403) { _ = try await friend.adminOverview() }
        try await expectError("featureDisabled", status: 403) { _ = try await friend.portalSnapshot(.carmen) }

        try await friend.logout()
        try await checkImport(friend, id: id, email: email, password: password)
        let after = try await owner.status()
        XCTAssertEqual(after.user?.id, initial.user?.id)
        XCTAssertEqual(after.portals, initial.portals)
        XCTAssertEqual(after.account, initial.account)
        XCTAssertEqual(after.schoologyConnected, false)
        XCTAssertEqual(after.revision, initial.revision)

        try await checkAccountSecurity(friend, tokens: tokens, email: email, password: password)
        for enabled in [false, true] {
            let updated = try await owner.adminUpdateUser(userId: id, features: .init(dublinGpa: enabled))
            XCTAssertEqual(updated.user.features.dublinGpa, enabled)
        }
        for approved in [false, true] {
            let updated = try await owner.adminUpdateUser(userId: id, approved: approved)
            XCTAssertEqual(updated.user.approved, approved)
        }
        let reset = try await owner.allowPasswordReset(userId: id)
        XCTAssertEqual(reset.user.passwordResetAllowed, true)
        XCTAssertNotNil(reset.user.passwordResetExpiresAt)
        let canceled = try await owner.cancelPasswordReset(userId: id)
        XCTAssertNil(canceled.user.passwordResetAllowed)
        let postCancelCheck = try await friend.checkEmail(email: email)
        XCTAssertEqual(postCancelCheck.step, .password)
        _ = try await owner.allowPasswordReset(userId: id)
        let resetCheck = try await friend.checkEmail(email: email)
        XCTAssertEqual(resetCheck.step, .setPassword)
        XCTAssertEqual(resetCheck.mode, .reset)
        XCTAssertEqual(resetCheck.email, email)
        try await expectError("passwordSetupRequired", status: 409) {
            _ = try await friend.login(email: email, password: password)
        }
        _ = try await friend.setPassword(email: email, password: password)
        try await owner.adminDeleteUser(userId: id)
        let final = try await owner.adminOverview()
        XCTAssertFalse(final.users.contains { $0.id == id || $0.email == email })
    }

    private func checkImport(_ friend: HostedAPIClient, id: String, email: String, password: String) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { XCTAssertNoThrow(try FileManager.default.removeItem(at: root)) }
        let repository = LocalRepository(rootDirectory: root)
        let store = GradeViewerStore(api: friend, repository: repository)
        await store.login(email: email, password: password)
        XCTAssertEqual(store.status?.user?.id, id)
        XCTAssertNil(store.syncFeedback)

        let selection = ["1:100", "1:101"]
        let campus = MigrationPortalBackup(
            portal: "https://ohio.infinitecampus.org/campus/portal/students/dublin.jsp", selected: selection
        )
        let carmen = MigrationPortalBackup(portal: "https://osu.instructure.com", selected: ["101"])
        let rejected = try await friend.importBackup(.init(campus: campus, carmen: carmen))
        XCTAssertEqual(rejected.campus.error, "schoologyFirst")
        XCTAssertEqual(rejected.carmen.status, "disabled")

        let term = Term(id: "t", name: "Fall")
        var course = Course(id: "schoology:1", title: "Math", term: term, fields: ["provider": "schoology"])
        course.history = [.init(id: "h", date: 1234, grade: .init(percent: 90), provider: "schoology")]
        let hidden = Course(id: "carmen:1", title: "OSU", term: term, fields: ["provider": "carmen"])
        let scenario = Scenario(scores: ["a": 98])
        let saved = SavedState(
            primaryLms: .carmen, account: "student-beta", courses: [course, hidden],
            scenarios: [course.id: scenario, hidden.id: scenario], carmenGpa: .init()
        )
        let payload = MigrationPayload(
            exportedAt: 1234,
            local: .init(saved: saved, appearance: .init(theme: "dark", gradeOrder: "letter", courseDensity: "compact")),
            credentials: .init(schoology: .init(key: "beta", secret: "beta-secret"), campus: campus, carmen: carmen)
        )
        let archive = try encryptMigrationBackup(payload, passphrase: password)
        _ = try await store.importGvpack(rawText: archive, passphrase: password)
        let status = try await friend.status()
        XCTAssertEqual(status.schoologyConnected, true)
        XCTAssertEqual(status.portals?.campus?.selected, selection)
        XCTAssertEqual(status.portals?.campus?.needsReconnect, true)
        XCTAssertNil(status.portals?.carmen)
        let restored = try await repository.loadActive(userId: id)
        XCTAssertTrue(restored == store.saved)
        XCTAssertEqual(store.saved.courses.map(\.id), [course.id])
        XCTAssertTrue(store.saved.courses.first?.history == course.history)
        XCTAssertTrue(store.saved.scenarios == [course.id: scenario])
        XCTAssertNil(store.saved.carmenGpa)
        XCTAssertEqual(store.saved.primaryLms, .schoology)
        let appearance = try await repository.loadAppearance(userId: id)
        XCTAssertEqual(appearance, .init(theme: .dark, gradeOrder: .letter, courseDensity: .compact))
        await store.flushWorkspaceSync()
        let synced = try await friend.fetchWorkspace(expectedUserId: id)
        XCTAssertEqual(synced.revision, 1)
        XCTAssertEqual(synced.saved?.courses.map(\.id), [course.id])
        XCTAssertEqual(synced.saved?.courses.first?.history, course.history)
        XCTAssertEqual(synced.appearance?.theme, "dark")
    }

    private func checkAccountSecurity(
        _ friend: HostedAPIClient, tokens: InMemorySessionStore, email: String, password: String
    ) async throws {
        let newPassword = "friend-new-pass-123"
        try await friend.changePassword(currentPassword: password, newPassword: newPassword)
        try await friend.logout()
        try await expectError("invalidPassword", status: 401) {
            _ = try await friend.login(email: email, password: password)
        }
        _ = try await friend.login(email: email, password: newPassword)
        try await friend.logout()
        let challenge = try await friend.requestCode(email: email)
        let verified = try await friend.verifyCode(email: email, code: XCTUnwrap(challenge.devCode))
        XCTAssertEqual(verified.user.email, email)
        let cleared = try await friend.clearData()
        let resetId = try XCTUnwrap(cleared.resetId)
        XCTAssertFalse(resetId.isEmpty)
        let status = try await friend.status()
        XCTAssertEqual(status.resetId, resetId)
        XCTAssertEqual(status.portals?.campus?.selected, [])
        XCTAssertEqual(status.schoologyConnected, false)
        let origin = await friend.currentOrigin()
        let previous = try XCTUnwrap(tokens.loadToken(for: origin))
        try await friend.logout()
        XCTAssertTrue(tokens.loadToken(for: origin) == nil)
        let anonymous = try await friend.status()
        XCTAssertFalse(anonymous.authenticated)
        tokens.saveToken(previous, for: origin)
        let replay = try await friend.status()
        XCTAssertFalse(replay.authenticated)
        tokens.deleteToken(for: origin)
    }
}
