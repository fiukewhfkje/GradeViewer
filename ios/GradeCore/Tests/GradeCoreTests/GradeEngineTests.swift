import Foundation
import XCTest
@testable import GradeCore

final class GradeEngineTests: XCTestCase {
    private let ms = 86_400_000.0

    private func row(
        _ id: String, _ earned: Double?, _ possible: Double? = 10, _ category: String? = "a", at time: Double? = nil
    ) -> Assignment {
        Assignment(
            id: id, title: "Work " + id, categoryID: category, updated: time,
            score: Score(earned: earned, possible: possible))
    }

    private func course(
        _ id: String = "q", _ name: String = "Q1", _ percent: Double? = nil,
        start: Double = 0, end: Double = 100, weight: Double? = 1, physical: String = "scope"
    ) -> SourceCourse {
        SourceCourse(
            id: id, title: "Test", term: Term(id: id, name: name, start: start, end: end, weight: weight),
            grade: Grade(percent: percent), method: .points, fetched: 200, fields: ["section_id": physical])
    }

    private func periods() -> [SourceCourse] {
        [
            course("q1", "Quarter 1", 80, start: 0, end: ms), course("q2", "Q2", 100, start: 2 * ms, end: 3 * ms),
            course("s", "Semester 1", 90, start: 0, end: 3 * ms),
        ]
    }

    func testUTCAndDateOnlyBoundaries() throws {
        XCTAssertEqual(day(-1), -1)
        XCTAssertEqual(date("1970-01-01"), 0)
        XCTAssertEqual(date("0001-01-01"), -62135596800000)
        XCTAssertEqual(date("2024-02-29 12:30:10.1259"), date("2024-02-29T07:30:10.125-0500"))
        XCTAssertEqual(date("2024-02-29T24:00"), date("2024-03-01"))
        XCTAssertEqual(date(1700000000), 1700000000000)
        for value: JSONValue in [
            0, 1000000, "2026", "2023-02-29", "2026-04-31", "2026-01-01T24:01Z", "2026-01-01T00:00+2500",
        ] {
            XCTAssertNil(date(value))
        }
        XCTAssertFalse(calendarDay("2026-08-28T00:00:00Z"))
        XCTAssertTrue(calendarDay("2026-08-28 00:00:00.000"))
        XCTAssertEqual(eventDateFields("bad", "2026-08-28"), ["event_date_only": "true"])
        XCTAssertTrue(eventDateFields("2026-08-28T00:00Z", "2026-08-28").isEmpty)
        XCTAssertTrue(titleDates("2026-02-29 - 2026-03-02").isEmpty)
        XCTAssertTrue(titleDates("2026-03-02 - 2026-03-01").isEmpty)
        XCTAssertTrue(titleDates("2026-01-01 2026-02-02 2026-03-03").isEmpty)
        let term = Term(id: "q", name: "Quarter 2 (2026-10-01 - 2026-11-01)")
        var c = SourceCourse(id: "x", title: "Test", term: term)
        let end =
            try XCTUnwrap(Calendar.current.date(from: DateComponents(year: 2026, month: 11, day: 2)))
            .timeIntervalSince1970 * 1000
        XCTAssertEqual(boundary(c, end: true), end)
        XCTAssertTrue(contains(c, now: end - 1))
        XCTAssertFalse(contains(c, now: end))
        XCTAssertEqual(lastHistoryMillisecond(c), end - 1)
        c.fields["period_end_date_only"] = "false"
        XCTAssertEqual(boundary(c, end: true), date("2026-11-01"))
        XCTAssertTrue(contains(c, now: try XCTUnwrap(date("2026-11-01"))))
    }

    func testPeriodSelectionAndExamAssociation() {
        var p = periods()
        let exam = course("x", "Midterm", nil, start: 2 * ms, end: 3 * ms)
        p.append(exam)
        XCTAssertEqual(exams(p[1], all: p), [exam])
        XCTAssertEqual(assignmentPeriods(p[2], all: p).map(\.id), ["q1", "q2"])
        XCTAssertEqual(semesterComponents(p[2], all: p).map(\.id), ["q1", "q2"])
        p[3].grade.percent = 0
        XCTAssertEqual(semesterComponents(p[2], all: p).count, 3)
        p[3].assignments = [row("x", 5, at: 20)]
        XCTAssertEqual(latestGradeUpdate(p[0], all: p), 20)
        p[2].term.start = 1
        XCTAssertNil(semester(p[0], all: p))
        p.append(course("other", "S2", 80, start: 0, end: 4 * ms))
        XCTAssertNil(semester(p[1], all: p))
        p[0].fields["period_kind"] = "semester"
        XCTAssertEqual(descriptor(p[0]).label, "S1")
        XCTAssertEqual(descriptor(course("y", "Final")).kind, .year)
    }

    func testQuarterEstimateAndBlankExam() throws {
        var p = periods()
        p[1].grade = Grade()
        p[1].assignments = [row("a", nil)]
        p.append(course("exam", "Exam", nil, start: 2 * ms, end: 3 * ms))
        let estimate = try XCTUnwrap(estimateQuarter(p[1], all: p))
        XCTAssertEqual(estimate.percent, 100)
        XCTAssertEqual(estimate.digits, 1)
        XCTAssertTrue(estimate.blankExam)
        XCTAssertEqual(estimate.semester, "S1")
        p[2].grade.percent = 80
        XCTAssertNil(estimateQuarter(p[1], all: p))
        p[2].grade.percent = 90
        p[0].term.weight = 30
        XCTAssertNil(estimateQuarter(p[1], all: p))
        p[0].term.weight = 1
        p[2].fields["grade_basis"] = "calculated"
        XCTAssertNil(estimateQuarter(p[1], all: p))
    }

    func testVisibleCoursesPreferCurrentAndRecentFallback() {
        var p = periods()
        p.append(course("recent", "S1", 80, start: -100 * ms, end: -ms, physical: "recent"))
        p.append(course("old", "S1", 80, start: -300 * ms, end: -250 * ms, physical: "old"))
        p.append(course("other", "Autumn", 90, start: 0, end: 3 * ms, physical: "other"))
        p[5].fields["provider"] = "carmen"
        let saved = reconcile(p, now: 2 * ms)
        XCTAssertEqual(Set(visibleCourses(saved, now: 2 * ms).map(\.id)), ["q2", "recent", "other"])
    }

    func testPointsPercentExtraCreditAndExclusions() throws {
        var c = course()
        c.assignments = [
            row("a", 5), row("b", 20, 20), row("extra", 2, 0), row("excused", 0), row("excluded", 0),
            row("empty", 0, 0),
        ]
        c.assignments[0].multiplier = 2
        c.assignments[3].score.excused = true
        c.assignments[4].excluded = true
        XCTAssertEqual(try calculate(c), 80)
        c.method = .percent
        XCTAssertThrowsError(try calculate(c)) { XCTAssertEqual($0 as? CalculationError, .zeroPointPercentage) }
        XCTAssertEqual(try calculate(c, Scenario(ignored: ["extra"])), 200 / 3.0, accuracy: 1e-10)
        c.assignments[2].score.earned = -1
        c.method = .points
        XCTAssertEqual(try calculate(c), 72.5)
    }

    func testCategoryRulesAndUnweightedDrop() throws {
        var c = course()
        c.categories = [
            Category(id: "a", name: "A", weight: 3, method: .percent, dropLowest: 1),
            Category(id: "b", name: "B", weight: 1), Category(id: "zero", name: "Zero", weight: 0),
        ]
        c.assignments = [row("1", 8), row("2", 10, 20), row("3", 10, 10, "b"), row("4", 5, nil, "zero")]
        c.method = .weightedCategories
        XCTAssertEqual(try calculate(c), 85)
        XCTAssertEqual(configuredCategoryWeights(c).total, 4)
        XCTAssertNil(try calculatePrefixes(c, ordered: c.assignments))
        c.assignments.removeLast()
        c.method = .equalCategories
        XCTAssertEqual(try calculate(c), 90)
        c.method = .points
        XCTAssertEqual(try calculate(c), 90)
        c.categories[0].dropLowest = 2
        XCTAssertEqual(try calculate(c), 100)
        c.categories[1].dropLowest = 1
        XCTAssertThrowsError(try calculate(c)) { XCTAssertEqual($0 as? CalculationError, .noGradedAssignments) }
    }

    func testIncompleteRulesAndOverflow() {
        var c = course()
        c.assignments = [row("x", nil)]
        c.assignments[0].score.letter = "P"
        XCTAssertThrowsError(try calculate(c)) { XCTAssertEqual($0 as? CalculationError, .incompleteData) }
        c.method = .unknown
        XCTAssertThrowsError(try calculate(c)) { XCTAssertEqual($0 as? CalculationError, .unknownRules) }
        c.method = .points
        c.assignments = [row("x", .greatestFiniteMagnitude), row("y", .greatestFiniteMagnitude)]
        XCTAssertThrowsError(try calculate(c)) { XCTAssertEqual($0 as? CalculationError, .invalidInput) }
        c.assignments = [row("x", 1, nil)]
        XCTAssertNil(safelyCalculate(c))
        c.assignments = [row("x", 1)]
        c.method = .weightedCategories
        c.categories = [Category(id: "a", name: "A"), Category(id: "b", name: "B", weight: 20)]
        XCTAssertEqual(configuredCategoryWeights(c).weights, ["b": 20])
        XCTAssertEqual(configuredCategoryWeights(c).total, 0)
        XCTAssertNil(safelyCalculate(c))
    }

    func testRunningPrefixesRecoverFromExtraCreditStart() throws {
        var c = course()
        c.categories = [Category(id: "a", name: "A", weight: 1), Category(id: "b", name: "B", weight: 2)]
        c.assignments = [row("1", 1, 0), row("2", 5, 10, "b"), row("3", 9), row("4", 7), row("5", 0, 0)]
        c.assignments[3].multiplier = 2
        for method: GradingMethod in [.weightedCategories, .equalCategories, .points] {
            c.method = method
            let values = try XCTUnwrap(calculatePrefixes(c, ordered: c.assignments))
            for i in c.assignments.indices {
                var prefix = c
                prefix.assignments = Array(c.assignments.prefix(i + 1))
                if let expected = safelyCalculate(prefix) {
                    XCTAssertEqual(try XCTUnwrap(values[i]), expected, accuracy: 1e-9)
                } else {
                    XCTAssertNil(values[i])
                }
            }
        }
    }

    func testScenarioDeltaAndSemesterPropagation() throws {
        var p = periods()
        p[0].assignments = [row("x", 7)]
        let edit = Scenario(scores: ["x": 9])
        XCTAssertEqual(hypothetical(p[0], edit), PercentDelta(percent: 100, delta: 20))
        XCTAssertEqual(hypothetical(p[0], Scenario(scores: ["x": 8], possiblePoints: ["x": 20]))?.percent, 50)
        let courses = reconcile(p, now: 0)
        let q = try XCTUnwrap(courses.first { $0.id == "q1" })
        let projected = projectCourse(q, scenarios: ["q1": edit], courses: courses)
        XCTAssertTrue(projected.separateSemester)
        XCTAssertEqual(projected.overallProjection, PercentDelta(percent: 100, delta: 10))
        XCTAssertNil(projectCourse(q, scenarios: ["q1": edit, "s": edit], courses: courses).overallProjection)
        let failed = projectCourse(q, scenarios: ["q1": Scenario(ignored: ["x"])], courses: courses)
        XCTAssertEqual(failed.periodProblem, .noGradedAssignments)
        XCTAssertNil(failed.overallProjection)
        p[2].grade.percent = 75
        let edits = ["q1": PercentDelta(percent: 100, delta: 20)]
        XCTAssertNil(projectSemester(p[2], all: p, edits: edits))
        p[2].fields["overall_override"] = "true"
        XCTAssertEqual(projectSemester(p[2], all: p, edits: edits)?.percent, 85)
    }

    func testFirstGradeInBlankQuarterAndRoundedSemester() {
        var p = periods()
        p[1].grade.percent = nil
        p[2].grade.percent = 80
        XCTAssertEqual(projectSemester(p[2], all: p, edits: ["q2": PercentDelta(percent: 100)])?.percent, 90)
        p[1].grade.percent = 99.2
        p[2].grade.percent = 90
        let edit = ["q1": PercentDelta(percent: 90, delta: 10)]
        XCTAssertEqual(projectSemester(p[2], all: p, edits: edit)?.percent, 95)
        p[2].fields["provider"] = "campus"
        XCTAssertNil(projectSemester(p[2], all: p, edits: edit))
    }

    func testRequiredFinal() throws {
        XCTAssertEqual(try requiredFinal(80, target: 90, weight: 0.2), 130)
        XCTAssertEqual(try requiredFinal(90, target: 81, weight: 0.1), 0)
        XCTAssertEqual(try requiredFinal(90, target: 91, weight: 0.1), 100)
        XCTAssertThrowsError(try requiredFinal(80, target: 90, weight: 0))
        XCTAssertThrowsError(try requiredFinal(80, target: .greatestFiniteMagnitude, weight: 0.01))
    }

    private func section() -> SectionPayload {
        SectionPayload(
            section: ["id": 5, "course_title": "Synthetic", "teacherDisplay": "Teacher"],
            grades: [
                "section": [
                    "section_id": 7,
                    "period": [
                        "period_id": "p1",
                        "assignment": [
                            "grade": [
                                ["assignment_id": 10, "grade": 8, "max_points": 10, "category_id": 1],
                                ["assignment_id": 20, "grade": 20, "max_points": 20, "category_id": 2],
                            ]
                        ],
                    ],
                    "final_grade": ["period_id": "p1", "grade": 93.33, "scale_id": 0],
                ]
            ],
            items: [
                ["id": 10, "grade_item_id": 100, "grading_period": 1, "title": "Alias", "due": "2026-05-01"],
                ["id": 30, "grading_period": 1, "title": "Future"],
            ],
            categories: [
                ["id": 1, "title": "A", "weight": 60, "calculation_type": 2, "drop_lowest": 0],
                ["id": 2, "title": "B", "weight": 40, "calculation_type": 2, "drop_lowest": 0],
            ],
            periods: [["id": 1, "title": "Q1"], ["id": 2, "title": "Q2"]], owner: "7", fetched: 100)
    }

    func testSchoologyMethodsAndMetadata() throws {
        var p = section()
        let result = try parseSection(p)
        XCTAssertEqual(result.map(\.method), [.unknown, .unknown])
        XCTAssertEqual(result[1].fields["schedule_only"], "true")
        XCTAssertEqual(result[0].teacher, "Teacher")
        XCTAssertEqual(result[0].assignments.map(\.title), ["Alias", "Untitled assignment", "Future"])
        let first = result[0].assignments[0]
        XCTAssertEqual(first.fields["matched_item"], "assignment:100")
        XCTAssertEqual(first.fields["matched_item_alias"], "assignment:10")
        XCTAssertEqual(first.fields["event_date_only"], "true")
        p.section["options"] = ["weighted_grading_categories": " TRUE "]
        let weighted = try parseSection(p)[0]
        XCTAssertEqual(weighted.method, .weightedCategories)
        XCTAssertEqual(try calculate(weighted), 88)
        p.section["options"] = ["weighted_grading_categories": false]
        XCTAssertEqual(try parseSection(p)[0].method, .points)
        p.categories[0]["drop_lowest"] = nil
        XCTAssertEqual(try parseSection(p)[0].method, .equalCategories)
        p.categories = []
        XCTAssertEqual(try parseSection(p)[0].method, .points)
        p.section["options"] = ["weighted_grading_categories": "unsupported"]
        XCTAssertEqual(try parseSection(p)[0].method, .unknown)
    }

    func testSchoologyScaleOverridesAndExceptions() throws {
        var p = section()
        p.grades = [
            "section": [
                "section_id": 7,
                "period": [
                    [
                        "period_id": "p1",
                        "assignment": [
                            ["assignment_id": 10, "exception": 1, "grade": 5], ["assignment_id": 20, "grade": "P"],
                        ],
                    ]
                ],
                "final_grade": [
                    ["period_id": "p1", "grade": 0, "scale_id": 9, "override_grade": 0],
                    ["period_id": "p3", "grade": "A", "scale_id": 4, "override": "false"],
                ],
            ]
        ]
        let initial = try parseSection(p)
        XCTAssertNil(initial[0].grade.percent)
        XCTAssertEqual(initial[0].fields["overall_override"], "true")
        XCTAssertTrue(initial[0].assignments[0].score.excused)
        XCTAssertNil(initial[0].assignments[0].score.earned)
        XCTAssertEqual(initial[0].assignments[1].score.letter, "P")
        XCTAssertEqual(initial[1].grade.letter, "A")
        XCTAssertNil(initial[1].fields["overall_override"])
        p.scales = [["id": 9, "type": 1, "hide_numeric": 0]]
        let verified = try parseSection(p)[0]
        XCTAssertEqual(verified.grade.percent, 0)
        XCTAssertEqual(verified.fields["overall_scale_verified_at"], "100")
        p.scales?.append(["id": 9, "type": 1])
        XCTAssertNil(try parseSection(p)[0].grade.percent)
    }

    func testAmbiguousAliasAndLateMetadata() throws {
        var p = section()
        p.items.append(["id": 10, "grade_item_id": 101, "title": "Ambiguous"])
        let a = try parseSection(p)[0].assignments[0]
        XCTAssertNil(a.fields["matched_item"])
        XCTAssertNil(assignmentMetadata(["id": 10, "title": "Mismatch", "max_points": 5], row: a))
        let updated = try XCTUnwrap(
            assignmentMetadata(
                [
                    "id": 10, "title": "Late", "factor": 2, "count_in_grade": 0,
                    "due": "2026-01-01", "grading_period": 1,
                ], row: a, period: "p1"))
        XCTAssertEqual(updated.title, "Late")
        XCTAssertTrue(updated.excluded)
        XCTAssertEqual(updated.multiplier, 2)
        XCTAssertEqual(updated.fields["event_date_only"], "true")
        XCTAssertFalse(compatible(["id": 10, "type": "folder"], id: "10", expectedKind: "assignment"))
    }

    func testMalformedSchoology() {
        var p = section()
        p.categories.append(p.categories[0])
        XCTAssertThrowsError(try parseSection(p))
        p = section()
        p.categories[0]["drop_lowest"] = 1.5
        XCTAssertThrowsError(try parseSection(p))
        p = section()
        p.grades = [
            "section": [
                "section_id": 7,
                "period": [["period_id": "p1", "assignment": []], ["period_id": "p1", "assignment": []]],
            ]
        ]
        XCTAssertThrowsError(try parseSection(p))
        p.grades = ["section": []]
        XCTAssertThrowsError(try parseSection(p))
    }

    private func campusSummary() -> JSONValue {
        func term(_ id: JSONValue, _ name: JSONValue, _ start: JSONValue, _ end: JSONValue, _ tasks: JSONValue)
            -> JSONValue
        {
            [
                "termID": id, "termName": name, "startDate": start, "endDate": end,
                "courses": [
                    ["sectionID": 3, "courseName": "Synthetic", "teacherDisplay": "Teacher", "gradingTasks": tasks]
                ],
            ]
        }
        return [
            [
                "schoolID": 1,
                "terms": [
                    term(1, "Q1", "2026-08-01", "2026-09-30", [["taskID": 4, "taskName": "Quarter", "percent": 80]]),
                    term(
                        2, "Q2", "2026-10-01", "2026-12-31",
                        [
                            [
                                "taskID": 4, "taskName": "Quarter", "progressPercent": 100, "progressScore": "100%",
                                "percent": 50,
                            ],
                            ["taskID": 5, "taskName": "Final", "percent": 95],
                        ]),
                ],
            ]
        ]
    }

    private func campusDetails(_ weight: JSONValue = 3, _ category: JSONValue? = nil) -> JSONRow {
        let cat: JSONValue =
            category ?? [
                "categoryID": 6, "name": "Group",
                "assignments": [
                    ["assignmentID": 8, "scorePoints": 8, "totalPoints": 10, "scoreModifiedDate": "2026-08-10"],
                    ["assignmentID": 9, "scorePoints": 0, "totalPoints": 10, "exempt": false, "excused": true],
                ],
            ]
        return [
            "3": [
                "details": [
                    ["task": ["termID": 1, "taskID": 4], "categories": [cat]],
                    [
                        "task": ["termID": 2, "taskID": 5], "categories": [],
                        "children": [
                            ["termID": 1, "taskID": 4, "calculationWeight": 1],
                            ["termID": 2, "taskID": 4, "calculationWeight": weight],
                        ],
                    ],
                ]
            ]
        ]
    }

    func testCampusCompositeAndIdentity() throws {
        let summary = campusSummary()
        XCTAssertEqual(try campusStudent([["personID": 2], ["student": ["personID": "2"]]]), "2")
        XCTAssertThrowsError(try campusStudent([["personID": 2], ["personID": 3]]))
        XCTAssertThrowsError(try campusStudent(["teacher": ["personID": 2]]))
        XCTAssertEqual(
            try campusChoices(summary),
            [PortalCourseChoice(id: "1:3", section: "3", title: "Synthetic", teacher: "Teacher")])
        let p = try parseCampus(summary, details: campusDetails(), selected: ["1:3"], account: "a")
        XCTAssertEqual(p.map(\.term.weight), [1, 3, nil])
        XCTAssertEqual(p[2].term.name, "Semester 1")
        XCTAssertEqual(p[2].term.start, p[0].term.start)
        XCTAssertEqual(p[1].grade, Grade(percent: 100))
        XCTAssertEqual(p[0].method, .points)
        XCTAssertEqual(try calculate(p[0]), 80)
        XCTAssertEqual(p[0].assignments[0].fields["event_date_only"], "true")
        XCTAssertEqual(semesterComponents(p[2], all: p).count, 2)
        let invalid = try parseCampus(summary, details: campusDetails(-1), selected: ["1:3"], account: "a")
        XCTAssertTrue(invalid.allSatisfy { $0.term.weight == nil })
        XCTAssertTrue(try parseCampus(summary, details: [:], selected: [], account: "a").isEmpty)
    }

    func testCampusDeclarationsAndValidation() throws {
        let summary = campusSummary()
        func parse(_ cat: JSONRow) throws -> SourceCourse {
            try parseCampus(summary, details: campusDetails(3, .object(cat)), selected: ["1:3"], account: "a")[0]
        }
        var cat: JSONRow = [
            "categoryID": "cat", "name": "Group", "useScorePercent": true,
            "assignments": [
                ["assignmentID": 1, "scorePoints": 5, "totalPoints": 10],
                ["assignmentID": 2, "scorePoints": 20, "totalPoints": 20],
            ],
        ]
        XCTAssertEqual(try calculate(parse(cat)), 75)
        cat["usePercent"] = false
        XCTAssertEqual(try parse(cat).method, .unknown)
        cat["useScorePercent"] = false
        cat["dropLowest"] = 1
        XCTAssertEqual(try calculate(parse(cat)), 100)
        cat["dropLowest"] = "bad"
        XCTAssertThrowsError(try parse(cat))
        XCTAssertThrowsError(try campusRows([["schoolID": 1]]))
        XCTAssertThrowsError(try parseCampus(summary, details: [:], selected: ["1:3", "1:3"], account: "a"))
        let wrong: JSONRow = [
            "3": ["details": [["task": ["termID": 1, "taskID": 4, "sectionID": 8], "categories": []]]]
        ]
        XCTAssertThrowsError(try parseCampus(summary, details: wrong, selected: ["1:3"], account: "a"))
    }

    private func canvasSummary(_ weighted: Bool = true, name: JSONValue = "Autumn 2026") -> JSONValue {
        [
            [
                "id": 1, "name": "Synthetic", "enrollments": [["type": "student"]],
                "teachers": [["display_name": "Teacher"]],
                "apply_assignment_group_weights": .bool(weighted), "term": ["id": 3, "name": name],
            ]
        ]
    }

    private func canvasDetails(
        rules: JSONValue = [:], posted: JSONValue = "2026-09-10", user: JSONValue = 9,
        state: JSONValue = "active", weight: JSONValue = 100
    ) -> JSONRow {
        [
            "1:enrollments": [
                [
                    "user_id": 9, "course_id": 1, "type": "StudentEnrollment", "enrollment_state": state,
                    "grades": ["current_score": 80, "current_grade": "B-", "final_score": 91, "final_grade": "A-"],
                ]
            ],
            "1:groups": [
                [
                    "id": 2, "name": "Group", "group_weight": weight, "rules": rules,
                    "assignments": [
                        [
                            "id": 4, "name": "Task", "assignment_group_id": 2, "points_possible": 10,
                            "grading_type": "points",
                            "submission": [
                                "assignment_id": 4, "user_id": user, "posted_at": posted, "graded_at": "2026-09-09",
                                "score": 8, "grade": "B-",
                            ],
                        ]
                    ],
                ]
            ],
        ]
    }

    func testCanvasGroupsGradesAndTerm() throws {
        let summary = canvasSummary()
        XCTAssertEqual(try canvasStudent(["id": 9]), "9")
        XCTAssertEqual(try canvasChoices(summary).first?.teacher, "Teacher")
        let c = try parseCanvas(summary, details: canvasDetails(), account: "a", subject: "9")[0]
        XCTAssertEqual(c.method, .weightedCategories)
        XCTAssertEqual(try calculate(c), 80)
        XCTAssertEqual(c.fields["grade_basis"], "reportedCurrent")
        XCTAssertEqual(descriptor(c).kind, .semester)
        XCTAssertEqual(c.assignments[0].updated, date("2026-09-09"))
        let final = try parseCanvas(
            canvasSummary(false, name: "Training"), details: canvasDetails(state: "completed"), account: "a",
            subject: "9")[0]
        XCTAssertEqual(final.grade, Grade(percent: 91, letter: "A-"))
        XCTAssertEqual(final.method, .points)
        XCTAssertEqual(final.fields["grade_basis"], "reportedFinal")
        XCTAssertNil(final.fields["period_kind"])
    }

    func testCanvasUnpostedAndUnsupportedRules() throws {
        let summary = canvasSummary()
        let hidden = try parseCanvas(summary, details: canvasDetails(posted: .null), account: "a", subject: "9")[0]
            .assignments[0]
        XCTAssertNil(hidden.score.earned)
        XCTAssertNil(hidden.score.letter)
        XCTAssertNil(hidden.updated)
        for details in [
            canvasDetails(rules: ["drop_lowest": 1]), canvasDetails(weight: 90),
            canvasDetails(rules: ["never_drop": [4]]),
        ] {
            let c = try parseCanvas(summary, details: details, account: "a", subject: "9")[0]
            XCTAssertEqual(c.method, .unknown)
            XCTAssertEqual(c.grade.percent, 80)
        }
        var details = canvasDetails()
        details["1:enrollments"] = [
            ["user_id": 9, "type": "StudentEnrollment", "override_grade": "S", "grades": ["current_score": 90]]
        ]
        let overridden = try parseCanvas(summary, details: details, account: "a", subject: "9")[0]
        XCTAssertEqual(overridden.grade, Grade(letter: "S"))
        XCTAssertEqual(overridden.method, .unknown)
    }

    func testCanvasScopeValidation() throws {
        XCTAssertEqual(try canvasID("9007199254740992"), "9007199254740992")
        XCTAssertThrowsError(try canvasID(9007199254740992))
        XCTAssertThrowsError(try canvasID("01"))
        XCTAssertThrowsError(
            try parseCanvas(canvasSummary(), details: canvasDetails(user: 10), account: "a", subject: "9"))
        let enrollment: JSONValue = ["user_id": 9, "type": "StudentEnrollment", "grades": ["current_score": 80]]
        var details = canvasDetails()
        details["1:enrollments"] = [enrollment, enrollment]
        XCTAssertNoThrow(try parseCanvas(canvasSummary(), details: details, account: "a", subject: "9"))
        details["1:enrollments"] = [
            enrollment, ["user_id": 9, "type": "StudentEnrollment", "grades": ["current_score": 81]],
        ]
        XCTAssertThrowsError(try parseCanvas(canvasSummary(), details: details, account: "a", subject: "9"))
    }

    func testDublinScaleAndLevel() {
        XCTAssertEqual(gpaLetters, ["A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D+", "D", "D-", "F"])
        XCTAssertEqual(dublinScale.map(\.points), [4, 3.67, 3.33, 3, 2.67, 2.33, 2, 1.67, 1.33, 1, 0.67, 0])
        for entry in dublinScale where entry.cutoff > 0 {
            XCTAssertEqual(dublinGrade(entry.cutoff - 0.5)?.letter, entry.letter)
            XCTAssertNotEqual(dublinGrade(entry.cutoff - 0.51)?.letter, entry.letter)
        }
        XCTAssertNil(dublinGrade(-0.1))
        XCTAssertNil(dublinGrade(.infinity))
        XCTAssertEqual(
            ["AP Art", "IB Math", "Advanced Placement", "Pre-AP", "Pre IB", "Honours", "Honors", "Applied"].map(
                suggestLevel),
            [.advanced, .advanced, .advanced, .regular, .regular, .honors, .honors, .regular])
    }

    func testGpaKeysConflictProjectionAndCredits() throws {
        var a = course("a", "S1", 95, physical: "a/b")
        a.title = "AP Art"
        a.grade.letter = "B"
        var b = course("b", "S1", 90, physical: "b")
        b.title = "Honors Biology"
        var pass = course("p", "S1", 99, physical: "p")
        pass.title = "Pass"
        pass.grade.letter = "PASS"
        let courses = [a, b, pass]
        let term = try XCTUnwrap(gpaSemesters(courses).first)
        XCTAssertEqual(term.id, "[1,0,0]")
        let equal = estimateGpa(courses, term: term, settings: GpaSettings())
        let key = equal.rows[0].key
        XCTAssertEqual(key, #"["[1,0,0]","a/b"]"#)
        XCTAssertTrue(equal.rows[0].conflict)
        XCTAssertTrue(equal.rows[1].inferredGrade)
        XCTAssertFalse(equal.rows[2].canProject)
        XCTAssertEqual(equal.rows[2].reason, "Non-GPA grade")
        XCTAssertEqual(equal.incomplete, 0)
        XCTAssertEqual(try XCTUnwrap(equal.weighted), (4 + 4.17) / 2, accuracy: 1e-10)
        var settings = GpaSettings(
            weighting: .credits,
            courses: [key: GpaCourseSettings(credits: 2), equal.rows[1].key: GpaCourseSettings(credits: 1)])
        let projected = estimateGpa(courses, term: term, settings: settings, projectedGrades: [key: "A"])
        XCTAssertFalse(projected.rows[0].conflict)
        XCTAssertEqual(try XCTUnwrap(projected.unweighted), (8 + 3.67) / 3, accuracy: 1e-10)
        XCTAssertEqual(try XCTUnwrap(projected.weighted), (10 + 4.17) / 3, accuracy: 1e-10)
        settings.courses[key]?.credits = 101
        XCTAssertEqual(estimateGpa(courses, term: term, settings: settings).incomplete, 1)
        settings.courses[key]?.excluded = true
        XCTAssertEqual(estimateGpa(courses, term: term, settings: settings).incomplete, 0)
    }

    func testGpaBonusThresholdAndQuarterOnlyProjection() throws {
        var a = course("a", "S1", 67, physical: "1")
        a.title = "AP Art"
        var b = course("b", "S1", 70, physical: "2")
        b.title = "IB Math"
        var q = course("q", "Q1", 99, physical: "3")
        q.title = "Quarter"
        let courses = [a, b, q]
        let term = try XCTUnwrap(gpaSemesters(courses).first)
        let result = estimateGpa(courses, term: term, settings: GpaSettings())
        XCTAssertEqual(result.rows.map(\.weightedPoints), [1.33, 2.67, nil])
        XCTAssertEqual(result.rows[2].reason, "No semester grade")
        let projected = estimateGpa(
            courses, term: term, settings: GpaSettings(), projectedGrades: [result.rows[2].key: "B"])
        XCTAssertEqual(projected.incomplete, 0)
    }

    func testOSUEnrollmentGroupingAndOverrides() throws {
        var a = try parseCanvas(canvasSummary(), details: canvasDetails(), account: "a", subject: "9")[0]
        a.title = "AP Art"
        a.grade.letter = "EN"
        var b = a
        b.id = "second"
        b.fields["physical_key"] = b.id
        b.title = "Biology"
        b.term.start = 10
        b.grade = Grade(percent: 95)
        let terms = gpaSemesters([a, b])
        XCTAssertEqual(terms.map(\.id), [#"["carmen","a","3"]"#])
        let term = try XCTUnwrap(terms.first)
        let result = estimateGpa([a, b], term: term, settings: GpaSettings(), policy: .osu)
        XCTAssertEqual(result.rows[0].grade, "E")
        XCTAssertEqual(result.rows[1].reason, "Letter grade needed")
        let settings = GpaSettings(courses: [result.rows[1].key: GpaCourseSettings(level: .advanced, letter: "A-")])
        let override = estimateGpa([a, b], term: term, settings: settings, policy: .osu)
        XCTAssertEqual(override.weighted, 1.85)
        XCTAssertEqual(override.weighted, override.unweighted)
        XCTAssertEqual(osuScale.map(\.points), [4, 3.7, 3.3, 3, 2.7, 2.3, 2, 1.7, 1.3, 1, 0])
    }

    func testCampusOverlapAndAmbiguity() {
        let school = course("a", "S1", 90, end: 100 * ms)
        var campus = course("c", "S1", 90, start: 25 * ms, end: 125 * ms, physical: "c")
        campus.fields["provider"] = "campus"
        XCTAssertEqual(gpaSemesters([school, campus]).count, 1)
        campus.term.start = 25 * ms + 1
        XCTAssertEqual(gpaSemesters([school, campus]).count, 2)
        campus.term.start = 0
        campus.term.end = 100 * ms
        let other = course("b", "S1", 90, start: ms, end: 100 * ms, physical: "b")
        let courses = [school, campus, other]
        let terms = gpaSemesters(courses)
        XCTAssertEqual(terms.count, 3)
        for term in terms { XCTAssertEqual(estimateGpa(courses, term: term, settings: GpaSettings()).rows.count, 1) }
    }

    func testReconciliationHistoryThresholdsAndScope() {
        var c = course("q", "Q1", 80)
        var saved = reconcile([c], now: 1)
        saved[0].hidden = true
        saved[0].order = 7
        saved[0].removed = ["a"]
        for (i, grade) in [
            Grade(percent: 80.009), Grade(percent: 80.01), Grade(percent: 80.01, letter: "B"), Grade(letter: "B"),
            Grade(),
        ].enumerated() {
            c.grade = grade
            saved = reconcile([c], previous: saved, now: Double(i + 2))
        }
        XCTAssertEqual(saved[0].history.map(\.date), [1, 3, 4, 5])
        c.fields["provider"] = "campus"
        c.grade.letter = "B"
        saved = reconcile([c], previous: saved, now: 7)
        XCTAssertEqual(saved[0].history.last?.provider, "campus")
        XCTAssertEqual(saved[0].history.count, 5)
        XCTAssertTrue(saved[0].hidden)
        XCTAssertEqual(saved[0].order, 7)
        XCTAssertEqual(saved[0].removed, ["a"])
    }

    func testReconciliationDedupeAndCalculatedSemester() throws {
        var p = periods()
        p[0].grade = Grade()
        p[0].assignments = [row("a", 0, at: 1), row("a", 8, at: 2)]
        p[0].catalog = p[0].assignments
        p[2].grade = Grade()
        let saved = reconcile(p, now: 1)
        let parent = try XCTUnwrap(saved.first { $0.id == "s" })
        XCTAssertEqual(parent.grade.percent, 90)
        XCTAssertEqual(parent.fields["grade_basis"], "calculated")
        XCTAssertTrue(parent.history.isEmpty)
        XCTAssertNil(saved.first { $0.id == "q1" }?.catalog)
        XCTAssertEqual(saved.flatMap(\.history).count, 1)
        var again = parent.asSourceCourse
        again.grade.percent = 99
        XCTAssertNil(resolveGrades([again])[0].grade.percent)
        p[0].term.weight = .greatestFiniteMagnitude
        XCTAssertNil(resolveGrades(p)[2].grade.percent)
    }

    func testAliasRemapAndLegacyIdentity() {
        var old = Course(source: course())
        old.assignments = [row("q:assignment:1", 5)]
        var next = old
        next.assignments = [row("q:assignment:2", 9)]
        next.assignments[0].fields = ["matched_item": "assignment:2", "matched_item_alias": "assignment:1"]
        next.assignments[0].title = "Untitled assignment"
        XCTAssertEqual(aliasRemap(old, next: next), ["q:assignment:1": "q:assignment:2"])
        let saved = reconcile([next.asSourceCourse], previous: [old])[0]
        XCTAssertEqual(saved.assignments[0].title, old.assignments[0].title)
        XCTAssertEqual(saved.assignments[0].id, old.assignments[0].id)
        next.assignments[0].score.possible = 20
        XCTAssertTrue(aliasRemap(old, next: next).isEmpty)
        next.assignments[0].score.possible = 10
        var duplicate = next.assignments[0]
        duplicate.id = "other"
        next.assignments.append(duplicate)
        XCTAssertTrue(aliasRemap(old, next: next).isEmpty)
        XCTAssertEqual(deduplicateAssignments(next.assignments, schoology: true).map(\.id), ["other"])
        XCTAssertEqual(deduplicateAssignments(next.assignments, schoology: false).count, 2)
    }

    func testGraphAnchorsAndMissingDates() {
        var c = Course(source: course("q", "Q1", 90.15))
        c.assignments = [row("a", 8, at: 1), row("b", 10, at: 3)]
        c.history = [
            GradeObservation(id: "first", date: 2, grade: Grade(percent: 80.01), provider: "schoology"),
            GradeObservation(id: "last", date: 3, grade: Grade(percent: 90.15), provider: "schoology"),
        ]
        let graph = progression(c, all: [c])
        XCTAssertEqual(graph.map(\.calculated), [true, false, false])
        XCTAssertEqual(graph.map(\.percent), [80.01, 80.01, 90.15])
        c.assignments[0].updated = nil
        XCTAssertTrue(calculatedPoints(c).isEmpty)
        c.fields["grade_basis"] = "calculated"
        XCTAssertEqual(calculatedPoints(c).map(\.date), [c.fetched])
        c.assignments[0].due = 300
        XCTAssertTrue(calculatedPoints(c, includeCurrent: false).isEmpty)
        c.assignments[0].due = 1
        c.grade.percent = 91
        XCTAssertTrue(calculatedPoints(c).isEmpty)
    }

    func testGraphRecentWindow() {
        var c = Course(source: course())
        c.history = [0.0, 1, 61, 62].map {
            GradeObservation(id: String($0), date: $0 * ms, grade: Grade(percent: 80), provider: "schoology")
        }
        XCTAssertEqual(recentProgression(c, all: [c], now: 61 * ms).map(\.date), [ms, 61 * ms])
        XCTAssertEqual(c.history.count, 4)
    }

    func testSemesterGraphUsesCompletedQuarterAndActualWeights() {
        var p = periods()
        p[0].term.weight = 3
        p[2].grade.percent = 85
        p[2].fetched = 4 * ms
        var saved = p.map { Course(source: $0) }
        saved[0].history = [GradeObservation(id: "a", date: ms, grade: Grade(percent: 70), provider: "schoology")]
        saved[1].history = [GradeObservation(id: "b", date: 2 * ms, grade: Grade(percent: 100), provider: "schoology")]
        let points = progression(saved[1], all: saved)
        XCTAssertEqual(points.map(\.percent), [70, 85, 85])
        XCTAssertTrue(points.allSatisfy(\.calculated))
        saved[2].fields["overall_override"] = "true"
        XCTAssertEqual(progression(saved[1], all: saved).count, 1)
    }

    func testCurveSplineAndDiscreteEvents() throws {
        let points = [80.0, 100, 90].enumerated().map {
            GraphPoint(id: String($0.offset), date: Double($0.offset), percent: $0.element, calculated: true)
        }
        let graph = gradeCurve(points)
        XCTAssertEqual(try XCTUnwrap(graph.trace(0.25)), 63.8951612903, accuracy: 1e-9)
        XCTAssertEqual(try XCTUnwrap(graph.trace(0.75)), 44.2379032258, accuracy: 1e-9)
        XCTAssertEqual(graph.event(0.25)?.id, "1")
        XCTAssertEqual(graph.event(1.1)?.id, "2")
        XCTAssertEqual(curve([points[0]]), "M0,77 L1000,77")
        XCTAssertNil(gradeCurve([]).trace(0.5))
        let samples = try (0...100).map { try XCTUnwrap(graph.trace(Double($0) / 100)) }
        for i in 1...50 { XCTAssertLessThanOrEqual(samples[i], samples[i - 1]) }
        for i in 51...100 { XCTAssertGreaterThanOrEqual(samples[i], samples[i - 1]) }
        let observed = GraphPoint(id: "obs", date: 0, percent: 70, calculated: false)
        XCTAssertEqual(gradeCurve(points + [observed, points[1]]).points.map(\.id), ["obs", "1", "2"])
    }

    func testWorkspaceSelectionArchiveAndRevisionOrdering() throws {
        let a = Course(source: course("a", physical: "one"))
        let b = Course(source: course("b", physical: "two"))
        var campus = Course(source: course("campus"))
        campus.fields = ["provider": "campus", "provider_account": "account", "physical_key": "campus:account:1:3"]
        var carmen = Course(source: course("carmen"))
        carmen.fields["provider"] = "carmen"
        var state = SavedState(courses: [a, campus, carmen], archivedSchoology: [a, b], campusSelected: ["1:3"])
        XCTAssertEqual(workspaceCourses(state).map(\.id), ["a", "campus", "b"])
        state.campusSelected = []
        var remote = try parseVisibility(["account": "x", "scope": "s", "revision": 2, "hidden": ["two"]])
        state = withVisibility(state, remote: remote)
        XCTAssertEqual(workspaceCourses(state).map(\.id), ["a"])
        remote.revision = 1
        remote.hidden = ["one"]
        XCTAssertEqual(withVisibility(state, remote: remote), state)
        remote.scope = "new"
        state = withVisibility(state, remote: remote)
        XCTAssertEqual(workspaceCourses(state).map(\.id), ["b"])
        state.primaryLms = .carmen
        XCTAssertEqual(workspaceCourses(state).map(\.id), ["carmen"])
        XCTAssertThrowsError(try parseVisibility(["account": "x", "scope": "s", "revision": 2, "hidden": ["a", "a"]]))
        XCTAssertThrowsError(try parseVisibility(["account": "x", "scope": "s", "revision": "2", "hidden": []]))
    }
}
