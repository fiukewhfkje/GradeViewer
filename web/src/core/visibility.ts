import type { SavedState, SourceCourse, SchoologyVisibility } from "./model";
import { physicalKey } from "./periods";

export function schoologyHidden(c: SourceCourse, keys: string[] = []) {
  return (
    (c.fields.provider ?? "schoology") === "schoology" &&
    keys.includes(physicalKey(c))
  );
}

export function campusSelected(
  c: SourceCourse,
  selected?: ReadonlySet<string>,
) {
  if (!selected) return true;
  const prefix = "campus:" + c.fields.provider_account + ":";
  const key = physicalKey(c);
  return key.startsWith(prefix) && selected.has(key.slice(prefix.length));
}

export function workspaceCourses(state: SavedState) {
  const selected = state.campusSelected && new Set(state.campusSelected);
  if (state.primaryLms === "carmen")
    return state.courses.filter((c) => c.fields.provider === "carmen");
  const active = state.courses.filter(
    (c) =>
      c.fields.provider !== "carmen" &&
      (c.fields.provider !== "campus" || campusSelected(c, selected)) &&
      !schoologyHidden(c, state.hiddenSchoology),
  );
  if (!state.archivedSchoology?.length) return active;
  const activeIds = new Set(active.map((c) => c.id));
  const archived = state.archivedSchoology.filter(
    (c) => !activeIds.has(c.id) && !schoologyHidden(c, state.hiddenSchoology),
  );
  return archived.length ? [...active, ...archived] : active;
}

export function parseVisibility(value: unknown): SchoologyVisibility {
  const v = value as SchoologyVisibility | undefined;
  if (
    !v ||
    typeof v.account !== "string" ||
    !v.account ||
    typeof v.scope !== "string" ||
    !v.scope ||
    !Number.isSafeInteger(v.revision) ||
    v.revision < 0 ||
    !Array.isArray(v.hidden) ||
    v.hidden.length > 512 ||
    v.hidden.some(
      (id) => typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(id),
    ) ||
    new Set(v.hidden).size !== v.hidden.length
  )
    throw new Error("malformed");
  return v;
}

export function withVisibility(
  state: SavedState,
  remote: SchoologyVisibility,
): SavedState {
  const previous = state.schoologyVisibility;
  if (previous?.scope === remote.scope && previous.revision > remote.revision)
    return state;
  if (
    previous?.scope === remote.scope &&
    previous.revision === remote.revision &&
    JSON.stringify(state.hiddenSchoology ?? []) ===
      JSON.stringify(remote.hidden)
  )
    return state;
  return {
    ...state,
    hiddenSchoology: remote.hidden,
    schoologyVisibility: {
      account: remote.account,
      scope: remote.scope,
      revision: remote.revision,
    },
  };
}
