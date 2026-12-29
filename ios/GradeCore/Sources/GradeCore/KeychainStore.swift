import Foundation
import Security

public protocol SessionTokenStoring: Sendable {
    func loadToken(for origin: String) -> String?
    func saveToken(_ token: String, for origin: String) throws
    func deleteToken(for origin: String) throws
}

public final class KeychainSessionStore: SessionTokenStoring {
    public init() {}

    private func query(_ origin: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "org.gradeviewer.hosted.session",
            kSecAttrAccount as String: origin
        ]
    }

    public func loadToken(for origin: String) -> String? {
        var lookup = query(origin)
        lookup[kSecReturnData as String] = true
        lookup[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(lookup as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    public func saveToken(_ token: String, for origin: String) throws {
        let lookup = query(origin)
        let values: [String: Any] = [
            kSecValueData as String: Data(token.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        var status = SecItemUpdate(lookup as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(lookup.merging(values) { _, new in new } as CFDictionary, nil)
            if status == errSecDuplicateItem {
                status = SecItemUpdate(lookup as CFDictionary, values as CFDictionary)
            }
        }
        guard status == errSecSuccess else { throw RequestError(code: "storageFailed") }
    }

    public func deleteToken(for origin: String) throws {
        let status = SecItemDelete(query(origin) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw RequestError(code: "storageFailed")
        }
    }
}

public final class InMemorySessionStore: SessionTokenStoring, @unchecked Sendable {
    private let lock = NSLock()
    private var tokens: [String: String] = [:]

    public init() {}

    public func loadToken(for origin: String) -> String? {
        lock.withLock { tokens[origin] }
    }

    public func saveToken(_ token: String, for origin: String) {
        lock.withLock { tokens[origin] = token }
    }

    public func deleteToken(for origin: String) {
        lock.withLock { tokens[origin] = nil }
    }
}
