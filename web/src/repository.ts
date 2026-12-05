import { openDB } from "idb";
import {
  emptyState,
  courseOrder,
  isPortalCourseID,
  isSchoology,
  type SourceCourse,
  type SavedState,
  type SchoologyVisibility,
} from "./core/model";
import { campusSelected, withVisibility } from "./core/visibility";
import { aliasRemap, reconcile } from "./core/reconcile";
import { planRefreshRetry, type RefreshRetry } from "./refresh-retry";
export interface Pending {
  state: SavedState;
  account: string;
  previousRevision?: string;
  scan: string;
  generation?: number;
  schoologyAccount?: string;
}
interface ActivationOptions {
  expectedGeneration?: number;
  provider?: "schoology";
  schoologyAccount?: string | null;
  scan?: string;
}
let connection: ReturnType<typeof openDB> | undefined;
let memoryGeneration = 0;
const browserStorage = () =>
  typeof window !== "undefined" ? window.localStorage : undefined;
function readStoredGeneration() {
  try {
    const raw = browserStorage()?.getItem("gradeviewer-generation");
    const n = raw ? Number(raw) : 0;
    return Number.isSafeInteger(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}
function currentGeneration(stored?: unknown) {
  const value =
    stored && typeof stored === "object" && "value" in stored
      ? stored.value
      : stored;
  const dbValue =
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0
      ? value
      : 0;
  memoryGeneration = Math.max(
    memoryGeneration,
    readStoredGeneration(),
    dbValue,
  );
  return memoryGeneration;
}
const db = () =>
  (connection ??= openDB("gradeviewer", 1, {
    upgrade(db) {
      db.createObjectStore("state");
    },
    blocking() {
      void connection?.then((d) => d.close());
      connection = undefined;
    },
    terminated() {
      connection = undefined;
    },
  }).catch((error) => {
    connection = undefined;
    throw error;
  }));
function restoreCourseList(s: SavedState): SavedState {
  if (s.schema !== 1) throw new Error("unsupportedLocalSchema");

  return {
    ...s,
    courses: s.courses
      .filter((c) => !(isSchoology(c) && c.fields.metadata_only === "true"))
      .map((c) => (c.hidden ? { ...c, hidden: false } : c)),
  };
}
export async function load(): Promise<SavedState> {
  const d = await db(),
    s = await d.get("state", "active");
  return restoreCourseList(s ?? emptyState());
}
export async function generation(): Promise<number> {
  return currentGeneration(await (await db()).get("state", "generation"));
}
export async function workspace() {
  const tx = (await db()).transaction("state");
  const [saved, rawReceipt, stored] = await Promise.all([
    tx.store.get("active"),
    tx.store.get("access"),
    tx.store.get("generation"),
  ]);
  await tx.done;
  const receipt: BrowserAccess | undefined = rawReceipt;
  return {
    saved: restoreCourseList(saved ?? emptyState()),
    receipt,
    cachedUntil: receipt?.locked ? undefined : receipt?.expires,
    generation: currentGeneration(stored),
  };
}
export async function save(
  s: SavedState,
  options?: { clearVisibility?: boolean; expectedGeneration?: number },
) {
  let saved: SavedState | undefined;
  try {
    const expected = options?.expectedGeneration ?? (await generation());
    const d = await db();
    const tx = d.transaction("state", "readwrite");
    const [stored, access, current] = await Promise.all([
      tx.store.get("generation"),
      tx.store.get("access"),
      tx.store.get("active"),
    ]);
    if (currentGeneration(stored) === expected && !access?.locked)
      saved = await writeSnapshot(
        tx.store,
        s,
        options?.clearVisibility ? undefined : current,
      );
    await tx.done;
  } catch {
    throw new Error("storageFailed");
  }
  if (!saved) throw new Error("accountChanged");
  return saved;
}
async function writeSnapshot(
  store: {
    put(value: SavedState, key: string): Promise<unknown>;
  },
  next: SavedState,
  current?: SavedState,
) {
  if (
    current &&
    current.account === next.account &&
    current.schoologyVisibility
  ) {
    next = {
      ...next,
      schoologyVisibility: current.schoologyVisibility,
      hiddenSchoology: current.hiddenSchoology,
    };
  }
  if (
    current?.account === next.account &&
    current?.campusSelected !== undefined
  )
    next = { ...next, campusSelected: current.campusSelected };
  await store.put(next, "active");
  return next;
}

export async function update(
  account: string | undefined,
  mutate: (current: SavedState) => SavedState | undefined,
  expectedGeneration?: number,
): Promise<SavedState | undefined> {
  const expected = expectedGeneration ?? (await generation());
  const tx = (await db()).transaction("state", "readwrite");
  const saved: SavedState | undefined = await tx.store.get("active");
  const access: BrowserAccess | undefined = await tx.store.get("access");
  const gen = currentGeneration(await tx.store.get("generation"));
  if (access?.locked || gen !== expected || saved?.account !== account) {
    await tx.done;
    return;
  }
  const proposed = mutate(restoreCourseList(saved ?? emptyState()));
  if (!proposed) {
    await tx.done;
    return;
  }
  const next: SavedState = {
    ...proposed,
    account,
    hiddenSchoology: saved?.hiddenSchoology,
    schoologyVisibility: saved?.schoologyVisibility,
  };
  await tx.store.put(next, "active");
  await tx.done;
  return restoreCourseList(next);
}

export function schoologyState(
  current: SavedState,
  student: string | null,
): SavedState {
  if (
    student &&
    (!current.schoologyVisibility ||
      current.schoologyVisibility.account === student) &&
    !current.courses.some(
      (c) => isSchoology(c) && c.fields.user_id && c.fields.user_id !== student,
    )
  )
    return current;
  return {
    ...current,
    courses: current.courses.filter((c) => !isSchoology(c)),
    metadata: undefined,
    gpa: undefined,
    hiddenSchoology:
      current.schoologyVisibility?.account === student
        ? current.hiddenSchoology
        : undefined,
    schoologyVisibility:
      current.schoologyVisibility?.account === student
        ? current.schoologyVisibility
        : undefined,
    scenarios: Object.fromEntries(
      Object.entries(current.scenarios).filter(([id]) => isPortalCourseID(id)),
    ),
  };
}

export async function mergeProvider(
  account: string,
  provider: "campus" | "carmen",
  incoming: SourceCourse[],
  options: {
    connected: boolean;
    expectedGeneration: number;
    fallbackBase?: SavedState;
    providerAccount?: string;
    selected?: string[];
  },
): Promise<SavedState | undefined> {
  const tx = (await db()).transaction("state", "readwrite");
  const saved: SavedState | undefined = await tx.store.get("active");
  const access: BrowserAccess | undefined = await tx.store.get("access");
  const gen = currentGeneration(await tx.store.get("generation"));
  const base = saved ?? options.fallbackBase;
  if (
    access?.locked ||
    gen !== options.expectedGeneration ||
    base?.account !== account
  ) {
    await tx.done;
    return;
  }
  const current = restoreCourseList(base);
  const existing = current.courses.filter(
    (c) => c.fields.provider === provider,
  );
  if (
    options.providerAccount &&
    existing.some(
      (c) =>
        c.fields.provider_account &&
        c.fields.provider_account !== options.providerAccount,
    )
  ) {
    await tx.done;
    return;
  }
  const own = (id: string) => id.startsWith(provider + ":");
  const selection = options.selected && new Set(options.selected);
  const reconciled = reconcile(options.connected ? incoming : [], existing);
  const refreshed = new Set(reconciled.map((c) => c.id));
  const next: SavedState = {
    ...current,
    courses: [
      ...current.courses.filter((c) => c.fields.provider !== provider),
      ...reconciled,
      ...(provider === "campus" && options.connected && selection
        ? existing.filter(
            (c) => !refreshed.has(c.id) && !campusSelected(c, selection),
          )
        : []),
    ].sort(courseOrder),
  };
  if (!options.connected) {
    if (provider === "carmen") next.carmenGpa = undefined;
    next.scenarios = Object.fromEntries(
      Object.entries(current.scenarios).filter(([id]) => !own(id)),
    );
    if (current.gpa)
      next.gpa = {
        ...current.gpa,
        courses: Object.fromEntries(
          Object.entries(current.gpa.courses).filter(([key]) => {
            try {
              return !own(String(JSON.parse(key)[1]));
            } catch {
              return true;
            }
          }),
        ),
      };
  }
  const updated = await writeSnapshot(tx.store, next, saved);
  await tx.done;
  return updated;
}

export async function mergeVisibility(
  account: string,
  remote: SchoologyVisibility,
  expectedSource?: string,
) {
  const tx = (await db()).transaction("state", "readwrite");
  const saved: SavedState | undefined = await tx.store.get("active");
  const access: BrowserAccess | undefined = await tx.store.get("access");
  const source = saved?.schoologyVisibility?.scope;
  if (
    access?.locked ||
    !saved ||
    saved.account !== account ||
    (source !== expectedSource && source !== remote.scope)
  ) {
    await tx.done;
    return undefined;
  }
  const next = withVisibility(saved, remote);
  if (next !== saved) await tx.store.put(next, "active");
  await tx.done;
  return restoreCourseList(next);
}
export async function prepare(p: Pending) {
  try {
    const tx = (await db()).transaction("state", "readwrite");
    const access: BrowserAccess | undefined = await tx.store.get("access");
    const gen = currentGeneration(await tx.store.get("generation"));
    const allowed =
      !access?.locked && (p.generation === undefined || p.generation === gen);
    if (allowed) await tx.store.put(p, "pending");
    await tx.done;
    if (allowed) return;
  } catch {
    throw new Error("storageFailed");
  }
  throw new Error("accountChanged");
}
export async function pending(): Promise<Pending | undefined> {
  const p: Pending | undefined = await (await db()).get("state", "pending");
  return p ? { ...p, state: restoreCourseList(p.state) } : undefined;
}
function remapScores(
  scores: Record<string, number>,
  aliases: Map<string, string>,
) {
  const next = { ...scores };
  for (const [legacy, target] of aliases) {
    if (!Object.hasOwn(next, legacy)) continue;
    if (!Object.hasOwn(next, target)) next[target] = next[legacy];
    delete next[legacy];
  }
  return next;
}
export async function activate(s: SavedState, options?: ActivationOptions) {
  let activated: SavedState | undefined;
  try {
    const startingGeneration =
      options?.expectedGeneration ?? (await generation());
    const d = await db(),
      tx = d.transaction("state", "readwrite");
    const current: SavedState | undefined = await tx.store.get("active");
    const access: BrowserAccess | undefined = await tx.store.get("access");
    const gen = currentGeneration(await tx.store.get("generation"));
    const prepared: Pending | undefined = await tx.store.get("pending");
    const scan = options?.scan ?? (!options ? prepared?.scan : undefined);
    const ownPending =
      scan !== undefined &&
      prepared?.scan === scan &&
      prepared.account === s.account;
    const expected =
      options?.expectedGeneration ??
      (ownPending ? prepared.generation : undefined) ??
      startingGeneration;
    if (
      !access?.locked &&
      gen === expected &&
      (ownPending || (options !== undefined && scan === undefined))
    ) {
      let next = s;
      let preserve = current;
      if (
        (options?.provider === "schoology" ||
          (ownPending && prepared.generation !== undefined)) &&
        current &&
        current.account === s.account
      ) {
        const student =
          options?.schoologyAccount === undefined
            ? ownPending
              ? prepared.schoologyAccount
              : undefined
            : options.schoologyAccount;
        const local =
          student === undefined
            ? restoreCourseList(current)
            : schoologyState(restoreCourseList(current), student);
        const courses = new Map(local.courses.map((c) => [c.id, c]));
        const scenarios = { ...local.scenarios };
        next = {
          ...s,
          courses: [
            ...s.courses.filter(isSchoology).map((c) => {
              const old = courses.get(c.id);
              if (!old) return c;
              const aliases = aliasRemap(old, c);
              if (!aliases.size)
                return { ...c, order: old.order, removed: old.removed };
              const remapIDs = (ids: string[]) =>
                [...new Set(ids.map((id) => aliases.get(id) ?? id))];
              const scenario = scenarios[c.id];
              if (scenario)
                scenarios[c.id] = {
                  ...scenario,
                  scores: remapScores(scenario.scores, aliases),
                  ...(scenario.possiblePoints && {
                    possiblePoints: remapScores(scenario.possiblePoints, aliases),
                  }),
                  ignored: remapIDs(scenario.ignored),
                };
              return { ...c, order: old.order, removed: remapIDs(old.removed) };
            }),
            ...local.courses.filter((c) => !isSchoology(c)),
          ].sort(courseOrder),
          scenarios,
          primaryLms: local.primaryLms,
          gpa: local.gpa,
          carmenGpa: local.carmenGpa,
          hiddenSchoology: local.hiddenSchoology,
          schoologyVisibility: local.schoologyVisibility,
        };
        preserve = local;
      }
      activated = await writeSnapshot(tx.store, next, preserve);
    }
    if (ownPending) await tx.store.delete("pending");
    await tx.done;
  } catch {
    throw new Error("storageFailed");
  }
  if (!activated) throw new Error("accountChanged");
  return restoreCourseList(activated);
}
export async function cancel(scan?: string) {
  const tx = (await db()).transaction("state", "readwrite");
  const prepared: Pending | undefined = await tx.store.get("pending");
  if (scan === undefined || prepared?.scan === scan)
    await tx.store.delete("pending");
  await tx.done;
}
export async function clear(resetId?: string) {
  const tx = (await db()).transaction("state", "readwrite");
  if (resetId && (await tx.store.get("reset-id")) === resetId) {
    await tx.done;
    return false;
  }
  const next = currentGeneration(await tx.store.get("generation")) + 1;
  const keys = await tx.store.getAllKeys();
  await Promise.all([
    ...keys
      .filter((key) => key !== "generation" && key !== "reset-id")
      .map((key) => tx.store.delete(key)),
    tx.store.put({ value: next }, "generation"),
    resetId ? tx.store.put(resetId, "reset-id") : undefined,
  ]);
  await tx.done;
  memoryGeneration = Math.max(memoryGeneration, next);
  return true;
}

export async function refreshRetry(): Promise<RefreshRetry | undefined> {
  return (await db()).get("state", "refresh-retry");
}
export function planRetry(
  account: string,
  retryAfter: number,
): Promise<RefreshRetry>;
export function planRetry(
  account: string,
  retryAfter: number,
  expectedGeneration: number,
): Promise<RefreshRetry | undefined>;
export async function planRetry(
  account: string,
  retryAfter: number,
  expectedGeneration?: number,
) {
  const tx = (await db()).transaction("state", "readwrite");
  if (
    expectedGeneration !== undefined &&
    (currentGeneration(await tx.store.get("generation")) !==
      expectedGeneration ||
      (await tx.store.get("access"))?.locked)
  ) {
    await tx.done;
    return;
  }
  const next = planRefreshRetry(
    await tx.store.get("refresh-retry"),
    account,
    retryAfter,
  );
  await tx.store.put(next, "refresh-retry");
  await tx.done;
  return next;
}
export async function claimRetry(
  account: string,
  now = Date.now(),
  options?: { eligible: () => boolean; generation: number; due: number },
) {
  const tx = (await db()).transaction("state", "readwrite");
  const retry: RefreshRetry | undefined = await tx.store.get("refresh-retry");
  const access: BrowserAccess | undefined = await tx.store.get("access");
  const saved: SavedState | undefined = await tx.store.get("active");
  const gen = currentGeneration(await tx.store.get("generation"));
  const allowed =
    retry?.account === account &&
    retry.phase === "waiting" &&
    retry.due <= now &&
    !access?.locked &&
    access?.account === account &&
    (access.expires ?? 0) > now &&
    saved?.account === account &&
    saved.primaryLms !== "carmen" &&
    (!options ||
      (options.generation === gen &&
        options.due === retry.due &&
        options.eligible()));
  if (allowed)
    await tx.store.put({ ...retry, phase: "attempted" }, "refresh-retry");
  await tx.done;
  return allowed;
}
export async function finishRetry(
  account: string,
  succeeded: boolean,
  expectedGeneration?: number,
) {
  const tx = (await db()).transaction("state", "readwrite");
  const retry: RefreshRetry | undefined = await tx.store.get("refresh-retry");
  if (
    retry?.account === account &&
    (expectedGeneration === undefined ||
      currentGeneration(await tx.store.get("generation")) ===
        expectedGeneration)
  ) {
    if (succeeded) await tx.store.delete("refresh-retry");
    else await tx.store.put({ ...retry, phase: "failed" }, "refresh-retry");
  }
  await tx.done;
}
export async function releaseRetry(
  account: string,
  due: number,
  expectedGeneration: number,
) {
  const tx = (await db()).transaction("state", "readwrite");
  const retry: RefreshRetry | undefined = await tx.store.get("refresh-retry");
  const gen = currentGeneration(await tx.store.get("generation"));
  if (
    gen === expectedGeneration &&
    retry?.account === account &&
    retry.due === due &&
    retry.phase === "attempted"
  )
    await tx.store.put({ ...retry, phase: "waiting" }, "refresh-retry");
  await tx.done;
}

export interface BrowserAccess {
  locked: boolean;
  account?: string;
  expires?: number;
}
export async function access(): Promise<BrowserAccess | undefined> {
  return (await db()).get("state", "access");
}
export async function rememberAccess(account?: string, expires?: number) {
  if (!account || !expires || expires <= Date.now()) return;
  const d = await db(),
    tx = d.transaction("state", "readwrite");
  const previous: BrowserAccess | undefined = await tx.store.get("access");
  if (
    !previous?.locked &&
    (!previous?.account || previous.account === account)
  )
    await tx.store.put({ locked: false, account, expires }, "access");
  await tx.done;
}
export async function confirmAccess(
  account: string | undefined,
  expires: number | undefined,
  expectedGeneration: number,
  eligible: () => boolean,
  requireSavedAccount = true,
  selected?: string[],
) {
  const tx = (await db()).transaction("state", "readwrite");
  const [receipt, stored, saved] = await Promise.all([
    tx.store.get("access"),
    tx.store.get("generation"),
    tx.store.get("active"),
  ]);
  const confirmed =
    currentGeneration(stored) === expectedGeneration &&
    !receipt?.locked &&
    (!receipt?.account || receipt.account === account) &&
    (!requireSavedAccount || (!!account && saved?.account === account)) &&
    (expires === undefined || expires > Date.now()) &&
    eligible();
  if (confirmed && account && expires)
    await tx.store.put({ locked: false, account, expires }, "access");
  let next: SavedState = saved ?? emptyState();
  if (
    confirmed &&
    account &&
    next.account === account &&
    selected !== undefined &&
    (next.campusSelected?.length !== selected.length ||
      selected.some((id, index) => id !== next.campusSelected?.[index]))
  ) {
    next = { ...next, campusSelected: selected };
    await tx.store.put(next, "active");
  }
  await tx.done;
  return confirmed && eligible() ? restoreCourseList(next) : undefined;
}
export async function revokeAccess(
  expected: BrowserAccess | undefined,
  expectedGeneration: number,
  eligible: () => boolean,
) {
  const tx = (await db()).transaction("state", "readwrite");
  const [receipt, stored] = await Promise.all([
    tx.store.get("access"),
    tx.store.get("generation"),
  ]);
  const revoked =
    currentGeneration(stored) === expectedGeneration &&
    receipt?.locked === expected?.locked &&
    receipt?.account === expected?.account &&
    receipt?.expires === expected?.expires &&
    eligible();
  if (revoked) await tx.store.put({ locked: true }, "access");
  await tx.done;
  return revoked && eligible();
}
export async function lock() {
  await changeLock(true);
}
export async function unlock() {
  await changeLock(false);
}
async function changeLock(locked: boolean) {
  const tx = (await db()).transaction("state", "readwrite");
  const next = currentGeneration(await tx.store.get("generation")) + 1;
  await Promise.all([
    tx.store.put({ value: next }, "generation"),
    locked ? tx.store.put({ locked }, "access") : tx.store.delete("access"),
  ]);
  await tx.done;
}
export function canReadCache(
  state: SavedState,
  receipt?: BrowserAccess,
  now = Date.now(),
) {
  return (
    !!state.account &&
    state.courses.length > 0 &&
    !receipt?.locked &&
    receipt?.account === state.account &&
    (receipt.expires ?? 0) > now
  );
}
