import {
  api,
  RequestError,
  type SaveWorkspaceRequest,
  type SaveWorkspaceResponse,
  type SyncedAppearance,
  type SyncedWorkspaceResponse,
} from "./api";
import type { useAppearance } from "./Appearance";
import {
  courseOrder,
  hasSavedGrades,
  hasTitle,
  type Course,
  type SavedState,
} from "./core/model";
import * as repository from "./repository";

type Appearance = ReturnType<typeof useAppearance>;

function compatible(a: SavedState, b: SavedState) {
  return (
    a.account === b.account ||
    (!a.account && !hasSavedGrades(a)) ||
    (!b.account && !hasSavedGrades(b))
  );
}

function mergeCourse(a: Course, b: Course): Course {
  const [fresh, other] = b.fetched > a.fetched ? [b, a] : [a, b];
  const titles = new Map(
    other.assignments.filter(hasTitle).map((item) => [item.id, item.title]),
  );
  const history = new Map(
    [...other.history, ...fresh.history].map((point) => [
      JSON.stringify([point.date, point.grade.percent, point.grade.letter]),
      point,
    ]),
  );
  return {
    ...fresh,
    title: fresh.title.trim() || other.title,
    assignments: fresh.assignments.map((item) =>
      !hasTitle(item) && titles.has(item.id)
        ? { ...item, title: titles.get(item.id)! }
        : item,
    ),
    removed: [...new Set([...fresh.removed, ...other.removed])],
    history: [...history.values()].sort((x, y) => x.date - y.date),
  };
}

export function mergeSyncedState(
  local: SavedState,
  remote: SavedState,
  preferRemoteEdits: boolean,
): SavedState {
  if (!compatible(local, remote)) return local;
  const fresh = !hasSavedGrades(local);
  const [preferred, fallback] =
    fresh || preferRemoteEdits ? [remote, local] : [local, remote];
  const active = new Set(
    [...local.courses, ...remote.courses].map((c) => c.id),
  );
  const all = new Map<string, Course>();
  for (const state of [preferred, fallback]) {
    for (const course of [
      ...state.courses,
      ...(state.archivedSchoology ?? []),
    ]) {
      const previous = all.get(course.id);
      all.set(course.id, previous ? mergeCourse(previous, course) : course);
    }
  }
  const courses: Course[] = [],
    archived: Course[] = [];
  for (const course of all.values())
    (active.has(course.id) ? courses : archived).push(course);
  return {
    ...local,
    account: local.account ?? remote.account,
    courses: courses.sort(courseOrder),
    archivedSchoology: archived.length ? archived : undefined,
    scenarios: preferred.scenarios ?? fallback.scenarios,
    gpa: preferred.gpa ?? fallback.gpa,
    carmenGpa: preferred.carmenGpa ?? fallback.carmenGpa,
    primaryLms: preferred.primaryLms ?? fallback.primaryLms,
    schoologyVisibility:
      local.schoologyVisibility ?? remote.schoologyVisibility,
    hiddenSchoology: local.hiddenSchoology ?? remote.hiddenSchoology,
    campusSelected: local.campusSelected ?? remote.campusSelected,
  };
}

export function stripForSync({ metadata, ...saved }: SavedState): SavedState {
  return saved;
}

const choices = {
  theme: ["system", "light", "dark"],
  motion: ["system", "reduce", "full"],
  gradeOrder: ["percent", "letter"],
  courseDensity: ["comfortable", "compact"],
  courseLayout: ["grid", "list"],
} as const;

export function validatedAppearance(
  raw: Partial<Record<keyof SyncedAppearance, string>>,
): SyncedAppearance {
  return Object.fromEntries(
    Object.entries(choices).flatMap(([key, values]) => {
      const value = raw[key as keyof SyncedAppearance];
      return values.some((choice) => choice === value) ? [[key, value]] : [];
    }),
  );
}

export function readLocalAppearance(
  userId = repository.currentUser(),
): SyncedAppearance {
  try {
    return validatedAppearance(
      Object.fromEntries(
        Object.keys(choices).map((key) => [
          key,
          localStorage.getItem("gradeviewer-hosted:" + key + ":" + userId),
        ]),
      ),
    );
  } catch {
    return {};
  }
}

export function applyRemoteAppearance(
  remote: SyncedAppearance | undefined,
  appearance: Appearance,
  onlyDefaults = false,
) {
  if (!remote) return;
  const prefs = validatedAppearance(remote);
  if (prefs.theme && (!onlyDefaults || appearance.theme === choices.theme[0]))
    appearance.setTheme(prefs.theme);
  if (
    prefs.motion &&
    (!onlyDefaults || appearance.motion === choices.motion[0])
  )
    appearance.setMotion(prefs.motion);
  if (
    prefs.gradeOrder &&
    (!onlyDefaults || appearance.gradeOrder === choices.gradeOrder[0])
  )
    appearance.setGradeOrder(prefs.gradeOrder);
  if (
    prefs.courseDensity &&
    (!onlyDefaults || appearance.courseDensity === choices.courseDensity[0])
  )
    appearance.setCourseDensity(prefs.courseDensity);
  if (
    prefs.courseLayout &&
    (!onlyDefaults || appearance.courseLayout === choices.courseLayout[0])
  )
    appearance.setCourseLayout(prefs.courseLayout);
}

export function fetchWorkspace(userId: string) {
  return api<SyncedWorkspaceResponse>(
    "workspace",
    undefined,
    AbortSignal.timeout(5000),
    userId,
  ).catch(() => undefined);
}

export async function pullWorkspace(
  userId: string,
  account: string | undefined,
  local: SavedState,
  localRevision: number,
  remoteRevision: number,
  expectedGeneration: number,
  appearance: Appearance,
  prefetched?: SyncedWorkspaceResponse,
  current = () => true,
) {
  const unchanged = { merged: local, revision: localRevision, changed: false };
  if (remoteRevision <= localRevision) return unchanged;
  try {
    const remote = prefetched ?? (await fetchWorkspace(userId));
    const saved = remote?.saved;
    if (
      !remote ||
      !saved ||
      saved.account !== account ||
      !compatible(local, saved) ||
      remote.revision < remoteRevision ||
      (remote.status &&
        (!remote.status.authenticated ||
          remote.status.user?.id !== userId ||
          remote.status.account !== account)) ||
      !current()
    )
      return unchanged;
    const merged = await repository.recordWorkspaceRevision(
      userId,
      remote.revision,
      expectedGeneration,
      (state) =>
        current() && compatible(state, saved)
          ? mergeSyncedState(state, saved, true)
          : undefined,
    );
    if (!merged || !current()) return unchanged;
    applyRemoteAppearance(remote.appearance, appearance, hasSavedGrades(local));
    return { merged, revision: remote.revision, changed: true };
  } catch {
    return unchanged;
  }
}

export async function pushWorkspace(
  userId: string,
  state: SavedState,
  baseRevision: number,
  appearance: SyncedAppearance,
  expectedGeneration?: number,
  signal?: AbortSignal,
) {
  const post = (saved: SavedState, revision: number) =>
    api<SaveWorkspaceResponse>(
      "workspace",
      {
        baseRevision: revision,
        saved: stripForSync(saved),
        appearance,
      } satisfies SaveWorkspaceRequest,
      signal,
      userId,
    );
  try {
    const generation =
      expectedGeneration ?? (await repository.generation(userId));
    let response: SaveWorkspaceResponse;
    let merged = state;
    try {
      response = await post(state, baseRevision);
    } catch (error) {
      if (!(
        error instanceof RequestError &&
        error.status === 409 &&
        error.code === "workspaceConflict"
      ))
        return;
      const remote = await fetchWorkspace(userId);
      if (
        !remote?.saved ||
        remote.saved.account !== state.account ||
        signal?.aborted ||
        (remote.status && remote.status.user?.id !== userId)
      )
        return;
      merged = mergeSyncedState(state, remote.saved, false);
      response = await post(merged, remote.revision);
    }
    if (signal?.aborted || !response.ok) return;
    const persisted = await repository.recordWorkspaceRevision(
      userId,
      response.revision,
      generation,
      (current) => {
        if (signal?.aborted || current.account !== state.account) return;
        return merged === state
          ? current
          : mergeSyncedState(current, merged, false);
      },
    );
    if (persisted)
      return { revision: response.revision, merged: persisted, conflict: merged !== state };
  } catch {
    return;
  }
}
