import Foundation

public struct ProviderError: Error, Hashable, Sendable {
    public let code: String
    public let retryAfter: Double?
    public init(_ code: String, retryAfter: Double? = nil) {
        self.code = code
        self.retryAfter = retryAfter
    }
}

public struct SectionPayload: Codable, Hashable, Sendable {
    public var section: JSONRow
    public var grades: JSONRow
    public var items: [JSONRow]
    public var categories: [JSONRow]
    public var periods: [JSONRow]
    public var scales: [JSONRow]?
    public var owner: String
    public var fetched: Double?

    public init(
        section: JSONRow, grades: JSONRow, items: [JSONRow] = [], categories: [JSONRow] = [],
        periods: [JSONRow] = [], scales: [JSONRow]? = nil, owner: String, fetched: Double? = nil
    ) {
        self.section = section
        self.grades = grades
        self.items = items
        self.categories = categories
        self.periods = periods
        self.scales = scales
        self.owner = owner
        self.fetched = fetched
    }
}

extension Dictionary where Key == String, Value == JSONValue {
    func firstValue(_ keys: String...) -> JSONValue? {
        for key in keys {
            if let value = self[key], !value.isNull { return value }
        }
        return nil
    }
}

func jsNumberText(_ n: Double) -> String {
    if n == 0 { return "0" }
    if n.isNaN { return "NaN" }
    if !n.isFinite { return n < 0 ? "-Infinity" : "Infinity" }
    let text = String(n)
    guard let e = text.firstIndex(of: "e"), let exponent = Int(text[text.index(after: e)...]) else {
        return text.hasSuffix(".0") ? String(text.dropLast(2)) : text
    }
    let mantissa = String(text[..<e])
    if exponent < -6 || exponent >= 21 { return mantissa + "e" + (exponent >= 0 ? "+" : "") + String(exponent) }
    let sign = n < 0 ? "-" : ""
    let digits = mantissa.filter(\.isNumber)
    let position = exponent + 1
    if position <= 0 { return sign + "0." + String(repeating: "0", count: -position) + digits }
    if position >= digits.count { return sign + digits + String(repeating: "0", count: position - digits.count) }
    return sign + digits.prefix(position) + "." + digits.dropFirst(position)
}

public func jsonObject(_ v: JSONValue?) throws -> JSONRow {
    guard let row = v?.objectValue else { throw ProviderError("malformed") }
    return row
}

public func jsonCollection(_ v: JSONValue?) throws -> [JSONRow] {
    if let rows = v?.arrayValue { return try rows.map { try jsonObject($0) } }
    return [try jsonObject(v)]
}

public func jsonText(_ v: JSONValue?) -> String? { v?.stringValue ?? v?.doubleValue.map(jsNumberText) }

private let jsonWhitespace = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{feff}"))

public func jsonNonempty(_ v: JSONValue?) -> String? {
    guard let s = jsonText(v)?.trimmingCharacters(in: jsonWhitespace),
        !s.isEmpty
    else { return nil }
    return s
}

public func jsonNumber(_ v: JSONValue?) -> Double? {
    if let n = v?.doubleValue { return n.isFinite ? n : nil }
    guard let s = jsonNonempty(v) else { return nil }
    if s.hasPrefix("0"), s.count > 2,
        let radix = ["x": 16, "b": 2, "o": 8][String(s.dropFirst().prefix(1)).lowercased()]
    {
        var n = 0.0
        for char in s.dropFirst(2) {
            guard char.isASCII, let digit = char.hexDigitValue, digit < radix else { return nil }
            n = n * Double(radix) + Double(digit)
        }
        return n.isFinite ? n : nil
    }
    guard !s.lowercased().contains("x"), let n = Double(s), n.isFinite else { return nil }
    return n
}

func safeCount(_ v: JSONValue?) throws -> Int {
    guard let n = jsonNumber(v), n >= 0, n <= 9_007_199_254_740_991, let i = Int(exactly: n) else {
        throw ProviderError("malformed")
    }
    return i
}

public func jsonFlag(_ v: JSONValue?) -> Bool {
    v == true || jsonText(v) == "1" || jsonText(v)?.lowercased() == "true"
}

public func calendarDay(_ v: JSONValue?) -> Bool {
    guard let s = jsonNonempty(v) else { return false }
    return s.wholeMatch(of: /[0-9]{4}-[0-9]{2}-[0-9]{2}(?:[ T]00:00(?::00(?:\.0+)?)?)?/) != nil
}

public func date(_ v: JSONValue?) -> Double? {
    guard let s = jsonNonempty(v) else { return nil }
    if let n = jsonNumber(v) {
        guard n > 1_000_000 else { return nil }
        let ms = n > 100_000_000_000 ? n : n * 1000
        return ms <= 253_402_300_799_000 ? ms : nil
    }
    guard
        let m = s.wholeMatch(
            of:
                /([0-9]{4}-[0-9]{2}-[0-9]{2})(?:[ T]([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]+))?)?(?:Z|([+-])([0-9]{2}):?([0-9]{2}))?)?/
        ),
        let midnight = parseYmdMs(String(m.1))
    else { return nil }
    let h = Int(m.2 ?? "0")!, min = Int(m.3 ?? "0")!, sec = Int(m.4 ?? "0")!
    let ms = Int(((m.5.map(String.init) ?? "") + "000").prefix(3))!
    let zh = Int(m.7 ?? "0")!, zm = Int(m.8 ?? "0")!
    guard h <= 24, min < 60, sec < 60, zh < 24, zm < 60,
        h != 24 || (min == 0 && sec == 0 && ms == 0)
    else { return nil }
    let offset = (m.6 == "-" ? -1 : 1) * (zh * 60 + zm)
    return midnight + Double(((h * 60 + min - offset) * 60 + sec) * 1000 + ms)
}

public func eventDateFields(_ updated: JSONValue?, _ due: JSONValue?) -> [String: String] {
    guard calendarDay(updated) || calendarDay(due) else { return [:] }
    return calendarDay(date(updated) == nil ? due : updated) ? ["event_date_only": "true"] : [:]
}

public func itemID(_ row: JSONRow) -> String? {
    if let node = jsonNonempty(row["grade_item_id"]), (jsonNumber(.string(node)) ?? 1) > 0 { return node }
    return jsonNonempty(row["id"])
}

private func kind(_ row: JSONRow) -> String { jsonNonempty(row["type"]) ?? "assignment" }
private func periodNumber(_ id: String) -> String { id.hasPrefix("p") ? String(id.dropFirst()) : id }
private let standardKinds: Set<String> = ["assignment", "discussion", "assessment"]

public func itemKey(_ row: JSONRow) -> String? { itemID(row).map { kind(row) + ":" + $0 } }

private func matchedItemFields(_ item: JSONRow, includeAlias: Bool = true) -> [String: String] {
    guard let key = itemKey(item) else { return [:] }
    var fields = ["matched_item": key]
    if includeAlias, let alias = jsonNonempty(item["id"]), alias != itemID(item) {
        fields["matched_item_alias"] = kind(item) + ":" + alias
    }
    return fields
}

public func compatible(
    _ item: JSONRow, id: String, expectedKind: String, possible: Double? = nil,
    category: String? = nil, period: String? = nil
) -> Bool {
    let k = kind(item), primary = itemID(item) == id, alias = jsonNonempty(item["id"]) == id
    guard primary || alias, k != "folder" else { return false }
    if standardKinds.contains(k) ? k != expectedKind : !primary && !(k == expectedKind && alias) { return false }
    if let possible, let max = jsonNumber(item["max_points"]), possible != max { return false }
    if let category, let cat = jsonNonempty(item["grading_category"]), category != cat { return false }
    if let period, let p = jsonNonempty(item["grading_period"]), periodNumber(period) != p { return false }
    return true
}

public func assignmentMetadata(_ item: JSONRow, row: Assignment, period: String? = nil) -> Assignment? {
    guard let id = row.fields["assignment_id"], !id.isEmpty, let title = jsonNonempty(item["title"]),
        compatible(
            item, id: id, expectedKind: row.fields["type"] ?? "assignment", possible: row.score.possible,
            category: row.fields["category_id"], period: period)
    else { return nil }
    var result = row
    if (row.fields["matched_item"] ?? "").isEmpty {
        result.fields.merge(matchedItemFields(item, includeAlias: id != itemID(item))) { _, new in new }
    }
    if row.updated == nil && row.due == nil { result.fields.merge(eventDateFields(nil, item["due"])) { _, new in new } }
    result.title = title
    result.due = row.due ?? date(item["due"])
    result.multiplier = jsonNumber(item["factor"]) ?? row.multiplier
    if let count = item.firstValue("count_in_grade") { result.excluded = !jsonFlag(count) }
    result.score.possible = row.score.possible ?? jsonNumber(item["max_points"])
    return hasTitle(result) ? result : nil
}

private struct ItemIndex {
    var primary: [String: JSONRow] = [:]
    var nodes: [String: [JSONRow]] = [:]
    var aliases: [String: [JSONRow]] = [:]
    var periods: [String: [JSONRow]] = [:]

    init(_ items: [JSONRow]) throws {
        for item in items {
            guard let id = itemID(item), let key = itemKey(item) else { throw ProviderError("malformed") }
            primary[key] = item
            nodes[id, default: []].append(item)
            if let alias = jsonNonempty(item["id"]), id != alias {
                aliases[kind(item) + ":" + alias, default: []].append(item)
            }
            if let period = jsonText(item["grading_period"]) { periods[period, default: []].append(item) }
        }
    }

    func fields(_ item: JSONRow) -> [String: String] {
        var result = matchedItemFields(item)
        if let alias = result["matched_item_alias"],
            primary[alias] != nil || Set((aliases[alias] ?? []).map(itemID)).count > 1
        {
            result["matched_item_alias"] = nil
        }
        return result
    }

    func metadata(_ r: JSONRow, _ period: String) -> JSONRow {
        let id = jsonNonempty(r["assignment_id"])!, key = kind(r) + ":" + id
        let points = jsonNumber(r["max_points"]), category = jsonNonempty(r["category_id"])
        func ok(_ item: JSONRow) -> Bool {
            compatible(item, id: id, expectedKind: kind(r), possible: points, category: category, period: period)
        }
        if let item = primary[key] { return ok(item) ? item : [:] }
        if let matches = nodes[id], matches.count == 1, !standardKinds.contains(kind(matches[0])), ok(matches[0]) {
            return matches[0]
        }
        guard let matches = aliases[key], let last = matches.last,
            matches.allSatisfy({ itemID($0) == itemID(last) && ok($0) })
        else { return [:] }
        return last
    }
}

private func schoologyRules(_ p: SectionPayload) throws -> ([Category], GradingMethod) {
    var seen = Set<String>(), categories: [Category] = []
    var known = true
    for r in p.categories {
        guard let id = jsonNonempty(r["id"]), seen.insert(id).inserted, let name = jsonNonempty(r["title"]) else {
            throw ProviderError("malformed")
        }
        let type = jsonNumber(r["calculation_type"])
        if r.firstValue("calculation_type") != nil && type != 1 && type != 2 { known = false }
        let drop = try safeCount(r.firstValue("drop_lowest") ?? 0)
        categories.append(
            Category(
                id: "schoology:\(p.owner):category:" + jsonText(r["id"])!, name: name,
                weight: jsonNumber(r["weight"]), method: type == 1 ? .percent : .points, dropLowest: drop))
    }
    var options: JSONRow = [:]
    if let v = p.section.firstValue("options"), v != false, v != "", v.doubleValue != 0 { options = try jsonObject(v) }
    let flag = options.firstValue("weighted_grading_categories")
    let value = jsonNonempty(flag)?.lowercased() ?? ""
    let weighted = flag == true || value == "1" || value == "true"
    let knownFlag = flag == nil || flag?.boolValue != nil || ["0", "1", "true", "false"].contains(value)
    let noWeights = categories.allSatisfy { ($0.weight ?? 0) == 0 }
    guard known, knownFlag, flag != nil || noWeights else { return (categories, .unknown) }
    if weighted { return (categories, .weightedCategories) }
    let points = noWeights && categories.allSatisfy { $0.method == .points && $0.dropLowest == 0 }
    return (categories, points ? .points : .equalCategories)
}

private func schoologyGrade(_ final: JSONRow, _ p: SectionPayload, _ fields: inout [String: String]) -> Grade {
    let text = jsonNonempty(final["grade"]), numeric = jsonNumber(final["grade"]), scale = jsonNumber(final["scale_id"])
    var grade = Grade(percent: scale == 0 ? numeric : nil, letter: numeric == nil ? text : nil)
    if jsonFlag(final["override"]) || jsonFlag(final["is_override"])
        || ["override_grade", "grade_override"].contains(where: {
            jsonNonempty(final[$0]).map { $0.lowercased() != "false" } == true
        })
    {
        fields["overall_override"] = "true"
    }
    guard text != nil, scale != 0 else { return grade }
    fields["unsupported_overall_scale"] = "true"
    guard let numeric, let id = jsonNonempty(final["scale_id"]) else { return grade }
    fields["reported_numeric_total"] = jsNumberText(numeric)
    fields["reported_scale_id"] = id
    let matches = p.scales?.filter { jsonNonempty($0["id"]) == id } ?? []
    if matches.count == 1, let type = jsonNumber(matches[0]["type"]), type == 0 || type == 1,
        matches[0].firstValue("hide_numeric") == nil || jsonNumber(matches[0]["hide_numeric"]) == 0
    {
        grade.percent = numeric
        fields["unsupported_overall_scale"] = nil
        fields["overall_scale_type"] = jsNumberText(type)
        fields["overall_scale_verified_at"] = jsNumberText(p.fetched ?? floor(Date().timeIntervalSince1970 * 1000))
    }
    return grade
}

private func schoologyAssignments(_ period: JSONRow, _ id: String, _ owner: String, _ index: ItemIndex) throws
    -> [Assignment]
{
    let value = period["assignment"]
    let rows = try jsonCollection(value?.objectValue == nil ? value : value?.objectValue?["grade"])
    var existing = Set<String>(), represented = Set<String>()
    var output: [Assignment] = []
    func append(_ r: JSONRow, _ item: JSONRow, _ key: String, _ fields: [String: String]) {
        let exception = jsonNumber(r["exception"]) ?? 0
        let earned = exception == 0 ? jsonNumber(r["grade"]) : nil
        let letter = exception == 0 && earned == nil ? jsonNonempty(r["grade"]) : nil
        let possible = jsonNumber(r["max_points"]) ?? jsonNumber(item["max_points"])
        let category = jsonText(r.firstValue("category_id") ?? item["grading_category"])
        output.append(
            Assignment(
                id: "schoology:\(owner):\(id):\(key)",
                title: jsonNonempty(item["title"]) ?? jsonNonempty(r["title"]) ?? "Untitled assignment",
                categoryID: category.map { "schoology:\(owner):category:" + $0 },
                due: date(item["due"]), updated: date(r["timestamp"]),
                score: Score(earned: earned, possible: possible, letter: letter, excused: exception == 1),
                multiplier: jsonNumber(item["factor"]) ?? 1,
                excluded: item.firstValue("count_in_grade").map { !jsonFlag($0) } ?? false,
                fields: fields.merging(index.fields(item)) { _, new in new }))
    }
    for r in rows {
        guard let node = jsonNonempty(r["assignment_id"]) else { throw ProviderError("malformed") }
        let key = kind(r) + ":" + node, item = index.metadata(r, id)
        existing.insert(key)
        if let match = itemKey(item) { represented.insert(match) }
        var fields = eventDateFields(r["timestamp"], item["due"])
        for k in ["assignment_id", "type", "category_id", "exception", "grade", "scale_id", "scale_type", "timestamp"] {
            fields[k] = jsonText(r[k])
        }
        append(r, item, key, fields)
    }
    for item in index.periods[periodNumber(id)] ?? [] {
        guard let key = itemKey(item), !existing.contains(key), !represented.contains(key) else { continue }
        append([:], item, key, ["assignment_id": itemID(item)!, "type": kind(item)])
    }
    return deduplicateAssignments(output, schoology: true)
}

public func parseSection(_ p: SectionPayload) throws -> [SourceCourse] {
    guard let section = jsonNonempty(p.section["id"]),
        let grades = try jsonCollection(p.grades["section"]).first(where: { jsonNonempty($0["section_id"]) == p.owner }
        ),
        let rawPeriods = grades["period"]
    else { throw ProviderError("malformed") }
    let index = try ItemIndex(p.items)
    let (categories, method) = try schoologyRules(p)
    let finals = try jsonCollection(grades.firstValue("final_grade") ?? [])
    var periods = try jsonCollection(rawPeriods)
    var ids = Set(periods.map { jsonNonempty($0["period_id"]) })
    guard ids.count == periods.count else { throw ProviderError("malformed") }
    for final in finals {
        if let id = jsonNonempty(final["period_id"]), ids.insert(id).inserted {
            periods.append(["period_id": .string(id), "assignment": []])
        }
    }
    let reportedCount = periods.count
    for meta in p.periods {
        if let id = jsonNonempty(meta["id"]), ids.insert("p" + id).inserted {
            periods.append(["period_id": .string("p" + id), "assignment": []])
        }
    }
    let title = jsonNonempty(p.section["course_title"]) ?? jsonNonempty(p.section["section_title"]) ?? "Course"
    let inferred = p.categories.contains {
        jsonNumber($0["calculation_type"]) == nil || jsonNumber($0["drop_lowest"]) == nil
    }
    return try periods.enumerated().map { i, period in
        guard let id = jsonNonempty(period["period_id"]) else { throw ProviderError("malformed") }
        let final = finals.first { jsonNonempty($0["period_id"]) == id } ?? [:]
        let meta = p.periods.first { jsonNonempty($0["id"]) == periodNumber(id) } ?? [:]
        let name = jsonNonempty(period["period_title"]) ?? jsonNonempty(meta["title"]) ?? id
        let dates = titleDates(name)
        var fields = ["section_id": section, "grade_section_id": p.owner, "period_id": id, "course_name": title]
        if i >= reportedCount { fields["schedule_only"] = "true" }
        if inferred { fields["grade_rules_inferred"] = "true" }
        let grade = schoologyGrade(final, p, &fields)
        for key in ["start", "end"] {
            let value = meta.firstValue(key) ?? period[key]
            if jsonNonempty(value) != nil { fields["period_\(key)_date_only"] = String(calendarDay(value)) }
        }
        let term = Term(
            id: id, name: name, start: date(meta.firstValue("start") ?? period["start"]) ?? dates.first,
            end: date(meta.firstValue("end") ?? period["end"]) ?? dates.last,
            weight: jsonNumber(final["weight"]) ?? jsonNumber(meta["weight"]) ?? jsonNumber(period["weight"]))
        var course = SourceCourse(
            id: "schoology:\(p.owner):\(id)", title: title,
            teacher: jsonText(p.section.firstValue("teacher_display", "teacherDisplay")) ?? "",
            term: term, grade: grade, categories: categories,
            assignments: try schoologyAssignments(period, id, p.owner, index), method: method,
            fetched: p.fetched ?? floor(Date().timeIntervalSince1970 * 1000), fields: fields)
        if reportedGradeSupportsTotalPoints(course) { course.method = .points }
        return course
    }
}
