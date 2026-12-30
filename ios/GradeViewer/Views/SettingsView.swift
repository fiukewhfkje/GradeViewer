import SwiftUI
import GradeCore

struct SettingsView: View {
    @Bindable var store: GradeViewerStore
    @Bindable var lockManager: BiometricLockManager

    @State private var showChangePassword = false
    @State private var showSchoologySheet = false
    @State private var showManageClasses = false
    @State private var showCampusCourses = false
    @State private var showBackupImport = false
    @State private var showServerConfig = false
    @State private var confirmClearData = false
    @State private var confirmSignOutAll = false
    @State private var activePortalSheet: PortalProvider?
    @State private var carmenReportText: String?
    @State private var carmenReportError: String?
    @State private var accountBusy = false
    @State private var accountNotice: String?
    @State private var accountError: String?

    var body: some View {
        NavigationStack {
            List {
                accountSection
                gradeSourcesSection
                if store.features.dublinGpa || (store.features.carmen && store.features.osuGpa) {
                    gpaSection
                }
                appearanceSection
                securitySection
                backupAndDataSection
                serverSection
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(GVColors.background.ignoresSafeArea())
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.large)
            .refreshable {
                await store.refresh(manual: false)
            }
            .onAppear {
                lockManager.refreshBiometryAvailability()
            }
            .sheet(isPresented: $showChangePassword) {
                ChangePasswordSheet(store: store) {
                    accountNotice = "Password updated and other devices signed out."
                }
            }
            .sheet(isPresented: $showSchoologySheet) {
                SchoologyConnectionSheet(store: store)
            }
            .sheet(isPresented: $showManageClasses) {
                ManageClassesSheet(store: store)
            }
            .sheet(isPresented: $showCampusCourses) {
                CampusCoursePickerSheet(store: store)
            }
            .sheet(isPresented: $showBackupImport) {
                BackupImportSheet(store: store, doneLabel: "Done") {
                    showBackupImport = false
                }
            }
            .sheet(isPresented: $showServerConfig) {
                ServerConfigSheet(store: store)
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
            }
            .sheet(item: $activePortalSheet) { provider in
                PortalLiveSignInContainer(store: store, provider: provider) {
                    activePortalSheet = nil
                }
            }
            .sheet(isPresented: Binding(
                get: { carmenReportText != nil },
                set: { if !$0 { carmenReportText = nil } }
            )) {
                if let report = carmenReportText {
                    CarmenReportSheet(reportJSON: report)
                }
            }
            .confirmationDialog(
                "Sign out all devices?",
                isPresented: $confirmSignOutAll,
                titleVisibility: .visible
            ) {
                Button("Sign out everywhere", role: .destructive) {
                    performSignOut(allDevices: true)
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("This ends every active session on your other phones and browsers as well as this iPhone.")
            }
            .confirmationDialog(
                "Clear all your data?",
                isPresented: $confirmClearData,
                titleVisibility: .visible
            ) {
                Button("Clear my data", role: .destructive) {
                    performClearData()
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("This disconnects providers and clears course visibility, saved grades, history, and What-If edits for \(store.user?.email ?? "your account"). Your invite stays active and school grades are unaffected.")
            }
        }
    }

    // MARK: - Account

    private var accountSection: some View {
        Section("Account") {
            if let user = store.user {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(user.email)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(GVColors.ink)
                        Text(user.role == .owner ? "Host Owner" : "Approved Member")
                            .font(.caption)
                            .foregroundStyle(GVColors.muted)
                    }
                    Spacer()
                    if user.role == .owner {
                        Text("Owner")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(GVColors.accentBlue)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(GVColors.accentBlueBackground, in: Capsule())
                    }
                }
            }

            if let accountNotice {
                Text(accountNotice)
                    .font(.footnote)
                    .foregroundStyle(GVColors.gradeText)
            }

            if let accountError {
                Text(accountError)
                    .font(.footnote)
                    .foregroundStyle(GVColors.danger)
            }

            Button {
                accountNotice = nil
                accountError = nil
                showChangePassword = true
            } label: {
                Label("Change password", systemImage: "key")
            }
            .disabled(accountBusy)

            Button {
                performSignOut(allDevices: false)
            } label: {
                Label("Sign out", systemImage: "rectangle.portrait.and.arrow.right")
            }
            .disabled(accountBusy)

            Button(role: .destructive) {
                confirmSignOutAll = true
            } label: {
                Label("Sign out all devices", systemImage: "iphone.slash")
            }
            .disabled(accountBusy)
        }
    }

    // MARK: - Grade Sources

    @ViewBuilder
    private var gradeSourcesSection: some View {
        if store.features.schoology || store.features.campus || store.features.carmen {
            Section("Grade Sources") {
                if store.features.schoology {
                    Button {
                        showSchoologySheet = true
                    } label: {
                        HStack {
                            Label("Schoology", systemImage: "books.vertical")
                                .foregroundStyle(GVColors.ink)
                            Spacer()
                            statusBadge(
                                label: store.hasAnySchoologyConnection ? "Connected" : "Set up",
                                tone: store.hasAnySchoologyConnection ? .connected : .neutral
                            )
                        }
                    }

                    if !store.schoologyRoster.isEmpty {
                        Button {
                            showManageClasses = true
                        } label: {
                            HStack {
                                Label("Visible classes", systemImage: "checklist")
                                    .foregroundStyle(GVColors.ink)
                                Spacer()
                                let shownCount = max(0, store.schoologyRoster.count - store.hiddenSchoologyRoster.count)
                                Text("\(shownCount) of \(store.schoologyRoster.count)")
                                    .font(.subheadline)
                                    .foregroundStyle(GVColors.muted)
                            }
                        }
                    }
                }

                if store.features.campus {
                    portalSettingsRows(
                        provider: .campus,
                        title: "Infinite Campus",
                        icon: "building.columns",
                        status: store.status?.portals?.campus,
                        disabled: !store.hasAnySchoologyConnection
                    )
                }

                if store.features.carmen {
                    portalSettingsRows(
                        provider: .carmen,
                        title: "CarmenCanvas",
                        icon: "graduationcap",
                        status: store.status?.portals?.carmen,
                        disabled: false
                    )
                }
            }
        }
    }

    @ViewBuilder
    private func portalSettingsRows(
        provider: PortalProvider,
        title: String,
        icon: String,
        status: PortalStatus?,
        disabled: Bool
    ) -> some View {
        let health = portalHealth(status: status, provider: provider)
        DisclosureGroup {
            if let feedback = store.portalFeedback[provider] {
                Text(feedback.message)
                    .font(.footnote)
                    .foregroundStyle(feedback.tone == .offline ? GVColors.muted : GVColors.danger)
            }

            if disabled {
                Text("Connect Schoology first to add Infinite Campus classes.")
                    .font(.footnote)
                    .foregroundStyle(GVColors.muted)
            } else {
                if provider == .campus && status?.connected == true && health.tone != .error {
                    Button {
                        showCampusCourses = true
                        Task { await store.loadCampusCourses() }
                    } label: {
                        HStack {
                            Label("Choose IC classes", systemImage: "list.bullet.rectangle")
                            Spacer()
                            let count = status?.selected.count ?? 0
                            Text(count > 0 ? "\(count) selected" : "Select")
                                .font(.subheadline)
                                .foregroundStyle(GVColors.muted)
                        }
                    }
                    .disabled(store.portalBusy != nil)
                }

                Button {
                    Task {
                        await store.startPortalSignIn(provider)
                        let login = provider == .campus ? store.campusLogin : store.carmenLogin
                        if login != nil {
                            activePortalSheet = provider
                        }
                    }
                } label: {
                    HStack {
                        Label(
                            status?.connected == true ? "Reconnect \(title)" : "Connect \(title)",
                            systemImage: "arrow.up.right.square"
                        )
                        if store.portalBusy == provider {
                            Spacer()
                            ProgressView().controlSize(.small)
                        }
                    }
                }
                .disabled(store.portalBusy != nil)

                if provider == .carmen && status?.compatibilityReportAvailable == true {
                    Button {
                        carmenReportError = nil
                        Task {
                            do {
                                carmenReportText = try await store.fetchCarmenCompatibilityReport()
                            } catch {
                                carmenReportError = errorMessage(error)
                            }
                        }
                    } label: {
                        Label("View compatibility report", systemImage: "doc.text.magnifyingglass")
                    }

                    if let carmenReportError {
                        Text(carmenReportError)
                            .font(.footnote)
                            .foregroundStyle(GVColors.danger)
                    }
                }

                if status?.connected == true || status?.needsReconnect == true {
                    Button(role: .destructive) {
                        Task { await store.disconnectPortal(provider) }
                    } label: {
                        Label("Disconnect \(title)", systemImage: "xmark.circle")
                    }
                    .disabled(store.portalBusy != nil)
                }
            }
        } label: {
            HStack {
                Label(title, systemImage: icon)
                    .foregroundStyle(GVColors.ink)
                Spacer()
                statusBadge(label: health.label, tone: health.tone)
            }
        }
    }

    // MARK: - GPA

    private var gpaSection: some View {
        Section {
            if store.features.dublinGpa {
                Toggle(isOn: Binding(
                    get: { store.saved.gpa != nil },
                    set: { enabled in
                        if enabled {
                            store.enableGpa(policy: .dublin)
                        } else {
                            store.disableGpa(policy: .dublin)
                        }
                    }
                )) {
                    Label("Dublin GPA estimate", systemImage: "chart.bar.doc.horizontal")
                }
            }

            if store.features.carmen && store.features.osuGpa {
                Toggle(isOn: Binding(
                    get: { store.saved.carmenGpa != nil },
                    set: { enabled in
                        if enabled {
                            store.enableGpa(policy: .osu)
                        } else {
                            store.disableGpa(policy: .osu)
                        }
                    }
                )) {
                    Label("Ohio State GPA estimate", systemImage: "graduationcap")
                }
            }
        } header: {
            Text("GPA")
        } footer: {
            Text("GPA estimates appear above your class list when eligible semester grades are available. You can customize course levels and credits from the GPA sheet.")
        }
    }

    // MARK: - Appearance

    private var appearanceSection: some View {
        Section("Appearance") {
            Picker("Theme", selection: Binding(
                get: { store.appearance.theme },
                set: { val in store.updateAppearance { $0.theme = val } }
            )) {
                ForEach(AppTheme.allCases, id: \.self) { theme in
                    Text(theme.displayLabel).tag(theme)
                }
            }

            Picker("Grade display", selection: Binding(
                get: { store.appearance.gradeOrder },
                set: { val in store.updateAppearance { $0.gradeOrder = val } }
            )) {
                ForEach(GradeOrder.allCases, id: \.self) { order in
                    Text(order.displayLabel).tag(order)
                }
            }

            HStack {
                Text("Example grade")
                    .foregroundStyle(GVColors.muted)
                Spacer()
                GVGradePill(
                    percent: 94.25,
                    letter: nil,
                    order: store.appearance.gradeOrder,
                    compact: store.appearance.courseDensity == .compact,
                    dublinDerivedLetter: store.features.dublinGpa ? dublinGrade(94.25)?.letter : nil
                )
            }

            Picker("Card density", selection: Binding(
                get: { store.appearance.courseDensity },
                set: { val in store.updateAppearance { $0.courseDensity = val } }
            )) {
                ForEach(CourseDensity.allCases, id: \.self) { density in
                    Text(density.displayLabel).tag(density)
                }
            }
        }
    }

    // MARK: - Privacy & Security

    private var securitySection: some View {
        Section {
            Button {
                let enabling = !store.appearance.biometricLockEnabled
                if enabling {
                    lockManager.markUnlockedForCurrentSession()
                    store.updateAppearance { $0.biometricLockEnabled = true }
                    lockManager.setPreferredLockEnabled(true)
                } else {
                    Task {
                        let confirmed = await lockManager.confirmAuthentication(
                            reason: "Confirm your identity to disable app lock."
                        )
                        guard confirmed else { return }
                        store.updateAppearance { $0.biometricLockEnabled = false }
                        lockManager.setPreferredLockEnabled(false)
                        lockManager.lockIfEnabled(false)
                    }
                }
            } label: {
                HStack {
                    Label("Require \(lockManager.biometryDisplayName)", systemImage: lockManager.biometryIconName)
                        .foregroundStyle(GVColors.ink)
                    Spacer()
                    Text(store.appearance.biometricLockEnabled ? "On" : "Off")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(store.appearance.biometricLockEnabled ? GVColors.gradeText : GVColors.muted)
                }
            }
            .accessibilityValue(store.appearance.biometricLockEnabled ? "On" : "Off")
            .disabled(!lockManager.isDeviceAuthenticationAvailable || lockManager.isAuthenticating)

            if !lockManager.isDeviceAuthenticationAvailable {
                Text("Set up a device passcode in iPhone Settings to enable app lock.")
                    .font(.footnote)
                    .foregroundStyle(GVColors.muted)
            }

            if let error = lockManager.lastError {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(GVColors.danger)
            }
        } header: {
            Text("Privacy & Security")
        } footer: {
            Text("Session cookies are stored in the iOS Keychain. Grade snapshots, history, and What-If edits remain private on this iPhone, isolated per account.")
        }
    }

    // MARK: - Backup & Data

    private var backupAndDataSection: some View {
        Section("Backup & Data") {
            Button {
                showBackupImport = true
            } label: {
                Label("Import .gvpack backup", systemImage: "square.and.arrow.down")
            }

            Button(role: .destructive) {
                confirmClearData = true
            } label: {
                Label("Clear my data", systemImage: "trash")
            }
            .disabled(accountBusy)
        }
    }

    // MARK: - Server

    private var serverSection: some View {
        Section("Server") {
            Button {
                showServerConfig = true
            } label: {
                HStack {
                    Label("Server address", systemImage: "server.rack")
                        .foregroundStyle(GVColors.ink)
                    Spacer()
                    Text(store.serverURL.host ?? store.serverURL.absoluteString)
                        .font(.caption)
                        .foregroundStyle(GVColors.muted)
                        .lineLimit(1)
                }
            }
        }
    }

    private func statusBadge(label: String, tone: ConnectionTone) -> some View {
        HStack(spacing: 6) {
            Circle()
                .fill(tone.color)
                .frame(width: 7, height: 7)
            Text(label)
                .font(.caption.weight(.semibold))
                .foregroundStyle(tone.color)
        }
    }

    private func performSignOut(allDevices: Bool) {
        accountBusy = true
        accountError = nil
        accountNotice = nil
        Task {
            defer { accountBusy = false }
            do {
                try await store.logout(allDevices: allDevices)
            } catch {
                accountError = errorMessage(error)
            }
        }
    }

    private func performClearData() {
        accountBusy = true
        accountError = nil
        accountNotice = nil
        Task {
            defer { accountBusy = false }
            do {
                try await store.clearAllUserData()
                accountNotice = "Your saved grades, history, and provider connections were cleared."
            } catch {
                accountError = errorMessage(error)
            }
        }
    }
}

// MARK: - Supporting Settings Sheets

private struct ChangePasswordSheet: View {
    @Bindable var store: GradeViewerStore
    let onSaved: () -> Void
    @Environment(\.dismiss) private var dismiss

    private enum Field: Hashable { case current, next, confirm }

    @State private var currentPassword = ""
    @State private var newPassword = ""
    @State private var confirmPassword = ""
    @State private var saving = false
    @State private var error: String?
    @FocusState private var focused: Field?

    private var lengthTooShort: Bool { !newPassword.isEmpty && newPassword.utf16.count < 12 }
    private var lengthTooLong: Bool { newPassword.utf16.count > 256 }
    private var mismatch: Bool { !confirmPassword.isEmpty && newPassword != confirmPassword }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    SecureField("Current password (optional if code sign-in)", text: $currentPassword)
                        .textContentType(.password)
                        .focused($focused, equals: .current)
                        .submitLabel(.next)
                        .onSubmit { focused = .next }
                    SecureField("New password (at least 12 characters)", text: $newPassword)
                        .textContentType(.newPassword)
                        .focused($focused, equals: .next)
                        .submitLabel(.next)
                        .onSubmit { focused = .confirm }
                    SecureField("Confirm new password", text: $confirmPassword)
                        .textContentType(.newPassword)
                        .focused($focused, equals: .confirm)
                        .submitLabel(.done)
                        .onSubmit { submit() }
                } footer: {
                    VStack(alignment: .leading, spacing: 4) {
                        if lengthTooShort {
                            Text("Use at least 12 characters (\(newPassword.utf16.count)/12).")
                                .foregroundStyle(GVColors.warning)
                        } else if lengthTooLong {
                            Text("Choose a password between 12 and 256 characters.")
                                .foregroundStyle(GVColors.danger)
                        } else if mismatch {
                            Text("Passwords do not match.")
                                .foregroundStyle(GVColors.danger)
                        }
                        Text("Updating your password signs out your other devices while keeping this iPhone signed in.")
                    }
                }

                if let error {
                    Section {
                        Text(error)
                            .font(.footnote)
                            .foregroundStyle(GVColors.danger)
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Change Password")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Saving…" : "Save") {
                        submit()
                    }
                    .fontWeight(.semibold)
                    .disabled(
                        saving ||
                        !validWorkerPassword(newPassword) ||
                        confirmPassword.isEmpty ||
                        newPassword != confirmPassword
                    )
                }
            }
        }
    }

    private func submit() {
        error = nil
        if !validWorkerPassword(newPassword) {
            error = "Choose a password between 12 and 256 characters."
            return
        }
        if newPassword != confirmPassword {
            error = "Passwords do not match."
            return
        }
        saving = true
        Task {
            defer { saving = false }
            do {
                try await store.changePassword(
                    currentPassword: currentPassword.isEmpty ? nil : currentPassword,
                    newPassword: newPassword
                )
                onSaved()
                dismiss()
            } catch {
                self.error = errorMessage(error)
            }
        }
    }
}

private struct SchoologyConnectionSheet: View {
    @Bindable var store: GradeViewerStore
    @Environment(\.dismiss) private var dismiss

    private enum Field: Hashable { case key, secret }

    @State private var key = ""
    @State private var secret = ""
    @State private var error: String?
    @State private var showSafariKeys = false
    @State private var confirmDisconnect = false
    @State private var disconnecting = false
    @FocusState private var focused: Field?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Button {
                        showSafariKeys = true
                    } label: {
                        Label("Get my Schoology API keys", systemImage: "safari")
                    }
                    DisclosureGroup("Not at Dublin?") {
                        Text("Sign in to your school’s Schoology site. Replace everything after the domain with /api.")
                            .font(.footnote)
                            .foregroundStyle(GVColors.muted)
                    }
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(GVColors.muted)
                } footer: {
                    Text("Sign in with your Dublin Google account. Generate a key if needed, then paste the key and secret below.")
                }

                Section(store.hasAnySchoologyConnection ? "Update Schoology Keys" : "Connect Schoology") {
                    SecureField("Schoology API key", text: $key)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focused, equals: .key)
                        .submitLabel(.next)
                        .onSubmit { focused = .secret }
                    SecureField("Schoology API secret", text: $secret)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focused, equals: .secret)
                        .submitLabel(.go)
                        .onSubmit { connect() }

                    Button {
                        connect()
                    } label: {
                        HStack {
                            Text(store.schoologyConnecting ? "Verifying grades…" : (store.hasAnySchoologyConnection ? "Update & verify" : "Connect Schoology"))
                                .fontWeight(.semibold)
                            if store.schoologyConnecting {
                                Spacer()
                                ProgressView().controlSize(.small)
                            }
                        }
                    }
                    .disabled(store.schoologyConnecting || key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }

                if let error {
                    Section {
                        Text(error)
                            .font(.footnote)
                            .foregroundStyle(GVColors.danger)
                    }
                }

                if store.hasAnySchoologyConnection {
                    Section {
                        Button(role: .destructive) {
                            confirmDisconnect = true
                        } label: {
                            Label(disconnecting ? "Disconnecting…" : "Disconnect Schoology", systemImage: "xmark.circle")
                        }
                        .disabled(disconnecting || store.schoologyConnecting)
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Schoology")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .disabled(store.schoologyConnecting || disconnecting)
                }
            }
            .sheet(isPresented: $showSafariKeys) {
                if let url = URL(string: "https://dublin.schoology.com/api") {
                    SafariLinkSheet(url: url)
                        .ignoresSafeArea()
                }
            }
            .confirmationDialog(
                "Disconnect Schoology?",
                isPresented: $confirmDisconnect,
                titleVisibility: .visible
            ) {
                Button("Disconnect and clear Schoology data", role: .destructive) {
                    disconnect()
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("This removes saved Schoology and Infinite Campus grades, history, and What-If edits from this iPhone. Schoology itself is not modified.")
            }
        }
    }

    private func connect() {
        guard !store.schoologyConnecting,
              !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        error = nil
        Task {
            do {
                try await store.connectSchoology(key: key, secret: secret)
                key = ""
                secret = ""
                dismiss()
            } catch {
                self.error = errorMessage(error)
            }
        }
    }

    private func disconnect() {
        disconnecting = true
        error = nil
        Task {
            defer { disconnecting = false }
            do {
                try await store.disconnectSchoology()
                dismiss()
            } catch {
                self.error = errorMessage(error)
            }
        }
    }
}

private struct CampusCoursePickerSheet: View {
    @Bindable var store: GradeViewerStore
    @Environment(\.dismiss) private var dismiss

    @State private var selected: Set<String> = []
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                if let error {
                    Section {
                        Text(error)
                            .font(.footnote)
                            .foregroundStyle(GVColors.danger)
                    }
                }

                if store.portalBusy == .campus && store.campusCourses == nil {
                    HStack(spacing: 10) {
                        ProgressView()
                        Text("Loading Infinite Campus courses…")
                            .foregroundStyle(GVColors.muted)
                    }
                } else if let courses = store.campusCourses {
                    if courses.isEmpty {
                        Section {
                            VStack(alignment: .leading, spacing: 10) {
                                Text("No Infinite Campus courses are available yet.")
                                    .foregroundStyle(GVColors.muted)
                                Button("Retry") {
                                    Task { await store.loadCampusCourses() }
                                }
                                .buttonStyle(.bordered)
                                .disabled(store.portalBusy == .campus)
                            }
                            .padding(.vertical, 4)
                        }
                    } else {
                        Section {
                            ForEach(courses) { choice in
                                Toggle(isOn: Binding(
                                    get: { selected.contains(choice.id) },
                                    set: { isOn in
                                        if isOn { selected.insert(choice.id) }
                                        else { selected.remove(choice.id) }
                                    }
                                )) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(choice.title)
                                            .font(.subheadline.weight(.semibold))
                                        if !choice.teacher.isEmpty {
                                            Text(choice.teacher)
                                                .font(.caption)
                                                .foregroundStyle(GVColors.muted)
                                        }
                                    }
                                }
                            }
                        } footer: {
                            Text("If a class also appears in Schoology, hide its Schoology copy in Visible Classes so it isn’t counted twice in GPA.")
                        }
                    }
                } else {
                    Section {
                        VStack(alignment: .leading, spacing: 12) {
                            GVNoticeBanner(
                                tone: store.portalFeedback[.campus]?.tone == .offline ? .offline : .error,
                                message: store.portalFeedback[.campus]?.message ?? "Couldn’t load Infinite Campus courses."
                            )
                            Button {
                                Task { await store.loadCampusCourses() }
                            } label: {
                                Label("Retry", systemImage: "arrow.clockwise")
                                    .font(.subheadline.weight(.semibold))
                            }
                            .buttonStyle(.bordered)
                            .disabled(store.portalBusy == .campus)
                        }
                        .padding(.vertical, 4)
                    }
                }
            }
            .navigationTitle("Choose IC Classes")
            .navigationBarTitleDisplayMode(.inline)
            .onAppear {
                selected = Set(store.status?.portals?.campus?.selected ?? [])
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Saving…" : "Save") {
                        saving = true
                        error = nil
                        Task {
                            defer { saving = false }
                            do {
                                try await store.saveCampusSelection(Array(selected).sorted())
                                dismiss()
                            } catch {
                                self.error = errorMessage(error)
                            }
                        }
                    }
                    .fontWeight(.semibold)
                    .disabled(saving || store.campusCourses == nil)
                }
            }
        }
    }
}

private struct CarmenReportSheet: View {
    let reportJSON: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                Text(reportJSON)
                    .font(.caption.monospaced())
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(16)
            }
            .background(GVColors.background.ignoresSafeArea())
            .navigationTitle("Carmen Report")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    ShareLink(item: reportJSON) {
                        Label("Share", systemImage: "square.and.arrow.up")
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}
