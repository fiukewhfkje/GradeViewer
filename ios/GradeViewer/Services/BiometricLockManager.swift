import Foundation
import LocalAuthentication
import Observation

@MainActor
@Observable
public final class BiometricLockManager {
    public private(set) var isLocked = false
    public private(set) var isAuthenticating = false
    public private(set) var lastError: String?

    public init() {}

    public var biometryDisplayName: String {
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
            return "Face ID / Passcode"
        }
        switch context.biometryType {
        case .faceID: return "Face ID"
        case .touchID: return "Touch ID"
        case .opticID: return "Optic ID"
        default: return "Biometric Lock"
        }
    }

    public var biometryIconName: String {
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
            return "lock.shield"
        }
        switch context.biometryType {
        case .faceID: return "faceid"
        case .touchID: return "touchid"
        case .opticID: return "opticid"
        default: return "lock.shield"
        }
    }

    public var isDeviceAuthenticationAvailable: Bool {
        let context = LAContext()
        var error: NSError?
        return context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error)
    }

    public func lockIfEnabled(_ enabled: Bool) {
        guard enabled, isDeviceAuthenticationAvailable else {
            isLocked = false
            return
        }
        isLocked = true
        lastError = nil
    }

    public func unlock() async {
        guard !isAuthenticating else { return }
        let context = LAContext()
        context.localizedCancelTitle = "Cancel"
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            isLocked = false
            lastError = nil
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
                lastError = nil
            }
        } catch let authError as LAError {
            if authError.code != .userCancel && authError.code != .appCancel && authError.code != .systemCancel {
                lastError = "Authentication failed. Try again to unlock."
            }
        } catch {
            lastError = "Authentication failed. Try again to unlock."
        }
    }
}
