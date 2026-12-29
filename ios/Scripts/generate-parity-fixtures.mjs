import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { createRequire, registerHooks } from "node:module";
import { mock } from "node:test";

process.env.TZ = "UTC";
const require = createRequire(new URL("../../web/package.json", import.meta.url));
let ts;
try {
  ts = require("typescript");
} catch {
  const git = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: import.meta.dirname, encoding: "utf8" }).trim();
  ts = createRequire(join(git, "../web/package.json"))("typescript");
}
registerHooks({
  load(url, context, next) {
    if (!url.endsWith(".ts")) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    });
    return { format: "module", shortCircuit: true, source: outputText };
  },
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && !/\.\w+$/.test(specifier))
      return next(specifier + ".ts", context);
    return next(specifier, context);
  },
});
const core = name => import(`../../web/src/core/${name}.ts`);
const { syntheticPayload } = await import("../../web/tests/schoology-fixture.ts");
const { campusBackfillFixture } = await import("../../web/tests/campus-fixture.ts");
const { canvasCourses, canvasDetails } = await import("../../web/tests/canvas-fixture.ts");
const { encryptMigrationBackup } = await import("../../web/shared/migration.ts");
const { parseSection } = await core("parser");
const { parseCampus, campusChoices, campusStudent } = await core("campus");
const { parseCanvas, canvasChoices } = await core("canvas");
const { calculate, hypothetical, projectCourse, requiredFinal } = await core("calculator");
const { estimateGpa, gpaSemesters } = await core("gpa");
const { reconcile } = await core("reconcile");
const { progression, recentProgression, gradeCurve } = await core("progression");
const { visibleCourses } = await core("periods");
const { workspaceCourses } = await core("visibility");
const now = Date.parse("2026-11-04T12:00:00Z");
const schoology = ["weighted", "points", "equal", "inferred"].map((name, i) => {
  const owner = String(100 + i);
  const input = { ...syntheticPayload(owner, now), owner, fetched: now };
  if (i) {
    input.periods = input.periods.slice(0, 1);
    input.items = input.items.slice(0, 4);
    const grades = input.grades.section[0];
    grades.period = grades.period.slice(0, 1);
    grades.period[0].assignment.grade.length = 4;
    grades.final_grade = [{ period_id: "p1", grade: 80, scale_id: 0 }];
    input.section.options.weighted_grading_categories = 0;
    if (name === "points") input.categories.forEach(c => c.weight = 0);
    if (name === "equal") {
      input.categories[0].drop_lowest = 1;
      input.items[1].factor = 2;
      grades.final_grade[0].scale_id = 7;
      input.scales = [{ id: 7, type: 1, hide_numeric: 0 }];
    }
    if (name === "inferred") {
      grades.final_grade[0].grade = calculate({ ...parseSection(input)[0], method: "points" });
    }
    if (name === "points") {
      input.items[0].max_points = 0;
      Object.assign(grades.period[0].assignment.grade[0], { grade: 2, max_points: 0 });
    }
  }
  const courses = parseSection(input);
  assert.equal(courses[0].method, ["weightedCategories", "points", "equalCategories", "points"][i]);
  return { input, courses, total: calculate(courses[0]) };
});
const { summary, detail } = campusBackfillFixture();
const roster = [{ personID: 77 }, { studentID: "77" }];
const choices = campusChoices(summary);
const selected = choices.map(c => c.id);
const details = { "100": detail };
const account = "sample";
const campus = { summary, details, roster, student: campusStudent(roster), choices, selected,
  courses: parseCampus(summary, details, selected, account, now) };
const canvas = ["active", "unposted", "completed"].map(mode => {
  const details = canvasDetails();
  if (mode === "unposted") details["101:groups"][0].assignments[0].submission.posted_at = null;
  if (mode === "completed") details["101:enrollments"][0].enrollment_state = "completed";
  return { summary: canvasCourses, details, choices: canvasChoices(canvasCourses),
    courses: parseCanvas(canvasCourses, details, account, "77", now) };
});
let sequence = 0;
mock.method(crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`);
const sources = schoology[0].courses;
const previous = reconcile(sources, [], now - 70 * 86400000);
const changed = structuredClone(sources);
changed[0].grade.percent -= 1;
changed.find(c => c.term.id === "p3").grade.percent -= 0.5;
const courses = reconcile(changed, previous, now);
const quarter = courses.find(c => c.term.id === "p2");
const scenario = { scores: { [quarter.assignments[0].id]: 6 }, ignored: [quarter.assignments[1].id], added: [] };
const scenarios = { [quarter.id]: scenario };
const { base, ...projection } = projectCourse(quarter, scenarios, courses);
assert.ok(projection.overallProjection && projection.separateSemester);
const points = progression(quarter, courses);
const curve = gradeCurve(points);
assert.ok(points.length > 2);
const recent = recentProgression(quarter, courses, now);
assert.ok(recent.length > 0 && recent.length < points.length);
const engine = { previous, changed, courses, id: quarter.id, scenario, edited: calculate(quarter, scenario),
  hypothetical: hypothetical(quarter, scenario), projection, base: base.id,
  final: requiredFinal(87, 90, 0.25), points, recent,
  path: curve.path, samples: [0, 0.125, 0.5, 0.9, 1].map(x => ({ x, y: curve.trace(x), id: curve.event(x).id })) };
const all = [...courses, ...reconcile([...campus.courses, ...canvas[0].courses, ...schoology[1].courses], [], now)];
const ids = rows => rows.map(c => c.id);
const visibility = [{ campusSelected: selected }, { hiddenSchoology: ["100"], campusSelected: [] }, { primaryLms: "carmen" }]
  .map(options => {
    const workspace = workspaceCourses({ courses: all, ...options });
    return { options, workspace: ids(workspace), visible: ids(visibleCourses(workspace, now)) };
  });
function rosterFor(policy) {
  const template = policy === "osu" ? canvas[0].courses[0] : base;
  const rows = policy === "osu" ? [["Lab", "EN"], ["Art", "B+"], ["Math", "A-"]]
    : [["AP History", 92.5], ["Honors Art", 89.49], ["Pre-AP English", 84], ["Math", 76], ["Study", "P"]];
  return rows.map(([title, mark], i) => ({ ...template, id: policy + i, title,
    fields: { ...template.fields, physical_key: policy + "/" + i },
    grade: typeof mark === "number" ? { percent: mark } : { letter: mark }, assignments: [], categories: [] }));
}
const gpa = ["dublin", "osu"].flatMap(policy => {
  const courses = rosterFor(policy);
  const [term] = gpaSemesters(courses, now);
  const { rows } = estimateGpa(courses, term, { weighting: "equal", courses: {} }, {}, policy);
  assert.equal(rows.length, courses.length);
  return ["equal", "credits"].map(weighting => {
    const settings = { weighting, courses: {} };
    const projected = {};
    for (const [i, row] of rows.entries()) {
      const override = settings.courses[row.key] = { credits: i + 1 };
      if (row.title === "Art") override.letter = "A";
      if (row.title === "Math" && policy === "dublin" && weighting === "credits") projected[row.key] = "A-";
    }
    return { courses, policy, term: term.id, settings, projected,
      expected: estimateGpa(courses, term, settings, projected, policy) };
  });
});
const payload = { schema: 1, exportedAt: now, local: { appearance: { theme: "dark" },
  saved: { schema: 1, account, courses: [quarter], scenarios } } };
let archive;
try {
  mock.method(Date, "now", () => now);
  mock.method(crypto, "getRandomValues", bytes => bytes.map((_, i) => i + bytes.length));
  archive = await encryptMigrationBackup(payload, "fixture ☀");
} finally {
  mock.restoreAll();
}
const golden = { now, account, schoology, campus, canvas, engine, visibility, gpa, payload, archive };
writeFileSync(process.argv[2] ?? new URL("../GradeCore/Tests/GradeCoreTests/Fixtures/parity-golden.json", import.meta.url),
  JSON.stringify(golden, null, 2) + "\n");
