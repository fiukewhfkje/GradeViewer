import Darwin
import Foundation

public enum AppTheme: String, Codable, Sendable, CaseIterable {
    case system, light, dark
}

public enum GradeOrder: String, Codable, Sendable, CaseIterable {
    case percent, letter
}

public enum CourseDensity: String, Codable, Sendable, CaseIterable {
    case comfortable, compact
}

public enum RefreshRetryPhase: String, Codable, Sendable {
    case waiting, attempted, failed
}

public enum RepositoryError: String, Error, Equatable, Sendable {
    case signInRequired, accountChanged, storageFailed, unsupportedLocalSchema
}

public struct UserAppearanceSettings: Codable, Hashable, Sendable {
    public var theme: AppTheme
    public var gradeOrder: GradeOrder
    public var courseDensity: CourseDensity
    public var biometricLockEnabled: Bool

    public init(
        theme: AppTheme = .system,
        gradeOrder: GradeOrder = .percent,
        courseDensity: CourseDensity = .comfortable,
        biometricLockEnabled: Bool = false
    ) {
        self.theme = theme
        self.gradeOrder = gradeOrder
        self.courseDensity = courseDensity
        self.biometricLockEnabled = biometricLockEnabled
    }
}

public struct RefreshRetry: Codable, Hashable, Sendable {
    public var account: String
    public var due: Double
    public var phase: RefreshRetryPhase

    public init(
        account: String,
        due: Double,
        phase: RefreshRetryPhase
    ) {
        self.account = account
        self.due = due
        self.phase = phase
    }
}

public struct PendingScan: Codable, Hashable, Sendable {
    public var state: SavedState
    public var account: String
    public var previousRevision: String?
    public var scan: String
    public var generation: Int?
    public var schoologyAccount: String?
    public var metadataUnchanged: Bool?

    public init(
        state: SavedState,
        account: String,
        previousRevision: String? = nil,
        scan: String,
        generation: Int? = nil,
        schoologyAccount: String? = nil,
        metadataUnchanged: Bool? = nil
    ) {
        self.state = state
        self.account = account
        self.previousRevision = previousRevision
        self.scan = scan
        self.generation = generation
        self.schoologyAccount = schoologyAccount
        self.metadataUnchanged = metadataUnchanged
    }
}

public struct MetadataSummaryEntry: Codable, Hashable, Sendable {
    public var account: String
    public var fetched: Double

    public init(
        account: String,
        fetched: Double
    ) {
        self.account = account
        self.fetched = fetched
    }
}

public struct UserAccessReceipt: Codable, Hashable, Sendable {
    public var userId: String
    public var user: HostedUser
    public var expires: Double
    public var locked: Bool

    public init(
        userId: String,
        user: HostedUser,
        expires: Double,
        locked: Bool = false
    ) {
        self.userId = userId
        self.user = user
        self.expires = expires
        self.locked = locked
    }
}

extension UserAppearanceSettings {
    public func applying(_ migration: MigrationAppearance?) -> Self {
        var result = self
        if let theme = migration?.theme.flatMap(AppTheme.init(rawValue:)) { result.theme = theme }
        if let order = migration?.gradeOrder.flatMap(GradeOrder.init(rawValue:)) { result.gradeOrder = order }
        if let density = migration?.courseDensity.flatMap(CourseDensity.init(rawValue:)) { result.courseDensity = density }
        return result
    }

    public func applying(_ synced: SyncedAppearance?) -> Self {
        var result = self
        if let theme = synced?.theme.flatMap(AppTheme.init(rawValue:)) { result.theme = theme }
        if let order = synced?.gradeOrder.flatMap(GradeOrder.init(rawValue:)) { result.gradeOrder = order }
        if let density = synced?.courseDensity.flatMap(CourseDensity.init(rawValue:)) { result.courseDensity = density }
        return result
    }
}

public let retryBufferMs = 5000.0

public func planRefreshRetry(
    previous: RefreshRetry?, account: String, retryAfter: Double, now: Double = Date().timeIntervalSince1970 * 1000
) -> RefreshRetry {
    let prior = previous?.account == account ? previous : nil
    let due = min(Double.greatestFiniteMagnitude, now + max(1, retryAfter.isFinite ? retryAfter : 60) * 1000 + retryBufferMs)
    return RefreshRetry(account: account, due: max(due, prior?.due ?? 0),
                        phase: (prior?.phase ?? .waiting) == .waiting ? .waiting : .failed)
}

public actor LocalRepository {
    private let root: URL
    private let files = FileManager.default
    private var activeOrigin: String = HostedAPIClient.originURL(defaultServerURL)?.absoluteString ?? defaultServerURL.absoluteString

    public init(rootDirectory: URL = URL.applicationSupportDirectory.appending(path: "gradeviewer-hosted")) {
        root = rootDirectory
    }

    public func setActiveOrigin(_ url: URL) {
        activeOrigin = HostedAPIClient.originURL(url)?.absoluteString ?? url.absoluteString
    }

    private func encodeComponent(_ value: String) -> String {
        value.utf8.map { byte in
            switch byte {
            case 97...122, 48...57, 45, 95: String(UnicodeScalar(byte))
            default: String(format: "~%02x", byte)
            }
        }.joined()
    }

    private func scopeRoot() -> URL {
        let defaultOrigin = HostedAPIClient.originURL(defaultServerURL)?.absoluteString ?? defaultServerURL.absoluteString
        if activeOrigin == defaultOrigin { return root }
        return root.appending(path: "origins").appending(path: encodeComponent(activeOrigin), directoryHint: .isDirectory)
    }

    private func directory(_ userId: String) throws -> URL {
        guard !userId.isEmpty, userId.utf8.count <= 85 else { throw RepositoryError.signInRequired }
        return scopeRoot().appending(path: "users").appending(path: encodeComponent(userId), directoryHint: .isDirectory)
    }

    private func read<T: Decodable>(_ key: String, in folder: URL) throws -> T? {
        do {
            let data = try Data(contentsOf: folder.appending(path: key + ".json"))
            return try JSONDecoder().decode(T.self, from: data)
        } catch CocoaError.fileReadNoSuchFile {
            return nil
        } catch { throw RepositoryError.storageFailed }
    }

    private func write<T: Encodable>(_ value: T?, _ key: String, in folder: URL) throws {
        let url = folder.appending(path: key + ".json")
        do {
            guard let value else {
                if files.fileExists(atPath: url.path) { try files.removeItem(at: url) }
                return
            }
            try files.createDirectory(at: folder, withIntermediateDirectories: true)
            var options: Data.WritingOptions = .atomic
            #if os(iOS)
            options.insert(.completeFileProtectionUntilFirstUserAuthentication)
            #endif
            try JSONEncoder().encode(value).write(to: url, options: options)
        } catch { throw RepositoryError.storageFailed }
    }

    private func transaction(in folder: URL, changes: (URL) throws -> Void) throws {
        let staging = folder.deletingLastPathComponent().appending(path: UUID().uuidString)
        do {
            try files.createDirectory(at: folder, withIntermediateDirectories: true)
            try files.createDirectory(at: staging, withIntermediateDirectories: false)
            defer { try? files.removeItem(at: staging) }
            for item in try files.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) {
                try files.linkItem(at: item, to: staging.appending(path: item.lastPathComponent))
            }
            try changes(staging)
            guard renamex_np(staging.path, folder.path, UInt32(RENAME_SWAP)) == 0 else {
                throw RepositoryError.storageFailed
            }
        } catch { throw RepositoryError.storageFailed }
    }

    public func serverURLOverride() throws -> URL? { try read("server", in: root) }
    public func setServerURLOverride(_ url: URL?) throws { try write(url, "server", in: root) }
    public func lastUserId() throws -> String? { try read("last-user", in: scopeRoot()) }

    public func setLastUserId(_ userId: String?) throws {
        if let userId { _ = try directory(userId) }
        try write(userId, "last-user", in: scopeRoot())
    }

    public func generation(userId: String) throws -> Int {
        try read("generation", in: directory(userId)) ?? 0
    }

    private func writable(_ userId: String, _ expected: Int?) throws -> Bool {
        let folder = try directory(userId)
        if let expected, try generation(userId: userId) != expected { return false }
        let locked: Bool = try read("locked", in: folder) ?? false
        return try !locked && loadAccessReceipt(userId: userId)?.locked != true
    }

    private func restored(_ state: SavedState) throws -> SavedState {
        guard state.schema == 1 else { throw RepositoryError.unsupportedLocalSchema }
        var result = state
        result.courses.removeAll { isSchoology($0) && $0.fields["metadata_only"] == "true" }
        for index in result.courses.indices where result.courses[index].hidden {
            result.courses[index].hidden = false
        }
        return result
    }

    public func loadActive(userId: String) throws -> SavedState {
        try restored(read("active", in: directory(userId)) ?? .empty())
    }

    public func load(userId: String) throws -> SavedState {
        var state = try loadActive(userId: userId)
        state.metadata = try read("metadata", in: directory(userId)) ?? state.metadata
        return state
    }

    public func loadMetadata(userId: String) throws -> [String: SectionMetadataCache]? {
        try read("metadata", in: directory(userId)) ?? loadActive(userId: userId).metadata
    }

    private func summary(_ metadata: [String: SectionMetadataCache]?) -> [String: MetadataSummaryEntry]? {
        metadata?.mapValues { .init(account: $0.account, fetched: $0.fetched) }
    }

    public func loadMetadataSummary(userId: String) throws -> [String: MetadataSummaryEntry]? {
        try read("metadata-index", in: directory(userId)) ?? summary(loadActive(userId: userId).metadata)
    }

    public func loadImportedAccount(userId: String) throws -> String? {
        try read("imported-account", in: directory(userId))
    }

    @discardableResult
    public func save(
        _ state: SavedState,
        userId: String,
        expectedGeneration: Int? = nil,
        clearVisibility: Bool = false,
        importedAccount: String? = nil,
        updateImportedAccount: Bool = false,
        clearPending: Bool = false
    ) throws -> SavedState {
        guard try writable(userId, expectedGeneration) else { throw RepositoryError.accountChanged }
        var next = try restored(state)
        if !clearVisibility {
            let current = try loadActive(userId: userId)
            if current.account == next.account {
                if next.metadata == nil { next.metadata = try loadMetadata(userId: userId) }
                if let visibility = current.schoologyVisibility {
                    next.schoologyVisibility = visibility
                    next.hiddenSchoology = current.hiddenSchoology
                }
                if let selected = current.campusSelected { next.campusSelected = selected }
            }
        }
        var lean = next
        lean.metadata = nil
        try transaction(in: directory(userId)) { folder in
            try write(lean, "active", in: folder)
            try write(next.metadata, "metadata", in: folder)
            try write(summary(next.metadata), "metadata-index", in: folder)
            if next.account != nil {
                try write(nil as String?, "imported-account", in: folder)
            } else if updateImportedAccount {
                try write(importedAccount, "imported-account", in: folder)
            }
            if clearPending {
                try write(nil as String?, "pending", in: folder)
                try write(nil as String?, "pending-metadata", in: folder)
                try write(nil as RefreshRetry?, "refresh-retry", in: folder)
            }
        }
        return next
    }

    @discardableResult
    public func update(
        userId: String, account: String?, expectedGeneration: Int? = nil,
        mutate: @Sendable (inout SavedState) throws -> Void
    ) throws -> SavedState {
        guard try writable(userId, expectedGeneration) else { throw RepositoryError.accountChanged }
        let current = try loadActive(userId: userId)
        guard current.account == account else { throw RepositoryError.accountChanged }
        var next = current
        try mutate(&next)
        next.account = account
        next.hiddenSchoology = current.hiddenSchoology
        next.schoologyVisibility = current.schoologyVisibility
        next = try restored(next)
        if let metadata = current.metadata {
            next.metadata = metadata
            try save(next, userId: userId, expectedGeneration: expectedGeneration, clearVisibility: true)
            next.metadata = nil
        } else {
            next.metadata = nil
            try write(next, "active", in: directory(userId))
        }
        return next
    }

    func mutateSnapshot(
        userId: String, generation: Int, clearVisibility: Bool = false,
        _ transform: @Sendable (SavedState) throws -> SavedState
    ) throws -> SavedState {
        let current = try loadActive(userId: userId)
        return try save(transform(current), userId: userId, expectedGeneration: generation, clearVisibility: clearVisibility)
    }

    func mergeVisibility(userId: String, generation: Int, account: String, remote: SchoologyVisibility) throws -> SavedState {
        guard try writable(userId, generation) else { throw RepositoryError.accountChanged }
        let current = try loadActive(userId: userId)
        guard current.account == account else { throw RepositoryError.accountChanged }
        let next = withVisibility(current, remote: remote)
        if next != current { try write(next, "active", in: directory(userId)) }
        return next
    }

    func cleanupPending() throws -> Bool { try read("cleanup", in: scopeRoot()) ?? false }
    func setCleanupPending(_ pending: Bool) throws { try write(pending ? true : nil, "cleanup", in: scopeRoot()) }

    func authorize(_ receipt: UserAccessReceipt, generation: Int) throws {
        guard try self.generation(userId: receipt.userId) == generation, try !cleanupPending() else {
            throw RepositoryError.accountChanged
        }
        try saveAccessReceipt(receipt, userId: receipt.userId)
        try setLastUserId(receipt.userId)
    }

    public func preparePending(_ pending: PendingScan, userId: String) throws {
        guard try writable(userId, pending.generation) else { throw RepositoryError.accountChanged }
        var lean = pending
        lean.state = try restored(pending.state)
        lean.state.metadata = nil
        let metadata = pending.state.metadata
        let reuse = try pending.metadataUnchanged == true && metadata != nil && loadMetadataSummary(userId: userId) != nil
        lean.metadataUnchanged = reuse ? true : nil
        try transaction(in: directory(userId)) { folder in
            try write(lean, "pending", in: folder)
            try write(reuse ? nil : metadata, "pending-metadata", in: folder)
        }
    }

    public func loadPending(userId: String) throws -> PendingScan? {
        let folder = try directory(userId)
        guard var pending: PendingScan = try read("pending", in: folder) else { return nil }
        pending.state = try restored(pending.state)
        if pending.state.metadata == nil {
            pending.state.metadata = try pending.metadataUnchanged == true
                ? loadMetadata(userId: userId) : read("pending-metadata", in: folder)
        }
        return pending
    }

    public func cancelPending(scan: String? = nil, userId: String) throws {
        let folder = try directory(userId)
        guard let pending: PendingScan = try read("pending", in: folder), scan == nil || pending.scan == scan else { return }
        try transaction(in: folder) { stage in
            try write(nil as String?, "pending", in: stage)
            try write(nil as String?, "pending-metadata", in: stage)
        }
    }

    public func loadAccessReceipt(userId: String) throws -> UserAccessReceipt? {
        guard let receipt: UserAccessReceipt = try read("access", in: directory(userId)) else { return nil }
        guard receipt.userId == userId, receipt.user.id == userId else { throw RepositoryError.accountChanged }
        return receipt
    }

    public func saveAccessReceipt(_ receipt: UserAccessReceipt, userId: String) throws {
        guard receipt.userId == userId, receipt.user.id == userId else { throw RepositoryError.accountChanged }
        try transaction(in: directory(userId)) { stage in
            try write(receipt, "access", in: stage)
            try write(nil as Bool?, "locked", in: stage)
        }
    }

    public func lockAccess(userId: String) throws {
        do {
            try lockReceipt(userId: userId)
        } catch {
            if try lastUserId() == userId { try setLastUserId(nil) }
            throw error
        }
        if try lastUserId() == userId { try setLastUserId(nil) }
    }

    private func lockReceipt(userId: String) throws {
        var receipt = try loadAccessReceipt(userId: userId)
        receipt?.locked = true
        let next = try generation(userId: userId) + 1
        try transaction(in: directory(userId)) { stage in
            try write(receipt, "access", in: stage)
            try write(true, "locked", in: stage)
            try write(next, "generation", in: stage)
        }
    }

    public func loadRefreshRetry(userId: String) throws -> RefreshRetry? {
        try read("refresh-retry", in: directory(userId))
    }

    @discardableResult
    public func planRetry(
        userId: String, account: String, retryAfter: Double, expectedGeneration: Int? = nil,
        now: Double = Date().timeIntervalSince1970 * 1000
    ) throws -> RefreshRetry? {
        guard try writable(userId, expectedGeneration) else { return nil }
        let next = try planRefreshRetry(previous: loadRefreshRetry(userId: userId), account: account,
                                        retryAfter: retryAfter, now: now)
        try write(next, "refresh-retry", in: directory(userId))
        return next
    }

    @discardableResult
    public func markRetryAttempted(userId: String, account: String) throws -> Bool {
        guard try writable(userId, nil), var retry = try loadRefreshRetry(userId: userId),
              retry.account == account, retry.phase == .waiting else { return false }
        retry.phase = .attempted
        try write(retry, "refresh-retry", in: directory(userId))
        return true
    }

    func claimRetry(userId: String, retry: RefreshRetry, generation: Int) throws -> Bool {
        let now = Date().timeIntervalSince1970 * 1000
        guard try writable(userId, generation), retry.phase == .waiting, retry.due <= now,
              try loadRefreshRetry(userId: userId) == retry,
              let receipt = try loadAccessReceipt(userId: userId), receipt.expires > now,
              receipt.user.features.schoology, try lastUserId() == userId else { return false }
        let state = try loadActive(userId: userId)
        guard state.account == retry.account, state.primaryLms != .carmen || !receipt.user.features.carmen else { return false }
        return try markRetryAttempted(userId: userId, account: retry.account)
    }

    func failRetry(userId: String, retry: RefreshRetry, generation: Int) throws -> RefreshRetry? {
        guard try writable(userId, generation), var current = try loadRefreshRetry(userId: userId),
              current.account == retry.account, current.due == retry.due, current.phase == .attempted else { return nil }
        current.phase = .failed
        try write(current, "refresh-retry", in: directory(userId))
        return current
    }

    public func clearRefreshRetry(userId: String, expectedGeneration: Int? = nil) throws {
        if let expectedGeneration, try generation(userId: userId) != expectedGeneration { throw RepositoryError.accountChanged }
        try write(nil as RefreshRetry?, "refresh-retry", in: directory(userId))
    }

    public func loadAppearance(userId: String) throws -> UserAppearanceSettings {
        try read("appearance", in: directory(userId)) ?? .init()
    }

    func mergeAppearance(from prior: UserAppearanceSettings, to next: UserAppearanceSettings, userId: String, generation: Int) throws {
        var settings = try loadAppearance(userId: userId)
        if prior.theme != next.theme { settings.theme = next.theme }
        if prior.gradeOrder != next.gradeOrder { settings.gradeOrder = next.gradeOrder }
        if prior.courseDensity != next.courseDensity { settings.courseDensity = next.courseDensity }
        if prior.biometricLockEnabled != next.biometricLockEnabled { settings.biometricLockEnabled = next.biometricLockEnabled }
        try saveAppearance(settings, userId: userId, expectedGeneration: generation)
    }

    public func saveAppearance(_ settings: UserAppearanceSettings, userId: String, expectedGeneration: Int? = nil) throws {
        if let expectedGeneration, try generation(userId: userId) != expectedGeneration { throw RepositoryError.accountChanged }
        try write(settings, "appearance", in: directory(userId))
    }

    public func isOnboardingCompleted(userId: String) throws -> Bool {
        try read("onboarding", in: directory(userId)) ?? false
    }

    public func setOnboardingCompleted(_ completed: Bool, userId: String, expectedGeneration: Int? = nil) throws {
        if let expectedGeneration, try generation(userId: userId) != expectedGeneration { throw RepositoryError.accountChanged }
        try write(completed, "onboarding", in: directory(userId))
    }

    public func loadWorkspaceRevision(userId: String) throws -> Int {
        try read("workspace-revision", in: directory(userId)) ?? 0
    }

    public func saveWorkspaceRevision(_ revision: Int, userId: String, expectedGeneration: Int? = nil) throws {
        if let expectedGeneration, try generation(userId: userId) != expectedGeneration { throw RepositoryError.accountChanged }
        try write(max(0, revision), "workspace-revision", in: directory(userId))
    }

    @discardableResult
    public func clear(userId: String, resetId: String? = nil, expectedGeneration: Int? = nil) throws -> Bool {
        if let expectedGeneration, try generation(userId: userId) != expectedGeneration { throw RepositoryError.accountChanged }
        let folder = try directory(userId)
        if let resetId, !resetId.isEmpty, try read("reset", in: folder) == resetId { return false }
        let next = try generation(userId: userId) + 1
        try transaction(in: folder) { stage in
            for key in ["active", "metadata", "metadata-index", "pending", "pending-metadata",
                        "refresh-retry", "access", "locked", "appearance", "onboarding",
                        "imported-account", "workspace-revision"] {
                try write(nil as String?, key, in: stage)
            }
            try write(next, "generation", in: stage)
            if let resetId, !resetId.isEmpty { try write(resetId, "reset", in: stage) }
        }
        if try lastUserId() == userId { try setLastUserId(nil) }
        return true
    }
}
