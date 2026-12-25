import {
  type Assignment,
  type Category,
  type SourceCourse,
  hasTitle,
  validCalendarDate,
} from "./model";
import { titleDates } from "./periods";
import { reportedGradeSupportsTotalPoints } from "./calculator";
import { deduplicateAssignments } from "./reconcile";
export type Row = Record<string, unknown>;
export class ProviderError extends Error {
  constructor(
    public code: string,
    public retryAfter?: number,
  ) {
    super(code);
  }
}
export function object(v: unknown): Row {
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw new ProviderError("malformed");
  return v as Row;
}
export function collection(v: unknown): Row[] {
  const rows = Array.isArray(v) ? v : [v];
  if (rows.some((x) => !x || typeof x !== "object" || Array.isArray(x)))
    throw new ProviderError("malformed");
  return rows as Row[];
}
export function text(v: unknown): string | undefined {
  return typeof v === "string" || typeof v === "number" ? String(v) : undefined;
}
export function nonempty(v: unknown) {
  return text(v)?.trim() || undefined;
}
export function number(v: unknown): number | undefined {
  const s = nonempty(v);
  return s !== undefined && Number.isFinite(Number(s)) ? Number(s) : undefined;
}
export const flag = (v: unknown) =>
  v === true || text(v) === "1" || text(v)?.toLowerCase() === "true";
export function calendarDay(v: unknown) {
  return /^\d{4}-\d{2}-\d{2}(?:[ T]00:00(?::00(?:\.0+)?)?)?$/.test(
    nonempty(v) ?? "",
  );
}
const DATE_PREFIX =
  /^(\d{4})-(\d{2})-(\d{2})(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

export function date(v: unknown): number | undefined {
  const s = nonempty(v);
  if (!s) return;
  const n = number(s);
  if (n !== undefined) {
    if (n <= 1000000) return;
    const ms = n > 100000000000 ? n : n * 1000;
    return ms <= 253402300799000 ? ms : undefined;
  }
  const match = DATE_PREFIX.exec(s);
  if (!match) return;
  const year = +match[1],
    month = +match[2],
    day = +match[3];
  if (!validCalendarDate(year, month, day)) return;
  if (s.length === 10 && year >= 100) return Date.UTC(year, month - 1, day);
  const normalized = s.indexOf(" ") >= 0 ? s.replace(" ", "T") : s;
  const parsed = Date.parse(
    normalized.includes("T") && !/(?:Z|[+-]\d{2}:?\d{2})$/.test(normalized)
      ? normalized + "Z"
      : normalized,
  );
  return Number.isFinite(parsed) ? parsed : undefined;
}
export function eventDateFields(updated: unknown, due: unknown): Record<string, string> {
  if (!calendarDay(updated) && !calendarDay(due)) return {};
  return calendarDay(date(updated) === undefined ? due : updated)
    ? { event_date_only: "true" }
    : {};
}
export function itemID(r: Row) {
  const node = nonempty(r.grade_item_id);
  return node && (number(node) === undefined || number(node)! > 0)
    ? node
    : nonempty(r.id);
}
const kind = (r: Row) => nonempty(r.type) ?? "assignment";
export const itemKey = (r: Row) =>
  itemID(r) ? `${kind(r)}:${itemID(r)}` : undefined;
function matchedItemFields(item: Row, includeAlias = true): Record<string, string> {
  const key = itemKey(item);
  if (!key) return {};
  const alias = nonempty(item.id);
  return {
    matched_item: key,
    ...(includeAlias && alias && alias !== itemID(item)
      ? { matched_item_alias: `${kind(item)}:${alias}` }
      : {}),
  };
}
function raw(r: Row, keys: string[]) {
  return Object.fromEntries(
    keys.flatMap((k) => (text(r[k]) === undefined ? [] : [[k, text(r[k])!]])),
  );
}
export function compatible(
  item: Row,
  id: string,
  expectedKind: string,
  possible?: number,
  category?: string,
  period?: string,
) {
  const k = kind(item);
  if (itemID(item) !== id && nonempty(item.id) !== id) return false;
  if (k === "folder") return false;
  if (
    ["assignment", "discussion", "assessment"].includes(k) &&
    k !== expectedKind
  )
    return false;
  if (
    !["assignment", "discussion", "assessment"].includes(k) &&
    itemID(item) !== id &&
    !(k === expectedKind && nonempty(item.id) === id)
  )
    return false;
  if (
    possible !== undefined &&
    number(item.max_points) !== undefined &&
    possible !== number(item.max_points)
  )
    return false;
  if (
    category !== undefined &&
    nonempty(item.grading_category) !== undefined &&
    category !== nonempty(item.grading_category)
  )
    return false;
  if (
    period !== undefined &&
    nonempty(item.grading_period) !== undefined &&
    period.replace(/^p/, "") !== nonempty(item.grading_period)
  )
    return false;
  return true;
}
export function assignmentMetadata(
  item: Row,
  row: Assignment,
  period?: string,
): Assignment | undefined {
  const id = row.fields.assignment_id,
    title = nonempty(item.title);
  if (
    !id ||
    !title ||
    !compatible(
      item,
      id,
      row.fields.type ?? "assignment",
      row.score.possible,
      row.fields.category_id,
      period,
    )
  )
    return;
  const result = {
    ...row,
    fields: {
      ...row.fields,
      ...(!row.fields.matched_item && matchedItemFields(item, id !== itemID(item))),
      ...(row.updated === undefined && row.due === undefined &&
        eventDateFields(undefined, item.due)),
    },
    title,
    due: row.due ?? date(item.due),
    multiplier: number(item.factor) ?? row.multiplier,
    excluded:
      item.count_in_grade != null ? !flag(item.count_in_grade) : row.excluded,
    score: {
      ...row.score,
      possible: row.score.possible ?? number(item.max_points),
    },
  };
  return hasTitle(result) ? result : undefined;
}
export interface SectionPayload {
  section: Row;
  grades: Row;
  items: Row[];
  categories: Row[];
  periods: Row[];
  scales?: Row[];
  owner: string;
  fetched?: number;
}
export function parseSection(p: SectionPayload): SourceCourse[] {
  const sectionID = nonempty(p.section.id);
  if (!sectionID) throw new ProviderError("malformed");
  const grades = collection(p.grades.section).find(
    (x) => nonempty(x.section_id) === p.owner,
  );
  if (!grades || grades.period === undefined)
    throw new ProviderError("malformed");
  if (
    p.items.some((x) => !itemID(x)) ||
    new Set(p.categories.map((x) => nonempty(x.id))).size !== p.categories.length ||
    p.categories.some(
      (x) =>
        !nonempty(x.id) ||
        !nonempty(x.title) ||
        (x.drop_lowest != null &&
          (!Number.isSafeInteger(number(x.drop_lowest)) ||
            number(x.drop_lowest)! < 0)),
    )
  )
    throw new ProviderError("malformed");
  const categoryID = (id: unknown) =>
    text(id) !== undefined
      ? `schoology:${p.owner}:category:${text(id)}`
      : undefined;
  const categories: Category[] = p.categories.map((r) => ({
    id: categoryID(r.id)!,
    name: nonempty(r.title)!,
    weight: number(r.weight),
    method: number(r.calculation_type) === 1 ? "percent" : "points",
    dropLowest: number(r.drop_lowest) ?? 0,
    excluded: false,
  }));
  const known = p.categories.every(
      (r) =>
        r.calculation_type == null ||
        [1, 2].includes(number(r.calculation_type) ?? -1),
    ),
    options = p.section.options ? object(p.section.options) : {},
    weighting = options.weighted_grading_categories,
    weighted = flag(
      typeof weighting === "string" ? weighting.trim() : weighting,
    ),
    knownWeighting =
      weighting == null ||
      typeof weighting === "boolean" ||
      /^(0|1|true|false)$/i.test(nonempty(weighting) ?? ""),
    noCustomWeights = categories.every(
      (category) => category.weight === undefined || category.weight === 0,
    ),
    pointsOnly =
      !weighted &&
      noCustomWeights &&
      categories.every(
        (category) => category.method === "points" && category.dropLowest === 0,
      ),
    method =
      !known || !knownWeighting || (weighting == null && !noCustomWeights)
        ? "unknown"
        : weighted
          ? "weightedCategories"
          : pointsOnly
            ? "points"
            : "equalCategories";
  const byItemKey = new Map<string, Row>();
  const byItemID = new Map<string, Row | null>();
  const byAliasKey = new Map<
    string,
    {
      item: Row;
      ambiguous: boolean;
      points: Set<number>;
      categories: Set<string>;
      periods: Set<string>;
    }
  >();
  const itemsByPeriod = new Map<string, Row[]>();
  for (const item of p.items) {
    const id = itemID(item)!;
    const alias = nonempty(item.id);
    byItemKey.set(itemKey(item)!, item);
    byItemID.set(id, byItemID.has(id) ? null : item);
    if (alias !== undefined && id !== alias) {
      const key = `${kind(item)}:${alias}`;
      const match = byAliasKey.get(key) ?? {
        item,
        ambiguous: false,
        points: new Set<number>(),
        categories: new Set<string>(),
        periods: new Set<string>(),
      };
      match.ambiguous ||= itemID(match.item) !== id;
      match.item = item;
      const points = number(item.max_points);
      const category = nonempty(item.grading_category);
      const period = nonempty(item.grading_period);
      if (points !== undefined) match.points.add(points);
      if (category !== undefined) match.categories.add(category);
      if (period !== undefined) match.periods.add(period);
      byAliasKey.set(key, match);
    }
    const period = text(item.grading_period);
    if (period !== undefined) {
      const matches = itemsByPeriod.get(period);
      if (matches) matches.push(item);
      else itemsByPeriod.set(period, [item]);
    }
  }
  function agrees<T>(evidence: Set<T>, value: T | undefined) {
    return (
      value === undefined ||
      !evidence.size ||
      (evidence.size === 1 && evidence.has(value))
    );
  }
  const matchFields = (item: Row) => {
    const fields = matchedItemFields(item);
    const alias = fields.matched_item_alias;
    if (alias && (byItemKey.has(alias) || byAliasKey.get(alias)?.ambiguous))
      delete fields.matched_item_alias;
    return fields;
  };
  const metadata = (r: Row, period: string): Row => {
    const id = nonempty(r.assignment_id)!,
      key = `${kind(r)}:${id}`,
      points = number(r.max_points),
      category = nonempty(r.category_id),
      ok = (x: Row) => compatible(x, id, kind(r), points, category, period);
    const primary = byItemKey.get(key);
    if (primary) return ok(primary) ? primary : {};
    const node = byItemID.get(id);
    if (
      node &&
      !["assignment", "discussion", "assessment"].includes(kind(node)) &&
      ok(node)
    )
      return node;
    const alias = byAliasKey.get(key);
    return alias &&
      !alias.ambiguous &&
      ok(alias.item) &&
      agrees(alias.points, points) &&
      agrees(alias.categories, category) &&
      agrees(alias.periods, period.replace(/^p/, ""))
      ? alias.item
      : {};
  };
  const finals =
      grades.final_grade == null ? [] : collection(grades.final_grade),
    periods = [...collection(grades.period)],
    ids = new Set(periods.map((r) => nonempty(r.period_id)));
  if (ids.size !== periods.length) throw new ProviderError("malformed");
  for (const final of finals) {
    const id = nonempty(final.period_id);
    if (id && !ids.has(id)) {
      periods.push({ period_id: id, assignment: [] });
      ids.add(id);
    }
  }
  const reportedCount = periods.length;
  for (const m of p.periods) {
    const id = nonempty(m.id);
    if (id && !ids.has("p" + id)) {
      periods.push({ period_id: "p" + id, assignment: [] });
      ids.add("p" + id);
    }
  }
  return periods.map((period, index) => {
    const id = nonempty(period.period_id);
    if (!id) throw new ProviderError("malformed");
    const final = finals.find((r) => nonempty(r.period_id) === id),
      meta =
        p.periods.find((r) => nonempty(r.id) === id.replace(/^p/, "")) ?? {},
      name = nonempty(period.period_title) ?? nonempty(meta.title) ?? id;
    const dates = titleDates(name),
      gradeText = nonempty(final?.grade),
      numeric = number(final?.grade),
      scale = number(final?.scale_id);
    let percent = scale === 0 ? numeric : undefined;
    const fields: Record<string, string> = {
      section_id: sectionID,
      grade_section_id: p.owner,
      period_id: id,
      ...(index >= reportedCount && { schedule_only: "true" }),
      course_name:
        nonempty(p.section.course_title) ??
        nonempty(p.section.section_title) ??
        "Course",
    };
    if (
      [final?.override, final?.is_override].some(
        (v) => v === true || flag(v),
      ) ||
      ["override_grade", "grade_override"].some((k) => {
        const value = nonempty(final?.[k]);
        return value !== undefined && value.toLowerCase() !== "false";
      })
    )
      fields.overall_override = "true";
    if (gradeText && scale !== 0) {
      fields.unsupported_overall_scale = "true";
      if (numeric !== undefined && nonempty(final?.scale_id)) {
        fields.reported_numeric_total = String(numeric);
        fields.reported_scale_id = nonempty(final?.scale_id)!;
        const matching = p.scales?.filter(
          (s) => nonempty(s.id) === fields.reported_scale_id,
        );
        if (
          matching?.length === 1 &&
          [0, 1].includes(number(matching[0].type) ?? -1) &&
          (matching[0].hide_numeric == null ||
            number(matching[0].hide_numeric) === 0)
        ) {
          percent = numeric;
          delete fields.unsupported_overall_scale;
          fields.overall_scale_type = String(number(matching[0].type));
          fields.overall_scale_verified_at = String(p.fetched ?? Date.now());
        }
      }
    }
    for (const key of ["start", "end"]) {
      const v = nonempty(meta[key] ?? period[key]);
      if (v)
        fields[`period_${key}_date_only`] = String(calendarDay(v));
    }
    if (
      p.categories.some(
        (c) =>
          number(c.calculation_type) === undefined ||
          number(c.drop_lowest) === undefined,
      )
    )
      fields.grade_rules_inferred = "true";
    const wrapped =
        period.assignment &&
        typeof period.assignment === "object" &&
        !Array.isArray(period.assignment)
          ? (period.assignment as Row).grade
          : period.assignment,
      rows = collection(wrapped);
    if (rows.some((r) => !nonempty(r.assignment_id)))
      throw new ProviderError("malformed");
    const items = rows.map((r) => metadata(r, id));
    const assignments: Assignment[] = rows.map((r, index) => {
      const node = nonempty(r.assignment_id)!,
        item = items[index],
        exception = number(r.exception) ?? 0;
      return {
        id: `schoology:${p.owner}:${id}:${kind(r)}:${node}`,
        title:
          nonempty(item.title) ?? nonempty(r.title) ?? "Untitled assignment",
        categoryID: categoryID(r.category_id ?? item.grading_category),
        due: date(item.due),
        updated: date(r.timestamp),
        score: {
          earned: exception === 0 ? number(r.grade) : undefined,
          possible: number(r.max_points) ?? number(item.max_points),
          letter:
            exception === 0 &&
            nonempty(r.grade) &&
            number(r.grade) === undefined
              ? nonempty(r.grade)
              : undefined,
          excused: exception === 1,
        },
        multiplier: number(item.factor) ?? 1,
        excluded: item.count_in_grade != null && !flag(item.count_in_grade),
        fields: {
          ...eventDateFields(r.timestamp, item.due),
          ...raw(r, [
            "assignment_id",
            "type",
            "category_id",
            "exception",
            "grade",
            "scale_id",
            "scale_type",
            "timestamp",
          ]),
          ...matchFields(item),
        },
      };
    });
    const existing = new Set(
        rows.map((r) => `${kind(r)}:${nonempty(r.assignment_id)}`),
      ),
      represented = new Set(items.map(itemKey));
    for (const item of itemsByPeriod.get(id.replace(/^p/, "")) ?? []) {
      if (
        !itemID(item) ||
        existing.has(itemKey(item)!) ||
        represented.has(itemKey(item))
      )
        continue;
      assignments.push({
        id: `schoology:${p.owner}:${id}:${kind(item)}:${itemID(item)}`,
        title: nonempty(item.title) ?? "Untitled assignment",
        categoryID: categoryID(item.grading_category),
        due: date(item.due),
        score: { possible: number(item.max_points), excused: false },
        multiplier: number(item.factor) ?? 1,
        excluded: item.count_in_grade != null && !flag(item.count_in_grade),
        fields: {
          assignment_id: itemID(item)!,
          type: kind(item),
          ...matchFields(item),
        },
      });
    }
    const course: SourceCourse = {
      id: `schoology:${p.owner}:${id}`,
      title: fields.course_name,
      teacher:
        text(p.section.teacher_display ?? p.section.teacherDisplay) ?? "",
      term: {
        id,
        name,
        start: date(meta.start ?? period.start) ?? dates[0],
        end: date(meta.end ?? period.end) ?? dates[1],
        weight:
          number(final?.weight) ??
          number(meta.weight) ??
          number(period.weight),
      },
      grade: {
        percent,
        letter: gradeText && numeric === undefined ? gradeText : undefined,
      },
      categories,
      assignments: deduplicateAssignments(assignments, true),
      method,
      fetched: p.fetched ?? Date.now(),
      fields,
    };
    if (reportedGradeSupportsTotalPoints(course)) {
      course.method = "points";
    }
    return course;
  });
}
