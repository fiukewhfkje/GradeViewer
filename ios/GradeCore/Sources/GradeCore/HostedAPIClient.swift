import Foundation

public struct RequestError: Error, Equatable, Sendable {
    public let code: String
    public let retryAfter: Double?
    public let status: Int?
    public let provider: String?
    public let revision: Int?

    var sessionRejected: Bool { code == "signInRequired" || status == 401 }

    public init(code: String, retryAfter: Double? = nil, status: Int? = nil, provider: String? = nil, revision: Int? = nil) {
        self.code = code
        self.retryAfter = retryAfter
        self.status = status
        self.provider = provider
        self.revision = revision
    }
}

public enum FeedbackTone: String, Equatable, Sendable {
    case offline, error, cooldown
}

public struct RequestFeedback: Equatable, Sendable {
    public let tone: FeedbackTone
    public let message: String

    public init(tone: FeedbackTone, message: String) {
        self.tone = tone
        self.message = message
    }
}

public let offlineMessage = "Can’t reach your site right now — you may be offline or on restricted Wi-Fi."

private let messages = [
    "compatibilityUnavailable": "Connect Carmen to collect a compatibility report.",
    "portalRequestBlocked": "Carmen rejected GradeViewer’s connection check. Your browser sign-in may still be active. Details were saved for troubleshooting.",
    "portalTimeout": "The grade service took too long to respond. Your saved grades are retained.",
    "malformedCanvas": "Carmen returned an unsupported response. Your saved grades are retained.",
    "portalTooLarge": "The course data exceeds the supported sync limit. Your saved grades are retained.",
    "portalTooManyCourses": "This account has more courses than the supported sync limit.",
    "portalChooseStudent": "Choose your district and open Campus Student in the sign-in window, then finish connecting.",
    "invalidCampusURL": "Enter your district’s Campus Student sign-in address.",
    "schoologyFirst": "Connect Schoology before adding Infinite Campus classes.",
    "portalConnectRequired": "Connect Infinite Campus in Settings first.",
    "portalMaintenanceAutomatic": "Session checks are automatic. Reload to see the updated Settings.",
    "portalSignInRequired": "Reconnect Infinite Campus to refresh your grades. Your saved grades are retained.",
    "portalSignInExpired": "That sign-in window expired. Start a new sign-in.",
    "portalBrowserCaptureFailed": "GradeViewer couldn’t read the temporary sign-in browser. Retry the connection check.",
    "portalSessionUnverified": "Campus Student opened, but GradeViewer couldn’t verify its session. Retry the connection check.",
    "portalVerificationUnavailable": "Infinite Campus is temporarily unavailable. Your saved grades are still available. Retry the connection check when Campus is back.",
    "campusMaintenance": "Infinite Campus is undergoing maintenance. Try again after maintenance ends. Your saved grades are still available.",
    "portalAccountChanged": "This is a different Infinite Campus student. Disconnect Infinite Campus before switching students.",
    "portalDisconnectFirst": "Disconnect Infinite Campus before changing districts.",
    "campusIdentityUnsupported": "This district returned an unsupported student identity. The connection was not changed.",
    "malformedCampus": "Infinite Campus returned an unsupported response. Your saved grades are retained.",
    "portalUnavailable": "Infinite Campus is temporarily unavailable. Try again when Campus is back. Your saved grades are still available.",
    "portalAccessDenied": "Infinite Campus denied access. Your saved grades are retained.",
    "portalRateLimited": "Infinite Campus is limiting requests. Please wait and retry.",
    "portalBrowserBudget": "GradeViewer’s daily sign-in allowance is used up. It resets at midnight UTC.",
    "portalBrowserDailyLimit": "Cloudflare’s daily browser time is used up. It resets at midnight UTC.",
    "portalBrowserRateLimited": "Cloudflare is limiting new sign-in browsers. Wait a moment and try again.",
    "browserUnavailable": "GradeViewer couldn’t prepare the sign-in browser. Please try again.",
    "portalPasswordChanged": "Your session changed. Reconnect Infinite Campus.",
    "portalMultipleStudents": "Multiple students were found in Infinite Campus. Single-student accounts are supported right now.",
    "portalSignInInProgress": "Finish or cancel your active sign-in before importing a backup.",
    "purgePending": "That account is currently being removed. Try again in a moment.",
    "purgeFailed": "Couldn’t finish deleting that account’s vault because a sign-in browser is still closing. Try again in a moment.",
    "requestTooLarge": "That request is too large. Try importing a smaller backup file.",
    "userNotFound": "That account was not found.",
    "visibilityAccountChanged": "Your Schoology account changed. Refresh before hiding or restoring classes.",
    "originRejected": "That server address isn’t allowed. Check your Server Connection settings.",
    "networkUnavailable": offlineMessage,
    "signInRequired": "Sign in with your email to continue.",
    "inviteRequired": "GradeViewer is invite-only. Ask the host to approve your email.",
    "invalidEmail": "Enter a valid email address.",
    "invalidPassword": "That email or password wasn’t accepted.",
    "passwordTooShort": "Choose a password with at least 12 characters.",
    "invalidPasswordFormat": "Choose a password between 12 and 256 characters.",
    "passwordSetupRequired": "Create your password before signing in.",
    "passwordAlreadySet": "This account already has a password. Sign in with your password or ask your host to allow a reset.",
    "ownerPasswordNotConfigured": "Set the OWNER_PASSWORD secret on your Cloudflare Worker to sign in with a password.",
    "ownerCannotReset": "The owner password is managed by the Cloudflare Worker secret.",
    "userNotApproved": "Restore access for this user before allowing a password reset.",
    "invalidCode": "That verification code wasn’t accepted. Check the code and try again.",
    "codeExpired": "That verification code expired. Request a new code.",
    "codeRateLimited": "Wait a moment before requesting another code.",
    "featureDisabled": "This feature isn’t enabled for your account.",
    "adminRequired": "Admin access is required.",
    "userLimitReached": "The invite list has reached its user limit.",
    "userAlreadyExists": "That email is already on the invite list.",
    "cannotModifySelf": "You can’t revoke or remove your own owner account.",
    "portalBrowserBusy": "Another sign-in browser is active right now. Try again in a moment.",
    "portalBrowserMonthlyLimit": "The shared monthly sign-in browser limit was reached. It resets on the 1st of the month.",
    "emailDeliveryUnavailable": "Email sign-in delivery isn’t configured on this server yet.",
    "serverConfigRequired": "This hosted deployment is missing required server configuration.",
    "visibilityLimit": "Up to 512 course visibility choices can be saved.",
    "invalidBackupFile": "That file isn’t a valid GradeViewer backup (.gvpack).",
    "invalidBackupPassword": "That backup password wasn’t accepted. Use the app password you entered when exporting.",
    "backupTooLarge": "That backup file is too large to import (max 10 MB).",
    "loginLimited": "Too many attempts. Please wait before trying again.",
    "resetBusy": "A sign-in is finishing. Try clearing your data again in a moment.",
    "schoologyCredentialsRejected": "Schoology did not accept the API keys. Verify your key and secret in Schoology and try again.",
    "schoologyAccessDenied": "Schoology denied API access. Check that your school allows personal API keys.",
    "disconnectBeforeSwitchingAccounts": "Disconnect your existing provider connection before switching to a different account.",
    "reenterSchoologyKeys": "GradeViewer couldn’t read the saved Schoology keys. Enter your key and secret again to reconnect.",
    "rateLimited": "Schoology is limiting requests. Your saved data is retained.",
    "providerUnavailable": "Schoology is unavailable. Your saved data is retained.",
    "malformedProvider": "Schoology returned an unsupported response. Your saved data is retained.",
    "malformed": "Schoology returned an unsupported response. Your saved data is retained.",
    "storageFailed": "Couldn’t save grades on this iPhone. Free some storage and try again.",
    "incompleteSnapshot": "The snapshot was incomplete. Your saved data is retained.",
    "workspaceConflict": "Your workspace was updated on another device. Syncing the latest changes now.",
    "workspaceAccountMismatch": "This synced workspace belongs to a different account. Your local data was not replaced.",
    "identityMismatch": "Your session changed. Sign in again to sync your workspace.",
]

public func errorMessage(_ error: Error) -> String {
    let request = error as? RequestError
    let code = request?.code ?? (error as? MigrationError)?.rawValue ?? (error as? RepositoryError)?.rawValue
    let message = code.flatMap { messages[$0] }
        ?? "Unable to complete this request. Your saved data is retained."
    guard request?.provider == "carmen" else { return message }
    return message
        .replacingOccurrences(of: "Campus Student", with: "CarmenCanvas")
        .replacingOccurrences(of: "when Campus is back", with: "when Carmen is back")
        .replacingOccurrences(of: "Infinite Campus", with: "Carmen")
}

public func isOffline(_ error: Error) -> Bool {
    (error as? RequestError)?.code == "networkUnavailable" || error is URLError
}

public func requestFeedback(_ error: Error) -> RequestFeedback {
    if isOffline(error) { return .init(tone: .offline, message: offlineMessage) }
    let limited = (error as? RequestError)?.code == "rateLimited"
    return .init(tone: limited ? .cooldown : .error, message: errorMessage(error))
}

public enum ConnectionTone: String, Equatable, Sendable {
    case neutral, connected, error
}

public func portalHealth(
    status: PortalStatus?, provider: PortalProvider = .carmen
) -> (label: String, tone: ConnectionTone) {
    guard let status, status.connected else { return ("Set up", .neutral) }
    if status.needsReconnect { return (provider == .campus ? "Sign-in needed" : "Disconnected", .error) }
    if let fault = status.diagnostics?.currentFailure,
       (provider == .campus && fault.category == "authentication") ||
        fault.category == "accessDenied" || fault.category == "requestBlocked" ||
        fault.trigger == .alarm || fault.stage == .browser ||
        (fault.stage == .profile && (fault.httpStatus != nil || fault.category == "network" || fault.category == "timeout")) {
        return provider == .campus ? ("Check delayed", .neutral) : ("Disconnected", .error)
    }
    return ("Connected", .connected)
}

public func resultValue<T: Codable & Sendable>(_ result: ApiResult<T>, provider: String? = nil) throws -> T {
    switch result {
    case .ok(let value, _): return value
    case .failure(let error, let status, let retryAfter):
        throw RequestError(code: error, retryAfter: retryAfter, status: status, provider: provider)
    }
}

public let defaultServerURL = URL(string: "https://gradeviewer.fiukewhfkje.workers.dev")!

public func validWorkerPassword(_ password: String) -> Bool {
    let units = password.utf16.count
    return units >= 12
        && units <= 256
        && !password.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
}

private final class RejectRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

public actor HostedAPIClient {
    private var baseURL: URL
    private var originGeneration = 0
    private let tokenStore: any SessionTokenStoring
    private let session: URLSession

    public init(
        baseURL: URL = defaultServerURL,
        tokenStore: any SessionTokenStoring = KeychainSessionStore(),
        session: URLSession? = nil
    ) {
        self.baseURL = Self.originURL(baseURL) ?? baseURL
        self.tokenStore = tokenStore
        if let session {
            self.session = session
        } else {
            let config = URLSessionConfiguration.ephemeral
            config.httpShouldSetCookies = false
            config.httpCookieStorage = nil
            config.requestCachePolicy = .reloadIgnoringLocalCacheData
            config.urlCache = nil
            self.session = URLSession(configuration: config)
        }
    }

    static func originURL(_ url: URL) -> URL? {
        guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased(), !host.isEmpty,
              url.user == nil, url.password == nil,
              scheme == "https" || (scheme == "http" && ["localhost", "127.0.0.1"].contains(host))
        else { return nil }
        var origin = URLComponents()
        origin.scheme = scheme
        origin.host = host
        if url.port != (scheme == "https" ? 443 : 80) { origin.port = url.port }
        return origin.url
    }

    public func setBaseURL(_ url: URL) throws {
        guard let origin = Self.originURL(url) else { throw RequestError(code: "originRejected") }
        originGeneration += 1
        baseURL = origin
    }

    public func currentBaseURL() -> URL { baseURL }
    public func currentOrigin() -> String { Self.originURL(baseURL)?.absoluteString ?? "" }
    public func hasSessionToken() -> Bool { tokenStore.loadToken(for: currentOrigin()) != nil }
    public func clearLocalSessionToken() throws {
        originGeneration += 1
        try tokenStore.deleteToken(for: currentOrigin())
    }

    private func captureCookie(_ response: HTTPURLResponse, name: String, origin: String) throws {
        guard let header = response.value(forHTTPHeaderField: "Set-Cookie") else { return }
        let separated = header.replacingOccurrences(
            of: #",(?=\s*[^=;,\s]+=)"#, with: "\n", options: .regularExpression
        )
        for cookie in separated.split(whereSeparator: \.isNewline) {
            let fields = cookie.split(separator: ";").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            guard let pair = fields.first, pair.hasPrefix(name + "=") else { continue }
            let token = String(pair.dropFirst(name.count + 1))
            let expired = fields.dropFirst().contains { field in
                guard field.lowercased().hasPrefix("max-age") else { return false }
                let parts = field.split(separator: "=", maxSplits: 1)
                guard parts.count == 2, let seconds = Int(parts[1].trimmingCharacters(in: .whitespaces)) else {
                    return false
                }
                return seconds <= 0
            }
            if token.isEmpty || expired {
                try tokenStore.deleteToken(for: origin)
            } else {
                try tokenStore.saveToken(token, for: origin)
            }
        }
    }

    private func request<T: Decodable>(
        _ path: String,
        body: Data? = nil,
        headers: [String: String] = [:]
    ) async throws -> T {
        try Task.checkCancellation()
        guard let server = Self.originURL(baseURL) else { throw RequestError(code: "originRejected") }
        let generation = originGeneration
        let origin = server.absoluteString
        let name = server.scheme == "https" ? "__Host-gradeviewer-hosted" : "gradeviewer-hosted"
        let timeout: TimeInterval = ["campus/start", "carmen/start", "account/import-backup", "scan/start", "refresh/start"].contains(path) ? 75 : 35
        var request = URLRequest(url: server.appendingPathComponent("api/" + path),
                                 cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpShouldHandleCookies = false
        if let token = tokenStore.loadToken(for: origin) {
            request.setValue(name + "=" + token, forHTTPHeaderField: "Cookie")
        }
        for (field, value) in headers {
            request.setValue(value, forHTTPHeaderField: field)
        }
        if let body {
            request.httpMethod = "POST"
            request.httpBody = body
            request.setValue(origin, forHTTPHeaderField: "Origin")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request, delegate: RejectRedirects())
        } catch is URLError {
            throw RequestError(code: "networkUnavailable")
        }
        guard !Task.isCancelled, generation == originGeneration, currentOrigin() == origin else { throw RequestError(code: "accountChanged") }
        guard let http = response as? HTTPURLResponse else { throw RequestError(code: "invalidResponse") }
        let status = http.statusCode
        let invalid = RequestError(code: "invalidResponse", status: status)
        guard status != 206 else { throw invalid }
        let decoder = JSONDecoder()
        if !(200..<300).contains(status) {
            guard let value = try? decoder.decode(JSONValue.self, from: data) else { throw invalid }
            throw RequestError(code: value.objectValue?["error"]?.stringValue ?? "requestFailed",
                               retryAfter: value.objectValue?["retryAfter"]?.doubleValue, status: status,
                               provider: path.hasPrefix("carmen/") ? "carmen" : nil,
                               revision: value.objectValue?["revision"]?.doubleValue.map(Int.init))
        }
        let value: T
        do { value = try decoder.decode(T.self, from: data) }
        catch { throw invalid }
        try captureCookie(http, name: name, origin: origin)
        if ["auth/login", "auth/set-password", "auth/verify-code", "auth/logout", "auth/logout-all"].contains(path) { originGeneration += 1 }
        return value
    }

    private func post<T: Decodable>(_ path: String, _ body: JSONRow = [:]) async throws -> T {
        try await request(path, body: JSONEncoder().encode(body))
    }

    public func status() async throws -> HostedStatus {
        try await request("status")
    }

    public func login(email: String, password: String) async throws -> VerifyCodeResponse {
        try await post("auth/login", ["email": .string(email), "password": .string(password)])
    }

    public func checkEmail(email: String) async throws -> CheckEmailResponse {
        try await post("auth/check-email", ["email": .string(email)])
    }

    public func setPassword(email: String, password: String) async throws -> VerifyCodeResponse {
        try await post("auth/set-password", ["email": .string(email), "password": .string(password)])
    }

    public func requestCode(email: String) async throws -> RequestCodeResponse {
        try await post("auth/request-code", ["email": .string(email)])
    }

    public func verifyCode(email: String, code: String) async throws -> VerifyCodeResponse {
        try await post("auth/verify-code", ["email": .string(email), "code": .string(code)])
    }

    @discardableResult
    public func changePassword(currentPassword: String? = nil, newPassword: String) async throws -> OkResponse {
        var body: JSONRow = ["newPassword": .string(newPassword)]
        if let currentPassword, !currentPassword.isEmpty {
            body["currentPassword"] = .string(currentPassword)
        }
        return try await post("auth/password", body)
    }

    @discardableResult
    public func logout() async throws -> OkResponse {
        try await post("auth/logout")
    }

    @discardableResult
    public func logoutAll() async throws -> OkResponse {
        try await post("auth/logout-all")
    }

    public func clearData() async throws -> ClearDataResponse {
        try await post("account/clear-data")
    }

    public func adminOverview() async throws -> AdminOverview {
        try await request("admin/overview")
    }

    public func allowPasswordReset(userId: String) async throws -> AdminUserResponse {
        try await post("admin/users/allow-reset", ["userId": .string(userId)])
    }

    public func cancelPasswordReset(userId: String) async throws -> AdminUserResponse {
        try await post("admin/users/cancel-reset", ["userId": .string(userId)])
    }

    @discardableResult
    public func adminDeleteUser(userId: String) async throws -> OkResponse {
        try await post("admin/users/delete", ["userId": .string(userId)])
    }

    public func refreshStart(body: JSONRow) async throws -> RefreshStart {
        try await post("refresh/start", body)
    }

    public func scanStart(body: JSONRow) async throws -> SnapshotStart {
        try await post("scan/start", body)
    }

    public func scanRoots(scan: String) async throws -> ScanRootsResponse {
        try await post("scan/roots", ["scan": .string(scan)])
    }

    @discardableResult
    public func scanReuse(scan: String, sections: [String]) async throws -> OkResponse {
        try await post("scan/reuse", ["scan": .string(scan), "sections": .array(sections.map(JSONValue.string))])
    }

    public func scanCommit(scan: String) async throws -> ScanCommitResponse {
        try await post("scan/commit", ["scan": .string(scan)])
    }

    @discardableResult
    public func scanCancel(scan: String) async throws -> OkResponse {
        try await post("scan/cancel", ["scan": .string(scan)])
    }

    public func updateCourseVisibility(body: JSONRow) async throws -> SchoologyVisibility {
        try await post("course-visibility", body)
    }

    @discardableResult
    public func disconnectSchoology() async throws -> OkResponse {
        try await post("schoology/disconnect")
    }

    public func portalStart(_ provider: PortalProvider) async throws -> PortalLogin {
        try await post("\(provider.rawValue)/start")
    }

    public func portalProgress(_ provider: PortalProvider, attempt: String, retry: Bool = false) async throws -> SignInProgress {
        try await post("\(provider.rawValue)/progress", ["attempt": .string(attempt), "retry": .bool(retry)])
    }

    public func portalFinish(_ provider: PortalProvider) async throws -> SignInProgress {
        try await post("\(provider.rawValue)/finish")
    }

    @discardableResult
    public func portalCancel(_ provider: PortalProvider, attempt: String? = nil) async throws -> OkResponse {
        try await post("\(provider.rawValue)/cancel", attempt.map { ["attempt": .string($0)] } ?? [:])
    }

    public func portalCourses(_ provider: PortalProvider) async throws -> PortalCoursesResponse {
        try await post("\(provider.rawValue)/courses")
    }

    @discardableResult
    public func portalSelect(_ provider: PortalProvider, selected: [String]) async throws -> OkResponse {
        try await post("\(provider.rawValue)/select", ["selected": .array(selected.map(JSONValue.string))])
    }

    public func portalSnapshot(_ provider: PortalProvider) async throws -> PortalSnapshot {
        try await post("\(provider.rawValue)/snapshot")
    }

    @discardableResult
    public func portalDisconnect(_ provider: PortalProvider) async throws -> OkResponse {
        try await post("\(provider.rawValue)/disconnect")
    }

    public func carmenCompatibilityReport() async throws -> JSONRow? {
        try await request("carmen/compatibility")
    }

    public func importBackup(_ credentials: MigrationCredentialsBackup) async throws -> ImportBackupResponse {
        try await request("account/import-backup", body: JSONEncoder().encode(credentials))
    }

    public func fetchWorkspace(expectedUserId: String? = nil) async throws -> SyncedWorkspaceResponse {
        let headers = expectedUserId.flatMap { $0.isEmpty ? nil : ["X-Workspace-User": $0] } ?? [:]
        return try await request("workspace", headers: headers)
    }

    public func saveWorkspace(_ body: SaveWorkspaceRequest, expectedUserId: String? = nil) async throws -> SaveWorkspaceResponse {
        let lean = SaveWorkspaceRequest(
            baseRevision: body.baseRevision,
            saved: body.saved,
            appearance: body.appearance
        )
        let headers = expectedUserId.flatMap { $0.isEmpty ? nil : ["X-Workspace-User": $0] } ?? [:]
        return try await request("workspace", body: JSONEncoder().encode(lean), headers: headers)
    }

    private struct AdminBody: Encodable {
        var email: String?
        var userId: String?
        var approved: Bool?
        var features: EditableUserFeatures?
    }

    public func adminInviteUser(email: String, features: EditableUserFeatures? = nil) async throws -> AdminUserResponse {
        let body = AdminBody(email: email, features: features)
        return try await request("admin/users/invite", body: JSONEncoder().encode(body))
    }

    @discardableResult
    public func adminUpdateUser(
        userId: String, approved: Bool? = nil, features: EditableUserFeatures? = nil
    ) async throws -> AdminUserResponse {
        let body = AdminBody(userId: userId, approved: approved, features: features)
        return try await request("admin/users/update", body: JSONEncoder().encode(body))
    }

    public func scanRead(
        scan: String, resource: String, section: String? = nil, extra: String? = nil, next: Bool = false
    ) async throws -> ScanPage {
        var body: JSONRow = ["scan": .string(scan), "resource": .string(resource), "next": .bool(next)]
        body["section"] = section.map(JSONValue.string)
        body["extra"] = extra.map(JSONValue.string)
        return try await post("scan/read", body)
    }

    public func scanReadBatch(scan: String, jobs: [ScanJob]) async throws -> [ApiResult<ScanPage>] {
        struct Batch: Encodable {
            let scan: String
            let jobs: [ScanJob]
        }
        struct Response: Decodable {
            let results: [ApiResult<ScanPage>]
        }
        let body = try JSONEncoder().encode(Batch(scan: scan, jobs: jobs))
        let response: Response = try await request("scan/read-batch", body: body)
        guard response.results.count == jobs.count else { throw RequestError(code: "malformed") }
        return response.results
    }
}
