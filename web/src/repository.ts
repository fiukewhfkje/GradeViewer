import type { HostedUser } from "./api";
import { openDB } from "idb";
import {
  emptyState,
  hasSavedGrades,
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
  userId?: string;
  saved: SavedState;
  receipt: BrowserAccess | undefined;
  cachedUntil: number | undefined;
  generation: number;
};
export type RefreshContextData = WorkspaceData & {
  workspaceRevision: number;
  pending: Pending | undefined;
  refreshRetry: RefreshRetry | undefined;
  metadataSummary: MetadataSummary | undefined;
  importedAccount: string | undefined;
};
const metadataKey = "metadata";
const metadataIndexKey = "metadata-index";
const pendingMetadataKey = "pending-metadata";
const importedAccountKey = "imported-account";
let connection: ReturnType<typeof openDB> | undefined;
let activeUser: string | undefined;
export function bindUser(userId: string) {
  if (!userId || (activeUser && activeUser !== userId))
    throw new Error("accountChanged");
  activeUser = userId;
}
export function currentUser() {
  if (!activeUser) throw new Error("signInRequired");
  return activeUser;
}
function scoped(key: string, userId: string) {
  if (!userId) throw new Error("signInRequired");
  return key + ":" + userId;
}
function currentGeneration(stored?: unknown) {
  return typeof stored === "number" && Number.isSafeInteger(stored)
    ? stored
    : 0;
}
const db = () =>
  (connection ??= openDB("gradeviewer-hosted", 1, {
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
export async function load(userId = currentUser()): Promise<SavedState> {
  const tx = (await db()).transaction("state");
  const [rawSaved, storedMetadata]: [
    SavedState | undefined,
    SavedState["metadata"] | undefined,
  ] = await Promise.all([
    tx.store.get(scoped("active", userId)),
    tx.store.get(scoped(metadataKey, userId)),
  ]);
  await tx.done;
  const base = rawSaved ?? emptyState();
  const metadata = storedMetadata ?? base.metadata;
  return restoreCourseList(
    metadata !== undefined ? { ...base, metadata } : base,
  );
}
export async function loadActive(userId = currentUser()): Promise<SavedState> {
  const s: SavedState | undefined = await (
    await db()
  ).get("state", scoped("active", userId));
  return restoreCourseList(s ?? emptyState());
}
export async function loadMetadata(
  userId = currentUser(),
): Promise<SavedState["metadata"]> {
  const tx = (await db()).transaction("state");
  const stored: SavedState["metadata"] | undefined = await tx.store.get(
    scoped(metadataKey, userId),
  );
  if (stored !== undefined) {
    await tx.done;
    return stored;
  }
  const active: SavedState | undefined = await tx.store.get(
    scoped("active", userId),
  );
  await tx.done;
  return active?.metadata;
}
export async function generation(userId = currentUser()): Promise<number> {
  return currentGeneration(
    await (await db()).get("state", scoped("generation", userId)),
  );
}
export async function workspace(userId?: string): Promise<WorkspaceData> {
  const tx = (await db()).transaction("state");
  userId ??= await tx.store.get("last-user");
  if (!userId) {
    await tx.done;
    return {
      userId,
      saved: emptyState(),
      receipt: undefined,
      cachedUntil: undefined,
      generation: 0,
    };
  }
  const [saved, rawReceipt, stored] = await Promise.all([
    tx.store.get(scoped("active", userId)),
    tx.store.get(scoped("access", userId)),
    tx.store.get(scoped("generation", userId)),
  ]);
  await tx.done;
  const receipt: BrowserAccess | undefined = rawReceipt;
  return {
    userId,
    saved: restoreCourseList(saved ?? emptyState()),
    receipt,
    cachedUntil:
      receipt?.userId === userId && !receipt.locked
        ? receipt.expires
        : undefined,
    generation: currentGeneration(stored),
  };
}
export async function refreshContext(
  userId = currentUser(),
): Promise<RefreshContextData> {
  const tx = (await db()).transaction("state");
  const [
    rawSaved,
    rawReceipt,
    stored,
    revision,
    rawPending,
    rawRetry,
    storedIndex,
    importedAccount,
  ] = await Promise.all([
    tx.store.get(scoped("active", userId)) as Promise<SavedState | undefined>,
    tx.store.get(scoped("access", userId)) as Promise<
      BrowserAccess | undefined
    >,
    tx.store.get(scoped("generation", userId)),
    tx.store.get(scoped("workspace-revision", userId)),
    tx.store.get(scoped("pending", userId)) as Promise<Pending | undefined>,
    tx.store.get(scoped("refresh-retry", userId)) as Promise<
      RefreshRetry | undefined
    >,
    tx.store.get(scoped(metadataIndexKey, userId)) as Promise<
      MetadataSummary | undefined
    >,
    tx.store.get(scoped(importedAccountKey, userId)) as Promise<
      string | undefined
    >,
  ]);
  let resolvedPending: Pending | undefined;
  if (rawPending) {
    let pendingMeta = rawPending.state.metadata;
    if (pendingMeta === undefined) {
      pendingMeta = rawPending.metadataUnchanged
        ? ((await tx.store.get(scoped(metadataKey, userId))) ??
          rawSaved?.metadata)
        : await tx.store.get(scoped(pendingMetadataKey, userId));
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
  const saved = restoreCourseList(base);
  return {
    userId,
    saved,
    receipt: rawReceipt,
    cachedUntil:
      rawReceipt?.userId === userId && !rawReceipt.locked
        ? rawReceipt.expires
        : undefined,
    generation: currentGeneration(stored),
    workspaceRevision: currentGeneration(revision),
    pending: resolvedPending,
    refreshRetry: rawRetry,
    metadataSummary,
    importedAccount,
  };
}
export async function recordWorkspaceRevision(
  userId: string,
  revision: number,
  expectedGeneration: number,
  merge: (state: SavedState) => SavedState | undefined,
) {
  const tx = (await db()).transaction("state", "readwrite");
  const key = scoped("workspace-revision", userId);
  const [stored, access, active, previous] = await Promise.all([
    tx.store.get(scoped("generation", userId)),
    tx.store.get(scoped("access", userId)),
    tx.store.get(scoped("active", userId)),
    tx.store.get(key),
  ]);
  let saved: SavedState | undefined;
  if (
    currentGeneration(stored) === expectedGeneration &&
    !access?.locked &&
    (!access || access.userId === userId) &&
    revision > currentGeneration(previous)
  ) {
    const current = restoreCourseList(active ?? emptyState());
    const next = merge(current);
    if (next && (!access?.account || access.account === next.account)) {
      saved =
        next === current
          ? current
          : await writeSnapshot(userId, tx.store, next, active);
      await tx.store.put(revision, key);
    }
  }
  await tx.done;
  return saved;
}

export async function save(
  s: SavedState,
  options?: {
    clearVisibility?: boolean;
    expectedGeneration?: number;
    importedAccount?: string;
    clearPending?: boolean;
  },
  userId = currentUser(),
) {
  let saved: SavedState | undefined;
  try {
    const expected = options?.expectedGeneration ?? (await generation(userId));
    const d = await db();
    const tx = d.transaction("state", "readwrite");
    const [stored, access, current] = await Promise.all([
      tx.store.get(scoped("generation", userId)),
      tx.store.get(scoped("access", userId)),
      tx.store.get(scoped("active", userId)),
    ]);
    if (currentGeneration(stored) === expected && !access?.locked) {
      saved = await writeSnapshot(
        userId,
        tx.store,
        s,
        options?.clearVisibility ? undefined : current,
        { writeMetadata: true },
      );
      const extras: Promise<unknown>[] = [];
      if (!s.account && options?.importedAccount)
        extras.push(
          tx.store.put(
            options.importedAccount,
            scoped(importedAccountKey, userId),
          ),
        );
      else if (!s.account && options && "importedAccount" in options)
        extras.push(tx.store.delete(scoped(importedAccountKey, userId)));
      if (options?.clearPending) {
        extras.push(
          tx.store.delete(scoped("pending", userId)),
          tx.store.delete(scoped(pendingMetadataKey, userId)),
          tx.store.delete(scoped("refresh-retry", userId)),
        );
      }
      if (extras.length) await Promise.all(extras);
    }
    await tx.done;
  } catch {
    throw new Error("storageFailed");
  }
  if (!saved) throw new Error("accountChanged");
  return saved;
}
async function writeSnapshot(
  userId: string,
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
  const writes: Promise<unknown>[] = [
    store.put(lean, scoped("active", userId)),
  ];
  if (next.account) writes.push(store.delete(scoped(importedAccountKey, userId)));
  if (options?.writeMetadata) {
    const skipMetaWrite =
      options.metadataUnchanged &&
      metadata !== undefined &&
      options.hasSplitIndex &&
      current?.metadata === undefined;
    if (!skipMetaWrite) {
      if (metadata !== undefined) {
        writes.push(store.put(metadata, scoped(metadataKey, userId)));
        writes.push(
          store.put(
            buildMetadataIndex(metadata),
            scoped(metadataIndexKey, userId),
          ),
        );
      } else {
        writes.push(store.delete(scoped(metadataKey, userId)));
        writes.push(store.delete(scoped(metadataIndexKey, userId)));
      }
    }
  } else if (current?.metadata !== undefined) {
    writes.push(store.put(current.metadata, scoped(metadataKey, userId)));
    writes.push(
      store.put(
        buildMetadataIndex(current.metadata),
        scoped(metadataIndexKey, userId),
      ),
    );
  }
  await Promise.all(writes);
  return next;
}

export async function update(
  account: string | undefined,
  mutate: (current: SavedState) => SavedState | undefined,
  expectedGeneration?: number,
  userId = currentUser(),
): Promise<SavedState | undefined> {
  const expected = expectedGeneration ?? (await generation(userId));
  const tx = (await db()).transaction("state", "readwrite");
  const [saved, access, storedGen]: [
    SavedState | undefined,
    BrowserAccess | undefined,
    unknown,
  ] = await Promise.all([
    tx.store.get(scoped("active", userId)),
    tx.store.get(scoped("access", userId)),
    tx.store.get(scoped("generation", userId)),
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
  const writes: Promise<unknown>[] = [
    tx.store.put(lean, scoped("active", userId)),
  ];
  if (saved?.metadata !== undefined && legacyMeta !== undefined) {
    writes.push(tx.store.put(legacyMeta, scoped(metadataKey, userId)));
    writes.push(
      tx.store.put(
        buildMetadataIndex(legacyMeta),
        scoped(metadataIndexKey, userId),
      ),
    );
  }
  await Promise.all(writes);
  await tx.done;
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
    !current.archivedSchoology?.some((c) => c.fields.user_id !== student) &&
    !current.courses.some(
      (c) => isSchoology(c) && c.fields.user_id && c.fields.user_id !== student,
    )
  )
    return current;
  return {
    ...current,
    archivedSchoology: undefined,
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
    fetched?: number;
    selected?: string[];
  },
  userId = currentUser(),
): Promise<SavedState | undefined> {
  const tx = (await db()).transaction("state", "readwrite");
  const snapshotKey = provider + "-snapshot";
  const [saved, access, storedGen, last]: [
    SavedState | undefined,
    BrowserAccess | undefined,
    unknown,
    { account: string; providerAccount?: string; fetched: number } | undefined,
  ] = await Promise.all([
    tx.store.get(scoped("active", userId)),
    tx.store.get(scoped("access", userId)),
    tx.store.get(scoped("generation", userId)),
    tx.store.get(scoped(snapshotKey, userId)),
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
  const { fetched, providerAccount } = options;
  if (
    fetched !== undefined &&
    ((last?.account === account &&
      last.providerAccount === providerAccount &&
      last.fetched > fetched) ||
      existing.some((course) => course.fetched > fetched))
  ) {
    await tx.done;
    return current;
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
  const updated = await writeSnapshot(userId, tx.store, next, saved, {
    writeMetadata: false,
  });
  if (fetched !== undefined)
    await tx.store.put(
      { account, providerAccount, fetched },
      scoped(snapshotKey, userId),
    );
  else if (last) await tx.store.delete(scoped(snapshotKey, userId));
  await tx.done;
  return updated;
}

export async function mergeVisibility(
  account: string,
  remote: SchoologyVisibility,
  expectedSource?: string,
  userId = currentUser(),
) {
  const tx = (await db()).transaction("state", "readwrite");
  const [saved, access]: [SavedState | undefined, BrowserAccess | undefined] =
    await Promise.all([
      tx.store.get(scoped("active", userId)),
      tx.store.get(scoped("access", userId)),
    ]);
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
    const writes: Promise<unknown>[] = [
      tx.store.put(lean, scoped("active", userId)),
    ];
    if (saved.metadata !== undefined) {
      writes.push(tx.store.put(saved.metadata, scoped(metadataKey, userId)));
      writes.push(
        tx.store.put(
          buildMetadataIndex(saved.metadata),
          scoped(metadataIndexKey, userId),
        ),
      );
    }
    await Promise.all(writes);
  }
  await tx.done;
  return restoreCourseList(next);
}
export async function prepare(p: Pending, userId = currentUser()) {
  try {
    const tx = (await db()).transaction("state", "readwrite");
    const [access, storedGen, storedIndex]: [
      BrowserAccess | undefined,
      unknown,
      MetadataSummary | undefined,
    ] = await Promise.all([
      tx.store.get(scoped("access", userId)),
      tx.store.get(scoped("generation", userId)),
      p.metadataUnchanged
        ? tx.store.get(scoped(metadataIndexKey, userId))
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
      const writes: Promise<unknown>[] = [
        tx.store.put(pendingValue, scoped("pending", userId)),
      ];
      if (!skipPendingMeta && metadata !== undefined)
        writes.push(tx.store.put(metadata, scoped(pendingMetadataKey, userId)));
      else writes.push(tx.store.delete(scoped(pendingMetadataKey, userId)));
      await Promise.all(writes);
    }
    await tx.done;
    if (allowed) return;
  } catch {
    throw new Error("storageFailed");
  }
  throw new Error("accountChanged");
}
export async function pending(
  userId = currentUser(),
): Promise<Pending | undefined> {
  const tx = (await db()).transaction("state");
  const p: Pending | undefined = await tx.store.get(scoped("pending", userId));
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
        tx.store.get(scoped(metadataKey, userId)),
        tx.store.get(scoped("active", userId)),
      ]);
      metadata = storedMeta ?? active?.metadata;
    } else {
      metadata = await tx.store.get(scoped(pendingMetadataKey, userId));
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
export async function activate(
  s: SavedState,
  options?: ActivationOptions,
  userId = currentUser(),
) {
  let activated: SavedState | undefined;
  try {
    const startingGeneration =
      options?.expectedGeneration ?? (await generation(userId));
    const d = await db(),
      tx = d.transaction("state", "readwrite");
    const [current, access, storedGen, prepared, storedIndex]: [
      SavedState | undefined,
      BrowserAccess | undefined,
      unknown,
      Pending | undefined,
      MetadataSummary | undefined,
    ] = await Promise.all([
      tx.store.get(scoped("active", userId)),
      tx.store.get(scoped("access", userId)),
      tx.store.get(scoped("generation", userId)),
      tx.store.get(scoped("pending", userId)),
      options?.metadataUnchanged
        ? tx.store.get(scoped(metadataIndexKey, userId))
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
        const courses = new Map(
          [
            ...(local.archivedSchoology ?? []),
            ...local.courses.filter(isSchoology),
          ].map((c) => [c.id, c]),
        );
        const incoming = new Set(
          s.courses.filter(isSchoology).map((c) => c.id),
        );
        const archivedSchoology = [...courses.values()].flatMap((c) => {
          if (
            !student ||
            (c.fields.user_id && c.fields.user_id !== student) ||
            incoming.has(c.id)
          )
            return [];
          return c.fields.user_id === student
            ? [c]
            : [{ ...c, fields: { ...c.fields, user_id: student } }];
        });
        const scenarios = { ...local.scenarios };
        next = {
          ...s,
          archivedSchoology: archivedSchoology.length
            ? archivedSchoology
            : undefined,
          courses: [
            ...s.courses.filter(isSchoology).map((c) => {
              const old = courses.get(c.id);
              if (!old) return c;
              const aliases = aliasRemap(old, c);
              if (!aliases.size)
                return { ...c, order: old.order, removed: old.removed };
              const remapIDs = (ids: string[]) => [
                ...new Set(ids.map((id) => aliases.get(id) ?? id)),
              ];
              const scenario = scenarios[c.id];
              if (scenario)
                scenarios[c.id] = {
                  ...scenario,
                  scores: remapScores(scenario.scores, aliases),
                  ...(scenario.possiblePoints && {
                    possiblePoints: remapScores(
                      scenario.possiblePoints,
                      aliases,
                    ),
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
      activated = await writeSnapshot(userId, tx.store, next, preserve, {
        writeMetadata: true,
        metadataUnchanged: options?.metadataUnchanged,
        hasSplitIndex: storedIndex !== undefined,
      });
    }
    if (ownPending)
      await Promise.all([
        tx.store.delete(scoped("pending", userId)),
        tx.store.delete(scoped(pendingMetadataKey, userId)),
      ]);
    await tx.done;
  } catch {
    throw new Error("storageFailed");
  }
  if (!activated) throw new Error("accountChanged");
  return restoreCourseList(activated);
}
export async function cancel(scan?: string, userId = currentUser()) {
  const tx = (await db()).transaction("state", "readwrite");
  const prepared: Pending | undefined = await tx.store.get(
    scoped("pending", userId),
  );
  if (scan === undefined || prepared?.scan === scan)
    await Promise.all([
      tx.store.delete(scoped("pending", userId)),
      tx.store.delete(scoped(pendingMetadataKey, userId)),
    ]);
  await tx.done;
}
export async function clear(resetId?: string, userId = currentUser()) {
  const tx = (await db()).transaction("state", "readwrite");
  if (resetId && (await tx.store.get(scoped("reset", userId))) === resetId) {
    await tx.done;
    return false;
  }
  const storedGen = await tx.store.get(scoped("generation", userId));
  const keys = [
    "active",
    "workspace-revision",
    metadataKey,
    metadataIndexKey,
    "pending",
    pendingMetadataKey,
    "refresh-retry",
    "access",
    "campus-snapshot",
    "carmen-snapshot",
    importedAccountKey,
  ];
  if ((await tx.store.get("last-user")) === userId)
    await tx.store.delete("last-user");
  const next = currentGeneration(storedGen) + 1;
  await Promise.all([
    ...keys.map((key) => tx.store.delete(scoped(key, userId))),
    tx.store.put(next, scoped("generation", userId)),
    resetId ? tx.store.put(resetId, scoped("reset", userId)) : undefined,
  ]);
  await tx.done;

  return true;
}

export async function refreshRetry(
  userId = currentUser(),
): Promise<RefreshRetry | undefined> {
  return (await db()).get("state", scoped("refresh-retry", userId));
}
export function planRetry(
  account: string,
  retryAfter: number,
  expectedGeneration?: undefined,
  userId?: string,
): Promise<RefreshRetry>;
export function planRetry(
  account: string,
  retryAfter: number,
  expectedGeneration: number,
  userId?: string,
): Promise<RefreshRetry | undefined>;
export async function planRetry(
  account: string,
  retryAfter: number,
  expectedGeneration?: number,
  userId = currentUser(),
) {
  const tx = (await db()).transaction("state", "readwrite");
  const [storedGen, access, currentRetry] = await Promise.all([
    expectedGeneration !== undefined
      ? tx.store.get(scoped("generation", userId))
      : Promise.resolve(undefined),
    expectedGeneration !== undefined
      ? tx.store.get(scoped("access", userId))
      : Promise.resolve(undefined),
    tx.store.get(scoped("refresh-retry", userId)) as Promise<
      RefreshRetry | undefined
    >,
  ]);
  if (
    expectedGeneration !== undefined &&
    (currentGeneration(storedGen) !== expectedGeneration || access?.locked)
  ) {
    await tx.done;
    return;
  }
  const next = planRefreshRetry(currentRetry, account, retryAfter);
  await tx.store.put(next, scoped("refresh-retry", userId));
  await tx.done;
  return next;
}
export async function claimRetry(
  account: string,
  now = Date.now(),
  options?: { eligible: () => boolean; generation: number; due: number },
  userId = currentUser(),
) {
  const tx = (await db()).transaction("state", "readwrite");
  const [retry, access, saved, storedGen]: [
    RefreshRetry | undefined,
    BrowserAccess | undefined,
    SavedState | undefined,
    unknown,
  ] = await Promise.all([
    tx.store.get(scoped("refresh-retry", userId)),
    tx.store.get(scoped("access", userId)),
    tx.store.get(scoped("active", userId)),
    tx.store.get(scoped("generation", userId)),
  ]);
  const gen = currentGeneration(storedGen);
  const allowed =
    retry?.account === account &&
    retry.phase === "waiting" &&
    retry.due <= now &&
    access?.userId === userId &&
    validReceipt(access, account, now) &&
    saved?.account === account &&
    saved.primaryLms !== "carmen" &&
    (!options ||
      (options.generation === gen &&
        options.due === retry.due &&
        options.eligible()));
  if (allowed)
    await tx.store.put(
      { ...retry, phase: "attempted" },
      scoped("refresh-retry", userId),
    );
  await tx.done;
  return allowed;
}
export async function finishRetry(
  account: string,
  succeeded: boolean,
  expectedGeneration?: number,
  userId = currentUser(),
) {
  const tx = (await db()).transaction("state", "readwrite");
  const [retry, storedGen]: [RefreshRetry | undefined, unknown] =
    await Promise.all([
      tx.store.get(scoped("refresh-retry", userId)),
      expectedGeneration !== undefined
        ? tx.store.get(scoped("generation", userId))
        : Promise.resolve(undefined),
    ]);
  if (
    retry?.account === account &&
    (expectedGeneration === undefined ||
      currentGeneration(storedGen) === expectedGeneration)
  ) {
    if (succeeded) await tx.store.delete(scoped("refresh-retry", userId));
    else
      await tx.store.put(
        { ...retry, phase: "failed" },
        scoped("refresh-retry", userId),
      );
  }
  await tx.done;
}
export async function releaseRetry(
  account: string,
  due: number,
  expectedGeneration: number,
  userId = currentUser(),
) {
  const tx = (await db()).transaction("state", "readwrite");
  const [retry, storedGen]: [RefreshRetry | undefined, unknown] =
    await Promise.all([
      tx.store.get(scoped("refresh-retry", userId)),
      tx.store.get(scoped("generation", userId)),
    ]);
  const gen = currentGeneration(storedGen);
  if (
    gen === expectedGeneration &&
    retry?.account === account &&
    retry.due === due &&
    retry.phase === "attempted"
  )
    await tx.store.put(
      { ...retry, phase: "waiting" },
      scoped("refresh-retry", userId),
    );
  await tx.done;
}

export interface BrowserAccess {
  userId: string;
  user?: HostedUser;
  locked: boolean;
  account?: string;
  expires?: number;
}
function validExpiry(expires: number | undefined, now = Date.now()) {
  return (
    expires !== undefined && Number.isSafeInteger(expires) && expires > now
  );
}
function validReceipt(
  receipt: BrowserAccess | undefined,
  account: string | undefined,
  now: number,
) {
  return (
    receipt?.locked === false &&
    receipt.account === account &&
    validExpiry(receipt.expires, now)
  );
}
export async function access(
  userId = currentUser(),
): Promise<BrowserAccess | undefined> {
  return (await db()).get("state", scoped("access", userId));
}
export async function confirmAccess(
  account: string | undefined,
  expires: number | undefined,
  expectedGeneration: number,
  eligible: () => boolean,
  requireSavedAccount = true,
  selected?: string[],
  userId = currentUser(),
  user?: HostedUser,
) {
  if (user && user.id !== userId) return undefined;
  const ro = (await db()).transaction("state");
  const [roReceipt, roStored, roSaved]: [
    BrowserAccess | undefined,
    unknown,
    SavedState | undefined,
  ] = await Promise.all([
    ro.store.get(scoped("access", userId)),
    ro.store.get(scoped("generation", userId)),
    ro.store.get(scoped("active", userId)),
  ]);
  await ro.done;
  const roConfirmed =
    currentGeneration(roStored) === expectedGeneration &&
    (!roReceipt || roReceipt.userId === userId) &&
    !roReceipt?.locked &&
    (!roReceipt?.account || roReceipt.account === account) &&
    (!requireSavedAccount || (!!account && roSaved?.account === account)) &&
    (expires === undefined || validExpiry(expires)) &&
    eligible();
  if (!roConfirmed || !eligible()) return undefined;
  const hasImportedOnly =
    !account && !!roSaved && !roSaved.account && hasSavedGrades(roSaved);
  const needsAccessWrite =
    (!!account || hasImportedOnly) &&
    !!expires &&
    (roReceipt?.userId !== userId ||
      JSON.stringify(user) !== JSON.stringify(roReceipt.user) ||
      roReceipt.locked !== false ||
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
  const tx = (await db()).transaction("state", "readwrite");
  const [receipt, stored, saved]: [
    BrowserAccess | undefined,
    unknown,
    SavedState | undefined,
  ] = await Promise.all([
    tx.store.get(scoped("access", userId)),
    tx.store.get(scoped("generation", userId)),
    tx.store.get(scoped("active", userId)),
  ]);
  const confirmed =
    currentGeneration(stored) === expectedGeneration &&
    (!receipt || receipt.userId === userId) &&
    !receipt?.locked &&
    (!receipt?.account || receipt.account === account) &&
    (!requireSavedAccount || (!!account && saved?.account === account)) &&
    (expires === undefined || validExpiry(expires)) &&
    eligible();
  const writes: Promise<unknown>[] = [];
  const allowImportedReceipt =
    !account && !!saved && !saved.account && hasSavedGrades(saved);
  if (
    confirmed &&
    (account || allowImportedReceipt) &&
    expires &&
    (receipt?.userId !== userId ||
      JSON.stringify(user) !== JSON.stringify(receipt.user) ||
      receipt.locked !== false ||
      receipt.account !== account ||
      receipt.expires !== expires)
  )
    writes.push(
      tx.store.put(
        {
          userId,
          user,
          locked: false,
          ...(account ? { account } : {}),
          expires,
        },
        scoped("access", userId),
      ),
      tx.store.put(userId, "last-user"),
    );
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
    writes.push(tx.store.put(lean, scoped("active", userId)));
    if (saved?.metadata !== undefined) {
      writes.push(tx.store.put(saved.metadata, scoped(metadataKey, userId)));
      writes.push(
        tx.store.put(
          buildMetadataIndex(saved.metadata),
          scoped(metadataIndexKey, userId),
        ),
      );
    }
  }
  if (writes.length) await Promise.all(writes);
  await tx.done;
  return confirmed && eligible() ? restoreCourseList(next) : undefined;
}
export async function revokeAccess(
  expected: BrowserAccess | undefined,
  expectedGeneration: number,
  eligible: () => boolean,
  userId = currentUser(),
) {
  const tx = (await db()).transaction("state", "readwrite");
  const [receipt, stored] = await Promise.all([
    tx.store.get(scoped("access", userId)),
    tx.store.get(scoped("generation", userId)),
  ]);
  const revoked =
    currentGeneration(stored) === expectedGeneration &&
    receipt?.userId === expected?.userId &&
    receipt?.locked === expected?.locked &&
    receipt?.account === expected?.account &&
    receipt?.expires === expected?.expires &&
    eligible();
  if (revoked) {
    await tx.store.put({ userId, locked: true }, scoped("access", userId));
    await tx.store.put(expectedGeneration + 1, scoped("generation", userId));
    if ((await tx.store.get("last-user")) === userId)
      await tx.store.delete("last-user");
  }
  await tx.done;
  return revoked && eligible();
}
export async function lock(userId = currentUser()) {
  await changeLock(true, userId);
}
export async function unlock(userId = currentUser()) {
  await changeLock(false, userId);
}
async function changeLock(locked: boolean, userId: string) {
  const tx = (await db()).transaction("state", "readwrite");
  const previous = await tx.store.get("last-user");
  if (!locked && previous && previous !== userId) {
    const prior = scoped("generation", previous);
    await tx.store.put(currentGeneration(await tx.store.get(prior)) + 1, prior);
    await tx.store.put(
      { userId: previous, locked: true },
      scoped("access", previous),
    );
  }
  if (!locked) await tx.store.put(userId, "last-user");
  else if (previous === userId) await tx.store.delete("last-user");
  const next =
    currentGeneration(await tx.store.get(scoped("generation", userId))) + 1;
  await Promise.all([
    tx.store.put(next, scoped("generation", userId)),
    locked
      ? tx.store.put({ userId, locked }, scoped("access", userId))
      : tx.store.delete(scoped("access", userId)),
  ]);
  await tx.done;
}
export function canReadCache(
  state: SavedState,
  receipt?: BrowserAccess,
  now = Date.now(),
  userId = activeUser,
) {
  return (
    !!userId &&
    receipt?.userId === userId &&
    (!receipt.user || receipt.user.id === userId) &&
    hasSavedGrades(state) &&
    validReceipt(receipt, state.account, now)
  );
}
