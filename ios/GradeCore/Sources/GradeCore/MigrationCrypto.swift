import CommonCrypto
import CryptoKit
import Foundation

public let maxBackupBytes = 10 * 1024 * 1024
public let defaultBackupIterations = 310_000
public let backupAAD = "gradeviewer-backup-v1"

public enum MigrationError: String, Error, Equatable, Sendable {
    case invalidBackupPassword, invalidBackupFile, backupTooLarge
}

public struct MigrationPortalCookie: Codable, Hashable, Sendable {
    public var name: String
    public var value: String
    public var domain: String
    public var path: String
    public var expires: Double
    public var httpOnly: Bool
    public var secure: Bool
    public var sameSite: String

    public init(
        name: String,
        value: String,
        domain: String,
        path: String,
        expires: Double,
        httpOnly: Bool,
        secure: Bool,
        sameSite: String
    ) {
        self.name = name
        self.value = value
        self.domain = domain
        self.path = path
        self.expires = expires
        self.httpOnly = httpOnly
        self.secure = secure
        self.sameSite = sameSite
    }
}

public struct MigrationBrowserOrigin: Codable, Hashable, Sendable {
    public var origin: String
    public var localStorage: [MigrationLocalStorageItem]

    public init(
        origin: String,
        localStorage: [MigrationLocalStorageItem]
    ) {
        self.origin = origin
        self.localStorage = localStorage
    }
}

public struct MigrationLocalStorageItem: Codable, Hashable, Sendable {
    public var name: String
    public var value: String

    public init(
        name: String,
        value: String
    ) {
        self.name = name
        self.value = value
    }
}

public struct MigrationBrowserState: Codable, Hashable, Sendable {
    public var cookies: [MigrationPortalCookie]
    public var origins: [MigrationBrowserOrigin]

    public init(
        cookies: [MigrationPortalCookie],
        origins: [MigrationBrowserOrigin]
    ) {
        self.cookies = cookies
        self.origins = origins
    }
}

public struct MigrationPortalBackup: Codable, Hashable, Sendable {
    public var portal: String
    public var account: String?
    public var subject: String?
    public var profileAccount: String?
    public var entry: String?
    public var selected: [String]
    public var state: MigrationBrowserState?
    public var jar: JSONValue?

    public init(
        portal: String,
        account: String? = nil,
        subject: String? = nil,
        profileAccount: String? = nil,
        entry: String? = nil,
        selected: [String] = [],
        state: MigrationBrowserState? = nil,
        jar: JSONValue? = nil
    ) {
        self.portal = portal
        self.account = account
        self.subject = subject
        self.profileAccount = profileAccount
        self.entry = entry
        self.selected = selected
        self.state = state
        self.jar = jar
    }
}

public struct MigrationAppearance: Codable, Hashable, Sendable {
    public var theme: String?
    public var motion: String?
    public var gradeOrder: String?
    public var courseDensity: String?
    public var courseLayout: String?

    public init(
        theme: String? = nil,
        motion: String? = nil,
        gradeOrder: String? = nil,
        courseDensity: String? = nil,
        courseLayout: String? = nil
    ) {
        self.theme = theme
        self.motion = motion
        self.gradeOrder = gradeOrder
        self.courseDensity = courseDensity
        self.courseLayout = courseLayout
    }
}

public struct MigrationSchoologyBackup: Codable, Hashable, Sendable {
    public var key: String
    public var secret: String
    public var account: String?

    public init(
        key: String,
        secret: String,
        account: String? = nil
    ) {
        self.key = key
        self.secret = secret
        self.account = account
    }
}

public struct MigrationVisibilityBackup: Codable, Hashable, Sendable {
    public var account: String
    public var hidden: [String]

    public init(
        account: String,
        hidden: [String]
    ) {
        self.account = account
        self.hidden = hidden
    }
}

public struct MigrationCredentialsBackup: Codable, Hashable, Sendable {
    public var schoology: MigrationSchoologyBackup?
    public var visibility: MigrationVisibilityBackup?
    public var campus: MigrationPortalBackup?
    public var carmen: MigrationPortalBackup?

    public init(
        schoology: MigrationSchoologyBackup? = nil,
        visibility: MigrationVisibilityBackup? = nil,
        campus: MigrationPortalBackup? = nil,
        carmen: MigrationPortalBackup? = nil
    ) {
        self.schoology = schoology
        self.visibility = visibility
        self.campus = campus
        self.carmen = carmen
    }
}

public struct MigrationLocalBackup: Codable, Hashable, Sendable {
    public var saved: SavedState?
    public var appearance: MigrationAppearance?

    public init(
        saved: SavedState? = nil,
        appearance: MigrationAppearance? = nil
    ) {
        self.saved = saved
        self.appearance = appearance
    }
}

public struct MigrationPayload: Codable, Hashable, Sendable {
    public var schema: Int
    public var exportedAt: Double
    public var sourceOrigin: String?
    public var local: MigrationLocalBackup?
    public var credentials: MigrationCredentialsBackup?

    public init(
        schema: Int = 1,
        exportedAt: Double,
        sourceOrigin: String? = nil,
        local: MigrationLocalBackup? = nil,
        credentials: MigrationCredentialsBackup? = nil
    ) {
        self.schema = schema
        self.exportedAt = exportedAt
        self.sourceOrigin = sourceOrigin
        self.local = local
        self.credentials = credentials
    }
}

public struct MigrationKDF: Codable, Hashable, Sendable {
    public var name: String
    public var iterations: Int
    public var salt: String

    public init(
        name: String = "PBKDF2-SHA256",
        iterations: Int,
        salt: String
    ) {
        self.name = name
        self.iterations = iterations
        self.salt = salt
    }
}

public struct MigrationCipher: Codable, Hashable, Sendable {
    public var name: String
    public var iv: String
    public var aad: String
    public var data: String

    public init(
        name: String = "AES-256-GCM",
        iv: String,
        aad: String = backupAAD,
        data: String
    ) {
        self.name = name
        self.iv = iv
        self.aad = aad
        self.data = data
    }
}

public struct MigrationArchive: Codable, Hashable, Sendable {
    public var format: String
    public var version: Int
    public var createdAt: Double
    public var kdf: MigrationKDF
    public var cipher: MigrationCipher

    public init(
        format: String = "gradeviewer-backup",
        version: Int = 1,
        createdAt: Double,
        kdf: MigrationKDF,
        cipher: MigrationCipher
    ) {
        self.format = format
        self.version = version
        self.createdAt = createdAt
        self.kdf = kdf
        self.cipher = cipher
    }
}

private let validIterations = 100_000...1_000_000

private func validatePassword(_ password: String) throws {
    guard password.utf16.count <= 256,
          !password.trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FEFF}"))).isEmpty
    else { throw MigrationError.invalidBackupPassword }
}

private func backupKey(_ password: String, salt: Data, iterations: Int) throws -> SymmetricKey {
    var bytes = [UInt8](repeating: 0, count: 32)
    defer { _ = bytes.withUnsafeMutableBytes { $0.initializeMemory(as: UInt8.self, repeating: 0) } }
    let status = password.withCString { pointer in
        salt.withUnsafeBytes { buffer in
            CCKeyDerivationPBKDF(
                CCPBKDFAlgorithm(kCCPBKDF2), pointer, password.utf8.count,
                buffer.bindMemory(to: UInt8.self).baseAddress, salt.count,
                CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), UInt32(iterations), &bytes, 32
            )
        }
    }
    guard status == kCCSuccess else { throw MigrationError.invalidBackupPassword }
    return SymmetricKey(data: bytes)
}

public func encryptMigrationBackup(
    _ payload: MigrationPayload, passphrase: String, iterations: Int = defaultBackupIterations
) throws -> String {
    try validatePassword(passphrase)
    guard payload.schema == 1, validIterations.contains(iterations),
          let plaintext = try? JSONEncoder().encode(payload) else { throw MigrationError.invalidBackupFile }
    guard plaintext.count <= maxBackupBytes else { throw MigrationError.backupTooLarge }
    let salt = SymmetricKey(size: .bits128).withUnsafeBytes { Data($0) }
    let key = try backupKey(passphrase, salt: salt, iterations: iterations)
    let box = try AES.GCM.seal(plaintext, using: key, authenticating: Data(backupAAD.utf8))
    let archive = MigrationArchive(
        createdAt: floor(Date().timeIntervalSince1970 * 1000),
        kdf: .init(iterations: iterations, salt: salt.base64EncodedString()),
        cipher: .init(iv: Data(box.nonce).base64EncodedString(),
                      data: (box.ciphertext + box.tag).base64EncodedString())
    )
    let encoded = try JSONEncoder().encode(archive)
    guard encoded.count <= maxBackupBytes else { throw MigrationError.backupTooLarge }
    return String(decoding: encoded, as: UTF8.self)
}

public func decryptMigrationBackup(_ rawText: String, passphrase: String) throws -> MigrationPayload {
    guard rawText.utf16.count <= maxBackupBytes else { throw MigrationError.backupTooLarge }
    try validatePassword(passphrase)
    let decoder = JSONDecoder()
    guard let archive = try? decoder.decode(MigrationArchive.self, from: Data(rawText.utf8)),
          archive.format == "gradeviewer-backup", archive.version == 1,
          archive.kdf.name == "PBKDF2-SHA256", validIterations.contains(archive.kdf.iterations),
          archive.cipher.name == "AES-256-GCM", archive.cipher.aad == backupAAD,
          let salt = Data(base64Encoded: archive.kdf.salt), salt.count >= 12,
          let iv = Data(base64Encoded: archive.cipher.iv), iv.count == 12,
          let data = Data(base64Encoded: archive.cipher.data), data.count >= 17
    else { throw MigrationError.invalidBackupFile }
    let key = try backupKey(passphrase, salt: salt, iterations: archive.kdf.iterations)
    let box = try AES.GCM.SealedBox(
        nonce: AES.GCM.Nonce(data: iv), ciphertext: data.dropLast(16), tag: data.suffix(16)
    )
    guard let plaintext = try? AES.GCM.open(box, using: key, authenticating: Data(backupAAD.utf8))
    else { throw MigrationError.invalidBackupPassword }
    guard let payload = try? decoder.decode(MigrationPayload.self, from: plaintext),
          payload.schema == 1, (payload.local?.saved?.schema ?? 1) == 1,
          let object = try? JSONSerialization.jsonObject(with: plaintext) as? [String: Any],
          !(object["local"] is NSNull), !(object["credentials"] is NSNull)
    else { throw MigrationError.invalidBackupFile }
    if let local = object["local"] as? [String: Any] {
        let saved = local["saved"] as? [String: Any]
        guard !(local["saved"] is NSNull), !(local["appearance"] is NSNull),
              !(saved?["archivedSchoology"] is NSNull) else { throw MigrationError.invalidBackupFile }
    }
    if let saved = payload.local?.saved {
        try validateSavedStateInvariants(saved)
    }
    return payload
}

private func uniqueIDs(_ ids: [String]) -> Bool {
    Set(ids).count == ids.count && ids.allSatisfy { !$0.isEmpty }
}

private func validateCourseInvariants(_ course: Course) throws {
    guard !course.id.isEmpty,
          uniqueIDs(course.categories.map(\.id)),
          uniqueIDs(course.assignments.map(\.id)),
          course.catalog.map({ uniqueIDs($0.map(\.id)) }) ?? true
    else { throw MigrationError.invalidBackupFile }
}

private func validateSavedStateInvariants(_ saved: SavedState) throws {
    guard uniqueIDs(saved.courses.map(\.id)),
          saved.archivedSchoology.map({ uniqueIDs($0.map(\.id)) }) ?? true
    else { throw MigrationError.invalidBackupFile }
    for course in saved.courses { try validateCourseInvariants(course) }
    for course in saved.archivedSchoology ?? [] { try validateCourseInvariants(course) }
    for scenario in saved.scenarios.values {
        guard uniqueIDs(scenario.added.map(\.id)) else { throw MigrationError.invalidBackupFile }
    }
    for gpa in [saved.gpa, saved.carmenGpa].compactMap({ $0 }) {
        for override in gpa.courses.values {
            if let credits = override.credits {
                guard credits.isFinite && credits > 0 && credits <= 100 else {
                    throw MigrationError.invalidBackupFile
                }
            }
        }
    }
}

private func isProviderEnabled(courseID: String, features: UserFeatures) -> Bool {
    if courseID.hasPrefix("carmen:") { return features.carmen }
    if courseID.hasPrefix("campus:") { return features.campus }
    return features.schoology
}

private func isGpaKeyEnabled(_ key: String, features: UserFeatures) -> Bool {
    if let data = key.data(using: .utf8),
       let tuple = try? JSONDecoder().decode([String].self, from: data),
       tuple.count >= 2 {
        return isProviderEnabled(courseID: tuple[1], features: features)
    }
    return isProviderEnabled(courseID: key, features: features)
}

public func sanitizeSavedState(
    _ saved: SavedState, features: UserFeatures, verifiedAccount: String? = nil
) -> SavedState {
    var state = saved
    state.schema = 1
    state.account = verifiedAccount
    state.courses = saved.courses.filter {
        switch $0.fields["provider"] {
        case "carmen": features.carmen
        case "campus": features.campus
        default: features.schoology
        }
    }
    state.scenarios = saved.scenarios.filter { id, _ in
        isProviderEnabled(courseID: id, features: features)
    }
    state.archivedSchoology = features.schoology ? saved.archivedSchoology?.filter(isSchoology) : nil
    if !features.schoology {
        state.hiddenSchoology = nil
        state.schoologyVisibility = nil
        state.metadata = nil
    }
    if features.dublinGpa, var gpa = saved.gpa {
        gpa.courses = gpa.courses.filter { key, _ in isGpaKeyEnabled(key, features: features) }
        state.gpa = gpa
    } else {
        state.gpa = nil
    }
    if features.carmen && features.osuGpa, var carmenGpa = saved.carmenGpa {
        carmenGpa.courses = carmenGpa.courses.filter { key, _ in isGpaKeyEnabled(key, features: features) }
        state.carmenGpa = carmenGpa
    } else {
        state.carmenGpa = nil
    }
    if !features.campus { state.campusSelected = nil }
    if var fetches = state.portalFetches {
        if !features.campus { fetches.removeValue(forKey: "campus") }
        if !features.carmen { fetches.removeValue(forKey: "carmen") }
        state.portalFetches = fetches.isEmpty ? nil : fetches
    }
    state.primaryLms = features.carmen && saved.primaryLms == .carmen ? .carmen : .schoology
    return state
}
