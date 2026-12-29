import Foundation

public struct Grade: Codable, Hashable, Sendable {
    public var percent: Double?
    public var letter: String?

    public init(percent: Double? = nil, letter: String? = nil) {
        self.percent = percent
        self.letter = letter
    }
}

public struct Score: Codable, Hashable, Sendable {
    public var earned: Double?
    public var possible: Double?
    public var letter: String?
    public var excused: Bool

    public init(
        earned: Double? = nil,
        possible: Double? = nil,
        letter: String? = nil,
        excused: Bool = false
    ) {
        self.earned = earned
        self.possible = possible
        self.letter = letter
        self.excused = excused
    }
}

public struct Assignment: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var categoryID: String?
    public var due: Double?
    public var updated: Double?
    public var score: Score
    public var multiplier: Double
    public var excluded: Bool
    public var fields: [String: String]

    public init(
        id: String,
        title: String,
        categoryID: String? = nil,
        due: Double? = nil,
        updated: Double? = nil,
        score: Score = Score(),
        multiplier: Double = 1,
        excluded: Bool = false,
        fields: [String: String] = [:]
    ) {
        self.id = id
        self.title = title
        self.categoryID = categoryID
        self.due = due
        self.updated = updated
        self.score = score
        self.multiplier = multiplier
        self.excluded = excluded
        self.fields = fields
    }
}

public enum CategoryMethod: String, Codable, Hashable, Sendable {
    case points
    case percent
}

public struct Category: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var weight: Double?
    public var method: CategoryMethod
    public var dropLowest: Int
    public var excluded: Bool

    public init(
        id: String,
        name: String,
        weight: Double? = nil,
        method: CategoryMethod = .points,
        dropLowest: Int = 0,
        excluded: Bool = false
    ) {
        self.id = id
        self.name = name
        self.weight = weight
        self.method = method
        self.dropLowest = dropLowest
        self.excluded = excluded
    }
}

public struct Term: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var start: Double?
    public var end: Double?
    public var weight: Double?

    public init(
        id: String,
        name: String,
        start: Double? = nil,
        end: Double? = nil,
        weight: Double? = nil
    ) {
        self.id = id
        self.name = name
        self.start = start
        self.end = end
        self.weight = weight
    }
}

public enum GradingMethod: String, Codable, Hashable, Sendable {
    case points
    case percent
    case weightedCategories
    case equalCategories
    case unknown
}

public protocol CourseLike: Sendable {
    var id: String { get }
    var title: String { get }
    var teacher: String { get }
    var term: Term { get }
    var grade: Grade { get }
    var categories: [Category] { get }
    var assignments: [Assignment] { get }
    var method: GradingMethod { get }
    var fetched: Double { get }
    var fields: [String: String] { get }
}

public struct SourceCourse: CourseLike, Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var teacher: String
    public var term: Term
    public var grade: Grade
    public var categories: [Category]
    public var assignments: [Assignment]
    public var method: GradingMethod
    public var fetched: Double
    public var fields: [String: String]
    public var catalog: [Assignment]?

    public init(
        id: String,
        title: String,
        teacher: String = "",
        term: Term,
        grade: Grade = Grade(),
        categories: [Category] = [],
        assignments: [Assignment] = [],
        method: GradingMethod = .unknown,
        fetched: Double = 0,
        fields: [String: String] = [:],
        catalog: [Assignment]? = nil
    ) {
        self.id = id
        self.title = title
        self.teacher = teacher
        self.term = term
        self.grade = grade
        self.categories = categories
        self.assignments = assignments
        self.method = method
        self.fetched = fetched
        self.fields = fields
        self.catalog = catalog
    }
}

public struct GradeObservation: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var date: Double
    public var grade: Grade
    public var provider: String

    public init(id: String, date: Double, grade: Grade, provider: String) {
        self.id = id
        self.date = date
        self.grade = grade
        self.provider = provider
    }
}

public struct Course: CourseLike, Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var teacher: String
    public var term: Term
    public var grade: Grade
    public var categories: [Category]
    public var assignments: [Assignment]
    public var method: GradingMethod
    public var fetched: Double
    public var fields: [String: String]
    public var catalog: [Assignment]?
    public var history: [GradeObservation]
    public var hidden: Bool
    public var order: Int
    public var removed: [String]

    public init(
        id: String,
        title: String,
        teacher: String = "",
        term: Term,
        grade: Grade = Grade(),
        categories: [Category] = [],
        assignments: [Assignment] = [],
        method: GradingMethod = .unknown,
        fetched: Double = 0,
        fields: [String: String] = [:],
        catalog: [Assignment]? = nil,
        history: [GradeObservation] = [],
        hidden: Bool = false,
        order: Int = 0,
        removed: [String] = []
    ) {
        self.id = id
        self.title = title
        self.teacher = teacher
        self.term = term
        self.grade = grade
        self.categories = categories
        self.assignments = assignments
        self.method = method
        self.fetched = fetched
        self.fields = fields
        self.catalog = catalog
        self.history = history
        self.hidden = hidden
        self.order = order
        self.removed = removed
    }

    public init(
        source: SourceCourse,
        history: [GradeObservation] = [],
        hidden: Bool = false,
        order: Int = 0,
        removed: [String] = []
    ) {
        self.init(
            id: source.id,
            title: source.title,
            teacher: source.teacher,
            term: source.term,
            grade: source.grade,
            categories: source.categories,
            assignments: source.assignments,
            method: source.method,
            fetched: source.fetched,
            fields: source.fields,
            catalog: source.catalog,
            history: history,
            hidden: hidden,
            order: order,
            removed: removed
        )
    }

    public var asSourceCourse: SourceCourse {
        SourceCourse(
            id: id,
            title: title,
            teacher: teacher,
            term: term,
            grade: grade,
            categories: categories,
            assignments: assignments,
            method: method,
            fetched: fetched,
            fields: fields,
            catalog: catalog
        )
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, teacher, term, grade, categories, assignments, method, fetched, fields, catalog, history, hidden, order, removed
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decode(String.self, forKey: .title)
        teacher = try c.decodeIfPresent(String.self, forKey: .teacher) ?? ""
        term = try c.decode(Term.self, forKey: .term)
        grade = try c.decode(Grade.self, forKey: .grade)
        categories = try c.decode([Category].self, forKey: .categories)
        assignments = try c.decode([Assignment].self, forKey: .assignments)
        method = try c.decodeIfPresent(GradingMethod.self, forKey: .method) ?? .unknown
        fetched = try c.decode(Double.self, forKey: .fetched)
        fields = try c.decode([String: String].self, forKey: .fields)
        catalog = try c.decodeIfPresent([Assignment].self, forKey: .catalog)
        history = try c.decode([GradeObservation].self, forKey: .history)
        hidden = try c.decodeIfPresent(Bool.self, forKey: .hidden) ?? false
        order = try c.decodeIfPresent(Int.self, forKey: .order) ?? 0
        removed = try c.decode([String].self, forKey: .removed)
    }
}

public struct Scenario: Codable, Hashable, Sendable {
    public var scores: [String: Double]
    public var possiblePoints: [String: Double]?
    public var ignored: [String]
    public var added: [Assignment]

    public init(
        scores: [String: Double] = [:],
        possiblePoints: [String: Double]? = nil,
        ignored: [String] = [],
        added: [Assignment] = []
    ) {
        self.scores = scores
        self.possiblePoints = possiblePoints
        self.ignored = ignored
        self.added = added
    }

    public static func empty() -> Scenario {
        Scenario()
    }

    public var isEmpty: Bool {
        scores.isEmpty && (possiblePoints?.isEmpty ?? true) && ignored.isEmpty && added.isEmpty
    }
}

public enum CourseLevel: String, Codable, Hashable, Sendable, CaseIterable {
    case regular
    case honors
    case advanced
}

public enum GpaPolicy: String, Codable, Hashable, Sendable {
    case dublin
    case osu
}

public enum GpaWeighting: String, Codable, Hashable, Sendable {
    case equal
    case credits
}

public struct GpaCourseSettings: Codable, Hashable, Sendable {
    public var level: CourseLevel?
    public var credits: Double?
    public var excluded: Bool?
    public var letter: String?

    public init(
        level: CourseLevel? = nil,
        credits: Double? = nil,
        excluded: Bool? = nil,
        letter: String? = nil
    ) {
        self.level = level
        self.credits = credits
        self.excluded = excluded
        self.letter = letter
    }
}

public struct GpaSettings: Codable, Hashable, Sendable {
    public var weighting: GpaWeighting
    public var courses: [String: GpaCourseSettings]

    public init(
        weighting: GpaWeighting = .equal,
        courses: [String: GpaCourseSettings] = [:]
    ) {
        self.weighting = weighting
        self.courses = courses
    }
}

public struct SchoologyVisibility: Codable, Hashable, Sendable {
    public var account: String
    public var scope: String
    public var revision: Int
    public var hidden: [String]

    public init(account: String, scope: String, revision: Int, hidden: [String]) {
        self.account = account
        self.scope = scope
        self.revision = revision
        self.hidden = hidden
    }
}

public struct SchoologyVisibilityMeta: Codable, Hashable, Sendable {
    public var account: String
    public var scope: String
    public var revision: Int

    public init(account: String, scope: String, revision: Int) {
        self.account = account
        self.scope = scope
        self.revision = revision
    }
}

public struct SectionMetadataPayload: Codable, Hashable, Sendable {
    public var section: JSONRow
    public var items: [JSONRow]
    public var categories: [JSONRow]
    public var periods: [JSONRow]
    public var scales: [JSONRow]?

    public init(
        section: JSONRow,
        items: [JSONRow],
        categories: [JSONRow],
        periods: [JSONRow],
        scales: [JSONRow]? = nil
    ) {
        self.section = section
        self.items = items
        self.categories = categories
        self.periods = periods
        self.scales = scales
    }
}

public struct SectionMetadataCache: Codable, Hashable, Sendable {
    public var account: String
    public var fetched: Double
    public var fingerprint: String
    public var payload: SectionMetadataPayload

    public init(
        account: String,
        fetched: Double,
        fingerprint: String,
        payload: SectionMetadataPayload
    ) {
        self.account = account
        self.fetched = fetched
        self.fingerprint = fingerprint
        self.payload = payload
    }
}

public enum PrimaryLMS: String, Codable, Hashable, Sendable {
    case schoology
    case carmen
}

public struct SavedState: Codable, Hashable, Sendable {
    public var schema: Int
    public var primaryLms: PrimaryLMS?
    public var account: String?
    public var courses: [Course]
    public var archivedSchoology: [Course]?
    var portalFetches: [String: MetadataSummaryEntry]?
    public var campusSelected: [String]?
    public var hiddenSchoology: [String]?
    public var schoologyVisibility: SchoologyVisibilityMeta?
    public var scenarios: [String: Scenario]
    public var gpa: GpaSettings?
    public var carmenGpa: GpaSettings?
    public var metadata: [String: SectionMetadataCache]?

    public init(
        schema: Int = 1,
        primaryLms: PrimaryLMS? = nil,
        account: String? = nil,
        courses: [Course] = [],
        archivedSchoology: [Course]? = nil,
        campusSelected: [String]? = nil,
        hiddenSchoology: [String]? = nil,
        schoologyVisibility: SchoologyVisibilityMeta? = nil,
        scenarios: [String: Scenario] = [:],
        gpa: GpaSettings? = nil,
        carmenGpa: GpaSettings? = nil,
        metadata: [String: SectionMetadataCache]? = nil
    ) {
        self.schema = schema
        self.primaryLms = primaryLms
        self.account = account
        self.courses = courses
        self.archivedSchoology = archivedSchoology
        self.campusSelected = campusSelected
        self.hiddenSchoology = hiddenSchoology
        self.schoologyVisibility = schoologyVisibility
        self.scenarios = scenarios
        self.gpa = gpa
        self.carmenGpa = carmenGpa
        self.metadata = metadata
    }

    public static func empty() -> SavedState {
        SavedState()
    }
}

public struct UpdateAge: Equatable, Sendable {
    public let text: String
    public let fresh: Bool

    public init(text: String, fresh: Bool) {
        self.text = text
        self.fresh = fresh
    }
}

public func hasSavedGrades(_ state: SavedState) -> Bool {
    !state.courses.isEmpty || !(state.archivedSchoology?.isEmpty ?? true)
}

public func isSchoology<C: CourseLike>(_ course: C) -> Bool {
    (course.fields["provider"] ?? "schoology") == "schoology"
}

public func sameCourseScope<A: CourseLike, B: CourseLike>(_ a: A, _ b: B) -> Bool {
    a.id == b.id &&
        a.term.id == b.term.id &&
        (a.fields["provider"] ?? "schoology") == (b.fields["provider"] ?? "schoology") &&
        a.fields["provider_account"] == b.fields["provider_account"] &&
        a.fields["user_id"] == b.fields["user_id"]
}

public func isPortalCourseID(_ id: String) -> Bool {
    id.hasPrefix("campus:") || id.hasPrefix("carmen:")
}

public func courseOrder(_ a: Course, _ b: Course) -> Bool {
    courseOrderCompare(a, b) < 0
}

public func courseOrderCompare(_ a: Course, _ b: Course) -> Int {
    if a.order != b.order { return a.order < b.order ? -1 : 1 }
    return jsLocaleCompare(a.id, b.id)
}

public func jsLocaleCompare(_ a: String, _ b: String) -> Int {
    let cmp = a.localizedCompare(b)
    switch cmp {
    case .orderedAscending: return -1
    case .orderedDescending: return 1
    case .orderedSame:
        if a < b { return -1 }
        if a > b { return 1 }
        return 0
    }
}

public func validCalendarDate(year: Int, month: Int, day: Int) -> Bool {
    if month < 1 || month > 12 || day < 1 { return false }
    if month == 2 {
        let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
        return day <= (leap ? 29 : 28)
    }
    if month == 4 || month == 6 || month == 9 || month == 11 {
        return day <= 30
    }
    return day <= 31
}

private let untitledAssignmentRegex = try! NSRegularExpression(
    pattern: "^(untitled assignment|assignment(?: \\d+)?)$",
    options: [.caseInsensitive]
)

public func hasTitle(_ assignment: Assignment) -> Bool {
    let trimmed = assignment.title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return false }
    let range = NSRange(trimmed.startIndex..<trimmed.endIndex, in: trimmed)
    return untitledAssignmentRegex.firstMatch(in: trimmed, options: [], range: range) == nil
}

public func graded(_ assignment: Assignment) -> Bool {
    assignment.score.earned != nil || !(assignment.score.letter?.isEmpty ?? true)
}

public func scenarioScore(
    _ score: Score,
    earned: Double? = nil,
    possible: Double? = nil
) -> Score {
    let nextEarned = earned ?? score.earned
    let nextPossible = possible ?? score.possible
    if nextEarned == score.earned && nextPossible == score.possible {
        return score
    }
    return Score(
        earned: nextEarned,
        possible: nextPossible,
        letter: score.letter,
        excused: score.excused
    )
}

public func scorePercent(_ assignment: Assignment) -> Double? {
    guard !assignment.score.excused,
          let earned = assignment.score.earned,
          let possible = assignment.score.possible,
          possible > 0 else {
        return nil
    }
    return (earned / possible) * 100.0
}

public func calculationSource(_ course: Course) -> SourceCourse {
    guard !course.removed.isEmpty else { return course.asSourceCourse }
    let removed = Set(course.removed)
    var source = course.asSourceCourse
    source.assignments = course.assignments.filter { !removed.contains($0.id) }
    return source
}

public func normalize(_ input: String) -> String {
    let isASCII = input.utf8.allSatisfy { $0 < 128 }
    if isASCII {
        var result = ""
        result.reserveCapacity(input.count)
        var inSpace = true
        for scalar in input.lowercased().unicodeScalars {
            let v = scalar.value
            if (v >= 97 && v <= 122) || (v >= 48 && v <= 57) {
                result.unicodeScalars.append(scalar)
                inSpace = false
            } else if !inSpace {
                result.append(" ")
                inSpace = true
            }
        }
        if result.last == " " { result.removeLast() }
        return result
    }
    let decomposed = input.decomposedStringWithCanonicalMapping
    var stripped = ""
    stripped.reserveCapacity(decomposed.count)
    for scalar in decomposed.unicodeScalars {
        if scalar.properties.generalCategory == .nonspacingMark ||
            scalar.properties.generalCategory == .spacingMark ||
            scalar.properties.generalCategory == .enclosingMark {
            continue
        }
        stripped.unicodeScalars.append(scalar)
    }
    let lowered = stripped.lowercased()
    var result = ""
    result.reserveCapacity(lowered.count)
    var inSpace = true
    for scalar in lowered.unicodeScalars {
        let cat = scalar.properties.generalCategory
        let isLetterOrNumber: Bool
        switch cat {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
             .decimalNumber, .letterNumber, .otherNumber:
            isLetterOrNumber = true
        default:
            isLetterOrNumber = false
        }
        if isLetterOrNumber {
            result.unicodeScalars.append(scalar)
            inSpace = false
        } else if !inSpace {
            result.append(" ")
            inSpace = true
        }
    }
    if result.last == " " { result.removeLast() }
    return result
}

public func formatDecimal(_ value: Double, maxFractionDigits: Int = 2, locale: Locale = .current) -> String {
    let formatter = NumberFormatter()
    formatter.locale = locale
    formatter.numberStyle = .decimal
    formatter.minimumFractionDigits = 0
    formatter.maximumFractionDigits = maxFractionDigits
    return formatter.string(from: NSNumber(value: value)) ?? String(format: "%.\(maxFractionDigits)f", value)
}

public func percentText(_ n: Double?, digits: Int = 2, locale: Locale = .current) -> String {
    guard let n, n.isFinite else { return "—" }
    return "\(formatDecimal(n, maxFractionDigits: digits, locale: locale))%"
}

public func pointsText(_ n: Double?, locale: Locale = .current) -> String {
    guard let n, n.isFinite else { return "—" }
    return formatDecimal(n, maxFractionDigits: 2, locale: locale)
}

private let scoreInputRegex = try! NSRegularExpression(
    pattern: "^[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[+-]?\\d+)?$",
    options: [.caseInsensitive]
)

public func scoreInput(_ input: String) -> Double? {
    let t = input
        .trimmingCharacters(in: .whitespacesAndNewlines)
        .replacingOccurrences(of: "−", with: "-")
        .replacingOccurrences(of: ",", with: ".")
    let range = NSRange(t.startIndex..<t.endIndex, in: t)
    guard scoreInputRegex.firstMatch(in: t, options: [], range: range) != nil,
          let value = Double(t),
          value.isFinite else {
        return nil
    }
    return value
}

public func recent(_ rows: [Assignment]) -> [Assignment] {
    var titles: [String: String] = [:]
    func normalizedTitle(_ title: String) -> String {
        if let cached = titles[title] { return cached }
        let value = normalize(title)
        titles[title] = value
        return value
    }
    return rows.filter(graded).sorted { a, b in
        let ua = a.updated ?? -.infinity
        let ub = b.updated ?? -.infinity
        if ua != ub { return ub < ua }
        let da = a.due ?? -.infinity
        let db = b.due ?? -.infinity
        if da != db { return db < da }
        let ta = normalizedTitle(a.title)
        let tb = normalizedTitle(b.title)
        if ta != tb { return ta < tb }
        return a.id < b.id
    }
}

public func updateAge(date: Double?, now: Double = Date().timeIntervalSince1970 * 1000) -> UpdateAge? {
    guard let date, date.isFinite else { return nil }
    let elapsed = max(0, now - date)
    let h = elapsed / 3_600_000.0
    if h < 0.5 {
        return UpdateAge(text: "updated recently", fresh: true)
    }
    let count: Int
    let unit: String
    if h < 23.5 {
        count = Int(h.rounded())
        unit = "hour"
    } else if elapsed > 30 * 86_400_000.0 {
        count = max(1, Int(floor(elapsed / (30 * 86_400_000.0))))
        unit = "month"
    } else {
        count = max(1, Int((elapsed / 86_400_000.0).rounded()))
        unit = "day"
    }
    return UpdateAge(
        text: "updated \(count) \(unit)\(count == 1 ? "" : "s") ago",
        fresh: h < 24
    )
}
