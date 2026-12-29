import Foundation

public struct GraphPoint: Hashable, Sendable, Identifiable {
    public var id: String
    public var date: Double
    public var percent: Double
    public var calculated: Bool

    public init(id: String, date: Double, percent: Double, calculated: Bool) {
        self.id = id
        self.date = date
        self.percent = percent
        self.calculated = calculated
    }
}

private let tolerance = 0.15 + 1e-9

public func calculatedPoints<C: CourseLike>(_ c: C, includeCurrent: Bool = true) -> [GraphPoint] {
    guard let baseline = safelyCalculate(c), let reported = c.grade.percent, !(abs(baseline - reported) > tolerance)
    else { return [] }
    let current =
        includeCurrent && c.fields["grade_basis"] == "calculated"
        ? [GraphPoint(id: "calculated:snapshot:" + c.id, date: c.fetched, percent: reported, calculated: true)] : []
    var rows = contributingRows(c).filter { $0.score.earned != nil }
    guard !rows.isEmpty else { return current }
    for i in rows.indices {
        guard var event = rows[i].updated ?? rows[i].due else { return current }
        if rows[i].fields["event_date_only"] == "true" {
            event = localDay(event)
            if rows[i].updated == nil { rows[i].due = event } else { rows[i].updated = event }
        }
        guard event.isFinite, !(event > c.fetched) else { return current }
    }
    func stamp(_ a: Assignment) -> Double { a.updated ?? a.due! }
    rows.sort { a, b in
        if stamp(a) != stamp(b) { return stamp(a) < stamp(b) }
        if (a.due ?? -.infinity) != (b.due ?? -.infinity) { return (a.due ?? -.infinity) < (b.due ?? -.infinity) }
        return jsLocaleCompare(a.id, b.id) < 0
    }
    let prefixes = try? calculatePrefixes(c, ordered: rows)
    var source = sourceCopy(c)
    source.assignments = []
    var result: [GraphPoint] = []
    for (i, row) in rows.enumerated() {
        let value: Double?
        if let prefixes {
            value = prefixes[i]
        } else {
            source.assignments.append(row)
            value = safelyCalculate(source)
        }
        guard let value else { continue }
        result.append(
            GraphPoint(
                id: "calculated:" + row.id, date: stamp(row),
                percent: abs(value - baseline) <= 1e-9 ? reported : value, calculated: true))
    }
    return result + current
}

private func chronological(_ a: GraphPoint, _ b: GraphPoint) -> Bool {
    a.date == b.date ? jsLocaleCompare(a.id, b.id) < 0 : a.date < b.date
}

private func periodPoints(_ p: Course, _ current: Bool) -> [GraphPoint] {
    let history = p.history.compactMap { h -> GraphPoint? in
        guard current || includesHistory(p, date: h.date), let percent = h.grade.percent else { return nil }
        return GraphPoint(id: h.id, date: h.date, percent: percent, calculated: false)
    }.sorted(by: chronological)
    var calculated = calculatedPoints(calculationSource(p), includeCurrent: current)
    let dates = Set(calculated.map(\.date)).sorted()
    let nextDates = Dictionary(uniqueKeysWithValues: zip(dates, dates.dropFirst()))
    var first = 0
    for i in calculated.indices {
        let point = calculated[i]
        let next = nextDates[point.date] ?? .infinity
        while first < history.count && history[first].date < point.date { first += 1 }
        if point.id.hasPrefix("calculated:snapshot:") { continue }
        for h in history[first...] {
            if h.date >= next { break }
            if abs(h.percent - point.percent) <= 0.01 + 1e-9 {
                calculated[i].percent = h.percent
                break
            }
        }
    }
    return calculated + history
}

private func sortedPoints(_ points: [GraphPoint]) -> [GraphPoint] {
    let observed = Set(points.filter { !$0.calculated }.map(\.date))
    return points.filter { !$0.calculated || !observed.contains($0.date) }.sorted(by: chronological)
}

public func progression(_ c: Course, all: [Course]) -> [GraphPoint] {
    let basis = overall(c, all: all)
    guard descriptor(basis).kind == .semester else {
        let periods = assignmentPeriods(c, all: all)
        let populated = (periods.isEmpty ? [c] : periods).filter {
            $0.assignments.contains(where: graded) || !$0.history.isEmpty
        }
        return sortedPoints(populated.enumerated().flatMap { i, p in periodPoints(p, i == populated.count - 1) })
    }
    var own = periodPoints(basis, true)
    if let percent = basis.grade.percent, percent.isFinite,
        !own.contains(where: { $0.date == basis.fetched && $0.percent == percent })
    {
        own.append(
            GraphPoint(
                id: "calculated:semester:snapshot:" + basis.id, date: basis.fetched, percent: percent, calculated: true)
        )
    }
    let children = ordered(semesterComponents(basis, all: all))
    guard !children.isEmpty, !basis.assignments.contains(where: graded), let reported = basis.grade.percent,
        basis.fields["overall_override"] != "true",
        children.allSatisfy({
            $0.grade.percent?.isFinite == true && $0.term.weight?.isFinite == true && ($0.term.weight ?? 0) > 0
                && $0.fields["overall_override"] != "true"
        })
    else { return sortedPoints(own) }
    let total = children.reduce(0.0) { $0 + $1.term.weight! }
    let baseline = children.reduce(0.0) { $0 + $1.grade.percent! * $1.term.weight! } / total
    if abs(baseline - reported) > tolerance { return sortedPoints(own) }
    var events: [(String, GraphPoint)] = []
    for p in children {
        for point in sortedPoints(periodPoints(p, false)) where contains(p, now: point.date) {
            events.append((p.id, point))
        }
    }
    events.sort { chronological($0.1, $1.1) }
    let boundaries = children.map { lastHistoryMillisecond($0) ?? .infinity }
    var values: [String: Double] = [:], reconstructed: [GraphPoint] = []
    for (id, point) in events {
        values[id] = point.percent
        var sum = 0.0, weight = 0.0
        for (i, p) in children.enumerated() {
            if let percent = boundaries[i] < point.date ? p.grade.percent : values[p.id] {
                sum += percent * p.term.weight!
                weight += p.term.weight!
            }
        }
        if weight > 0 {
            reconstructed.append(
                GraphPoint(
                    id: "calculated:semester:\(basis.id):\(point.id)", date: point.date, percent: sum / weight,
                    calculated: true))
        }
    }
    return sortedPoints(reconstructed + own)
}

public func recentProgression(_ c: Course, all: [Course], now: Double = floor(Date().timeIntervalSince1970 * 1000))
    -> [GraphPoint]
{
    let start = now - 60 * dayMilliseconds
    return progression(c, all: all).filter { $0.date >= start && $0.date <= now }
}

public struct GradeCurveResult: Hashable, Sendable {
    public let points: [GraphPoint]
    public let path: String
    private let tangents: [Double]
    private let low: Double
    private let high: Double
    private let padding: Double

    fileprivate init(_ points: [GraphPoint]) {
        self.points = points
        let values = points.map(\.percent)
        let low = values.min() ?? 0, high = values.max() ?? 100
        self.low = low
        self.high = high
        let padding = max(1, (high - low) * 0.12)
        self.padding = padding
        let count = Double(points.count - 1)
        let slopes = zip(values, values.dropFirst()).map { ($1 - $0) * count }
        func sign(_ x: Double) -> Double { x == 0 ? 0 : x < 0 ? -1 : 1 }
        let tangents = values.indices.map { i -> Double in
            if i == 0 { return slopes.first ?? 0 }
            if i == values.count - 1 { return slopes[i - 1] }
            let a = slopes[i - 1], b = slopes[i]
            return (sign(a) + sign(b)) * min(abs(a), abs(b), abs((a + b) / 4))
        }
        self.tangents = tangents
        func y(_ value: Double) -> String { jsNumberText(Self.coordinate(value, low, high, padding)) }
        var path = values.first.map { "M0," + y($0) } ?? ""
        if values.count == 1 { path += " L1000," + y(values[0]) }
        for i in slopes.indices {
            let h = 1 / count, x = Double(i) * h * 1000
            path += " C\(jsNumberText(x+1000*h/3)),\(y(values[i]+tangents[i]*h/3))"
            path += " \(jsNumberText(x+2000*h/3)),\(y(values[i+1]-tangents[i+1]*h/3))"
            path += " \(jsNumberText(Double(i+1)*h*1000)),\(y(values[i+1]))"
        }
        self.path = path
    }

    private static func coordinate(_ value: Double, _ low: Double, _ high: Double, _ padding: Double) -> Double {
        12 + (1 - (value - low + padding) / (high - low + 2 * padding)) * 130
    }

    public func event(_ fraction: Double) -> GraphPoint? {
        guard !points.isEmpty, !fraction.isNaN else { return nil }
        return points[Int(jsRound(max(0, min(1, fraction)) * Double(points.count - 1)))]
    }

    public func trace(_ fraction: Double) -> Double? {
        guard !points.isEmpty else { return nil }
        if points.count == 1 { return Self.coordinate(points[0].percent, low, high, padding) }
        if fraction.isNaN { return .nan }
        let count = Double(points.count - 1)
        let f = max(0, min(1, fraction)) * count
        let i = min(points.count - 2, Int(floor(f))), t = f - Double(i)
        let t2 = t * t, t3 = t2 * t, h = 1 / count
        let a = (2 * t3 - 3 * t2 + 1) * points[i].percent
        let b = (t3 - 2 * t2 + t) * h * tangents[i]
        let c = (-2 * t3 + 3 * t2) * points[i + 1].percent
        let d = (t3 - t2) * h * tangents[i + 1]
        return Self.coordinate(a + b + c + d, low, high, padding)
    }
}

public func gradeCurve(_ input: [GraphPoint]) -> GradeCurveResult {
    let observed = Set(input.filter { !$0.calculated && $0.percent.isFinite }.map(\.date))
    var seen = Set<String>()
    let points = input.filter { $0.percent.isFinite && $0.date.isFinite }.sorted { a, b in
        a.date == b.date ? a.calculated && !b.calculated : a.date < b.date
    }.filter { (!$0.calculated || !observed.contains($0.date)) && seen.insert($0.id).inserted }
    return GradeCurveResult(points)
}

public func curve(_ points: [GraphPoint]) -> String { gradeCurve(points).path }
