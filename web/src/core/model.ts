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
  archivedSchoology?: Course[];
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
export const hasSavedGrades = (state: SavedState) =>
  state.courses.length > 0 || !!state.archivedSchoology?.length;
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
const UNTITLED_ASSIGNMENT = /^(untitled assignment|assignment(?: \d+)?)$/i;
const ASCII_NON_ALNUM = /[^a-z0-9]+/g;
const COMBINING_MARKS = /\p{M}/gu;
const UNICODE_NON_ALNUM = /[^\p{L}\p{N}]+/gu;

export function validCalendarDate(year: number, month: number, day: number) {
  if (month < 1 || month > 12 || day < 1) return false;
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return day <= (leap ? 29 : 28);
  }
  if (month === 4 || month === 6 || month === 9 || month === 11)
    return day <= 30;
  return day <= 31;
}

export const hasTitle = (a: Assignment) => {
  const trimmed = a.title.trim();
  return !!trimmed && !UNTITLED_ASSIGNMENT.test(trimmed);
};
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
export const calculationSource = (c: Course): SourceCourse => {
  if (!c.removed.length) return { ...c };
  const removed = new Set(c.removed);
  return {
    ...c,
    assignments: c.assignments.filter((a) => !removed.has(a.id)),
  };
};
export const normalize = (s: string) => {
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) >= 128) {
      return s
        .normalize("NFD")
        .replace(COMBINING_MARKS, "")
        .toLowerCase()
        .replace(UNICODE_NON_ALNUM, " ")
        .trim();
    }
  }
  return s.toLowerCase().replace(ASCII_NON_ALNUM, " ").trim();
};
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
  const titles = new Map<string, string>();
  const normalizedTitle = (title: string) => {
    let value = titles.get(title);
    if (value === undefined) {
      value = normalize(title);
      titles.set(title, value);
    }
    return value;
  };
  return rows
    .filter(graded)
    .sort(
      (a, b) =>
        (b.updated ?? -Infinity) - (a.updated ?? -Infinity) ||
        (b.due ?? -Infinity) - (a.due ?? -Infinity) ||
        normalizedTitle(a.title).localeCompare(normalizedTitle(b.title)) ||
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
