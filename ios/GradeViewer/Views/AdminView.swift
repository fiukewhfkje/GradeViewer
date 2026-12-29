import SwiftUI
import UIKit
import GradeCore

struct AdminView: View {
    @Bindable var store: GradeViewerStore

    enum UserFilter: String, CaseIterable {
        case all = "All"
        case approved = "Approved"
        case revoked = "Revoked"
    }

    @State private var inviteEmail = ""
    @State private var inviteFeatures = EditableUserFeatures.memberDefault
    @State private var showCustomizePermissions = false
    @State private var filter: UserFilter = .all
    @State private var copiedAppLink = false
    @State private var copyTrigger = 0
    @State private var pendingRemoval: AdminUserSummary?
    @State private var pendingReset: AdminUserSummary?
    @State private var pendingRevoke: AdminUserSummary?

    private var overview: AdminOverview? { store.adminOverview }
    private var revokedCount: Int { overview?.users.filter { !$0.approved }.count ?? 0 }

    private var filteredUsers: [AdminUserSummary] {
        guard let users = overview?.users else { return [] }
        switch filter {
        case .all: return users
        case .approved: return users.filter(\.approved)
        case .revoked: return users.filter { !$0.approved }
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let error = store.adminError {
                        GVNoticeBanner(tone: .error, message: error, actionTitle: "Dismiss") {
                            store.adminError = nil
                        }
                    }

                    if let notice = store.adminNotice {
                        GVNoticeBanner(tone: .success, message: notice, actionTitle: "Dismiss") {
                            store.adminNotice = nil
                        }
                    }

                    if let overview {
                        deploymentStrip(overview.deployment)
                        usageSummaryCard(overview)
                        approveEmailCard(overview)
                        peopleSection(overview)
                    } else if store.adminLoading {
                        HStack(spacing: 12) {
                            ProgressView()
                            Text("Loading host metrics and invite list…")
                                .font(.subheadline)
                                .foregroundStyle(GVColors.muted)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 32)
                        .gvCard(padding: 16)
                    } else {
                        VStack(spacing: 12) {
                            Text("Couldn’t load Host Admin.")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(GVColors.ink)
                            Button("Retry") {
                                Task { await store.loadAdminOverview() }
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(GVColors.accentBlueFill)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 28)
                        .gvCard(padding: 16)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .padding(.bottom, 32)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(GVColors.background.ignoresSafeArea())
            .navigationTitle("Host Admin")
            .navigationBarTitleDisplayMode(.large)
            .refreshable {
                await store.loadAdminOverview()
            }
            .task {
                if store.adminOverview == nil {
                    await store.loadAdminOverview()
                }
            }
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button {
                        copyAppLink()
                    } label: {
                        Image(systemName: copiedAppLink ? "checkmark" : "doc.on.doc")
                    }
                    .accessibilityLabel(copiedAppLink ? "App link copied" : "Copy app link")

                    Button {
                        Task { await store.loadAdminOverview() }
                    } label: {
                        if store.adminLoading {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: "arrow.clockwise")
                        }
                    }
                    .disabled(store.adminLoading)
                    .accessibilityLabel("Refresh host overview")
                }
            }
            .onChange(of: revokedCount) { _, count in
                if count == 0 && filter == .revoked {
                    filter = .all
                }
            }
            .sensoryFeedback(.success, trigger: copyTrigger)
            .confirmationDialog(
                "Allow password reset?",
                isPresented: Binding(
                    get: { pendingReset != nil },
                    set: { if !$0 { pendingReset = nil } }
                ),
                titleVisibility: .visible
            ) {
                if let target = pendingReset {
                    Button("Allow 24-hour reset for \(target.email)", role: .destructive) {
                        pendingReset = nil
                        Task { try? await store.allowPasswordReset(userId: target.id) }
                    }
                }
                Button("Cancel", role: .cancel) { pendingReset = nil }
            } message: {
                if let target = pendingReset {
                    Text("This immediately signs out all active sessions for \(target.email) and lets them pick a new password at sign-in for 24 hours.")
                }
            }
            .confirmationDialog(
                "Revoke access?",
                isPresented: Binding(
                    get: { pendingRevoke != nil },
                    set: { if !$0 { pendingRevoke = nil } }
                ),
                titleVisibility: .visible
            ) {
                if let target = pendingRevoke {
                    Button("Revoke access for \(target.email)", role: .destructive) {
                        pendingRevoke = nil
                        Task { await store.updateUser(target, approved: false) }
                    }
                }
                Button("Cancel", role: .cancel) { pendingRevoke = nil }
            } message: {
                if let target = pendingRevoke {
                    Text("This signs out all devices for \(target.email) immediately and cancels any pending password reset. Their vault stays intact if you restore access later.")
                }
            }
            .confirmationDialog(
                "Remove user permanently?",
                isPresented: Binding(
                    get: { pendingRemoval != nil },
                    set: { if !$0 { pendingRemoval = nil } }
                ),
                titleVisibility: .visible
            ) {
                if let target = pendingRemoval {
                    Button("Remove \(target.email) and delete vault", role: .destructive) {
                        pendingRemoval = nil
                        Task { await store.deleteUser(target) }
                    }
                }
                Button("Cancel", role: .cancel) {
                    pendingRemoval = nil
                }
            } message: {
                if let target = pendingRemoval {
                    Text("This removes \(target.email) from the invite list and permanently deletes their encrypted vault and saved connections. Their school accounts aren’t affected.")
                }
            }
        }
    }

    // MARK: - Copy App Link

    private func copyAppLink() {
        UIPasteboard.general.string = store.serverURL.absoluteString
        copiedAppLink = true
        copyTrigger += 1
        UIAccessibility.post(notification: .announcement, argument: "Copied GradeViewer app link")
        Task {
            try? await Task.sleep(for: .seconds(2))
            copiedAppLink = false
        }
    }

    // MARK: - Deployment Strip

    private func deploymentStrip(_ deployment: DeploymentOverview) -> some View {
        let hostText = store.serverURL.host ?? deployment.host
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip(icon: "globe", text: hostText, highlight: false)
                chip(icon: "envelope.badge", text: deliveryLabel(deployment.emailDelivery), highlight: deployment.emailDelivery != .dev)
                if deployment.originLocked {
                    chip(icon: "checkmark.shield", text: "Host locked", highlight: true)
                }
            }
        }
    }

    private func chip(icon: String, text: String, highlight: Bool) -> some View {
        HStack(spacing: 5) {
            Image(systemName: icon)
                .font(.caption2)
            Text(text)
                .font(.caption.weight(.medium))
        }
        .foregroundStyle(highlight ? GVColors.gradeText : GVColors.muted)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(highlight ? GVColors.gradeBackground : GVColors.surface, in: Capsule())
        .overlay(
            Capsule()
                .strokeBorder(highlight ? GVColors.grade.opacity(0.25) : GVColors.line, lineWidth: 1)
        )
    }

    // MARK: - Usage Summary Card

    private func usageSummaryCard(_ overview: AdminOverview) -> some View {
        let seatsLeft = max(0, overview.maxUsers - overview.approvedCount)
        let conn = overview.activeConnections
        let browser = overview.browser
        let ratio = min(1.0, max(0.0, browser.usedMs / max(1.0, browser.limitMs)))
        let meterColor: Color = ratio >= 0.95 ? GVColors.danger : (ratio >= 0.75 ? GVColors.warning : GVColors.gradeText)

        let seatsMetric = VStack(alignment: .leading, spacing: 4) {
            Text("Invited seats")
                .font(.caption.weight(.semibold))
                .foregroundStyle(GVColors.muted)
            Text("\(overview.approvedCount) / \(overview.maxUsers)")
                .font(.title2.weight(.bold).monospacedDigit())
                .foregroundStyle(GVColors.ink)
            Text(
                (seatsLeft > 0 ? "\(seatsLeft) \(seatsLeft == 1 ? "spot" : "spots") open" : "Limit reached") +
                (revokedCount > 0 ? " · \(revokedCount) revoked" : "")
            )
            .font(.caption)
            .foregroundStyle(GVColors.muted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        let connectionsMetric = VStack(alignment: .leading, spacing: 4) {
            Text("Active connections")
                .font(.caption.weight(.semibold))
                .foregroundStyle(GVColors.muted)
            Text("\(conn.schoology + conn.campus + conn.carmen)")
                .font(.title2.weight(.bold).monospacedDigit())
                .foregroundStyle(GVColors.ink)
            Text("Sch \(conn.schoology) · IC \(conn.campus) · Car \(conn.carmen)")
                .font(.caption.monospacedDigit())
                .foregroundStyle(GVColors.muted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        return VStack(alignment: .leading, spacing: 16) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) {
                    seatsMetric
                    Divider()
                    connectionsMetric
                }
                VStack(alignment: .leading, spacing: 12) {
                    seatsMetric
                    Divider()
                    connectionsMetric
                }
            }

            Divider()

            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("Cloud Browser (\(browser.month))")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(GVColors.muted)
                    Spacer()
                    Text("\(formatMinutes(browser.usedMs)) / \(Int((browser.limitMs / 60_000).rounded())) min")
                        .font(.subheadline.weight(.bold).monospacedDigit())
                        .foregroundStyle(GVColors.ink)
                }

                ProgressView(value: ratio)
                    .tint(meterColor)
                    .accessibilityLabel("Monthly Cloud Browser budget used")
                    .accessibilityValue("\(Int((ratio * 100).rounded())) percent")

                Text("\(browser.activeSessions) / \(browser.maxConcurrent) live · \(browser.interactiveLogins) logins · \(browser.recoveries) recoveries")
                    .font(.caption)
                    .foregroundStyle(GVColors.muted)
            }

            Text("Operational totals only — student grades, API keys, and portal cookies are never visible here.")
                .font(.caption2)
                .foregroundStyle(GVColors.muted)
        }
        .gvCard(padding: 16)
    }

    // MARK: - Approve Email Card

    private func approveEmailCard(_ overview: AdminOverview) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Approve an email")
                    .font(.headline)
                    .foregroundStyle(GVColors.ink)
                Text("Approved emails can sign in using your GradeViewer link and pick their own password. Friends get Schoology, Infinite Campus, and Dublin GPA by default.")
                    .font(.caption)
                    .foregroundStyle(GVColors.muted)
            }

            TextField("friend@gmail.com", text: $inviteEmail)
                .keyboardType(.emailAddress)
                .textContentType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.done)
                .onSubmit {
                    guard !store.adminInviting,
                          !inviteEmail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                          overview.approvedCount < overview.maxUsers else { return }
                    let targetEmail = inviteEmail
                    let targetFeatures = inviteFeatures
                    Task {
                        do {
                            _ = try await store.inviteUser(email: targetEmail, features: targetFeatures)
                            inviteEmail = ""
                            inviteFeatures = .memberDefault
                        } catch {}
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .disabled(store.adminInviting)

            DisclosureGroup("Customize permissions", isExpanded: $showCustomizePermissions) {
                VStack(spacing: 10) {
                    featureToggleRow(
                        title: "Infinite Campus",
                        subtitle: "District courses & automatic keepalive",
                        isOn: Binding(
                            get: { inviteFeatures.campus ?? true },
                            set: { inviteFeatures.campus = $0 }
                        )
                    )
                    featureToggleRow(
                        title: "Dublin GPA",
                        subtitle: "Weighted & unweighted semester GPA",
                        isOn: Binding(
                            get: { inviteFeatures.dublinGpa ?? true },
                            set: { inviteFeatures.dublinGpa = $0 }
                        )
                    )
                    featureToggleRow(
                        title: "CarmenCanvas",
                        subtitle: "Experimental OSU Canvas (off by default)",
                        isOn: Binding(
                            get: { inviteFeatures.carmen ?? false },
                            set: { inviteFeatures.carmen = $0 }
                        )
                    )
                    featureToggleRow(
                        title: "OSU GPA",
                        subtitle: "Ohio State 4.0 registrar scale",
                        isOn: Binding(
                            get: { inviteFeatures.osuGpa ?? false },
                            set: { inviteFeatures.osuGpa = $0 }
                        )
                    )
                }
                .padding(.top, 8)
            }
            .font(.subheadline.weight(.medium))
            .tint(GVColors.ink)

            Button {
                let targetEmail = inviteEmail
                let targetFeatures = inviteFeatures
                Task {
                    do {
                        _ = try await store.inviteUser(email: targetEmail, features: targetFeatures)
                        inviteEmail = ""
                        inviteFeatures = .memberDefault
                    } catch {
                        // store.adminError displays the failure reason
                    }
                }
            } label: {
                HStack(spacing: 8) {
                    if store.adminInviting { ProgressView().tint(.white).controlSize(.small) }
                    Label(store.adminInviting ? "Approving…" : "Approve email", systemImage: "person.badge.plus")
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
            }
            .buttonStyle(.borderedProminent)
            .tint(GVColors.accentBlueFill)
            .disabled(
                store.adminInviting ||
                inviteEmail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                overview.approvedCount >= overview.maxUsers
            )

            if overview.approvedCount >= overview.maxUsers {
                Text("Seat limit reached (\(overview.maxUsers) of \(overview.maxUsers)). Revoke or remove a member to approve someone new.")
                    .font(.caption)
                    .foregroundStyle(GVColors.warning)
            }

            Button {
                copyAppLink()
            } label: {
                Label(copiedAppLink ? "Copied app link" : "Copy app link", systemImage: copiedAppLink ? "checkmark" : "doc.on.doc")
                    .font(.subheadline.weight(.medium))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 4)
            }
            .buttonStyle(.bordered)
        }
        .gvCard(padding: 16)
    }

    // MARK: - People Section

    private func peopleSection(_ overview: AdminOverview) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("People (\(overview.users.count))")
                    .font(.headline)
                    .foregroundStyle(GVColors.ink)
                Spacer()
            }

            if revokedCount > 0 {
                Picker("Filter users", selection: $filter) {
                    ForEach(UserFilter.allCases, id: \.self) { f in
                        Text(f.rawValue).tag(f)
                    }
                }
                .pickerStyle(.segmented)
            }

            if filteredUsers.isEmpty {
                Text("No users match this filter.")
                    .font(.subheadline)
                    .foregroundStyle(GVColors.muted)
                    .gvCard(padding: 16)
            } else {
                VStack(spacing: 10) {
                    ForEach(filteredUsers) { member in
                        AdminMemberCard(
                            member: member,
                            busy: store.adminMutatingUserId != nil || store.adminInviting,
                            isSavingThisMember: store.adminMutatingUserId == member.id,
                            onUpdateFeatures: { patch in
                                Task { await store.updateUser(member, features: patch) }
                            },
                            onAllowPasswordReset: {
                                pendingReset = member
                            },
                            onCancelPasswordReset: {
                                Task { try? await store.cancelPasswordReset(userId: member.id) }
                            },
                            onToggleApproved: {
                                if member.approved {
                                    pendingRevoke = member
                                } else {
                                    Task { await store.updateUser(member, approved: true) }
                                }
                            },
                            onRequestDelete: {
                                pendingRemoval = member
                            }
                        )
                    }
                }
            }
        }
    }

    private func featureToggleRow(title: String, subtitle: String, isOn: Binding<Bool>) -> some View {
        Toggle(isOn: isOn) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(GVColors.ink)
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(GVColors.muted)
            }
        }
        .disabled(store.adminInviting)
    }

    private func deliveryLabel(_ mode: EmailDeliveryMode) -> String {
        switch mode {
        case .resend: return "Resend email codes"
        case .webhook: return "Webhook email codes"
        case .dev: return "Local email codes"
        case .unconfigured: return "Password sign-in"
        }
    }

    private func formatMinutes(_ ms: Double) -> String {
        let mins = ms / 60_000.0
        if ms > 0 && ms < 60_000 {
            return String(format: "%.1f", mins)
        }
        return formatDecimal(mins, maxFractionDigits: 1)
    }
}

private struct AdminMemberCard: View {
    let member: AdminUserSummary
    let busy: Bool
    let isSavingThisMember: Bool
    let onUpdateFeatures: (EditableUserFeatures) -> Void
    let onAllowPasswordReset: () -> Void
    let onCancelPasswordReset: () -> Void
    let onToggleApproved: () -> Void
    let onRequestDelete: () -> Void

    @State private var expanded = false

    private var connectedSummary: String {
        var active: [String] = []
        if member.providers.schoology { active.append("Schoology") }
        if member.providers.campus { active.append("IC") }
        if member.providers.carmen { active.append("Carmen") }
        return active.isEmpty ? "No grade sources yet" : active.joined(separator: " · ")
    }

    private var lastSeenText: String {
        if isSavingThisMember { return "Saving…" }
        guard let ts = member.lastSeenAt else { return "Never signed in" }
        let d = Date(timeIntervalSince1970: ts / 1000.0)
        return "Active \(d.formatted(date: .abbreviated, time: .shortened))"
    }

    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            VStack(alignment: .leading, spacing: 12) {
                Divider().padding(.top, 4)

                Toggle("Infinite Campus", isOn: Binding(
                    get: { member.features.campus },
                    set: { onUpdateFeatures(EditableUserFeatures(campus: $0)) }
                ))
                .disabled(busy)

                Toggle("Dublin GPA", isOn: Binding(
                    get: { member.features.dublinGpa },
                    set: { onUpdateFeatures(EditableUserFeatures(dublinGpa: $0)) }
                ))
                .disabled(busy)

                Toggle("CarmenCanvas", isOn: Binding(
                    get: { member.features.carmen },
                    set: { onUpdateFeatures(EditableUserFeatures(carmen: $0)) }
                ))
                .disabled(busy)

                Toggle("OSU GPA", isOn: Binding(
                    get: { member.features.osuGpa },
                    set: { onUpdateFeatures(EditableUserFeatures(osuGpa: $0)) }
                ))
                .disabled(busy)

                Divider()

                if member.role == .owner {
                    Text("Owner access is locked to this Cloudflare deployment’s OWNER_EMAIL and ADMIN_ENABLED secrets.")
                        .font(.caption)
                        .foregroundStyle(GVColors.muted)
                } else {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(
                            member.approved
                                ? "Revoking signs them out immediately. Their vault stays intact if restored."
                                : "Restoring lets this email sign in again."
                        )
                        .font(.caption)
                        .foregroundStyle(GVColors.muted)

                        if member.approved {
                            if member.passwordResetAllowed == true {
                                VStack(alignment: .leading, spacing: 8) {
                                    HStack(spacing: 8) {
                                        Image(systemName: "key.fill")
                                            .font(.caption)
                                            .foregroundStyle(GVColors.warning)
                                            .accessibilityHidden(true)
                                        Text(resetActiveCopy)
                                            .font(.caption)
                                            .foregroundStyle(GVColors.muted)
                                    }
                                    .padding(10)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(GVColors.warningBackground, in: RoundedRectangle(cornerRadius: 8, style: .continuous))

                                    Button(action: onCancelPasswordReset) {
                                        Label("Cancel reset", systemImage: "xmark")
                                            .font(.subheadline.weight(.medium))
                                            .frame(maxWidth: .infinity)
                                    }
                                    .buttonStyle(.bordered)
                                    .disabled(busy)
                                }
                            } else if member.hasPassword == true {
                                Button(action: onAllowPasswordReset) {
                                    Label("Allow password reset", systemImage: "key")
                                        .font(.subheadline.weight(.semibold))
                                        .frame(maxWidth: .infinity)
                                }
                                .buttonStyle(.bordered)
                                .disabled(busy)
                            }
                        }

                        HStack(spacing: 10) {
                            Button(action: onToggleApproved) {
                                Label(
                                    member.approved ? "Revoke access" : "Restore access",
                                    systemImage: member.approved ? "person.fill.xmark" : "arrow.uturn.backward"
                                )
                                .font(.subheadline.weight(.medium))
                                .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.bordered)
                            .disabled(busy)

                            Button(role: .destructive, action: onRequestDelete) {
                                Label("Remove", systemImage: "trash")
                                    .font(.subheadline.weight(.medium))
                                    .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.bordered)
                            .disabled(busy)
                        }
                    }
                }
            }
            .font(.subheadline)
            .tint(GVColors.accentBlue)
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                Text(member.email)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(GVColors.ink)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)

                HStack(spacing: 6) {
                    if member.role == .owner {
                        badge("Owner", foreground: GVColors.accentBlue, background: GVColors.accentBlueBackground)
                    }
                    if member.approved {
                        if member.passwordResetAllowed == true {
                            badge("Reset allowed", foreground: GVColors.warning, background: GVColors.warningBackground)
                        } else if member.hasPassword == true {
                            badge("Account ready", foreground: GVColors.gradeText, background: GVColors.gradeBackground)
                        } else {
                            badge("Waiting for password", foreground: GVColors.accentBlue, background: GVColors.accentBlueBackground)
                        }
                    } else {
                        badge("Revoked", foreground: GVColors.danger, background: GVColors.dangerBackground)
                    }
                    Spacer(minLength: 0)
                }

                HStack {
                    Text(connectedSummary)
                        .font(.caption)
                        .foregroundStyle(GVColors.muted)
                    Spacer()
                    Text(lastSeenText)
                        .font(.caption2)
                        .foregroundStyle(GVColors.muted)
                }
            }
            .padding(.vertical, 2)
        }
        .gvCard(padding: 14)
    }

    private var resetActiveCopy: String {
        if let expiresAt = member.passwordResetExpiresAt {
            let date = Date(timeIntervalSince1970: expiresAt / 1000.0)
            return "Password reset enabled until \(date.formatted(date: .abbreviated, time: .shortened))."
        }
        return "Password reset is enabled. They’ll choose a new password when they sign in."
    }

    private func badge(_ text: String, foreground: Color, background: Color) -> some View {
        Text(text)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(foreground)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(background, in: Capsule())
            .fixedSize(horizontal: true, vertical: false)
    }
}
