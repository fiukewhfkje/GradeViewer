import Foundation

public enum CarmenTrigger: String, Codable, Hashable, Sendable {
    case foreground
    case alarm
    case manual
}

public enum CarmenStage: String, Codable, Hashable, Sendable {
    case profile
    case courses
    case assignments
    case browser
}

public enum CarmenRecoveryStep: String, Codable, Hashable, Sendable {
    case duo
    case credentials
    case policy
    case unknown
}

public enum CarmenEventType: String, Codable, Hashable, Sendable {
    case connected
    case httpSuccess
    case coursesRead
    case failure
    case recoveryStarted
    case recovered
    case recoveryFailed
    case paused
    case resumed
}

public struct CarmenEvent: Codable, Hashable, Sendable {
    public var at: Double
    public var type: CarmenEventType
    public var trigger: CarmenTrigger
    public var stage: CarmenStage
    public var sessionAgeMs: Double
    public var sinceLastSuccessMs: Double?
    public var code: String?
    public var category: String?
    public var httpStatus: Int?
    public var durationMs: Double?

    public init(
        at: Double,
        type: CarmenEventType,
        trigger: CarmenTrigger,
        stage: CarmenStage,
        sessionAgeMs: Double,
        sinceLastSuccessMs: Double? = nil,
        code: String? = nil,
        category: String? = nil,
        httpStatus: Int? = nil,
        durationMs: Double? = nil
    ) {
        self.at = at
        self.type = type
        self.trigger = trigger
        self.stage = stage
        self.sessionAgeMs = sessionAgeMs
        self.sinceLastSuccessMs = sinceLastSuccessMs
        self.code = code
        self.category = category
        self.httpStatus = httpStatus
        self.durationMs = durationMs
    }
}

public struct CarmenHttpRejection: Codable, Hashable, Sendable {
    public var at: Double
    public var stage: CarmenStage
    public var httpStatus: Int
    public var responseType: String
    public var reason: String
    public var sessionCookiePresent: Bool
    public var csrfCookiePresent: Bool
    public var csrfHeaderSent: Bool
    public var clientHeaderSent: Bool
}

public struct CarmenDiagnostics: Codable, Hashable, Sendable {
    public var startedAt: Double
    public var sessionStartedAt: Double
    public var profileChecks: Int
    public var profileSuccesses: Int
    public var backgroundChecks: Int
    public var manualConnections: Int
    public var recoveriesAttempted: Int
    public var recoveriesSucceeded: Int
    public var verifiedUptimeMs: Double
    public var lastSuccessAt: Double?
    public var lastCourseReadAt: Double?
    public var courseCount: Int?
    public var firstFailure: CarmenEvent?
    public var firstRejection: CarmenEvent?
    public var lastFailure: CarmenEvent?
    public var currentFailure: CarmenEvent?
    public var lastHttpRejection: CarmenHttpRejection?
    public var events: [CarmenEvent]

    public init(
        startedAt: Double,
        sessionStartedAt: Double,
        profileChecks: Int = 0,
        profileSuccesses: Int = 0,
        backgroundChecks: Int = 0,
        manualConnections: Int = 0,
        recoveriesAttempted: Int = 0,
        recoveriesSucceeded: Int = 0,
        verifiedUptimeMs: Double = 0,
        lastSuccessAt: Double? = nil,
        lastCourseReadAt: Double? = nil,
        courseCount: Int? = nil,
        firstFailure: CarmenEvent? = nil,
        firstRejection: CarmenEvent? = nil,
        lastFailure: CarmenEvent? = nil,
        currentFailure: CarmenEvent? = nil,
        lastHttpRejection: CarmenHttpRejection? = nil,
        events: [CarmenEvent] = []
    ) {
        self.startedAt = startedAt
        self.sessionStartedAt = sessionStartedAt
        self.profileChecks = profileChecks
        self.profileSuccesses = profileSuccesses
        self.backgroundChecks = backgroundChecks
        self.manualConnections = manualConnections
        self.recoveriesAttempted = recoveriesAttempted
        self.recoveriesSucceeded = recoveriesSucceeded
        self.verifiedUptimeMs = verifiedUptimeMs
        self.lastSuccessAt = lastSuccessAt
        self.lastCourseReadAt = lastCourseReadAt
        self.courseCount = courseCount
        self.firstFailure = firstFailure
        self.firstRejection = firstRejection
        self.lastFailure = lastFailure
        self.currentFailure = currentFailure
        self.lastHttpRejection = lastHttpRejection
        self.events = events
    }
}

public func carmenFailure(code: String, status: Int? = nil) -> (code: String, category: String) {
    let categories: [String: String] = [
        "portalSignInRequired": "authentication",
        "portalAccessDenied": "accessDenied",
        "portalRequestBlocked": "requestBlocked",
        "portalAccountChanged": "accountChanged",
        "portalRateLimited": "rateLimit",
        "portalTimeout": "timeout",
        "campusMaintenance": "maintenance",
        "portalVerificationUnavailable": "server",
        "portalUnavailable": (status ?? 0) >= 500 ? "server" : "network",
        "malformedCanvas": "response",
        "malformedCampus": "response",
        "invalidPortalRedirect": "response",
        "portalTooLarge": "response",
        "portalTooManyCourses": "response",
        "portalBrowserBudget": "browserBudget",
        "portalBrowserDailyLimit": "browserBudget",
        "portalBrowserRateLimited": "browserRateLimit",
        "browserUnavailable": "browserUnavailable",
        "recoveryDuo": "humanRequired",
        "recoveryCredentials": "humanRequired",
        "recoveryPolicy": "humanRequired",
        "recoveryUnknown": "recoveryUnavailable",
        "recoveryTimedOut": "timeout",
        "recoveryCleanupFailed": "browserUnavailable",
    ]
    if let category = categories[code] {
        return (code, category)
    }
    return ("unexpectedFailure", "unknown")
}
