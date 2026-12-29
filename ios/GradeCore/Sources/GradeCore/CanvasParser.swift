import Foundation

private let badCanvas = ProviderError("malformedCanvas")

public func canvasID(_ v: JSONValue?) throws -> String {
    guard let id = jsonText(v), id.wholeMatch(of: /[1-9][0-9]{0,19}/) != nil,
        (v?.doubleValue ?? 0) <= 9_007_199_254_740_991
    else { throw badCanvas }
    return id
}

private func canvasList(_ v: JSONValue?) throws -> [JSONRow] {
    guard let array = v?.arrayValue else { throw badCanvas }
    return try array.map {
        guard let row = $0.objectValue else { throw badCanvas }
        return row
    }
}

private func numeric(_ v: JSONValue?) throws -> Double? {
    guard let v, !v.isNull else { return nil }
    guard let n = jsonNumber(v) else { throw badCanvas }
    return n
}

public func canvasStudent(_ v: JSONValue) throws -> String { try canvasID(jsonObject(v)["id"]) }

public func canvasChoices(_ summary: JSONValue) throws -> [PortalCourseChoice] {
    var seen = Set<String>()
    return try canvasList(summary).map { c in
        let id = try canvasID(c["id"])
        guard seen.insert(id).inserted, jsonNonempty(c["name"]) != nil,
            try canvasList(c["enrollments"]).contains(where: {
                $0["type"] == "student" || $0["type"] == "StudentEnrollment"
            })
        else { throw badCanvas }
        let teachers = c["teachers"]?.arrayValue == nil ? [] : try canvasList(c["teachers"])
        let teacher = teachers.compactMap { jsonNonempty($0["display_name"]) }.joined(separator: ", ")
        return PortalCourseChoice(id: id, section: id, title: jsonText(c["name"])!, teacher: teacher)
    }
}

private func canvasEnrollment(_ value: JSONValue?, _ cid: String, _ subject: String) throws -> JSONRow {
    var own: JSONRow?
    var signature: [JSONValue]?
    for e in try canvasList(value) {
        guard try canvasID(e["user_id"]) == subject, e["type"] == "StudentEnrollment",
            !["deleted", "rejected", "inactive"].contains(jsonText(e["enrollment_state"]) ?? "")
        else { continue }
        if let course = e["course_id"], try canvasID(course) != cid { throw badCanvas }
        let grades = try jsonObject(e["grades"])
        let values =
            ["current_score", "current_grade", "final_score", "final_grade"].map { grades[$0] ?? .null }
            + ["override_score", "override_grade", "enrollment_state"].map { e[$0] ?? .null }
        let key = values.map { v in v.doubleValue.map(JSONValue.double) ?? v }
        if let signature, key != signature { throw badCanvas }
        signature = key
        if own == nil { own = e }
    }
    guard let own else { throw badCanvas }
    return own
}

private func canvasAssignment(_ a: JSONRow, _ cid: String, _ ns: String, _ gid: String, _ subject: String) throws
    -> Assignment
{
    let aid = try canvasID(a["id"])
    if let course = a.firstValue("course_id"), try canvasID(course) != cid { throw badCanvas }
    guard try canvasID(a["assignment_group_id"]) == gid, jsonNonempty(a["name"]) != nil else { throw badCanvas }
    let s = try jsonObject(a.firstValue("submission") ?? [:])
    if let user = s["user_id"], try canvasID(user) != subject { throw badCanvas }
    let possible = try numeric(a["points_possible"])
    guard (possible ?? 0) >= 0 else { throw badCanvas }
    if let assignment = s["assignment_id"], try canvasID(assignment) != aid { throw badCanvas }
    let hidden = s["posted_at"] == .null
    let earned = hidden ? nil : try numeric(s["score"])
    let letter = !hidden && earned == nil && jsonNumber(s["grade"]) == nil ? jsonNonempty(s["grade"]) : nil
    let updated = hidden ? nil : s["graded_at"]
    var fields = eventDateFields(updated, a["due_at"])
    fields["provider"] = "carmen"
    fields["assignment_id"] = aid
    fields["missing"] = String(s["missing"] == true)
    fields["late"] = String(s["late"] == true)
    return Assignment(
        id: ns + ":assignment:" + aid, title: jsonText(a["name"])!, categoryID: ns + ":group:" + gid,
        due: date(a["due_at"]), updated: date(updated),
        score: Score(earned: earned, possible: possible, letter: letter, excused: s["excused"] == true),
        excluded: a["omit_from_final_grade"] == true || a["published"] == false || a["grading_type"] == "not_graded",
        fields: fields)
}

public func parseCanvas(
    _ summary: JSONValue, details: JSONRow, account: String, subject: String,
    fetched: Double = floor(Date().timeIntervalSince1970 * 1000)
) throws -> [SourceCourse] {
    let choices = try canvasChoices(summary)
    return try canvasList(summary).enumerated().map { i, c in
        let choice = choices[i], cid = choice.id, ns = "carmen:\(account):\(cid)"
        let enrollment = try canvasEnrollment(details[cid + ":enrollments"], cid, subject)
        let grades = try jsonObject(enrollment["grades"])
        let concluded = enrollment["enrollment_state"] == "completed" || c["workflow_state"] == "completed"
        let overridden =
            try numeric(enrollment["override_score"]) != nil || jsonNonempty(enrollment["override_grade"]) != nil
        let percent = try numeric(
            overridden ? enrollment["override_score"] : grades[concluded ? "final_score" : "current_score"])
        let letter = jsonNonempty(
            overridden ? enrollment["override_grade"] : grades[concluded ? "final_grade" : "current_grade"])
        let weighted = c["apply_assignment_group_weights"]?.boolValue
        let enrollments = try canvasList(c["enrollments"])
        var unknown =
            weighted == nil || enrollment["has_grading_periods"] == true
            || enrollments.contains { $0["has_grading_periods"] == true }
            || !(c["grading_periods"]?.arrayValue ?? []).isEmpty || overridden
        var categories: [Category] = [], assignments: [Assignment] = []
        var groupIDs = Set<String>(), assignmentIDs = Set<String>()
        for g in try canvasList(details[cid + ":groups"]) {
            let gid = try canvasID(g["id"]), groupID = ns + ":group:" + gid
            let rules = try jsonObject(g.firstValue("rules") ?? [:])
            if let course = g.firstValue("course_id"), try canvasID(course) != cid { throw badCanvas }
            guard groupIDs.insert(groupID).inserted, jsonNonempty(g["name"]) != nil else { throw badCanvas }
            if !unknown {
                unknown =
                    try (numeric(rules["drop_lowest"]) ?? 0) != 0 || (numeric(rules["drop_highest"]) ?? 0) != 0
                    || !(rules["never_drop"]?.arrayValue ?? []).isEmpty
            }
            let weight = try numeric(g["group_weight"])
            guard (weight ?? 0) >= 0 else { throw badCanvas }
            categories.append(Category(id: groupID, name: jsonText(g["name"])!, weight: weight))
            for a in try canvasList(g["assignments"]) {
                let row = try canvasAssignment(a, cid, ns, gid, subject)
                guard assignmentIDs.insert(row.id).inserted else { throw badCanvas }
                if !["points", "percent", "letter_grade", "pass_fail", "not_graded", "gpa_scale"].contains(
                    jsonText(a["grading_type"]) ?? "")
                {
                    unknown = true
                }
                assignments.append(row)
            }
        }
        if weighted == true && abs(categories.reduce(0.0) { $0 + ($1.weight ?? 0) } - 100) > 0.0001 { unknown = true }
        let term = try jsonObject(c.firstValue("term") ?? [:])
        let termID = try term.firstValue("id").map { try canvasID($0) } ?? "unknown"
        let name = jsonNonempty(term["name"]) ?? "Unknown term"
        var fields = [
            "provider": "carmen", "provider_account": account, "physical_key": ns, "canvas_course_id": cid,
            "enrollment_term_id": termID, "period_start_date_only": String(calendarDay(term["start_at"])),
            "period_end_date_only": String(calendarDay(term["end_at"])),
            "grade_basis": overridden ? "reportedOverride" : concluded ? "reportedFinal" : "reportedCurrent",
        ]
        if termID != "unknown" && name.lowercased().contains(/autumn|fall|spring|summer|winter|semester/) {
            fields["period_kind"] = "semester"
        }
        return SourceCourse(
            id: ns, title: choice.title, teacher: choice.teacher,
            term: Term(id: termID, name: name, start: date(term["start_at"]), end: date(term["end_at"])),
            grade: Grade(percent: percent, letter: letter), categories: categories, assignments: assignments,
            method: unknown ? .unknown : weighted == true ? .weightedCategories : .points, fetched: fetched,
            fields: fields)
    }
}
