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

    @State private var step: Step = .email
    @State private var email = ""
    @State private var password = ""
    @State private var confirmPassword = ""
    @State private var verificationCode = ""
    @State private var showServerSheet = false
    @State private var localValidationError: String?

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
                    .presentationDetents([.medium])
                    .presentationDragIndicator(.visible)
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
        let lengthTooShort = !password.isEmpty && password.count < 12
        let lengthTooLong = password.count > 256
        let mismatch = !confirmPassword.isEmpty && password != confirmPassword
        let inlineError = activeError
            ?? (lengthTooLong ? "Choose a password between 12 and 256 characters." : nil)
            ?? (mismatch ? "Passwords do not match." : nil)

        return VStack(alignment: .leading, spacing: 16) {
            approvedEmailChip(approvedEmail)

            VStack(alignment: .leading, spacing: 6) {
                Text("New password")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(GVColors.ink)

                SecureField("At least 12 characters", text: $password)
                    .textContentType(.newPassword)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                if lengthTooShort {
                    Text("Use at least 12 characters (\(password.count)/12).")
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
                password.count < 12 ||
                password.count > 256 ||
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
        Button {
            showServerSheet = true
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "server.rack")
                    .font(.caption)
                Text(store.serverURL.host ?? store.serverURL.absoluteString)
                    .font(.caption)
            }
            .foregroundStyle(GVColors.muted)
        }
        .accessibilityLabel("Configure server address")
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
        Task {
            do {
                let res = try await store.checkEmail(trimmed)
                email = res.email
                switch res.step {
                case .password:
                    transition(to: .password(email: res.email))
                case .setPassword:
                    transition(to: .setPassword(email: res.email, mode: res.mode ?? .setup))
                case .emailCode:
                    transition(to: .emailCode(email: res.email))
                }
            } catch {
                // store.authError is already populated by GradeViewerStore.checkEmail
            }
        }
    }

    private func submitPassword(email approvedEmail: String) {
        guard !password.isEmpty, !store.authBusy else { return }
        localValidationError = nil
        Task { await store.login(email: approvedEmail, password: password) }
    }

    private func submitSetPassword(email approvedEmail: String) {
        localValidationError = nil
        if password.count < 12 || password.count > 256 {
            localValidationError = "Choose a password between 12 and 256 characters."
            return
        }
        if password != confirmPassword {
            localValidationError = "Passwords do not match."
            return
        }
        let chosen = password
        Task {
            try? await store.setPassword(email: approvedEmail, password: chosen)
        }
    }
}

struct ServerConfigSheet: View {
    @Bindable var store: GradeViewerStore
    @Environment(\.dismiss) private var dismiss

    @State private var urlDraft = ""
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("https://gradeviewer-hosted.fiukewhfkje.workers.dev", text: $urlDraft)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } header: {
                    Text("Hosted Worker URL")
                } footer: {
                    Text("Use HTTPS for deployed Cloudflare Workers or http://127.0.0.1:<port> for local wrangler dev testing. Changing servers signs out the current session.")
                }

                if let error {
                    Section {
                        Text(error)
                            .font(.subheadline)
                            .foregroundStyle(GVColors.danger)
                    }
                }

                Section {
                    Button("Reset to default hosted server") {
                        urlDraft = defaultServerURL.absoluteString
                    }
                }
            }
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
                    .disabled(saving)
                }
            }
        }
    }
}
