import Foundation

public func deduplicateAssignments(_ rows: [Assignment], schoology: Bool) -> [Assignment] {
    func latest(_ input: [Assignment], by key: (Assignment) -> String) -> [Assignment] {
        var indices: [String: Int] = [:]
        var output: [Assignment] = []
        for row in input {
            let k = key(row)
            if let i = indices[k] {
                if (row.updated ?? -.infinity) >= (output[i].updated ?? -.infinity) { output[i] = row }
            } else {
                indices[k] = output.count
                output.append(row)
            }
        }
        return output
    }
    let byID = latest(rows, by: \.id)
    return schoology ? latest(byID) { $0.fields["matched_item"] ?? $0.id } : byID
}

private func matchedKeys(_ row: Assignment) -> [String] {
    [row.fields["matched_item"], row.fields["matched_item_alias"]].compactMap { $0 }.filter { !$0.isEmpty }
}

private func compatibleAlias(_ a: Assignment, _ b: Assignment) -> Bool {
    (a.score.possible == nil || b.score.possible == nil || a.score.possible == b.score.possible)
        && (a.categoryID == nil || b.categoryID == nil || a.categoryID == b.categoryID)
}

public func aliasRemap(_ previous: Course, next: Course) -> [String: String] {
    guard isSchoology(previous), isSchoology(next), previous.id == next.id else { return [:] }
    let live = Set(next.assignments.map(\.id))
    var byMatch: [String: [Int]] = [:], remap: [String: String] = [:]
    for (i, a) in next.assignments.enumerated() {
        for k in matchedKeys(a) { byMatch[k, default: []].append(i) }
    }
    let prefix = next.id + ":"
    for row in previous.assignments where !live.contains(row.id) {
        var matches = Set(matchedKeys(row).flatMap { byMatch[$0] ?? [] })
        if row.id.hasPrefix(prefix) {
            let key = String(row.id.dropFirst(prefix.count))
            for i in byMatch[key] ?? [] {
                let item = row.fields["matched_item"]
                if (item ?? "").isEmpty || item == next.assignments[i].fields["matched_item"] { matches.insert(i) }
            }
        }
        let compatible = matches.filter { compatibleAlias(row, next.assignments[$0]) }
        if compatible.count == 1, let i = compatible.first { remap[row.id] = next.assignments[i].id }
    }
    return remap
}

public func resolveGrades(_ input: [SourceCourse]) -> [SourceCourse] {
    var rows = input.map { source in
        var c = source
        c.catalog = nil
        c.assignments = deduplicateAssignments(c.assignments, schoology: isSchoology(c))
        if c.fields["grade_basis"] == "calculated" {
            c.grade.percent = nil
            c.fields["grade_basis"] = nil
        }
        if !hasGrade(c.grade), let n = safelyCalculate(c) {
            c.grade.percent = n
            c.fields["grade_basis"] = "calculated"
        }
        return c
    }
    for i in rows.indices where descriptor(rows[i]).kind == .semester && !hasGrade(rows[i].grade) {
        let children = semesterComponents(rows[i], all: rows)
        guard !children.isEmpty,
            children.allSatisfy({ $0.grade.percent?.isFinite == true && validWeight($0.term.weight) })
        else { continue }
        let weight = children.reduce(0.0) { $0 + $1.term.weight! }
        guard weight > 0, weight.isFinite else { continue }
        let percent = children.reduce(0.0) { $0 + $1.grade.percent! * $1.term.weight! } / weight
        guard percent.isFinite else { continue }
        rows[i].grade.percent = percent
        rows[i].fields["grade_basis"] = "calculated"
    }
    return rows
}

private func restoredAssignments(_ source: SourceCourse, _ old: [Assignment]) -> [Assignment] {
    let saved = Dictionary(old.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
    var byMatch: [String: Assignment] = [:]
    for row in old {
        if let key = row.fields["matched_item"], !key.isEmpty { byMatch[key] = row }
    }
    var live = Set(source.assignments.map(\.id))
    return source.assignments.map { row in
        var prior = saved[row.id]
        if prior == nil, isSchoology(source), let key = row.fields["matched_item"], !key.isEmpty {
            if let match = byMatch[key], !live.contains(match.id) {
                prior = match
            } else {
                for alias in matchedKeys(row) {
                    guard let match = saved[source.id + ":" + alias], !live.contains(match.id),
                        (match.fields["matched_item"] ?? "").isEmpty || match.fields["matched_item"] == key,
                        compatibleAlias(match, row)
                    else { continue }
                    prior = match
                    break
                }
            }
        }
        guard let prior else { return row }
        live.insert(prior.id)
        var result = row
        result.id = prior.id
        if !hasTitle(row) && hasTitle(prior) { result.title = prior.title }
        return result
    }
}

private func changed(_ grade: Grade, _ provider: String, _ last: GradeObservation?) -> Bool {
    guard let last, last.provider == provider, last.grade.letter == grade.letter else { return true }
    if let a = grade.percent, let b = last.grade.percent { return abs(a - b) + 1e-9 >= 0.01 }
    return (grade.percent == nil) != (last.grade.percent == nil)
}

public func reconcile(
    _ input: [SourceCourse], previous: [Course] = [], now: Double = floor(Date().timeIntervalSince1970 * 1000)
) -> [Course] {
    let sources = Dictionary(input.map { ($0.id, $0) }, uniquingKeysWith: { $0.fetched <= $1.fetched ? $1 : $0 })
    let saved = Dictionary(previous.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
    let rows = resolveGrades(sources.values.sorted { jsLocaleCompare($0.id, $1.id) < 0 })
    return rows.enumerated().map { index, source in
        let old = saved[source.id]
        var course = Course(
            source: source, history: old?.history ?? [], hidden: old?.hidden ?? false,
            order: old?.order ?? index, removed: old?.removed ?? [])
        course.assignments = restoredAssignments(source, old?.assignments ?? [])
        let provider = source.fields["provider"] ?? "schoology"
        if source.fields["grade_basis"] != "calculated", hasGrade(source.grade),
            changed(source.grade, provider, course.history.last)
        {
            course.history.append(
                GradeObservation(id: UUID().uuidString.lowercased(), date: now, grade: source.grade, provider: provider))
        }
        return course
    }.sorted(by: courseOrder)
}
