import Foundation

private let badCampus = ProviderError("malformedCampus")

private func campusID(_ v: JSONValue?) throws -> String {
    guard let id = jsonNonempty(v), id.wholeMatch(of: /[a-zA-Z0-9_-]{1,100}/) != nil else { throw badCampus }
    return id
}

private func campusList(_ value: JSONValue?) throws -> [JSONRow] {
    guard value?.arrayValue != nil else { throw badCampus }
    return try jsonCollection(value)
}

private func ruleFlag(_ values: [JSONValue?]) -> Bool? {
    var result: Bool?
    for case let value? in values where !value.isNull {
        guard value.boolValue != nil || ["true", "false", "0", "1"].contains(jsonText(value)?.lowercased() ?? "") else {
            return nil
        }
        let flag = jsonFlag(value)
        if let result, result != flag { return nil }
        result = flag
    }
    return result
}

public struct CampusRow: Hashable, Sendable {
    public let school: JSONRow
    public let term: JSONRow
    public let course: JSONRow
    public let task: JSONRow

    fileprivate var section: String { jsonNonempty(course["sectionID"])! }
    fileprivate var physical: String { jsonNonempty(school["schoolID"])! + ":" + section }
    fileprivate var tid: String { jsonNonempty(term.firstValue("termID", "_id"))! }
    fileprivate var taskID: String { jsonNonempty(task.firstValue("taskID", "gradingTaskID", "_id"))! }
    fileprivate var taskName: String { jsonNonempty(task.firstValue("taskName", "name")) ?? "" }
    fileprivate var title: String { jsonText(course["courseName"])! }
    fileprivate var teacher: String { jsonNonempty(course["teacherDisplay"]) ?? "" }
}

public func campusRows(_ summary: JSONValue) throws -> [CampusRow] {
    var rows: [CampusRow] = []
    for school in try campusList(summary) {
        _ = try campusID(school["schoolID"])
        for term in try campusList(school["terms"]) {
            _ = try campusID(term.firstValue("termID", "_id"))
            for course in try campusList(term["courses"]) {
                _ = try campusID(course["sectionID"])
                guard jsonNonempty(course["courseName"]) != nil else { throw badCampus }
                for task in try campusList(course["gradingTasks"]) {
                    _ = try campusID(task.firstValue("taskID", "gradingTaskID", "_id"))
                    guard rows.count < 2000 else { throw badCampus }
                    rows.append(CampusRow(school: school, term: term, course: course, task: task))
                }
            }
        }
    }
    return rows
}

private func choicesForRows(_ rows: [CampusRow]) throws -> [PortalCourseChoice] {
    var choices: [PortalCourseChoice] = [], byKey: [String: PortalCourseChoice] = [:]
    for r in rows {
        let choice = PortalCourseChoice(id: r.physical, section: r.section, title: r.title, teacher: r.teacher)
        if let old = byKey[r.physical] {
            guard old == choice else { throw badCampus }
        } else {
            byKey[r.physical] = choice
            choices.append(choice)
        }
    }
    guard choices.count <= 100 else { throw badCampus }
    return choices
}

public func campusChoices(_ summary: JSONValue) throws -> [PortalCourseChoice] {
    try choicesForRows(campusRows(summary))
}

public func campusStudent(_ roster: JSONValue) throws -> String {
    let rows = try jsonCollection(roster)
    var ids = Set<String>()
    for row in rows {
        var identity = row.firstValue("personID", "studentID")
        if identity == nil, let nested = row.firstValue("student"), nested != false, nested != "" {
            identity = nested.doubleValue == 0 ? nested : try jsonObject(nested)["personID"]
        }
        guard let id = jsonNonempty(identity) else { throw ProviderError("campusIdentityUnsupported") }
        ids.insert(id)
    }
    guard ids.count == 1, let id = ids.first else { throw ProviderError("campusIdentityUnsupported") }
    return try campusID(.string(id))
}

private struct CompositeSemester {
    let name: String
    let start: Double
    let end: Double
    let startDateOnly: Bool
    let endDateOnly: Bool
    let components: [(id: String, weight: Double?)]
}

private func compositeSemester(_ parent: CampusRow, _ entries: [JSONRow], _ rows: [CampusRow]) throws
    -> CompositeSemester?
{
    let matches = try entries.filter { entry in
        let task = try jsonObject(entry["task"])
        return jsonNonempty(task["termID"]) == parent.tid
            && jsonNonempty(task.firstValue("taskID", "gradingTaskID")) == parent.taskID
    }
    guard matches.count == 1, matches[0]["children"]?.arrayValue != nil else { return nil }
    let children = try jsonCollection(matches[0]["children"])
    guard (2...6).contains(children.count) else { return nil }
    var seen = Set<String>(), components: [(String, Double?)] = []
    var spans: [(Double, Double)] = []
    var quarters: [(ordinal: Int, start: Double, end: Double, row: CampusRow)] = []
    for child in children {
        if let section = child["sectionID"], jsonNonempty(section) != parent.section { return nil }
        guard let tid = jsonNonempty(child["termID"]),
            let task = jsonNonempty(child.firstValue("taskID", "gradingTaskID")),
            seen.insert(tid + ":" + task).inserted
        else { return nil }
        let targets = rows.filter { $0.physical == parent.physical && $0.tid == tid && $0.taskID == task }
        guard targets.count == 1, let target = targets.first, let start = date(target.term["startDate"]),
            let end = date(target.term["endDate"]), start <= end
        else { return nil }
        components.append((tid + ":" + task, jsonNumber(child["calculationWeight"])))
        spans.append((start, end))
        let name = target.taskName.lowercased()
        if name.contains(/exam|midterm/) { continue }
        guard let q = jsonNonempty(target.term["termName"])?.lowercased().wholeMatch(of: /(?:q|quarter)\s*([1-4])/),
            name.wholeMatch(of: /quarter(?:\s*[1-4])?|q[1-4]/) != nil
        else { return nil }
        quarters.append((Int(q.1)!, start, end, target))
    }
    quarters.sort { $0.ordinal < $1.ordinal }
    guard quarters.count == 2 else { return nil }
    let first = quarters[0], last = quarters[1]
    guard first.ordinal % 2 == 1, last.ordinal == first.ordinal + 1, first.end < last.start, last.row.tid == parent.tid,
        spans.allSatisfy({ $0.0 >= first.start && $0.1 <= last.end })
    else { return nil }
    return CompositeSemester(
        name: "Semester \(last.ordinal / 2)", start: first.start, end: last.end,
        startDateOnly: calendarDay(first.row.term["startDate"]), endDateOnly: calendarDay(last.row.term["endDate"]),
        components: components)
}

private func unsupported(_ rules: JSONRow) -> Bool {
    ["isComposite", "hasCompositeTasks", "isRollup", "cumulativeGrading"].contains { jsonFlag(rules[$0]) }
        || (jsonNumber(rules["maxAssignments"]) ?? 0) > 0
}

private struct CampusWork {
    var categories: [Category] = []
    var assignments: [Assignment] = []
    var categoryIDs = Set<String>()
    var assignmentIDs = Set<String>()
    var weighted = Set<Bool>()
    var unknown: Bool

    var method: GradingMethod {
        guard !unknown, !categories.isEmpty, weighted.count == 1 else { return .unknown }
        if weighted.contains(true) { return .weightedCategories }
        if categories.allSatisfy({ $0.method == .percent }) { return .percent }
        return categories.contains { $0.method == .percent } ? .unknown : .points
    }

    mutating func add(_ cat: JSONRow, task: JSONRow, scope: JSONRow, ns: String) throws {
        let cid = try ns + ":category:" + campusID(cat.firstValue("categoryID", "groupID", "_id"))
        guard jsonNonempty(cat["name"]) != nil, categoryIDs.insert(cid).inserted else { throw badCampus }
        let weight = jsonNumber(cat["weight"])
        let declarations = [
            cat.firstValue("isWeighted"), task.firstValue("groupWeighted"), scope.firstValue("groupWeighted"),
        ]
        if declarations.allSatisfy({ $0 == nil }) && (cat.firstValue("weight") == nil || weight == 0) {
            weighted.insert(false)
        } else if let flag = ruleFlag(declarations) {
            weighted.insert(flag)
        } else {
            unknown = true
        }
        guard let drop = try? safeCount(cat.firstValue("dropLowest", "dropLowestScore") ?? 0) else { throw badCampus }
        let percents = [
            cat.firstValue("useScorePercent"), cat.firstValue("usePercent"), task.firstValue("usePercent"),
            scope.firstValue("usePercent"),
        ]
        let percent = ruleFlag(percents)
        if percent == nil && percents.contains(where: { $0 != nil }) { unknown = true }
        if let type = cat["calculationType"] {
            if type != "points" && type != "percent" { unknown = true }
            if let percent, (type == "percent") != percent { unknown = true }
        }
        let method: CategoryMethod = percent == true || cat["calculationType"] == "percent" ? .percent : .points
        categories.append(
            Category(
                id: cid, name: jsonText(cat["name"])!, weight: weight, method: method,
                dropLowest: drop, excluded: jsonFlag(cat["isExcluded"])))
        for a in try campusList(cat["assignments"]) {
            let id = try campusID(a.firstValue("objectSectionID", "assignmentID", "_id"))
            let aid = ns + ":assignment:" + id
            guard assignmentIDs.insert(aid).inserted else { throw badCampus }
            let modified = a.firstValue("scoreModifiedDate", "modifiedDate", "scoreDate")
            let possible = jsonNumber(a["totalPoints"]), multiplier = jsonNumber(a["multiplier"]) ?? 1
            if (possible ?? 0) < 0 { throw badCampus }
            if multiplier <= 0 { unknown = true }
            var fields = eventDateFields(modified, a["dueDate"])
            fields["provider"] = "campus"
            fields["assignment_id"] = id
            fields["missing"] = String(jsonFlag(a["missing"]))
            fields["late"] = String(jsonFlag(a["late"]))
            let score = Score(
                earned: jsonNumber(a["scorePoints"]), possible: possible,
                letter: jsonNumber(a["score"]) == nil ? jsonNonempty(a["score"]) : nil,
                excused: jsonFlag(a["exempt"]) || jsonFlag(a["excused"]))
            assignments.append(
                Assignment(
                    id: aid, title: jsonNonempty(a["assignmentName"]) ?? "Untitled assignment", categoryID: cid,
                    due: date(a["dueDate"]), updated: date(modified), score: score, multiplier: multiplier,
                    excluded: jsonFlag(a["excluded"]) || jsonFlag(a["dropped"]), fields: fields))
        }
    }
}

public func parseCampus(
    _ summary: JSONValue, details: JSONRow, selected: [String], account: String,
    fetched: Double = floor(Date().timeIntervalSince1970 * 1000)
) throws -> [SourceCourse] {
    let rows = try campusRows(summary)
    _ = try choicesForRows(rows)
    let selection = Set(selected)
    guard selected.count <= 32, selection.count == selected.count else { throw badCampus }
    var seen = Set<String>(), output: [SourceCourse] = [], composites: [(Int, CompositeSemester)] = []
    for r in rows where selection.contains(r.physical) {
        let task = r.task, term = r.term, physical = "campus:\(account):\(r.physical)"
        let termID = r.tid + ":" + r.taskID, ns = physical + ":" + termID
        guard seen.insert(ns).inserted else { throw badCampus }
        let entries = try campusList(jsonObject(details[r.section])["details"])
        var work = CampusWork(unknown: unsupported(task))
        for entry in entries {
            let scope = try jsonObject(entry["task"])
            guard try campusID(scope["termID"]) == r.tid,
                try campusID(scope.firstValue("taskID", "gradingTaskID")) == r.taskID
            else { continue }
            if let section = scope.firstValue("sectionID"), try campusID(section) != r.section { throw badCampus }
            if unsupported(scope) { work.unknown = true }
            for cat in try campusList(entry["categories"]) { try work.add(cat, task: task, scope: scope, ns: ns) }
        }
        let progress = jsonNumber(task["progressPercent"]) != nil || jsonNonempty(task["progressScore"]) != nil
        let text = jsonNonempty(task[progress ? "progressScore" : "score"])
        let letter = text.flatMap { mark -> String? in
            let value = mark.hasSuffix("%") ? String(mark.dropLast()) : mark
            return jsonNumber(.string(value)) == nil ? mark : nil
        }
        let taskName = r.taskName.lowercased(), termName = jsonNonempty(term["termName"]) ?? r.tid
        let kind: PeriodKind? =
            taskName.contains(/exam|midterm/) ? .exam : taskName.contains(/semester|^final$/) ? .semester : nil
        let composite = kind == .semester ? try compositeSemester(r, entries, rows) : nil
        if let composite { composites.append((output.count, composite)) }
        let infer = kind == .semester && !termName.lowercased().contains(/^s(?:emester)?\s*[0-9]/)
        let ownStart = date(task["startDate"]), ownEnd = date(task["endDate"])
        let start = ownStart ?? (infer ? composite?.start : date(term["startDate"]))
        let end = ownEnd ?? composite?.end ?? date(term["endDate"])
        let name = kind == .exam ? "Exam" : infer ? (composite?.name ?? r.taskName) : termName
        let startOnly =
            ownStart == nil
            ? composite?.startDateOnly ?? calendarDay(term["startDate"]) : calendarDay(task["startDate"])
        let endOnly =
            ownEnd == nil ? composite?.endDateOnly ?? calendarDay(term["endDate"]) : calendarDay(task["endDate"])
        var fields = [
            "provider": "campus", "provider_account": account, "physical_key": physical, "section_id": r.section,
            "course_name": r.title, "task_name": r.taskName,
            "grade_basis": progress ? "reportedInProgress" : "reportedPosted",
            "period_start_date_only": String(startOnly), "period_end_date_only": String(endOnly),
        ]
        fields["period_kind"] = kind?.rawValue
        output.append(
            SourceCourse(
                id: ns, title: r.title, teacher: r.teacher,
                term: Term(id: termID, name: name, start: start, end: end, weight: jsonNumber(task["weight"])),
                grade: Grade(percent: jsonNumber(task[progress ? "progressPercent" : "percent"]), letter: letter),
                categories: work.categories, assignments: work.assignments, method: work.method, fetched: fetched,
                fields: fields))
    }
    for (index, composite) in composites {
        let parent = output[index]
        let children = composite.components.compactMap { component -> Int? in
            output.firstIndex {
                $0.fields["physical_key"] == parent.fields["physical_key"] && $0.term.id == component.id
            }
        }
        guard children.count == composite.components.count,
            children.allSatisfy({ semester(output[$0], all: output)?.id == parent.id })
        else { continue }
        let pairs = zip(children, composite.components)
        let valid =
            composite.components.contains { ($0.weight ?? 0) > 0 }
            && pairs.allSatisfy { i, part in
                validWeight(part.weight) && (output[i].term.weight == nil || output[i].term.weight == part.weight)
            }
        for (i, part) in pairs { output[i].term.weight = valid ? part.weight : nil }
    }
    return output
}
