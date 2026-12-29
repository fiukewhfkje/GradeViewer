import SwiftUI
import GradeCore

@main
struct GradeViewerApp: App {
    @State private var store = GradeViewerStore()
    @State private var lockManager = BiometricLockManager()
    @Environment(\.scenePhase) private var scenePhase

    private var lockPreferenceEnabled: Bool {
        store.appearance.biometricLockEnabled || UserDefaults.standard.bool(forKey: BiometricLockManager.preferredKey)
    }

    var body: some Scene {
        WindowGroup {
            RootContainerView(
                store: store,
                lockManager: lockManager,
                showPrivacyCurtain: scenePhase != .active && store.phase == .ready && lockPreferenceEnabled && !lockManager.isAuthenticating
            )
            .preferredColorScheme(store.appearance.theme.colorScheme)
            .tint(GVColors.accentBlue)
            .task {
                await store.bootstrap()
                lockManager.setPreferredLockEnabled(store.appearance.biometricLockEnabled)
                lockManager.refreshBiometryAvailability()
                if store.phase == .signedOut || store.phase == .onboarding {
                    lockManager.clearLockForUnauthenticatedPhase()
                } else if store.phase == .ready && store.appearance.biometricLockEnabled {
                    lockManager.lockIfEnabled(true)
                    await lockManager.unlock()
                } else if !store.appearance.biometricLockEnabled {
                    lockManager.lockIfEnabled(false)
                }
            }
            .onChange(of: store.appearance.biometricLockEnabled) { _, enabled in
                lockManager.setPreferredLockEnabled(enabled)
                if !enabled {
                    lockManager.lockIfEnabled(false)
                }
            }
            .onChange(of: store.phase) { oldPhase, newPhase in
                switch newPhase {
                case .signedOut, .onboarding:
                    lockManager.clearLockForUnauthenticatedPhase()
                case .ready:
                    if oldPhase == .signedOut || oldPhase == .onboarding {
                        lockManager.markUnlockedForCurrentSession()
                    } else if store.appearance.biometricLockEnabled {
                        lockManager.lockIfEnabled(true)
                        if scenePhase == .active && !lockManager.isAuthenticating {
                            Task { await lockManager.unlock() }
                        }
                    } else {
                        lockManager.lockIfEnabled(false)
                    }
                case .booting:
                    break
                }
            }
            .onChange(of: scenePhase) { oldPhase, newPhase in
                switch newPhase {
                case .inactive, .background:
                    if store.phase == .ready && !lockManager.isAuthenticating {
                        lockManager.lockIfEnabled(store.appearance.biometricLockEnabled)
                    }
                case .active:
                    lockManager.refreshBiometryAvailability()
                    Task {
                        if store.phase == .ready && lockManager.isLocked && !lockManager.isAuthenticating {
                            await lockManager.unlock()
                        }
                        if oldPhase == .background {
                            await store.handleForeground()
                        }
                    }
                @unknown default:
                    break
                }
            }
        }
    }
}

private struct RootContainerView: View {
    @Bindable var store: GradeViewerStore
    @Bindable var lockManager: BiometricLockManager
    let showPrivacyCurtain: Bool

    var body: some View {
        ZStack {
            Group {
                switch store.phase {
                case .booting:
                    BootSplashView()
                case .signedOut:
                    AuthView(store: store)
                case .onboarding:
                    OnboardingFlowView(store: store)
                case .ready:
                    if lockManager.shouldShowLockOverlay(lockEnabled: store.appearance.biometricLockEnabled) {
                        BiometricLockOverlay(lockManager: lockManager) {
                            Task {
                                lockManager.setPreferredLockEnabled(false)
                                lockManager.clearLockForUnauthenticatedPhase()
                                _ = try? await store.logout(allDevices: false)
                            }
                        }
                    } else {
                        MainTabView(store: store, lockManager: lockManager)
                    }
                }
            }

            if showPrivacyCurtain {
                PrivacyCurtainView()
            }
        }
        .animation(.easeOut(duration: 0.2), value: lockManager.isLocked)
    }
}

private struct PrivacyCurtainView: View {
    var body: some View {
        ZStack {
            GVColors.background.ignoresSafeArea()
            VStack(spacing: 14) {
                Image(systemName: "graduationcap.fill")
                    .font(.system(size: 40, weight: .semibold))
                    .foregroundStyle(GVColors.gradeText)
                    .frame(width: 72, height: 72)
                    .background(GVColors.gradeBackground, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .accessibilityHidden(true)

                Text("GradeViewer")
                    .font(.title2.weight(.bold))
                    .foregroundStyle(GVColors.ink)
            }
        }
        .accessibilityHidden(true)
    }
}

private struct BootSplashView: View {
    var body: some View {
        ZStack {
            GVColors.background.ignoresSafeArea()
            VStack(spacing: 16) {
                Image(systemName: "graduationcap.fill")
                    .font(.system(size: 42, weight: .semibold))
                    .foregroundStyle(GVColors.gradeText)
                    .frame(width: 72, height: 72)
                    .background(GVColors.gradeBackground, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .accessibilityHidden(true)

                Text("GradeViewer")
                    .font(.title2.weight(.bold))
                    .foregroundStyle(GVColors.ink)

                ProgressView()
                    .tint(GVColors.muted)
            }
        }
    }
}

private struct BiometricLockOverlay: View {
    @Bindable var lockManager: BiometricLockManager
    let onSignOut: () -> Void

    var body: some View {
        ZStack {
            GVColors.background.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 20) {
                    Image(systemName: lockManager.biometryIconName)
                        .font(.system(size: 44, weight: .medium))
                        .foregroundStyle(GVColors.accentBlue)
                        .frame(width: 80, height: 80)
                        .background(GVColors.accentBlueBackground, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                        .accessibilityHidden(true)

                    VStack(spacing: 6) {
                        Text("GradeViewer is locked")
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(GVColors.ink)
                        Text("Unlock with \(lockManager.biometryDisplayName) to view your grades.")
                            .font(.subheadline)
                            .foregroundStyle(GVColors.muted)
                            .multilineTextAlignment(.center)
                    }

                    if let error = lockManager.lastError {
                        GVNoticeBanner(tone: .error, message: error)
                    }

                    Button {
                        Task { await lockManager.unlock() }
                    } label: {
                        Label(
                            lockManager.isAuthenticating ? "Unlocking…" : "Unlock with \(lockManager.biometryDisplayName)",
                            systemImage: lockManager.biometryIconName
                        )
                        .font(.headline)
                        .foregroundStyle(.white)
                        .frame(maxWidth: 280)
                        .padding(.vertical, 6)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(GVColors.accentBlueFill)
                    .disabled(lockManager.isAuthenticating)

                    if !lockManager.isDeviceAuthenticationAvailable {
                        Button("Sign out to unlock", role: .destructive, action: onSignOut)
                            .font(.subheadline.weight(.medium))
                            .padding(.top, 4)
                    }
                }
                .padding(24)
                .frame(maxWidth: 420)
                .frame(maxWidth: .infinity, minHeight: 360)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
    }
}

enum AppTab: Hashable {
    case grades
    case settings
    case admin
}

private struct MainTabView: View {
    @Bindable var store: GradeViewerStore
    @Bindable var lockManager: BiometricLockManager
    @State private var selectedTab: AppTab = .grades

    var body: some View {
        TabView(selection: $selectedTab) {
            GradesListView(store: store, onOpenSettings: { selectedTab = .settings })
                .tabItem {
                    Label("Grades", systemImage: "chart.line.uptrend.xyaxis")
                }
                .tag(AppTab.grades)

            SettingsView(store: store, lockManager: lockManager)
                .tabItem {
                    Label("Settings", systemImage: "gearshape")
                }
                .tag(AppTab.settings)

            if store.features.admin {
                AdminView(store: store)
                    .tabItem {
                        Label("Host Admin", systemImage: "person.2.badge.key")
                    }
                    .tag(AppTab.admin)
            }
        }
        .onChange(of: store.features.admin) { _, isAdmin in
            if !isAdmin && selectedTab == .admin {
                selectedTab = .grades
            }
        }
    }
}
