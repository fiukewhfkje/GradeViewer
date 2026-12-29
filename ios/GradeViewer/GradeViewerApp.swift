import SwiftUI
import GradeCore

@main
struct GradeViewerApp: App {
    @State private var store = GradeViewerStore()
    @State private var lockManager = BiometricLockManager()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootContainerView(store: store, lockManager: lockManager)
                .preferredColorScheme(store.appearance.theme.colorScheme)
                .tint(GVColors.accentBlue)
                .task {
                    await store.bootstrap()
                    if store.appearance.biometricLockEnabled {
                        lockManager.lockIfEnabled(true)
                        await lockManager.unlock()
                    }
                }
                .onOpenURL { url in
                    store.handleIncomingURL(url)
                }
                .onChange(of: scenePhase) { oldPhase, newPhase in
                    switch newPhase {
                    case .background:
                        lockManager.lockIfEnabled(store.appearance.biometricLockEnabled)
                    case .active:
                        if oldPhase == .background {
                            Task {
                                if lockManager.isLocked {
                                    await lockManager.unlock()
                                }
                                await store.handleForeground()
                            }
                        }
                    default:
                        break
                    }
                }
        }
    }
}

private struct RootContainerView: View {
    @Bindable var store: GradeViewerStore
    @Bindable var lockManager: BiometricLockManager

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
                    MainTabView(store: store, lockManager: lockManager)
                }
            }

            if lockManager.isLocked && store.phase != .signedOut {
                BiometricLockOverlay(lockManager: lockManager)
                    .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.2), value: lockManager.isLocked)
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

    var body: some View {
        ZStack {
            GVColors.background.ignoresSafeArea()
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
                        .padding(.horizontal, 24)
                }

                Button {
                    Task { await lockManager.unlock() }
                } label: {
                    Label(
                        lockManager.isAuthenticating ? "Unlocking…" : "Unlock with \(lockManager.biometryDisplayName)",
                        systemImage: lockManager.biometryIconName
                    )
                    .font(.headline)
                    .frame(maxWidth: 280)
                    .padding(.vertical, 12)
                }
                .buttonStyle(.borderedProminent)
                .tint(GVColors.accentBlue)
                .disabled(lockManager.isAuthenticating)
            }
            .padding(24)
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
            GradesListView(store: store)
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
