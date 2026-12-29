import Foundation
import Observation

public enum AppPhase: Equatable, Sendable {
    case booting
    case signedOut
    case onboarding
    case ready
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

    // MARK: - Auth Flow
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
    public private(set) var workspaceRevision = 0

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

    private var sessionEpoch = 0
    private var adminEpoch = 0
    private var generation = 0
    private var transitioning = false
    private var activeRefreshID: UUID?
    private var activeScope: RefreshScope?
    private var writeRevision = 0
    private var pendingWrite: Task<Void, Never>?
    private var activeRefreshTask: Task<Void, Never>?
    private var scheduledRetryTask: Task<Void, Never>?
    private var workspacePushVersion = 0
    private var workspacePushTask: Task<Void, Never>?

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
        var state = saved
        state.primaryLms = primaryLms
        return workspaceCourses(state).filter { course in
            switch course.fields["provider"] {
            case "campus": features.campus
            case "carmen": features.carmen
            default: features.schoology
            }
        }
    }

    public var visible: [Course] {
        visibleCourses(workspace)
    }

    public var hiddenSchoologyIDs: [String] {
        saved.hiddenSchoology ?? []
    }

    public var schoologyRoster: [(sectionKey: String, course: Course)] {
        guard features.schoology else { return [] }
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

    public var isShowingImportedGrades: Bool {
        status?.authenticated == true && status?.connected != true && hasSavedGrades(saved)
    }

    public var hasAnyWhatIfChanges: Bool {
        saved.scenarios.values.contains { !$0.isEmpty }
    }

    // MARK: - Bootstrap & Lifecycle

    private func current(_ epoch: Int) async -> Bool {
        guard epoch == sessionEpoch, !Task.isCancelled else { return false }
        guard let uid = user?.id else { return true }
        let stored = try? await repository.generation(userId: uid)
        return epoch == sessionEpoch && stored == generation && !Task.isCancelled
    }

    private func check(_ epoch: Int) async throws {
        guard await current(epoch) else { throw RepositoryError.accountChanged }
    }

    private func restore(_ receipt: UserAccessReceipt, epoch: Int, generation gen: Int) async throws {
        let uid = receipt.userId
        let local = try await repository.loadActive(userId: uid)
        let settings = try await repository.loadAppearance(userId: uid)
        let retry = try await repository.loadRefreshRetry(userId: uid)
        let onboarded = try await repository.isOnboardingCompleted(userId: uid)
        let wsRev = try await repository.loadWorkspaceRevision(userId: uid)
        guard try await repository.generation(userId: uid) == gen, epoch == sessionEpoch else {
            throw RepositoryError.accountChanged
        }
        generation = gen
        user = receipt.user
        saved = local
        appearance = settings
        refreshRetry = retry
        workspaceRevision = wsRev
        phase = (hasSavedGrades(saved) || onboarded) ? .ready : .onboarding
        if let retry { scheduleSinglePersistedRetryIfWaiting(userId: uid, retry: retry) }
    }

    public func bootstrap() async {
        guard !transitioning else { return }
        let epoch = sessionEpoch
        do {
            let override = try await repository.serverURLOverride()
            try await check(epoch)
            if let override {
                try await api.setBaseURL(override)
                await repository.setActiveOrigin(override)
            } else {
                await repository.setActiveOrigin(defaultServerURL)
            }
            let origin = await api.currentBaseURL()
            try await check(epoch)
            serverURL = origin
            if try await repository.cleanupPending() {
                try await check(epoch)
                await transitionToSignedOut(lockReceipt: true)
                return
            }
            if let uid = try await repository.lastUserId() {
                let gen = try await repository.generation(userId: uid)
                if let receipt = try await repository.loadAccessReceipt(userId: uid),
                   !receipt.locked, receipt.expires > Date().timeIntervalSince1970 * 1000 {
                    try await restore(receipt, epoch: epoch, generation: gen)
                }
            }
            try await check(epoch)
            if user == nil, !(await api.hasSessionToken()) {
                try await check(epoch)
                let fresh = try await api.status()
                try await check(epoch)
                if let caps = fresh.auth { authCapabilities = caps }
                phase = .signedOut
                return
            }
            try await check(epoch)
            if phase == .signedOut { phase = .booting }
            await refresh(manual: false)
        } catch {
            guard epoch == sessionEpoch else { return }
            if rejected(error) { await transitionToSignedOut(lockReceipt: true) }
            else if user == nil { phase = .signedOut; authError = errorMessage(error) }
        }
    }

    public func handleForeground() async {
        guard phase == .ready || phase == .onboarding else { return }
        await refresh(manual: false)
    }

    // MARK: - Authentication

    @discardableResult
    public func checkEmail(_ email: String) async throws -> CheckEmailResponse {
        guard !transitioning else { throw RepositoryError.accountChanged }
        guard !authBusy else { throw RepositoryError.accountChanged }
        let epoch = sessionEpoch
        let trimmed = email.trimmingCharacters(in: .whitespacesAndNewlines)
        authBusy = true
        authError = nil
        defer { if epoch == sessionEpoch { authBusy = false } }
        do {
            let response = try await api.checkEmail(email: trimmed)
            try await check(epoch)
            return response
        } catch {
            if await current(epoch) { authError = errorMessage(error) }
            throw error
        }
    }

    @discardableResult
    public func login(email: String, password: String) async -> String? {
        guard !transitioning else { return nil }
        let epoch = sessionEpoch
        guard !authBusy else { return nil }
        authBusy = true
        authError = nil
        defer { if epoch == sessionEpoch { authBusy = false } }
        do {
            let response = try await api.login(email: email.trimmingCharacters(in: .whitespacesAndNewlines), password: password)
            guard await current(epoch) else { return nil }
            await completeSignIn(response)
            return nil
        } catch {
            guard await current(epoch) else { return nil }
            authError = errorMessage(error)
            return (error as? RequestError)?.code
        }
    }

    public func setPassword(email: String, password: String) async throws {
        guard !transitioning else { throw RepositoryError.accountChanged }
        guard !authBusy else { throw RepositoryError.accountChanged }
        let epoch = sessionEpoch
        let trimmed = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard validWorkerPassword(password) else {
            let err = RequestError(code: "invalidPasswordFormat")
            authError = errorMessage(err)
            throw err
        }
        authBusy = true
        authError = nil
        defer { if epoch == sessionEpoch { authBusy = false } }
        do {
            let response = try await api.setPassword(email: trimmed, password: password)
            guard await current(epoch) else { throw RepositoryError.accountChanged }
            await completeSignIn(response)
        } catch {
            if await current(epoch) { authError = errorMessage(error) }
            throw error
        }
    }

    public func requestLoginCode(email: String) async {
        guard !transitioning else { return }
        let epoch = sessionEpoch
        guard !authBusy else { return }
        authBusy = true
        authError = nil
        defer { if epoch == sessionEpoch { authBusy = false } }
        do {
            let res = try await api.requestCode(email: email.trimmingCharacters(in: .whitespacesAndNewlines))
            guard await current(epoch) else { return }
            codeRequest = res
            codeResendUntil = Date().addingTimeInterval(res.resendAfterMs / 1000.0)
        } catch {
            guard await current(epoch) else { return }
            authError = errorMessage(error)
        }
    }

    public func verifyLoginCode(code: String) async {
        guard !transitioning else { return }
        let epoch = sessionEpoch
        guard !authBusy, let req = codeRequest else { return }
        authBusy = true
        authError = nil
        defer { if epoch == sessionEpoch { authBusy = false } }
        do {
            let response = try await api.verifyCode(email: req.email, code: code)
            guard await current(epoch) else { return }
            codeRequest = nil
            codeResendUntil = nil
            await completeSignIn(response)
        } catch {
            guard await current(epoch) else { return }
            authError = errorMessage(error)
        }
    }

    public func cancelCodeLogin() {
        codeRequest = nil
        codeResendUntil = nil
        authError = nil
    }

    public func changePassword(currentPassword: String?, newPassword: String) async throws {
        guard !transitioning else { throw RepositoryError.accountChanged }
        let epoch = sessionEpoch
        guard validWorkerPassword(newPassword) else {
            throw RequestError(code: "invalidPasswordFormat")
        }
        _ = try await api.changePassword(currentPassword: currentPassword, newPassword: newPassword)
        try await check(epoch)
    }

    public func logout(allDevices: Bool = false) async throws {
        guard !transitioning else { return }
        transitioning = true
        defer { transitioning = false }
        invalidate()
        var remoteError: Error?
        do {
            if allDevices { try await api.logoutAll() }
            else { try await api.logout() }
        } catch { remoteError = error }
        await transitionToSignedOut(lockReceipt: true)
        if authError != nil { throw RepositoryError.storageFailed }
        if let remoteError { throw remoteError }
        let epoch = sessionEpoch
        if let fresh = try? await api.status(), epoch == sessionEpoch, let caps = fresh.auth {
            authCapabilities = caps
        }
    }

    private func completeSignIn(_ response: VerifyCodeResponse) async {
        let prior = user?.id
        invalidate()
        resetUserState()
        let epoch = sessionEpoch
        let uid = response.user.id
        do {
            if let prior, prior != uid { try await repository.lockAccess(userId: prior) }
            let gen = try await repository.generation(userId: uid)
            try await check(epoch)
            let receipt = UserAccessReceipt(userId: uid, user: response.user, expires: response.sessionExpires)
            try await repository.authorize(receipt, generation: gen)
            try await restore(receipt, epoch: epoch, generation: gen)
            await refresh(manual: false)
            if await current(epoch), status?.connected == true || hasSavedGrades(saved) {
                completeOnboarding()
            }
        } catch {
            if sessionEpoch == epoch { authError = errorMessage(error); phase = .signedOut }
        }
    }

    private func cancelRefresh() {
        activeRefreshTask?.cancel()
        activeRefreshTask = nil
        activeRefreshID = nil
        activeScope = nil
        isSyncing = false
    }

    private func invalidate(keepRefresh: Bool = false) {
        sessionEpoch += 1
        if !keepRefresh { cancelRefresh() }
        scheduledRetryTask?.cancel()
        scheduledRetryTask = nil
        pendingWrite?.cancel()
        pendingWrite = nil
        workspacePushTask?.cancel()
        workspacePushTask = nil
    }

    private func resetUserState() {
        user = nil
        status = nil
        saved = .empty()
        appearance = .init()
        syncFeedback = nil
        refreshRetry = nil
        cooldownUntil = nil
        lastSyncedAt = nil
        visibilitySaving = false
        visibilityError = nil
        schoologyConnecting = false
        workspaceRevision = 0
        workspacePushVersion = 0
        campusLogin = nil
        carmenLogin = nil
        campusCourses = nil
        portalBusy = nil
        portalFeedback = [:]
        adminOverview = nil
        adminError = nil
        adminNotice = nil
        adminLoading = false
        adminInviting = false
        adminMutatingUserId = nil
        adminEpoch += 1
        authBusy = false
        cancelCodeLogin()
    }

    private func transitionToSignedOut(lockReceipt: Bool) async {
        let uid = user?.id
        invalidate()
        resetUserState()
        phase = .signedOut
        let wasTransitioning = transitioning
        transitioning = true
        defer { transitioning = wasTransitioning }
        var incomplete = false
        do { try await repository.setCleanupPending(true) } catch { incomplete = true }
        do {
            let last = try await repository.lastUserId()
            if lockReceipt, let target = uid ?? last { try await repository.lockAccess(userId: target) }
            try await repository.setLastUserId(nil)
        } catch { incomplete = true }
        do { try await api.clearLocalSessionToken() } catch { incomplete = true }
        if !incomplete {
            do { try await repository.setCleanupPending(false) } catch { incomplete = true }
        }
        if incomplete { authError = "Local sign-out was incomplete. Retry sign-out before reopening cached grades." }
    }

    private func rejected(_ error: Error) -> Bool {
        (error as? RequestError)?.sessionRejected == true
    }

    // MARK: - Refresh & Sync (Fresh-on-Open + Pull-to-Refresh + Single Persisted Cooldown Retry)

    public func refresh(manual: Bool, scope: RefreshScope = .active) async {
        let epoch = sessionEpoch
        guard !transitioning, phase != .signedOut else { return }
        while let existing = activeRefreshTask {
            let coalesce = activeScope == scope && !manual
            await existing.value
            guard !coalesce, await current(epoch) else { return }
        }
        let id = UUID()
        activeRefreshID = id
        activeScope = scope
        let task = Task { [weak self] in
            guard let self, sessionEpoch == epoch, !Task.isCancelled else { return }
            isSyncing = true
            await performRefresh(manual: manual, scope: scope)
            if activeRefreshID == id {
                activeRefreshTask = nil
                activeRefreshID = nil
                activeScope = nil
                isSyncing = false
            }
        }
        activeRefreshTask = task
        await task.value
    }

    private var schoologyDeadline: Double {
        max(status?.cooldown ?? 0, status?.refreshAvailableAt ?? 0,
            (cooldownUntil?.timeIntervalSince1970 ?? 0) * 1000,
            refreshRetry?.phase == .waiting ? refreshRetry?.due ?? 0 : 0)
    }

    private func performRefresh(manual: Bool, scope: RefreshScope) async {
        var epoch = sessionEpoch
        var claimed: RefreshRetry?
        do {
            try await check(epoch)
            let uid = user?.id
            let schoology = scope == .all || scope == .schoologyOnly || (scope == .active && primaryLms == .schoology)
            let now = Date().timeIntervalSince1970 * 1000
            let blocked = schoology && (!features.schoology || schoologyDeadline > now)
            if schoology, !blocked, let uid, let retry = refreshRetry, retry.phase == .waiting {
                if primaryLms == .schoology && retry.account == saved.account {
                    guard try await repository.claimRetry(userId: uid, retry: retry, generation: generation) else { return }
                    try await check(epoch)
                    claimed = retry
                    refreshRetry?.phase = .attempted
                } else {
                    refreshRetry = nil
                    try? await repository.clearRefreshRetry(userId: uid, expectedGeneration: generation)
                }
            }
            let started: RefreshStart
            if blocked {
                started = RefreshStart(status: try await api.status())
            } else {
                var previous = saved
                previous.primaryLms = primaryLms
                var summary: [String: MetadataSummaryEntry]?
                if let uid, schoology { summary = try await repository.loadMetadataSummary(userId: uid) }
                try await check(epoch)
                started = try await sync.beginRefresh(userId: uid ?? "", previous: previous, manual: manual,
                    scope: scope, expectedGeneration: generation, metadataSummary: summary).start
            }
            try await check(epoch)
            let remote = started.status
            if let caps = remote.auth { authCapabilities = caps }
            guard remote.authenticated, let active = remote.user, !active.id.isEmpty else {
                await transitionToSignedOut(lockReceipt: true)
                return
            }
            let id = active.id
            let switched = uid != id
            let lostAdmin = user?.features.admin == true && !active.features.admin
            if switched {
                claimed = nil
                invalidate(keepRefresh: true)
                epoch = sessionEpoch
                resetUserState()
                if let uid { try await repository.lockAccess(userId: uid) }
                let gen = try await repository.generation(userId: id)
                try await check(epoch)
                generation = gen
            } else if lostAdmin {
                adminEpoch += 1
                adminOverview = nil
                adminError = nil
                adminNotice = nil
                adminLoading = false
                adminInviting = false
                adminMutatingUserId = nil
            }
            var reset = false
            if let resetID = remote.resetId, !resetID.isEmpty {
                reset = try await repository.clear(userId: id, resetId: resetID, expectedGeneration: generation)
                guard epoch == sessionEpoch, !Task.isCancelled else { return }
                if reset {
                    invalidate(keepRefresh: true)
                    epoch = sessionEpoch
                    resetUserState()
                    generation += 1
                }
            }
            let oldReceipt = try await repository.loadAccessReceipt(userId: id)
            try await check(epoch)
            let expiry = remote.sessionExpires ?? oldReceipt?.expires ?? (Date().timeIntervalSince1970 * 1000 + 86_400_000)
            let receipt = UserAccessReceipt(userId: id, user: active, expires: expiry)
            if receipt != oldReceipt || switched || reset {
                try await repository.authorize(receipt, generation: generation)
                try await check(epoch)
            }
            if switched || reset {
                try await restore(receipt, epoch: epoch, generation: generation)
            }
            user = active
            status = remote
            if !remote.connected && remote.account == nil && saved.account == nil && hasSavedGrades(saved) {
                if let remoteRev = remote.workspaceRevision, remoteRev > workspaceRevision {
                    try await pullWorkspaceIfNewer(userId: id, remoteRevision: remoteRev, active: active, epoch: epoch)
                } else if remote.workspaceRevision == 0 {
                    scheduleWorkspacePush()
                }
                syncFeedback = nil
                let onboarded = try await repository.isOnboardingCompleted(userId: id)
                try await check(epoch)
                if onboarded || hasSavedGrades(saved) { phase = .ready }
                return
            }
            if saved.account == nil, let account = remote.account {
                let imported = try await repository.loadImportedAccount(userId: id)
                try await check(epoch)
                let adoptImported = hasSavedGrades(saved) && (imported == nil || imported == account)
                let seeded = try await repository.mutateSnapshot(userId: id, generation: generation) { current in
                    var next = adoptImported ? current : .empty()
                    if next.account == nil { next.account = account }
                    return next
                }
                try await check(epoch)
                try await publishSnapshot(seeded, epoch: epoch)
            }
            if let recovered = try await sync.recoverPendingIfCommitted(userId: id, status: remote) {
                try await check(epoch)
                try await publishSnapshot(recovered, epoch: epoch)
            }
            try await check(epoch)
            if let remoteRev = remote.workspaceRevision, remoteRev > workspaceRevision {
                try await pullWorkspaceIfNewer(userId: id, remoteRevision: remoteRev, active: active, epoch: epoch)
            }
            try await check(epoch)
            try await synchronizeVisibility(remote, epoch: epoch)
            let available = max(remote.cooldown ?? 0, remote.refreshAvailableAt ?? 0)
            if available > 0 { cooldownUntil = Date(timeIntervalSince1970: max(available, schoologyDeadline) / 1000) }
            var didRefreshLive = false
            let shouldClearDisconnectedSchoology =
                remote.connected && remote.schoologyConnected == false && saved.account != nil && saved.courses.contains(where: isSchoology)
            if active.features.schoology, schoology,
               shouldClearDisconnectedSchoology || (!blocked && (available <= Date().timeIntervalSince1970 * 1000 || started.schoology != nil) && remote.schoologyConnected == true) {
                do {
                    let result = try await sync.readSnapshotWithCooldown(userId: id, previous: saved, status: remote,
                        refreshMetadata: manual, initial: started.schoology, expectedGeneration: generation)
                    try await check(epoch)
                    try await publishSnapshot(result.state, epoch: epoch)
                    try await synchronizeVisibility(remote, epoch: epoch)
                    try await repository.clearRefreshRetry(userId: id, expectedGeneration: generation)
                    try await check(epoch)
                    scheduledRetryTask?.cancel()
                    refreshRetry = nil
                    claimed = nil
                    let deadline = max(available, result.cooldown ?? 0)
                    cooldownUntil = deadline > 0 ? Date(timeIntervalSince1970: deadline / 1000) : nil
                    syncFeedback = nil
                    lastSyncedAt = Date()
                    didRefreshLive = true
                } catch {
                    try await check(epoch)
                    if rejected(error) { throw error }
                    try await recordFailure(error, claimed: claimed, epoch: epoch)
                    claimed = nil
                }
            }
            if let claimed { try await failClaim(claimed, epoch: epoch) }
            for provider in [PortalProvider.campus, .carmen] where saved.account != nil {
                let campus = provider == .campus
                guard scope != .schoologyOnly, campus ? active.features.campus && scope != .carmen :
                        active.features.carmen && scope != .campus,
                      let portal = campus ? remote.portals?.campus : remote.portals?.carmen else { continue }
                do {
                    let refreshed = try await sync.refreshPortal(userId: id, previous: saved, status: portal,
                        provider: provider, prefetched: campus ? started.campus : started.carmen, expectedGeneration: generation)
                    try await check(epoch)
                    try await publishSnapshot(refreshed, epoch: epoch)
                    portalFeedback[provider] = nil
                    lastSyncedAt = Date()
                    didRefreshLive = true
                } catch {
                    try await check(epoch)
                    if rejected(error) { throw error }
                    portalFeedback[provider] = requestFeedback(error)
                }
            }
            if let remoteRev = remote.workspaceRevision,
               hasSavedGrades(saved),
               (remoteRev == 0 || didRefreshLive) {
                scheduleWorkspacePush()
            }
            let onboarded = try await repository.isOnboardingCompleted(userId: id)
            try await check(epoch)
            if onboarded || hasSavedGrades(saved) || (switched && remote.connected) { phase = .ready }
        } catch {
            guard await current(epoch) else { return }
            if rejected(error) { await transitionToSignedOut(lockReceipt: true); return }
            do { try await recordFailure(error, claimed: claimed, epoch: epoch) }
            catch { if await current(epoch) { syncFeedback = requestFeedback(error) } }
            if epoch == sessionEpoch && user == nil { phase = .signedOut }
        }
    }

    // MARK: - Encrypted Cross-Device Workspace Sync

    private func pullWorkspaceIfNewer(
        userId: String,
        remoteRevision: Int,
        active: HostedUser,
        epoch: Int
    ) async throws {
        let localRev = try await repository.loadWorkspaceRevision(userId: userId)
        try await check(epoch)
        guard remoteRevision > localRev else {
            workspaceRevision = localRev
            return
        }
        let response: SyncedWorkspaceResponse
        do {
            response = try await api.fetchWorkspace(expectedUserId: userId)
        } catch {
            try await check(epoch)
            if rejected(error) { throw error }
            return
        }
        try await check(epoch)
        guard user?.id == userId else { throw RepositoryError.accountChanged }
        if let remoteStatus = response.status, remoteStatus.user?.id == userId {
            status = remoteStatus
        }
        if let remoteSaved = response.saved {
            await pendingWrite?.value
            try await check(epoch)
            let localState = try await repository.loadActive(userId: userId)
            try await check(epoch)
            if let localAccount = localState.account,
               let remoteAccount = remoteSaved.account,
               localAccount != remoteAccount {
                return
            }
            let verifiedAccount = localState.account ?? status?.account
            let sanitized = sanitizeSavedState(remoteSaved, features: active.features, verifiedAccount: verifiedAccount)
            let merged = mergeSyncedState(local: localState, remote: sanitized, preferRemoteEdits: true)
            let stored = try await repository.save(merged, userId: userId, expectedGeneration: generation)
            try await check(epoch)
            try await publishSnapshot(stored, epoch: epoch)
        }
        if let remoteAppearance = response.appearance {
            let updated = appearance.applying(remoteAppearance)
            if updated != appearance {
                try await repository.saveAppearance(updated, userId: userId, expectedGeneration: generation)
                try await check(epoch)
                appearance = updated
            }
        }
        let nextRev = max(localRev, response.revision)
        try await repository.saveWorkspaceRevision(nextRev, userId: userId, expectedGeneration: generation)
        try await check(epoch)
        workspaceRevision = nextRev
    }

    private func scheduleWorkspacePush() {
        guard status?.workspaceRevision != nil, !transitioning, user != nil else { return }
        let epoch = sessionEpoch
        workspacePushVersion += 1
        let version = workspacePushVersion
        let prior = workspacePushTask
        workspacePushTask = Task { [weak self] in
            await prior?.value
            guard let self, await self.current(epoch), version == self.workspacePushVersion else { return }
            await self.pushWorkspace(epoch: epoch)
        }
    }

    public func flushWorkspaceSync() async {
        await workspacePushTask?.value
    }

    private func pushWorkspace(epoch: Int) async {
        let write = pendingWrite
        await write?.value
        guard await current(epoch), !transitioning,
              let activeUser = user,
              status?.workspaceRevision != nil else { return }
        do {
            let localState = try await repository.loadActive(userId: activeUser.id)
            guard await current(epoch), user?.id == activeUser.id else { return }
            guard hasSavedGrades(localState) || localState.gpa != nil || localState.carmenGpa != nil || !localState.scenarios.isEmpty else {
                return
            }
            let baseRev = try await repository.loadWorkspaceRevision(userId: activeUser.id)
            guard await current(epoch), user?.id == activeUser.id else { return }
            let request = SaveWorkspaceRequest(
                baseRevision: baseRev,
                saved: localState,
                appearance: SyncedAppearance(settings: appearance)
            )
            do {
                let res = try await api.saveWorkspace(request, expectedUserId: activeUser.id)
                guard await current(epoch), user?.id == activeUser.id else { return }
                try await repository.saveWorkspaceRevision(res.revision, userId: activeUser.id, expectedGeneration: generation)
                workspaceRevision = res.revision
                status?.workspaceRevision = res.revision
            } catch let error as RequestError where error.code == "workspaceConflict" {
                guard await current(epoch), user?.id == activeUser.id else { return }
                let remote = try await api.fetchWorkspace(expectedUserId: activeUser.id)
                guard await current(epoch), user?.id == activeUser.id else { return }
                if let remoteStatus = remote.status, remoteStatus.user?.id == activeUser.id {
                    status = remoteStatus
                }
                var toPush = localState
                if let remoteSaved = remote.saved {
                    await pendingWrite?.value
                    guard await current(epoch), user?.id == activeUser.id else { return }
                    let latestLocal = try await repository.loadActive(userId: activeUser.id)
                    guard await current(epoch), user?.id == activeUser.id else { return }
                    if let localAccount = latestLocal.account,
                       let remoteAccount = remoteSaved.account,
                       localAccount != remoteAccount {
                        return
                    }
                    let verifiedAccount = latestLocal.account ?? status?.account
                    let sanitized = sanitizeSavedState(remoteSaved, features: activeUser.features, verifiedAccount: verifiedAccount)
                    let merged = mergeSyncedState(local: latestLocal, remote: sanitized, preferRemoteEdits: false)
                    let stored = try await repository.save(merged, userId: activeUser.id, expectedGeneration: generation)
                    guard await current(epoch), user?.id == activeUser.id else { return }
                    try await publishSnapshot(stored, epoch: epoch)
                    toPush = stored
                }
                let retryRequest = SaveWorkspaceRequest(
                    baseRevision: remote.revision,
                    saved: toPush,
                    appearance: SyncedAppearance(settings: appearance)
                )
                let retryRes = try await api.saveWorkspace(retryRequest, expectedUserId: activeUser.id)
                guard await current(epoch), user?.id == activeUser.id else { return }
                try await repository.saveWorkspaceRevision(retryRes.revision, userId: activeUser.id, expectedGeneration: generation)
                workspaceRevision = retryRes.revision
                status?.workspaceRevision = retryRes.revision
            } catch let error as RequestError where error.code == "workspaceAccountMismatch" {
                return
            }
        } catch {
            guard await current(epoch) else { return }
            if rejected(error) {
                await transitionToSignedOut(lockReceipt: true)
            }
        }
    }

    private func synchronizeVisibility(_ remote: HostedStatus, epoch: Int) async throws {
        guard let uid = user?.id, remote.user?.id == uid, features.schoology else { return }
        do {
            let updated = try await sync.synchronizeVisibility(userId: uid, local: saved, status: remote, expectedGeneration: generation)
            try await check(epoch)
            if let current = saved.schoologyVisibility, current.scope == updated.schoologyVisibility?.scope,
               current.revision > (updated.schoologyVisibility?.revision ?? -1) { return }
            saved.hiddenSchoology = updated.hiddenSchoology
            saved.schoologyVisibility = updated.schoologyVisibility
        } catch {
            try await check(epoch)
            if rejected(error) { throw error }
            visibilityError = errorMessage(error)
        }
    }

    private func failClaim(_ retry: RefreshRetry, epoch: Int) async throws {
        guard let uid = user?.id else { return }
        let failed = try await repository.failRetry(userId: uid, retry: retry, generation: generation)
        try await check(epoch)
        if let failed { refreshRetry = failed }
    }

    private func recordFailure(_ error: Error, claimed: RefreshRetry?, epoch: Int) async throws {
        if let request = error as? RequestError, request.code == "rateLimited",
           let uid = user?.id, let account = status?.account ?? saved.account,
           let planned = try await repository.planRetry(userId: uid, account: account,
               retryAfter: request.retryAfter ?? 60, expectedGeneration: generation) {
            try await check(epoch)
            refreshRetry = planned
            cooldownUntil = Date(timeIntervalSince1970: planned.due / 1000)
            scheduleSinglePersistedRetryIfWaiting(userId: uid, retry: planned)
        } else if let claimed {
            try await failClaim(claimed, epoch: epoch)
        }
        try await check(epoch)
        syncFeedback = requestFeedback(error)
    }

    private func scheduleSinglePersistedRetryIfWaiting(userId: String, retry: RefreshRetry) {
        scheduledRetryTask?.cancel()
        scheduledRetryTask = nil
        guard retry.phase == .waiting, features.schoology, primaryLms == .schoology else { return }
        let epoch = sessionEpoch
        let deadline = max(retry.due, schoologyDeadline)
        cooldownUntil = Date(timeIntervalSince1970: deadline / 1000)
        scheduledRetryTask = Task { [weak self] in
            while !Task.isCancelled {
                let waitMs = deadline - Date().timeIntervalSince1970 * 1000
                if waitMs <= 0 { break }
                do { try await Task.sleep(for: .milliseconds(Int64(min(86_400_000, waitMs.rounded(.up))))) }
                catch { return }
            }
            guard let self, await current(epoch), user?.id == userId, refreshRetry == retry else { return }
            if schoologyDeadline > Date().timeIntervalSince1970 * 1000 {
                scheduleSinglePersistedRetryIfWaiting(userId: userId, retry: retry)
                return
            }
            await refresh(manual: false, scope: .schoologyOnly)
        }
    }

    // MARK: - Schoology Connection & Course Visibility

    public func connectSchoology(key: String, secret: String) async throws {
        guard let activeUser = user else { throw RequestError(code: "signInRequired") }
        guard !transitioning else { throw RepositoryError.accountChanged }
        cancelRefresh()
        let epoch = sessionEpoch
        schoologyConnecting = true
        defer { if epoch == sessionEpoch { schoologyConnecting = false } }
        let currentStatus: HostedStatus
        do {
            if let status { currentStatus = status }
            else { currentStatus = try await api.status() }
            try await check(epoch)
            guard currentStatus.user?.id == activeUser.id else { throw RepositoryError.accountChanged }
            let creds = SchoologyCredentials(
                key: key.trimmingCharacters(in: .whitespacesAndNewlines),
                secret: secret.trimmingCharacters(in: .whitespacesAndNewlines)
            )
            let result = try await sync.readSnapshotWithCooldown(userId: activeUser.id, previous: saved, status: currentStatus,
                credentials: creds, refreshMetadata: true, expectedGeneration: generation)
            try await check(epoch)
            try await publishSnapshot(result.state, epoch: epoch)
            scheduledRetryTask?.cancel()
            scheduledRetryTask = nil
            refreshRetry = nil
            cooldownUntil = nil
            try? await repository.clearRefreshRetry(userId: activeUser.id, expectedGeneration: generation)
            try await reloadStatus(epoch)
            syncFeedback = nil
            lastSyncedAt = Date()
        } catch {
            if epoch == sessionEpoch && rejected(error) {
                await transitionToSignedOut(lockReceipt: true)
            }
            throw error
        }
    }

    private func reloadStatus(_ epoch: Int) async throws {
        do {
            let fresh = try await api.status()
            try await check(epoch)
            guard fresh.authenticated else { throw RequestError(code: "signInRequired") }
            guard fresh.user?.id == user?.id else { throw RepositoryError.accountChanged }
            status = fresh
            try await synchronizeVisibility(fresh, epoch: epoch)
        } catch {
            try await check(epoch)
            if rejected(error) {
                await transitionToSignedOut(lockReceipt: true)
                throw error
            }
            if error is RepositoryError { throw error }
        }
        try await check(epoch)
    }

    public func disconnectSchoology() async throws {
        guard let activeUser = user else { throw RequestError(code: "signInRequired") }
        guard !transitioning else { throw RepositoryError.accountChanged }
        cancelRefresh()
        let epoch = sessionEpoch
        do {
            try await api.disconnectSchoology()
        } catch {
            if epoch == sessionEpoch && rejected(error) {
                await transitionToSignedOut(lockReceipt: true)
            }
            throw error
        }
        try await check(epoch)
        scheduledRetryTask?.cancel()
        scheduledRetryTask = nil
        refreshRetry = nil
        cooldownUntil = nil
        syncFeedback = nil
        try await repository.clearRefreshRetry(userId: activeUser.id, expectedGeneration: generation)
        let updatedStatus = try await api.status()
        try await check(epoch)
        guard updatedStatus.user?.id == activeUser.id else { throw RepositoryError.accountChanged }
        let cleared = try await repository.mutateSnapshot(userId: activeUser.id, generation: generation, clearVisibility: true) { [sync] current in
            var next = sync.schoologyState(current, schoologyAccount: nil)
            next.account = updatedStatus.account
            return next
        }
        try await check(epoch)
        status = updatedStatus
        try await publishSnapshot(cleared, epoch: epoch)
    }

    public func setCourseHidden(_ course: Course, hidden: Bool) async {
        guard features.schoology, let activeUser = user, isSchoology(course) else { return }
        let sectionKey = physicalKey(course)
        guard let visAccount = status?.schoologyVisibility?.account ?? saved.schoologyVisibility?.account ?? course.fields["user_id"] ?? saved.account else {
            return
        }
        let scope = status?.schoologyVisibility?.scope ?? saved.schoologyVisibility?.scope ?? ""
        let epoch = sessionEpoch
        visibilitySaving = true
        visibilityError = nil
        defer { if sessionEpoch == epoch { visibilitySaving = false } }
        do {
            var body: JSONRow = [
                "account": .string(visAccount),
                "section": .string(sectionKey),
                "hidden": .bool(hidden),
            ]
            if !scope.isEmpty { body["scope"] = .string(scope) }
            let remote = try await api.updateCourseVisibility(body: body)
            try await check(epoch)
            let merged = try await sync.mergeVisibility(userId: activeUser.id, account: saved.account ?? visAccount,
                remote: remote, expectedGeneration: generation)
            try await check(epoch)
            if let current = saved.schoologyVisibility, current.scope == remote.scope, current.revision > remote.revision { return }
            if merged.schoologyVisibility?.revision == remote.revision {
                status?.schoologyVisibility = remote
                saved.hiddenSchoology = merged.hiddenSchoology
                saved.schoologyVisibility = merged.schoologyVisibility
            }
        } catch {
            guard await current(epoch) else { return }
            if rejected(error) {
                await transitionToSignedOut(lockReceipt: true)
                return
            }
            visibilityError = errorMessage(error)
        }
    }

    public func setPrimaryLms(_ lms: PrimaryLMS) async {
        guard user != nil else { return }
        let target: PrimaryLMS = (lms == .carmen && features.carmen) ? .carmen : .schoology
        guard saved.primaryLms != target else { return }
        var next = saved
        next.primaryLms = target
        persistLocalState(next)
        if let retry = refreshRetry, let uid = user?.id { scheduleSinglePersistedRetryIfWaiting(userId: uid, retry: retry) }
        await pendingWrite?.value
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

    private func mutateScenario(for courseID: String, _ transform: @escaping @Sendable (inout Scenario) -> Void) {
        let account = saved.account
        let apply: @Sendable (inout SavedState) -> Void = { state in
            var scenario = state.scenarios[courseID] ?? .empty()
            transform(&scenario)
            state.scenarios[courseID] = scenario.isEmpty ? nil : scenario
        }
        apply(&saved)
        enqueueWrite { repo, uid, gen in
            try await repo.update(userId: uid, account: account, expectedGeneration: gen, mutate: apply)
        }
        scheduleWorkspacePush()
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

    private func enqueueWrite(_ operation: @escaping @Sendable (LocalRepository, String, Int) async throws -> Void) {
        guard let uid = user?.id else { return }
        let epoch = sessionEpoch
        writeRevision += 1
        let prior = pendingWrite
        pendingWrite = Task {
            await prior?.value
            guard await current(epoch) else { return }
            do { try await operation(repository, uid, generation) }
            catch { if await current(epoch) { syncFeedback = requestFeedback(error) } }
        }
    }

    private func publishSnapshot(_ snapshot: SavedState, epoch: Int) async throws {
        guard let uid = user?.id else { throw RepositoryError.accountChanged }
        while true {
            let version = writeRevision
            await pendingWrite?.value
            try await check(epoch)
            var latest = try await repository.loadActive(userId: uid)
            try await check(epoch)
            guard writeRevision == version else { continue }
            if latest.account == snapshot.account { latest.metadata = snapshot.metadata }
            saved = latest
            return
        }
    }

    nonisolated private static func mergeGpa(_ current: GpaSettings?, from prior: GpaSettings?, to next: GpaSettings?) -> GpaSettings? {
        guard prior != next else { return current }
        guard let next, let prior, var result = current else { return next }
        if prior.weighting != next.weighting { result.weighting = next.weighting }
        for key in Set(prior.courses.keys).union(next.courses.keys) where prior.courses[key] != next.courses[key] {
            result.courses[key] = next.courses[key]
        }
        return result
    }

    private func persistLocalState(_ next: SavedState) {
        let prior = saved
        saved = next
        enqueueWrite { repo, uid, gen in
            try await repo.update(userId: uid, account: prior.account, expectedGeneration: gen) { state in
                state.gpa = Self.mergeGpa(state.gpa, from: prior.gpa, to: next.gpa)
                state.carmenGpa = Self.mergeGpa(state.carmenGpa, from: prior.carmenGpa, to: next.carmenGpa)
                if prior.primaryLms != next.primaryLms { state.primaryLms = next.primaryLms }
                for id in Set(prior.scenarios.keys).union(next.scenarios.keys) where prior.scenarios[id] != next.scenarios[id] {
                    state.scenarios[id] = next.scenarios[id]
                }
            }
        }
        scheduleWorkspacePush()
    }

    // MARK: - .gvpack Backup Import & Clear Data

    public func importGvpack(rawText: String, passphrase: String) async throws -> [ImportSummaryRow] {
        guard let activeUser = user else { throw RequestError(code: "signInRequired") }
        guard !transitioning else { throw RepositoryError.accountChanged }
        transitioning = true
        var shouldPushWorkspace = false
        defer {
            transitioning = false
            if shouldPushWorkspace { scheduleWorkspacePush() }
        }
        let payload = try decryptMigrationBackup(rawText, passphrase: passphrase)
        let currentConnectedAccount = status?.connected == true ? status?.account : nil
        let backupAccount = payload.credentials?.schoology?.account ?? payload.local?.saved?.account
        if let currentConnectedAccount, payload.local?.saved != nil {
            guard let backupAccount, backupAccount == currentConnectedAccount else {
                throw RequestError(code: "disconnectBeforeSwitchingAccounts", status: 409)
            }
        }

        cancelRefresh()
        scheduledRetryTask?.cancel()
        scheduledRetryTask = nil
        await pendingWrite?.value
        let epoch = sessionEpoch
        let expectedGeneration = generation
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
                do {
                    let res = try await api.importBackup(filtered)
                    if res.schoology.error == "disconnectBeforeSwitchingAccounts"
                        || res.campus.error == "disconnectBeforeSwitchingAccounts"
                        || res.carmen.error == "disconnectBeforeSwitchingAccounts" {
                        throw RequestError(code: "disconnectBeforeSwitchingAccounts", status: 409)
                    }
                    response = res
                } catch let error as RequestError where error.sessionRejected {
                    await transitionToSignedOut(lockReceipt: true)
                    throw error
                } catch let error as RequestError where error.status == 409 || error.code == "disconnectBeforeSwitchingAccounts" {
                    throw error
                } catch {
                    rows.append(.init(tone: .warn, text: "Credentials couldn’t be imported. Reconnect your providers manually in Settings."))
                }
                try await check(epoch)
            }
            if let res = response {
                if res.schoology.keptExisting == true {
                    if res.schoology.status == "failed" {
                        rows.append(.init(tone: .warn, text: "Backup Schoology keys weren’t accepted, so your existing active Schoology connection was kept."))
                    } else {
                        rows.append(.init(tone: .ok, text: "Kept your existing active Schoology connection."))
                    }
                } else if res.schoology.status == "connected" {
                    rows.append(.init(tone: .ok, text: "Schoology API keys verified and saved to your private vault."))
                } else if res.schoology.status == "failed" {
                    let detail = res.schoology.error.map { errorMessage(RequestError(code: $0)) } ?? "Verification failed."
                    rows.append(.init(tone: .warn, text: "Schoology keys couldn’t be verified (\(detail)). Re-enter them in Settings."))
                }
                if res.visibility.status == "imported" && res.visibility.count > 0 {
                    let noun = res.visibility.count == 1 ? "class" : "classes"
                    rows.append(.init(tone: .ok, text: "Restored \(res.visibility.count) hidden \(noun)."))
                }
                if res.campus.keptExisting == true {
                    rows.append(.init(tone: .ok, text: "Kept your existing active Infinite Campus connection."))
                } else if res.campus.status == "connected" {
                    rows.append(.init(tone: .ok, text: "Infinite Campus session verified and active."))
                } else if res.campus.status == "needsReconnect" {
                    rows.append(.init(tone: .warn, text: "Infinite Campus session expired — your district and selected classes were kept. Reconnect in Settings."))
                } else if res.campus.status == "failed" {
                    rows.append(.init(tone: .warn, text: "Infinite Campus couldn’t be imported. Reconnect it in Settings."))
                }
                if res.carmen.keptExisting == true {
                    rows.append(.init(tone: .ok, text: "Kept your existing active CarmenCanvas connection."))
                } else if res.carmen.status == "connected" {
                    rows.append(.init(tone: .ok, text: "CarmenCanvas session verified and active."))
                } else if res.carmen.status == "needsReconnect" || res.carmen.status == "failed" {
                    rows.append(.init(tone: .warn, text: "The backup’s CarmenCanvas session couldn’t be verified. Check your connection in Settings."))
                }
            }
        }

        await pendingWrite?.value
        try await check(epoch)
        let resolvedAccount = response?.account ?? currentConnectedAccount
        if let localSaved = payload.local?.saved {
            let sanitized = sanitizeSavedState(localSaved, features: activeUser.features, verifiedAccount: resolvedAccount)
            let restored = try await repository.save(
                sanitized,
                userId: activeUser.id,
                expectedGeneration: expectedGeneration,
                clearVisibility: true,
                importedAccount: resolvedAccount == nil ? backupAccount : nil,
                updateImportedAccount: true,
                clearPending: true
            )
            try await check(epoch)
            try await publishSnapshot(restored, epoch: epoch)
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

        if let importedAppearance = payload.local?.appearance {
            let updated = appearance.applying(importedAppearance)
            if updated != appearance {
                try await repository.saveAppearance(updated, userId: activeUser.id, expectedGeneration: expectedGeneration)
                try await check(epoch)
                appearance = updated
                rows.append(.init(tone: .ok, text: "Theme, grade order, and density preferences restored."))
            }
        }

        if rows.isEmpty {
            rows.append(.init(tone: .info, text: "Backup verified, with no additional data to import."))
        }

        try await repository.setOnboardingCompleted(true, userId: activeUser.id, expectedGeneration: expectedGeneration)
        try await check(epoch)
        try await reloadStatus(epoch)
        let connectedProvider = response.map {
            $0.schoology.status == "connected" || $0.campus.status == "connected" || $0.carmen.status == "connected"
        } ?? false
        if connectedProvider && payload.local?.saved == nil {
            await refresh(manual: true)
        }
        if payload.local?.saved != nil || payload.local?.appearance != nil {
            shouldPushWorkspace = true
        }
        return rows
    }

    public func clearAllUserData() async throws {
        guard let activeUser = user else { throw RequestError(code: "signInRequired") }
        guard !transitioning else { throw RepositoryError.accountChanged }
        transitioning = true
        defer { transitioning = false }
        let epoch = sessionEpoch
        let previousExpires = status?.sessionExpires
        let res: ClearDataResponse
        do {
            res = try await api.clearData()
        } catch {
            if epoch == sessionEpoch && rejected(error) {
                await transitionToSignedOut(lockReceipt: true)
            }
            throw error
        }
        try await check(epoch)
        invalidate()
        let nextEpoch = sessionEpoch
        let cleared = try await repository.clear(userId: activeUser.id, resetId: res.resetId, expectedGeneration: generation)
        guard nextEpoch == sessionEpoch else { throw RepositoryError.accountChanged }
        if cleared { generation += 1 }
        resetUserState()
        user = activeUser
        if let expires = previousExpires, expires > Date().timeIntervalSince1970 * 1000 {
            let receipt = UserAccessReceipt(userId: activeUser.id, user: activeUser, expires: expires)
            try? await repository.authorize(receipt, generation: generation)
        }
        phase = .onboarding
        try await reloadStatus(nextEpoch)
        if let expires = status?.sessionExpires, expires > Date().timeIntervalSince1970 * 1000 {
            let receipt = UserAccessReceipt(userId: activeUser.id, user: status?.user ?? activeUser, expires: expires)
            try? await repository.authorize(receipt, generation: generation)
        }
    }

    // MARK: - Appearance, Onboarding, & Server Config

    public func updateAppearance(_ transform: (inout UserAppearanceSettings) -> Void) {
        let prior = appearance
        transform(&appearance)
        let settings = appearance
        enqueueWrite { repo, uid, gen in
            try await repo.mergeAppearance(from: prior, to: settings, userId: uid, generation: gen)
        }
        if SyncedAppearance(settings: prior) != SyncedAppearance(settings: settings) {
            scheduleWorkspacePush()
        }
    }

    public func completeOnboarding() {
        phase = .ready
        enqueueWrite { repo, uid, gen in
            try await repo.setOnboardingCompleted(true, userId: uid, expectedGeneration: gen)
        }
    }

    public func updateServerURL(_ raw: String) async throws {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = trimmed.isEmpty ? defaultServerURL : URL(string: trimmed),
              let target = HostedAPIClient.originURL(url) else { throw RequestError(code: "originRejected") }
        if target == serverURL {
            try await repository.setServerURLOverride(trimmed.isEmpty ? nil : target)
            return
        }
        guard !transitioning else { throw RepositoryError.accountChanged }
        transitioning = true
        defer { transitioning = false }
        await transitionToSignedOut(lockReceipt: true)
        guard authError == nil else { throw RepositoryError.storageFailed }
        try await repository.setServerURLOverride(trimmed.isEmpty ? nil : target)
        await repository.setActiveOrigin(target)
        try await api.setBaseURL(target)
        serverURL = target
        authCapabilities = .init()
    }

    // MARK: - Portals (Infinite Campus & CarmenCanvas)

    public func startPortalSignIn(_ provider: PortalProvider) async {
        guard !transitioning else { return }
        let epoch = sessionEpoch
        portalBusy = provider
        portalFeedback[provider] = nil
        defer { if epoch == sessionEpoch { portalBusy = nil } }
        do {
            let login = try await api.portalStart(provider)
            guard await current(epoch) else { return }
            if provider == .campus {
                campusLogin = login
                campusCourses = nil
            } else {
                carmenLogin = login
            }
        } catch {
            guard await current(epoch) else { return }
            portalFeedback[provider] = requestFeedback(error)
        }
    }

    public func checkPortalProgress(_ provider: PortalProvider, retry: Bool = false) async -> Bool {
        guard !transitioning else { return false }
        let epoch = sessionEpoch
        let login = provider == .campus ? campusLogin : carmenLogin
        guard let login else { return false }
        do {
            let result: SignInProgress
            if let attempt = login.attempt {
                result = try await api.portalProgress(provider, attempt: attempt, retry: retry)
                guard await current(epoch) else { return false }
            } else {
                result = try await api.portalFinish(provider)
                guard await current(epoch) else { return false }
            }
            if result.state == "connected" {
                if provider == .campus { campusLogin = nil } else { carmenLogin = nil }
                portalFeedback[provider] = nil
                if provider == .campus && result.firstConnection == true {
                    await loadCampusCourses()
                    guard await current(epoch) else { return false }
                }
                await refresh(manual: false, scope: provider == .campus ? .campus : .carmen)
                return true
            }
            return false
        } catch let error as RequestError {
            guard await current(epoch) else { return false }
            if error.code == "portalSignInExpired" {
                if provider == .campus { campusLogin = nil } else { carmenLogin = nil }
            }
            portalFeedback[provider] = requestFeedback(error)
            return false
        } catch {
            guard await current(epoch) else { return false }
            portalFeedback[provider] = requestFeedback(error)
            return false
        }
    }

    public func cancelPortalSignIn(_ provider: PortalProvider) async {
        guard !transitioning else { return }
        let epoch = sessionEpoch
        let login = provider == .campus ? campusLogin : carmenLogin
        portalBusy = provider
        defer { if epoch == sessionEpoch { portalBusy = nil } }
        _ = try? await api.portalCancel(provider, attempt: login?.attempt)
        guard await current(epoch) else { return }
        if provider == .campus { campusLogin = nil } else { carmenLogin = nil }
        portalFeedback[provider] = nil
        try? await reloadStatus(epoch)
    }

    public func loadCampusCourses() async {
        guard !transitioning else { return }
        let epoch = sessionEpoch
        portalBusy = .campus
        portalFeedback[.campus] = nil
        defer { if epoch == sessionEpoch { portalBusy = nil } }
        do {
            let response = try await api.portalCourses(.campus)
            guard await current(epoch) else { return }
            campusCourses = response.courses
        } catch {
            guard await current(epoch) else { return }
            portalFeedback[.campus] = requestFeedback(error)
        }
    }

    public func saveCampusSelection(_ selected: [String]) async throws {
        guard !transitioning else { throw RepositoryError.accountChanged }
        let epoch = sessionEpoch
        portalBusy = .campus
        portalFeedback[.campus] = nil
        defer { if epoch == sessionEpoch { portalBusy = nil } }
        _ = try await api.portalSelect(.campus, selected: selected)
        try await check(epoch)
        if let uid = user?.id {
            let local = try await repository.update(userId: uid, account: saved.account, expectedGeneration: generation) {
                $0.campusSelected = selected
            }
            try await check(epoch)
            saved.campusSelected = local.campusSelected
        }
        await refresh(manual: false, scope: .campus)
    }

    public func disconnectPortal(_ provider: PortalProvider) async {
        guard !transitioning else { return }
        let epoch = sessionEpoch
        portalBusy = provider
        portalFeedback[provider] = nil
        defer { if epoch == sessionEpoch { portalBusy = nil } }
        do {
            _ = try await api.portalDisconnect(provider)
            guard await current(epoch) else { return }
            if provider == .campus {
                campusLogin = nil
                campusCourses = nil
            } else {
                carmenLogin = nil
            }
            await refresh(manual: false, scope: provider == .campus ? .campus : .carmen)
        } catch {
            guard await current(epoch) else { return }
            portalFeedback[provider] = requestFeedback(error)
        }
    }

    public func fetchCarmenCompatibilityReport() async throws -> String {
        guard !transitioning else { throw RepositoryError.accountChanged }
        let epoch = sessionEpoch
        guard let report = try await api.carmenCompatibilityReport() else {
            throw RequestError(code: "compatibilityUnavailable", provider: "carmen")
        }
        try await check(epoch)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(report)
        return String(decoding: data, as: UTF8.self)
    }

    // MARK: - Host Admin (Owner-Only)

    private func currentAdmin(_ epoch: Int, _ admin: Int) async -> Bool {
        guard admin == adminEpoch else { return false }
        return await current(epoch)
    }

    public func loadAdminOverview() async {
        guard !transitioning else { return }
        let epoch = sessionEpoch
        let admin = adminEpoch
        guard features.admin else { return }
        adminLoading = true
        adminError = nil
        defer { if epoch == sessionEpoch && admin == adminEpoch { adminLoading = false } }
        do {
            let overview = try await api.adminOverview()
            guard await currentAdmin(epoch, admin) else { return }
            adminOverview = overview
        } catch {
            guard await currentAdmin(epoch, admin) else { return }
            adminError = "Couldn’t load host admin overview. " + errorMessage(error)
        }
    }

    @discardableResult
    public func inviteUser(email: String, features: EditableUserFeatures) async throws -> AdminUserSummary {
        guard !transitioning else { throw RepositoryError.accountChanged }
        let epoch = sessionEpoch
        let admin = adminEpoch
        guard self.features.admin else { throw RequestError(code: "adminRequired") }
        let trimmed = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw RequestError(code: "invalidEmail") }
        guard !adminInviting else { throw RepositoryError.accountChanged }
        adminInviting = true
        adminError = nil
        adminNotice = nil
        defer { if epoch == sessionEpoch && admin == adminEpoch { adminInviting = false } }
        do {
            let res = try await api.adminInviteUser(email: trimmed, features: features)
            guard await currentAdmin(epoch, admin) else { throw RepositoryError.accountChanged }
            adminNotice = "Approved \(res.user.email). Share your GradeViewer link — they’ll pick a password when they sign in."
            await loadAdminOverview()
            guard await currentAdmin(epoch, admin) else { throw RepositoryError.accountChanged }
            return res.user
        } catch {
            if await currentAdmin(epoch, admin) { adminError = errorMessage(error) }
            throw error
        }
    }

    @discardableResult
    public func allowPasswordReset(userId: String) async throws -> AdminUserSummary {
        guard !transitioning else { throw RepositoryError.accountChanged }
        let epoch = sessionEpoch
        let admin = adminEpoch
        guard features.admin else { throw RequestError(code: "adminRequired") }
        guard adminMutatingUserId == nil else { throw RepositoryError.accountChanged }
        adminMutatingUserId = userId
        adminError = nil
        adminNotice = nil
        defer { if epoch == sessionEpoch && admin == adminEpoch { adminMutatingUserId = nil } }
        do {
            let res = try await api.allowPasswordReset(userId: userId)
            guard await currentAdmin(epoch, admin) else { throw RepositoryError.accountChanged }
            adminNotice = "Password reset enabled for \(res.user.email) for 24 hours. Their old sessions were signed out — they’ll choose a new password when they sign in."
            await loadAdminOverview()
            guard await currentAdmin(epoch, admin) else { throw RepositoryError.accountChanged }
            return res.user
        } catch {
            if await currentAdmin(epoch, admin) { adminError = errorMessage(error) }
            throw error
        }
    }

    @discardableResult
    public func cancelPasswordReset(userId: String) async throws -> AdminUserSummary {
        guard !transitioning else { throw RepositoryError.accountChanged }
        let epoch = sessionEpoch
        let admin = adminEpoch
        guard features.admin else { throw RequestError(code: "adminRequired") }
        guard adminMutatingUserId == nil else { throw RepositoryError.accountChanged }
        adminMutatingUserId = userId
        adminError = nil
        adminNotice = nil
        defer { if epoch == sessionEpoch && admin == adminEpoch { adminMutatingUserId = nil } }
        do {
            let res = try await api.cancelPasswordReset(userId: userId)
            guard await currentAdmin(epoch, admin) else { throw RepositoryError.accountChanged }
            adminNotice = "Canceled password reset for \(res.user.email). Their previous password still works."
            await loadAdminOverview()
            guard await currentAdmin(epoch, admin) else { throw RepositoryError.accountChanged }
            return res.user
        } catch {
            if await currentAdmin(epoch, admin) { adminError = errorMessage(error) }
            throw error
        }
    }

    public func updateUser(
        _ target: AdminUserSummary,
        approved: Bool? = nil,
        features: EditableUserFeatures? = nil
    ) async {
        guard !transitioning else { return }
        let epoch = sessionEpoch
        let admin = adminEpoch
        guard self.features.admin, adminMutatingUserId == nil else { return }
        adminMutatingUserId = target.id
        adminError = nil
        adminNotice = nil
        defer { if epoch == sessionEpoch && admin == adminEpoch { adminMutatingUserId = nil } }
        do {
            _ = try await api.adminUpdateUser(userId: target.id, approved: approved, features: features)
            guard await currentAdmin(epoch, admin) else { return }
            if approved == false {
                adminNotice = "Revoked access for \(target.email) and signed out their active sessions."
            } else if approved == true {
                adminNotice = "Restored sign-in access for \(target.email)."
            } else {
                adminNotice = "Updated permissions for \(target.email)."
            }
            await loadAdminOverview()
            guard await currentAdmin(epoch, admin) else { return }
            if target.role == .owner {
                await refresh(manual: false)
            }
        } catch {
            guard await currentAdmin(epoch, admin) else { return }
            adminError = errorMessage(error)
        }
    }

    public func deleteUser(_ target: AdminUserSummary) async {
        guard !transitioning else { return }
        let epoch = sessionEpoch
        let admin = adminEpoch
        guard features.admin, adminMutatingUserId == nil else { return }
        adminMutatingUserId = target.id
        adminError = nil
        adminNotice = nil
        defer { if epoch == sessionEpoch && admin == adminEpoch { adminMutatingUserId = nil } }
        do {
            _ = try await api.adminDeleteUser(userId: target.id)
            guard await currentAdmin(epoch, admin) else { return }
            adminNotice = "Removed \(target.email) and permanently purged their encrypted vault."
            await loadAdminOverview()
        } catch {
            guard await currentAdmin(epoch, admin) else { return }
            adminError = errorMessage(error)
        }
    }
}
