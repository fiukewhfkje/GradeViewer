import { describe, it, expect } from "vitest";
import {
  calculate,
  calculatePrefixes,
  configuredCategoryWeights,
  hypothetical,
  projectCourse,
  requiredFinal,
} from "../src/core/calculator";
import {
  type SourceCourse,
  type Course,
  type Assignment,
  emptyScenario,
  scoreInput,
  percentText,
  pointsText,
  updateAge,
} from "../src/core/model";
import {
  parseSection,
  assignmentMetadata,
  itemID,
  date,
} from "../src/core/parser";
import { reconcile, resolveGrades } from "../src/core/reconcile";
import { syntheticPayload } from "./schoology-fixture";
import { parseCampus } from "../src/core/campus";
import { parseCanvas } from "../src/core/canvas";
import { campusDetail, campusSummary } from "./campus-fixture";
import { canvasCourses, canvasDetails } from "./canvas-fixture";
import {
  estimateQuarter,
  latestGradeUpdate,
  contains,
  overall,
  projectSemester,
  exams,
  visibleCourses,
  descriptor,
} from "../src/core/periods";
import { progression, calculatedPoints, curve } from "../src/core/progression";
const score = (
  earned: number | undefined,
  possible = 100,
  id = "a",
): Assignment => ({
  id,
  title: "Synthetic quiz",
  score: { earned, possible, excused: false },
  multiplier: 1,
  excluded: false,
  fields: {},
  updated: 1000,
});
const source = (assignments = [score(80)]): SourceCourse => ({
  id: "test",
  title: "Synthetic course",
  teacher: "",
  term: { id: "q", name: "Quarter" },
  grade: { percent: 80 },
  categories: [],
  assignments,
  method: "points",
  fetched: 3000,
  fields: { section_id: "100" },
});
const course = (s: SourceCourse): Course => ({
  ...s,
  history: [],
  hidden: false,
  order: 0,
  removed: [],
});
it("rejects overflow in point totals and category weighting", () => {
  const huge = source([score(Number.MAX_VALUE, 1)]);
  expect(() => calculate(huge)).toThrow("invalidInput");
  expect(
    hypothetical(source(), {
      ...emptyScenario(),
      scores: { a: Number.MAX_VALUE },
      possiblePoints: { a: 1 },
    }),
  ).toBeUndefined();
  const reported = source([score(0)]);
  reported.grade.percent = Number.MAX_VALUE;
  expect(
    hypothetical(reported, {
      ...emptyScenario(),
      scores: { a: 1e308 },
    }),
  ).toBeUndefined();
  const weighted = source([{ ...score(90), categoryID: "group" }]);
  weighted.method = "weightedCategories";
  weighted.categories = [
    {
      id: "group",
      name: "Group",
      method: "points",
      weight: Number.MAX_VALUE,
      dropLowest: 0,
      excluded: false,
    },
  ];
  expect(() => calculate(weighted)).toThrow("invalidInput");
  expect(calculatePrefixes(weighted, weighted.assignments)).toEqual([
    undefined,
  ]);
});
function periods(exam?: number, q1Weight = 40, q2Weight = 35, examWeight = 25) {
  const base = source(),
    term = (
      id: string,
      name: string,
      start: string,
      end: string,
      weight: number,
      percent?: number,
    ): SourceCourse => ({
      ...structuredClone(base),
      id,
      term: {
        id,
        name,
        start: Date.parse(start),
        end: Date.parse(end),
        weight,
      },
      grade: { percent },
      assignments: [],
      fields: {
        section_id: "100",
        period_start_date_only: "true",
        period_end_date_only: "true",
      },
    });
  const q1 = term("q1", "Q1", "2026-08-01", "2026-10-15", q1Weight, 90),
    q2 = term("q2", "Q2", "2026-10-16", "2026-12-20", q2Weight);
  q2.assignments = [score(undefined)];
  return [
    q1,
    q2,
    term(
      "s",
      "S1",
      "2026-08-01",
      "2026-12-20",
      100,
      (90 * q1Weight + 70 * q2Weight + (exam ?? 0) * examWeight) /
        (q1Weight + q2Weight + (exam === undefined ? 0 : examWeight)),
    ),
    term("e", "Exam", "2026-12-18", "2026-12-20", examWeight, exam),
  ];
}
function semesterDelta(period: SourceCourse, semester: SourceCourse, all: SourceCourse[]) {
  return projectSemester(
    semester,
    all,
    new Map([[period.id, { percent: (period.grade.percent ?? 0) + 1, delta: 1 }]]),
  )?.delta;
}
describe("native calculator rules", () => {
  it("does not save an overflowing calculated semester grade", () => {
    const all = periods(80);
    all[0].grade.percent = Number.MAX_VALUE;
    all[1].grade.percent = 70;
    all[2].grade = {};
    const semester = resolveGrades(all).find((c) => c.id === "s")!;
    expect(semester.grade.percent).toBeUndefined();
    expect(semester.fields.grade_basis).toBeUndefined();
  });
  it("withholds semester projections when a weighted change overflows", () => {
    const all = periods();
    const [q1, q2, semester] = all;
    q2.grade.percent = 70;
    const edits = new Map([
      [q1.id, { percent: Number.MAX_VALUE, delta: Number.MAX_VALUE }],
    ]);
    expect(projectSemester(semester, all, edits)).toBeUndefined();
  });
  it("matches numeric prefixes with exclusions, multipliers and zero-point starts without mutating inputs", () => {
    for (const method of ["points", "percent"] as const) {
      const rows = [
        { ...score(99, 100, "excluded"), excluded: true },
        score(5, method === "points" ? 0 : 20, "extra"),
        score(-5, 20, "negative"),
        { ...score(30, 20, "weighted"), multiplier: 1.25 },
        {
          ...score(0, 100, "excused"),
          score: { earned: 0, possible: 100, excused: true },
        },
        { ...score(10, 20, "category"), categoryID: "excluded" },
      ];
      const c = source(rows);
      c.method = method;
      c.categories = [
        {
          id: "excluded",
          name: "Excluded",
          method: "points",
          dropLowest: 0,
          excluded: true,
        },
      ];
      const before = structuredClone(c);
      for (const row of rows) {
        Object.freeze(row.score);
        Object.freeze(row);
      }
      Object.freeze(rows);
      const expected = rows.map((_, i) => {
        try {
          return calculate({ ...c, assignments: rows.slice(0, i + 1) });
        } catch {
          return undefined;
        }
      });
      expect(calculatePrefixes(c, rows)).toEqual(expected);
      calculate(c, { scores: { negative: 9 }, ignored: [], added: [] });
      expect(c).toEqual(before);
      expect(
        calculatePrefixes({ ...c, method: "weightedCategories" }, rows),
      ).toBeUndefined();
    }
  });
  it("preserves native locale formatting, precision validation and unavailable values", () => {
    for (const digits of [0, 1, 2, 3, 1.5])
      for (const value of [-0, -1.255, 89.999, 1000.25]) {
        expect(percentText(value, digits)).toBe(
          new Intl.NumberFormat(undefined, {
            maximumFractionDigits: digits,
          }).format(value) + "%",
        );
        expect(pointsText(value)).toBe(
          new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(
            value,
          ),
        );
      }
    expect(() => percentText(1, -1)).toThrow(RangeError);
    for (const value of [undefined, NaN, Infinity]) {
      expect(percentText(value)).toBe("—");
      expect(pointsText(value)).toBe("—");
    }
  });
  it("uses points, multipliers and signed extra credit", () => {
    const c = source([score(-5, 20), { ...score(30, 20, "b"), multiplier: 2 }]);
    expect(calculate(c)).toBeCloseTo((55 / 60) * 100);
  });
  it("includes zero-point extra credit in points mode", () =>
    expect(calculate(source([score(80), score(5, 0, "b")]))).toBe(85));
  it("ignores a zero out of zero in a percentage average", () => {
    const c = source([score(80), score(0, 0, "b")]);
    c.method = "percent";
    expect(calculate(c)).toBe(80);
    expect(calculatePrefixes(c, c.assignments)).toEqual([80, 80]);
    expect(() => calculate(c, { ...emptyScenario(), scores: { b: 5 } }))
      .toThrow("zeroPointPercentage");
  });
  it("rejects zero denominators and letter-only contributions", () => {
    expect(() => calculate(source([score(5, 0)]))).toThrow();
    const a = score(undefined);
    a.score.letter = "P";
    expect(() => calculate(source([a]))).toThrow("incompleteData");
  });
  it("drops lowest by percentage before category weighting", () => {
    const c = source([
      score(50),
      score(90, 100, "b"),
      { ...score(80, 100, "c"), categoryID: "y" },
    ]);
    c.assignments[0].categoryID = c.assignments[1].categoryID = "x";
    c.categories = [
      {
        id: "x",
        name: "Tests",
        weight: 70,
        method: "points",
        dropLowest: 1,
        excluded: false,
      },
      {
        id: "y",
        name: "Work",
        weight: 30,
        method: "points",
        dropLowest: 0,
        excluded: false,
      },
    ];
    c.method = "weightedCategories";
    expect(calculate(c)).toBe(87);
  });
  it("normalizes populated category weights and supports percent averaging", () => {
    const c = source([
      { ...score(10, 10), categoryID: "x" },
      { ...score(0, 100, "b"), categoryID: "x" },
    ]);
    c.method = "weightedCategories";
    c.categories = [
      {
        id: "x",
        name: "X",
        weight: 30,
        method: "percent",
        dropLowest: 0,
        excluded: false,
      },
      {
        id: "y",
        name: "Y",
        weight: 70,
        method: "points",
        dropLowest: 0,
        excluded: false,
      },
    ];
    expect(calculate(c)).toBe(50);
  });
  it("rejects unsupported calculator inputs instead of guessing", () => {
    for (const kind of [
      "unknown",
      "missingCategory",
      "missingPoints",
      "badMultiplier",
    ]) {
      const c = source();
      if (kind === "unknown") c.method = "unknown";
      if (kind === "missingCategory") c.method = "equalCategories";
      if (kind === "missingPoints") c.assignments[0].score.possible = undefined;
      if (kind === "badMultiplier") c.assignments[0].multiplier = 0;
      expect(() => calculate(c)).toThrow();
    }
  });
  it("excludes excused, dropped and explicitly excluded assignments", () => {
    const c = source([
      score(80),
      { ...score(0, 100, "b"), excluded: true },
      {
        ...score(0, 100, "c"),
        score: { earned: 0, possible: 100, excused: true },
      },
    ]);
    expect(calculate(c)).toBe(80);
    expect(
      calculate(source([score(80), score(0, 100, "b")]), {
        ...emptyScenario(),
        ignored: ["b"],
      }),
    ).toBe(80);
  });
  it("applies the assignment delta even when the reported grade differs or is overridden", () => {
    const c = source();
    c.grade.percent = 80.01;
    const edit = { ...emptyScenario(), scores: { a: 90 } };
    expect(hypothetical(c, edit)?.percent).toBeCloseTo(90.01);
    c.grade.percent = 90;
    c.fields.overall_override = "true";
    expect(hypothetical(c, edit)).toEqual({ percent: 100, delta: 10 });
    c.grade.percent = undefined;
    expect(hypothetical(c, edit)?.percent).toBe(90);
  });
  it("calculates a local total-points change alongside existing earned-points edits", () => {
    const c = source();
    expect(
      hypothetical(c, { ...emptyScenario(), possiblePoints: { a: 200 } }),
    ).toEqual({ percent: 40, delta: -40 });
    const both = {
      ...emptyScenario(),
      scores: { a: 90 },
      possiblePoints: { a: 75 },
    };
    expect(hypothetical(c, both)).toEqual({ percent: 120, delta: 40 });
    expect(
      hypothetical(c, { ...both, possiblePoints: { a: -1 } })?.percent,
    ).toBe(90);
    expect(c.assignments[0].score).toMatchObject({ earned: 80, possible: 100 });
  });
  it("final calculator accepts actual weights and extra-credit results", () => {
    expect(requiredFinal(80, 90, 0.2)).toBe(130);
    expect(() => requiredFinal(80, 90, 0)).toThrow();
  });
  it("parses signed decimal and invalid score inputs", () => {
    for (const [s, n] of [
      ["-1.25", -1.25],
      ["105.5", 105.5],
      [".5", 0.5],
      ["1,25", 1.25],
      ["−3", -3],
      ["Infinity", undefined],
      ["", undefined],
    ]) {
      expect(scoreInput(String(s))).toBe(n);
    }
  });
});
describe("unavailable scenarios", () => {
  it("withholds a total when every graded assignment is dropped", () => {
    expect(
      hypothetical(source(), { ...emptyScenario(), ignored: ["a"] }),
    ).toBeUndefined();
  });
  it("recovers a total-points projection from a populated cached scope with a missing category", () => {
    const c = course(source([score(80, 100, "a"), score(10, 10, "b")]));
    c.grade.percent = 81.82;
    c.method = "equalCategories";
    c.categories = [{ id: "tests", name: "Tests", method: "points", dropLowest: 0, excluded: false }];
    c.assignments[0].categoryID = "tests";
    const edits = { [c.id]: { ...emptyScenario(), scores: { a: 90 } } };
    expect(projectCourse(c, edits, [c]).overallProjection?.percent)
      .toBeCloseTo(90.91);
    c.grade.percent = 86;
    expect(projectCourse(c, edits, [c]).periodProblem).toBe("incompleteData");
  });
  it("projects populated quarters when Schoology rounded the reported semester grade", () => {
    const all = periods().map(course);
    const [q1, q2, semester] = all;
    q1.assignments = [score(90)];
    q2.grade.percent = 70;
    q2.assignments = [score(70)];
    semester.grade.percent = 81;
    const edits = { [q2.id]: { ...emptyScenario(), added: [score(5, 0, "ec")] } };
    const result = projectCourse(q1, edits, all);
    expect(result.periodProjection).toBeUndefined();
    expect(result.overallProjection?.percent).toBeCloseTo(81 + (5 * 35) / 75);
    expect(projectCourse(q2, edits, all).periodProjection?.percent).toBe(75);
    semester.grade.percent = 99;
    expect(projectCourse(q2, edits, all).overallProjection).toBeUndefined();
  });
  it("keeps the semester projection available before and after the first grade in a blank quarter", () => {
    const all = periods().map(course);
    const [q1, q2, semester] = all;
    q1.assignments = [score(90)];
    semester.grade.percent = 90;
    const edits = { [q1.id]: { ...emptyScenario(), scores: { a: 95 } } };
    expect(projectCourse(q1, edits, all).overallProjection?.percent).toBe(95);
    const first = { ...edits, [q2.id]: { ...emptyScenario(), scores: { a: 80 } } };
    expect(projectCourse(q2, first, all).overallProjection?.percent)
      .toBeCloseTo((95 * 40 + 80 * 35) / 75);
    q2.assignments[0].score.letter = "P";
    expect(projectCourse(q1, edits, all).overallProjection).toBeUndefined();
  });
});
describe("Schoology parsing and replacement", () => {
  const payload = () => ({
    ...syntheticPayload("100", Date.parse("2026-11-10T12:00:00Z")),
    owner: "100",
  });
  function pointsComparison(grade: number | null) {
    const p = payload();
    p.section.options = { weighted_grading_categories: 0 };
    p.items = [];
    const section = (p.grades.section as any[])[0];
    section.period[0].assignment = [
      { assignment_id: "1", category_id: "1", grade: 9, max_points: 10 },
      { assignment_id: "2", category_id: "2", grade: 50, max_points: 100 },
    ];
    section.final_grade[0].grade = grade;
    return p;
  }

  it("uses straight points with absent or zero category weights", () => {
    for (const weighting of [undefined, 0]) {
      for (const weight of [undefined, 0]) {
        const p = pointsComparison(null);
        p.section.options = { weighted_grading_categories: weighting };
        for (const category of p.categories) {
          category.weight = weight;
          delete category.calculation_type;
          delete category.drop_lowest;
        }
        const c = resolveGrades(parseSection(p))[0];
        expect(c.method).toBe("points");
        expect(c.grade.percent).toBeCloseTo((100 * 59) / 110);
        expect(c.categories).toHaveLength(2);
        const edit = {
          ...emptyScenario(),
          scores: { [c.assignments[1].id]: 60 },
        };
        expect(hypothetical(c, edit)?.delta).toBeCloseTo((100 * 10) / 110);
        expect(configuredCategoryWeights(c).weights.size).toBe(0);
      }
    }
  });
  it("exposes explicit category shares without filling missing weights", () => {
    const p = payload();
    const weighted = parseSection(p)[0];
    expect(configuredCategoryWeights(weighted)).toEqual({
      weights: new Map(weighted.categories.map((c) => [c.id, c.weight])),
      total: 100,
    });
    expect(
      configuredCategoryWeights({ ...weighted, method: "equalCategories" })
        .weights.size,
    ).toBe(0);
    delete p.categories[0].weight;
    expect(configuredCategoryWeights(parseSection(p)[0])).toEqual({
      weights: new Map([[weighted.categories[1].id, 70]]),
      total: 0,
    });
  });

  it("preserves explicit category calculation rules when weights are zero", () => {
    const p = pointsComparison(null);
    for (const category of p.categories) category.weight = 0;
    p.categories[0].calculation_type = 1;
    expect(parseSection(p)[0].method).toBe("equalCategories");
    p.categories[0].calculation_type = 2;
    p.categories[0].drop_lowest = 1;
    expect(parseSection(p)[0].method).toBe("equalCategories");
    p.section.options = { weighted_grading_categories: 1 };
    expect(parseSection(p)[0].method).toBe("weightedCategories");
  });

  it("uses straight points for what-if when only straight points reproduce the reported quarter", () => {
    const p = pointsComparison(53.64);
    const c = parseSection(p)[0];
    expect(c.grade.percent).toBe(53.64);
    expect(calculate({ ...c, method: "equalCategories" })).toBe(70);
    expect(c.method).toBe("points");
    const edit = { ...emptyScenario(), scores: { [c.assignments[1].id]: 60 } };
    expect(hypothetical(c, edit)?.delta).toBeCloseTo((100 * 10) / 110);
  });

  it("retains category grading when the reported total cannot distinguish the two methods", () => {
    const ambiguous = pointsComparison(90);
    (ambiguous.grades.section as any[])[0].period[0].assignment[1].grade = 90;
    expect(parseSection(ambiguous)[0].method).toBe("equalCategories");

    const overridden = pointsComparison(53.64);
    (overridden.grades.section as any[])[0].final_grade[0].is_override = true;
    expect(parseSection(overridden)[0].method).toBe("equalCategories");

    const dropped = pointsComparison(53.64);
    dropped.categories[0].drop_lowest = 1;
    expect(parseSection(dropped)[0].method).toBe("equalCategories");

    expect(parseSection(pointsComparison(null))[0].method).toBe(
      "equalCategories",
    );
    expect(parseSection(pointsComparison(70))[0].method).toBe(
      "equalCategories",
    );
  });
  it("joins typed metadata and named ungraded items without duplicate scores", () => {
    const c = parseSection(payload()).find((c) => c.term.id === "p2")!;
    expect(c.assignments).toHaveLength(9);
    expect(
      c.assignments.filter((a) => a.score.earned !== undefined),
    ).toHaveLength(8);
    expect(c.assignments.every((a) => a.title !== "Untitled assignment")).toBe(
      true,
    );
  });
  it("defaults only hidden rules, rejects explicit unsupported methods", () => {
    const p = payload();
    for (const c of p.categories) {
      delete c.calculation_type;
      delete c.drop_lowest;
    }
    expect(parseSection(p)[0].fields.grade_rules_inferred).toBe("true");
    expect(parseSection(p)[0].method).toBe("weightedCategories");
    p.categories[0].calculation_type = 9;
    expect(parseSection(p)[0].method).toBe("unknown");
  });
  it("rejects malformed successful empty grade responses", () => {
    const p = payload();
    p.grades = {};
    expect(() => parseSection(p)).toThrow();
  });
  it("keeps reported zero and letter totals authoritative", () => {
    const p = payload();
    (p.grades.section as any[])[0].final_grade[0].grade = 0;
    expect(resolveGrades(parseSection(p))[0].grade.percent).toBe(0);
    (p.grades.section as any[])[0].final_grade[0].grade = "P";
    expect(resolveGrades(parseSection(p))[0].grade.letter).toBe("P");
  });
  it("distinguishes explicit overrides from disabled flags", () => {
    const p = payload();
    const final = (p.grades.section as any[])[0].final_grade[0];
    final.override = "0";
    final.is_override = false;
    expect(parseSection(p)[0].fields.overall_override).toBeUndefined();
    final.is_override = true;
    expect(parseSection(p)[0].fields.overall_override).toBe("true");
    final.is_override = false;
    final.override_grade = 0;
    expect(parseSection(p)[0].fields.overall_override).toBe("true");
  });
  it("uses a numeric overall scale only after unique visible metadata verification", () => {
    const p = payload();
    (p.grades.section as any[])[0].final_grade[0].scale_id = 17;
    expect(parseSection(p)[0].grade.percent).toBeUndefined();
    expect(
      parseSection({ ...p, scales: [{ id: 17, type: 1, hide_numeric: 0 }] })[0]
        .grade.percent,
    ).toBeDefined();
    expect(
      parseSection({ ...p, scales: [{ id: 17, type: 1, hide_numeric: 1 }] })[0]
        .grade.percent,
    ).toBeUndefined();
  });
  it("rejects conflicting title evidence and preserves score identity", () => {
    const a = {
      ...score(80),
      fields: { assignment_id: "12", type: "assignment", category_id: "1" },
    };
    expect(
      assignmentMetadata({ id: 12, type: "discussion", title: "Wrong" }, a),
    ).toBeUndefined();
    expect(
      assignmentMetadata({ id: 12, title: "Wrong", max_points: 50 }, a),
    ).toBeUndefined();
    expect(
      assignmentMetadata({ id: 12, title: "Correct", max_points: 100 }, a)
        ?.score.earned,
    ).toBe(80);
    expect(itemID({ id: 12, grade_item_id: 0 })).toBe("12");
  });
  it("retains observed history, known titles, order and removed identities", () => {
    const c = source();
    let old = reconcile([c]);
    old[0].removed = ["a"];
    old[0].order = 7;
    old[0].assignments[0].title = "Known title";
    c.assignments[0].title = "Untitled assignment";
    c.grade.percent = 80.01;
    const next = reconcile([c], old);
    expect(next[0].history).toHaveLength(2);
    expect(next[0].assignments[0].title).toBe("Known title");
    expect(next[0].removed).toEqual(["a"]);
    expect(next[0].order).toBe(7);
    expect(reconcile([], next)).toEqual([]);
  });
  it("keeps same-title assignments distinct and repeated identities singular", () => {
    const c = source([score(80), score(80, 100, "b"), score(80)]);
    expect(reconcile([c])[0].assignments).toHaveLength(2);
  });
  it("calculations never become observed history", () => {
    const c = source();
    c.grade = {};
    expect(reconcile([c])[0].history).toEqual([]);
    expect(reconcile([c])[0].grade.percent).toBe(80);
  });
});
describe("native periods and estimates", () => {
  it("recovers a missing quarter across exam states", () => {
    for (const exam of [undefined, 64, 0, 115]) {
      const p = periods(exam),
        e = estimateQuarter(p[1], p);
      expect(e?.percent).toBeCloseTo(70);
      expect(e?.blankExam).toBe(exam === undefined);
    }
  });
  it("limits precision for rounded and amplified inputs", () => {
    let p = periods(undefined, 45, 45, 10);
    p[0].grade.percent = 93.97;
    p[2].grade.percent = 81.99;
    const e = estimateQuarter(p[1], p);
    expect(e?.percent).toBeCloseTo(70.01);
    expect(e?.digits).toBe(1);
    p = periods(undefined, 95, 5, 0);
    expect(estimateQuarter(p[1], p)?.digits).toBe(0);
    p = periods(undefined, 99, 1, 0);
    expect(estimateQuarter(p[1], p)).toBeUndefined();
  });
  it("withholds unsafe quarter estimates", () => {
    for (const kind of [
      "overlap",
      "missingWeight",
      "override",
      "letter",
      "unknownExam",
      "noTitle",
    ]) {
      const p = periods();
      if (kind === "overlap") p.push({ ...p[2], id: "another-semester" });
      if (kind === "missingWeight") p[1].term.weight = undefined;
      if (kind === "override") p[2].fields.overall_override = "true";
      if (kind === "letter") p[1].grade.letter = "P";
      if (kind === "unknownExam") p[3].grade.letter = "P";
      if (kind === "noTitle") p[1].assignments = [];
      expect(estimateQuarter(p[1], p)).toBeUndefined();
    }
  });
  it("replaces estimates with actual totals without changing inputs", () => {
    const p = periods(),
      before = JSON.stringify(p);
    expect(estimateQuarter(p[1], p)).toBeDefined();
    expect(JSON.stringify(p)).toBe(before);
    p[1].grade.percent = 70;
    expect(estimateQuarter(p[1], p)).toBeUndefined();
  });
  it("shares semester totals and preserves read-only exam association", () => {
    const p = periods(64);
    p[1].grade.percent = 70;
    expect(overall(p[1], p).id).toBe("s");
    expect(semesterDelta(p[1], p[2], p)).toBeCloseTo(0.35);
    expect(exams(p[1], p).map((c) => c.id)).toEqual(["e"]);
  });
  it("includes the final local date-only school day", () => {
    const p = periods()[0];
    expect(contains(p, new Date(2026, 9, 15, 23, 59).getTime())).toBe(true);
    expect(contains(p, new Date(2026, 9, 16, 0, 0).getTime())).toBe(false);
  });
  it("keeps a graded semester-only course alongside active quarters", () => {
    const courses = reconcile(periods(90));
    const other = (id: string, key: string) => {
      const c = structuredClone(courses.find((row) => row.id === id)!);
      c.id = key;
      c.fields.section_id = key;
      return c;
    };
    const blank = other("s", "blank");
    blank.grade = {};
    const roster = visibleCourses(
      [...courses, other("s", "semester"), other("e", "exam"), blank],
      new Date(2026, 11, 19).getTime(),
    );
    expect(roster.map((c) => c.id).sort()).toEqual(["q2", "semester"]);
  });
  it("selects one current quarter per physical course", () => {
    const p = reconcile(periods());
    expect(
      visibleCourses(p, Date.parse("2026-11-10")).map((c) => c.id),
    ).toEqual(["q2"]);
  });
});
describe("native progression regressions", () => {
  it("labels explicitly typed terms without ordinals", () => {
    for (const [kind, label] of [
      ["semester", "Semester"],
      ["quarter", "Quarter"],
    ]) {
      const c = source([]);
      c.term.name = "Final";
      c.fields.period_kind = kind;
      expect(descriptor(c).label).toBe(label);
      c.term.name = label + " 2";
      expect(descriptor(c).label).toBe(label[0] + "2");
    }
  });
  it("anchors rounded prefixes in their own intervals", () => {
    for (const first of [89.991, 89.996, 90.004, 90.009]) {
      const c = course(
        source([
          score(first),
          { ...score(160 - first, 100, "b"), updated: 2000 },
        ]),
      );
      c.history = [
        {
          id: "obs",
          date: 1500,
          grade: { percent: 90 },
          provider: "schoology",
        },
        {
          id: "current",
          date: 3000,
          grade: { percent: 80 },
          provider: "schoology",
        },
      ];
      const before = JSON.stringify(c);
      expect(progression(c, [c]).map((p) => p.percent)).toEqual([
        90, 90, 80, 80,
      ]);
      expect(JSON.stringify(c)).toBe(before);
    }
  });
  it("preserves real hundredth changes and does not propagate large offsets", () => {
    const c = course(
      source([score(90.009), { ...score(69.991, 100, "b"), updated: 2000 }]),
    );
    c.history = [
      { id: "obs", date: 1500, grade: { percent: 89 }, provider: "schoology" },
    ];
    expect(progression(c, [c]).map((p) => p.percent)).toEqual([90.009, 89, 80]);
  });
  it("never invents an assignment date", () => {
    const c = source();
    delete c.assignments[0].updated;
    expect(calculatedPoints(c)).toEqual([]);
  });
  it("observations replace reconstruction at identical timestamps", () => {
    const c = course(source());
    c.history = [
      { id: "obs", date: 1000, grade: { percent: 80 }, provider: "schoology" },
    ];
    expect(progression(c, [c])).toHaveLength(1);
    expect(progression(c, [c])[0].calculated).toBe(false);
  });
  it("draws monotone native curve and flattens local extrema", () => {
    const path = curve(
      [0, 100, 0].map((percent, i) => ({
        id: String(i),
        date: i,
        percent,
        calculated: true,
      })),
    );
    expect(path).not.toContain("NaN");
    expect(path).toContain("C");
  });
});

describe("real update dates only", () => {
  it("withholds missing/nonfinite ages and uses actual semester component dates", () => {
    const p = periods();
    expect(latestGradeUpdate(p[1], p)).toBeUndefined();
    expect(updateAge(-Infinity)).toBeUndefined();
    p[0].assignments = [score(80)];
    p[0].assignments[0].updated = Date.parse("2026-10-10T12:00:00Z");
    expect(latestGradeUpdate(p[1], p)).toBe(Date.parse("2026-10-10T12:00:00Z"));
  });
  it("rejects zero/partial/impossible dates and treats timezone-less timestamps as UTC", () => {
    expect(date(0)).toBeUndefined();
    expect(date("2026")).toBeUndefined();
    expect(date("2026-02-30")).toBeUndefined();
    expect(date("2026-10-16 12:30:10.125")).toBe(
      Date.parse("2026-10-16T12:30:10.125Z"),
    );
  });
});

it.each(["points", "percent"] as const)(
  "applies category drops to %s aggregation and rejects incomplete rules",
  (method) => {
    const c = source([
      { ...score(10, 100, "low"), categoryID: "a" },
      { ...score(80, 100, "high"), categoryID: "a" },
      { ...score(20, 50, "other"), categoryID: "b" },
    ]);
    c.method = method;
    c.categories = [
      { id: "a", name: "A", method, dropLowest: 1, excluded: false },
      { id: "b", name: "B", method, dropLowest: 0, excluded: false },
    ];
    expect(calculate(c)).toBeCloseTo(method === "points" ? 200 / 3 : 60);
    expect(calculatePrefixes(c, c.assignments)).toBeUndefined();
    c.assignments[2].categoryID = undefined;
    expect(() => calculate(c)).toThrow("incompleteData");
    c.categories[1].dropLowest = -1;
    expect(() => calculate(c)).toThrow("invalidInput");
  },
);

it.each(["weightedCategories", "equalCategories"] as const)(
  "matches incremental %s calculations for every prefix",
  (method) => {
    const c = source([
      { ...score(5, 0, "credit"), categoryID: "a" },
      { ...score(20, 25, "b"), categoryID: "b", multiplier: 2 },
      { ...score(70, 100, "a"), categoryID: "a" },
      { ...score(10, 50, "b2"), categoryID: "b" },
      { ...score(20, 50, "a2"), categoryID: "a" },
    ]);
    c.method = method;
    c.categories = [
      {
        id: "a",
        name: "A",
        method: "points",
        weight: 4,
        dropLowest: 0,
        excluded: false,
      },
      {
        id: "b",
        name: "B",
        method: "percent",
        weight: 1,
        dropLowest: 0,
        excluded: false,
      },
    ];
    const prefixes = calculatePrefixes(c, c.assignments);
    expect(prefixes).toHaveLength(c.assignments.length);
    for (const [i, value] of prefixes!.entries()) {
      const prefix = { ...c, assignments: c.assignments.slice(0, i + 1) };
      if (i < 2) {
        expect(value).toBeUndefined();
        expect(() => calculate(prefix)).toThrow("noGradedAssignments");
      } else expect(value).toBeCloseTo(calculate(prefix));
    }
  },
);

it("does not validate contributions from a weighted category with a declared zero weight", () => {
  const c = source([
    { ...score(80), categoryID: "active" },
    {
      ...score(undefined, 0, "letter"),
      categoryID: "zero",
      score: { letter: "P", excused: false },
    },
    {
      ...score(10, 0, "missing-points"),
      categoryID: "zero",
      score: { earned: 10, excused: false },
    },
  ]);
  c.method = "weightedCategories";
  c.categories = [
    {
      id: "active",
      name: "Active",
      method: "points",
      weight: 100,
      dropLowest: 0,
      excluded: false,
    },
    {
      id: "zero",
      name: "Zero",
      method: "points",
      weight: 0,
      dropLowest: 2,
      excluded: false,
    },
  ];
  expect(calculate(c)).toBe(80);
  expect(calculatePrefixes(c, c.assignments)).toEqual([80, 80, 80]);
  c.categories[1].weight = undefined;
  expect(() => calculate(c)).toThrow("incompleteData");
  c.assignments = [c.assignments[0]];
  c.categories[0].weight = undefined;
  expect(() => calculate(c)).toThrow("unknownRules");
});

it("deduplicates assignment contributions before calculating quarter and semester totals", () => {
  const [q, , semester] = periods();
  q.grade = semester.grade = {};
  q.assignments = [
    { ...score(20), updated: 50 },
    { ...score(70), updated: 100 },
    { ...score(100), updated: 100 },
    score(60, 100, "different"),
  ];
  const saved = reconcile([q, semester]);
  expect(
    saved.map((row) => [row.id, row.grade.percent, row.history.length]),
  ).toEqual([
    ["q1", 80, 0],
    ["s", 80, 0],
  ]);
  expect(saved[0].assignments.map((row) => row.score.earned)).toEqual([
    100, 60,
  ]);
});

it("resolves indexed aliases once and applies late assignment grading metadata", () => {
  const row = {
    ...score(75),
    fields: { assignment_id: "12", type: "assignment" },
  };
  expect(
    assignmentMetadata(
      { id: 12, title: "Synthetic work", factor: "2", count_in_grade: 0 },
      row,
    ),
  ).toMatchObject({ multiplier: 2, excluded: true, score: row.score });
  expect(
    assignmentMetadata(
      { id: 12, title: "Synthetic work" },
      { ...row, multiplier: 3, excluded: true },
    ),
  ).toMatchObject({ multiplier: 3, excluded: true });
  const p = { ...syntheticPayload(), owner: "100" };
  const c = parseSection(p).find((x) => x.assignments.length)!;
  const target = c.assignments.find((a) => a.score.earned !== undefined)!;
  const id = target.fields.assignment_id;
  p.items = [
    {
      id,
      grade_item_id: "synthetic-distinct-grade-node",
      type: target.fields.type,
      title: "Synthetic alias",
      grading_period: c.term.id.replace(/^p/, ""),
    },
  ];
  const assignments = parseSection(p).find((x) => x.id === c.id)!.assignments;
  expect(assignments.find((a) => a.id === target.id)?.title).toBe(
    "Synthetic alias",
  );
  expect(
    assignments.some((a) => a.id.endsWith("synthetic-distinct-grade-node")),
  ).toBe(false);
  p.items.push({ ...p.items[0], grade_item_id: "ambiguous-grade-node" });
  expect(
    parseSection(p)
      .find((x) => x.id === c.id)!
      .assignments.find((a) => a.id === target.id)?.title,
  ).not.toBe("Synthetic alias");
});

it("counts compatible typed aliases once and retains a legacy saved assignment ID", () => {
  const payload = { ...syntheticPayload(), owner: "100" };
  const item = payload.items[0];
  item.grade_item_id = "canonical-item";
  const previous = reconcile(parseSection(payload));
  const saved = previous.find((c) => c.term.id === "p1")!;
  const oldID = saved.assignments.find(
    (a) => a.fields.assignment_id === item.id,
  )!.id;
  for (const row of saved.assignments) {
    delete row.fields.matched_item;
    delete row.fields.matched_item_alias;
  }
  saved.removed = [oldID];
  const sections = payload.grades.section as {
    period: { assignment: { grade: Record<string, unknown>[] } }[];
  }[];
  const rows = sections[0].period[0].assignment.grade;
  rows.push({
    ...rows[0],
    assignment_id: "canonical-item",
    grade: 13,
    timestamp: Number(rows[0].timestamp) + 1,
  });
  rows.push({
    ...rows.at(-1),
    type: "discussion",
    grade: 11,
  });
  const sources = parseSection(payload);
  const parsed = sources.find((c) => c.id === saved.id)!;
  expect(
    parsed.assignments.filter(
      (a) => a.fields.matched_item === "assignment:canonical-item",
    ),
  ).toMatchObject([{ score: { earned: 13 } }]);
  expect(parsed.assignments).toContainEqual(
    expect.objectContaining({
      id: expect.stringMatching(/:discussion:canonical-item$/),
      score: expect.objectContaining({ earned: 11 }),
    }),
  );
  const reconciled = reconcile(sources, previous).find(
    (c) => c.id === saved.id,
  )!;
  expect(reconciled.removed).toEqual([oldID]);
  expect(
    reconciled.assignments.find((a) => a.id === oldID)?.score.earned,
  ).toBe(13);
  expect(
    reconciled.assignments.some((a) =>
      a.id.endsWith(":assignment:canonical-item"),
    ),
  ).toBe(false);
});

it("uses the verified IC percent when the progress score is numeric", () => {
  const summary = structuredClone(campusSummary);
  const task = summary[0].terms[0].courses[0].gradingTasks[0];
  for (const progressScore of ["90", "90.00%", " A- "]) {
    task.progressScore = progressScore;
    const [c] = parseCampus(
      summary,
      { 100: campusDetail },
      ["1:100"],
      "student",
    );
    expect(c.grade).toEqual({
      percent: 90,
      letter: progressScore.trim() === "A-" ? "A-" : undefined,
    });
  }
});

it("clamps final-grade boundary noise and rejects overflow", () => {
  expect(requiredFinal(80, 64 - 1e-11, 0.2)).toBe(0);
  expect(requiredFinal(80, 84 + 1e-11, 0.2)).toBe(100);
  expect(requiredFinal(80, 84 + 1e-5, 0.2)).toBeGreaterThan(100);
  expect(() => requiredFinal(0, 100, Number.MIN_VALUE)).toThrow(
    "invalidInput",
  );
});

it("accepts declared weighting flags and treats unsupported values as unknown", () => {
  const p = { ...syntheticPayload(), owner: "100" };
  p.categories = [];
  for (const [flag, method] of [
    [true, "weightedCategories"],
    [1, "weightedCategories"],
    ["TrUe", "weightedCategories"],
    [false, "points"],
    [0, "points"],
    ["FaLsE", "points"],
    [null, "points"],
    [undefined, "points"],
    ["unsupported", "unknown"],
    [2, "unknown"],
    [{}, "unknown"],
  ] as const) {
    p.section.options = { weighted_grading_categories: flag };
    expect(parseSection(p).every((c) => c.method === method)).toBe(true);
  }
});

it("validates calendar title dates and normalizes only timezone-free Schoology midnight", () => {
  for (const [text, expected] of [
    ["2026-02-28T00:00:00.000", "true"],
    ["2026-02-28 00:00:00.00", "true"],
    ["2026-02-28T00:00:00.000Z", "false"],
  ]) {
    const p = { ...syntheticPayload(), owner: "100" };
    p.periods[0].end = text;
    const c = parseSection(p).find((c) => c.term.id === "p" + p.periods[0].id)!;
    expect(c.fields.period_end_date_only).toBe(expected);
  }
  expect(
    descriptor({
      ...source(),
      term: { id: "q", name: "Quarter 1 (2026-02-01 to 2026-02-30)" },
    }).end,
  ).toBeUndefined();
});

it("associates zoned periods by instant even when school calendar days overlap", () => {
  const [, q, s, exam] = periods(0);
  for (const c of [q, s, exam]) {
    c.fields.period_start_date_only = c.fields.period_end_date_only = "false";
    c.term.end = Date.parse("2026-12-20T15:00:00Z");
  }
  q.term.start = Date.parse("2026-10-16T10:00:00Z");
  s.term.end = Date.parse("2026-12-20T13:00:00Z");
  exam.term.end = Date.parse("2026-12-20T16:00:00Z");
  expect(overall(q, [q, s]).id).toBe(q.id);
  expect(exams(q, [q, exam])).toEqual([]);
  s.term.end = exam.term.end = q.term.end;
  expect(overall(q, [q, s]).id).toBe(s.id);
  expect(exams(q, [q, exam])).toEqual([exam]);
});

it("requires a consistent semester baseline and distinguishes blank exams from real zeroes", () => {
  const p = periods();
  p[3].term.weight = undefined;
  expect(estimateQuarter(p[1], p)).toMatchObject({ blankExam: true });
  p[1].grade.percent = 70;
  expect(semesterDelta(p[1], p[2], p)).toBeCloseTo(35 / 75);
  p[2].grade.percent! += 0.151;
  expect(semesterDelta(p[1], p[2], p)).toBeUndefined();
  p[2].grade.percent! -= 0.151;
  p[0].fields.overall_override = "true";
  expect(semesterDelta(p[1], p[2], p)).toBeUndefined();
  delete p[0].fields.overall_override;
  p[2].fields.overall_override = "true";
  expect(semesterDelta(p[1], p[2], p)).toBeCloseTo(35 / 75);
  delete p[2].fields.overall_override;
  p[3].grade.percent = 0;
  expect(semesterDelta(p[1], p[2], p)).toBeUndefined();
  delete p[1].grade.percent;
  expect(estimateQuarter(p[1], p)).toBeUndefined();
});

it("selects the current or latest graded window when term labels repeat across school years", () => {
  const current = course(periods()[0]);
  const old = structuredClone(current);
  old.id = "earlier-q1";
  old.term.start! -= 365 * 86400000;
  old.term.end! -= 365 * 86400000;
  expect(visibleCourses([old, current], Date.parse("2026-09-12"))).toEqual([
    current,
  ]);
  expect(visibleCourses([old, current], Date.parse("2026-11-12"))).toEqual([
    current,
  ]);
});

it("selects a dated active period over a stronger undated grade and still shows undated-only courses", () => {
  const current = course(periods()[0]);
  current.grade = {};
  current.assignments = [];
  const undated = course({
    ...current,
    id: "undated",
    term: { id: "legacy-quarter", name: "Quarter 1" },
    grade: { percent: 100 },
    assignments: [score(100)],
  });
  const other = {
    ...undated,
    id: "undated-only",
    fields: { ...undated.fields, physical_key: "different-course" },
  };
  expect(
    visibleCourses([undated, current, other], Date.parse("2026-09-12")).map(
      (c) => c.id,
    ),
  ).toEqual([current.id, other.id]);
});

it("keeps finished current-year semester-only courses visible during S2 while omitting prior school years", () => {
  const s1 = reconcile(periods());
  const dayMs = 86_400_000;
  const q3Start = Date.parse("2027-01-06T00:00:00Z");
  const q3End = Date.parse("2027-03-14T00:00:00Z");
  const yearLongQ3 = {
    ...structuredClone(s1[1]),
    id: "q3",
    term: { id: "q3", name: "Quarter 3", start: q3Start, end: q3End, weight: 45 },
    grade: { percent: 91 },
    fields: { ...s1[1].fields, period_id: "q3", period_kind: "quarter" },
  };
  const sem1Only = s1.map((c) => ({
    ...structuredClone(c),
    id: "sem1-" + c.id,
    grade: c.id === "q2" ? { percent: 94 } : c.grade,
    fields: { ...c.fields, physical_key: "sem1-only", section_id: "sem1-only" },
  }));
  const priorYear = {
    ...structuredClone(s1[0]),
    id: "prior-year-q1",
    term: {
      ...s1[0].term,
      start: s1[0].term.start! - 365 * dayMs,
      end: s1[0].term.end! - 365 * dayMs,
    },
    fields: { ...s1[0].fields, physical_key: "prior-year", section_id: "prior-year" },
  };
  const shown = visibleCourses(
    [...s1, yearLongQ3, ...sem1Only, priorYear],
    Date.parse("2027-02-10T12:00:00Z"),
  );
  expect(shown.map((c) => c.id)).toEqual(["q3", "sem1-q2"]);
});

it("calculates a semester without zero-weight letter grades and keeps teacher override projections", () => {
  const p = periods();
  p[1].grade = { percent: 70 };
  p[2].grade = {};
  p[3].grade = { letter: "P" };
  p[3].term.weight = 0;
  const calculated = resolveGrades(p);
  expect(calculated[2].grade.percent).toBeCloseTo(
    (p[0].grade.percent! * 40 + 70 * 35) / 75,
  );
  p[3].term.weight = 25;
  expect(resolveGrades(p)[2].grade.percent).toBeUndefined();
  p[3].grade = { percent: 100 };
  p[2].grade = { percent: 97 };
  p[2].fields.overall_override = "true";
  expect(semesterDelta(p[1], p[2], p)).toBeCloseTo(0.35);
});

it("omits newly parsed and previously supplied assignment catalogs", () => {
  expect(
    parseSection({ ...syntheticPayload(), owner: "100" }).every(
      (c) => c.catalog === undefined,
    ),
  ).toBe(true);
  const legacy = { ...source(), catalog: [score(80)] };
  expect(reconcile([legacy])[0].catalog).toBeUndefined();
  expect(legacy.catalog).toHaveLength(1);
});

it("keeps portal teacher names and rejects duplicate categories and assignment identities", () => {
  const campus = structuredClone(campusDetail);
  const categories = campus.details[0].categories;
  categories.push(structuredClone(categories[0]));
  expect(() =>
    parseCampus(campusSummary, { 100: campus }, ["1:100"], "student"),
  ).toThrow("malformedCampus");
  categories.pop();
  categories[0].assignments.push(structuredClone(categories[0].assignments[0]));
  expect(() =>
    parseCampus(campusSummary, { 100: campus }, ["1:100"], "student"),
  ).toThrow("malformedCampus");
  const details = canvasDetails();
  const groups = details["101:groups"];
  expect(parseCanvas(canvasCourses, details, "student", "77")[0].teacher).toBe(
    "Synthetic Instructor",
  );
  groups.push(structuredClone(groups[0]));
  expect(() => parseCanvas(canvasCourses, details, "student", "77")).toThrow(
    "malformedCanvas",
  );
  groups.pop();
  (groups[1].assignments as unknown[]).push({
    ...groups[0].assignments[0],
    assignment_group_id: 12,
  });
  expect(() => parseCanvas(canvasCourses, details, "student", "77")).toThrow(
    "malformedCanvas",
  );
});

it("limits grade update dates to assignments in the related physical course", () => {
  const c = source();
  const unrelated = {
    ...source([{ ...score(40), updated: 2000 }]),
    fields: { section_id: "other" },
  };
  expect(latestGradeUpdate(c, [unrelated, c])).toBe(1000);
});

it("rejects duplicate Schoology category weights and period scopes", () => {
  const payload = { ...syntheticPayload(), owner: "100" };
  payload.categories.push({ ...payload.categories[0] });
  expect(() => parseSection(payload)).toThrow("malformed");
  payload.categories.pop();
  const periods = (payload.grades.section as { period: unknown[] }[])[0].period;
  periods.push(structuredClone(periods[0]));
  expect(() => parseSection(payload)).toThrow("malformed");
});

it("rejects duplicate selected Campus tasks and conflicting detail sections", () => {
  const summary = structuredClone(campusSummary);
  const tasks = summary[0].terms[0].courses[0].gradingTasks;
  const details = structuredClone(campusDetail);
  const parse = () => parseCampus(summary, { 100: details }, ["1:100"], "student");
  tasks.push({ ...tasks[0], progressPercent: 25 });
  expect(parse).toThrow("malformedCampus");
  tasks.pop();
  Object.assign(details.details[0].task, { sectionID: 101 });
  expect(parse).toThrow("malformedCampus");
});

it("rejects Canvas groups and assignments from another course", () => {
  for (const nested of [false, true]) {
    const details = canvasDetails();
    const group = details["101:groups"][0];
    Object.assign(nested ? group.assignments[0] : group, { course_id: 102 });
    expect(() => parseCanvas(canvasCourses, details, "student", "77")).toThrow(
      "malformedCanvas",
    );
  }
});
