import Foundation
import LocalAuthentication
import Observation

@MainActor
@Observable
public final class BiometricLockManager {
    public static let preferredKey = "gv.biometricLockPreferred"

    public private(set) var isLocked: Bool
    public private(set) var hasUnlockedCurrentSession = false
    public private(set) var isAuthenticating = false
    public private(set) var lastError: String?
    public private(set) var biometryDisplayName = "Face ID / Passcode"
    public private(set) var biometryIconName = "lock.shield"
    public private(set) var isDeviceAuthenticationAvailable = false

    public init(defaults: UserDefaults = .standard) {
        self.isLocked = defaults.bool(forKey: Self.preferredKey)
        refreshBiometryAvailability()
    }

    public func setPreferredLockEnabled(_ enabled: Bool, defaults: UserDefaults = .standard) {
        defaults.set(enabled, forKey: Self.preferredKey)
    }

    public func shouldShowLockOverlay(lockEnabled: Bool) -> Bool {
        isLocked || (lockEnabled && !hasUnlockedCurrentSession)
    }

    public func markUnlockedForCurrentSession() {
        isLocked = false
        hasUnlockedCurrentSession = true
        lastError = nil
    }

    public func refreshBiometryAvailability() {
        let context = LAContext()
        var deviceError: NSError?
        isDeviceAuthenticationAvailable = context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &deviceError)

        var bioError: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &bioError) else {
            biometryDisplayName = "Face ID / Passcode"
            biometryIconName = "lock.shield"
            return
        }

        switch context.biometryType {
        case .faceID:
            biometryDisplayName = "Face ID"
            biometryIconName = "faceid"
        case .touchID:
            biometryDisplayName = "Touch ID"
            biometryIconName = "touchid"
        case .opticID:
            biometryDisplayName = "Optic ID"
            biometryIconName = "opticid"
        default:
            biometryDisplayName = "Biometric Lock"
            biometryIconName = "lock.shield"
        }
    }

    public func lockIfEnabled(_ enabled: Bool) {
        guard enabled else {
            isLocked = false
            lastError = nil
            return
        }
        hasUnlockedCurrentSession = false
        guard !isLocked else { return }
        isLocked = true
        lastError = nil
    }

    public func clearLockForUnauthenticatedPhase() {
        isLocked = false
        hasUnlockedCurrentSession = false
        lastError = nil
    }

    public func unlock() async {
        guard !isAuthenticating else { return }
        refreshBiometryAvailability()

        let context = LAContext()
        context.localizedCancelTitle = "Cancel"
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            isLocked = true
            lastError = "Device authentication is unavailable. Enable Face ID, Touch ID, or a passcode in Settings, then try again."
            return
        }

        isAuthenticating = true
        lastError = nil
        defer { isAuthenticating = false }

        do {
            let success = try await context.evaluatePolicy(
                .deviceOwnerAuthentication,
                localizedReason: "Unlock GradeViewer to view your grades."
            )
            if success {
                isLocked = false
                hasUnlockedCurrentSession = true
                lastError = nil
            } else {
                isLocked = true
                lastError = "Authentication failed. Try again to unlock."
            }
        } catch let authError as LAError {
            isLocked = true
            if authError.code != .userCancel && authError.code != .appCancel && authError.code != .systemCancel {
                if authError.code == .biometryLockout {
                    lastError = "Biometrics are locked. Enter your device passcode to unlock."
                } else {
                    lastError = "Authentication failed. Try again to unlock."
                }
            }
        } catch {
            isLocked = true
            lastError = "Authentication failed. Try again to unlock."
        }
    }

    public func confirmAuthentication(reason: String) async -> Bool {
        guard !isAuthenticating else { return false }
        refreshBiometryAvailability()

        let context = LAContext()
        context.localizedCancelTitle = "Cancel"
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            lastError = "Device authentication is unavailable. Enable Face ID, Touch ID, or a passcode in Settings."
            return false
        }

        isAuthenticating = true
        lastError = nil
        defer { isAuthenticating = false }

        do {
            let success = try await context.evaluatePolicy(
                .deviceOwnerAuthentication,
                localizedReason: reason
            )
            if !success {
                lastError = "Authentication failed. App lock remains enabled."
            }
            return success
        } catch let authError as LAError {
            if authError.code != .userCancel && authError.code != .appCancel && authError.code != .systemCancel {
                lastError = "Authentication failed. App lock remains enabled."
            }
            return false
        } catch {
            lastError = "Authentication failed. App lock remains enabled."
            return false
        }
    }
}
