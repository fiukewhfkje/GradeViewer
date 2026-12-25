import {
  type SourceCourse,
  type Course,
  normalize,
  graded,
  hasTitle,
  courseOrder,
  isSchoology,
  validCalendarDate,
} from "./model";
export type PeriodKind = "quarter" | "semester" | "exam" | "year" | "other";

const TERM_CACHE_LIMIT = 512;
const TITLE_DATE_RE = /\d{4}-\d{2}-\d{2}/g;
const TERM_QUARTER = /^(?:q|quarter)\s*([1-9]\d*)\b/;
const TERM_SEMESTER = /^(?:s|semester)\s*([1-9]\d*)\b/;
const TERM_EXAM = /^(exam|midterm)/;
const VALID_PERIOD_KINDS = new Set<string>([
  "quarter",
  "semester",
  "exam",
  "year",
  "other",
]);
const titleDatesCache = new Map<string, readonly [number?, number?]>();
type ParsedTermName = {
  kind: PeriodKind;
  ordinal?: number;
  defaultLabel: string;
  dates: readonly [number?, number?];
};
const termNameCache = new Map<string, ParsedTermName>();

function setBounded<K, V>(cache: Map<K, V>, key: K, value: V) {
  if (cache.size >= TERM_CACHE_LIMIT) cache.clear();
  cache.set(key, value);
}

function parseYmdMs(ymd: string): number {
  const year = +ymd.slice(0, 4),
    month = +ymd.slice(5, 7),
    day = +ymd.slice(8, 10);
  if (!validCalendarDate(year, month, day)) return NaN;
  return year >= 100
    ? Date.UTC(year, month - 1, day)
    : Date.parse(ymd + "T00:00:00Z");
}

function periodLabel(kind: PeriodKind, ordinal: number | undefined, raw: string) {
  return kind === "quarter"
    ? ordinal === undefined
      ? "Quarter"
      : `Q${ordinal}`
    : kind === "semester"
      ? ordinal === undefined
        ? "Semester"
        : `S${ordinal}`
      : kind === "exam"
        ? "Exam"
        : kind === "year"
          ? "Overall"
          : raw;
}

export function titleDates(s: string): [number?, number?] {
  if (s.length < 21 || !s.includes("-")) return [];
  const cached = titleDatesCache.get(s);
  if (cached) return cached.length ? [cached[0], cached[1]] : [];
  const matches = s.match(TITLE_DATE_RE);
  let value: readonly [number?, number?] = [];
  if (matches?.length === 2) {
    const a = parseYmdMs(matches[0]),
      b = parseYmdMs(matches[1]);
    if (Number.isFinite(a) && Number.isFinite(b) && a <= b) value = [a, b];
  }
  setBounded(titleDatesCache, s, value);
  return value.length ? [value[0], value[1]] : [];
}

function parseTermName(name: string): ParsedTermName {
  let cached = termNameCache.get(name);
  if (cached) return cached;
  const n = normalize(name),
    q = n.match(TERM_QUARTER),
    s = n.match(TERM_SEMESTER);
  let kind: PeriodKind = "other",
    ordinal: number | undefined;
  if (TERM_EXAM.test(n)) kind = "exam";
  else if (s) {
    kind = "semester";
    ordinal = +s[1];
  } else if (q) {
    kind = "quarter";
    ordinal = +q[1];
  } else if (n === "final" || n.includes("year")) kind = "year";
  const dates = titleDates(name);
  cached = {
    kind,
    ordinal,
    defaultLabel: periodLabel(kind, ordinal, name),
    dates: dates.length ? [dates[0], dates[1]] : [],
  };
  setBounded(termNameCache, name, cached);
  return cached;
}

export function descriptor(c: SourceCourse) {
  const parsed = parseTermName(c.term.name);
  const override = c.fields.period_kind;
  const kind = VALID_PERIOD_KINDS.has(override)
    ? (override as PeriodKind)
    : parsed.kind;
  return {
    kind,
    ordinal: parsed.ordinal,
    label:
      kind === parsed.kind
        ? parsed.defaultLabel
        : periodLabel(kind, parsed.ordinal, c.term.name),
    start: c.term.start ?? parsed.dates[0],
    end: c.term.end ?? parsed.dates[1],
  };
}
export const day = (n: number) => Math.floor(n / 86400000);
function dateOnly(c: SourceCourse, end: boolean) {
  const field =
    c.fields[end ? "period_end_date_only" : "period_start_date_only"];
  if (field !== undefined) return field === "true";
  const titleDate = titleDates(c.term.name)[end ? 1 : 0];
  const explicit = end ? c.term.end : c.term.start;
  return (
    titleDate !== undefined &&
    (explicit === undefined || titleDate === explicit)
  );
}
export function boundary(c: SourceCourse, end: boolean) {
  const explicit = end ? c.term.end : c.term.start;
  const v = explicit ?? titleDates(c.term.name)[end ? 1 : 0];
  if (v === undefined) return undefined;
  if (!dateOnly(c, end)) return v;
  return localDay(v, end);
}
export function localDay(v: number, end = false) {
  const d = new Date(v);
  return new Date(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate() + (end ? 1 : 0),
  ).getTime();
}
export function contains(c: SourceCourse, now = Date.now()) {
  const a = boundary(c, false),
    b = boundary(c, true);
  return (
    a !== undefined &&
    b !== undefined &&
    a <= now &&
    (dateOnly(c, true) ? now < b : now <= b)
  );
}
export function lastHistoryMillisecond(c: SourceCourse) {
  const end = boundary(c, true);
  if (end !== undefined) return dateOnly(c, true) ? end - 1 : end;
}
export function includesHistory(c: SourceCourse, date: number) {
  const end = lastHistoryMillisecond(c);
  return end !== undefined && date <= end;
}
export const physicalKey = (c: SourceCourse) =>
  c.fields.physical_key ??
  c.fields.grade_section_id ??
  c.fields.section_id ??
  c.id;
export function related<T extends SourceCourse>(c: T, all: T[]): T[] {
  return all.filter((x) => physicalKey(x) === physicalKey(c));
}
export function ordered<T extends SourceCourse>(all: T[]): T[] {
  const terms = new Map(all.map((c) => [c, descriptor(c)]));
  return [...all].sort((a, b) => {
    const x = terms.get(a)!,
      y = terms.get(b)!;
    return (
      (x.start ?? -Infinity) - (y.start ?? -Infinity) ||
      x.kind.localeCompare(y.kind) ||
      (x.ordinal ?? 0) - (y.ordinal ?? 0) ||
      a.id.localeCompare(b.id)
    );
  });
}
function containsPeriod(outer: SourceCourse, inner: SourceCourse) {
  const start = descriptor(outer),
    end = descriptor(inner);
  if (
    start.start === undefined ||
    start.end === undefined ||
    end.start === undefined ||
    end.end === undefined
  )
    return false;
  const startFits =
    dateOnly(outer, false) && dateOnly(inner, false)
      ? day(start.start) <= day(end.start)
      : boundary(outer, false)! <= boundary(inner, false)!;
  if (!startFits) return false;
  if (dateOnly(outer, true) && dateOnly(inner, true))
    return day(start.end) >= day(end.end);
  const cutoff = boundary(outer, true)!,
    innerEnd = boundary(inner, true)!;
  return dateOnly(outer, true) ? innerEnd < cutoff : innerEnd <= cutoff;
}
export function semester<T extends SourceCourse>(
  c: T,
  all: T[],
): T | undefined {
  if (descriptor(c).kind === "semester") return c;
  const matches = related(c, all).filter(
    (x) => descriptor(x).kind === "semester" && containsPeriod(x, c),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
export const overall = <T extends SourceCourse>(c: T, all: T[]) =>
  semester(c, all) ?? c;
export function latestGradeUpdate(c: SourceCourse, all: SourceCourse[]) {
  const summary = overall(c, all);
  const semesterSummary = descriptor(summary).kind === "semester";
  let latest: number | undefined;
  const siblings = semesterSummary ? related(summary, all) : [summary];
  for (const period of siblings)
    if (
      period.id === summary.id ||
      (semesterSummary && overall(period, siblings).id === summary.id)
    )
      for (const assignment of period.assignments) {
        if (
          graded(assignment) &&
          assignment.updated !== undefined &&
          Number.isFinite(assignment.updated)
        )
          latest = Math.max(latest ?? -Infinity, assignment.updated);
      }
  return latest;
}
export function assignmentPeriods<T extends SourceCourse>(c: T, all: T[]): T[] {
  const rows = ordered(related(c, all));
  for (const kind of ["quarter", "semester", "other", "year"] as PeriodKind[]) {
    const group = rows.filter((x) => descriptor(x).kind === kind);
    if (
      kind === "other" &&
      group.some(
        (x) =>
          descriptor(x).start === undefined || descriptor(x).end === undefined,
      )
    )
      continue;
    if (group.length) return group;
  }
  return [];
}
export function exams<T extends SourceCourse>(c: T, all: T[]): T[] {
  if (descriptor(c).kind !== "quarter") return [];
  const siblings = related(c, all);
  return ordered(
    siblings.filter((x) => {
      if (descriptor(x).kind !== "exam") return false;
      const containers = siblings.filter(
        (q) => descriptor(q).kind === "quarter" && containsPeriod(q, x),
      );
      return containers.length === 1 && containers[0].id === c.id;
    }),
  );
}
function ungradedPeriod(c: SourceCourse) {
  return (
    c.grade.percent === undefined &&
    !c.grade.letter &&
    c.fields.unsupported_overall_scale !== "true" &&
    c.fields.overall_override !== "true" &&
    !c.assignments.some((a) => graded(a) && !a.excluded && !a.score.excused)
  );
}
const blankExam = (c: SourceCourse) =>
  descriptor(c).kind === "exam" && ungradedPeriod(c);
export function semesterComponents<T extends SourceCourse>(s: T, all: T[]) {
  const siblings = related(s, all);
  return siblings.filter(
    (x) =>
      ["quarter", "exam"].includes(descriptor(x).kind) &&
      x.term.weight !== 0 &&
      !blankExam(x) &&
      semester(x, siblings)?.id === s.id,
  );
}
function validPeriodWeight(weight: number | undefined): weight is number {
  return weight !== undefined && Number.isFinite(weight) && weight >= 0;
}
export function projectSemester(
  s: SourceCourse,
  all: SourceCourse[],
  edits: ReadonlyMap<string, { percent: number; delta?: number } | undefined>,
) {
  const reported = s.grade.percent;
  if (reported === undefined || !Number.isFinite(reported)) return;
  const overridden = s.fields.overall_override === "true";
  let baselineWeight = 0;
  let baselinePoints = 0;
  let addedWeight = 0;
  let changedPoints = 0;
  let changed = false;
  for (const period of semesterComponents(s, all)) {
    const { weight } = period.term;
    const actual = period.grade.percent;
    const edited = edits.has(period.id);
    const projection = edits.get(period.id);
    if (edited && !projection) return;
    changed ||= edited;
    if (actual === undefined) {
      if (overridden || !ungradedPeriod(period)) return;
      if (!projection) continue;
      if (!validPeriodWeight(weight)) return;
      addedWeight += weight;
      changedPoints += weight * projection.percent;
    } else {
      if (
        !Number.isFinite(actual) ||
        !validPeriodWeight(weight) ||
        (!overridden && period.fields.overall_override === "true") ||
        (projection && projection.delta === undefined)
      )
        return;
      baselineWeight += weight;
      baselinePoints += weight * actual;
      changedPoints += weight * (projection?.delta ?? 0);
    }
  }
  if (
    !changed ||
    baselineWeight <= 0 ||
    !Number.isFinite(baselineWeight + addedWeight)
  )
    return;
  const baseline = baselinePoints / baselineWeight;
  if (
    !overridden &&
    Math.abs(baseline - reported) > 0.15 + 1e-9 &&
    !(
      isSchoology(s) &&
      Number.isInteger(reported) &&
      Math.round(baseline) === reported
    )
  )
    return;
  const delta =
    (changedPoints - baseline * addedWeight) / (baselineWeight + addedWeight);
  const percent = reported + delta;
  if (!Number.isFinite(percent) || !Number.isFinite(delta)) return;
  return { percent, delta };
}
export function estimateQuarter(c: SourceCourse, all: SourceCourse[]) {
  if (
    descriptor(c).kind !== "quarter" ||
    c.grade.percent !== undefined ||
    c.grade.letter ||
    c.fields.unsupported_overall_scale === "true" ||
    c.fields.overall_override === "true" ||
    !c.assignments.some(hasTitle)
  )
    return;
  const s = semester(c, all);
  if (
    !s ||
    s.fields.grade_basis === "calculated" ||
    s.fields.overall_override === "true" ||
    s.grade.percent === undefined ||
    s.assignments.some((a) => graded(a) && !a.excluded && !a.score.excused)
  )
    return;
  const children = ordered(
      related(s, all).filter(
        (x) =>
          ["quarter", "exam"].includes(descriptor(x).kind) &&
          semester(x, all)?.id === s.id,
      ),
    ),
    quarters = children.filter((x) => descriptor(x).kind === "quarter");
  if (
    quarters.length !== 2 ||
    !quarters.some((x) => x.id === c.id) ||
    new Set(quarters.map((x) => descriptor(x).ordinal)).size !== 2 ||
    children.some((x) => !blankExam(x) && !validPeriodWeight(x.term.weight)) ||
    (c.term.weight ?? 0) <= 0
  )
    return;
  const a = descriptor(quarters[0]),
    b = descriptor(quarters[1]),
    d = descriptor(s);
  if (
    [a.start, a.end, b.start, b.end, d.start, d.end].some(
      (x) => x === undefined,
    ) ||
    day(a.start!) !== day(d.start!) ||
    day(b.end!) !== day(d.end!) ||
    day(a.end!) + 1 !== day(b.start!)
  )
    return;
  let total = c.term.weight!,
    knownWeight = 0,
    sum = 0,
    hasBlankExam = false;
  for (const child of children.filter((x) => x.id !== c.id)) {
    if (blankExam(child)) {
      if (child.term.weight !== 0) hasBlankExam = true;
      continue;
    }
    const w = child.term.weight!;
    if (w === 0) continue;
    if (
      child.grade.percent !== undefined &&
      child.fields.grade_basis !== "calculated" &&
      child.fields.overall_override !== "true"
    ) {
      total += w;
      knownWeight += w;
      sum += w * child.grade.percent;
    } else return;
  }
  if (
    knownWeight <= 0 ||
    Math.abs(s.grade.percent - sum / knownWeight) <= 0.005
  )
    return;
  const value = (s.grade.percent * total - sum) / c.term.weight!,
    uncertainty = (0.01 * (total + knownWeight)) / c.term.weight!;
  if (
    !Number.isFinite(value) ||
    value < 0 ||
    !Number.isFinite(uncertainty) ||
    uncertainty >= 0.5
  )
    return;
  return {
    percent: value,
    digits: uncertainty < 0.05 ? 1 : 0,
    blankExam: hasBlankExam,
    semester: descriptor(s).label,
  };
}
export function visibleCourses(all: Course[], now = Date.now()): Course[] {
  const providers = [
    ...new Set(all.map((c) => c.fields.provider ?? "schoology")),
  ];
  return providers
    .flatMap((p) =>
      visibleProviderCourses(
        all.filter((c) => (c.fields.provider ?? "schoology") === p),
        now,
      ),
    )
    .sort(courseOrder);
}
function visibleProviderCourses(all: Course[], now = Date.now()) {
  const terms = new Map(all.map((c) => [c.id, descriptor(c)]));
  const rows = [...all].sort(
    (a, b) =>
      (terms.get(b.id)?.start ?? -Infinity) -
        (terms.get(a.id)?.start ?? -Infinity) ||
      b.term.name.localeCompare(a.term.name) ||
      courseOrder(a, b),
  );
  const activeSet = new Set<string>();
  const active: Course[] = [];
  for (const c of rows) {
    if (contains(c, now)) {
      activeSet.add(c.id);
      active.push(c);
    }
  }
  const anchor =
    active.find((c) => terms.get(c.id)?.kind === "quarter") ??
    active[0] ??
    rows.find(
      (c) =>
        (boundary(c, false) ?? -Infinity) <= now &&
        (c.grade.percent !== undefined || !!c.grade.letter),
    ) ??
    rows[0];
  if (!anchor) return [];
  const selected = terms.get(anchor.id)!;
  const groups = new Map<string, Course[]>();
  function add(c: Course) {
    const key = physicalKey(c);
    const group = groups.get(key);
    if (group) group.push(c);
    else groups.set(key, [c]);
  }
  for (const c of all) {
    if (c.hidden) continue;
    const d = terms.get(c.id)!;
    if (
      selected.start !== undefined &&
      selected.end !== undefined &&
      d.start !== undefined &&
      d.end !== undefined &&
      (selected.start > d.end || d.start > selected.end)
    )
      continue;
    if (
      c.term.name !== anchor.term.name &&
      (d.kind !== selected.kind ||
        d.ordinal !== selected.ordinal ||
        d.kind === "other")
    )
      continue;
    add(c);
  }
  const matchingScopes = new Set(groups.keys());
  for (const c of active) {
    if (
      matchingScopes.has(physicalKey(c)) ||
      c.hidden ||
      terms.get(c.id)!.kind === "exam" ||
      ungradedPeriod(c)
    )
      continue;
    add(c);
  }
  const recentCutoff = now - 210 * 86400000;
  const coveredScopes = new Set(groups.keys());
  const latestFallbackStart = new Map<string, number>();
  for (const c of rows) {
    const key = physicalKey(c);
    if (
      coveredScopes.has(key) ||
      c.hidden ||
      terms.get(c.id)!.kind === "exam" ||
      ungradedPeriod(c)
    )
      continue;
    const start = boundary(c, false),
      end = boundary(c, true);
    if (
      (start !== undefined && start > now) ||
      (end !== undefined && end < recentCutoff)
    )
      continue;
    const best = latestFallbackStart.get(key),
      stamp = terms.get(c.id)?.start ?? -Infinity;
    if (best !== undefined && stamp < best) continue;
    latestFallbackStart.set(key, stamp);
    add(c);
  }
  const rank = (c: Course) =>
    (["exam", "year", "semester"].includes(terms.get(c.id)!.kind) ? 0 : 8) +
    (c.grade.percent !== undefined || c.grade.letter ? 4 : 0) +
    (c.assignments.some(graded) ? 2 : 0);
  return [...groups.values()]
    .map((group) => {
      const dated = group.filter((c) => activeSet.has(c.id));
      const matching = (dated.length ? dated : group).filter(
        (c) => c.term.id === anchor.term.id,
      );
      const candidates = matching.length
        ? matching
        : dated.length
          ? dated
          : group;
      return candidates.sort(
        (a, b) =>
          rank(b) - rank(a) ||
          (terms.get(b.id)?.start ?? -Infinity) -
            (terms.get(a.id)?.start ?? -Infinity) ||
          courseOrder(a, b),
      )[0];
    })
    .sort(courseOrder);
}
