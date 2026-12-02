import {
  type Assignment,
  type Category,
  type Course,
  type SourceCourse,
  type Scenario,
  calculationSource,
  emptyScenario,
  graded,
  scenarioScore,
  scorePercent,
} from "./model";
import {
  descriptor,
  overall,
  related,
  semesterComponents,
  semesterScale,
} from "./periods";
export class CalculationError extends Error {
  constructor(
    public code:
      | "unknownRules"
      | "incompleteData"
      | "invalidInput"
      | "noGradedAssignments",
  ) {
    super(code);
  }
}
function accumulator(method: "points" | "percent") {
  let earned = 0,
    possible = 0;
  return {
    add(a: Assignment) {
      const value = method === "percent" ? scorePercent(a) : a.score.earned;
      if (value === undefined) throw new CalculationError("incompleteData");
      earned += value * a.multiplier;
      possible += (method === "percent" ? 1 : a.score.possible!) * a.multiplier;
    },
    value() {
      if (method === "points" && possible <= 0)
        throw new CalculationError("noGradedAssignments");
      return method === "points"
        ? (earned / possible) * 100
        : earned / possible;
    },
  };
}
function aggregate(rows: Assignment[], method: "points" | "percent"): number {
  const total = accumulator(method);
  rows.forEach((row) => total.add(row));
  return total.value();
}
export function normalizeScenario(c: SourceCourse, h: Scenario): Scenario {
  const rows = new Map([...c.assignments, ...h.added].map((a) => [a.id, a]));
  return {
    ...h,
    scores: Object.fromEntries(
      Object.entries(h.scores).filter(([id, value]) => {
        const row = rows.get(id);
        return (
          row &&
          Number.isFinite(value) &&
          (row.score.earned === undefined ||
            Math.abs(row.score.earned - value) > 1e-9)
        );
      }),
    ),
    possiblePoints:
      h.possiblePoints &&
      Object.fromEntries(
        Object.entries(h.possiblePoints).filter(
          ([id, value]) =>
            rows.has(id) &&
            Number.isFinite(value) &&
            value >= 0 &&
            rows.get(id)!.score.possible !== value,
        ),
      ),
    ignored: h.ignored.filter((id) => rows.has(id)),
  };
}
function validCategoryWeight(weight: number | undefined): weight is number {
  return weight !== undefined && Number.isFinite(weight) && weight >= 0;
}
export function configuredCategoryWeights(c: SourceCourse) {
  const weights = new Map<string, number>();
  const categories =
    c.method === "weightedCategories"
      ? c.categories.filter((category) => !category.excluded)
      : [];
  let total = 0;
  for (const { id, weight } of categories) {
    if (!validCategoryWeight(weight)) continue;
    weights.set(id, weight);
    total += weight;
  }
  if (total === 0) weights.clear();
  return {
    weights,
    total:
      weights.size === categories.length && Number.isFinite(total) ? total : 0,
  };
}
function categoryContributes(c: SourceCourse, category: Category) {
  return (
    !category.excluded &&
    (c.method !== "weightedCategories" || category.weight !== 0)
  );
}
export function contributingRows(
  c: SourceCourse,
  h: Scenario = emptyScenario(),
) {
  const ignored = new Set(h.ignored);
  const excluded = new Set(
    c.categories.filter((k) => !categoryContributes(c, k)).map((k) => k.id),
  );
  return [...c.assignments, ...h.added].filter(
    (a) =>
      !ignored.has(a.id) &&
      !a.excluded &&
      !a.score.excused &&
      (a.categoryID === undefined || !excluded.has(a.categoryID)),
  );
}
function calculationRows(c: SourceCourse, h: Scenario) {
  const included = contributingRows(c, h).map((a) => {
    const score = scenarioScore(
      a.score,
      h.scores[a.id],
      h.possiblePoints?.[a.id],
    );

    return score === a.score ? a : { ...a, score };
  });
  if (included.some((a) => graded(a) && a.score.earned === undefined))
    throw new CalculationError("incompleteData");
  const rows = included.filter((a) => a.score.earned !== undefined);
  if (
    rows.some(
      (a) =>
        !Number.isFinite(a.score.earned) ||
        !Number.isFinite(a.score.possible) ||
        (a.score.possible ?? -1) < 0 ||
        !Number.isFinite(a.multiplier) ||
        a.multiplier <= 0,
    )
  )
    throw new CalculationError("invalidInput");
  if (!rows.length) throw new CalculationError("noGradedAssignments");
  return rows;
}
function validDrop(n: number) {
  return Number.isSafeInteger(n) && n >= 0;
}
function dropLowest(rows: Assignment[], count: number) {
  return count === 0
    ? rows
    : rows
        .sort(
          (a, b) =>
            (scorePercent(a) ?? Infinity) - (scorePercent(b) ?? Infinity),
        )
        .slice(count);
}

export function calculate(
  c: SourceCourse,
  h: Scenario = emptyScenario(),
): number {
  if (c.method === "unknown") throw new CalculationError("unknownRules");
  const rows = calculationRows(c, h);
  const method = c.method;
  const points = method === "points" || method === "percent";
  const categories = c.categories.filter((k) => categoryContributes(c, k));
  if (points) {
    if (categories.some((k) => !validDrop(k.dropLowest)))
      throw new CalculationError("invalidInput");
    if (!categories.some((k) => k.dropLowest > 0))
      return aggregate(rows, method);
  }
  const groups = new Map(categories.map((k) => [k.id, [] as Assignment[]]));
  for (const row of rows) {
    const group =
      row.categoryID === undefined ? undefined : groups.get(row.categoryID);
    if (!group) throw new CalculationError("incompleteData");
    group.push(row);
  }
  const kept: Assignment[] = [];
  let sum = 0,
    weight = 0;
  for (const category of categories) {
    const group = groups.get(category.id)!;
    if (!group.length) continue;
    if (!validDrop(category.dropLowest))
      throw new CalculationError("invalidInput");
    const remaining = dropLowest(group, category.dropLowest);
    if (!remaining.length) continue;
    if (points) {
      for (const row of remaining) kept.push(row);
    } else {
      const w = c.method === "equalCategories" ? 1 : category.weight;
      if (!validCategoryWeight(w)) throw new CalculationError("unknownRules");
      sum += aggregate(remaining, category.method) * w;
      weight += w;
    }
  }
  if (points && kept.length) return aggregate(kept, method);
  if (weight <= 0) throw new CalculationError("noGradedAssignments");
  return sum / weight;
}
function prefixValue(total: ReturnType<typeof accumulator>) {
  try {
    return total.value();
  } catch (error) {
    if (!(
      error instanceof CalculationError && error.code === "noGradedAssignments"
    ))
      throw error;
  }
}

export function calculatePrefixes(c: SourceCourse, ordered: Assignment[]) {
  if (
    c.method === "unknown" ||
    c.categories.some((k) => categoryContributes(c, k) && k.dropLowest !== 0)
  )
    return;
  const included = new Set(
    calculationRows({ ...c, assignments: ordered }, emptyScenario()),
  );
  if (c.method === "points" || c.method === "percent") {
    const total = accumulator(c.method);
    let value: number | undefined;
    return ordered.map((row) => {
      if (included.has(row)) {
        total.add(row);
        value = prefixValue(total);
      }
      return value;
    });
  }
  const groups = new Map(
    c.categories
      .filter((k) => categoryContributes(c, k))
      .map((k) => [
        k.id,
        {
          weight: c.method === "equalCategories" ? 1 : k.weight,
          total: accumulator(k.method),
          seen: false,
          value: undefined as number | undefined,
        },
      ]),
  );
  for (const row of included) {
    const group =
      row.categoryID === undefined ? undefined : groups.get(row.categoryID);
    if (!group || !validCategoryWeight(group.weight)) return;
  }
  let sum = 0,
    weight = 0,
    incomplete = 0;
  let invalid = false;
  return ordered.map((row) => {
    if (invalid) return;
    if (included.has(row)) {
      const group = groups.get(row.categoryID!)!;
      const w = group.weight!;
      const before = group.value;
      try {
        group.total.add(row);
      } catch (error) {
        if (!(
          error instanceof CalculationError && error.code === "incompleteData"
        ))
          throw error;
        invalid = true;
        return;
      }
      const after = prefixValue(group.total);
      if (!group.seen && after === undefined) incomplete++;
      if (after !== undefined) {
        if (before === undefined) {
          if (group.seen) incomplete--;
          weight += w;
        }
        sum += (after - (before ?? 0)) * w;
      }
      group.seen = true;
      group.value = after;
    }
    return incomplete === 0 && weight > 0 ? sum / weight : undefined;
  });
}
export function safelyCalculate(c: SourceCourse, h?: Scenario) {
  try {
    return calculate(c, h);
  } catch {
    return undefined;
  }
}
export function reportedGradeSupportsTotalPoints(c: SourceCourse) {
  const reported = c.grade.percent;
  if (
    c.method !== "equalCategories" ||
    reported === undefined ||
    c.fields.overall_override === "true" ||
    c.fields.grade_rules_inferred === "true" ||
    c.categories.some(
      (category) => category.method !== "points" || category.dropLowest !== 0,
    ) ||
    new Set(c.assignments.map((assignment) => assignment.id)).size !==
      c.assignments.length
  )
    return false;
  const categoryGrade = safelyCalculate(c);
  const pointsGrade = safelyCalculate({ ...c, method: "points" });
  if (categoryGrade === undefined || pointsGrade === undefined) return false;
  const atHundredths = (percent: number) => Math.round(percent * 100);
  return (
    atHundredths(pointsGrade) === atHundredths(reported) &&
    atHundredths(categoryGrade) !== atHundredths(reported) &&
    (!Number.isInteger(reported) || Math.round(categoryGrade) !== reported)
  );
}
export function reliable(c: SourceCourse) {
  const n = safelyCalculate(c);
  return (
    n !== undefined &&
    c.grade.percent !== undefined &&
    Math.abs(n - c.grade.percent) <= 0.15
  );
}
export function hypothetical(c: SourceCourse, h: Scenario) {
  const edited = safelyCalculate(c, normalizeScenario(c, h));
  if (edited === undefined) return;
  const original = safelyCalculate(c);
  const delta = original === undefined ? undefined : edited - original;
  return {
    percent:
      c.grade.percent !== undefined && delta !== undefined
        ? c.grade.percent + delta
        : edited,
    delta,
  };
}
export function scenarioPeriods(base: Course, courses: Course[]) {
  if (descriptor(base).kind !== "semester") return [base];
  const siblings = related(base, courses);
  return siblings.filter((period) => overall(period, siblings).id === base.id);
}
export function projectCourse(
  course: Course,
  scenarios: Record<string, Scenario>,
  courses: Course[],
) {
  const base = overall(course, courses);
  const edits = new Map(
    scenarioPeriods(base, courses).flatMap((period) => {
      const edit = scenarios[period.id];
      return edit &&
        (edit.added.length ||
          edit.ignored.length ||
          Object.keys(edit.scores).length ||
          Object.keys(edit.possiblePoints ?? {}).length)
        ? [[period.id, hypothetical(calculationSource(period), edit)] as const]
        : [];
    }),
  );
  const periodProjection = edits.get(course.id);
  let overallProjection = edits.get(base.id);
  const editedComponents = edits.size
    ? semesterComponents(base, courses).filter((period) => edits.has(period.id))
    : [];
  if (editedComponents.length) {
    const deltas = editedComponents.map((period) => {
      const delta = edits.get(period.id)?.delta;
      const weight = semesterScale(period, base, courses);
      return delta !== undefined && weight !== undefined
        ? delta * weight
        : undefined;
    });
    // A direct semester edit may describe the same work as a component edit.
    if (
      !edits.has(base.id) &&
      base.grade.percent !== undefined &&
      deltas.every((delta) => delta !== undefined)
    ) {
      const delta = deltas.reduce((sum, value) => sum + value, 0);
      overallProjection = { percent: base.grade.percent + delta, delta };
    } else overallProjection = undefined;
  }
  return {
    base,
    separateSemester: base.id !== course.id,
    hasChanges: edits.size > 0,
    periodProjection,
    overallProjection,
  };
}
export function requiredFinal(current: number, target: number, weight: number) {
  if (
    ![current, target, weight].every(Number.isFinite) ||
    current < 0 ||
    target < 0 ||
    weight <= 0 ||
    weight > 1
  )
    throw new CalculationError("invalidInput");
  const result = (target - current * (1 - weight)) / weight;
  if (!Number.isFinite(result)) throw new CalculationError("invalidInput");
  if (Math.abs(result) <= 1e-9) return 0;
  if (Math.abs(result - 100) <= 1e-9) return 100;
  return result;
}
