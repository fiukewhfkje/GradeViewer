import { describe, expect, it } from "vitest";
import {
  calculatedPoints,
  gradeCurve,
  progression,
  recentProgression,
  type GraphPoint,
} from "../src/core/progression";
import type { Course } from "../src/core/model";
import { reconcile } from "../src/core/reconcile";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GradeGraph } from "../src/GradeGraph";

const points = (values: number[]): GraphPoint[] =>
  values.map((percent, i) => ({
    id: String(i),
    date: 1000 + i,
    percent,
    calculated: true,
  }));

describe("native GradeCurve geometry and event selection", () => {
  it("keeps observations authoritative, stable same-date events and unique identities", () => {
    const curve = gradeCurve([
      { id: "calculated", date: 10, percent: 70, calculated: true },
      { id: "observed", date: 10, percent: 71, calculated: false },
      { id: "a", date: 20, percent: 80, calculated: true },
      { id: "b", date: 20, percent: 81, calculated: true },
      { id: "b", date: 20, percent: 81, calculated: true },
      { id: "bad", date: 30, percent: NaN, calculated: true },
    ]);
    expect(curve.points.map((p) => p.id)).toEqual(["observed", "a", "b"]);
    expect(curve.event(0.24)?.id).toBe("observed");
    expect(curve.event(0.26)?.id).toBe("a");
    expect(curve.event(1)?.id).toBe("b");
  });
  it("traces native cubic geometry while tooltips retain discrete grades and dates", () => {
    const curve = gradeCurve(points([80, 100, 90]));
    expect(curve.trace(0)).toBeCloseTo(129.4193548387);
    expect(curve.trace(0.25)).toBeCloseTo(63.8951612903);
    expect(curve.trace(0.5)).toBeCloseTo(24.5806451613);
    expect(curve.trace(0.75)).toBeCloseTo(44.2379032258);
    expect(curve.event(0.25)?.percent).toBe(100);
    expect(curve.event(0.25)?.date).toBe(1001);

    for (let i = 0; i <= 100; i++) {
      const y = curve.trace(i / 100)!;
      expect(y).toBeGreaterThanOrEqual(24.5806451612);
      expect(y).toBeLessThanOrEqual(i < 50 ? 129.4193548388 : 77.0000000001);
    }
  });
  it("handles empty and single-event series at the native vertical midpoint", () => {
    expect(gradeCurve([]).path).toBe("");
    expect(gradeCurve([]).trace(0.5)).toBeUndefined();
    const curve = gradeCurve(points([99]));
    expect(curve.path).toBe("M0,77 L1000,77");
    expect(curve.trace(0)).toBe(77);
    expect(curve.trace(1)).toBe(77);
    expect(curve.event(1)?.percent).toBe(99);
  });
});

function period(
  id: string,
  name: string,
  start: string,
  end: string,
  percent: number,
  weight: number,
): Course {
  return {
    id,
    title: "Synthetic course",
    teacher: "",
    term: { id, name, start: Date.parse(start), end: Date.parse(end), weight },
    grade: { percent },
    categories: [],
    assignments: [],
    method: "points",
    fetched: Date.parse("2026-12-19T12:00:00Z"),
    fields: { section_id: "fixture" },
    history: [],
    hidden: false,
    order: 0,
    removed: [],
  };
}
function semesterFixture() {
  const q1 = period(
      "q1",
      "Quarter 1",
      "2026-08-01",
      "2026-09-30T23:59:59Z",
      80,
      45,
    ),
    q2 = period(
      "q2",
      "Quarter 2",
      "2026-10-01",
      "2026-12-31T23:59:59Z",
      100,
      45,
    ),
    s = period(
      "s1",
      "Semester 1",
      "2026-08-01",
      "2026-12-31T23:59:59Z",
      90,
      100,
    );
  for (const p of [q1, q2])
    p.assignments = [
      {
        id: p.id + ":score",
        title: "Synthetic assignment",
        updated: p.term.start! + 86400000,
        score: { earned: p.grade.percent, possible: 100, excused: false },
        multiplier: 1,
        excluded: false,
        fields: {},
      },
    ];
  s.history = [
    {
      id: "semester-observed",
      date: s.fetched,
      grade: { percent: 90 },
      provider: "schoology",
    },
  ];
  return { q1, q2, s, all: [q1, q2, s] };
}
describe("semester progression", () => {
  it("includes the completed quarter at the next local midnight", () => {
    const { q1, q2, all } = semesterFixture();
    q1.term.end = Date.parse("2026-09-30");
    q1.fields.period_end_date_only = "true";
    q1.assignments = [];
    q2.fields.period_start_date_only = "true";
    const midnight = new Date(2026, 9, 1).getTime();
    q2.assignments[0].updated = midnight;
    expect(progression(q2, all).find((p) => p.date === midnight)?.percent).toBe(90);
  });
  it("displays only the last 60 days without pruning stored history or adding a boundary point", () => {
    const { s } = semesterFixture(),
      now = s.fetched,
      day = 86400000;
    s.history = [
      {
        id: "old",
        date: now - 61 * day,
        grade: { percent: 70 },
        provider: "schoology",
      },
      {
        id: "boundary",
        date: now - 60 * day,
        grade: { percent: 80 },
        provider: "schoology",
      },
      {
        id: "recent",
        date: now - day,
        grade: { percent: 85 },
        provider: "schoology",
      },
      {
        id: "future",
        date: now + 1,
        grade: { percent: 91 },
        provider: "schoology",
      },
    ];
    const before = JSON.stringify(s);
    expect(recentProgression(s, [s], now).map((p) => p.date)).toEqual([
      now - 60 * day,
      now - day,
      now,
    ]);
    expect(JSON.stringify(s)).toBe(before);
    expect(recentProgression(s, [s], now + 62 * day)).toEqual([]);
  });
  it("starts a new user's graph with one observed grade and leaves an ungraded class empty", () => {
    const { s } = semesterFixture();
    s.term.name = "Course";
    s.grade = { percent: 90 };
    const [saved] = reconcile([s], [], s.fetched);
    const points = recentProgression(saved, [saved], s.fetched);
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({
      percent: 90,
      date: s.fetched,
      calculated: false,
    });
    expect(gradeCurve(points).path).toBe("M0,77 L1000,77");
    s.grade = {};
    const [ungraded] = reconcile([s], [], s.fetched);
    expect(recentProgression(ungraded, [ungraded], s.fetched)).toEqual([]);
  });
  it("combines Q2 with Q1 instead of switching to the Q2 percentage", () => {
    const { q2, all } = semesterFixture(),
      before = JSON.stringify(all);
    const points = progression(q2, all);
    expect(points.map((p) => p.percent)).toEqual([80, 90, 90]);
    expect(points.at(-1)?.id).toBe("semester-observed");
    expect(points.at(-1)?.calculated).toBe(false);
    expect(points.slice(0, 2).every((p) => p.calculated)).toBe(true);
    expect(JSON.stringify(all)).toBe(before);
  });
  it("uses declared unequal weights, includes a real zero exam and omits blank exams", () => {
    const { q1, q2, s, all } = semesterFixture();
    q1.term.weight = 30;
    q2.term.weight = 60;
    const exam = period("exam", "Exam", "2026-12-18", "2026-12-20", 0, 10);
    exam.history = [
      {
        id: "exam-observed",
        date: Date.parse("2026-12-18T12:00:00Z"),
        grade: { percent: 0 },
        provider: "schoology",
      },
    ];
    s.grade.percent = 84;
    s.history[0].grade.percent = 84;
    let points = progression(q2, [...all, exam]);
    expect(points[1].percent).toBeCloseTo(93.3333333333);
    expect(points[2].percent).toBe(84);
    expect(points.at(-1)?.percent).toBe(84);
    exam.grade = {};
    exam.history = [];
    s.grade.percent = 93.3333333333;
    s.history[0].grade.percent = s.grade.percent;
    points = progression(q2, [...all, exam]);
    expect(points.at(-1)?.percent).toBeCloseTo(93.3333333333);
  });
  it("keeps only semester data when weights or baseline cannot support reconstruction", () => {
    const { q1, q2, s, all } = semesterFixture();
    q1.term.weight = undefined;
    expect(progression(q2, all)).toEqual([
      {
        id: "semester-observed",
        date: s.fetched,
        percent: 90,
        calculated: false,
      },
    ]);
    q1.term.weight = 45;
    s.grade.percent = 70;
    s.history[0].grade.percent = 70;
    expect(progression(q2, all).map((p) => p.percent)).toEqual([70]);
  });
  it("suppresses reconstructed history when a weighted exam has an unusable reported grade", () => {
    const { q2, all } = semesterFixture();
    const exam = period("exam", "Exam", "2026-12-18", "2026-12-20", 0, 10);
    exam.grade = {};
    exam.fields.unsupported_overall_scale = "true";
    expect(progression(q2, [...all, exam]).map((p) => p.id)).toEqual([
      "semester-observed",
    ]);
    exam.term.weight = 0;
    exam.grade = { letter: "P" };
    expect(progression(q2, [...all, exam]).map((p) => p.percent)).toEqual([
      80, 90, 90,
    ]);
  });
  it("does not mix semesters, estimate a missing quarter or rewrite observations", () => {
    const { q2, s, all } = semesterFixture();
    const other = period("q3", "Quarter 3", "2027-01-01", "2027-03-31", 12, 45);
    other.history = [
      {
        id: "other-semester",
        date: Date.parse("2027-02-01"),
        grade: { percent: 12 },
        provider: "schoology",
      },
    ];
    expect(progression(q2, [...all, other]).map((p) => p.percent)).toEqual([
      80, 90, 90,
    ]);
    q2.grade = {};
    expect(progression(q2, all).map((p) => p.percent)).toEqual([
      s.grade.percent,
    ]);
  });
});

it("presents the latest grade and date on the keyboard history slider", () => {
  const current = Date.now();
  const c = period("current", "Q1", "2026-08-01", "2026-12-31", 86, 1);
  c.fetched = current;
  c.history = [
    {
      id: "earlier",
      date: current - 86400000,
      grade: { percent: 75 },
      provider: "schoology",
    },
    {
      id: "current",
      date: current,
      grade: { percent: 86 },
      provider: "schoology",
    },
  ];
  const markup = renderToStaticMarkup(
    createElement(GradeGraph, { course: c, all: [c] }),
  );
  expect(markup).toContain('role="slider"');
  expect(markup).toContain('aria-label="Explore grade history"');
  expect(markup).toContain('aria-valuemin="0"');
  expect(markup).toContain('aria-valuemax="1"');
  expect(markup).toContain('aria-valuenow="1"');
  expect(markup).toContain(
    'aria-valuetext="86.00% on ' + new Date(current).toLocaleDateString() + '"',
  );
});

it("uses only dated contributing assignments in calculated graph prefixes", async () => {
  const { calculatedPoints } = await import("../src/core/progression");
  const c = period("weighted", "Q1", "2026-08-01", "2026-09-30", 85, 1);
  c.method = "weightedCategories";
  c.categories = [
    {
      id: "a",
      name: "A",
      method: "points",
      weight: 50,
      dropLowest: 0,
      excluded: false,
    },
    {
      id: "b",
      name: "B",
      method: "points",
      weight: 50,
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
    {
      id: "excluded",
      name: "Excluded",
      method: "points",
      weight: 10,
      dropLowest: 0,
      excluded: true,
    },
  ];
  const row = (
    id: string,
    earned: number,
    categoryID: string,
    updated?: number,
  ) => ({
    id,
    categoryID,
    updated,
    title: id,
    multiplier: 1,
    excluded: false,
    fields: {},
    score: { earned, possible: 100, excused: false },
  });
  const dated = row("dated", 90, "a", 2);
  c.assignments = [
    row("first", 80, "b", 1),
    dated,
    row("zero-weight", 50, "zero"),
    row("excluded-category", 45, "excluded", c.fetched + 1),
    { ...row("excluded", 60, "a"), excluded: true },
    {
      ...row("excused", 70, "a"),
      score: { earned: 70, possible: 100, excused: true },
    },
  ];
  expect(
    calculatedPoints(c).map(({ date, percent }) => [date, percent]),
  ).toEqual([
    [1, 80],
    [2, 85],
  ]);
  dated.updated = undefined;
  expect(calculatedPoints(c)).toEqual([]);
});

it("accepts exact 0.15 percentage-point baseline differences despite floating-point error", () => {
  const course = period(
    "fp",
    "Quarter 1",
    "2026-08-01",
    "2026-12-31T23:59:59Z",
    80.15,
    100,
  );
  course.assignments = [
    {
      id: "a1",
      title: "Synthetic",
      updated: Date.parse("2026-09-10T12:00:00Z"),
      score: { earned: 80, possible: 100, excused: false },
      multiplier: 1,
      excluded: false,
      fields: {},
    },
  ];
  expect(calculatedPoints(course).map((point) => point.percent)).toEqual([80.15]);
  course.grade.percent = 80.16;
  expect(calculatedPoints(course)).toEqual([]);
});
