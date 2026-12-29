import SwiftUI
import GradeCore

struct AuthView: View {
    @Bindable var store: GradeViewerStore

    enum Step: Equatable {
        case email
        case password(email: String)
        case setPassword(email: String, mode: PasswordSetupMode)
        case emailCode(email: String)
    }

    enum Field: Hashable {
        case newPassword
        case confirmPassword
    }

    @State private var step: Step = .email
    @State private var email = ""
    @State private var password = ""
    @State private var confirmPassword = ""
    @State private var verificationCode = ""
    @State private var showServerSheet = false
    @State private var localValidationError: String?
    @State private var infoBanner: String?
    @FocusState private var focusedField: Field?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 24) {
                    brandHeader

                    stepCard

                    footerLinks
                }
                .padding(.horizontal, 20)
                .padding(.top, 28)
                .padding(.bottom, 40)
                .frame(maxWidth: 460)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(GVColors.background.ignoresSafeArea())
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showServerSheet = true
                    } label: {
                        Image(systemName: "server.rack")
                    }
                    .accessibilityLabel("Configure server address")
                }
            }
            .sheet(isPresented: $showServerSheet) {
                ServerConfigSheet(store: store)
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
            }
            .onChange(of: store.serverURL) { _, _ in
                transition(to: .email)
                infoBanner = nil
            }
            .onChange(of: step) { _, _ in
                password = ""
                confirmPassword = ""
                verificationCode = ""
                localValidationError = nil
                store.authError = nil
            }
        }
    }

    private var brandHeader: some View {
        VStack(spacing: 12) {
            Image(systemName: "graduationcap.fill")
                .font(.system(size: 34, weight: .semibold))
                .foregroundStyle(GVColors.gradeText)
                .frame(width: 64, height: 64)
                .background(GVColors.gradeBackground, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .strokeBorder(GVColors.grade.opacity(0.22), lineWidth: 1)
                )
                .accessibilityHidden(true)

            VStack(spacing: 6) {
                Text(headerTitle)
                    .font(.title2.weight(.bold))
                    .foregroundStyle(GVColors.ink)
                    .multilineTextAlignment(.center)

                Text(headerSubtitle)
                    .font(.subheadline)
                    .foregroundStyle(GVColors.muted)
                    .multilineTextAlignment(.center)
            }
        }
    }

    private var headerTitle: String {
        switch step {
        case .email, .password:
            return "Sign in to GradeViewer"
        case .setPassword(_, .setup):
            return "Create your password"
        case .setPassword(_, .reset):
            return "Choose a new password"
        case .emailCode:
            return store.codeRequest != nil ? "Check your email" : "Sign in with a code"
        }
    }

    private var headerSubtitle: String {
        switch step {
        case .email:
            return "GradeViewer is invite-only. Enter your approved email to continue."
        case .password:
            return "Enter your password to continue."
        case .setPassword(_, .setup):
            return "Your host approved this email. Choose a password to sign in on any device."
        case .setPassword(_, .reset):
            return "Your host allowed a password reset. Pick a new password to sign in."
        case .emailCode:
            if let req = store.codeRequest {
                return "Enter the six-digit code sent to \(req.email)."
            }
            return "We’ll send a six-digit verification code to your approved email."
        }
    }

    // MARK: - Step Cards

    @ViewBuilder
    private var stepCard: some View {
        switch step {
        case .email:
            emailStepCard
        case .password(let approvedEmail):
            passwordStepCard(email: approvedEmail)
        case .setPassword(let approvedEmail, let mode):
            setPasswordStepCard(email: approvedEmail, mode: mode)
        case .emailCode(let approvedEmail):
            emailCodeStepCard(email: approvedEmail)
        }
    }

    private var emailStepCard: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Email address")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(GVColors.ink)

                TextField("you@example.com", text: $email)
                    .keyboardType(.emailAddress)
                    .textContentType(.username)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.continue)
                    .onSubmit { submitEmail() }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }

            if let error = activeError {
                GVNoticeBanner(tone: .error, message: error)
            }

            Button {
                submitEmail()
            } label: {
                primaryButtonLabel(store.authBusy ? "Checking…" : "Continue")
            }
            .buttonStyle(.borderedProminent)
            .tint(GVColors.accentBlueFill)
            .disabled(store.authBusy || email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .gvCard(padding: 20)
    }

    private func passwordStepCard(email approvedEmail: String) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            approvedEmailChip(approvedEmail)

            VStack(alignment: .leading, spacing: 6) {
                Text("Password")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(GVColors.ink)

                SecureField("Enter your password", text: $password)
                    .textContentType(.password)
                    .submitLabel(.go)
                    .onSubmit { submitPassword(email: approvedEmail) }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }

            Text("Forgot your password? Ask your host to allow a password reset.")
                .font(.caption)
                .foregroundStyle(GVColors.muted)

            if let infoBanner {
                GVNoticeBanner(tone: .info, message: infoBanner)
            }

            if let error = activeError {
                GVNoticeBanner(tone: .error, message: error)
            }

            Button {
                submitPassword(email: approvedEmail)
            } label: {
                primaryButtonLabel(store.authBusy ? "Signing in…" : "Sign in")
            }
            .buttonStyle(.borderedProminent)
            .tint(GVColors.accentBlueFill)
            .disabled(store.authBusy || password.isEmpty)

            if store.authCapabilities.emailCode {
                Button {
                    transition(to: .emailCode(email: approvedEmail))
                } label: {
                    Text("Sign in with a 6-digit email code instead")
                        .font(.subheadline.weight(.medium))
                        .frame(maxWidth: .infinity)
                }
                .padding(.top, 2)
                .disabled(store.authBusy)
            }
        }
        .gvCard(padding: 20)
    }

    private func setPasswordStepCard(email approvedEmail: String, mode: PasswordSetupMode) -> some View {
        let utf16Length = password.utf16.count
        let lengthTooShort = !password.isEmpty && utf16Length < 12
        let lengthTooLong = utf16Length > 256
        let whitespaceOnly = !password.isEmpty && password.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let mismatch = !confirmPassword.isEmpty && password != confirmPassword
        let inlineError = activeError
            ?? (lengthTooLong ? "Choose a password between 12 and 256 characters." : nil)
            ?? (whitespaceOnly ? "Password cannot be only spaces." : nil)
            ?? (mismatch ? "Passwords do not match." : nil)

        return VStack(alignment: .leading, spacing: 16) {
            approvedEmailChip(approvedEmail)

            if let infoBanner {
                GVNoticeBanner(tone: .info, message: infoBanner)
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("New password")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(GVColors.ink)

                SecureField("At least 12 characters", text: $password)
                    .textContentType(.newPassword)
                    .focused($focusedField, equals: .newPassword)
                    .submitLabel(.next)
                    .onSubmit { focusedField = .confirmPassword }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                if lengthTooShort {
                    Text("Use at least 12 characters (\(utf16Length)/12).")
                        .font(.caption)
                        .foregroundStyle(GVColors.warning)
                }
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("Confirm password")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(GVColors.ink)

                SecureField("Re-enter password", text: $confirmPassword)
                    .textContentType(.newPassword)
                    .focused($focusedField, equals: .confirmPassword)
                    .submitLabel(.go)
                    .onSubmit { submitSetPassword(email: approvedEmail) }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }

            if let error = inlineError {
                GVNoticeBanner(tone: .error, message: error)
            }

            Button {
                submitSetPassword(email: approvedEmail)
            } label: {
                primaryButtonLabel(
                    store.authBusy
                        ? "Saving…"
                        : mode == .reset ? "Save new password & sign in" : "Create account & sign in"
                )
            }
            .buttonStyle(.borderedProminent)
            .tint(GVColors.accentBlueFill)
            .disabled(
                store.authBusy ||
                !validWorkerPassword(password) ||
                confirmPassword.isEmpty ||
                password != confirmPassword
            )
        }
        .gvCard(padding: 20)
    }

    private func emailCodeStepCard(email approvedEmail: String) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            approvedEmailChip(approvedEmail)

            if let req = store.codeRequest {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Verification code")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(GVColors.ink)

                    TextField("000000", text: $verificationCode)
                        .keyboardType(.numberPad)
                        .textContentType(.oneTimeCode)
                        .font(.title3.weight(.semibold).monospacedDigit())
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                        .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .onChange(of: verificationCode) { _, newValue in
                            let digits = newValue.filter(\.isNumber)
                            if digits != newValue || digits.count > 6 {
                                verificationCode = String(digits.prefix(6))
                            }
                        }
                }

                if req.delivery == .dev, let devCode = req.devCode,
                   ["localhost", "127.0.0.1"].contains(store.serverURL.host?.lowercased() ?? "") {
                    HStack {
                        Text("Local code: \(devCode)")
                            .font(.footnote.monospaced())
                            .foregroundStyle(GVColors.muted)
                        Spacer()
                        Button("Fill code") {
                            verificationCode = devCode
                        }
                        .font(.footnote.weight(.semibold))
                    }
                    .padding(10)
                    .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }

                if let error = activeError {
                    GVNoticeBanner(tone: .error, message: error)
                }

                Button {
                    Task { await store.verifyLoginCode(code: verificationCode) }
                } label: {
                    primaryButtonLabel(store.authBusy ? "Verifying…" : "Verify and sign in")
                }
                .buttonStyle(.borderedProminent)
                .tint(GVColors.accentBlueFill)
                .disabled(store.authBusy || verificationCode.count != 6)

                HStack {
                    TimelineView(.periodic(from: .now, by: 1)) { context in
                        let remaining = max(0, Int(ceil((store.codeResendUntil ?? .distantPast).timeIntervalSince(context.date))))
                        Button(remaining > 0 ? "Resend in \(remaining)s" : "Resend code") {
                            Task { await store.requestLoginCode(email: req.email) }
                        }
                        .font(.subheadline)
                        .disabled(store.authBusy || remaining > 0)
                    }
                    Spacer()
                }
            } else {
                if let error = activeError {
                    GVNoticeBanner(tone: .error, message: error)
                }

                Button {
                    Task { await store.requestLoginCode(email: approvedEmail) }
                } label: {
                    primaryButtonLabel(store.authBusy ? "Sending code…" : "Send sign-in code")
                }
                .buttonStyle(.borderedProminent)
                .tint(GVColors.accentBlueFill)
                .disabled(store.authBusy)
            }

            if store.authCapabilities.password {
                Button {
                    transition(to: .password(email: approvedEmail))
                } label: {
                    Text("Sign in with password instead")
                        .font(.subheadline.weight(.medium))
                        .frame(maxWidth: .infinity)
                }
                .padding(.top, 2)
                .disabled(store.authBusy)
            }
        }
        .gvCard(padding: 20)
    }

    private func approvedEmailChip(_ approvedEmail: String) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Approved email")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(GVColors.muted)
                Text(approvedEmail)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(GVColors.ink)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            Spacer(minLength: 8)
            Button("Change") {
                transition(to: .email)
            }
            .font(.subheadline.weight(.semibold))
            .disabled(store.authBusy)
        }
        .padding(12)
        .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private var footerLinks: some View {
        let hostLabel = store.serverURL.host ?? store.serverURL.absoluteString
        return Button {
            showServerSheet = true
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "server.rack")
                    .font(.caption)
                Text(hostLabel)
                    .font(.caption)
            }
            .foregroundStyle(GVColors.muted)
        }
        .accessibilityLabel("Server address \(hostLabel)")
        .accessibilityHint("Double tap to configure server address")
    }

    private var activeError: String? {
        localValidationError ?? store.authError
    }

    private func transition(to newStep: Step) {
        if case .emailCode = step, case .emailCode = newStep {
            return
        }
        store.cancelCodeLogin()
        password = ""
        confirmPassword = ""
        verificationCode = ""
        localValidationError = nil
        store.authError = nil
        step = newStep
    }

    private func primaryButtonLabel(_ title: String) -> some View {
        HStack(spacing: 8) {
            if store.authBusy {
                ProgressView()
                    .tint(.white)
                    .controlSize(.small)
            }
            Text(title)
                .font(.headline)
        }
        .foregroundStyle(.white)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 6)
    }

    private func submitEmail() {
        let trimmed = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !store.authBusy else { return }
        localValidationError = nil
        infoBanner = nil
        Task {
            await refreshStepForEmail(trimmed, banner: nil)
        }
    }

    private func refreshStepForEmail(_ targetEmail: String, banner: String?) async {
        do {
            let res = try await store.checkEmail(targetEmail)
            email = res.email
            switch res.step {
            case .password:
                transition(to: .password(email: res.email))
                infoBanner = banner
            case .setPassword:
                let mode = res.mode ?? .setup
                transition(to: .setPassword(email: res.email, mode: mode))
                infoBanner = banner ?? (mode == .reset
                    ? "Your host allowed a password reset. Choose a new password below."
                    : nil)
            case .emailCode:
                transition(to: .emailCode(email: res.email))
                infoBanner = banner
            }
        } catch {
            // store.authError is already populated by GradeViewerStore.checkEmail
        }
    }

    private func submitPassword(email approvedEmail: String) {
        guard !password.isEmpty, !store.authBusy else { return }
        localValidationError = nil
        infoBanner = nil
        Task {
            let code = await store.login(email: approvedEmail, password: password)
            if code == "passwordSetupRequired" {
                await refreshStepForEmail(approvedEmail, banner: "Choose your new password below to continue.")
            }
        }
    }

    private func submitSetPassword(email approvedEmail: String) {
        guard !store.authBusy else { return }
        localValidationError = nil
        infoBanner = nil
        if !validWorkerPassword(password) {
            localValidationError = "Choose a password between 12 and 256 characters."
            return
        }
        if password != confirmPassword {
            localValidationError = "Passwords do not match."
            return
        }
        let chosen = password
        Task {
            do {
                try await store.setPassword(email: approvedEmail, password: chosen)
            } catch let error as RequestError where error.code == "passwordAlreadySet" {
                await refreshStepForEmail(approvedEmail, banner: "Your password is already set. Enter it below to sign in.")
            } catch {
                // store.authError already displays the failure
            }
        }
    }
}

struct ServerConfigSheet: View {
    @Bindable var store: GradeViewerStore
    @Environment(\.dismiss) private var dismiss

    @State private var urlDraft = ""
    @State private var saving = false
    @State private var error: String?
    @State private var confirmSignOutChange = false

    private var normalizedDraft: URL? {
        let trimmed = urlDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = trimmed.isEmpty ? defaultServerURL : URL(string: trimmed) else { return nil }
        guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased(), !host.isEmpty,
              url.user == nil, url.password == nil,
              scheme == "https" || (scheme == "http" && ["localhost", "127.0.0.1"].contains(host))
        else { return nil }
        var comps = URLComponents()
        comps.scheme = scheme
        comps.host = host
        if url.port != (scheme == "https" ? 443 : 80) { comps.port = url.port }
        return comps.url
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("https://gradeviewer.fiukewhfkje.workers.dev", text: $urlDraft)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.done)
                        .onSubmit { handleSaveTapped() }
                } header: {
                    Text("Server URL")
                } footer: {
                    Text("Use HTTPS for your deployed server or http://127.0.0.1:<port> for local development. Changing servers signs out the current session.")
                }

                if let error {
                    Section {
                        Text(error)
                            .font(.subheadline)
                            .foregroundStyle(GVColors.danger)
                    }
                }

                Section {
                    Button("Reset to default server") {
                        urlDraft = defaultServerURL.absoluteString
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Server Connection")
            .navigationBarTitleDisplayMode(.inline)
            .onAppear {
                urlDraft = store.serverURL.absoluteString
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Saving…" : "Save") {
                        handleSaveTapped()
                    }
                    .disabled(saving)
                }
            }
            .confirmationDialog(
                "Switch server and sign out?",
                isPresented: $confirmSignOutChange,
                titleVisibility: .visible
            ) {
                Button("Switch server & sign out", role: .destructive) {
                    commitSave()
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Switching servers immediately ends your current session on this iPhone.")
            }
        }
    }

    private func handleSaveTapped() {
        guard !saving else { return }
        error = nil
        guard let target = normalizedDraft else {
            error = "Enter a valid HTTPS server URL (or http://localhost / 127.0.0.1)."
            return
        }
        if target == store.serverURL {
            commitSave()
            return
        }
        if store.phase != .signedOut {
            confirmSignOutChange = true
        } else {
            commitSave()
        }
    }

    private func commitSave() {
        saving = true
        error = nil
        Task {
            defer { saving = false }
            do {
                try await store.updateServerURL(urlDraft)
                dismiss()
            } catch {
                self.error = "Enter a valid HTTPS server URL (or http://localhost / 127.0.0.1)."
            }
        }
    }
}
