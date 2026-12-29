import Foundation

public enum CalculationError: String, Error, Sendable {
    case unknownRules, incompleteData, invalidInput, noGradedAssignments, zeroPointPercentage
}

public struct ConfiguredCategoryWeights: Hashable, Sendable {
    public let weights: [String: Double]
    public let total: Double
}

public struct CourseProjection: Hashable, Sendable {
    public let base: Course
    public let separateSemester: Bool
    public let hasChanges: Bool
    public let periodProjection: PercentDelta?
    public let periodProblem: CalculationError?
    public let overallProjection: PercentDelta?
}

func jsRound(_ x: Double) -> Double {
    let lower = floor(x)
    return x - lower >= 0.5 ? lower + 1 : lower
}

private func finiteGrade(_ n: Double, _ denominator: Double) throws(CalculationError) -> Double {
    guard n.isFinite, denominator.isFinite else { throw .invalidInput }
    return n
}

private struct Accumulator {
    let method: CategoryMethod
    var earned = 0.0
    var possible = 0.0

    mutating func add(_ a: Assignment) throws(CalculationError) {
        if method == .percent && a.score.possible == 0 { throw .zeroPointPercentage }
        guard let value = method == .percent ? scorePercent(a) : a.score.earned else { throw .incompleteData }
        earned += value * a.multiplier
        possible += (method == .percent ? 1 : a.score.possible!) * a.multiplier
    }

    func value() throws(CalculationError) -> Double {
        if method == .points && possible <= 0 { throw .noGradedAssignments }
        return try finiteGrade(method == .points ? earned / possible * 100 : earned / possible, possible)
    }
}

private func aggregate(_ rows: [Assignment], _ method: CategoryMethod) throws(CalculationError) -> Double {
    var total = Accumulator(method: method)
    for row in rows { try total.add(row) }
    return try total.value()
}

private func normalizeScenario<C: CourseLike>(_ c: C, _ h: Scenario) -> Scenario {
    let rows = Dictionary((c.assignments + h.added).map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
    var result = h
    result.scores = h.scores.filter { id, value in
        guard let row = rows[id], value.isFinite else { return false }
        return row.score.earned.map { abs($0 - value) > 1e-9 } ?? true
    }
    result.possiblePoints = h.possiblePoints?.filter { id, value in
        rows[id] != nil && value.isFinite && value >= 0 && rows[id]?.score.possible != value
    }
    result.ignored = h.ignored.filter { rows[$0] != nil }
    return result
}

public func configuredCategoryWeights<C: CourseLike>(_ c: C) -> ConfiguredCategoryWeights {
    let categories = c.method == .weightedCategories ? c.categories.filter { !$0.excluded } : []
    var weights: [String: Double] = [:], total = 0.0
    for category in categories {
        guard let weight = category.weight, validWeight(weight) else { continue }
        weights[category.id] = weight
        total += weight
    }
    if total == 0 { weights.removeAll() }
    return ConfiguredCategoryWeights(
        weights: weights, total: weights.count == categories.count && total.isFinite ? total : 0)
}

private func contributes<C: CourseLike>(_ c: C, _ k: Category) -> Bool {
    !k.excluded && (c.method != .weightedCategories || k.weight != 0)
}

private func includedRows<C: CourseLike>(_ c: C, _ rows: [Assignment], _ h: Scenario) -> [Assignment] {
    let ignored = Set(h.ignored)
    let excluded = Set(c.categories.filter { !contributes(c, $0) }.map(\.id))
    return (rows + h.added).filter {
        !ignored.contains($0.id) && !$0.excluded && !$0.score.excused && $0.categoryID.map(excluded.contains) != true
    }
}

public func contributingRows<C: CourseLike>(_ c: C, _ h: Scenario = .empty()) -> [Assignment] {
    includedRows(c, c.assignments, h)
}

private func calculationRows<C: CourseLike>(_ c: C, _ input: [Assignment], _ h: Scenario) throws(CalculationError)
    -> [Assignment]
{
    let included = includedRows(c, input, h).map { a in
        var row = a
        row.score = scenarioScore(a.score, earned: h.scores[a.id], possible: h.possiblePoints?[a.id])
        return row
    }
    if included.contains(where: { graded($0) && $0.score.earned == nil }) { throw .incompleteData }
    let rows = included.filter { $0.score.earned != nil && ($0.score.earned != 0 || $0.score.possible != 0) }
    for row in rows {
        guard row.score.earned?.isFinite == true, validWeight(row.score.possible),
            row.multiplier.isFinite, row.multiplier > 0
        else { throw .invalidInput }
    }
    if rows.isEmpty { throw .noGradedAssignments }
    return rows
}

private func validDrop(_ k: Category) -> Bool { (0...9_007_199_254_740_991).contains(k.dropLowest) }

public func calculate<C: CourseLike>(_ c: C, _ h: Scenario = .empty()) throws(CalculationError) -> Double {
    guard c.method != .unknown else { throw .unknownRules }
    let rows = try calculationRows(c, c.assignments, h)
    let direct = CategoryMethod(rawValue: c.method.rawValue)
    let categories = c.categories.filter { contributes(c, $0) }
    if let direct {
        guard categories.allSatisfy(validDrop) else { throw .invalidInput }
        if !categories.contains(where: { $0.dropLowest > 0 }) { return try aggregate(rows, direct) }
    }
    let groups = Dictionary(grouping: rows, by: \.categoryID)
    let ids = Set(categories.map(\.id))
    guard groups.keys.allSatisfy({ $0.map(ids.contains) == true }) else { throw .incompleteData }
    var kept: [Assignment] = []
    var sum = 0.0, weight = 0.0
    for category in categories {
        guard var group = groups[category.id] else { continue }
        guard validDrop(category) else { throw .invalidInput }
        if category.dropLowest > 0 {
            group.sort { (scorePercent($0) ?? .infinity) < (scorePercent($1) ?? .infinity) }
            group = Array(group.dropFirst(category.dropLowest))
        }
        if group.isEmpty { continue }
        if direct != nil {
            kept += group
        } else {
            guard let w = c.method == .equalCategories ? 1 : category.weight, validWeight(w) else {
                throw .unknownRules
            }
            sum += try aggregate(group, category.method) * w
            weight += w
        }
    }
    if let direct, !kept.isEmpty { return try aggregate(kept, direct) }
    guard weight > 0 else { throw .noGradedAssignments }
    return try finiteGrade(sum / weight, weight)
}

private struct PrefixGroup {
    let weight: Double?
    var total: Accumulator
    var seen = false
    var value: Double?
}

public func calculatePrefixes<C: CourseLike>(_ c: C, ordered: [Assignment]) throws(CalculationError) -> [Double?]? {
    let categories = c.categories.filter { contributes(c, $0) }
    guard c.method != .unknown, !categories.contains(where: { $0.dropLowest != 0 }) else { return nil }
    let included = Set(try calculationRows(c, ordered, .empty()))
    var result: [Double?] = []
    if let direct = CategoryMethod(rawValue: c.method.rawValue) {
        var total = Accumulator(method: direct)
        var value: Double?
        for row in ordered {
            if included.contains(row) {
                try total.add(row)
                value = try? total.value()
            }
            result.append(value)
        }
        return result
    }
    var groups: [String: PrefixGroup] = [:]
    for k in categories {
        groups[k.id] = PrefixGroup(
            weight: c.method == .equalCategories ? 1 : k.weight, total: Accumulator(method: k.method))
    }
    for row in included {
        guard let id = row.categoryID, validWeight(groups[id]?.weight) else { return nil }
    }
    var sum = 0.0, weight = 0.0, incomplete = 0
    for row in ordered {
        if included.contains(row), let id = row.categoryID, var group = groups[id], let w = group.weight {
            do { try group.total.add(row) } catch {
                return result + Array(repeating: nil, count: ordered.count - result.count)
            }
            let after = try? group.total.value()
            if !group.seen && after == nil { incomplete += 1 }
            if let after {
                if group.value == nil {
                    if group.seen { incomplete -= 1 }
                    weight += w
                }
                sum += (after - (group.value ?? 0)) * w
            }
            group.value = after
            group.seen = true
            groups[id] = group
        }
        let value = sum / weight
        result.append(incomplete == 0 && weight > 0 && weight.isFinite && value.isFinite ? value : nil)
    }
    return result
}

public func safelyCalculate<C: CourseLike>(_ c: C, _ h: Scenario = .empty()) -> Double? { try? calculate(c, h) }

func sourceCopy<C: CourseLike>(_ c: C) -> SourceCourse {
    SourceCourse(
        id: c.id, title: c.title, teacher: c.teacher, term: c.term, grade: c.grade, categories: c.categories,
        assignments: c.assignments, method: c.method, fetched: c.fetched, fields: c.fields,
        catalog: (c as? SourceCourse)?.catalog ?? (c as? Course)?.catalog)
}

public func reportedGradeSupportsTotalPoints<C: CourseLike>(_ c: C) -> Bool {
    guard c.method == .equalCategories, let reported = c.grade.percent,
        c.fields["grade_basis"] != "calculated", c.fields["overall_override"] != "true",
        c.fields["grade_rules_inferred"] != "true",
        c.categories.allSatisfy({ $0.method == .points && $0.dropLowest == 0 }),
        Set(c.assignments.map(\.id)).count == c.assignments.count
    else { return false }
    var points = sourceCopy(c)
    points.method = .points
    guard let total = safelyCalculate(points), jsRound(total * 100) == jsRound(reported * 100) else { return false }
    guard let category = safelyCalculate(c) else { return true }
    return jsRound(category * 100) != jsRound(reported * 100)
        && (reported.rounded() != reported || jsRound(category) != reported)
}

private func projectAssignments<C: CourseLike>(_ c: C, _ h: Scenario) throws(CalculationError) -> PercentDelta {
    let edited = try calculate(c, normalizeScenario(c, h))
    let delta = safelyCalculate(c).map { edited - $0 }
    var percent = edited
    if let reported = c.grade.percent, let delta { percent = reported + delta }
    guard percent.isFinite, delta?.isFinite != false else { throw .invalidInput }
    return PercentDelta(percent: percent, delta: delta)
}

public func hypothetical<C: CourseLike>(_ c: C, _ h: Scenario) -> PercentDelta? { try? projectAssignments(c, h) }

public func scenarioPeriods(_ base: Course, courses: [Course]) -> [Course] {
    guard descriptor(base).kind == .semester else { return [base] }
    let siblings = related(base, all: courses)
    return siblings.filter { overall($0, all: siblings).id == base.id }
}

public func projectCourse(_ course: Course, scenarios: [String: Scenario], courses: [Course]) -> CourseProjection {
    let base = overall(course, all: courses)
    var projections: [String: PercentDelta?] = [:]
    var problem: CalculationError?
    for period in scenarioPeriods(base, courses: courses) {
        guard let edit = scenarios[period.id], !edit.isEmpty else { continue }
        var source = calculationSource(period)
        if isSchoology(period) && reportedGradeSupportsTotalPoints(period) { source.method = .points }
        do {
            projections[period.id] = try projectAssignments(source, edit)
            if period.id == course.id { problem = nil }
        } catch {
            projections.updateValue(nil, forKey: period.id)
            if period.id == course.id { problem = error }
        }
    }
    var projected = projections[base.id] ?? nil
    if !projections.isEmpty
        && semesterComponents(base, all: courses).contains(where: { projections.keys.contains($0.id) })
    {
        projected = projections.keys.contains(base.id) ? nil : projectSemester(base, all: courses, edits: projections)
    }
    return CourseProjection(
        base: base, separateSemester: base.id != course.id, hasChanges: !projections.isEmpty,
        periodProjection: projections[course.id] ?? nil, periodProblem: problem, overallProjection: projected)
}

public func requiredFinal(_ current: Double, target: Double, weight: Double) throws(CalculationError) -> Double {
    guard current.isFinite, target.isFinite, weight.isFinite, current >= 0, target >= 0, weight > 0, weight <= 1 else {
        throw .invalidInput
    }
    let result = (target - current * (1 - weight)) / weight
    guard result.isFinite else { throw .invalidInput }
    if abs(result) <= 1e-9 { return 0 }
    if abs(result - 100) <= 1e-9 { return 100 }
    return result
}
