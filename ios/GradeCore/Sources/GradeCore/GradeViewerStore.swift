import Foundation
import Observation

public enum AppPhase: Equatable, Sendable {
    case booting
    case signedOut
    case onboarding
    case ready
}

public struct GeneratedInviteLink: Equatable, Sendable {
    public let email: String
    public let url: URL
    public let token: String
    public let mode: InviteMode

    public init(email: String, url: URL, token: String, mode: InviteMode) {
        self.email = email
        self.url = url
        self.token = token
        self.mode = mode
    }
}

public struct ImportSummaryRow: Identifiable, Equatable, Sendable {
    public enum Tone: String, Sendable { case ok, warn, info }
    public let id = UUID()
    public let tone: Tone
    public let text: String

    public init(tone: Tone, text: String) {
        self.tone = tone
        self.text = text
    }
}

@MainActor
@Observable
public final class GradeViewerStore {
    public let api: HostedAPIClient
    public let repository: LocalRepository
    public let sync: SyncCoordinator

    // MARK: - App Phase & Server
    public private(set) var phase: AppPhase = .booting
    public private(set) var serverURL: URL = defaultServerURL
    public private(set) var authCapabilities: AuthCapabilities = AuthCapabilities()
    public private(set) var status: HostedStatus?
    public private(set) var user: HostedUser?

    // MARK: - Auth & Invite Flow
    public var pendingInviteToken: String?
    public private(set) var inviteInfo: InviteInspectResponse?
    public private(set) var inviteChecking = false
    public var inviteError: String?
    public private(set) var authBusy = false
    public var authError: String?
    public private(set) var codeRequest: RequestCodeResponse?
    public private(set) var codeResendUntil: Date?

    // MARK: - Workspace & Sync State
    public private(set) var saved: SavedState = .empty()
    public private(set) var appearance: UserAppearanceSettings = UserAppearanceSettings()
    public private(set) var isSyncing = false
    public private(set) var syncFeedback: RequestFeedback?
    public private(set) var refreshRetry: RefreshRetry?
    public private(set) var cooldownUntil: Date?
    public private(set) var lastSyncedAt: Date?
    public private(set) var visibilitySaving = false
    public var visibilityError: String?
    public private(set) var schoologyConnecting = false

    // MARK: - Portals (Infinite Campus / CarmenCanvas)
    public private(set) var campusLogin: PortalLogin?
    public private(set) var carmenLogin: PortalLogin?
    public private(set) var campusCourses: [PortalCourseChoice]?
    public private(set) var portalBusy: PortalProvider?
    public private(set) var portalFeedback: [PortalProvider: RequestFeedback] = [:]

    // MARK: - Host Admin (Owner-only)
    public private(set) var adminOverview: AdminOverview?
    public private(set) var adminLoading = false
    public private(set) var adminInviting = false
    public private(set) var adminMutatingUserId: String?
    public var adminError: String?
    public var adminNotice: String?
    public var generatedInvite: GeneratedInviteLink?

    private var activeRefreshTask: Task<Void, Never>?
    private var scheduledRetryTask: Task<Void, Never>?

    public init(
        api: HostedAPIClient = HostedAPIClient(),
        repository: LocalRepository = LocalRepository()
    ) {
        self.api = api
        self.repository = repository
        self.sync = SyncCoordinator(api: api, repository: repository)
    }

    // MARK: - Computed Properties

    public var features: UserFeatures {
        user?.features ?? .memberDefault
    }

    public var workspace: [Course] {
        workspaceCourses(saved)
    }

    public var visible: [Course] {
        visibleCourses(workspace)
    }

    public var hiddenSchoologyIDs: [String] {
        saved.hiddenSchoology ?? []
    }

    public var schoologyRoster: [(sectionKey: String, course: Course)] {
        var map: [String: Course] = [:]
        for course in (saved.archivedSchoology ?? []) + saved.courses where isSchoology(course) {
            let key = physicalKey(course)
            if map[key] == nil { map[key] = course }
        }
        return map.map { ($0.key, $0.value) }
            .sorted { jsLocaleCompare($0.course.title, $1.course.title) < 0 }
    }

    public var hiddenSchoologyRoster: [(sectionKey: String, course: Course)] {
        let hidden = Set(hiddenSchoologyIDs)
        return schoologyRoster.filter { hidden.contains($0.sectionKey) }
    }

    public var primaryLms: PrimaryLMS {
        features.carmen && saved.primaryLms == .carmen ? .carmen : .schoology
    }

    public var canSwitchPrimaryLms: Bool {
        guard features.carmen else { return false }
        return status?.portals?.carmen?.connected == true ||
            saved.courses.contains { $0.fields["provider"] == "carmen" }
    }

    public var activeGpaPolicy: GpaPolicy? {
        if primaryLms == .carmen {
            return features.carmen && features.osuGpa ? .osu : nil
        }
        return features.dublinGpa ? .dublin : nil
    }

    public var activeGpaSettings: GpaSettings? {
        switch activeGpaPolicy {
        case .osu: return saved.carmenGpa
        case .dublin: return saved.gpa
        case nil: return nil
        }
    }

    public var hasAnySchoologyConnection: Bool {
        status?.schoologyConnected ?? (status?.connected == true && saved.courses.contains(where: isSchoology))
    }

    public var hasAnyWhatIfChanges: Bool {
        saved.scenarios.values.contains { !$0.isEmpty }
    }

    // MARK: - Bootstrap & Lifecycle

    public func bootstrap() async {
        if let override = try? await repository.serverURLOverride() {
            do {
                try await api.setBaseURL(override)
                serverURL = override
            } catch {}
        } else {
            serverURL = await api.currentBaseURL()
        }

        // Instant cached launch when a local user receipt exists
        if let lastUserId = try? await repository.lastUserId(),
           let receipt = try? await repository.loadAccessReceipt(userId: lastUserId),
           !receipt.locked,
           receipt.expires > Date().timeIntervalSince1970 * 1000 {
            user = receipt.user
            saved = (try? await repository.loadActive(userId: lastUserId)) ?? .empty()
            appearance = (try? await repository.loadAppearance(userId: lastUserId)) ?? .init()
            refreshRetry = try? await repository.loadRefreshRetry(userId: lastUserId)
            let onboarded = (try? await repository.isOnboardingCompleted(userId: lastUserId)) ?? false
            phase = (hasSavedGrades(saved) || onboarded) ? .ready : .onboarding
        }

        // If an invite link arrived before bootstrap finished, inspect it
        if let token = pendingInviteToken {
            await inspectInvite(token: token)
        }

        await refreshOnForeground(initialLaunch: true)
    }

    public func handleForeground() async {
        guard phase == .ready || phase == .onboarding else { return }
        await refreshOnForeground(initialLaunch: false)
    }

    private func refreshOnForeground(initialLaunch: Bool) async {
        let hasToken = await api.hasSessionToken()
        if !hasToken && user == nil {
            do {
                let s = try await api.status()
                status = s
                if let caps = s.auth { authCapabilities = caps }
            } catch {}
            phase = .signedOut
            return
        }

        await refresh(manual: false, scope: .active)
        if initialLaunch && phase == .booting {
            phase = user == nil ? .signedOut : .onboarding
        }
    }

    // MARK: - Invite Links & Deep Links

    public func handleIncomingURL(_ url: URL) {
        if let token = extractInviteToken(from: url) {
            openInvite(token: token)
        }
    }

    @discardableResult
    public func openInviteInput(_ input: String) -> Bool {
        guard let token = extractInviteToken(from: input) else {
            inviteError = "That doesn’t look like a valid GradeViewer invite link."
            return false
        }
        openInvite(token: token)
        return true
    }

    public func openInvite(token: String) {
        pendingInviteToken = token
        inviteInfo = nil
        inviteError = nil
        authError = nil
        Task { await inspectInvite(token: token) }
    }

    public func clearInviteFlow() {
        pendingInviteToken = nil
        inviteInfo = nil
        inviteError = nil
        inviteChecking = false
        authError = nil
    }

    public func inspectInvite(token: String) async {
        inviteChecking = true
        inviteError = nil
        defer { inviteChecking = false }
        do {
            let info = try await api.inspectInvite(token: token)
            if pendingInviteToken == token {
                inviteInfo = info
            }
        } catch {
            if pendingInviteToken == token {
                inviteError = errorMessage(error)
            }
        }
    }

    // MARK: - Authentication

    public func login(email: String, password: String) async {
        guard !authBusy else { return }
        authBusy = true
        authError = nil
        defer { authBusy = false }
        do {
            let response = try await api.login(email: email.trimmingCharacters(in: .whitespacesAndNewlines), password: password)
            await completeSignIn(response)
        } catch {
            authError = errorMessage(error)
        }
    }

    public func acceptInvite(password: String) async {
        guard !authBusy, let token = pendingInviteToken else { return }
        guard password.count >= 12 else {
            authError = "Choose a password with at least 12 characters."
            return
        }
        authBusy = true
        authError = nil
        defer { authBusy = false }
        do {
            let response = try await api.acceptInvite(token: token, password: password)
            clearInviteFlow()
            await completeSignIn(response)
        } catch {
            authError = errorMessage(error)
        }
    }

    public func requestLoginCode(email: String) async {
        guard !authBusy else { return }
        authBusy = true
        authError = nil
        defer { authBusy = false }
        do {
            let res = try await api.requestCode(email: email.trimmingCharacters(in: .whitespacesAndNewlines))
            codeRequest = res
            codeResendUntil = Date().addingTimeInterval(res.resendAfterMs / 1000.0)
        } catch {
            authError = errorMessage(error)
        }
    }

    public func verifyLoginCode(code: String) async {
        guard !authBusy, let req = codeRequest else { return }
        authBusy = true
        authError = nil
        defer { authBusy = false }
        do {
            let response = try await api.verifyCode(email: req.email, code: code)
            codeRequest = nil
            codeResendUntil = nil
            await completeSignIn(response)
        } catch {
            authError = errorMessage(error)
        }
    }

    public func cancelCodeLogin() {
        codeRequest = nil
        codeResendUntil = nil
        authError = nil
    }

    public func changePassword(currentPassword: String?, newPassword: String) async throws {
        guard newPassword.count >= 12 else {
            throw RequestError(code: "passwordTooShort")
        }
        _ = try await api.changePassword(currentPassword: currentPassword, newPassword: newPassword)
    }

    public func logout(allDevices: Bool = false) async throws {
        if allDevices {
            _ = try await api.logoutAll()
        } else {
            _ = try await api.logout()
        }
        await transitionToSignedOut(lockReceipt: true)
    }

    private func completeSignIn(_ response: VerifyCodeResponse) async {
        let signedInUser = response.user
        let receipt = UserAccessReceipt(
            userId: signedInUser.id,
            user: signedInUser,
            expires: response.sessionExpires,
            locked: false
        )
        try? await repository.saveAccessReceipt(receipt, userId: signedInUser.id)
        try? await repository.setLastUserId(signedInUser.id)

        user = signedInUser
        saved = (try? await repository.loadActive(userId: signedInUser.id)) ?? .empty()
        appearance = (try? await repository.loadAppearance(userId: signedInUser.id)) ?? .init()
        refreshRetry = try? await repository.loadRefreshRetry(userId: signedInUser.id)
        syncFeedback = nil
        adminOverview = nil
        generatedInvite = nil

        let onboarded = (try? await repository.isOnboardingCompleted(userId: signedInUser.id)) ?? false
        phase = (hasSavedGrades(saved) || onboarded) ? .ready : .onboarding

        await refresh(manual: false, scope: .active)
    }

    private func transitionToSignedOut(lockReceipt: Bool) async {
        scheduledRetryTask?.cancel()
        scheduledRetryTask = nil
        if lockReceipt, let uid = user?.id {
            try? await repository.lockAccess(userId: uid)
        }
        try? await api.clearLocalSessionToken()
        user = nil
        status = nil
        saved = .empty()
        syncFeedback = nil
        refreshRetry = nil
        cooldownUntil = nil
        campusLogin = nil
        carmenLogin = nil
        campusCourses = nil
        portalFeedback = [:]
        adminOverview = nil
        generatedInvite = nil
        phase = .signedOut
        if let fresh = try? await api.status(), let caps = fresh.auth {
            authCapabilities = caps
        }
    }

    // MARK: - Refresh & Sync (Fresh-on-Open + Pull-to-Refresh + Single Persisted Cooldown Retry)

    public func refresh(manual: Bool, scope: RefreshScope = .active) async {
        if let existing = activeRefreshTask {
            await existing.value
            if !manual { return }
        }

        let task = Task { [weak self] in
            guard let self else { return }
            await self.performRefresh(manual: manual, scope: scope)
        }
        activeRefreshTask = task
        await task.value
        activeRefreshTask = nil
    }

    private func performRefresh(manual: Bool, scope: RefreshScope) async {
        isSyncing = true
        defer { isSyncing = false }

        do {
            let currentUserId = user?.id
            let metadataSummary: [String: MetadataSummaryEntry]?
            let expectedGen: Int?
            if let currentUserId {
                metadataSummary = try? await repository.loadMetadataSummary(userId: currentUserId)
                expectedGen = try? await repository.generation(userId: currentUserId)
            } else {
                metadataSummary = nil
                expectedGen = nil
            }

            let (started, gen) = try await sync.beginRefresh(
                userId: currentUserId ?? "",
                previous: saved,
                manual: manual,
                scope: scope,
                expectedGeneration: expectedGen,
                metadataSummary: metadataSummary
            )

            let nextStatus = started.status
            status = nextStatus
            if let caps = nextStatus.auth { authCapabilities = caps }

            guard nextStatus.authenticated, let activeUser = nextStatus.user else {
                await transitionToSignedOut(lockReceipt: false)
                return
            }

            // Update user + receipt if features or session expiry changed
            if user != activeUser || nextStatus.sessionExpires != nil {
                user = activeUser
                let expires = nextStatus.sessionExpires ?? (Date().timeIntervalSince1970 * 1000 + 86_400_000)
                try? await repository.saveAccessReceipt(
                    UserAccessReceipt(userId: activeUser.id, user: activeUser, expires: expires),
                    userId: activeUser.id
                )
                try? await repository.setLastUserId(activeUser.id)
                if currentUserId != activeUser.id {
                    saved = (try? await repository.loadActive(userId: activeUser.id)) ?? .empty()
                    appearance = (try? await repository.loadAppearance(userId: activeUser.id)) ?? .init()
                }
            }

            // Handle remote clear-data resetId
            if let resetId = nextStatus.resetId, !resetId.isEmpty {
                if (try? await repository.clear(userId: activeUser.id, resetId: resetId)) == true {
                    saved = .empty()
                }
            }

            // Recover a pending scan that committed right before a network drop
            if let recovered = try? await sync.recoverPendingIfCommitted(userId: activeUser.id, status: nextStatus) {
                saved = recovered
            }

            // Sync Schoology visibility
            if let syncedVis = try? await sync.synchronizeVisibility(userId: activeUser.id, local: saved, status: nextStatus) {
                saved = syncedVis
            }

            let effectiveGen = (try? await repository.generation(userId: activeUser.id)) ?? gen

            // Refresh Schoology if enabled & connected (or clearing disconnected state)
            if activeUser.features.schoology, scope != .campus, scope != .carmen {
                if nextStatus.schoologyConnected == true || (nextStatus.schoologyConnected == false && saved.courses.contains(where: isSchoology)) {
                    do {
                        let result = try await sync.readSnapshotWithCooldown(
                            userId: activeUser.id,
                            previous: saved,
                            status: nextStatus,
                            credentials: nil,
                            refreshMetadata: manual,
                            initial: started.schoology,
                            expectedGeneration: effectiveGen
                        )
                        saved = result.state
                        if let syncedVis = try? await sync.synchronizeVisibility(userId: activeUser.id, local: saved, status: nextStatus) {
                            saved = syncedVis
                        }
                        try? await repository.clearRefreshRetry(userId: activeUser.id)
                        refreshRetry = nil
                        if let cd = result.cooldown {
                            cooldownUntil = Date(timeIntervalSince1970: cd / 1000.0)
                        } else {
                            cooldownUntil = nil
                        }
                        syncFeedback = nil
                        lastSyncedAt = Date()
                    } catch let error as RequestError where error.code == "rateLimited" {
                        let retryAccount = nextStatus.account ?? saved.account ?? activeUser.id
                        if let planned = try? await repository.planRetry(
                            userId: activeUser.id,
                            account: retryAccount,
                            retryAfter: error.retryAfter ?? 60,
                            expectedGeneration: effectiveGen
                        ) {
                            refreshRetry = planned
                            cooldownUntil = Date(timeIntervalSince1970: planned.due / 1000.0)
                            scheduleSinglePersistedRetryIfWaiting(userId: activeUser.id, retry: planned)
                        }
                        syncFeedback = requestFeedback(error)
                    } catch {
                        syncFeedback = requestFeedback(error)
                    }
                }
            }

            // Refresh Infinite Campus if enabled & connected
            if activeUser.features.campus,
               scope != .schoologyOnly,
               scope != .carmen,
               let campusStatus = nextStatus.portals?.campus,
               saved.account != nil || nextStatus.account != nil {
                if saved.account == nil, let acct = nextStatus.account {
                    var seeded = saved
                    seeded.account = acct
                    saved = (try? await repository.save(seeded, userId: activeUser.id)) ?? seeded
                }
                do {
                    saved = try await sync.refreshPortal(
                        userId: activeUser.id,
                        previous: saved,
                        status: campusStatus,
                        provider: .campus,
                        prefetched: started.campus
                    )
                    portalFeedback[.campus] = nil
                } catch {
                    portalFeedback[.campus] = requestFeedback(error)
                }
            }

            // Refresh CarmenCanvas if enabled & connected
            if activeUser.features.carmen,
               scope != .schoologyOnly,
               scope != .campus,
               let carmenStatus = nextStatus.portals?.carmen {
                if saved.account == nil, let acct = nextStatus.account {
                    var seeded = saved
                    seeded.account = acct
                    saved = (try? await repository.save(seeded, userId: activeUser.id)) ?? seeded
                }
                if saved.account != nil {
                    do {
                        saved = try await sync.refreshPortal(
                            userId: activeUser.id,
                            previous: saved,
                            status: carmenStatus,
                            provider: .carmen,
                            prefetched: started.carmen
                        )
                        portalFeedback[.carmen] = nil
                        lastSyncedAt = Date()
                    } catch {
                        portalFeedback[.carmen] = requestFeedback(error)
                    }
                }
            }

            let onboarded = (try? await repository.isOnboardingCompleted(userId: activeUser.id)) ?? false
            if phase == .booting || phase == .signedOut {
                phase = (hasSavedGrades(saved) || onboarded || nextStatus.connected) ? .ready : .onboarding
            } else if phase == .onboarding && hasSavedGrades(saved) && onboarded {
                phase = .ready
            }
        } catch {
            syncFeedback = requestFeedback(error)
            if phase == .booting {
                phase = user == nil ? .signedOut : .ready
            }
        }
    }

    private func scheduleSinglePersistedRetryIfWaiting(userId: String, retry: RefreshRetry) {
        scheduledRetryTask?.cancel()
        scheduledRetryTask = nil
        guard retry.phase == .waiting else { return }
        let waitMs = max(0, retry.due - Date().timeIntervalSince1970 * 1000)
        scheduledRetryTask = Task { [weak self] in
            if waitMs > 0 {
                try? await Task.sleep(for: .milliseconds(Int64(waitMs)))
            }
            guard !Task.isCancelled, let self, self.user?.id == userId else { return }
            let marked = (try? await self.repository.markRetryAttempted(userId: userId, account: retry.account)) ?? false
            guard marked else { return }
            self.refreshRetry = try? await self.repository.loadRefreshRetry(userId: userId)
            await self.refresh(manual: false, scope: .schoologyOnly)
        }
    }

    // MARK: - Schoology Connection & Course Visibility

    public func connectSchoology(key: String, secret: String) async throws {
        guard let activeUser = user else { throw RequestError(code: "signInRequired") }
        schoologyConnecting = true
        defer { schoologyConnecting = false }
        let currentStatus: HostedStatus
        if let existingStatus = status {
            currentStatus = existingStatus
        } else {
            currentStatus = try await api.status()
        }
        let creds = SchoologyCredentials(
            key: key.trimmingCharacters(in: .whitespacesAndNewlines),
            secret: secret.trimmingCharacters(in: .whitespacesAndNewlines)
        )
        let result = try await sync.readSnapshotWithCooldown(
            userId: activeUser.id,
            previous: saved,
            status: currentStatus,
            credentials: creds,
            refreshMetadata: true
        )
        saved = result.state
        if let updatedStatus = try? await api.status() {
            status = updatedStatus
            if let syncedVis = try? await sync.synchronizeVisibility(userId: activeUser.id, local: saved, status: updatedStatus) {
                saved = syncedVis
            }
        }
        syncFeedback = nil
        lastSyncedAt = Date()
    }

    public func disconnectSchoology() async throws {
        guard let activeUser = user else { throw RequestError(code: "signInRequired") }
        _ = try await api.disconnectSchoology()
        let updatedStatus = try await api.status()
        status = updatedStatus
        var cleared = sync.schoologyState(saved, schoologyAccount: nil)
        cleared.account = updatedStatus.account
        saved = try await repository.save(cleared, userId: activeUser.id, clearVisibility: true)
    }

    public func setCourseHidden(_ course: Course, hidden: Bool) async {
        guard let activeUser = user, isSchoology(course) else { return }
        let sectionKey = physicalKey(course)
        guard let visAccount = status?.schoologyVisibility?.account ?? saved.schoologyVisibility?.account ?? course.fields["user_id"] ?? saved.account else {
            return
        }
        let scope = status?.schoologyVisibility?.scope ?? saved.schoologyVisibility?.scope ?? ""
        visibilitySaving = true
        visibilityError = nil
        defer { visibilitySaving = false }
        do {
            var body: JSONRow = [
                "account": .string(visAccount),
                "course": .string(sectionKey),
                "hidden": .bool(hidden),
            ]
            if !scope.isEmpty { body["scope"] = .string(scope) }
            let remote = try await api.updateCourseVisibility(body: body)
            if var st = status {
                st.schoologyVisibility = remote
                status = st
            }
            saved = try await sync.mergeVisibility(userId: activeUser.id, account: saved.account ?? visAccount, remote: remote)
        } catch {
            visibilityError = errorMessage(error)
        }
    }

    public func setPrimaryLms(_ lms: PrimaryLMS) async {
        guard let activeUser = user else { return }
        let target: PrimaryLMS = (lms == .carmen && features.carmen) ? .carmen : .schoology
        guard saved.primaryLms != target else { return }
        var next = saved
        next.primaryLms = target
        saved = (try? await repository.save(next, userId: activeUser.id)) ?? next
    }

    // MARK: - What-If Scenarios (Strictly Local — NEVER Sends Provider Write Requests)

    public func scenario(for courseID: String) -> Scenario {
        saved.scenarios[courseID] ?? .empty()
    }

    public func projection(for course: Course) -> CourseProjection {
        projectCourse(course, scenarios: saved.scenarios, courses: workspace)
    }

    public func setWhatIfScore(courseID: String, assignmentID: String, earned: Double?, possible: Double?) {
        mutateScenario(for: courseID) { scenario in
            if let earned, earned.isFinite {
                scenario.scores[assignmentID] = earned
            } else {
                scenario.scores.removeValue(forKey: assignmentID)
            }
            if let possible, possible.isFinite, possible >= 0 {
                var map = scenario.possiblePoints ?? [:]
                map[assignmentID] = possible
                scenario.possiblePoints = map
            } else {
                scenario.possiblePoints?.removeValue(forKey: assignmentID)
                if scenario.possiblePoints?.isEmpty == true {
                    scenario.possiblePoints = nil
                }
            }
        }
    }

    public func toggleWhatIfIgnored(courseID: String, assignmentID: String) {
        mutateScenario(for: courseID) { scenario in
            if let idx = scenario.ignored.firstIndex(of: assignmentID) {
                scenario.ignored.remove(at: idx)
            } else {
                scenario.ignored.append(assignmentID)
            }
        }
    }

    public func addWhatIfAssignment(
        courseID: String,
        title: String,
        categoryID: String?,
        earned: Double,
        possible: Double,
        multiplier: Double = 1
    ) {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let assignment = Assignment(
            id: "whatif:\(UUID().uuidString)",
            title: trimmed.isEmpty ? "Hypothetical Grade" : trimmed,
            categoryID: categoryID,
            due: nil,
            updated: Date().timeIntervalSince1970 * 1000,
            score: Score(earned: earned, possible: possible, excused: false),
            multiplier: multiplier > 0 ? multiplier : 1,
            excluded: false,
            fields: ["hypothetical": "true"]
        )
        mutateScenario(for: courseID) { scenario in
            scenario.added.append(assignment)
        }
    }

    public func removeWhatIfAssignment(courseID: String, assignmentID: String) {
        mutateScenario(for: courseID) { scenario in
            scenario.added.removeAll { $0.id == assignmentID }
            scenario.scores.removeValue(forKey: assignmentID)
            scenario.possiblePoints?.removeValue(forKey: assignmentID)
            scenario.ignored.removeAll { $0 == assignmentID }
        }
    }

    public func resetWhatIf(for course: Course) {
        let base = overall(course, all: workspace)
        let ids = Set(scenarioPeriods(base, courses: workspace).map(\.id) + [course.id])
        var next = saved
        for id in ids { next.scenarios.removeValue(forKey: id) }
        persistLocalState(next)
    }

    public func resetAllWhatIf() {
        var next = saved
        next.scenarios = [:]
        persistLocalState(next)
    }

    private func mutateScenario(for courseID: String, _ transform: (inout Scenario) -> Void) {
        var next = saved
        var current = next.scenarios[courseID] ?? .empty()
        transform(&current)
        if current.isEmpty {
            next.scenarios.removeValue(forKey: courseID)
        } else {
            next.scenarios[courseID] = current
        }
        persistLocalState(next)
    }

    // MARK: - GPA Settings

    public func enableGpa(policy: GpaPolicy) {
        var next = saved
        switch policy {
        case .dublin:
            if next.gpa == nil { next.gpa = GpaSettings(weighting: .equal, courses: [:]) }
        case .osu:
            if next.carmenGpa == nil { next.carmenGpa = GpaSettings(weighting: .credits, courses: [:]) }
        }
        persistLocalState(next)
    }

    public func disableGpa(policy: GpaPolicy) {
        var next = saved
        switch policy {
        case .dublin:
            next.gpa = nil
        case .osu:
            next.carmenGpa = nil
        }
        persistLocalState(next)
    }

    public func updateGpaSettings(policy: GpaPolicy, _ transform: (inout GpaSettings) -> Void) {
        var next = saved
        switch policy {
        case .dublin:
            var settings = next.gpa ?? GpaSettings(weighting: .equal, courses: [:])
            transform(&settings)
            next.gpa = settings
        case .osu:
            var settings = next.carmenGpa ?? GpaSettings(weighting: .credits, courses: [:])
            transform(&settings)
            next.carmenGpa = settings
        }
        persistLocalState(next)
    }

    private func persistLocalState(_ next: SavedState) {
        saved = next
        guard let uid = user?.id else { return }
        Task {
            _ = try? await repository.save(next, userId: uid)
        }
    }

    // MARK: - .gvpack Backup Import & Clear Data

    public func importGvpack(rawText: String, passphrase: String) async throws -> [ImportSummaryRow] {
        guard let activeUser = user else { throw RequestError(code: "signInRequired") }
        let payload = try decryptMigrationBackup(rawText, passphrase: passphrase)
        var rows: [ImportSummaryRow] = []

        var response: ImportBackupResponse?
        if let creds = payload.credentials {
            let filtered = MigrationCredentialsBackup(
                schoology: activeUser.features.schoology ? creds.schoology : nil,
                visibility: activeUser.features.schoology ? creds.visibility : nil,
                campus: activeUser.features.campus ? creds.campus : nil,
                carmen: activeUser.features.carmen ? creds.carmen : nil
            )
            if filtered.schoology != nil || filtered.visibility != nil || filtered.campus != nil || filtered.carmen != nil {
                let res = try await api.importBackup(filtered)
                response = res
                if res.schoology.status == "connected" {
                    rows.append(.init(tone: .ok, text: "Schoology API keys verified and saved to your private vault."))
                } else if res.schoology.status == "failed" {
                    let detail = res.schoology.error.map { errorMessage(RequestError(code: $0)) } ?? "Verification failed."
                    rows.append(.init(tone: .warn, text: "Schoology keys couldn’t be verified (\(detail)). Re-enter them in Settings."))
                }
                if res.visibility.status == "imported" && res.visibility.count > 0 {
                    let noun = res.visibility.count == 1 ? "class" : "classes"
                    rows.append(.init(tone: .ok, text: "Restored \(res.visibility.count) hidden \(noun)."))
                }
                if res.campus.status == "connected" {
                    rows.append(.init(tone: .ok, text: "Infinite Campus session verified and active."))
                } else if res.campus.status == "needsReconnect" {
                    rows.append(.init(tone: .warn, text: "Infinite Campus session expired — your district and selected classes were kept. Reconnect in Settings."))
                } else if res.campus.status == "failed" {
                    rows.append(.init(tone: .warn, text: "Infinite Campus couldn’t be imported. Reconnect it in Settings."))
                }
                if res.carmen.status == "connected" {
                    rows.append(.init(tone: .ok, text: "CarmenCanvas session verified and active."))
                } else if res.carmen.status == "needsReconnect" {
                    rows.append(.init(tone: .warn, text: "CarmenCanvas session expired. Reconnect it in Settings."))
                }
            }
        }

        if let importedAppearance = payload.local?.appearance {
            let updated = appearance.applying(importedAppearance)
            if updated != appearance {
                appearance = updated
                try? await repository.saveAppearance(updated, userId: activeUser.id)
                rows.append(.init(tone: .ok, text: "Theme, grade order, and density preferences restored."))
            }
        }

        if let localSaved = payload.local?.saved {
            let sanitized = sanitizeSavedState(localSaved, features: activeUser.features, verifiedAccount: response?.account)
            saved = try await repository.save(sanitized, userId: activeUser.id, clearVisibility: true)
            let courseCount = sanitized.courses.count
            let obsCount = sanitized.courses.reduce(0) { $0 + $1.history.count }
            let scenarioCount = sanitized.scenarios.count
            var summary = "Restored \(courseCount) \(courseCount == 1 ? "course" : "courses"), \(obsCount) history \(obsCount == 1 ? "point" : "points")"
            if scenarioCount > 0 {
                summary += ", and \(scenarioCount) What-If \(scenarioCount == 1 ? "scenario" : "scenarios")"
            }
            summary += "."
            rows.insert(.init(tone: .ok, text: summary), at: 0)
        }

        if rows.isEmpty {
            rows.append(.init(tone: .info, text: "Backup verified, with no additional data to import."))
        }

        try? await repository.setOnboardingCompleted(true, userId: activeUser.id)
        if let updatedStatus = try? await api.status() {
            status = updatedStatus
            if let syncedVis = try? await sync.synchronizeVisibility(userId: activeUser.id, local: saved, status: updatedStatus) {
                saved = syncedVis
            }
        }
        return rows
    }

    public func clearAllUserData() async throws {
        guard let activeUser = user else { throw RequestError(code: "signInRequired") }
        let res = try await api.clearData()
        _ = try await repository.clear(userId: activeUser.id, resetId: res.resetId)
        saved = .empty()
        refreshRetry = nil
        cooldownUntil = nil
        syncFeedback = nil
        campusLogin = nil
        carmenLogin = nil
        campusCourses = nil
        portalFeedback = [:]
        status = try? await api.status()
    }

    // MARK: - Appearance, Onboarding, & Server Config

    public func updateAppearance(_ transform: (inout UserAppearanceSettings) -> Void) {
        var next = appearance
        transform(&next)
        appearance = next
        if let uid = user?.id {
            Task { try? await repository.saveAppearance(next, userId: uid) }
        }
    }

    public func completeOnboarding() {
        phase = .ready
        if let uid = user?.id {
            Task { try? await repository.setOnboardingCompleted(true, userId: uid) }
        }
    }

    public func updateServerURL(_ raw: String) async throws {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let target: URL
        if trimmed.isEmpty {
            target = defaultServerURL
            try await repository.setServerURLOverride(nil)
        } else {
            guard let parsed = URL(string: trimmed) else {
                throw RequestError(code: "originRejected")
            }
            target = parsed
            try await repository.setServerURLOverride(parsed)
        }
        try await api.setBaseURL(target)
        serverURL = await api.currentBaseURL()
        await transitionToSignedOut(lockReceipt: false)
    }

    // MARK: - Portals (Infinite Campus & CarmenCanvas)

    public func startPortalSignIn(_ provider: PortalProvider) async {
        portalBusy = provider
        portalFeedback[provider] = nil
        defer { portalBusy = nil }
        do {
            let login = try await api.portalStart(provider)
            if provider == .campus {
                campusLogin = login
                campusCourses = nil
            } else {
                carmenLogin = login
            }
        } catch {
            portalFeedback[provider] = requestFeedback(error)
        }
    }

    public func checkPortalProgress(_ provider: PortalProvider, retry: Bool = false) async -> Bool {
        let login = provider == .campus ? campusLogin : carmenLogin
        guard let login else { return false }
        do {
            let result: SignInProgress
            if let attempt = login.attempt {
                result = try await api.portalProgress(provider, attempt: attempt, retry: retry)
            } else {
                result = try await api.portalFinish(provider)
            }
            if result.state == "connected" {
                if provider == .campus { campusLogin = nil } else { carmenLogin = nil }
                portalFeedback[provider] = nil
                if provider == .campus && result.firstConnection == true {
                    await loadCampusCourses()
                }
                await refresh(manual: false, scope: provider == .campus ? .campus : .carmen)
                return true
            }
            return false
        } catch let error as RequestError {
            if error.code == "portalSignInExpired" {
                if provider == .campus { campusLogin = nil } else { carmenLogin = nil }
            }
            portalFeedback[provider] = requestFeedback(error)
            return false
        } catch {
            portalFeedback[provider] = requestFeedback(error)
            return false
        }
    }

    public func cancelPortalSignIn(_ provider: PortalProvider) async {
        let login = provider == .campus ? campusLogin : carmenLogin
        portalBusy = provider
        defer { portalBusy = nil }
        _ = try? await api.portalCancel(provider, attempt: login?.attempt)
        if provider == .campus { campusLogin = nil } else { carmenLogin = nil }
        portalFeedback[provider] = nil
        status = try? await api.status()
    }

    public func loadCampusCourses() async {
        portalBusy = .campus
        portalFeedback[.campus] = nil
        defer { portalBusy = nil }
        do {
            let response = try await api.portalCourses(.campus)
            campusCourses = response.courses
        } catch {
            portalFeedback[.campus] = requestFeedback(error)
        }
    }

    public func saveCampusSelection(_ selected: [String]) async throws {
        portalBusy = .campus
        portalFeedback[.campus] = nil
        defer { portalBusy = nil }
        _ = try await api.portalSelect(.campus, selected: selected)
        await refresh(manual: false, scope: .campus)
    }

    public func disconnectPortal(_ provider: PortalProvider) async {
        portalBusy = provider
        portalFeedback[provider] = nil
        defer { portalBusy = nil }
        do {
            _ = try await api.portalDisconnect(provider)
            if provider == .campus {
                campusLogin = nil
                campusCourses = nil
            } else {
                carmenLogin = nil
            }
            await refresh(manual: false, scope: provider == .campus ? .campus : .carmen)
        } catch {
            portalFeedback[provider] = requestFeedback(error)
        }
    }

    public func fetchCarmenCompatibilityReport() async throws -> String {
        guard let report = try await api.carmenCompatibilityReport() else {
            throw RequestError(code: "compatibilityUnavailable", provider: "carmen")
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(report)
        return String(decoding: data, as: UTF8.self)
    }

    // MARK: - Host Admin (Owner-Only)

    public func loadAdminOverview() async {
        guard features.admin else { return }
        adminLoading = true
        adminError = nil
        defer { adminLoading = false }
        do {
            adminOverview = try await api.adminOverview()
        } catch {
            adminError = "Couldn’t load host admin overview. " + errorMessage(error)
        }
    }

    public func inviteUser(email: String, features: EditableUserFeatures) async {
        guard self.features.admin, !adminInviting else { return }
        let trimmed = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        adminInviting = true
        adminError = nil
        adminNotice = nil
        defer { adminInviting = false }
        do {
            let res = try await api.adminInviteUser(email: trimmed, features: features)
            let origin = await api.currentOrigin()
            if let url = URL(string: "\(origin)/#invite=\(res.inviteToken)") {
                generatedInvite = GeneratedInviteLink(
                    email: res.user.email,
                    url: url,
                    token: res.inviteToken,
                    mode: .activate
                )
            }
            await loadAdminOverview()
        } catch {
            adminError = errorMessage(error)
        }
    }

    public func createInviteLink(for target: AdminUserSummary) async {
        guard features.admin, adminMutatingUserId == nil else { return }
        adminMutatingUserId = target.id
        adminError = nil
        adminNotice = nil
        defer { adminMutatingUserId = nil }
        do {
            let res = try await api.adminCreateInviteLink(userId: target.id)
            let origin = await api.currentOrigin()
            if let url = URL(string: "\(origin)/#invite=\(res.inviteToken)") {
                generatedInvite = GeneratedInviteLink(
                    email: res.user.email,
                    url: url,
                    token: res.inviteToken,
                    mode: target.hasPassword == true ? .reset : .activate
                )
            }
            await loadAdminOverview()
        } catch {
            adminError = errorMessage(error)
        }
    }

    public func updateUser(
        _ target: AdminUserSummary,
        approved: Bool? = nil,
        features: EditableUserFeatures? = nil
    ) async {
        guard self.features.admin, adminMutatingUserId == nil else { return }
        adminMutatingUserId = target.id
        adminError = nil
        adminNotice = nil
        defer { adminMutatingUserId = nil }
        do {
            _ = try await api.adminUpdateUser(userId: target.id, approved: approved, features: features)
            if approved == false {
                adminNotice = "Revoked access for \(target.email) and signed out their active sessions."
            } else if approved == true {
                adminNotice = "Restored sign-in access for \(target.email)."
            } else {
                adminNotice = "Updated permissions for \(target.email)."
            }
            await loadAdminOverview()
            if target.role == .owner {
                await refresh(manual: false)
            }
        } catch {
            adminError = errorMessage(error)
        }
    }

    public func deleteUser(_ target: AdminUserSummary) async {
        guard features.admin, adminMutatingUserId == nil else { return }
        adminMutatingUserId = target.id
        adminError = nil
        adminNotice = nil
        defer { adminMutatingUserId = nil }
        do {
            _ = try await api.adminDeleteUser(userId: target.id)
            adminNotice = "Removed \(target.email) and permanently purged their encrypted vault."
            await loadAdminOverview()
        } catch {
            adminError = errorMessage(error)
        }
    }
}
