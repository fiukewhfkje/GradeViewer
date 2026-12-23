import {
  type Assignment,
  type SourceCourse,
  type Course,
  hasTitle,
  courseOrder,
  isSchoology,
} from "./model";
import { safelyCalculate } from "./calculator";
import { descriptor, semesterComponents } from "./periods";
export function deduplicateAssignments(
  rows: Assignment[],
  schoology: boolean,
) {
  function latestBy(
    input: Iterable<Assignment>,
    keyFor: (row: Assignment) => string,
  ) {
    const byKey = new Map<string, Assignment>();
    for (const row of input) {
      const key = keyFor(row);
      const old = byKey.get(key);
      if (!old || (row.updated ?? -Infinity) >= (old.updated ?? -Infinity))
        byKey.set(key, row);
    }
    return byKey.values();
  }
  const byID = latestBy(rows, (row) => row.id);
  return [
    ...(schoology
      ? latestBy(byID, (row) => row.fields.matched_item ?? row.id)
      : byID),
  ];
}

const matchedKeys = (row: Assignment) =>
  [row.fields.matched_item, row.fields.matched_item_alias].filter(Boolean);

function compatibleAlias(saved: Assignment, incoming: Assignment) {
  return (
    (saved.score.possible === undefined ||
      incoming.score.possible === undefined ||
      saved.score.possible === incoming.score.possible) &&
    (saved.categoryID === undefined ||
      incoming.categoryID === undefined ||
      saved.categoryID === incoming.categoryID)
  );
}

export function aliasRemap(previous: Course, next: Course): Map<string, string> {
  const remap = new Map<string, string>();
  if (!isSchoology(previous) || !isSchoology(next) || previous.id !== next.id)
    return remap;
  const liveIDs = new Set(next.assignments.map((row) => row.id));
  const retired = previous.assignments.filter((row) => !liveIDs.has(row.id));
  if (!retired.length) return remap;
  const byMatch = new Map<string, Assignment[]>();
  for (const row of next.assignments)
    for (const key of matchedKeys(row)) {
      const matches = byMatch.get(key);
      if (matches) matches.push(row);
      else byMatch.set(key, [row]);
    }
  const prefix = next.id + ":";
  for (const row of retired) {
    const matches = new Set(
      matchedKeys(row).flatMap((key) => byMatch.get(key) ?? []),
    );
    if (row.id.startsWith(prefix))
      for (const candidate of byMatch.get(row.id.slice(prefix.length)) ?? [])
        if (
          !row.fields.matched_item ||
          row.fields.matched_item === candidate.fields.matched_item
        )
          matches.add(candidate);
    const compatible = [...matches].filter((a) => compatibleAlias(row, a));
    if (compatible.length === 1) remap.set(row.id, compatible[0].id);
  }
  return remap;
}

function cloneSourceCourse(
  s: Omit<SourceCourse, "catalog">,
  assignments: Assignment[],
): SourceCourse {
  return {
    ...s,
    term: { ...s.term },
    grade: { ...s.grade },
    fields: { ...s.fields },
    categories: s.categories.map((category) => ({ ...category })),
    assignments: assignments.map((a) => ({
      ...a,
      score: { ...a.score },
      fields: { ...a.fields },
    })),
  };
}

export function resolveGrades(input: SourceCourse[]): SourceCourse[] {
  const rows = input.map((s) => {
    const { catalog: _catalog, ...source } = s;
    const c = cloneSourceCourse(
      source,
      deduplicateAssignments(s.assignments, isSchoology(s)),
    );
    if (c.fields.grade_basis === "calculated") {
      delete c.grade.percent;
      delete c.fields.grade_basis;
    }
    if (c.grade.percent === undefined && !c.grade.letter) {
      const n = safelyCalculate(c);
      if (n !== undefined) {
        c.grade.percent = n;
        c.fields.grade_basis = "calculated";
      }
    }
    return c;
  });
  for (const c of rows.filter(
    (c) =>
      descriptor(c).kind === "semester" &&
      c.grade.percent === undefined &&
      !c.grade.letter,
  )) {
    const children = semesterComponents(c, rows);
    if (
      !children.length ||
      children.some(
        (x) =>
          !Number.isFinite(x.grade.percent) ||
          x.term.weight === undefined ||
          !Number.isFinite(x.term.weight) ||
          x.term.weight < 0,
      )
    )
      continue;
    const weight = children.reduce((s, x) => s + x.term.weight!, 0);
    if (weight <= 0 || !Number.isFinite(weight)) continue;
    const percent =
      children.reduce((s, x) => s + x.grade.percent! * x.term.weight!, 0) /
      weight;
    if (!Number.isFinite(percent)) continue;
    c.grade.percent = percent;
    c.fields.grade_basis = "calculated";
  }
  return rows;
}
export function reconcile(
  input: SourceCourse[],
  previous: Course[] = [],
  now = Date.now(),
): Course[] {
  const byID = new Map<string, SourceCourse>();
  for (const c of input) {
    const old = byID.get(c.id);
    if (!old || old.fetched <= c.fetched) byID.set(c.id, c);
  }
  const previousByID = new Map(previous.map((c) => [c.id, c]));
  return resolveGrades(
    [...byID.values()].sort((a, b) => a.id.localeCompare(b.id)),
  )
    .map((source, index) => {
      const old = previousByID.get(source.id);
      const savedAssignments = new Map(
        old?.assignments.map((a) => [a.id, a]),
      );
      const liveIDs = new Set(source.assignments.map((a) => a.id));
      const schoology = isSchoology(source);
      const savedMatches = new Map(
        old?.assignments
          .filter((a) => a.fields.matched_item)
          .map((a) => [a.fields.matched_item, a]),
      );
      const assignments = source.assignments.map((a) => {
        let saved = savedAssignments.get(a.id);
        if (!saved && schoology && a.fields.matched_item) {
          const matched = savedMatches.get(a.fields.matched_item);
          if (matched && !liveIDs.has(matched.id)) saved = matched;
          else
            for (const key of matchedKeys(a)) {
              const row = savedAssignments.get(`${source.id}:${key}`);
              if (
                row &&
                !liveIDs.has(row.id) &&
                (!row.fields.matched_item ||
                  row.fields.matched_item === a.fields.matched_item) &&
                compatibleAlias(row, a)
              ) {
                saved = row;
                break;
              }
            }
        }
        if (!saved) return a;
        liveIDs.add(saved.id);
        return {
          ...a,
          id: saved.id,
          title: !hasTitle(a) && hasTitle(saved) ? saved.title : a.title,
        };
      });
      const history = old?.history
          ? old.history.map((entry) => ({
              ...entry,
              grade: { ...entry.grade },
            }))
          : [],
        g = source.grade,
        last = history.at(-1);
      if (
        source.fields.grade_basis !== "calculated" &&
        (g.percent !== undefined || g.letter) &&
        (!last ||
          last.provider !== (source.fields.provider ?? "schoology") ||
          last.grade.letter !== g.letter ||
          (last.grade.percent === undefined) !== (g.percent === undefined) ||
          (g.percent !== undefined &&
            last.grade.percent !== undefined &&
            Math.abs(g.percent - last.grade.percent) + 1e-9 >= 0.01))
      )
        history.push({
          id: crypto.randomUUID(),
          date: now,
          grade: { ...g },
          provider: source.fields.provider ?? "schoology",
        });
      return {
        ...source,
        assignments,
        history,
        hidden: old?.hidden ?? false,
        order: old?.order ?? index,
        removed: old?.removed ?? [],
      };
    })
    .sort(courseOrder);
}
