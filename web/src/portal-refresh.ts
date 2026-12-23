import {
  api,
  RequestError,
  resultValue,
  type ApiResult,
  type PortalStatus,
} from "./api";
import type { SavedState, SourceCourse } from "./core/model";
import * as repository from "./repository";
import {
  isRecord,
  portalDisconnected,
  validPortalStatus,
} from "./portal-status";
export { portalDisconnected, validPortalStatus };
export interface PortalSnapshot {
  account: string;
  courses: SourceCourse[];
  fetched?: number;
}
const record = isRecord;
const finite = (value: unknown) =>
  value === undefined || (typeof value === "number" && Number.isFinite(value));
const optionalString = (value: unknown) =>
  value === undefined || typeof value === "string";
const fields = (value: unknown) =>
  record(value) && Object.values(value).every((v) => typeof v === "string");
const validGrade = (value: unknown) =>
  record(value) && finite(value.percent) && optionalString(value.letter);
const validCategory = (value: unknown) =>
  record(value) &&
  typeof value.id === "string" &&
  typeof value.name === "string" &&
  finite(value.weight) &&
  (value.method === "points" || value.method === "percent") &&
  Number.isSafeInteger(value.dropLowest) &&
  typeof value.excluded === "boolean";
const validAssignment = (value: unknown) =>
  record(value) &&
  typeof value.id === "string" &&
  typeof value.title === "string" &&
  optionalString(value.categoryID) &&
  finite(value.due) &&
  finite(value.updated) &&
  typeof value.multiplier === "number" &&
  Number.isFinite(value.multiplier) &&
  typeof value.excluded === "boolean" &&
  fields(value.fields) &&
  record(value.score) &&
  finite(value.score.earned) &&
  finite(value.score.possible) &&
  optionalString(value.score.letter) &&
  typeof value.score.excused === "boolean";

function validPortalSnapshot(
  value: unknown,
  provider: "campus" | "carmen",
): value is PortalSnapshot {
  if (
    !record(value) ||
    typeof value.account !== "string" ||
    !value.account.trim()
  )
    return false;
  const account = value.account;
  return (
    finite(value.fetched) &&
    Array.isArray(value.courses) &&
    value.courses.every(
      (course: unknown) =>
        record(course) &&
        typeof course.id === "string" &&
        course.id.startsWith(provider + ":" + account + ":") &&
        typeof course.title === "string" &&
        typeof course.teacher === "string" &&
        typeof course.fetched === "number" &&
        Number.isFinite(course.fetched) &&
        (value.fetched === undefined || course.fetched === value.fetched) &&
        [
          "points",
          "percent",
          "weightedCategories",
          "equalCategories",
          "unknown",
        ].some((method) => method === course.method) &&
        record(course.fields) &&
        fields(course.fields) &&
        course.fields.provider === provider &&
        course.fields.provider_account === account &&
        record(course.term) &&
        typeof course.term.id === "string" &&
        typeof course.term.name === "string" &&
        finite(course.term.start) &&
        finite(course.term.end) &&
        finite(course.term.weight) &&
        validGrade(course.grade) &&
        Array.isArray(course.categories) &&
        course.categories.every(validCategory) &&
        Array.isArray(course.assignments) &&
        course.assignments.every(validAssignment),
    )
  );
}
export async function refreshCampus(
  previous: SavedState,
  status?: PortalStatus,
  provider: "campus" | "carmen" = "campus",
  prefetched?: ApiResult<PortalSnapshot>,
  expectedGeneration?: number,
): Promise<SavedState> {
  if (
    !validPortalStatus(status) ||
    (!status.connected && status.needsReconnect)
  )
    return previous;
  const { connected } = status;
  const startGeneration =
    (prefetched?.ok ? prefetched.generation : undefined) ??
    expectedGeneration ??
    (await repository.generation());
  let courses: SourceCourse[] = [];
  let providerAccount: string | undefined;
  let fetched: number | undefined;
  if (connected) {
    const snapshot: unknown = prefetched
      ? resultValue(prefetched, provider)
      : await api(provider + "/snapshot", {});
    if (!validPortalSnapshot(snapshot, provider))
      throw new RequestError("invalidResponse", undefined, undefined, provider);
    courses = snapshot.courses;
    providerAccount = snapshot.account;
    fetched = snapshot.fetched ?? courses[0]?.fetched;
  }
  if (!previous.account) throw new Error("accountChanged");
  const next = await repository.mergeProvider(
    previous.account,
    provider,
    courses,
    {
      connected,
      expectedGeneration: startGeneration,
      fallbackBase: previous,
      providerAccount,
      fetched,
      selected: provider === "campus" ? status.selected : undefined,
    },
  );
  if (!next) throw new Error("accountChanged");
  return next.metadata === undefined &&
    previous.metadata !== undefined &&
    next.account === previous.account
    ? { ...next, metadata: previous.metadata }
    : next;
}
