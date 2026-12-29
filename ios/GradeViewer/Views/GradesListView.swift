import SwiftUI
import GradeCore

struct GradesListView: View {
    @Bindable var store: GradeViewerStore
    var onOpenSettings: (() -> Void)? = nil
    @State private var selectedCourse: Course?
    @State private var showGpaSheet = false
    @State private var showManageClasses = false
    @State private var showHiddenSection = false
    @State private var showBackupImport = false

    private var visibleCourses: [Course] {
        store.visible
    }

    private var isCompact: Bool {
        store.appearance.courseDensity == .compact
    }

    var body: some View {
        NavigationStack {
            List {
                if store.isShowingImportedGrades {
                    Section {
                        GVNoticeBanner(
                            tone: .info,
                            message: "Showing imported grades. Connect for live updates.",
                            actionTitle: onOpenSettings != nil ? "Connect grades" : nil,
                            action: onOpenSettings
                        )
                        .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                    }
                }

                if let feedback = store.syncFeedback {
                    Section {
                        if feedback.tone == .cooldown, let until = store.cooldownUntil {
                            TimelineView(.periodic(from: .now, by: 1)) { context in
                                GVNoticeBanner(
                                    tone: .warning,
                                    message: cooldownMessage(for: feedback, until: until, now: context.date)
                                )
                            }
                            .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
                            .listRowBackground(Color.clear)
                            .listRowSeparator(.hidden)
                        } else {
                            GVNoticeBanner(
                                tone: bannerTone(for: feedback.tone),
                                message: feedback.message,
                                actionTitle: feedback.tone == .cooldown ? nil : "Retry",
                                action: feedback.tone == .cooldown ? nil : {
                                    Task { await store.refresh(manual: true) }
                                }
                            )
                            .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
                            .listRowBackground(Color.clear)
                            .listRowSeparator(.hidden)
                        }
                    }
                }

                if let visibilityError = store.visibilityError {
                    Section {
                        GVNoticeBanner(
                            tone: .error,
                            message: visibilityError,
                            actionTitle: "Dismiss",
                            action: { store.visibilityError = nil }
                        )
                        .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                    }
                }

                if store.canSwitchPrimaryLms {
                    Section {
                        Picker("Grade source", selection: Binding(
                            get: { store.primaryLms },
                            set: { lms in Task { await store.setPrimaryLms(lms) } }
                        )) {
                            Text("Schoology").tag(PrimaryLMS.schoology)
                            Text("CarmenCanvas").tag(PrimaryLMS.carmen)
                        }
                        .pickerStyle(.segmented)
                        .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 8, trailing: 16))
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                    }
                }

                if let policy = store.activeGpaPolicy, !gpaSemesters(store.workspace).isEmpty {
                    Section {
                        GpaSummaryTriggerRow(
                            courses: store.workspace,
                            settings: store.activeGpaSettings,
                            policy: policy
                        ) {
                            showGpaSheet = true
                        }
                        .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 8, trailing: 16))
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                    }
                }

                if visibleCourses.isEmpty {
                    Section {
                        emptyStateCard
                            .listRowInsets(EdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 16))
                            .listRowBackground(Color.clear)
                            .listRowSeparator(.hidden)
                    }
                } else {
                    Section {
                        ForEach(visibleCourses) { course in
                            Button {
                                selectedCourse = course
                            } label: {
                                CourseCardRow(
                                    course: course,
                                    workspace: store.workspace,
                                    projection: store.projection(for: course),
                                    gradeOrder: store.appearance.gradeOrder,
                                    compact: isCompact,
                                    dublinEnabled: store.features.dublinGpa && store.primaryLms == .schoology
                                )
                            }
                            .buttonStyle(.plain)
                            .accessibilityHint("Opens course grades and What-If calculator")
                            .listRowInsets(EdgeInsets(
                                top: isCompact ? 4 : 6,
                                leading: 16,
                                bottom: isCompact ? 4 : 6,
                                trailing: 16
                            ))
                            .listRowBackground(Color.clear)
                            .listRowSeparator(.hidden)
                            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                if isSchoology(course) {
                                    Button {
                                        Task { await store.setCourseHidden(course, hidden: true) }
                                    } label: {
                                        Label("Hide", systemImage: "eye.slash")
                                    }
                                    .tint(GVColors.muted)
                                }
                                if store.projection(for: course).hasChanges {
                                    Button {
                                        store.resetWhatIf(for: course)
                                    } label: {
                                        Label("Reset What-If", systemImage: "arrow.uturn.backward")
                                    }
                                    .tint(GVColors.accentBlueFill)
                                }
                            }
                        }
                    }
                }

                if store.primaryLms == .schoology && !store.hiddenSchoologyRoster.isEmpty {
                    Section {
                        DisclosureGroup(isExpanded: $showHiddenSection) {
                            ForEach(store.hiddenSchoologyRoster, id: \.sectionKey) { entry in
                                HStack {
                                    Text(entry.course.title)
                                        .font(.subheadline)
                                        .foregroundStyle(GVColors.muted)
                                    Spacer()
                                    Button("Show") {
                                        Task { await store.setCourseHidden(entry.course, hidden: false) }
                                    }
                                    .font(.subheadline.weight(.semibold))
                                    .buttonStyle(.borderless)
                                    .disabled(store.visibilitySaving)
                                }
                                .padding(.vertical, 2)
                            }
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "eye.slash")
                                    .font(.footnote)
                                    .foregroundStyle(GVColors.muted)
                                Text("Hidden classes (\(store.hiddenSchoologyRoster.count))")
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(GVColors.muted)
                            }
                        }
                        .listRowBackground(GVColors.surface)
                    }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(GVColors.background.ignoresSafeArea())
            .navigationTitle("My Grades")
            .navigationBarTitleDisplayMode(.large)
            .refreshable {
                await store.refresh(manual: true)
            }
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if store.hasAnyWhatIfChanges {
                        Button {
                            store.resetAllWhatIf()
                        } label: {
                            Image(systemName: "arrow.uturn.backward.circle")
                        }
                        .accessibilityLabel("Reset all What-If edits")
                    }

                    if store.primaryLms == .schoology && !store.schoologyRoster.isEmpty {
                        Button {
                            showManageClasses = true
                        } label: {
                            Image(systemName: "slider.horizontal.3")
                        }
                        .accessibilityLabel("Manage visible classes")
                    }

                    Button {
                        Task { await store.refresh(manual: true) }
                    } label: {
                        if store.isSyncing {
                            ProgressView()
                                .controlSize(.small)
                        } else {
                            Image(systemName: "arrow.clockwise")
                        }
                    }
                    .disabled(store.isSyncing)
                    .accessibilityLabel(store.isSyncing ? "Syncing grades" : "Refresh grades")
                }
            }
            .navigationDestination(item: $selectedCourse) { course in
                CourseDetailView(store: store, initialCourse: course)
            }
            .onChange(of: store.activeGpaPolicy) { _, newPolicy in
                if newPolicy == nil {
                    showGpaSheet = false
                }
            }
            .sheet(isPresented: $showGpaSheet) {
                if let policy = store.activeGpaPolicy {
                    GpaOverviewSheet(store: store, policy: policy)
                }
            }
            .sheet(isPresented: $showManageClasses) {
                ManageClassesSheet(store: store)
            }
            .sheet(isPresented: $showBackupImport) {
                BackupImportSheet(store: store, doneLabel: "Open My Grades") {
                    showBackupImport = false
                }
            }
        }
    }

    private var hasAnyLiveConnection: Bool {
        store.hasAnySchoologyConnection || store.status?.portals?.carmen?.connected == true
    }

    private var emptyStateMessage: String {
        if hasAnyLiveConnection {
            return "Pull down to refresh, or check Hidden classes and Settings if you hid courses."
        }
        if store.features.schoology && store.features.carmen {
            return "Connect Schoology or CarmenCanvas in Settings, or import a .gvpack backup to see your grades here."
        }
        if store.features.carmen && !store.features.schoology {
            return "Connect CarmenCanvas in Settings or import a .gvpack backup to see your grades here."
        }
        return "Connect Schoology in Settings or import a .gvpack backup to see your grades here."
    }

    private var emptyStateCard: some View {
        VStack(spacing: 14) {
            Image(systemName: store.isSyncing ? "arrow.triangle.2.circlepath" : "tray")
                .font(.system(size: 32, weight: .medium))
                .foregroundStyle(GVColors.muted)
                .accessibilityHidden(true)

            Text(store.isSyncing ? "Loading your courses…" : "No visible classes yet")
                .font(.headline)
                .foregroundStyle(GVColors.ink)

            Text(emptyStateMessage)
                .font(.subheadline)
                .foregroundStyle(GVColors.muted)
                .multilineTextAlignment(.center)

            if !store.isSyncing {
                if !hasAnyLiveConnection {
                    VStack(spacing: 10) {
                        if let onOpenSettings {
                            Button {
                                onOpenSettings()
                            } label: {
                                Label("Connect grades in Settings", systemImage: "link.badge.plus")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.white)
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 6)
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(GVColors.accentBlueFill)
                        }

                        Button {
                            showBackupImport = true
                        } label: {
                            Label("Import .gvpack backup", systemImage: "square.and.arrow.down")
                                .font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 4)
                        }
                        .buttonStyle(.bordered)
                    }
                    .padding(.top, 2)
                } else if !store.hiddenSchoologyRoster.isEmpty {
                    Button {
                        showManageClasses = true
                    } label: {
                        Label("Manage visible classes", systemImage: "slider.horizontal.3")
                            .font(.subheadline.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .padding(.top, 2)
                } else {
                    Button("Refresh now") {
                        Task { await store.refresh(manual: true) }
                    }
                    .buttonStyle(.bordered)
                    .padding(.top, 2)
                }
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 28)
        .padding(.horizontal, 20)
        .gvCard(padding: 0)
    }

    private func bannerTone(for tone: FeedbackTone) -> GVNoticeBanner.Tone {
        switch tone {
        case .offline: return .offline
        case .cooldown: return .warning
        case .error: return .error
        }
    }

    private func cooldownMessage(for feedback: RequestFeedback, until: Date, now: Date) -> String {
        if until > now {
            let secs = max(1, Int(ceil(until.timeIntervalSince(now))))
            return "\(feedback.message) Automatic retry in \(secs)s."
        }
        return feedback.message
    }
}

private struct CourseCardRow: View {
    let course: Course
    let workspace: [Course]
    let projection: CourseProjection
    let gradeOrder: GradeOrder
    let compact: Bool
    let dublinEnabled: Bool

    private var summaryCourse: Course {
        overall(course, all: workspace)
    }

    private var activeProjection: PercentDelta? {
        projection.overallProjection ?? (projection.separateSemester ? nil : projection.periodProjection)
    }

    private var displayPercent: Double? {
        activeProjection?.percent ?? summaryCourse.grade.percent
    }

    private var displayLetter: String? {
        if activeProjection != nil { return nil }
        return summaryCourse.grade.letter
    }

    private var derivedDublinLetter: String? {
        guard dublinEnabled, displayLetter == nil else { return nil }
        return dublinGrade(displayPercent)?.letter
    }

    private var age: UpdateAge? {
        updateAge(date: latestGradeUpdate(course, all: workspace))
    }

    private var providerBadge: String? {
        switch course.fields["provider"] {
        case "campus": return "IC"
        case "carmen": return "Carmen"
        default: return nil
        }
    }

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: compact ? 3 : 5) {
                HStack(spacing: 6) {
                    Text(course.title)
                        .font((compact ? Font.subheadline : Font.headline).weight(.semibold))
                        .foregroundStyle(GVColors.ink)
                        .lineLimit(2)

                    if let badge = providerBadge {
                        Text(badge)
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(GVColors.muted)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(GVColors.surfaceSubtle, in: Capsule())
                    }
                }

                HStack(spacing: 8) {
                    if !compact && !course.teacher.isEmpty {
                        Text(course.teacher)
                            .font(.caption)
                            .foregroundStyle(GVColors.muted)
                            .lineLimit(1)
                    }

                    if let age {
                        HStack(spacing: 4) {
                            Circle()
                                .fill(age.fresh ? GVColors.grade : GVColors.lineStrong)
                                .frame(width: 6, height: 6)
                                .accessibilityHidden(true)
                            Text(age.text)
                                .font(.caption)
                                .foregroundStyle(age.fresh ? GVColors.gradeText : GVColors.muted)
                                .lineLimit(1)
                        }
                    }

                    if let delta = activeProjection?.delta, abs(delta) >= 0.005 {
                        Text(String(format: "%+.2f%%", delta))
                            .font(.caption2.weight(.semibold).monospacedDigit())
                            .foregroundStyle(GVColors.accentBlue)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(GVColors.accentBlueBackground, in: Capsule())
                    }
                }
            }

            Spacer(minLength: 8)

            HStack(spacing: 6) {
                GVGradePill(
                    percent: displayPercent,
                    letter: displayLetter,
                    order: gradeOrder,
                    isWhatIf: activeProjection != nil,
                    compact: compact,
                    dublinDerivedLetter: derivedDublinLetter
                )
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(GVColors.muted)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, compact ? 11 : 15)
        .background(GVColors.surface, in: RoundedRectangle(cornerRadius: GVSpacing.cardRadius, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: GVSpacing.cardRadius, style: .continuous)
                .strokeBorder(activeProjection != nil ? GVColors.accentBlue.opacity(0.4) : GVColors.line, lineWidth: 1)
        )
        .accessibilityElement(children: .combine)
    }
}

private struct GpaSummaryTriggerRow: View {
    let courses: [Course]
    let settings: GpaSettings?
    let policy: GpaPolicy
    let onTap: () -> Void

    var body: some View {
        let firstTerm = gpaSemesters(courses).first
        let estimate: GpaEstimate? = {
            guard let settings, let firstTerm else { return nil }
            return estimateGpa(courses, term: firstTerm, settings: settings, policy: policy)
        }()
        Button(action: onTap) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(policy == .osu ? "Ohio State Semester GPA" : "Semester GPA")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(GVColors.ink)
                    if let firstTerm {
                        Text(descriptor(firstTerm.course).label)
                            .font(.caption)
                            .foregroundStyle(GVColors.muted)
                    }
                }

                Spacer()

                if let est = estimate, let unweighted = est.unweighted {
                    HStack(spacing: 12) {
                        if policy == .dublin, let weighted = est.weighted {
                            VStack(alignment: .trailing, spacing: 1) {
                                Text(String(format: "%.2f", weighted))
                                    .font(.headline.weight(.bold).monospacedDigit())
                                    .foregroundStyle(GVColors.gradeText)
                                Text("Weighted")
                                    .font(.caption2)
                                    .foregroundStyle(GVColors.muted)
                            }
                        }
                        VStack(alignment: .trailing, spacing: 1) {
                            Text(String(format: "%.2f", unweighted))
                                .font(.headline.weight(.bold).monospacedDigit())
                                .foregroundStyle(GVColors.ink)
                            Text(policy == .osu ? "4.0 Scale" : "Unweighted")
                                .font(.caption2)
                                .foregroundStyle(GVColors.muted)
                        }
                    }
                } else if settings == nil {
                    Text("Set up")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(GVColors.accentBlue)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(GVColors.accentBlueBackground, in: Capsule())
                } else {
                    Text("Unavailable")
                        .font(.caption)
                        .foregroundStyle(GVColors.muted)
                }

                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(GVColors.muted)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background(GVColors.surface, in: RoundedRectangle(cornerRadius: GVSpacing.cardRadius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: GVSpacing.cardRadius, style: .continuous)
                    .strokeBorder(GVColors.line, lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
    }
}

struct ManageClassesSheet: View {
    @Bindable var store: GradeViewerStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if let error = store.visibilityError {
                    Section {
                        GVNoticeBanner(tone: .error, message: error)
                            .listRowInsets(EdgeInsets())
                            .listRowBackground(Color.clear)
                    }
                }

                Section {
                    ForEach(store.schoologyRoster, id: \.sectionKey) { entry in
                        let visible = !store.hiddenSchoologyIDs.contains(entry.sectionKey)
                        Toggle(entry.course.title, isOn: Binding(
                            get: { visible },
                            set: { show in
                                Task { await store.setCourseHidden(entry.course, hidden: !show) }
                            }
                        ))
                        .disabled(store.visibilitySaving)
                    }
                } footer: {
                    Text("Hidden classes stay synced in your account and won’t be counted toward Dublin GPA.")
                }
            }
            .navigationTitle("Visible Classes")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}
