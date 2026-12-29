import Foundation

public typealias GpaScaleEntry = (letter: String, cutoff: Double, points: Double)

public let dublinScale: [GpaScaleEntry] = [
    ("A", 93, 4), ("A-", 90, 3.67), ("B+", 87, 3.33), ("B", 83, 3), ("B-", 80, 2.67),
    ("C+", 77, 2.33), ("C", 73, 2), ("C-", 70, 1.67), ("D+", 67, 1.33), ("D", 63, 1), ("D-", 60, 0.67), ("F", 0, 0),
]
public let osuScale: [GpaScaleEntry] = [
    ("A", 0, 4), ("A-", 0, 3.7), ("B+", 0, 3.3), ("B", 0, 3), ("B-", 0, 2.7), ("C+", 0, 2.3),
    ("C", 0, 2), ("C-", 0, 1.7), ("D+", 0, 1.3), ("D", 0, 1), ("E", 0, 0),
]
public let gpaLetters = dublinScale.map(\.letter)
public let osuLetters = osuScale.map(\.letter)

public struct GpaSemester: Hashable, Identifiable, Sendable {
    public let id: String
    public let course: SourceCourse

    public init(id: String, course: SourceCourse) {
        self.id = id
        self.course = course
    }
}

public struct GpaRow: Hashable, Sendable {
    public let key: String
    public let courseID: String
    public let title: String
    public let canProject: Bool
    public let suggested: CourseLevel
    public let override: GpaCourseSettings?
    public let reason: String?
    public let percent: Double?
    public let grade: String?
    public let inferredGrade: Bool
    public let conflict: Bool
    public let weightedPoints: Double?
    public let points: Double?
}

public struct GpaEstimate: Hashable, Sendable {
    public let rows: [GpaRow]
    public let incomplete: Int
    public let weighted: Double?
    public let unweighted: Double?
}

public func validSemesterCredits(_ value: Double?) -> Bool {
    guard let value else { return false }
    return value.isFinite && value > 0 && value <= 100
}

public func dublinGrade(_ percent: Double?) -> GpaScaleEntry? {
    guard let percent, percent.isFinite, percent >= 0 else { return nil }
    let rounded = jsRound(percent)
    return dublinScale.first { rounded >= $0.cutoff }
}

public func suggestLevel(_ title: String) -> CourseLevel {
    let name = normalize(title)
    let stripped = name.replacing(/\bpre[ -]+(?:ap|ib)\b/, with: "")
    if stripped.contains(/\b(?:ap|advanced placement|ib)\b/) { return .advanced }
    return name.contains(/\bhonou?rs\b/) ? .honors : .regular
}

private func jsonKey(_ values: [JSONValue]) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    return String(decoding: try! encoder.encode(values), as: UTF8.self)
}

private func semesterKey(_ c: SourceCourse) -> String? {
    let d = descriptor(c)
    guard d.kind == .semester else { return nil }
    if c.fields["provider"] == "carmen" {
        return jsonKey([
            "carmen", c.fields["provider_account"].map(JSONValue.string) ?? .null,
            c.fields["enrollment_term_id"].map(JSONValue.string) ?? .null,
        ])
    }
    let ordinal = d.ordinal.map { JSONValue.int(Int64($0)) } ?? .null
    if let start = d.start, let end = d.end {
        return jsonKey([
            ordinal, start.isFinite ? .double(day(start)) : .null, end.isFinite ? .double(day(end)) : .null,
        ])
    }
    return jsonKey([ordinal, .string(c.term.id)])
}

private func campusSemesterMatches(_ a: SourceCourse, _ b: SourceCourse) -> Bool {
    let providers = Set([a.fields["provider"] ?? "schoology", b.fields["provider"] ?? "schoology"])
    guard providers == ["campus", "schoology"] else { return false }
    let x = descriptor(a), y = descriptor(b)
    guard x.kind == .semester, y.kind == .semester, x.ordinal != nil, x.ordinal == y.ordinal,
        let x1 = x.start, let x2 = x.end, let y1 = y.start, let y2 = y.end
    else { return false }
    let duration = max(x2 - x1, y2 - y1)
    return duration > 0 && min(x2, y2) - max(x1, y1) >= duration * 0.75
}

private func semesterAssignments(_ courses: [SourceCourse]) -> (
    terms: [String: SourceCourse], assignments: [Int: String]
) {
    var terms: [String: SourceCourse] = [:], assignments: [Int: String] = [:]
    var campus: [(Int, String)] = []
    for (i, c) in courses.enumerated() {
        guard let key = semesterKey(c) else { continue }
        if c.fields["provider"] == "campus" {
            campus.append((i, key))
        } else {
            terms[key] = c
            assignments[i] = key
        }
    }
    let schoology = terms.filter { isSchoology($0.value) }
    let otherIDs = Set(terms.keys)
    for (i, key) in campus {
        let matches = schoology.filter { campusSemesterMatches(courses[i], $0.value) }
        if matches.count == 1 {
            assignments[i] = matches.first!.key
        } else {
            let id = otherIDs.contains(key) ? jsonKey(["campus", .string(key)]) : key
            terms[id] = courses[i]
            assignments[i] = id
        }
    }
    return (terms, assignments)
}

public func gpaSemesters<C: CourseLike>(_ courses: [C], now: Double = floor(Date().timeIntervalSince1970 * 1000))
    -> [GpaSemester]
{
    let terms = semesterAssignments(courses.map(sourceCopy)).terms
    return terms.compactMap { id, c -> GpaSemester? in
        guard (boundary(c, end: false) ?? -.infinity) <= now else { return nil }
        return GpaSemester(id: id, course: c)
    }.sorted { a, b in
        let x = descriptor(a.course), y = descriptor(b.course)
        if (x.start ?? -.infinity) != (y.start ?? -.infinity) {
            return (x.start ?? -.infinity) > (y.start ?? -.infinity)
        }
        if (x.ordinal ?? 0) != (y.ordinal ?? 0) { return (x.ordinal ?? 0) > (y.ordinal ?? 0) }
        return jsLocaleCompare(a.id, b.id) < 0
    }
}

private struct RosterEntry {
    let source: SourceCourse
    var semesters: [SourceCourse] = []
}

private func semesterRoster(_ courses: [SourceCourse], _ term: GpaSemester) -> [RosterEntry] {
    let bounds = descriptor(term.course)
    let assignments = semesterAssignments(courses).assignments
    let groups = Dictionary(grouping: courses.indices) { physicalKey(courses[$0]) }
    var roster: [RosterEntry] = [], indices: [String: Int] = [:]
    for (i, c) in courses.enumerated() {
        let d = descriptor(c), id = physicalKey(c)
        let isSemester = assignments[i] == term.id
        var isQuarter = false
        if d.kind == .quarter {
            let siblings = groups[id] ?? []
            if c.fields["provider"] == "campus", let parent = semester(c, all: siblings.map { courses[$0] }),
                let index = siblings.first(where: { courses[$0] == parent })
            {
                isQuarter = assignments[index] == term.id
            } else if let start = bounds.start, let end = bounds.end, let a = d.start, let b = d.end {
                isQuarter = day(a) >= day(start) && day(b) <= day(end)
            }
        }
        guard isSemester || isQuarter else { continue }
        if indices[id] == nil {
            indices[id] = roster.count
            roster.append(RosterEntry(source: c))
        }
        if isSemester { roster[indices[id]!].semesters.append(c) }
    }
    return roster
}

public func estimateGpa<C: CourseLike>(
    _ courses: [C], term: GpaSemester, settings: GpaSettings,
    projectedGrades: [String: String] = [:], policy: GpaPolicy = .dublin
) -> GpaEstimate {
    let scale = policy == .osu ? osuScale : dublinScale
    var weighted = 0.0, unweighted = 0.0, total = 0.0, incomplete = 0
    var rows: [GpaRow] = []
    for entry in semesterRoster(courses.map(sourceCopy), term) {
        let course = entry.semesters.count == 1 ? entry.semesters.first : nil
        let source = course ?? entry.source, title = source.title
        let key = jsonKey([.string(term.id), .string(physicalKey(source))])
        let override = settings.courses[key], suggested = suggestLevel(title), level = override?.level ?? suggested
        let reported = course?.grade.letter?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
            .replacingOccurrences(of: "−", with: "-")
        let nonGpa = ["S", "U", "P", "PASS", "NP", "WAIVED"].contains(reported ?? "")
        let canProject = override?.excluded != true && !nonGpa && entry.semesters.count <= 1
        let projection = canProject ? projectedGrades[key] : nil
        let mark =
            projection ?? (policy == .osu ? override?.letter : nil)
            ?? (policy == .osu && reported == "EN" ? "E" : reported)
        let hasMark = !(mark ?? "").isEmpty
        let percent = course?.grade.percent
        let inferred = policy == .dublin ? dublinGrade(percent) : nil
        let grade = hasMark ? scale.first { $0.letter == mark } : inferred
        let weight = settings.weighting == .equal ? 1 : override?.credits
        var reason: String?
        if override?.excluded == true {
            reason = "Excluded"
        } else if nonGpa {
            reason = "Non-GPA grade"
        } else if course == nil && (projection ?? "").isEmpty {
            reason = entry.semesters.isEmpty ? "No semester grade" : "Multiple semester grades"
        } else if grade == nil {
            reason = hasMark ? "Unsupported grade" : policy == .osu ? "Letter grade needed" : "No usable grade"
        } else if !validSemesterCredits(weight) {
            reason = "Credits needed"
        }
        let points = grade?.points
        let bonus =
            policy == .dublin && (points ?? 0) >= 1.67 ? (level == .advanced ? 1.0 : level == .honors ? 0.5 : 0) : 0
        if let reason {
            if reason != "Excluded" && reason != "Non-GPA grade" { incomplete += 1 }
        } else if let points, let weight {
            weighted += (points + bonus) * weight
            unweighted += points * weight
            total += weight
        }
        let conflict =
            (projection ?? "").isEmpty && hasMark && grade != nil && inferred != nil
            && grade?.letter != inferred?.letter
        rows.append(
            GpaRow(
                key: key, courseID: source.id, title: title, canProject: canProject, suggested: suggested,
                override: override,
                reason: reason, percent: percent, grade: mark ?? grade?.letter,
                inferredGrade: !hasMark && inferred != nil,
                conflict: conflict, weightedPoints: points.map { $0 + bonus }, points: points))
    }
    rows.sort { jsLocaleCompare($0.title, $1.title) < 0 }
    return GpaEstimate(
        rows: rows, incomplete: incomplete, weighted: total > 0 ? weighted / total : nil,
        unweighted: total > 0 ? unweighted / total : nil)
}
