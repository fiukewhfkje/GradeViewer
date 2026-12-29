import SwiftUI
import GradeCore

struct AuthView: View {
    @Bindable var store: GradeViewerStore

    @State private var authMode: AuthMode = .password
    @State private var email = ""
    @State private var password = ""
    @State private var confirmPassword = ""
    @State private var verificationCode = ""
    @State private var inviteInput = ""
    @State private var showInviteSheet = false
    @State private var showServerSheet = false
    @State private var localValidationError: String?

    enum AuthMode {
        case password
        case emailCode
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 24) {
                    brandHeader

                    if store.pendingInviteToken != nil {
                        inviteActivationCard
                    } else {
                        signInCard
                    }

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
            .sheet(isPresented: $showInviteSheet) {
                PasteInviteSheet(
                    inviteInput: $inviteInput,
                    errorMessage: store.inviteError
                ) { input in
                    if store.openInviteInput(input) {
                        inviteInput = ""
                        showInviteSheet = false
                    }
                }
                .presentationDetents([.medium])
                .presentationDragIndicator(.visible)
            }
            .sheet(isPresented: $showServerSheet) {
                ServerConfigSheet(store: store)
                    .presentationDetents([.medium])
                    .presentationDragIndicator(.visible)
            }
            .onChange(of: store.pendingInviteToken != nil) { _, _ in
                password = ""
                confirmPassword = ""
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
        if store.pendingInviteToken != nil {
            if store.inviteChecking { return "Checking your invite" }
            if let info = store.inviteInfo {
                return info.mode == .reset ? "Reset your password" : "Set up GradeViewer"
            }
            return "Invite link unavailable"
        }
        if authMode == .emailCode && store.codeRequest != nil {
            return "Check your email"
        }
        return "Sign in to GradeViewer"
    }

    private var headerSubtitle: String {
        if store.pendingInviteToken != nil {
            if store.inviteChecking {
                return "Verifying your one-time invite link…"
            }
            if let info = store.inviteInfo {
                return info.mode == .reset
                    ? "Choose a new password for your approved account. Older devices will be signed out."
                    : "Your host approved this email. Choose a password to sign in on any device."
            }
            return store.inviteError ?? "This invite link has already been used or expired."
        }
        if authMode == .emailCode, let req = store.codeRequest {
            return "Enter the six-digit code sent to \(req.email)."
        }
        return "Invite-only grade tracking with private on-device history and What-If scenarios."
    }

    // MARK: - Sign In Card

    private var signInCard: some View {
        VStack(alignment: .leading, spacing: 16) {
            if authMode == .emailCode, let req = store.codeRequest {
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
                    Button("Different email") {
                        verificationCode = ""
                        store.cancelCodeLogin()
                    }
                    .font(.subheadline)
                    .disabled(store.authBusy)
                }
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Email address")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(GVColors.ink)

                    TextField("you@example.com", text: $email)
                        .keyboardType(.emailAddress)
                        .textContentType(.username)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                        .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }

                if authMode == .password {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Password")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(GVColors.ink)

                        SecureField("Enter your password", text: $password)
                            .textContentType(.password)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 12)
                            .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                }

                if let error = activeError {
                    GVNoticeBanner(tone: .error, message: error)
                }

                Button {
                    localValidationError = nil
                    Task {
                        if authMode == .password {
                            await store.login(email: email, password: password)
                        } else {
                            await store.requestLoginCode(email: email)
                        }
                    }
                } label: {
                    primaryButtonLabel(
                        authMode == .password
                            ? (store.authBusy ? "Signing in…" : "Sign in")
                            : (store.authBusy ? "Sending code…" : "Send sign-in code")
                    )
                }
                .buttonStyle(.borderedProminent)
                .tint(GVColors.accentBlueFill)
                .disabled(
                    store.authBusy ||
                    email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                    (authMode == .password && password.isEmpty)
                )

                if store.authCapabilities.emailCode {
                    Button {
                        authMode = authMode == .password ? .emailCode : .password
                        password = ""
                        store.authError = nil
                        localValidationError = nil
                    } label: {
                        Text(authMode == .password ? "Sign in with a 6-digit email code instead" : "Sign in with password instead")
                            .font(.subheadline.weight(.medium))
                            .frame(maxWidth: .infinity)
                    }
                    .padding(.top, 2)
                    .disabled(store.authBusy)
                }
            }
        }
        .gvCard(padding: 20)
    }

    // MARK: - Invite Activation Card

    private var inviteActivationCard: some View {
        VStack(alignment: .leading, spacing: 16) {
            if store.inviteChecking {
                HStack(spacing: 12) {
                    ProgressView()
                    Text("Validating one-time invite…")
                        .font(.subheadline)
                        .foregroundStyle(GVColors.muted)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 18)
            } else if let info = store.inviteInfo {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Approved email")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(GVColors.muted)
                    Text(info.email)
                        .font(.headline)
                        .foregroundStyle(GVColors.ink)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(12)
                .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                VStack(alignment: .leading, spacing: 6) {
                    Text("New password")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(GVColors.ink)

                    SecureField("At least 12 characters", text: $password)
                        .textContentType(.newPassword)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                        .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }

                VStack(alignment: .leading, spacing: 6) {
                    Text("Confirm password")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(GVColors.ink)

                    SecureField("Re-enter password", text: $confirmPassword)
                        .textContentType(.newPassword)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                        .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }

                if let error = activeError {
                    GVNoticeBanner(tone: .error, message: error)
                }

                Button {
                    submitInvite()
                } label: {
                    primaryButtonLabel(
                        store.authBusy
                            ? "Saving…"
                            : info.mode == .reset ? "Save new password & sign in" : "Create account & sign in"
                    )
                }
                .buttonStyle(.borderedProminent)
                .tint(GVColors.accentBlueFill)
                .disabled(store.authBusy || password.count < 12 || confirmPassword.isEmpty)

                Button {
                    password = ""
                    confirmPassword = ""
                    localValidationError = nil
                    store.clearInviteFlow()
                } label: {
                    Text("Already have a password? Sign in")
                        .font(.subheadline.weight(.medium))
                        .frame(maxWidth: .infinity)
                }
                .disabled(store.authBusy)
            } else {
                if let error = store.inviteError {
                    GVNoticeBanner(tone: .error, message: error)
                }
                Button {
                    password = ""
                    confirmPassword = ""
                    localValidationError = nil
                    store.clearInviteFlow()
                } label: {
                    primaryButtonLabel("Back to sign in")
                }
                .buttonStyle(.borderedProminent)
                .tint(GVColors.accentBlueFill)
            }
        }
        .gvCard(padding: 20)
    }

    private var footerLinks: some View {
        VStack(spacing: 12) {
            if store.pendingInviteToken == nil {
                Button {
                    store.inviteError = nil
                    showInviteSheet = true
                } label: {
                    Label("Have a one-time invite link?", systemImage: "link.badge.plus")
                        .font(.subheadline.weight(.medium))
                }
            }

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
    }

    private var activeError: String? {
        localValidationError ?? store.authError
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

    private func submitInvite() {
        localValidationError = nil
        if password.count < 12 {
            localValidationError = "Choose a password with at least 12 characters."
            return
        }
        if password != confirmPassword {
            localValidationError = "Passwords do not match."
            return
        }
        Task { await store.acceptInvite(password: password) }
    }
}

private struct PasteInviteSheet: View {
    @Binding var inviteInput: String
    let errorMessage: String?
    let onSubmit: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                Text("Paste the one-time invite link your host sent you (or just the invite token).")
                    .font(.subheadline)
                    .foregroundStyle(GVColors.muted)

                TextField("https://…/#invite=…", text: $inviteInput, axis: .vertical)
                    .lineLimit(2...4)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(12)
                    .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                if let errorMessage {
                    GVNoticeBanner(tone: .error, message: errorMessage)
                }

                HStack {
                    Button {
                        if let paste = UIPasteboard.general.string {
                            inviteInput = paste
                        }
                    } label: {
                        Label("Paste", systemImage: "doc.on.clipboard")
                    }
                    .buttonStyle(.bordered)

                    Spacer()

                    Button {
                        onSubmit(inviteInput)
                    } label: {
                        Text("Continue")
                            .foregroundStyle(.white)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(GVColors.accentBlueFill)
                    .disabled(inviteInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }

                Spacer()
            }
            .padding(20)
            .background(GVColors.background.ignoresSafeArea())
            .navigationTitle("Activate Invite")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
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
