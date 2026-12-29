import Foundation
import os

public enum PeriodKind: String, Hashable, Sendable {
    case quarter, semester, exam, year, other
}

public struct TermDescriptor: Hashable, Sendable {
    public let kind: PeriodKind
    public let ordinal: Int?
    public let label: String
    public let start: Double?
    public let end: Double?
}

public struct QuarterEstimate: Hashable, Sendable {
    public let percent: Double
    public let digits: Int
    public let blankExam: Bool
    public let semester: String
}

public struct PercentDelta: Hashable, Sendable {
    public var percent: Double
    public var delta: Double?
    public init(percent: Double, delta: Double? = nil) {
        self.percent = percent
        self.delta = delta
    }
}

let dayMilliseconds = 86_400_000.0

func parseYmdMs(_ ymd: String) -> Double? {
    guard ymd.utf8.count == 10 else { return nil }
    let parts = ymd.split(separator: "-")
    guard parts.count == 3, let year = Int(parts[0]), let month = Int(parts[1]), let d = Int(parts[2]),
        validCalendarDate(year: year, month: month, day: d)
    else { return nil }
    let y = year - (month <= 2 ? 1 : 0)
    let era = y < 0 ? -1 : y / 400
    let yearOfEra = y - era * 400
    let dayOfYear = (153 * (month > 2 ? month - 3 : month + 9) + 2) / 5 + d - 1
    let days = era * 146097 + yearOfEra * 365 + yearOfEra / 4 - yearOfEra / 100 + dayOfYear
    return Double(days - 719468) * dayMilliseconds
}

private struct TermCache<Value: Sendable>: Sendable {
    private let entries = OSAllocatedUnfairLock(initialState: [String: Value]())

    func value(for key: String, parse: () -> Value) -> Value {
        if let cached = entries.withLock({ $0[key] }) { return cached }
        let value = parse()
        entries.withLock { cache in
            if cache.count >= 512 { cache.removeAll(keepingCapacity: true) }
            cache[key] = value
        }
        return value
    }
}

private let dateCache = TermCache<[Double]>()
private let termCache = TermCache<(PeriodKind, Int?)>()

public func titleDates(_ s: String) -> [Double] {
    guard s.utf16.count >= 21, s.contains("-") else { return [] }
    return dateCache.value(for: s) {
        let matches = s.matches(of: /[0-9]{4}-[0-9]{2}-[0-9]{2}/)
        guard matches.count == 2, let a = parseYmdMs(String(matches[0].output)),
            let b = parseYmdMs(String(matches[1].output)), a <= b
        else { return [] }
        return [a, b]
    }
}

private func parseTermName(_ name: String) -> (PeriodKind, Int?) {
    let n = normalize(name)
    var kind: PeriodKind = .other
    var ordinal: Int?
    if n.hasPrefix("exam") || n.hasPrefix("midterm") {
        kind = .exam
    } else if let m = n.firstMatch(of: /^(s|semester|q|quarter)\s*([1-9][0-9]*)(?![a-z0-9_])/) {
        kind = m.1.hasPrefix("s") ? .semester : .quarter
        ordinal = Int(m.2)
    } else if n == "final" || n.contains("year") {
        kind = .year
    }
    return (kind, ordinal)
}

public func descriptor<C: CourseLike>(_ c: C) -> TermDescriptor {
    let name = c.term.name
    let (parsed, ordinal) = termCache.value(for: name) { parseTermName(name) }
    let kind = c.fields["period_kind"].flatMap(PeriodKind.init(rawValue:)) ?? parsed
    let label =
        switch kind {
        case .quarter: ordinal.map { "Q\($0)" } ?? "Quarter"
        case .semester: ordinal.map { "S\($0)" } ?? "Semester"
        case .exam: "Exam"
        case .year: "Overall"
        case .other: name
        }
    let dates = titleDates(name)
    return TermDescriptor(
        kind: kind, ordinal: ordinal, label: label,
        start: c.term.start ?? dates.first, end: c.term.end ?? dates.last)
}

public func day(_ n: Double) -> Double { floor(n / dayMilliseconds) }

private func dateOnly<C: CourseLike>(_ c: C, _ end: Bool) -> Bool {
    if let field = c.fields[end ? "period_end_date_only" : "period_start_date_only"] { return field == "true" }
    let dates = titleDates(c.term.name)
    let titleDate = end ? dates.last : dates.first
    let explicit = end ? c.term.end : c.term.start
    return titleDate != nil && (explicit == nil || titleDate == explicit)
}

public func boundary<C: CourseLike>(_ c: C, end: Bool) -> Double? {
    let explicit = end ? c.term.end : c.term.start
    guard let v = explicit ?? (end ? titleDates(c.term.name).last : titleDates(c.term.name).first) else { return nil }
    return dateOnly(c, end) ? localDay(v, end: end) : v
}

public func localDay(_ v: Double, end: Bool = false) -> Double {
    guard abs(v) <= 8.64e15 else { return .nan }
    var utc = Calendar(identifier: .gregorian)
    utc.timeZone = .gmt
    var parts = utc.dateComponents(
        [.year, .month, .day], from: Date(timeIntervalSince1970: v.rounded(.towardZero) / 1000))
    if let year = parts.year, year < 100 { parts.year = year + 1900 }
    if end { parts.day = (parts.day ?? 0) + 1 }
    var local = Calendar.current
    if local.identifier != .gregorian {
        local = Calendar(identifier: .gregorian)
        local.timeZone = .current
    }
    guard let date = local.date(from: parts) else { return .nan }
    return date.timeIntervalSince1970 * 1000
}

public func contains<C: CourseLike>(_ c: C, now: Double = floor(Date().timeIntervalSince1970 * 1000)) -> Bool {
    guard let a = boundary(c, end: false), let b = boundary(c, end: true) else { return false }
    return a <= now && (dateOnly(c, true) ? now < b : now <= b)
}

public func lastHistoryMillisecond<C: CourseLike>(_ c: C) -> Double? {
    boundary(c, end: true).map { dateOnly(c, true) ? $0 - 1 : $0 }
}

public func includesHistory<C: CourseLike>(_ c: C, date: Double) -> Bool {
    lastHistoryMillisecond(c).map { date <= $0 } ?? false
}

public func physicalKey<C: CourseLike>(_ c: C) -> String {
    c.fields["physical_key"] ?? c.fields["grade_section_id"] ?? c.fields["section_id"] ?? c.id
}

public func related<C: CourseLike>(_ c: C, all: [C]) -> [C] {
    let key = physicalKey(c)
    return all.filter { physicalKey($0) == key }
}

public func ordered<C: CourseLike>(_ all: [C]) -> [C] {
    all.map { ($0, descriptor($0)) }.sorted { a, b in
        let x = a.1, y = b.1
        let start = x.start ?? -.infinity, other = y.start ?? -.infinity
        if start != other { return start < other }
        if x.kind != y.kind { return x.kind.rawValue < y.kind.rawValue }
        if (x.ordinal ?? 0) != (y.ordinal ?? 0) { return (x.ordinal ?? 0) < (y.ordinal ?? 0) }
        return jsLocaleCompare(a.0.id, b.0.id) < 0
    }.map(\.0)
}

private func containsPeriod<C: CourseLike>(_ outer: C, _ inner: C) -> Bool {
    let x = descriptor(outer), y = descriptor(inner)
    guard let a = x.start, let b = x.end, let c = y.start, let d = y.end else { return false }
    if dateOnly(outer, false) && dateOnly(inner, false) {
        guard day(a) <= day(c) else { return false }
    } else if !(boundary(outer, end: false)! <= boundary(inner, end: false)!) {
        return false
    }
    if dateOnly(outer, true) && dateOnly(inner, true) { return day(b) >= day(d) }
    let cutoff = boundary(outer, end: true)!, end = boundary(inner, end: true)!
    return dateOnly(outer, true) ? end < cutoff : end <= cutoff
}

public func semester<C: CourseLike>(_ c: C, all: [C]) -> C? {
    if descriptor(c).kind == .semester { return c }
    let matches = related(c, all: all).filter { descriptor($0).kind == .semester && containsPeriod($0, c) }
    return matches.count == 1 ? matches[0] : nil
}

public func overall<C: CourseLike>(_ c: C, all: [C]) -> C { semester(c, all: all) ?? c }

public func latestGradeUpdate<C: CourseLike>(_ c: C, all: [C]) -> Double? {
    let summary = overall(c, all: all)
    let siblings = descriptor(summary).kind == .semester ? related(summary, all: all) : [summary]
    var latest: Double?
    for p in siblings where p.id == summary.id || overall(p, all: siblings).id == summary.id {
        for a in p.assignments where graded(a) {
            if let t = a.updated, t.isFinite { latest = max(latest ?? -.infinity, t) }
        }
    }
    return latest
}

public func assignmentPeriods<C: CourseLike>(_ c: C, all: [C]) -> [C] {
    let rows = Dictionary(grouping: ordered(related(c, all: all))) { descriptor($0).kind }
    for kind in [PeriodKind.quarter, .semester, .other, .year] {
        guard let group = rows[kind] else { continue }
        if kind == .other && group.contains(where: { descriptor($0).start == nil || descriptor($0).end == nil }) {
            continue
        }
        return group
    }
    return []
}

public func exams<C: CourseLike>(_ c: C, all: [C]) -> [C] {
    guard descriptor(c).kind == .quarter else { return [] }
    let siblings = related(c, all: all)
    return ordered(
        siblings.filter { x in
            guard descriptor(x).kind == .exam else { return false }
            let containers = siblings.filter { descriptor($0).kind == .quarter && containsPeriod($0, x) }
            return containers.count == 1 && containers[0].id == c.id
        })
}

private func hasGradedWork<C: CourseLike>(_ c: C) -> Bool {
    c.assignments.contains { graded($0) && !$0.excluded && !$0.score.excused }
}

func hasGrade(_ g: Grade) -> Bool { g.percent != nil || !(g.letter ?? "").isEmpty }

private func ungradedPeriod<C: CourseLike>(_ c: C) -> Bool {
    !hasGrade(c.grade) && c.fields["unsupported_overall_scale"] != "true" && c.fields["overall_override"] != "true"
        && !hasGradedWork(c)
}

private func blankExam<C: CourseLike>(_ c: C) -> Bool {
    descriptor(c).kind == .exam && ungradedPeriod(c)
}

public func semesterComponents<C: CourseLike>(_ s: C, all: [C]) -> [C] {
    let siblings = related(s, all: all)
    return siblings.filter {
        [.quarter, .exam].contains(descriptor($0).kind) && $0.term.weight != 0 && !blankExam($0)
            && semester($0, all: siblings)?.id == s.id
    }
}

func validWeight(_ weight: Double?) -> Bool { weight.map { $0.isFinite && $0 >= 0 } ?? false }

public func projectSemester<C: CourseLike>(_ s: C, all: [C], edits: [String: PercentDelta?]) -> PercentDelta? {
    guard let reported = s.grade.percent, reported.isFinite else { return nil }
    let overridden = s.fields["overall_override"] == "true"
    var baselineWeight = 0.0, baselinePoints = 0.0, addedWeight = 0.0, changedPoints = 0.0
    var changed = false
    for p in semesterComponents(s, all: all) {
        let projection = edits[p.id] ?? nil
        if edits.keys.contains(p.id) {
            guard projection != nil else { return nil }
            changed = true
        }
        if let actual = p.grade.percent {
            guard actual.isFinite, let w = p.term.weight, validWeight(w),
                overridden || p.fields["overall_override"] != "true",
                projection == nil || projection?.delta != nil
            else { return nil }
            baselineWeight += w
            baselinePoints += w * actual
            changedPoints += w * (projection?.delta ?? 0)
        } else {
            guard !overridden, ungradedPeriod(p) else { return nil }
            guard let projection else { continue }
            guard let w = p.term.weight, validWeight(w) else { return nil }
            addedWeight += w
            changedPoints += w * projection.percent
        }
    }
    guard changed, baselineWeight > 0, (baselineWeight + addedWeight).isFinite else { return nil }
    let baseline = baselinePoints / baselineWeight
    if !overridden && abs(baseline - reported) > 0.15 + 1e-9
        && !(isSchoology(s) && reported.rounded() == reported && jsRound(baseline) == reported)
    {
        return nil
    }
    let delta = (changedPoints - baseline * addedWeight) / (baselineWeight + addedWeight)
    let percent = reported + delta
    return percent.isFinite && delta.isFinite ? PercentDelta(percent: percent, delta: delta) : nil
}

public func estimateQuarter<C: CourseLike>(_ c: C, all: [C]) -> QuarterEstimate? {
    guard descriptor(c).kind == .quarter, !hasGrade(c.grade), c.fields["unsupported_overall_scale"] != "true",
        c.fields["overall_override"] != "true", c.assignments.contains(where: hasTitle),
        let s = semester(c, all: all), s.fields["grade_basis"] != "calculated",
        s.fields["overall_override"] != "true", let reported = s.grade.percent, !hasGradedWork(s)
    else { return nil }
    let children = ordered(
        related(s, all: all).filter {
            [.quarter, .exam].contains(descriptor($0).kind) && semester($0, all: all)?.id == s.id
        })
    let quarters = children.filter { descriptor($0).kind == .quarter }
    guard quarters.count == 2, quarters.contains(where: { $0.id == c.id }),
        Set(quarters.map { descriptor($0).ordinal }).count == 2,
        children.allSatisfy({ blankExam($0) || validWeight($0.term.weight) }),
        let weight = c.term.weight, weight > 0
    else { return nil }
    let a = descriptor(quarters[0]), b = descriptor(quarters[1]), d = descriptor(s)
    guard let a1 = a.start, let a2 = a.end, let b1 = b.start, let b2 = b.end,
        let start = d.start, let end = d.end, day(a1) == day(start), day(b2) == day(end),
        day(a2) + 1 == day(b1)
    else { return nil }
    var total = weight, known = 0.0, sum = 0.0, blank = false
    for child in children where child.id != c.id {
        if blankExam(child) {
            if child.term.weight != 0 { blank = true }
            continue
        }
        guard let w = child.term.weight, w != 0 else { continue }
        guard let percent = child.grade.percent, child.fields["grade_basis"] != "calculated",
            child.fields["overall_override"] != "true"
        else { return nil }
        total += w
        known += w
        sum += w * percent
    }
    guard known > 0, abs(reported - sum / known) > 0.005 else { return nil }
    let value = (reported * total - sum) / weight
    let uncertainty = (0.01 * (total + known)) / weight
    guard value.isFinite, value >= 0, uncertainty.isFinite, uncertainty < 0.5 else { return nil }
    return QuarterEstimate(percent: value, digits: uncertainty < 0.05 ? 1 : 0, blankExam: blank, semester: d.label)
}

public func visibleCourses(_ all: [Course], now: Double = floor(Date().timeIntervalSince1970 * 1000)) -> [Course] {
    let providers = Dictionary(grouping: all) { $0.fields["provider"] ?? "schoology" }
    return providers.values.flatMap { visibleProviderCourses($0, now) }.sorted(by: courseOrder)
}

private func visibleProviderCourses(_ all: [Course], _ now: Double) -> [Course] {
    let terms = Dictionary(all.map { ($0.id, descriptor($0)) }, uniquingKeysWith: { _, last in last })
    func stamp(_ c: Course) -> Double { terms[c.id]?.start ?? -.infinity }
    let rows = all.sorted { a, b in
        if stamp(a) != stamp(b) { return stamp(a) > stamp(b) }
        let cmp = jsLocaleCompare(a.term.name, b.term.name)
        return cmp != 0 ? cmp > 0 : courseOrder(a, b)
    }
    let active = rows.filter { contains($0, now: now) }
    let ids = Set(active.map(\.id))
    guard
        let anchor = active.first(where: { terms[$0.id]?.kind == .quarter }) ?? active.first ?? rows.first(where: {
            (boundary($0, end: false) ?? -.infinity) <= now && hasGrade($0.grade)
        }) ?? rows.first,
        let selected = terms[anchor.id]
    else { return [] }
    var groups: [String: [Course]] = [:]
    for c in all where !c.hidden {
        let d = terms[c.id]!
        if let a = selected.start, let b = selected.end, let x = d.start, let y = d.end, a > y || x > b { continue }
        if c.term.name != anchor.term.name
            && (d.kind != selected.kind || d.ordinal != selected.ordinal || d.kind == .other)
        {
            continue
        }
        groups[physicalKey(c), default: []].append(c)
    }
    func eligible(_ c: Course) -> Bool { !c.hidden && terms[c.id]?.kind != .exam && !ungradedPeriod(c) }
    let matching = Set(groups.keys)
    for c in active where !matching.contains(physicalKey(c)) && eligible(c) {
        groups[physicalKey(c), default: []].append(c)
    }
    let covered = Set(groups.keys)
    var latest: [String: Double] = [:]
    for c in rows {
        let key = physicalKey(c)
        guard !covered.contains(key), eligible(c), (boundary(c, end: false) ?? -.infinity) <= now,
            (boundary(c, end: true) ?? .infinity) >= now - 210 * dayMilliseconds,
            stamp(c) >= (latest[key] ?? -.infinity)
        else { continue }
        latest[key] = stamp(c)
        groups[key, default: []].append(c)
    }
    func rank(_ c: Course) -> Int {
        let base = [PeriodKind.exam, .year, .semester].contains(terms[c.id]!.kind) ? 0 : 8
        return base + (hasGrade(c.grade) ? 4 : 0) + (c.assignments.contains(where: graded) ? 2 : 0)
    }
    return groups.values.compactMap { group in
        let dated = group.filter { ids.contains($0.id) }
        let pool = dated.isEmpty ? group : dated
        let matching = pool.filter { $0.term.id == anchor.term.id }
        return (matching.isEmpty ? pool : matching).min { a, b in
            if rank(a) != rank(b) { return rank(a) > rank(b) }
            if stamp(a) != stamp(b) { return stamp(a) > stamp(b) }
            return courseOrder(a, b)
        }
    }
}
