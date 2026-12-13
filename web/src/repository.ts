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
  metadataUnchanged?: boolean;
}
interface ActivationOptions {
  expectedGeneration?: number;
  provider?: "schoology";
  schoologyAccount?: string | null;
  scan?: string;
  metadataUnchanged?: boolean;
}
export type MetadataSummary = Record<
  string,
  { account: string; fetched: number }
>;
export type WorkspaceData = {
  saved: SavedState;
  receipt: BrowserAccess | undefined;
  cachedUntil: number | undefined;
  generation: number;
};
export type RefreshContextData = WorkspaceData & {
  pending: Pending | undefined;
  refreshRetry: RefreshRetry | undefined;
  metadataSummary: MetadataSummary | undefined;
};
const metadataKey = "schoology-metadata";
const metadataIndexKey = "schoology-metadata-index";
const pendingMetadataKey = "pending-metadata";
let connection: ReturnType<typeof openDB> | undefined;
let memoryGeneration = 0;
let writeVersion = 0;
let preloadedWorkspace:
  | { version: number; promise: Promise<WorkspaceData> }
  | undefined;
let preloadedRefreshContext:
  | { version: number; promise: Promise<RefreshContextData> }
  | undefined;
function invalidatePreloads() {
  writeVersion++;
  preloadedWorkspace = undefined;
  preloadedRefreshContext = undefined;
}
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
      invalidatePreloads();
      void connection?.then((d) => d.close());
      connection = undefined;
    },
    terminated() {
      invalidatePreloads();
      connection = undefined;
    },
  }).catch((error) => {
    invalidatePreloads();
    connection = undefined;
    throw error;
  }));
function restoreCourseList(s: SavedState): SavedState {
  if (s.schema !== 1) throw new Error("unsupportedLocalSchema");
  if (
    !s.courses.some(
      (c) => c.hidden || (isSchoology(c) && c.fields.metadata_only === "true"),
    )
  )
    return s;
  return {
    ...s,
    courses: s.courses
      .filter((c) => !(isSchoology(c) && c.fields.metadata_only === "true"))
      .map((c) => (c.hidden ? { ...c, hidden: false } : c)),
  };
}
function stripMetadata(s: SavedState): {
  lean: SavedState;
  metadata: SavedState["metadata"];
} {
  if (s.metadata === undefined) return { lean: s, metadata: undefined };
  const { metadata, ...lean } = s;
  return { lean, metadata };
}
function buildMetadataIndex(
  metadata: SavedState["metadata"],
): MetadataSummary | undefined {
  if (!metadata) return undefined;
  const index: MetadataSummary = {};
  for (const [id, entry] of Object.entries(metadata))
    index[id] = { account: entry.account, fetched: entry.fetched };
  return index;
}
export async function load(): Promise<SavedState> {
  const tx = (await db()).transaction("state");
  const [rawSaved, storedMetadata]: [
    SavedState | undefined,
    SavedState["metadata"] | undefined,
  ] = await Promise.all([tx.store.get("active"), tx.store.get(metadataKey)]);
  await tx.done;
  const base = rawSaved ?? emptyState();
  const metadata = storedMetadata ?? base.metadata;
  return restoreCourseList(metadata !== undefined ? { ...base, metadata } : base);
}
export async function loadActive(): Promise<SavedState> {
  const s: SavedState | undefined = await (await db()).get("state", "active");
  return restoreCourseList(s ?? emptyState());
}
export async function loadMetadata(): Promise<SavedState["metadata"]> {
  const tx = (await db()).transaction("state");
  const stored: SavedState["metadata"] | undefined =
    await tx.store.get(metadataKey);
  if (stored !== undefined) {
    await tx.done;
    return stored;
  }
  const active: SavedState | undefined = await tx.store.get("active");
  await tx.done;
  return active?.metadata;
}
export async function generation(): Promise<number> {
  return currentGeneration(await (await db()).get("state", "generation"));
}
export async function workspace(): Promise<WorkspaceData> {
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
export async function refreshContext(options?: {
  includeMetadata?: boolean;
}): Promise<RefreshContextData> {
  const tx = (await db()).transaction("state");
  const [
    rawSaved,
    rawReceipt,
    stored,
    rawPending,
    rawRetry,
    storedIndex,
    storedMetadata,
  ] = await Promise.all([
    tx.store.get("active") as Promise<SavedState | undefined>,
    tx.store.get("access") as Promise<BrowserAccess | undefined>,
    tx.store.get("generation"),
    tx.store.get("pending") as Promise<Pending | undefined>,
    tx.store.get("refresh-retry") as Promise<RefreshRetry | undefined>,
    tx.store.get(metadataIndexKey) as Promise<MetadataSummary | undefined>,
    options?.includeMetadata
      ? (tx.store.get(metadataKey) as Promise<
          SavedState["metadata"] | undefined
        >)
      : Promise.resolve(undefined),
  ]);
  let resolvedPending: Pending | undefined;
  if (rawPending) {
    let pendingMeta = rawPending.state.metadata;
    if (pendingMeta === undefined) {
      pendingMeta = rawPending.metadataUnchanged
        ? (storedMetadata ??
          (await tx.store.get(metadataKey)) ??
          rawSaved?.metadata)
        : await tx.store.get(pendingMetadataKey);
    }
    const pendingState = restoreCourseList(
      pendingMeta !== undefined
        ? { ...rawPending.state, metadata: pendingMeta }
        : rawPending.state,
    );
    resolvedPending = { ...rawPending, state: pendingState };
  }
  await tx.done;
  const base = rawSaved ?? emptyState();
  const metadataSummary = storedIndex ?? buildMetadataIndex(base.metadata);
  const metadata = options?.includeMetadata
    ? (storedMetadata ?? base.metadata)
    : undefined;
  const saved = restoreCourseList(
    metadata !== undefined ? { ...base, metadata } : base,
  );
  return {
    saved,
    receipt: rawReceipt,
    cachedUntil: rawReceipt?.locked ? undefined : rawReceipt?.expires,
    generation: currentGeneration(stored),
    pending: resolvedPending,
    refreshRetry: rawRetry,
    metadataSummary,
  };
}
export function preloadWorkspace(): Promise<WorkspaceData> {
  const version = writeVersion;
  if (preloadedWorkspace && preloadedWorkspace.version === version)
    return preloadedWorkspace.promise;
  if (preloadedRefreshContext && preloadedRefreshContext.version === version)
    return preloadedRefreshContext.promise;
  const promise = workspace();
  void promise.catch(() => {});
  preloadedWorkspace = { version, promise };
  return promise;
}
export async function consumeWorkspace(): Promise<WorkspaceData> {
  const entry = preloadedWorkspace;
  preloadedWorkspace = undefined;
  if (entry && entry.version === writeVersion) return entry.promise;
  const ctx = preloadedRefreshContext;
  if (ctx && ctx.version === writeVersion) return ctx.promise;
  return workspace();
}
export function preloadRefreshContext(): Promise<RefreshContextData> {
  const version = writeVersion;
  if (preloadedRefreshContext && preloadedRefreshContext.version === version)
    return preloadedRefreshContext.promise;
  const promise = refreshContext();
  void promise.catch(() => {});
  preloadedRefreshContext = { version, promise };
  return promise;
}
export async function consumeRefreshContext(): Promise<RefreshContextData> {
  const entry = preloadedRefreshContext;
  preloadedRefreshContext = undefined;
  if (entry && entry.version === writeVersion) return entry.promise;
  return refreshContext();
}
export async function save(
  s: SavedState,
  options?: { clearVisibility?: boolean; expectedGeneration?: number },
) {
  invalidatePreloads();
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
        { writeMetadata: true },
      );
    await tx.done;
  } catch {
    throw new Error("storageFailed");
  }
  if (!saved) throw new Error("accountChanged");
  invalidatePreloads();
  return saved;
}
async function writeSnapshot(
  store: {
    put(value: unknown, key: string): Promise<unknown>;
    delete(key: string): Promise<unknown>;
  },
  next: SavedState,
  current?: SavedState,
  options?: {
    writeMetadata?: boolean;
    metadataUnchanged?: boolean;
    hasSplitIndex?: boolean;
  },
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
  const { lean, metadata } = stripMetadata(next);
  const writes: Promise<unknown>[] = [store.put(lean, "active")];
  if (options?.writeMetadata) {
    const skipMetaWrite =
      options.metadataUnchanged &&
      metadata !== undefined &&
      options.hasSplitIndex &&
      current?.metadata === undefined;
    if (!skipMetaWrite) {
      if (metadata !== undefined) {
        writes.push(store.put(metadata, metadataKey));
        writes.push(store.put(buildMetadataIndex(metadata), metadataIndexKey));
      } else {
        writes.push(store.delete(metadataKey));
        writes.push(store.delete(metadataIndexKey));
      }
    }
  } else if (current?.metadata !== undefined) {
    writes.push(store.put(current.metadata, metadataKey));
    writes.push(
      store.put(buildMetadataIndex(current.metadata), metadataIndexKey),
    );
  }
  await Promise.all(writes);
  return next;
}

export async function update(
  account: string | undefined,
  mutate: (current: SavedState) => SavedState | undefined,
  expectedGeneration?: number,
): Promise<SavedState | undefined> {
  invalidatePreloads();
  const expected = expectedGeneration ?? (await generation());
  const tx = (await db()).transaction("state", "readwrite");
  const [saved, access, storedGen]: [
    SavedState | undefined,
    BrowserAccess | undefined,
    unknown,
  ] = await Promise.all([
    tx.store.get("active"),
    tx.store.get("access"),
    tx.store.get("generation"),
  ]);
  const gen = currentGeneration(storedGen);
  if (access?.locked || gen !== expected || saved?.account !== account) {
    await tx.done;
    return;
  }
  const proposed = mutate(restoreCourseList(saved ?? emptyState()));
  if (!proposed) {
    await tx.done;
    return;
  }
  const { lean, metadata: proposedMeta } = stripMetadata({
    ...proposed,
    account,
    hiddenSchoology: saved?.hiddenSchoology,
    schoologyVisibility: saved?.schoologyVisibility,
  });
  const legacyMeta = saved?.metadata ?? proposedMeta;
  const writes: Promise<unknown>[] = [tx.store.put(lean, "active")];
  if (saved?.metadata !== undefined && legacyMeta !== undefined) {
    writes.push(tx.store.put(legacyMeta, metadataKey));
    writes.push(
      tx.store.put(buildMetadataIndex(legacyMeta), metadataIndexKey),
    );
  }
  await Promise.all(writes);
  await tx.done;
  invalidatePreloads();
  return restoreCourseList(lean);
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
  invalidatePreloads();
  const tx = (await db()).transaction("state", "readwrite");
  const [saved, access, storedGen]: [
    SavedState | undefined,
    BrowserAccess | undefined,
    unknown,
  ] = await Promise.all([
    tx.store.get("active"),
    tx.store.get("access"),
    tx.store.get("generation"),
  ]);
  const gen = currentGeneration(storedGen);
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
  const ownGpaKey = (key: string) => {
    try {
      return own(String(JSON.parse(key)[1]));
    } catch {
      return false;
    }
  };
  if (
    !options.connected &&
    existing.length === 0 &&
    saved?.metadata === undefined &&
    saved?.account === account &&
    !(provider === "carmen" && current.carmenGpa !== undefined) &&
    !Object.keys(current.scenarios).some(own) &&
    (!current.gpa || !Object.keys(current.gpa.courses).some(ownGpaKey))
  ) {
    await tx.done;
    return current;
  }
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
          Object.entries(current.gpa.courses).filter(
            ([key]) => !ownGpaKey(key),
          ),
        ),
      };
  }
  const updated = await writeSnapshot(tx.store, next, saved, {
    writeMetadata: false,
  });
  await tx.done;
  invalidatePreloads();
  return updated;
}

export async function mergeVisibility(
  account: string,
  remote: SchoologyVisibility,
  expectedSource?: string,
) {
  invalidatePreloads();
  const tx = (await db()).transaction("state", "readwrite");
  const [saved, access]: [
    SavedState | undefined,
    BrowserAccess | undefined,
  ] = await Promise.all([tx.store.get("active"), tx.store.get("access")]);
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
  if (next !== saved) {
    const { lean } = stripMetadata(next);
    const writes: Promise<unknown>[] = [tx.store.put(lean, "active")];
    if (saved.metadata !== undefined) {
      writes.push(tx.store.put(saved.metadata, metadataKey));
      writes.push(
        tx.store.put(buildMetadataIndex(saved.metadata), metadataIndexKey),
      );
    }
    await Promise.all(writes);
  }
  await tx.done;
  invalidatePreloads();
  return restoreCourseList(next);
}
export async function prepare(p: Pending) {
  invalidatePreloads();
  try {
    const tx = (await db()).transaction("state", "readwrite");
    const [access, storedGen, storedIndex]: [
      BrowserAccess | undefined,
      unknown,
      MetadataSummary | undefined,
    ] = await Promise.all([
      tx.store.get("access"),
      tx.store.get("generation"),
      p.metadataUnchanged
        ? tx.store.get(metadataIndexKey)
        : Promise.resolve(undefined),
    ]);
    const gen = currentGeneration(storedGen);
    const allowed =
      !access?.locked && (p.generation === undefined || p.generation === gen);
    if (allowed) {
      const { lean, metadata } = stripMetadata(p.state);
      const skipPendingMeta =
        p.metadataUnchanged &&
        metadata !== undefined &&
        storedIndex !== undefined;
      const pendingValue: Pending = {
        ...p,
        state: lean,
        metadataUnchanged: skipPendingMeta ? true : undefined,
      };
      const writes: Promise<unknown>[] = [tx.store.put(pendingValue, "pending")];
      if (!skipPendingMeta && metadata !== undefined)
        writes.push(tx.store.put(metadata, pendingMetadataKey));
      else writes.push(tx.store.delete(pendingMetadataKey));
      await Promise.all(writes);
    }
    await tx.done;
    invalidatePreloads();
    if (allowed) return;
  } catch {
    throw new Error("storageFailed");
  }
  throw new Error("accountChanged");
}
export async function pending(): Promise<Pending | undefined> {
  const tx = (await db()).transaction("state");
  const p: Pending | undefined = await tx.store.get("pending");
  if (!p) {
    await tx.done;
    return undefined;
  }
  let metadata = p.state.metadata;
  if (metadata === undefined) {
    if (p.metadataUnchanged) {
      const [storedMeta, active]: [
        SavedState["metadata"] | undefined,
        SavedState | undefined,
      ] = await Promise.all([
        tx.store.get(metadataKey),
        tx.store.get("active"),
      ]);
      metadata = storedMeta ?? active?.metadata;
    } else {
      metadata = await tx.store.get(pendingMetadataKey);
    }
  }
  await tx.done;
  const state = restoreCourseList(
    metadata !== undefined ? { ...p.state, metadata } : p.state,
  );
  return { ...p, state };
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
  invalidatePreloads();
  let activated: SavedState | undefined;
  try {
    const startingGeneration =
      options?.expectedGeneration ?? (await generation());
    const d = await db(),
      tx = d.transaction("state", "readwrite");
    const [current, access, storedGen, prepared, storedIndex]: [
      SavedState | undefined,
      BrowserAccess | undefined,
      unknown,
      Pending | undefined,
      MetadataSummary | undefined,
    ] = await Promise.all([
      tx.store.get("active"),
      tx.store.get("access"),
      tx.store.get("generation"),
      tx.store.get("pending"),
      options?.metadataUnchanged
        ? tx.store.get(metadataIndexKey)
        : Promise.resolve(undefined),
    ]);
    const gen = currentGeneration(storedGen);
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
      activated = await writeSnapshot(tx.store, next, preserve, {
        writeMetadata: true,
        metadataUnchanged: options?.metadataUnchanged,
        hasSplitIndex: storedIndex !== undefined,
      });
    }
    if (ownPending)
      await Promise.all([
        tx.store.delete("pending"),
        tx.store.delete(pendingMetadataKey),
      ]);
    await tx.done;
    invalidatePreloads();
  } catch {
    throw new Error("storageFailed");
  }
  if (!activated) throw new Error("accountChanged");
  return restoreCourseList(activated);
}
export async function cancel(scan?: string) {
  invalidatePreloads();
  const tx = (await db()).transaction("state", "readwrite");
  const prepared: Pending | undefined = await tx.store.get("pending");
  if (scan === undefined || prepared?.scan === scan)
    await Promise.all([
      tx.store.delete("pending"),
      tx.store.delete(pendingMetadataKey),
    ]);
  await tx.done;
  invalidatePreloads();
}
export async function clear(resetId?: string) {
  invalidatePreloads();
  const tx = (await db()).transaction("state", "readwrite");
  if (resetId && (await tx.store.get("reset-id")) === resetId) {
    await tx.done;
    return false;
  }
  const [storedGen, keys] = await Promise.all([
    tx.store.get("generation"),
    tx.store.getAllKeys(),
  ]);
  const next = currentGeneration(storedGen) + 1;
  await Promise.all([
    ...keys
      .filter((key) => key !== "generation" && key !== "reset-id")
      .map((key) => tx.store.delete(key)),
    tx.store.put({ value: next }, "generation"),
    resetId ? tx.store.put(resetId, "reset-id") : undefined,
  ]);
  await tx.done;
  memoryGeneration = Math.max(memoryGeneration, next);
  invalidatePreloads();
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
  invalidatePreloads();
  const tx = (await db()).transaction("state", "readwrite");
  const [storedGen, access, currentRetry] = await Promise.all([
    expectedGeneration !== undefined
      ? tx.store.get("generation")
      : Promise.resolve(undefined),
    expectedGeneration !== undefined
      ? tx.store.get("access")
      : Promise.resolve(undefined),
    tx.store.get("refresh-retry") as Promise<RefreshRetry | undefined>,
  ]);
  if (
    expectedGeneration !== undefined &&
    (currentGeneration(storedGen) !== expectedGeneration || access?.locked)
  ) {
    await tx.done;
    return;
  }
  const next = planRefreshRetry(currentRetry, account, retryAfter);
  await tx.store.put(next, "refresh-retry");
  await tx.done;
  invalidatePreloads();
  return next;
}
export async function claimRetry(
  account: string,
  now = Date.now(),
  options?: { eligible: () => boolean; generation: number; due: number },
) {
  invalidatePreloads();
  const tx = (await db()).transaction("state", "readwrite");
  const [retry, access, saved, storedGen]: [
    RefreshRetry | undefined,
    BrowserAccess | undefined,
    SavedState | undefined,
    unknown,
  ] = await Promise.all([
    tx.store.get("refresh-retry"),
    tx.store.get("access"),
    tx.store.get("active"),
    tx.store.get("generation"),
  ]);
  const gen = currentGeneration(storedGen);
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
  invalidatePreloads();
  return allowed;
}
export async function finishRetry(
  account: string,
  succeeded: boolean,
  expectedGeneration?: number,
) {
  invalidatePreloads();
  const tx = (await db()).transaction("state", "readwrite");
  const [retry, storedGen]: [RefreshRetry | undefined, unknown] =
    await Promise.all([
      tx.store.get("refresh-retry"),
      expectedGeneration !== undefined
        ? tx.store.get("generation")
        : Promise.resolve(undefined),
    ]);
  if (
    retry?.account === account &&
    (expectedGeneration === undefined ||
      currentGeneration(storedGen) === expectedGeneration)
  ) {
    if (succeeded) await tx.store.delete("refresh-retry");
    else await tx.store.put({ ...retry, phase: "failed" }, "refresh-retry");
  }
  await tx.done;
  invalidatePreloads();
}
export async function releaseRetry(
  account: string,
  due: number,
  expectedGeneration: number,
) {
  invalidatePreloads();
  const tx = (await db()).transaction("state", "readwrite");
  const [retry, storedGen]: [RefreshRetry | undefined, unknown] =
    await Promise.all([
      tx.store.get("refresh-retry"),
      tx.store.get("generation"),
    ]);
  const gen = currentGeneration(storedGen);
  if (
    gen === expectedGeneration &&
    retry?.account === account &&
    retry.due === due &&
    retry.phase === "attempted"
  )
    await tx.store.put({ ...retry, phase: "waiting" }, "refresh-retry");
  await tx.done;
  invalidatePreloads();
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
  invalidatePreloads();
  const d = await db(),
    tx = d.transaction("state", "readwrite");
  const previous: BrowserAccess | undefined = await tx.store.get("access");
  if (
    !previous?.locked &&
    (!previous?.account || previous.account === account) &&
    (previous?.account !== account || previous?.expires !== expires)
  )
    await tx.store.put({ locked: false, account, expires }, "access");
  await tx.done;
  invalidatePreloads();
}
export async function confirmAccess(
  account: string | undefined,
  expires: number | undefined,
  expectedGeneration: number,
  eligible: () => boolean,
  requireSavedAccount = true,
  selected?: string[],
) {
  const ro = (await db()).transaction("state");
  const [roReceipt, roStored, roSaved]: [
    BrowserAccess | undefined,
    unknown,
    SavedState | undefined,
  ] = await Promise.all([
    ro.store.get("access"),
    ro.store.get("generation"),
    ro.store.get("active"),
  ]);
  await ro.done;
  const roConfirmed =
    currentGeneration(roStored) === expectedGeneration &&
    !roReceipt?.locked &&
    (!roReceipt?.account || roReceipt.account === account) &&
    (!requireSavedAccount || (!!account && roSaved?.account === account)) &&
    (expires === undefined || expires > Date.now()) &&
    eligible();
  if (!roConfirmed || !eligible()) return undefined;
  const needsAccessWrite =
    !!account &&
    !!expires &&
    (roReceipt?.locked !== false ||
      roReceipt.account !== account ||
      roReceipt.expires !== expires);
  const needsCampusWrite =
    !!account &&
    roSaved?.account === account &&
    selected !== undefined &&
    (roSaved.campusSelected?.length !== selected.length ||
      selected.some((id, index) => id !== roSaved.campusSelected?.[index]));
  if (!needsAccessWrite && !needsCampusWrite)
    return restoreCourseList(roSaved ?? emptyState());
  invalidatePreloads();
  const tx = (await db()).transaction("state", "readwrite");
  const [receipt, stored, saved]: [
    BrowserAccess | undefined,
    unknown,
    SavedState | undefined,
  ] = await Promise.all([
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
  const writes: Promise<unknown>[] = [];
  if (
    confirmed &&
    account &&
    expires &&
    (receipt?.locked !== false ||
      receipt.account !== account ||
      receipt.expires !== expires)
  )
    writes.push(tx.store.put({ locked: false, account, expires }, "access"));
  let next: SavedState = saved ?? emptyState();
  if (
    confirmed &&
    account &&
    next.account === account &&
    selected !== undefined &&
    (next.campusSelected?.length !== selected.length ||
      selected.some((id, index) => id !== next.campusSelected?.[index]))
  ) {
    const { lean } = stripMetadata({ ...next, campusSelected: selected });
    next = lean;
    writes.push(tx.store.put(lean, "active"));
    if (saved?.metadata !== undefined) {
      writes.push(tx.store.put(saved.metadata, metadataKey));
      writes.push(
        tx.store.put(buildMetadataIndex(saved.metadata), metadataIndexKey),
      );
    }
  }
  if (writes.length) await Promise.all(writes);
  await tx.done;
  invalidatePreloads();
  return confirmed && eligible() ? restoreCourseList(next) : undefined;
}
export async function revokeAccess(
  expected: BrowserAccess | undefined,
  expectedGeneration: number,
  eligible: () => boolean,
) {
  invalidatePreloads();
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
  invalidatePreloads();
  return revoked && eligible();
}
export async function lock() {
  await changeLock(true);
}
export async function unlock() {
  await changeLock(false);
}
async function changeLock(locked: boolean) {
  invalidatePreloads();
  const tx = (await db()).transaction("state", "readwrite");
  const next = currentGeneration(await tx.store.get("generation")) + 1;
  await Promise.all([
    tx.store.put({ value: next }, "generation"),
    locked ? tx.store.put({ locked }, "access") : tx.store.delete("access"),
  ]);
  await tx.done;
  invalidatePreloads();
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
