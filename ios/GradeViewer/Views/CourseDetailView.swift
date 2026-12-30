import SwiftUI
import GradeCore

struct CourseDetailView: View {
    @Bindable var store: GradeViewerStore
    let initialCourse: Course

    @State private var selectedPeriodID: String
    @State private var showAddGrade = false
    @State private var showFinalCalc = false
    @State private var editingAssignment: Assignment?
    @State private var collapsedCategories = Set<String>()
    @State private var resetTrigger = 0

    init(store: GradeViewerStore, initialCourse: Course) {
        self.store = store
        self.initialCourse = initialCourse
        _selectedPeriodID = State(initialValue: initialCourse.id)
    }

    private var workspace: [Course] { store.workspace }

    private var periodChoices: [Course] {
        let periods = assignmentPeriods(initialCourse, all: workspace)
        let relatedExams = periods.flatMap { exams($0, all: workspace) }
        var combined = periods
        for exam in relatedExams where !combined.contains(where: { $0.id == exam.id }) {
            combined.append(exam)
        }
        if combined.isEmpty {
            if let live = workspace.first(where: { $0.id == initialCourse.id }) {
                return [live]
            }
            return [initialCourse]
        }
        return combined
    }

    private var activeCourse: Course {
        periodChoices.first(where: { $0.id == selectedPeriodID })
            ?? workspace.first(where: { $0.id == initialCourse.id })
            ?? initialCourse
    }

    private var projection: CourseProjection {
        store.projection(for: activeCourse)
    }

    private var activeScenario: Scenario {
        store.scenario(for: activeCourse.id)
    }

    private var canEditWhatIf: Bool {
        activeCourse.method != .unknown
    }

    private var dublinEnabled: Bool {
        store.features.dublinGpa && store.primaryLms == .schoology
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if periodChoices.count > 1 {
                    periodSwitcher
                }

                gradeHeaderCard
                quickActionBar

                if !canEditWhatIf {
                    GVNoticeBanner(
                        tone: .info,
                        message: "What-If editing is unavailable because this course’s grading rules aren’t recognized."
                    )
                }

                if let problem = projection.periodProblem {
                    GVNoticeBanner(tone: .warning, message: whatIfProblemMessage(problem))
                }

                GradeProgressionChart(course: activeCourse, workspace: workspace)
                assignmentsSection
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 32)
        }
        .background(GVColors.background.ignoresSafeArea())
        .navigationTitle(activeCourse.title)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable {
            await store.refresh(manual: true)
        }
        .sensoryFeedback(.impact(weight: .light), trigger: resetTrigger)
        .sheet(isPresented: $showAddGrade) {
            AddGradeSheet(course: activeCourse) { title, categoryID, earned, possible, multiplier in
                store.addWhatIfAssignment(
                    courseID: activeCourse.id,
                    title: title,
                    categoryID: categoryID,
                    earned: earned,
                    possible: possible,
                    multiplier: multiplier
                )
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showFinalCalc) {
            FinalCalculatorSheet(
                course: projection.base,
                whatIfPercent: projection.overallProjection?.percent ?? projection.periodProjection?.percent
            )
            .presentationDetents([.large])
            .presentationDragIndicator(.visible)
        }
        .sheet(item: $editingAssignment) { assignment in
            EditAssignmentScoreSheet(
                assignment: assignment,
                scenario: activeScenario
            ) { earned, possible in
                store.setWhatIfScore(
                    courseID: activeCourse.id,
                    assignmentID: assignment.id,
                    earned: earned,
                    possible: possible
                )
            } onReset: {
                store.setWhatIfScore(
                    courseID: activeCourse.id,
                    assignmentID: assignment.id,
                    earned: nil,
                    possible: nil
                )
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
    }

    // MARK: - Period Switcher

    private var periodSwitcher: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(periodChoices) { period in
                    let isSelected = period.id == activeCourse.id
                    let label = descriptor(period).label
                    Button {
                        withGradeViewerAnimation(.easeOut(duration: 0.16)) {
                            selectedPeriodID = period.id
                        }
                    } label: {
                        HStack(spacing: 5) {
                            Text(label)
                                .font(.subheadline.weight(.semibold))
                            if let pct = period.grade.percent {
                                Text(percentText(pct, digits: 1))
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(isSelected ? .white : GVColors.muted)
                            }
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .foregroundStyle(isSelected ? .white : GVColors.ink)
                        .background(
                            isSelected ? GVColors.accentBlueFill : GVColors.surface,
                            in: Capsule()
                        )
                        .overlay(
                            Capsule()
                                .strokeBorder(isSelected ? Color.clear : GVColors.line, lineWidth: 1)
                        )
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.vertical, 2)
        }
    }

    // MARK: - Grade Header Card

    private var gradeHeaderCard: some View {
        let baseCourse = projection.base
        let activeDesc = descriptor(activeCourse)
        let baseDesc = descriptor(baseCourse)
        let estimate = estimateQuarter(activeCourse, all: workspace)
        let overallWhatIf = projection.overallProjection
        let periodWhatIf = projection.periodProjection

        return VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(projection.separateSemester ? "\(baseDesc.label) Overall" : "\(activeDesc.label) Grade")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(GVColors.muted)

                    if !activeCourse.teacher.isEmpty {
                        Text(activeCourse.teacher)
                            .font(.caption)
                            .foregroundStyle(GVColors.muted)
                    }

                    if let age = updateAge(date: latestGradeUpdate(activeCourse, all: workspace)) {
                        HStack(spacing: 5) {
                            Circle()
                                .fill(age.fresh ? GVColors.grade : GVColors.lineStrong)
                                .frame(width: 6, height: 6)
                            Text(age.text)
                                .font(.caption.weight(.medium))
                                .foregroundStyle(age.fresh ? GVColors.gradeText : GVColors.muted)
                        }
                        .padding(.top, 2)
                    }
                }

                Spacer()

                VStack(alignment: .trailing, spacing: 6) {
                    let displayPct = overallWhatIf?.percent ?? (!projection.separateSemester ? periodWhatIf?.percent : nil) ?? baseCourse.grade.percent
                    let isSimulated = overallWhatIf != nil || (!projection.separateSemester && periodWhatIf != nil)
                    let displayLetter = isSimulated ? nil : baseCourse.grade.letter

                    GVGradePill(
                        percent: displayPct,
                        letter: displayLetter,
                        order: store.appearance.gradeOrder,
                        isWhatIf: isSimulated,
                        compact: false,
                        dublinDerivedLetter: dublinEnabled && displayLetter == nil ? dublinGrade(displayPct)?.letter : nil
                    )

                    if let delta = (overallWhatIf ?? (!projection.separateSemester ? periodWhatIf : nil))?.delta,
                       abs(delta) >= 0.005 {
                        Text(String(format: "What-If %+.2f%%", delta))
                            .font(.caption.weight(.semibold).monospacedDigit())
                            .foregroundStyle(GVColors.accentBlue)
                    }
                }
            }

            if projection.separateSemester {
                Divider()
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(activeDesc.label) Period")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(GVColors.ink)
                        if let estimate {
                            Text("Estimated from \(estimate.semester) weights\(estimate.blankExam ? " (blank exam omitted)" : "")")
                                .font(.caption)
                                .foregroundStyle(GVColors.muted)
                        }
                    }
                    Spacer()
                    if let pw = periodWhatIf {
                        HStack(spacing: 6) {
                            if let d = pw.delta, abs(d) >= 0.005 {
                                Text(String(format: "%+.2f%%", d))
                                    .font(.caption.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(GVColors.accentBlue)
                            }
                            GVGradePill(
                                percent: pw.percent,
                                letter: nil,
                                order: store.appearance.gradeOrder,
                                isWhatIf: true,
                                compact: true,
                                dublinDerivedLetter: dublinEnabled ? dublinGrade(pw.percent)?.letter : nil
                            )
                        }
                    } else if let estimate {
                        Text("\(percentText(estimate.percent, digits: estimate.digits))*")
                            .font(.subheadline.weight(.bold).monospacedDigit())
                            .foregroundStyle(GVColors.gradeText)
                    } else {
                        GVGradePill(
                            percent: activeCourse.grade.percent,
                            letter: activeCourse.grade.letter,
                            order: store.appearance.gradeOrder,
                            compact: true,
                            dublinDerivedLetter: dublinEnabled && activeCourse.grade.letter == nil ? dublinGrade(activeCourse.grade.percent)?.letter : nil
                        )
                    }
                }
            }

            if projection.hasChanges {
                HStack(spacing: 8) {
                    Image(systemName: "sparkles")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(GVColors.accentBlue)
                    Text("What-If mode active — edits stay private on this iPhone.")
                        .font(.caption)
                        .foregroundStyle(GVColors.accentBlue)
                    Spacer()
                    Button("Reset") {
                        resetTrigger += 1
                        store.resetWhatIf(for: activeCourse)
                    }
                    .font(.caption.weight(.bold))
                    .foregroundStyle(GVColors.accentBlue)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .background(GVColors.accentBlueBackground, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
        }
        .gvCard(padding: 16)
    }

    // MARK: - Quick Action Bar

    private var quickActionBar: some View {
        HStack(spacing: 10) {
            Button {
                showAddGrade = true
            } label: {
                Label("Add Grade", systemImage: "plus.circle.fill")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 10)
            }
            .buttonStyle(.bordered)
            .tint(GVColors.accentBlue)
            .disabled(!canEditWhatIf)

            Button {
                showFinalCalc = true
            } label: {
                Label("Final Calc", systemImage: "function")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 10)
            }
            .buttonStyle(.bordered)
            .tint(GVColors.ink)
        }
    }

    // MARK: - Categories & Assignments

    private var allDisplayAssignments: [Assignment] {
        let removed = Set(activeCourse.removed)
        let real = activeCourse.assignments.filter { !removed.contains($0.id) }
        return activeScenario.added.reversed() + real
    }

    private struct CategoryBucket: Identifiable {
        let id: String
        let title: String
        let weightText: String?
        let dropLowest: Int
        let excluded: Bool
        let average: Double?
        let assignments: [Assignment]
    }

    private var categoryBuckets: [CategoryBucket] {
        let rows = allDisplayAssignments
        let source = calculationSource(activeCourse)
        let effectiveWeights = configuredCategoryWeights(source)

        func sortAssignments(_ list: [Assignment]) -> [Assignment] {
            list.sorted { a, b in
                let aHyp = a.fields["hypothetical"] == "true"
                let bHyp = b.fields["hypothetical"] == "true"
                if aHyp != bHyp { return aHyp }
                let ua = a.updated ?? a.due ?? -.infinity
                let ub = b.updated ?? b.due ?? -.infinity
                if ua != ub { return ub < ua }
                return jsLocaleCompare(a.title, b.title) < 0
            }
        }

        func categoryAverage(for category: GradeCore.Category, items: [Assignment]) -> Double? {
            guard activeCourse.method != .unknown, !category.excluded else { return nil }
            let courseMethod: GradingMethod
            switch category.method {
            case .percent: courseMethod = .percent
            case .points: courseMethod = .points
            }
            let synthetic = SourceCourse(
                id: activeCourse.id,
                title: activeCourse.title,
                term: activeCourse.term,
                categories: [GradeCore.Category(id: category.id, name: category.name, weight: 100, method: category.method, dropLowest: category.dropLowest, excluded: false)],
                assignments: items.filter { $0.fields["hypothetical"] != "true" },
                method: courseMethod
            )
            let localScenario = Scenario(
                scores: activeScenario.scores,
                possiblePoints: activeScenario.possiblePoints,
                ignored: activeScenario.ignored,
                added: items.filter { $0.fields["hypothetical"] == "true" }
            )
            return safelyCalculate(synthetic, localScenario)
        }

        if activeCourse.categories.isEmpty {
            return [
                CategoryBucket(
                    id: "all",
                    title: "Assignments",
                    weightText: nil,
                    dropLowest: 0,
                    excluded: false,
                    average: nil,
                    assignments: sortAssignments(rows)
                )
            ]
        }

        var buckets: [CategoryBucket] = []
        var grouped: [String: [Assignment]] = [:]
        var uncategorized: [Assignment] = []
        let knownCatIDs = Set(activeCourse.categories.map(\.id))

        for item in rows {
            if let cid = item.categoryID, knownCatIDs.contains(cid) {
                grouped[cid, default: []].append(item)
            } else {
                uncategorized.append(item)
            }
        }

        for category in activeCourse.categories {
            let items = sortAssignments(grouped[category.id] ?? [])
            if items.isEmpty { continue }
            let weightText: String?
            if activeCourse.method == .weightedCategories, let w = effectiveWeights.weights[category.id] {
                let pct = effectiveWeights.total > 0 ? (w / effectiveWeights.total) * 100 : w
                weightText = "\(pointsText(pct))%"
            } else if let w = category.weight, w > 0, activeCourse.method == .weightedCategories {
                weightText = "\(pointsText(w))%"
            } else {
                weightText = nil
            }
            buckets.append(CategoryBucket(
                id: category.id,
                title: category.name,
                weightText: weightText,
                dropLowest: category.dropLowest,
                excluded: category.excluded,
                average: categoryAverage(for: category, items: items),
                assignments: items
            ))
        }

        if !uncategorized.isEmpty {
            buckets.append(CategoryBucket(
                id: "uncategorized",
                title: "Other Assignments",
                weightText: nil,
                dropLowest: 0,
                excluded: false,
                average: nil,
                assignments: sortAssignments(uncategorized)
            ))
        }

        return buckets
    }

    private var assignmentsSection: some View {
        VStack(alignment: .leading, spacing: 14) {
            if allDisplayAssignments.isEmpty {
                VStack(spacing: 8) {
                    Text("No assignments in this period yet.")
                        .font(.subheadline)
                        .foregroundStyle(GVColors.muted)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 24)
                .gvCard(padding: 16)
            } else {
                ForEach(categoryBuckets) { bucket in
                    categoryCard(bucket)
                }
            }
        }
    }

    private func categoryCard(_ bucket: CategoryBucket) -> some View {
        let isCollapsed = collapsedCategories.contains(bucket.id)
        return VStack(spacing: 0) {
            Button {
                withGradeViewerAnimation(.easeOut(duration: 0.18)) {
                    if isCollapsed { collapsedCategories.remove(bucket.id) }
                    else { collapsedCategories.insert(bucket.id) }
                }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: isCollapsed ? "chevron.right" : "chevron.down")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(GVColors.muted)
                        .frame(width: 20)
                        .accessibilityHidden(true)

                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(bucket.title)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(GVColors.ink)
                            if let weight = bucket.weightText {
                                Text(weight)
                                    .font(.caption2.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(GVColors.muted)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(GVColors.surfaceSubtle, in: Capsule())
                            }
                            if bucket.dropLowest > 0 {
                                Text("Drop \(bucket.dropLowest)")
                                    .font(.caption2.weight(.medium))
                                    .foregroundStyle(GVColors.muted)
                            }
                            if bucket.excluded {
                                Text("Excluded")
                                    .font(.caption2.weight(.medium))
                                    .foregroundStyle(GVColors.muted)
                            }
                        }
                        Text("\(bucket.assignments.count) \(bucket.assignments.count == 1 ? "item" : "items")")
                            .font(.caption)
                            .foregroundStyle(GVColors.muted)
                    }

                    Spacer()

                    if let avg = bucket.average {
                        Text(percentText(avg, digits: 1))
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .foregroundStyle(GVColors.gradeText)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(isCollapsed ? "Collapsed" : "Expanded")

            if !isCollapsed {
                Divider()
                VStack(spacing: 0) {
                    ForEach(Array(bucket.assignments.enumerated()), id: \.element.id) { index, assignment in
                        assignmentRow(assignment)
                        if index < bucket.assignments.count - 1 {
                            Divider().padding(.leading, 14)
                        }
                    }
                }
            }
        }
        .background(GVColors.surface, in: RoundedRectangle(cornerRadius: GVSpacing.cardRadius, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: GVSpacing.cardRadius, style: .continuous)
                .strokeBorder(GVColors.line, lineWidth: 1)
        )
    }

    private func assignmentRow(_ assignment: Assignment) -> some View {
        let isIgnored = activeScenario.ignored.contains(assignment.id)
        let isHypothetical = assignment.fields["hypothetical"] == "true"
        let editedEarned = activeScenario.scores[assignment.id]
        let editedPossible = activeScenario.possiblePoints?[assignment.id]
        let hasEdit = editedEarned != nil || editedPossible != nil || isHypothetical
        let effectiveEarned = editedEarned ?? assignment.score.earned
        let effectivePossible = editedPossible ?? assignment.score.possible
        let effectivePct: Double? = {
            guard !assignment.score.excused, let e = effectiveEarned, let p = effectivePossible, p > 0 else { return nil }
            return (e / p) * 100
        }()

        return HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(assignment.title)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(isIgnored || assignment.excluded ? GVColors.muted : GVColors.ink)
                        .strikethrough(isIgnored || assignment.excluded)
                        .lineLimit(2)

                    if isHypothetical {
                        Text("What-If")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(GVColors.accentBlue)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(GVColors.accentBlueBackground, in: Capsule())
                    }
                }

                HStack(spacing: 8) {
                    if let due = assignment.due {
                        Text(Date(timeIntervalSince1970: due / 1000.0).formatted(date: .abbreviated, time: .omitted))
                            .font(.caption)
                            .foregroundStyle(GVColors.muted)
                    }
                    if assignment.score.excused {
                        Text("Excused")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(GVColors.muted)
                    } else if assignment.excluded {
                        Text("Not counted")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(GVColors.muted)
                    } else if isIgnored {
                        Text("Dropped (What-If)")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(GVColors.accentBlue)
                    }
                    if assignment.fields["missing"] == "true" {
                        Text("Missing")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(GVColors.danger)
                    } else if assignment.fields["late"] == "true" {
                        Text("Late")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(GVColors.warning)
                    }
                    if assignment.multiplier != 1 {
                        Text("×\(pointsText(assignment.multiplier))")
                            .font(.caption2.weight(.medium).monospacedDigit())
                            .foregroundStyle(GVColors.muted)
                    }
                }
            }

            Spacer(minLength: 6)

            Button {
                if canEditWhatIf {
                    editingAssignment = assignment
                }
            } label: {
                VStack(alignment: .trailing, spacing: 1) {
                    if let e = effectiveEarned, let p = effectivePossible {
                        Text("\(pointsText(e)) / \(pointsText(p))")
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .foregroundStyle(hasEdit ? GVColors.accentBlue : GVColors.ink)
                    } else if let e = effectiveEarned {
                        Text(pointsText(e))
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .foregroundStyle(hasEdit ? GVColors.accentBlue : GVColors.ink)
                    } else if let letter = assignment.score.letter, !letter.isEmpty {
                        Text(letter)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(GVColors.ink)
                    } else if let p = effectivePossible {
                        Text("— / \(pointsText(p))")
                            .font(.subheadline.monospacedDigit())
                            .foregroundStyle(GVColors.muted)
                    } else {
                        Text("—")
                            .font(.subheadline)
                            .foregroundStyle(GVColors.muted)
                    }

                    if let pct = effectivePct {
                        Text(percentText(pct, digits: 1))
                            .font(.caption2.weight(.medium).monospacedDigit())
                            .foregroundStyle(hasEdit ? GVColors.accentBlue : GVColors.gradeText)
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(
                    hasEdit ? GVColors.accentBlueBackground : GVColors.surfaceSubtle.opacity(0.65),
                    in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                )
            }
            .buttonStyle(.plain)
            .disabled(!canEditWhatIf)
            .accessibilityLabel(scoreAccessibilityLabel(assignment: assignment, earned: effectiveEarned, possible: effectivePossible, pct: effectivePct))
            .accessibilityHint(canEditWhatIf ? "Edit What-If score" : "")

            if canEditWhatIf {
                Menu {
                    Button {
                        editingAssignment = assignment
                    } label: {
                        Label("Edit What-If score", systemImage: "pencil")
                    }

                    Button {
                        store.toggleWhatIfIgnored(courseID: activeCourse.id, assignmentID: assignment.id)
                    } label: {
                        Label(isIgnored ? "Include in grade" : "Exclude from What-If", systemImage: isIgnored ? "eye" : "eye.slash")
                    }

                    if editedEarned != nil || editedPossible != nil {
                        Button {
                            store.setWhatIfScore(courseID: activeCourse.id, assignmentID: assignment.id, earned: nil, possible: nil)
                        } label: {
                            Label("Reset score", systemImage: "arrow.uturn.backward")
                        }
                    }

                    if isHypothetical {
                        Button(role: .destructive) {
                            store.removeWhatIfAssignment(courseID: activeCourse.id, assignmentID: assignment.id)
                        } label: {
                            Label("Delete What-If grade", systemImage: "trash")
                        }
                    }
                } label: {
                    Image(systemName: "ellipsis.circle")
                        .font(.body)
                        .foregroundStyle(GVColors.muted)
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Options for \(assignment.title)")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .contentShape(Rectangle())
        .contextMenu {
            if canEditWhatIf {
                Button {
                    editingAssignment = assignment
                } label: {
                    Label("Edit What-If score", systemImage: "pencil")
                }

                Button {
                    store.toggleWhatIfIgnored(courseID: activeCourse.id, assignmentID: assignment.id)
                } label: {
                    Label(isIgnored ? "Include in grade" : "Exclude from What-If", systemImage: isIgnored ? "eye" : "eye.slash")
                }

                if editedEarned != nil || editedPossible != nil {
                    Button {
                        store.setWhatIfScore(courseID: activeCourse.id, assignmentID: assignment.id, earned: nil, possible: nil)
                    } label: {
                        Label("Reset score", systemImage: "arrow.uturn.backward")
                    }
                }

                if isHypothetical {
                    Button(role: .destructive) {
                        store.removeWhatIfAssignment(courseID: activeCourse.id, assignmentID: assignment.id)
                    } label: {
                        Label("Delete What-If grade", systemImage: "trash")
                    }
                }
            }
        }
    }

    private func scoreAccessibilityLabel(
        assignment: Assignment,
        earned: Double?,
        possible: Double?,
        pct: Double?
    ) -> String {
        var parts = [assignment.title]
        if let e = earned, let p = possible {
            parts.append("\(pointsText(e)) out of \(pointsText(p)) points")
        } else if let e = earned {
            parts.append("\(pointsText(e)) points")
        } else if let letter = assignment.score.letter, !letter.isEmpty {
            parts.append(letter)
        } else if let p = possible {
            parts.append("ungraded out of \(pointsText(p)) points")
        } else {
            parts.append("ungraded")
        }
        if let pct {
            parts.append(percentText(pct, digits: 1))
        }
        return parts.joined(separator: ", ")
    }

    private func whatIfProblemMessage(_ error: CalculationError) -> String {
        switch error {
        case .unknownRules: return "This course uses grading rules that can’t be simulated reliably."
        case .incompleteData: return "Some graded assignments are missing point totals, so What-If couldn’t calculate."
        case .invalidInput: return "Check your What-If values — one of the numbers is outside the valid range."
        case .noGradedAssignments: return "At least one counted assignment is needed to project a grade."
        case .zeroPointPercentage: return "A zero-point assignment can’t be averaged by percentage."
        }
    }
}

// MARK: - Edit What-If Score Sheet

private struct EditAssignmentScoreSheet: View {
    let assignment: Assignment
    let scenario: Scenario
    let onSave: (Double?, Double?) -> Void
    let onReset: () -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var earnedText = ""
    @State private var possibleText = ""
    @State private var validationError: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(assignment.title)
                        .font(.headline)
                }

                Section("What-If Score") {
                    HStack {
                        Text("Earned")
                        Spacer()
                        TextField("Points", text: $earnedText)
                            .keyboardType(.decimalPad)
                            .multilineTextAlignment(.trailing)
                            .monospacedDigit()
                            .onChange(of: earnedText) { _, _ in validationError = nil }
                    }
                    HStack {
                        Text("Possible")
                        Spacer()
                        TextField("Max points", text: $possibleText)
                            .keyboardType(.decimalPad)
                            .multilineTextAlignment(.trailing)
                            .monospacedDigit()
                            .onChange(of: possibleText) { _, _ in validationError = nil }
                    }
                }

                if let validationError {
                    Section {
                        Text(validationError)
                            .font(.footnote)
                            .foregroundStyle(GVColors.danger)
                    }
                }

                if scenario.scores[assignment.id] != nil || scenario.possiblePoints?[assignment.id] != nil {
                    Section {
                        Button("Restore original score", role: .destructive) {
                            onReset()
                            dismiss()
                        }
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Edit Score")
            .navigationBarTitleDisplayMode(.inline)
            .onAppear {
                let e = scenario.scores[assignment.id] ?? assignment.score.earned
                let p = scenario.possiblePoints?[assignment.id] ?? assignment.score.possible
                earnedText = e.map { pointsText($0) } ?? ""
                possibleText = p.map { pointsText($0) } ?? ""
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Apply") {
                        let earnedTrimmed = earnedText.trimmingCharacters(in: .whitespacesAndNewlines)
                        let possibleTrimmed = possibleText.trimmingCharacters(in: .whitespacesAndNewlines)

                        let parsedEarned: Double?
                        if earnedTrimmed.isEmpty {
                            parsedEarned = nil
                        } else if let value = scoreInput(earnedTrimmed), value.isFinite {
                            parsedEarned = value
                        } else {
                            validationError = "Enter a valid number for earned points, or leave blank to restore the original score."
                            return
                        }

                        let parsedPossible: Double?
                        if possibleTrimmed.isEmpty {
                            parsedPossible = nil
                        } else if let value = scoreInput(possibleTrimmed), value.isFinite, value >= 0 {
                            parsedPossible = value
                        } else {
                            validationError = "Enter a valid non-negative number for possible points, or leave blank to restore the original score."
                            return
                        }

                        validationError = nil
                        onSave(parsedEarned, parsedPossible)
                        dismiss()
                    }
                    .fontWeight(.semibold)
                }
            }
        }
    }
}

// MARK: - Add Hypothetical Grade Sheet

private struct AddGradeSheet: View {
    let course: Course
    let onAdd: (String, String?, Double, Double, Double) -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var title = ""
    @State private var selectedCategoryID: String
    @State private var earnedText = ""
    @State private var possibleText = "100"
    @State private var multiplierText = "1"

    private var activeCategories: [GradeCore.Category] {
        course.categories.filter { !$0.excluded }
    }

    init(course: Course, onAdd: @escaping (String, String?, Double, Double, Double) -> Void) {
        self.course = course
        self.onAdd = onAdd
        _selectedCategoryID = State(initialValue: course.categories.first(where: { !$0.excluded })?.id ?? "")
    }

    private var parsedEarned: Double? { scoreInput(earnedText) }
    private var parsedPossible: Double? {
        guard let val = scoreInput(possibleText), val >= 0 else { return nil }
        return val
    }
    private var parsedMultiplier: Double {
        guard let val = scoreInput(multiplierText), val > 0 else { return 1 }
        return val
    }

    private var validationHint: String? {
        let eTrim = earnedText.trimmingCharacters(in: .whitespacesAndNewlines)
        let pTrim = possibleText.trimmingCharacters(in: .whitespacesAndNewlines)
        let mTrim = multiplierText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !eTrim.isEmpty && parsedEarned == nil {
            return "Enter a valid number for points earned."
        }
        if !pTrim.isEmpty && parsedPossible == nil {
            return "Enter a non-negative number for points possible."
        }
        if let e = parsedEarned, let p = parsedPossible, e == 0 && p == 0 {
            return "Earned and possible points cannot both be 0."
        }
        if !mTrim.isEmpty && (scoreInput(mTrim) ?? 0) <= 0 {
            return "Multiplier must be greater than 0."
        }
        return nil
    }

    private var canSubmit: Bool {
        guard let e = parsedEarned, let p = parsedPossible else { return false }
        let mTrim = multiplierText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !mTrim.isEmpty && (scoreInput(mTrim) ?? 0) <= 0 { return false }
        return e != 0 || p != 0
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Assignment") {
                    TextField("Title (e.g. Chapter 6 Test)", text: $title)

                    if !activeCategories.isEmpty {
                        Picker("Category", selection: $selectedCategoryID) {
                            ForEach(activeCategories) { cat in
                                Text(cat.name).tag(cat.id)
                            }
                        }
                    }
                }

                Section {
                    HStack {
                        Text("Points earned")
                        Spacer()
                        TextField("95", text: $earnedText)
                            .keyboardType(.decimalPad)
                            .multilineTextAlignment(.trailing)
                            .monospacedDigit()
                    }
                    HStack {
                        Text("Points possible")
                        Spacer()
                        TextField("100", text: $possibleText)
                            .keyboardType(.decimalPad)
                            .multilineTextAlignment(.trailing)
                            .monospacedDigit()
                    }
                    HStack {
                        Text("Multiplier")
                        Spacer()
                        TextField("1", text: $multiplierText)
                            .keyboardType(.decimalPad)
                            .multilineTextAlignment(.trailing)
                            .monospacedDigit()
                    }
                } header: {
                    Text("Score")
                } footer: {
                    VStack(alignment: .leading, spacing: 4) {
                        if let validationHint {
                            Text(validationHint)
                                .foregroundStyle(GVColors.warning)
                        }
                        Text("Hypothetical grades are stored only on this iPhone and never sent to Schoology, Infinite Campus, or Carmen.")
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Add What-If Grade")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") {
                        guard let e = parsedEarned, let p = parsedPossible else { return }
                        onAdd(
                            title,
                            selectedCategoryID.isEmpty ? nil : selectedCategoryID,
                            e,
                            p,
                            parsedMultiplier
                        )
                        dismiss()
                    }
                    .fontWeight(.semibold)
                    .disabled(!canSubmit)
                }
            }
        }
    }
}

// MARK: - Final Exam Grade Calculator Sheet

struct FinalCalculatorSheet: View {
    let course: Course
    let whatIfPercent: Double?
    @Environment(\.dismiss) private var dismiss

    @State private var currentText = ""
    @State private var usingWhatIf = false
    @State private var targetText = "90"
    @State private var weightText = "20"

    private var parsedCurrent: Double? {
        guard let v = scoreInput(currentText), v >= 0 else { return nil }
        return v
    }

    private var parsedTarget: Double? {
        guard let v = scoreInput(targetText), v >= 0 else { return nil }
        return v
    }

    private var parsedWeight: Double? {
        guard let v = scoreInput(weightText), v > 0 && v <= 100 else { return nil }
        return v
    }

    private var requiredScore: Double? {
        guard let c = parsedCurrent, let t = parsedTarget, let w = parsedWeight else { return nil }
        guard let raw = try? requiredFinal(c, target: t, weight: w / 100.0) else { return nil }
        return max(0, raw)
    }

    private var formattedRequired: String {
        guard let val = requiredScore else { return "—" }
        if abs(val) >= 1e5 {
            return String(format: "%.2e%%", val)
        }
        let scale = val > 100 && val < 100.005 ? 100_000.0 : 100.0
        let digits = val > 100 && val < 100.005 ? 5 : 2
        if val > 100 && val < 100.000005 {
            return ">\(percentText(100))"
        }
        let rounded = ceil(max(0, val - 1e-9) * scale) / scale
        return percentText(rounded, digits: digits)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    let context = descriptor(course)
                    Text("\(course.title) · \(context.label)\(context.kind == .semester ? " overall" : "")")
                        .font(.subheadline)
                        .foregroundStyle(GVColors.muted)

                    resultCard

                    VStack(alignment: .leading, spacing: 14) {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 12) {
                                numericField(title: "Current grade (%)", text: $currentText, placeholder: "92")
                                numericField(title: "Target grade (%)", text: $targetText, placeholder: "90")
                            }
                            VStack(spacing: 12) {
                                numericField(title: "Current grade (%)", text: $currentText, placeholder: "92")
                                numericField(title: "Target grade (%)", text: $targetText, placeholder: "90")
                            }
                        }
                        .onChange(of: currentText) { _, newValue in
                            if usingWhatIf, let whatIfPercent,
                               newValue != formatDecimal(whatIfPercent, maxFractionDigits: 2) {
                                usingWhatIf = false
                            }
                        }

                        if let whatIfPercent {
                            Button {
                                if usingWhatIf, let actual = course.grade.percent {
                                    usingWhatIf = false
                                    currentText = formatDecimal(actual, maxFractionDigits: 2)
                                } else {
                                    usingWhatIf = true
                                    currentText = formatDecimal(whatIfPercent, maxFractionDigits: 2)
                                }
                            } label: {
                                Label(
                                    usingWhatIf && course.grade.percent != nil
                                        ? "Use actual grade (\(percentText(course.grade.percent)))"
                                        : "Use What-If grade (\(percentText(whatIfPercent)))",
                                    systemImage: "sparkles"
                                )
                                .font(.footnote.weight(.semibold))
                            }
                            .buttonStyle(.bordered)
                        }

                        Divider()

                        numericField(title: "Final exam weight (%)", text: $weightText, placeholder: "20")

                        if !weightText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && parsedWeight == nil {
                            Text("Enter a final exam weight between 0.1% and 100%.")
                                .font(.caption)
                                .foregroundStyle(GVColors.warning)
                        }

                        HStack(spacing: 8) {
                            ForEach([10, 15, 20, 25], id: \.self) { preset in
                                let selected = parsedWeight == Double(preset)
                                Button("\(preset)%") {
                                    weightText = String(preset)
                                }
                                .font(.subheadline.weight(.semibold).monospacedDigit())
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 8)
                                .foregroundStyle(selected ? .white : GVColors.ink)
                                .background(selected ? GVColors.accentBlueFill : GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                                .buttonStyle(.plain)
                            }
                        }

                        Text("Enter the final exam weight from your course syllabus.")
                            .font(.caption)
                            .foregroundStyle(GVColors.muted)
                    }
                    .gvCard(padding: 18)
                }
                .padding(20)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(GVColors.background.ignoresSafeArea())
            .navigationTitle("Final Exam Calculator")
            .navigationBarTitleDisplayMode(.inline)
            .onAppear {
                if let actual = course.grade.percent {
                    currentText = formatDecimal(actual, maxFractionDigits: 2)
                }
            }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }

    private var resultCard: some View {
        let needsExtra = (requiredScore ?? 0) > 100
        let baseline: Double? = {
            guard let c = parsedCurrent, let w = parsedWeight else { return nil }
            return c * (1 - w / 100.0)
        }()

        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Text("Needed on final")
                    .font(.headline)
                    .foregroundStyle(GVColors.ink)
                Spacer()
                Text(formattedRequired)
                    .font(.system(.title, design: .default).weight(.bold).monospacedDigit())
                    .foregroundStyle(needsExtra ? GVColors.warning : GVColors.gradeText)
            }

            if needsExtra, let base = baseline, let w = parsedWeight, let t = parsedTarget {
                let maxGrade = base + w
                Text(
                    "Requires extra credit. A 100% final brings your course grade to " +
                    (percentText(maxGrade) == percentText(t) ? "just below your target." : "\(percentText(maxGrade)).")
                )
                .font(.footnote)
                .foregroundStyle(GVColors.muted)
            } else if requiredScore == 0, let base = baseline {
                Text("Even with a 0% on the final, your course grade would be \(percentText(base)).")
                    .font(.footnote)
                    .foregroundStyle(GVColors.gradeText)
            }
        }
        .gvCard(padding: 18)
    }

    private func numericField(title: String, text: Binding<String>, placeholder: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.caption.weight(.medium))
                .foregroundStyle(GVColors.muted)
            TextField(placeholder, text: text)
                .keyboardType(.decimalPad)
                .monospacedDigit()
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(GVColors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
    }
}
