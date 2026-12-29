import SwiftUI
import GradeCore

struct GpaOverviewSheet: View {
    @Bindable var store: GradeViewerStore
    let policy: GpaPolicy
    @Environment(\.dismiss) private var dismiss

    @State private var selectedTermID: String = ""
    @State private var projectedGrades: [String: String] = [:]
    @State private var isEditing = false

    private var isOsu: Bool { policy == .osu }
    private var letters: [String] { isOsu ? osuLetters : gpaLetters }
    private var settings: GpaSettings? { isOsu ? store.saved.carmenGpa : store.saved.gpa }
    private var terms: [GpaSemester] { gpaSemesters(store.workspace) }

    private var activeTerm: GpaSemester? {
        terms.first(where: { $0.id == selectedTermID }) ?? terms.first
    }

    private var actualResult: GpaEstimate? {
        guard let term = activeTerm, let settings else { return nil }
        return estimateGpa(store.workspace, term: term, settings: settings, policy: policy)
    }

    private var projectedResult: GpaEstimate? {
        guard let term = activeTerm, let settings, !projectedGrades.isEmpty else { return nil }
        return estimateGpa(
            store.workspace,
            term: term,
            settings: settings,
            projectedGrades: projectedGrades,
            policy: policy
        )
    }

    var body: some View {
        NavigationStack {
            Group {
                if isEditing, let term = activeTerm, let settings {
                    GpaEditCoursesView(
                        store: store,
                        policy: policy,
                        term: term,
                        initialSettings: settings
                    ) {
                        isEditing = false
                    }
                } else {
                    overviewContent
                }
            }
            .background(GVColors.background.ignoresSafeArea())
            .navigationTitle(isEditing ? "Edit Courses" : (isOsu ? "Ohio State GPA" : "Semester GPA"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    if !isEditing {
                        Button("Done") { dismiss() }
                    }
                }
            }
        }
    }

    private var overviewContent: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if settings == nil {
                    setupCard
                } else if let term = activeTerm, let actual = actualResult {
                    let shown = projectedResult ?? actual

                    if terms.count > 1 {
                        Picker("Semester", selection: Binding(
                            get: { term.id },
                            set: { newID in
                                selectedTermID = newID
                                projectedGrades = [:]
                            }
                        )) {
                            ForEach(terms) { t in
                                Text(semesterLabel(t.course)).tag(t.id)
                            }
                        }
                        .pickerStyle(.segmented)
                    }

                    statsCard(shown: shown, actual: actual)

                    if !projectedGrades.isEmpty {
                        HStack {
                            Label("What-If GPA active", systemImage: "sparkles")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(GVColors.accentBlue)
                            Spacer()
                            Button("Reset") {
                                projectedGrades = [:]
                            }
                            .font(.caption.weight(.bold))
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(GVColors.accentBlueBackground, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }

                    HStack {
                        Text("Courses (\(shown.rows.count))")
                            .font(.headline)
                            .foregroundStyle(GVColors.ink)
                        Spacer()
                        Button {
                            isEditing = true
                        } label: {
                            Label("Edit courses", systemImage: "slider.horizontal.3")
                                .font(.subheadline.weight(.semibold))
                        }
                    }

                    VStack(spacing: 0) {
                        ForEach(Array(shown.rows.enumerated()), id: \.element.key) { idx, row in
                            gpaCourseRow(row)
                            if idx < shown.rows.count - 1 {
                                Divider().padding(.leading, 14)
                            }
                        }
                    }
                    .background(GVColors.surface, in: RoundedRectangle(cornerRadius: GVSpacing.cardRadius, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: GVSpacing.cardRadius, style: .continuous)
                            .strokeBorder(GVColors.line, lineWidth: 1)
                    )

                    Text(
                        isOsu
                            ? "Estimates use the Ohio State 4.0 letter-point scale. Official transcript GPA may differ."
                            : "Estimates use the Dublin City Schools GPA scale (+0.5 Honors, +1.0 AP/IB/CCP for C- or higher). Official transcript GPA may differ."
                    )
                    .font(.caption)
                    .foregroundStyle(GVColors.muted)
                } else {
                    Text("No semester grades are available yet.")
                        .font(.subheadline)
                        .foregroundStyle(GVColors.muted)
                        .gvCard(padding: 18)
                }
            }
            .padding(16)
        }
    }

    private var setupCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(
                isOsu
                    ? "Estimate your semester GPA using Ohio State letter points. Enter semester credits and any missing letters to refine your estimate."
                    : "Estimate your weighted and unweighted semester GPA using the Dublin City Schools scale."
            )
            .font(.subheadline)
            .foregroundStyle(GVColors.muted)

            Button {
                store.enableGpa(policy: policy)
            } label: {
                Text(isOsu ? "Use Ohio State GPA scale" : "Use Dublin GPA scale")
                    .font(.headline)
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
            }
            .buttonStyle(.borderedProminent)
            .tint(GVColors.accentBlueFill)
        }
        .gvCard(padding: 18)
    }

    private func statsCard(shown: GpaEstimate, actual: GpaEstimate) -> some View {
        HStack(spacing: 12) {
            if !isOsu {
                statTile(
                    label: "Weighted",
                    value: shown.weighted,
                    actual: actual.weighted,
                    accent: GVColors.gradeText
                )
            }
            statTile(
                label: isOsu ? "OSU GPA" : "Unweighted",
                value: shown.unweighted,
                actual: actual.unweighted,
                accent: GVColors.ink
            )
        }
    }

    private func statTile(label: String, value: Double?, actual: Double?, accent: Color) -> some View {
        let delta: Double? = {
            guard !projectedGrades.isEmpty, let v = value, let a = actual else { return nil }
            let d = (v - a)
            return abs(d) >= 0.005 ? d : nil
        }()

        return VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .font(.caption.weight(.semibold))
                .foregroundStyle(GVColors.muted)

            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(value.map { String(format: "%.2f", $0) } ?? "—")
                    .font(.title.weight(.bold).monospacedDigit())
                    .foregroundStyle(delta != nil ? GVColors.accentBlue : accent)

                if let delta {
                    Text(String(format: "%+.2f", delta))
                        .font(.caption.weight(.bold).monospacedDigit())
                        .foregroundStyle(GVColors.accentBlue)
                }
            }

            if delta != nil, let actual {
                Text("Actual \(String(format: "%.2f", actual))")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(GVColors.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .gvCard(padding: 14)
    }

    private func gpaCourseRow(_ row: GpaRow) -> some View {
        let level = row.override?.level ?? row.suggested
        let currentProjection = projectedGrades[row.key]
        return HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(row.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(row.reason != nil ? GVColors.muted : GVColors.ink)

                HStack(spacing: 6) {
                    if !isOsu {
                        Text(level.displayName)
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(GVColors.muted)
                    }
                    if let pct = row.percent {
                        Text(percentText(pct, digits: 1))
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(GVColors.muted)
                    }
                    if let reason = row.reason {
                        Text(reason)
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(GVColors.warning)
                    } else if let pts = isOsu ? row.points : row.weightedPoints {
                        Text(String(format: "%.2f pts", pts))
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(GVColors.gradeText)
                    }
                }
            }

            Spacer()

            if row.canProject {
                Menu {
                    Button("Actual (\(row.grade ?? "—"))") {
                        projectedGrades.removeValue(forKey: row.key)
                    }
                    Divider()
                    ForEach(letters, id: \.self) { letter in
                        Button(letter) {
                            projectedGrades[row.key] = letter
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(currentProjection ?? row.grade ?? "—")
                            .font(.subheadline.weight(.bold).monospacedDigit())
                        Image(systemName: "chevron.up.chevron.down")
                            .font(.caption2)
                    }
                    .foregroundStyle(currentProjection != nil ? GVColors.accentBlue : GVColors.ink)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(
                        currentProjection != nil ? GVColors.accentBlueBackground : GVColors.surfaceSubtle,
                        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                    )
                }
                .accessibilityLabel("\(row.title), grade \(currentProjection ?? row.grade ?? "none")")
                .accessibilityHint("Choose a projected What-If letter grade")
            } else {
                Text(row.grade ?? "—")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(GVColors.muted)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
    }

    private func semesterLabel(_ course: SourceCourse) -> String {
        if isOsu { return course.term.name }
        let d = descriptor(course)
        return d.ordinal.map { "Semester \($0)" } ?? "Semester"
    }
}

private struct GpaEditCoursesView: View {
    @Bindable var store: GradeViewerStore
    let policy: GpaPolicy
    let term: GpaSemester
    let initialSettings: GpaSettings
    let onDone: () -> Void

    @State private var weighting: GpaWeighting
    @State private var overrides: [String: GpaCourseSettings]
    @State private var creditDrafts: [String: String]

    private var isOsu: Bool { policy == .osu }

    private var rows: [GpaRow] {
        estimateGpa(
            store.workspace,
            term: term,
            settings: GpaSettings(weighting: weighting, courses: overrides),
            policy: policy
        ).rows
    }

    init(
        store: GradeViewerStore,
        policy: GpaPolicy,
        term: GpaSemester,
        initialSettings: GpaSettings,
        onDone: @escaping () -> Void
    ) {
        self.store = store
        self.policy = policy
        self.term = term
        self.initialSettings = initialSettings
        self.onDone = onDone
        _weighting = State(initialValue: initialSettings.weighting)
        _overrides = State(initialValue: initialSettings.courses)
        var drafts: [String: String] = [:]
        for (key, entry) in initialSettings.courses {
            if let credits = entry.credits {
                drafts[key] = formatDecimal(credits, maxFractionDigits: 3)
            }
        }
        _creditDrafts = State(initialValue: drafts)
    }

    private var hasInvalidCreditDraft: Bool {
        guard weighting == .credits else { return false }
        for row in rows {
            if overrides[row.key]?.excluded == true { continue }
            let trimmed = (creditDrafts[row.key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty && !validSemesterCredits(scoreInput(trimmed)) {
                return true
            }
        }
        return false
    }

    var body: some View {
        Form {
            Section {
                Toggle("Weight by semester credits", isOn: Binding(
                    get: { weighting == .credits },
                    set: { weighting = $0 ? .credits : .equal }
                ))
            }

            ForEach(rows, id: \.key) { row in
                Section(row.title) {
                    let current = overrides[row.key] ?? GpaCourseSettings()
                    let excluded = current.excluded == true

                    Toggle("Exclude from GPA", isOn: Binding(
                        get: { excluded },
                        set: { value in updateCourse(row.key) { $0.excluded = value ? true : nil } }
                    ))

                    if !isOsu && !excluded {
                        Picker("Course level", selection: Binding(
                            get: { current.level },
                            set: { level in updateCourse(row.key) { $0.level = level } }
                        )) {
                            Text("Auto · \(row.suggested.displayName)").tag(Optional<CourseLevel>.none)
                            ForEach(CourseLevel.allCases, id: \.self) { lvl in
                                Text(lvl.displayName).tag(Optional(lvl))
                            }
                        }
                    }

                    if isOsu && !excluded {
                        Picker("Letter grade override", selection: Binding(
                            get: { current.letter ?? "" },
                            set: { value in updateCourse(row.key) { $0.letter = value.isEmpty ? nil : value } }
                        )) {
                            Text("Use Carmen letter").tag("")
                            ForEach(osuLetters, id: \.self) { letter in
                                Text(letter).tag(letter)
                            }
                        }
                    }

                    if weighting == .credits && !excluded {
                        let draftBinding = Binding<String>(
                            get: { creditDrafts[row.key] ?? "" },
                            set: { text in
                                creditDrafts[row.key] = text
                                let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                                if trimmed.isEmpty {
                                    updateCourse(row.key) { $0.credits = nil }
                                } else {
                                    let parsed = scoreInput(trimmed)
                                    if validSemesterCredits(parsed) {
                                        updateCourse(row.key) { $0.credits = parsed }
                                    }
                                }
                            }
                        )
                        VStack(alignment: .trailing, spacing: 4) {
                            HStack {
                                Text("Semester credits")
                                Spacer()
                                TextField("e.g. 0.5", text: draftBinding)
                                    .keyboardType(.decimalPad)
                                    .multilineTextAlignment(.trailing)
                                    .monospacedDigit()
                            }
                            let trimmed = (creditDrafts[row.key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                            if !trimmed.isEmpty, !trimmed.hasSuffix("."), !validSemesterCredits(scoreInput(trimmed)) {
                                Text("Enter a valid credit value between 0.01 and 100.")
                                    .font(.caption)
                                    .foregroundStyle(GVColors.warning)
                            }
                        }
                    }
                }
            }

            Section {
                Button(role: .destructive) {
                    store.disableGpa(policy: policy)
                    onDone()
                } label: {
                    Label(
                        isOsu ? "Turn off Ohio State GPA estimate" : "Turn off Dublin GPA estimate",
                        systemImage: "xmark.circle"
                    )
                }
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("Cancel", action: onDone)
            }
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") {
                    guard !hasInvalidCreditDraft else { return }
                    store.updateGpaSettings(policy: policy) { settings in
                        settings.weighting = weighting
                        settings.courses = overrides
                    }
                    onDone()
                }
                .fontWeight(.semibold)
                .disabled(hasInvalidCreditDraft)
            }
        }
    }

    private func updateCourse(_ key: String, _ mutate: (inout GpaCourseSettings) -> Void) {
        var entry = overrides[key] ?? GpaCourseSettings()
        mutate(&entry)
        if entry.level == nil && entry.credits == nil && entry.excluded != true && entry.letter == nil {
            overrides.removeValue(forKey: key)
        } else {
            overrides[key] = entry
        }
    }
}
