import Foundation
import GradeCore
import XCTest

struct Golden: Decodable {
    struct Schoology: Decodable {
        let input: SectionPayload
        let courses: [SourceCourse]
        let total: Double
    }
    struct Portal: Decodable {
        let summary: JSONValue
        let details: JSONRow
        let choices: [PortalCourseChoice]
        let courses: [SourceCourse]
        let roster: JSONValue?
        let student: String?
        let selected: [String]?
    }
    struct Delta: Decodable {
        let percent, delta: Double
    }
    struct Projection: Decodable {
        let periodProjection, overallProjection: Delta
        let separateSemester, hasChanges: Bool
    }
    struct Point: Decodable {
        let id: String
        let date, percent: Double
        let calculated: Bool
    }
    struct Sample: Decodable {
        let x, y: Double
        let id: String
    }
    struct Engine: Decodable {
        let previous, courses: [Course]
        let changed: [SourceCourse]
        let id, base, path: String
        let scenario: Scenario
        let hypothetical: Delta
        let projection: Projection
        let edited, final: Double
        let points, recent: [Point]
        let samples: [Sample]
    }
    struct Visibility: Decodable {
        struct Options: Decodable {
            let primaryLms: PrimaryLMS?
            let campusSelected, hiddenSchoology: [String]?
        }
        let options: Options
        let workspace, visible: [String]
    }
    struct GPA: Decodable {
        struct Row: Decodable {
            let key, courseID, title: String
            let canProject, inferredGrade, conflict: Bool
            let suggested: CourseLevel
            let override: GpaCourseSettings?
            let reason, grade: String?
            let percent, weightedPoints, points: Double?
        }
        struct Estimate: Decodable {
            let rows: [Row]
            let incomplete: Int
            let weighted, unweighted: Double
        }
        let courses: [SourceCourse]
        let policy: GpaPolicy
        let term: String
        let settings: GpaSettings
        let projected: [String: String]
        let expected: Estimate
    }
    let now: Double
    let account: String
    let schoology: [Schoology]
    let campus: Portal
    let canvas: [Portal]
    let engine: Engine
    let visibility: [Visibility]
    let gpa: [GPA]
    let payload: MigrationPayload
    let archive: String

    static func load() throws -> Golden {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "parity-golden", withExtension: "json", subdirectory: "Fixtures"))
        return try JSONDecoder().decode(Self.self, from: Data(contentsOf: url))
    }
}

final class CrossPlatformParityTests: XCTestCase {
    func testSchoology() throws {
        for example in try Golden.load().schoology {
            let courses = try parseSection(example.input)
            XCTAssertEqual(courses, example.courses)
            XCTAssertEqual(try calculate(XCTUnwrap(courses.first)), example.total, accuracy: 1e-10)
        }
    }

    func testCampusAndCanvas() throws {
        let g = try Golden.load(), c = g.campus
        XCTAssertEqual(try campusStudent(XCTUnwrap(c.roster)), c.student)
        XCTAssertEqual(try campusChoices(c.summary), c.choices)
        XCTAssertEqual(try parseCampus(c.summary, details: c.details, selected: XCTUnwrap(c.selected),
                                       account: g.account, fetched: g.now), c.courses)
        for example in g.canvas {
            XCTAssertEqual(try canvasChoices(example.summary), example.choices)
            XCTAssertEqual(try parseCanvas(example.summary, details: example.details, account: g.account,
                                           subject: "77", fetched: g.now), example.courses)
        }
    }

    func testReconciliationAndVisibility() throws {
        let g = try Golden.load(), e = g.engine
        var courses = reconcile(e.changed, previous: e.previous, now: g.now)
        XCTAssertEqual(courses.map(\.id), e.courses.map(\.id))
        for (i, expected) in e.courses.enumerated() where i < courses.count {
            let prior = try XCTUnwrap(e.previous.first { $0.id == expected.id })
            XCTAssertEqual(courses[i].history.count, expected.history.count)
            for j in courses[i].history.indices where j >= prior.history.count && j < expected.history.count {
                XCTAssertNotNil(UUID(uuidString: courses[i].history[j].id))
                courses[i].history[j].id = expected.history[j].id
            }
            XCTAssertEqual(courses[i], expected)
        }
        courses += reconcile(g.campus.courses + g.canvas[0].courses + g.schoology[1].courses, now: g.now)
        for v in g.visibility {
            let workspace = workspaceCourses(.init(primaryLms: v.options.primaryLms, courses: courses,
                campusSelected: v.options.campusSelected, hiddenSchoology: v.options.hiddenSchoology))
            XCTAssertEqual(workspace.map(\.id), v.workspace)
            XCTAssertEqual(visibleCourses(workspace, now: g.now).map(\.id), v.visible)
        }
    }

    func testCalculationAndProjection() throws {
        let e = try Golden.load().engine
        let c = try XCTUnwrap(e.courses.first { $0.id == e.id })
        func check(_ actual: PercentDelta?, _ expected: Golden.Delta) throws {
            XCTAssertEqual(try XCTUnwrap(actual?.percent), expected.percent, accuracy: 1e-10)
            XCTAssertEqual(try XCTUnwrap(actual?.delta), expected.delta, accuracy: 1e-10)
        }
        XCTAssertEqual(try calculate(c, e.scenario), e.edited, accuracy: 1e-10)
        try check(hypothetical(c, e.scenario), e.hypothetical)
        let p = projectCourse(c, scenarios: [c.id: e.scenario], courses: e.courses)
        XCTAssertEqual(p.base.id, e.base)
        XCTAssertEqual(p.hasChanges, e.projection.hasChanges)
        XCTAssertEqual(p.separateSemester, e.projection.separateSemester)
        XCTAssertNil(p.periodProblem)
        try check(p.periodProjection, e.projection.periodProjection)
        try check(p.overallProjection, e.projection.overallProjection)
        XCTAssertEqual(try requiredFinal(87, target: 90, weight: 0.25), e.final, accuracy: 1e-10)
    }

    func testProgressionAndCurve() throws {
        let g = try Golden.load(), e = g.engine
        let c = try XCTUnwrap(e.courses.first { $0.id == e.id })
        func check(_ actual: [GraphPoint], _ expected: [Golden.Point]) {
            XCTAssertEqual(actual.count, expected.count)
            for (a, b) in zip(actual, expected) {
                XCTAssertEqual(a.id, b.id)
                XCTAssertEqual(a.date, b.date)
                XCTAssertEqual(a.percent, b.percent, accuracy: 1e-10)
                XCTAssertEqual(a.calculated, b.calculated)
            }
        }
        let points = progression(c, all: e.courses)
        check(points, e.points)
        check(recentProgression(c, all: e.courses, now: g.now), e.recent)
        let curve = gradeCurve(points)
        XCTAssertEqual(curve.path, e.path)
        for sample in e.samples {
            XCTAssertEqual(curve.event(sample.x)?.id, sample.id)
            XCTAssertEqual(try XCTUnwrap(curve.trace(sample.x)), sample.y, accuracy: 1e-10)
        }
    }

    func testGPA() throws {
        let g = try Golden.load()
        for example in g.gpa {
            let term = try XCTUnwrap(gpaSemesters(example.courses, now: g.now).first)
            XCTAssertEqual(term.id, example.term)
            let result = estimateGpa(example.courses, term: term, settings: example.settings,
                                     projectedGrades: example.projected, policy: example.policy)
            let expected = example.expected
            XCTAssertEqual(result.incomplete, expected.incomplete)
            XCTAssertEqual(try XCTUnwrap(result.weighted), expected.weighted, accuracy: 1e-10)
            XCTAssertEqual(try XCTUnwrap(result.unweighted), expected.unweighted, accuracy: 1e-10)
            XCTAssertEqual(result.rows.map(\.key), expected.rows.map(\.key))
            for (a, b) in zip(result.rows, expected.rows) {
                XCTAssertEqual(a.courseID, b.courseID)
                XCTAssertEqual(a.title, b.title)
                XCTAssertEqual(a.suggested, b.suggested)
                XCTAssertEqual(a.override, b.override)
                XCTAssertEqual(a.canProject, b.canProject)
                XCTAssertEqual(a.reason, b.reason)
                XCTAssertEqual(a.grade, b.grade)
                XCTAssertEqual(a.percent, b.percent)
                XCTAssertEqual(a.inferredGrade, b.inferredGrade)
                XCTAssertEqual(a.conflict, b.conflict)
                XCTAssertEqual(a.points, b.points)
                XCTAssertEqual(a.weightedPoints, b.weightedPoints)
            }
        }
    }

    func testMigrationInterop() throws {
        let g = try Golden.load()
        let payload = try decryptMigrationBackup(g.archive, passphrase: "fixture ☀")
        XCTAssertTrue(payload == g.payload)
        if let path = ProcessInfo.processInfo.environment["GRADECORE_EXPORT"] {
            let text = try encryptMigrationBackup(payload, passphrase: "fixture ☀")
            try text.write(toFile: path, atomically: true, encoding: .utf8)
        }
    }
}
