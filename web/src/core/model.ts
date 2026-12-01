import type { GpaSettings } from "./gpa";

export interface Grade {
  percent?: number;
  letter?: string;
}
export interface Score {
  earned?: number;
  possible?: number;
  letter?: string;
  excused: boolean;
}
export interface Assignment {
  id: string;
  title: string;
  categoryID?: string;
  due?: number;
  updated?: number;
  score: Score;
  multiplier: number;
  excluded: boolean;
  fields: Record<string, string>;
}
export interface Category {
  id: string;
  name: string;
  weight?: number;
  method: "points" | "percent";
  dropLowest: number;
  excluded: boolean;
}
export interface Term {
  id: string;
  name: string;
  start?: number;
  end?: number;
  weight?: number;
}
export interface SourceCourse {
  id: string;
  title: string;
  teacher: string;
  term: Term;
  grade: Grade;
  categories: Category[];
  assignments: Assignment[];
  method:
    "points" | "percent" | "weightedCategories" | "equalCategories" | "unknown";
  fetched: number;
  fields: Record<string, string>;
  catalog?: Assignment[];
}
export interface Observation {
  id: string;
  date: number;
  grade: Grade;
  provider: string;
}
export interface Course extends SourceCourse {
  history: Observation[];
  hidden: boolean;
  order: number;
  removed: string[];
}
export interface Scenario {
  scores: Record<string, number>;
  possiblePoints?: Record<string, number>;
  ignored: string[];
  added: Assignment[];
}
export interface SavedState {
  schema: 1;
  primaryLms?: "schoology" | "carmen";
  account?: string;
  courses: Course[];
  campusSelected?: string[];
  hiddenSchoology?: string[];
  schoologyVisibility?: Omit<SchoologyVisibility, "hidden">;
  scenarios: Record<string, Scenario>;
  gpa?: GpaSettings;
  carmenGpa?: GpaSettings;
  metadata?: Record<
    string,
    {
      account: string;
      fetched: number;
      fingerprint: string;
      payload: {
        section: Record<string, unknown>;
        items: Record<string, unknown>[];
        categories: Record<string, unknown>[];
        periods: Record<string, unknown>[];
        scales?: Record<string, unknown>[];
      };
    }
  >;
}
export interface SchoologyVisibility {
  account: string;
  scope: string;
  revision: number;
  hidden: string[];
}
export const emptyScenario = (): Scenario => ({
  scores: {},
  ignored: [],
  added: [],
});
export const emptyState = (): SavedState => ({
  schema: 1,
  courses: [],
  scenarios: {},
});
export const isSchoology = (c: SourceCourse) =>
  (c.fields.provider ?? "schoology") === "schoology";
export function sameCourseScope(a: SourceCourse, b: SourceCourse) {
  return (
    a.id === b.id &&
    a.term.id === b.term.id &&
    (a.fields.provider ?? "schoology") === (b.fields.provider ?? "schoology") &&
    a.fields.provider_account === b.fields.provider_account &&
    a.fields.user_id === b.fields.user_id
  );
}
export const isPortalCourseID = (id: string) =>
  id.startsWith("campus:") || id.startsWith("carmen:");
export const courseOrder = (a: Course, b: Course) =>
  a.order - b.order || a.id.localeCompare(b.id);
export const hasTitle = (a: Assignment) =>
  !!a.title.trim() &&
  !/^(untitled assignment|assignment(?: \d+)?)$/i.test(a.title.trim());
export const graded = (a: Assignment) =>
  a.score.earned !== undefined || !!a.score.letter;
export function scenarioScore(
  score: Score,
  earned = score.earned,
  possible = score.possible,
): Score {
  return earned === score.earned && possible === score.possible
    ? score
    : { ...score, earned, possible };
}
export const scorePercent = (a: Assignment) =>
  !a.score.excused &&
  a.score.earned !== undefined &&
  (a.score.possible ?? 0) > 0
    ? (a.score.earned / a.score.possible!) * 100
    : undefined;
export const calculationSource = (c: Course): SourceCourse => ({
  ...c,
  assignments: c.assignments.filter((a) => !c.removed.includes(a.id)),
});
export const normalize = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const numberFormats = new Map<number, Intl.NumberFormat>();
function numberFormat(digits: number) {
  if (digits !== 0 && digits !== 1 && digits !== 2)
    return new Intl.NumberFormat(undefined, { maximumFractionDigits: digits });
  let format = numberFormats.get(digits);
  if (!format) {
    format = new Intl.NumberFormat(undefined, {
      maximumFractionDigits: digits,
    });
    numberFormats.set(digits, format);
  }
  return format;
}
export const percentText = (n?: number, digits = 2) =>
  n !== undefined && Number.isFinite(n)
    ? `${numberFormat(digits).format(n)}%`
    : "—";
export const pointsText = (n?: number) =>
  n !== undefined && Number.isFinite(n) ? numberFormat(2).format(n) : "—";
export function scoreInput(s: string): number | undefined {
  const t = s.trim().replaceAll("−", "-").replaceAll(",", ".");
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(t) &&
    Number.isFinite(Number(t))
    ? Number(t)
    : undefined;
}
export function recent(rows: Assignment[]) {
  return rows
    .filter(graded)
    .sort(
      (a, b) =>
        (b.updated ?? -Infinity) - (a.updated ?? -Infinity) ||
        (b.due ?? -Infinity) - (a.due ?? -Infinity) ||
        normalize(a.title).localeCompare(normalize(b.title)) ||
        a.id.localeCompare(b.id),
    );
}
export function updateAge(
  date?: number,
  now = Date.now(),
): { text: string; fresh: boolean } | undefined {
  if (date === undefined || !Number.isFinite(date)) return;
  const elapsed = Math.max(0, now - date),
    h = elapsed / 3600000;
  let count, unit;
  if (h < 0.5) return { text: "updated recently", fresh: true };
  if (h < 23.5) {
    count = Math.round(h);
    unit = "hour";
  } else if (elapsed > 30 * 86400000) {
    count = Math.max(1, Math.floor(elapsed / (30 * 86400000)));
    unit = "month";
  } else {
    count = Math.max(1, Math.round(elapsed / 86400000));
    unit = "day";
  }
  return {
    text: `updated ${count} ${unit}${count === 1 ? "" : "s"} ago`,
    fresh: h < 24,
  };
}
