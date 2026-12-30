import SwiftUI
import UniformTypeIdentifiers
import GradeCore

struct OnboardingFlowView: View {
    @Bindable var store: GradeViewerStore

    enum Step {
        case schoology
        case classesAndGpa
        case appearance
        case portals

        var title: String {
            switch self {
            case .schoology: return "Connect Schoology"
            case .classesAndGpa: return "Classes & GPA"
            case .appearance: return "Appearance"
            case .portals: return "Optional Portals"
            }
        }
    }

    private enum Field: Hashable { case key, secret }

    @State private var step: Step = .schoology
    @State private var schoologyKey = ""
    @State private var schoologySecret = ""
    @State private var schoologyError: String?
    @State private var showSafariKeys = false
    @State private var showImportSheet = false
    @State private var activePortalSheet: PortalProvider?
    @FocusState private var focusedField: Field?

    private var hasOptionalPortals: Bool {
        store.features.campus || store.features.carmen
    }

    private var availableSteps: [Step] {
        var steps: [Step] = []
        if store.features.schoology {
            steps.append(.schoology)
            steps.append(.classesAndGpa)
        }
        steps.append(.appearance)
        if hasOptionalPortals {
            steps.append(.portals)
        }
        return steps
    }

    private var currentStep: Step {
        availableSteps.contains(step) ? step : (availableSteps.first ?? .appearance)
    }

    private var currentStepIndex: Int {
        availableSteps.firstIndex(of: currentStep) ?? 0
    }

    private var totalSteps: Int {
        availableSteps.count
    }

    private var previousStep: Step? {
        let idx = currentStepIndex
        return idx > 0 ? availableSteps[idx - 1] : nil
    }

    private var nextStep: Step? {
        let idx = currentStepIndex
        return idx + 1 < availableSteps.count ? availableSteps[idx + 1] : nil
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                stepProgressHeader

                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        switch currentStep {
                        case .schoology:
                            schoologyStepView
                        case .classesAndGpa:
                            classesAndGpaStepView
                        case .appearance:
                            appearanceStepView
                        case .portals:
                            portalsStepView
                        }
                    }
                    .padding(20)
                    .frame(maxWidth: 540)
                    .frame(maxWidth: .infinity)
                }
                .scrollDismissesKeyboard(.interactively)
            }
            .background(GVColors.background.ignoresSafeArea())
            .navigationTitle(currentStep.title)
            .navigationBarTitleDisplayMode(.large)
            .onAppear {
                if !availableSteps.contains(step), let first = availableSteps.first {
                    step = first
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Skip") {
                        store.completeOnboarding()
                    }
                    .foregroundStyle(GVColors.muted)
                }
            }
            .sheet(isPresented: $showSafariKeys) {
                if let url = URL(string: "https://dublin.schoology.com/api") {
                    SafariLinkSheet(url: url)
                        .ignoresSafeArea()
                }
            }
            .sheet(isPresented: $showImportSheet) {
                BackupImportSheet(store: store) {
                    showImportSheet = false
                    store.completeOnboarding()
                }
            }
            .sheet(item: $activePortalSheet) { provider in
                PortalLiveSignInContainer(store: store, provider: provider) {
                    activePortalSheet = nil
                }
            }
        }
    }

    private var stepProgressHeader: some View {
        VStack(spacing: 8) {
            HStack(spacing: 6) {
                ForEach(0..<totalSteps, id: \.self) { index in
                    Capsule()
                        .fill(index <= currentStepIndex ? GVColors.accentBlue : GVColors.lineStrong)
                        .frame(height: 4)
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .padding(.bottom, 10)
            .accessibilityLabel("Step \(currentStepIndex + 1) of \(totalSteps)")
        }
        .background(GVColors.background)
    }

    // MARK: - Step 1: Schoology & Optional .gvpack Import

    private var schoologyStepView: some View {
        VStack(alignment: .leading, spacing: 18) {
            if store.hasAnySchoologyConnection {
                GVNoticeBanner(tone: .success, message: "Schoology is connected and your courses are ready.")

                Button {
                    withGradeViewerAnimation {
                        if let next = nextStep {
                            step = next
                        } else {
                            store.completeOnboarding()
                        }
                    }
                } label: {
                    Text(nextStep == .classesAndGpa ? "Continue to Classes & GPA" : "Continue")
                        .font(.headline)
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .tint(GVColors.accentBlueFill)
            } else {
                VStack(alignment: .leading, spacing: 14) {
                    Button {
                        showSafariKeys = true
                    } label: {
                        Label("Get my Schoology API keys", systemImage: "safari")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 4)
                    }
                    .buttonStyle(.bordered)

                    Text("Sign in with your Dublin Google account. Generate a key if needed, then paste the key and secret below.")
                        .font(.footnote)
                        .foregroundStyle(GVColors.muted)

                    DisclosureGroup("Not at Dublin?") {
                        Text("Sign in to your school’s Schoology site. Replace everything after the domain with /api.")
                            .font(.footnote)
                            .foregroundStyle(GVColors.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.top, 4)
                    }
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(GVColors.muted)

                    VStack(alignment: .leading, spacing: 6) {
                        Text("Schoology API key")
                            .font(.subheadline.weight(.medium))
                        SecureField("Paste API key", text: $schoologyKey)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($focusedField, equals: .key)
                            .submitLabel(.next)
                            .onSubmit { focusedField = .secret }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 10)
                            .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        Text("Schoology API secret")
                            .font(.subheadline.weight(.medium))
                        SecureField("Paste API secret", text: $schoologySecret)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($focusedField, equals: .secret)
                            .submitLabel(.go)
                            .onSubmit { connectSchoology() }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 10)
                            .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }

                    if let schoologyError {
                        GVNoticeBanner(tone: .error, message: schoologyError)
                    }

                    Button {
                        connectSchoology()
                    } label: {
                        HStack(spacing: 8) {
                            if store.schoologyConnecting {
                                ProgressView().tint(.white).controlSize(.small)
                            }
                            Text(store.schoologyConnecting ? "Verifying grades…" : "Connect Schoology")
                                .font(.headline)
                        }
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(GVColors.accentBlueFill)
                    .disabled(store.schoologyConnecting || schoologyKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || schoologySecret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                .gvCard(padding: 18)

                VStack(alignment: .leading, spacing: 10) {
                    Text("Migrating from personal GradeViewer?")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(GVColors.ink)
                    Text("Import an encrypted .gvpack backup to restore your courses, grade history, What-If edits, and keys in one step.")
                        .font(.footnote)
                        .foregroundStyle(GVColors.muted)

                    Button {
                        showImportSheet = true
                    } label: {
                        Label("Import .gvpack backup", systemImage: "square.and.arrow.down")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 4)
                    }
                    .buttonStyle(.bordered)
                }
                .gvCard(padding: 18)
            }
        }
    }

    // MARK: - Step 2: Visible Classes & Dublin GPA

    private var classesAndGpaStepView: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("Choose which Schoology classes appear in Grades. Hidden classes stay out of GPA estimates.")
                .font(.subheadline)
                .foregroundStyle(GVColors.muted)

            if store.features.dublinGpa {
                VStack(alignment: .leading, spacing: 12) {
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
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Use Dublin GPA scale")
                                .font(.headline)
                            Text("Weighted & unweighted semester GPA estimate")
                                .font(.caption)
                                .foregroundStyle(GVColors.muted)
                        }
                    }

                    if store.saved.gpa != nil {
                        Divider()
                        Toggle(isOn: Binding(
                            get: { store.saved.gpa?.weighting == .credits },
                            set: { byCredits in
                                store.updateGpaSettings(policy: .dublin) {
                                    $0.weighting = byCredits ? .credits : .equal
                                }
                            }
                        )) {
                            Text("Weight by semester credits")
                                .font(.subheadline)
                        }
                    }
                }
                .gvCard(padding: 16)
            }

            if let visError = store.visibilityError {
                GVNoticeBanner(tone: .error, message: visError)
            }

            if store.schoologyRoster.isEmpty {
                Text("No Schoology classes loaded yet. You can adjust classes anytime in Settings.")
                    .font(.subheadline)
                    .foregroundStyle(GVColors.muted)
                    .gvCard(padding: 16)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(store.schoologyRoster.enumerated()), id: \.element.sectionKey) { idx, entry in
                        let visible = !store.hiddenSchoologyIDs.contains(entry.sectionKey)
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(entry.course.title)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(GVColors.ink)
                                if store.features.dublinGpa && store.saved.gpa != nil {
                                    Text("Suggested: \(suggestLevel(entry.course.title).displayName)")
                                        .font(.caption)
                                        .foregroundStyle(GVColors.muted)
                                }
                            }
                            Spacer()
                            Toggle("Show \(entry.course.title)", isOn: Binding(
                                get: { visible },
                                set: { show in
                                    Task { await store.setCourseHidden(entry.course, hidden: !show) }
                                }
                            ))
                            .labelsHidden()
                            .disabled(store.visibilitySaving)
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 12)

                        if idx < store.schoologyRoster.count - 1 {
                            Divider().padding(.leading, 16)
                        }
                    }
                }
                .background(GVColors.surface, in: RoundedRectangle(cornerRadius: GVSpacing.cardRadius, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: GVSpacing.cardRadius, style: .continuous)
                        .strokeBorder(GVColors.line, lineWidth: 1)
                )
            }

            HStack(spacing: 12) {
                if let back = previousStep {
                    Button("Back") {
                        withGradeViewerAnimation { step = back }
                    }
                    .buttonStyle(.bordered)
                }

                Button {
                    if let next = nextStep {
                        withGradeViewerAnimation { step = next }
                    } else {
                        store.completeOnboarding()
                    }
                } label: {
                    Text(nextStep != nil ? "Continue" : "Open My Grades")
                        .font(.headline)
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .tint(GVColors.accentBlueFill)
            }
        }
    }

    // MARK: - Step 3: Appearance

    private var appearanceStepView: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("Pick how GradeViewer looks on this device. You can change these anytime in Settings.")
                .font(.subheadline)
                .foregroundStyle(GVColors.muted)

            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Theme")
                        .font(.subheadline.weight(.semibold))
                    Picker("Theme", selection: Binding(
                        get: { store.appearance.theme },
                        set: { value in store.updateAppearance { $0.theme = value } }
                    )) {
                        ForEach(AppTheme.allCases, id: \.self) { theme in
                            Text(theme.displayLabel).tag(theme)
                        }
                    }
                    .pickerStyle(.segmented)
                }

                Divider()

                VStack(alignment: .leading, spacing: 8) {
                    Text("Grade order")
                        .font(.subheadline.weight(.semibold))
                    Picker("Grade order", selection: Binding(
                        get: { store.appearance.gradeOrder },
                        set: { value in store.updateAppearance { $0.gradeOrder = value } }
                    )) {
                        ForEach(GradeOrder.allCases, id: \.self) { order in
                            Text(order.displayLabel).tag(order)
                        }
                    }
                    .pickerStyle(.segmented)
                }

                HStack {
                    Text("Preview")
                        .font(.subheadline)
                        .foregroundStyle(GVColors.muted)
                    Spacer()
                    GVGradePill(
                        percent: 94.25,
                        letter: nil,
                        order: store.appearance.gradeOrder,
                        dublinDerivedLetter: store.features.dublinGpa ? dublinGrade(94.25)?.letter : nil
                    )
                }
                .padding(.top, 4)
            }
            .gvCard(padding: 18)

            HStack(spacing: 12) {
                if let back = previousStep {
                    Button("Back") {
                        withGradeViewerAnimation { step = back }
                    }
                    .buttonStyle(.bordered)
                }

                Button {
                    if let next = nextStep {
                        withGradeViewerAnimation { step = next }
                    } else {
                        store.completeOnboarding()
                    }
                } label: {
                    Text(nextStep != nil ? "Continue" : "Open My Grades")
                        .font(.headline)
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .tint(GVColors.accentBlueFill)
            }
        }
    }

    // MARK: - Step 4: Optional Portals

    private var portalsStepView: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("Add classes that live outside Schoology. You can also connect or disconnect these later in Settings.")
                .font(.subheadline)
                .foregroundStyle(GVColors.muted)

            if store.features.campus {
                portalCard(
                    provider: .campus,
                    title: "Infinite Campus",
                    subtitle: "Import selected district classes and keep sessions active automatically.",
                    status: store.status?.portals?.campus,
                    disabled: !store.hasAnySchoologyConnection
                )
            }

            if store.features.carmen {
                portalCard(
                    provider: .carmen,
                    title: "CarmenCanvas",
                    subtitle: "Experimental Ohio State Canvas integration.",
                    status: store.status?.portals?.carmen,
                    disabled: false
                )
            }

            HStack(spacing: 12) {
                if let back = previousStep {
                    Button("Back") {
                        withGradeViewerAnimation { step = back }
                    }
                    .buttonStyle(.bordered)
                }

                Button {
                    store.completeOnboarding()
                } label: {
                    Text("Open My Grades")
                        .font(.headline)
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .tint(GVColors.accentBlueFill)
            }
        }
    }

    private func portalCard(
        provider: PortalProvider,
        title: String,
        subtitle: String,
        status: PortalStatus?,
        disabled: Bool
    ) -> some View {
        let health = portalHealth(status: status, provider: provider)
        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(GVColors.ink)
                Spacer()
                HStack(spacing: 6) {
                    Circle()
                        .fill(health.tone.color)
                        .frame(width: 8, height: 8)
                    Text(health.label)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(health.tone.color)
                }
            }

            Text(disabled ? "Connect Schoology first to add Infinite Campus classes." : subtitle)
                .font(.footnote)
                .foregroundStyle(GVColors.muted)

            if let feedback = store.portalFeedback[provider] {
                GVNoticeBanner(tone: feedback.tone == .offline ? .offline : .error, message: feedback.message)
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
                HStack(spacing: 8) {
                    if store.portalBusy == provider {
                        ProgressView().controlSize(.small)
                    }
                    Text(status?.connected == true ? "Reconnect \(title)" : "Connect \(title)")
                        .font(.subheadline.weight(.semibold))
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 4)
            }
            .buttonStyle(.bordered)
            .disabled(disabled || store.portalBusy != nil)
        }
        .gvCard(padding: 16)
    }

    private func connectSchoology() {
        schoologyError = nil
        Task {
            do {
                try await store.connectSchoology(key: schoologyKey, secret: schoologySecret)
                schoologyKey = ""
                schoologySecret = ""
                withGradeViewerAnimation {
                    if let next = nextStep {
                        step = next
                    } else {
                        store.completeOnboarding()
                    }
                }
            } catch {
                schoologyError = errorMessage(error)
            }
        }
    }
}

extension CourseLevel {
    var displayName: String {
        switch self {
        case .regular: return "Regular"
        case .honors: return "Honors"
        case .advanced: return "AP / IB / CCP"
        }
    }
}

struct BackupImportSheet: View {
    @Bindable var store: GradeViewerStore
    var doneLabel: String = "Open My Grades"
    let onDone: () -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var showFileImporter = false
    @State private var selectedFileName: String?
    @State private var selectedFileSize: Int?
    @State private var rawBackupText: String?
    @State private var passphrase = ""
    @State private var importing = false
    @State private var error: String?
    @State private var summaryRows: [ImportSummaryRow]?

    private static let gvpackTypes: [UTType] = {
        var types: [UTType] = [.json, .plainText, .data]
        if let custom = UTType(filenameExtension: "gvpack") {
            types.insert(custom, at: 0)
        }
        return types
    }()

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let summaryRows {
                        VStack(alignment: .leading, spacing: 12) {
                            ForEach(summaryRows) { row in
                                HStack(alignment: .top, spacing: 10) {
                                    Image(systemName: row.tone == .warn ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
                                        .foregroundStyle(row.tone == .warn ? GVColors.warning : GVColors.gradeText)
                                    Text(row.text)
                                        .font(.subheadline)
                                        .foregroundStyle(GVColors.ink)
                                }
                            }
                        }
                        .gvCard(padding: 18)

                        Text("Your original personal GradeViewer stays untouched. Once everything looks right, you can remove the exported .gvpack file from Files.")
                            .font(.footnote)
                            .foregroundStyle(GVColors.muted)

                        Button {
                            onDone()
                        } label: {
                            Text(doneLabel)
                                .font(.headline)
                                .foregroundStyle(.white)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 6)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(GVColors.accentBlueFill)
                    } else {
                        Text("Import an encrypted .gvpack backup exported from GradeViewer. Grades, history, and What-If edits stay private on this iPhone; only provider connections sync to your vault.")
                            .font(.subheadline)
                            .foregroundStyle(GVColors.muted)

                        VStack(alignment: .leading, spacing: 12) {
                            Button {
                                showFileImporter = true
                            } label: {
                                Label(selectedFileName ?? "Choose .gvpack backup file", systemImage: "doc.badge.plus")
                                    .font(.subheadline.weight(.semibold))
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 6)
                            }
                            .buttonStyle(.bordered)
                            .disabled(importing)

                            if let size = selectedFileSize {
                                Text("\(ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file)) selected")
                                    .font(.caption)
                                    .foregroundStyle(GVColors.muted)
                            }

                            VStack(alignment: .leading, spacing: 6) {
                                Text("Backup password")
                                    .font(.subheadline.weight(.medium))
                                SecureField("Password used when exporting", text: $passphrase)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                                    .submitLabel(.go)
                                    .onSubmit { runImport() }
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 10)
                                    .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                    .disabled(importing)
                            }

                            if let error {
                                GVNoticeBanner(tone: .error, message: error)
                            }

                            Button {
                                runImport()
                            } label: {
                                HStack(spacing: 8) {
                                    if importing { ProgressView().tint(.white).controlSize(.small) }
                                    Text(importing ? "Decrypting & importing…" : "Import grades & settings")
                                        .font(.headline)
                                }
                                .foregroundStyle(.white)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 6)
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(GVColors.accentBlueFill)
                            .disabled(importing || rawBackupText == nil || passphrase.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        }
                        .gvCard(padding: 18)
                    }
                }
                .padding(20)
            }
            .scrollDismissesKeyboard(.interactively)
            .interactiveDismissDisabled(summaryRows != nil || importing)
            .background(GVColors.background.ignoresSafeArea())
            .navigationTitle("Import Backup")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if summaryRows == nil {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { dismiss() }
                            .disabled(importing)
                    }
                }
            }
            .fileImporter(
                isPresented: $showFileImporter,
                allowedContentTypes: Self.gvpackTypes,
                allowsMultipleSelection: false
            ) { result in
                handleFileSelection(result)
            }
        }
    }

    private func handleFileSelection(_ result: Result<[URL], Error>) {
        error = nil
        switch result {
        case .failure:
            error = "Couldn’t open the selected file."
        case .success(let urls):
            guard let url = urls.first else { return }
            let granted = url.startAccessingSecurityScopedResource()
            defer { if granted { url.stopAccessingSecurityScopedResource() } }
            do {
                let resourceValues = try url.resourceValues(forKeys: [.fileSizeKey])
                if let reportedSize = resourceValues.fileSize, reportedSize > maxBackupBytes {
                    error = errorMessage(MigrationError.backupTooLarge)
                    rawBackupText = nil
                    selectedFileName = nil
                    selectedFileSize = nil
                    return
                }
                let data = try Data(contentsOf: url)
                if data.count > maxBackupBytes {
                    error = errorMessage(MigrationError.backupTooLarge)
                    rawBackupText = nil
                    selectedFileName = nil
                    selectedFileSize = nil
                    return
                }
                guard let text = String(data: data, encoding: .utf8) else {
                    error = errorMessage(MigrationError.invalidBackupFile)
                    return
                }
                rawBackupText = text
                selectedFileName = url.lastPathComponent
                selectedFileSize = data.count
            } catch {
                self.error = "Couldn’t read the selected backup file."
            }
        }
    }

    private func runImport() {
        guard let rawBackupText, !importing else { return }
        importing = true
        error = nil
        Task {
            defer { importing = false }
            do {
                let rows = try await store.importGvpack(rawText: rawBackupText, passphrase: passphrase)
                passphrase = ""
                summaryRows = rows
            } catch {
                self.error = errorMessage(error)
            }
        }
    }
}
