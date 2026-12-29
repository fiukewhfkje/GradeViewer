import Foundation

public enum UserRole: String, Codable, Hashable, Sendable {
    case owner
    case member
}

public struct UserFeatures: Codable, Hashable, Sendable {
    public var schoology: Bool
    public var campus: Bool
    public var carmen: Bool
    public var dublinGpa: Bool
    public var osuGpa: Bool
    public var admin: Bool

    public init(
        schoology: Bool,
        campus: Bool,
        carmen: Bool,
        dublinGpa: Bool,
        osuGpa: Bool,
        admin: Bool
    ) {
        self.schoology = schoology
        self.campus = campus
        self.carmen = carmen
        self.dublinGpa = dublinGpa
        self.osuGpa = osuGpa
        self.admin = admin
    }

    public static let ownerDefault = UserFeatures(
        schoology: true,
        campus: true,
        carmen: true,
        dublinGpa: true,
        osuGpa: true,
        admin: true
    )

    public static let memberDefault = UserFeatures(
        schoology: true,
        campus: true,
        carmen: false,
        dublinGpa: true,
        osuGpa: false,
        admin: false
    )
}

public struct EditableUserFeatures: Codable, Hashable, Sendable {
    public var schoology: Bool?
    public var campus: Bool?
    public var carmen: Bool?
    public var dublinGpa: Bool?
    public var osuGpa: Bool?

    public init(
        schoology: Bool? = nil,
        campus: Bool? = nil,
        carmen: Bool? = nil,
        dublinGpa: Bool? = nil,
        osuGpa: Bool? = nil
    ) {
        self.schoology = schoology
        self.campus = campus
        self.carmen = carmen
        self.dublinGpa = dublinGpa
        self.osuGpa = osuGpa
    }

    public static let memberDefault = EditableUserFeatures(
        schoology: true,
        campus: true,
        carmen: false,
        dublinGpa: true,
        osuGpa: false
    )
}

public struct HostedUser: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var email: String
    public var role: UserRole
    public var features: UserFeatures

    public init(id: String, email: String, role: UserRole, features: UserFeatures) {
        self.id = id
        self.email = email
        self.role = role
        self.features = features
    }
}

public struct ProviderFlags: Codable, Hashable, Sendable {
    public var schoology: Bool
    public var campus: Bool
    public var carmen: Bool

    public init(schoology: Bool = false, campus: Bool = false, carmen: Bool = false) {
        self.schoology = schoology
        self.campus = campus
        self.carmen = carmen
    }
}

public struct AdminUserSummary: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var email: String
    public var role: UserRole
    public var approved: Bool
    public var features: UserFeatures
    public var createdAt: Double
    public var lastSeenAt: Double?
    public var hasPassword: Bool?
    public var inviteExpiresAt: Double?
    public var providers: ProviderFlags

    public init(
        id: String,
        email: String,
        role: UserRole,
        approved: Bool,
        features: UserFeatures,
        createdAt: Double,
        lastSeenAt: Double? = nil,
        hasPassword: Bool? = nil,
        inviteExpiresAt: Double? = nil,
        providers: ProviderFlags = ProviderFlags()
    ) {
        self.id = id
        self.email = email
        self.role = role
        self.approved = approved
        self.features = features
        self.createdAt = createdAt
        self.lastSeenAt = lastSeenAt
        self.hasPassword = hasPassword
        self.inviteExpiresAt = inviteExpiresAt
        self.providers = providers
    }
}

public struct AuthCapabilities: Codable, Hashable, Sendable {
    public var password: Bool
    public var emailCode: Bool

    public init(password: Bool = true, emailCode: Bool = false) {
        self.password = password
        self.emailCode = emailCode
    }
}

public enum InviteMode: String, Codable, Hashable, Sendable {
    case activate
    case reset
}

public struct InviteInspectResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var email: String
    public var expiresAt: Double
    public var mode: InviteMode

    public init(ok: Bool = true, email: String, expiresAt: Double, mode: InviteMode) {
        self.ok = ok
        self.email = email
        self.expiresAt = expiresAt
        self.mode = mode
    }
}

public struct AdminInviteResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var user: AdminUserSummary
    public var inviteToken: String
    public var inviteExpiresAt: Double

    public init(ok: Bool = true, user: AdminUserSummary, inviteToken: String, inviteExpiresAt: Double) {
        self.ok = ok
        self.user = user
        self.inviteToken = inviteToken
        self.inviteExpiresAt = inviteExpiresAt
    }
}

public struct BrowserUsageOverview: Codable, Hashable, Sendable {
    public var month: String
    public var usedMs: Double
    public var limitMs: Double
    public var activeSessions: Int
    public var maxConcurrent: Int
    public var recoveries: Int
    public var interactiveLogins: Int

    public init(
        month: String,
        usedMs: Double,
        limitMs: Double,
        activeSessions: Int,
        maxConcurrent: Int,
        recoveries: Int,
        interactiveLogins: Int
    ) {
        self.month = month
        self.usedMs = usedMs
        self.limitMs = limitMs
        self.activeSessions = activeSessions
        self.maxConcurrent = maxConcurrent
        self.recoveries = recoveries
        self.interactiveLogins = interactiveLogins
    }
}

public enum EmailDeliveryMode: String, Codable, Hashable, Sendable {
    case resend
    case webhook
    case dev
    case unconfigured
}

public struct DeploymentOverview: Codable, Hashable, Sendable {
    public var host: String
    public var emailDelivery: EmailDeliveryMode
    public var originLocked: Bool

    public init(host: String, emailDelivery: EmailDeliveryMode, originLocked: Bool) {
        self.host = host
        self.emailDelivery = emailDelivery
        self.originLocked = originLocked
    }
}

public struct ActiveConnectionsCount: Codable, Hashable, Sendable {
    public var schoology: Int
    public var campus: Int
    public var carmen: Int

    public init(schoology: Int = 0, campus: Int = 0, carmen: Int = 0) {
        self.schoology = schoology
        self.campus = campus
        self.carmen = carmen
    }
}

public struct AdminOverview: Codable, Hashable, Sendable {
    public var deployment: DeploymentOverview
    public var maxUsers: Int
    public var approvedCount: Int
    public var activeConnections: ActiveConnectionsCount
    public var browser: BrowserUsageOverview
    public var users: [AdminUserSummary]

    public init(
        deployment: DeploymentOverview,
        maxUsers: Int,
        approvedCount: Int,
        activeConnections: ActiveConnectionsCount,
        browser: BrowserUsageOverview,
        users: [AdminUserSummary]
    ) {
        self.deployment = deployment
        self.maxUsers = maxUsers
        self.approvedCount = approvedCount
        self.activeConnections = activeConnections
        self.browser = browser
        self.users = users
    }
}

public enum CodeDeliveryMode: String, Codable, Hashable, Sendable {
    case email
    case webhook
    case dev
}

public struct RequestCodeResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var email: String
    public var expiresAt: Double
    public var resendAfterMs: Double
    public var delivery: CodeDeliveryMode
    public var devCode: String?

    public init(
        ok: Bool = true,
        email: String,
        expiresAt: Double,
        resendAfterMs: Double,
        delivery: CodeDeliveryMode,
        devCode: String? = nil
    ) {
        self.ok = ok
        self.email = email
        self.expiresAt = expiresAt
        self.resendAfterMs = resendAfterMs
        self.delivery = delivery
        self.devCode = devCode
    }
}

public struct VerifyCodeResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var user: HostedUser
    public var sessionExpires: Double

    public init(ok: Bool = true, user: HostedUser, sessionExpires: Double) {
        self.ok = ok
        self.user = user
        self.sessionExpires = sessionExpires
    }
}

public struct ImportBackupResponse: Codable, Hashable, Sendable {
    public struct SchoologyResult: Codable, Hashable, Sendable {
        public var status: String
        public var account: String?
        public var error: String?

        public init(status: String, account: String? = nil, error: String? = nil) {
            self.status = status
            self.account = account
            self.error = error
        }
    }

    public struct VisibilityResult: Codable, Hashable, Sendable {
        public var status: String
        public var count: Int

        public init(status: String, count: Int) {
            self.status = status
            self.count = count
        }
    }

    public struct PortalResult: Codable, Hashable, Sendable {
        public var status: String
        public var selectedCount: Int?
        public var error: String?

        public init(status: String, selectedCount: Int? = nil, error: String? = nil) {
            self.status = status
            self.selectedCount = selectedCount
            self.error = error
        }
    }

    public var ok: Bool
    public var account: String?
    public var revision: String
    public var schoology: SchoologyResult
    public var visibility: VisibilityResult
    public var campus: PortalResult
    public var carmen: PortalResult

    public init(
        ok: Bool = true,
        account: String? = nil,
        revision: String,
        schoology: SchoologyResult,
        visibility: VisibilityResult,
        campus: PortalResult,
        carmen: PortalResult
    ) {
        self.ok = ok
        self.account = account
        self.revision = revision
        self.schoology = schoology
        self.visibility = visibility
        self.campus = campus
        self.carmen = carmen
    }
}

public struct PortalStatus: Codable, Hashable, Sendable {
    public var connected: Bool
    public var needsReconnect: Bool
    public var selected: [String]
    public var maintenance: Bool?
    public var nextMaintenance: Double?
    public var lastKeepalive: Double?
    public var recentOutage: String?
    public var diagnostics: CarmenDiagnostics?
    public var compatibilityReportAvailable: Bool?
    public var recoveryBlocked: CarmenRecoveryStep?
    public var portal: String?
    public var lastVerified: Double?
    public var cooldown: Double?

    public init(
        connected: Bool,
        needsReconnect: Bool,
        selected: [String] = [],
        maintenance: Bool? = nil,
        nextMaintenance: Double? = nil,
        lastKeepalive: Double? = nil,
        recentOutage: String? = nil,
        diagnostics: CarmenDiagnostics? = nil,
        compatibilityReportAvailable: Bool? = nil,
        recoveryBlocked: CarmenRecoveryStep? = nil,
        portal: String? = nil,
        lastVerified: Double? = nil,
        cooldown: Double? = nil
    ) {
        self.connected = connected
        self.needsReconnect = needsReconnect
        self.selected = selected
        self.maintenance = maintenance
        self.nextMaintenance = nextMaintenance
        self.lastKeepalive = lastKeepalive
        self.recentOutage = recentOutage
        self.diagnostics = diagnostics
        self.compatibilityReportAvailable = compatibilityReportAvailable
        self.recoveryBlocked = recoveryBlocked
        self.portal = portal
        self.lastVerified = lastVerified
        self.cooldown = cooldown
    }
}

public struct PortalsStatusMap: Codable, Hashable, Sendable {
    public var campus: PortalStatus?
    public var carmen: PortalStatus?

    public init(campus: PortalStatus? = nil, carmen: PortalStatus? = nil) {
        self.campus = campus
        self.carmen = carmen
    }
}

public struct HostedStatus: Codable, Hashable, Sendable {
    public var authenticated: Bool
    public var connected: Bool
    public var schoologyConnected: Bool?
    public var auth: AuthCapabilities?
    public var user: HostedUser?
    public var account: String?
    public var sessionExpires: Double?
    public var revision: String?
    public var committedScan: String?
    public var cooldown: Double?
    public var refreshAvailableAt: Double?
    public var schoologyVisibility: SchoologyVisibility?
    public var portals: PortalsStatusMap?
    public var resetId: String?

    public init(
        authenticated: Bool,
        connected: Bool,
        schoologyConnected: Bool? = nil,
        auth: AuthCapabilities? = nil,
        user: HostedUser? = nil,
        account: String? = nil,
        sessionExpires: Double? = nil,
        revision: String? = nil,
        committedScan: String? = nil,
        cooldown: Double? = nil,
        refreshAvailableAt: Double? = nil,
        schoologyVisibility: SchoologyVisibility? = nil,
        portals: PortalsStatusMap? = nil,
        resetId: String? = nil
    ) {
        self.authenticated = authenticated
        self.connected = connected
        self.schoologyConnected = schoologyConnected
        self.auth = auth
        self.user = user
        self.account = account
        self.sessionExpires = sessionExpires
        self.revision = revision
        self.committedScan = committedScan
        self.cooldown = cooldown
        self.refreshAvailableAt = refreshAvailableAt
        self.schoologyVisibility = schoologyVisibility
        self.portals = portals
        self.resetId = resetId
    }
}

public enum PortalProvider: String, Codable, Hashable, Sendable, Identifiable {
    case campus
    case carmen

    public var id: String { rawValue }
}

public struct PortalLogin: Codable, Hashable, Sendable {
    public var url: String
    public var expires: Double
    public var attempt: String?

    public init(url: String, expires: Double, attempt: String? = nil) {
        self.url = url
        self.expires = expires
        self.attempt = attempt
    }
}

public struct SignInProgress: Codable, Hashable, Sendable {
    public var state: String
    public var firstConnection: Bool?

    public init(state: String, firstConnection: Bool? = nil) {
        self.state = state
        self.firstConnection = firstConnection
    }
}

public struct PortalCourseChoice: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var section: String
    public var title: String
    public var teacher: String

    public init(id: String, section: String, title: String, teacher: String) {
        self.id = id
        self.section = section
        self.title = title
        self.teacher = teacher
    }
}

public struct PortalCoursesResponse: Codable, Hashable, Sendable {
    public var courses: [PortalCourseChoice]
    public var selected: [String]

    public init(courses: [PortalCourseChoice], selected: [String]) {
        self.courses = courses
        self.selected = selected
    }
}

public struct PortalSnapshot: Codable, Hashable, Sendable {
    public var account: String
    public var courses: [SourceCourse]
    public var fetched: Double?

    public init(account: String, courses: [SourceCourse], fetched: Double? = nil) {
        self.account = account
        self.courses = courses
        self.fetched = fetched
    }
}

public struct ScanPage: Codable, Hashable, Sendable {
    public var data: JSONRow
    public var next: Bool
    public var owners: [String: String]?

    public init(data: JSONRow, next: Bool, owners: [String: String]? = nil) {
        self.data = data
        self.next = next
        self.owners = owners
    }
}

public enum ApiResult<T: Codable & Sendable>: Codable, Sendable {
    case ok(value: T, generation: Int?)
    case failure(error: String, status: Int, retryAfter: Double?)

    private enum CodingKeys: String, CodingKey {
        case ok, value, generation, error, status, retryAfter
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let ok = try c.decode(Bool.self, forKey: .ok)
        if ok {
            let value = try c.decode(T.self, forKey: .value)
            let gen = try c.decodeIfPresent(Int.self, forKey: .generation)
            self = .ok(value: value, generation: gen)
        } else {
            let error = try c.decode(String.self, forKey: .error)
            let status = try c.decode(Int.self, forKey: .status)
            let retryAfter = try c.decodeIfPresent(Double.self, forKey: .retryAfter)
            self = .failure(error: error, status: status, retryAfter: retryAfter)
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .ok(let value, let generation):
            try c.encode(true, forKey: .ok)
            try c.encode(value, forKey: .value)
            try c.encodeIfPresent(generation, forKey: .generation)
        case .failure(let error, let status, let retryAfter):
            try c.encode(false, forKey: .ok)
            try c.encode(error, forKey: .error)
            try c.encode(status, forKey: .status)
            try c.encodeIfPresent(retryAfter, forKey: .retryAfter)
        }
    }
}

public struct ScanJob: Codable, Hashable, Sendable {
    public var resource: String
    public var section: String
    public var extra: String?

    public init(resource: String, section: String, extra: String? = nil) {
        self.resource = resource
        self.section = section
        self.extra = extra
    }
}

public struct ScanRootsResponse: Codable, Sendable {
    public var sections: ScanPage
    public var grades: ApiResult<ScanPage>

    public init(sections: ScanPage, grades: ApiResult<ScanPage>) {
        self.sections = sections
        self.grades = grades
    }
}

public struct SnapshotPrefetched: Codable, Sendable {
    public var jobs: [ScanJob]
    public var results: [ApiResult<ScanPage>]

    public init(jobs: [ScanJob], results: [ApiResult<ScanPage>]) {
        self.jobs = jobs
        self.results = results
    }
}

public struct SnapshotStart: Codable, Sendable {
    public var scan: String
    public var account: String
    public var revision: String?
    public var roots: ScanRootsResponse?
    public var reused: [String]?
    public var prefetched: SnapshotPrefetched?

    public init(
        scan: String,
        account: String,
        revision: String? = nil,
        roots: ScanRootsResponse? = nil,
        reused: [String]? = nil,
        prefetched: SnapshotPrefetched? = nil
    ) {
        self.scan = scan
        self.account = account
        self.revision = revision
        self.roots = roots
        self.reused = reused
        self.prefetched = prefetched
    }
}

public struct RefreshStart: Codable, Sendable {
    public var status: HostedStatus
    public var schoology: ApiResult<SnapshotStart>?
    public var campus: ApiResult<PortalSnapshot>?
    public var carmen: ApiResult<PortalSnapshot>?

    public init(
        status: HostedStatus,
        schoology: ApiResult<SnapshotStart>? = nil,
        campus: ApiResult<PortalSnapshot>? = nil,
        carmen: ApiResult<PortalSnapshot>? = nil
    ) {
        self.status = status
        self.schoology = schoology
        self.campus = campus
        self.carmen = carmen
    }
}

public struct ScanCommitResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var revision: String?
    public var refreshDelay: Double?

    public init(ok: Bool, revision: String? = nil, refreshDelay: Double? = nil) {
        self.ok = ok
        self.revision = revision
        self.refreshDelay = refreshDelay
    }
}

public struct ClearDataResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var resetId: String?

    public init(ok: Bool = true, resetId: String? = nil) {
        self.ok = ok
        self.resetId = resetId
    }
}

public struct OkResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public init(ok: Bool = true) { self.ok = ok }
}

private let emailRegex = try! NSRegularExpression(pattern: "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")
private let inviteTokenRegex = try! NSRegularExpression(pattern: "^[A-Za-z0-9_-]{20,128}$")

public func normalizeEmail(_ value: String?) -> String? {
    guard let value else { return nil }
    let normalized = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard normalized.count >= 3 && normalized.count <= 254 else { return nil }
    let range = NSRange(normalized.startIndex..<normalized.endIndex, in: normalized)
    guard emailRegex.firstMatch(in: normalized, options: [], range: range) != nil else {
        return nil
    }
    return normalized
}

public func extractInviteToken(from input: String) -> String? {
    let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }

    func valid(_ candidate: String) -> String? {
        let range = NSRange(candidate.startIndex..<candidate.endIndex, in: candidate)
        return inviteTokenRegex.firstMatch(in: candidate, options: [], range: range) != nil ? candidate : nil
    }

    if let direct = valid(trimmed) {
        return direct
    }

    if let url = URL(string: trimmed) {
        if let fragment = url.fragment {
            if fragment.hasPrefix("invite=") {
                let candidate = String(fragment.dropFirst("invite=".count))
                if let token = valid(candidate) { return token }
            }
        }
        if let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
           let items = components.queryItems {
            for item in items where item.name == "token" || item.name == "invite" {
                if let val = item.value, let token = valid(val) { return token }
            }
        }
    }

    if let range = trimmed.range(of: "#invite=") {
        let tail = String(trimmed[range.upperBound...])
        let tokenPart = tail.split(whereSeparator: { $0.isWhitespace || $0 == "&" || $0 == "?" }).first.map(String.init) ?? tail
        if let token = valid(tokenPart) { return token }
    }

    return nil
}

public func extractInviteToken(from url: URL) -> String? {
    extractInviteToken(from: url.absoluteString)
}
