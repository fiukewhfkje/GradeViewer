import "fake-indexeddb/auto";
import { restoreBackup } from "../src/MigrationImport";

import { MEMBER_DEFAULT_FEATURES } from "../shared/contracts";
import { describe, it, expect, vi } from "vitest";
import * as repo from "../src/repository";
import { emptyState, type SavedState } from "../src/core/model";
import { beginRefresh, readSnapshot } from "../src/refresh";
import { createAppUpdater } from "../src/app-updates";
import { syntheticPayload } from "./schoology-fixture";
import {
  mergeSyncedState,
  pullWorkspace,
  pushWorkspace,
  stripForSync,
} from "../src/workspace-sync";
import {
  signedOutStatus,
  type SaveWorkspaceRequest,
  errorMessage,
  RequestError,
} from "../src/api";

function sample(id: string): SavedState {
  const account = "same-provider";
  return {
    ...emptyState(),
    account,
    courses: [
      {
        id,
        title: id,
        teacher: "Synthetic",
        term: { id, name: "Term" },
        grade: { percent: 85 },
        categories: [],
        assignments: [],
        method: "points",
        fetched: 1,
        fields: {},
        history: [
          { id, date: 1, grade: { percent: 75 }, provider: "schoology" },
        ],
        hidden: false,
        order: 0,
        removed: [],
      },
    ],
    scenarios: { [id]: { scores: { test: 90 }, ignored: [], added: [] } },
    schoologyVisibility: { account, scope: id, revision: 1 },
    hiddenSchoology: [id],
    metadata: {
      [id]: {
        account,
        fetched: 1,
        fingerprint: id,
        payload: { section: { id }, categories: [], items: [], periods: [] },
      },
    },
  };
}
async function verify(id: string) {
  const generation = await repo.generation(id);
  const saved = await repo.confirmAccess(
    "same-provider",
    Date.now() + 60000,
    generation,
    () => true,
    true,
    undefined,
    id,
  );
  expect(saved?.account).toBe("same-provider");
  return repo.workspace();
}
async function seed(id: string) {
  await repo.unlock(id);
  await repo.save(sample(id), undefined, id);
  return verify(id);
}
const readable = (data: repo.WorkspaceData) =>
  repo.canReadCache(data.saved, data.receipt, Date.now(), data.userId);
describe("hosted workspaces", () => {
  it("isolates grades, history, scenarios, visibility, metadata, prepared scans and retries even for identical provider accounts", async () => {
    const a = await seed("A");
    expect(readable(a)).toBe(true);
    await repo.prepare(
      {
        state: sample("A"),
        account: "same-provider",
        scan: "scan-A",
        generation: a.generation,
      },
      "A",
    );
    await repo.planRetry("same-provider", 60, a.generation, "A");
    await repo.unlock("B");
    const b = await repo.workspace();
    expect(b.userId).toBe("B");
    expect(b.saved).toEqual(emptyState());
    expect(readable(b)).toBe(false);
    expect(await repo.load("B")).toEqual(emptyState());
    expect(await repo.loadMetadata("B")).toBeUndefined();
    expect(await repo.refreshContext("B")).toMatchObject({
      pending: undefined,
      refreshRetry: undefined,
      metadataSummary: undefined,
    });
    expect(repo.canReadCache(a.saved, a.receipt, Date.now(), "B")).toBe(false);
    expect(readable(await repo.workspace("A"))).toBe(false);
    await expect(
      repo.save(sample("late"), { expectedGeneration: a.generation }, "A"),
    ).rejects.toThrow("accountChanged");
    expect(await repo.load("A")).toEqual(sample("A"));
  });
  it("locks cold startup until verification restores the same user's data", async () => {
    const before = await seed("returning");
    await repo.lock("returning");
    const cold = await repo.workspace();
    expect(cold.userId).toBeUndefined();
    expect(cold.saved).toEqual(emptyState());
    expect(readable(cold)).toBe(false);
    expect(readable(await repo.workspace("returning"))).toBe(false);
    await repo.unlock("returning");
    expect(readable(await repo.workspace())).toBe(false);
    expect(
      await repo.confirmAccess(
        "same-provider",
        Date.now() + 60000,
        before.generation,
        () => true,
        true,
        undefined,
        "returning",
      ),
    ).toBeUndefined();
    const after = await verify("returning");
    expect(readable(after)).toBe(true);
    expect(after.saved).toEqual(before.saved);
    expect(
      repo.canReadCache(
        after.saved,
        after.receipt,
        after.cachedUntil,
        "returning",
      ),
    ).toBe(false);
  });
  it("clears only the requested user and fences late writes across idempotent resets", async () => {
    const a = await seed("clear-A");
    const b = await seed("keep-B");
    expect(await repo.clear("reset", "clear-A")).toBe(true);
    expect(await repo.clear("reset", "clear-A")).toBe(false);
    expect(await repo.load("clear-A")).toEqual(emptyState());
    expect(await repo.access("clear-A")).toBeUndefined();
    await expect(
      repo.save(
        sample("stale"),
        { expectedGeneration: a.generation },
        "clear-A",
      ),
    ).rejects.toThrow("accountChanged");
    expect(await repo.workspace()).toEqual(b);
    expect(await repo.load("keep-B")).toEqual(sample("keep-B"));
    expect(readable(b)).toBe(true);
  });
});
it.each([
  ["signInRequired", "Sign in with your email to continue."],
  [
    "inviteRequired",
    "GradeViewer is invite-only. Ask the host to approve your email.",
  ],
  [
    "passwordSetupRequired",
    "Select Change and enter your email again to choose a password.",
  ],
  [
    "passwordAlreadySet",
    "A password is already set. Select Change and enter your email again to sign in.",
  ],
  [
    "ownerCannotReset",
    "Use the OWNER_PASSWORD_RESET Worker secret to reset the owner password.",
  ],
  ["userNotApproved", "Restore access before allowing a password reset."],
  ["invalidEmail", "Enter a valid email address."],
  [
    "invalidCode",
    "That verification code wasn’t accepted. Check the code and try again.",
  ],
  ["codeExpired", "That verification code expired. Request a new code."],
  ["codeRateLimited", "Wait a moment before requesting another code."],
  ["featureDisabled", "This feature isn’t enabled for your account."],
  ["adminRequired", "Admin access is required."],
  ["userLimitReached", "The invite list has reached its user limit."],
  ["userAlreadyExists", "That email is already on the invite list."],
  ["cannotModifySelf", "You can’t revoke or remove your own owner account."],
  [
    "portalBrowserBusy",
    "Another sign-in browser is active right now. Try again in a moment.",
  ],
  [
    "portalBrowserMonthlyLimit",
    "The shared monthly sign-in browser limit was reached. It resets on the 1st of the month.",
  ],
  [
    "emailDeliveryUnavailable",
    "Email sign-in delivery isn’t configured on this server yet.",
  ],
  [
    "serverConfigRequired",
    "This hosted deployment is missing required server configuration.",
  ],
])("explains %s", (code, message) =>
  expect(errorMessage(new RequestError(code))).toBe(message),
);

describe("hosted local migration", () => {
  function fixture(user: string) {
    const saved = sample("new");
    saved.gpa = {
      weighting: "equal",
      courses: { new: {}, "campus:x": {}, "carmen:x": {} },
    };
    const payload = {
      schema: 1 as const,
      exportedAt: 1,
      local: { saved, appearance: { theme: "dark" } },
      credentials: { schoology: { key: "alpha", secret: "test" } },
    };
    const options: Parameters<typeof restoreBackup>[1] = {
      features: { ...MEMBER_DEFAULT_FEATURES, campus: false },
      appearance: {
        theme: "system",
        dark: false,
        setTheme: vi.fn(),
        motion: "system",
        setMotion: vi.fn(),
        reducedMotion: false,
        gradeOrder: "percent",
        setGradeOrder: vi.fn(),
        courseDensity: "comfortable",
        setCourseDensity: vi.fn(),
        courseLayout: "grid",
        setCourseLayout: vi.fn(),
      },
      onImported: vi.fn(async (next?: SavedState) => {
        if (next) await repo.save(next, undefined, user);
      }),
    };
    return { options, payload };
  }

  it.each([409, 200])(
    "blocks local writes and appearance on Schoology conflict (%i)",
    async (status) => {
      const user = "conflict-" + status;
      await seed(user);
      const before = await repo.load(user);
      const { options, payload } = fixture(user);
      const error = "disconnectBeforeSwitchingAccounts";
      vi.stubGlobal("fetch", async () =>
        Response.json(
          status === 409
            ? { error }
            : { schoology: { status: "failed", error } },
          { status },
        ),
      );
      await expect(restoreBackup(payload, options)).rejects.toThrow(error);
      expect(options.onImported).not.toHaveBeenCalled();
      expect(options.appearance.setTheme).not.toHaveBeenCalled();
      expect(await repo.load(user)).toEqual(before);
    },
  );

  it.each([413, 503, 0])(
    "restores local grades, history, scenarios and appearance despite upload failure (%i)",
    async (status) => {
      const user = "offline-import-" + status;
      await seed(user);
      const { options, payload } = fixture(user);
      vi.stubGlobal("fetch", async () => {
        if (!status) throw new Error("offline");
        return Response.json({ error: "requestFailed" }, { status });
      });
      const rows = await restoreBackup(payload, options);
      expect(rows).toContainEqual({
        tone: "warn",
        text: expect.stringMatching(/Reconnect.*manually/),
      });
      expect(options.appearance.setTheme).toHaveBeenCalledWith("dark");
      const restored = await repo.load(user);
      expect(restored.courses).toEqual(payload.local.saved.courses);
      expect(restored.scenarios).toEqual(payload.local.saved.scenarios);
      expect(restored.account).toBeUndefined();
      expect(restored.gpa?.courses).toEqual({ new: {} });
    },
  );

  it("blocks mismatched Settings import when connected and preserves verified account when matching", async () => {
    const user = "settings-connected";
    await seed(user);
    const { options, payload } = fixture(user);
    const localOnly = { ...payload, credentials: undefined };
    await expect(
      restoreBackup(localOnly, { ...options, currentAccount: "other-student" }),
    ).rejects.toThrow("disconnectBeforeSwitchingAccounts");
    expect(options.onImported).not.toHaveBeenCalled();
    expect(options.appearance.setTheme).not.toHaveBeenCalled();

    await restoreBackup(localOnly, {
      ...options,
      currentAccount: "same-provider",
    });
    expect(options.onImported).toHaveBeenCalledTimes(1);
    expect((await repo.load(user)).account).toBe("same-provider");
  });

  it("stops import without modifying local data on 401 signInRequired", async () => {
    const user = "expired-session";
    await seed(user);
    const before = await repo.load(user);
    const { options, payload } = fixture(user);
    vi.stubGlobal("fetch", async () =>
      Response.json({ error: "signInRequired" }, { status: 401 }),
    );
    await expect(restoreBackup(payload, options)).rejects.toThrow(
      "signInRequired",
    );
    expect(options.onImported).not.toHaveBeenCalled();
    expect(options.appearance.setTheme).not.toHaveBeenCalled();
    expect(await repo.load(user)).toEqual(before);
  });

  it("allows offline cache access and records importedAccount for disconnected local-only backups", async () => {
    const user = "imported-only";
    await repo.unlock(user);
    const imported = { ...sample("imp"), account: undefined };
    const gen = await repo.generation(user);
    await repo.save(
      imported,
      { expectedGeneration: gen, importedAccount: "same-provider", clearPending: true },
      user,
    );
    expect((await repo.refreshContext(user)).importedAccount).toBe(
      "same-provider",
    );
    const confirmed = await repo.confirmAccess(
      undefined,
      Date.now() + 60000,
      gen,
      () => true,
      false,
      undefined,
      user,
    );
    expect(confirmed).toBeDefined();
    const ws = await repo.workspace(user);
    expect(readable(ws)).toBe(true);
    await repo.save({ ...imported, account: "same-provider" }, undefined, user);
    expect((await repo.refreshContext(user)).importedAccount).toBeUndefined();
  });
});

describe("workspace sync", () => {
  it("adopts a fresh workspace, strips metadata and rejects other accounts", () => {
    const remote = sample("remote");
    const local = emptyState();
    const adopted = mergeSyncedState(local, remote, true);
    expect(adopted).toEqual(stripForSync(remote));
    expect(stripForSync(remote)).not.toHaveProperty("metadata");
    expect(remote.metadata).toBeDefined();
    expect(
      mergeSyncedState(remote, { ...sample("other"), account: "other" }, true),
    ).toBe(remote);
    expect(
      mergeSyncedState(
        remote,
        { ...sample("other"), account: undefined },
        true,
      ),
    ).toBe(remote);
  });

  it("unions active and archived observations, titles and removals while respecting edit preference", () => {
    const local = sample("a"),
      remote = sample("a");
    const a = local.courses[0],
      b = remote.courses[0];
    a.assignments = [
      {
        id: "1",
        title: "Essay",
        score: { excused: false },
        fields: {},
        multiplier: 1,
        excluded: false,
      },
    ];
    b.assignments = [{ ...a.assignments[0], title: "Untitled Assignment" }];
    a.removed = ["1"];
    b.removed = ["2"];
    b.fetched = 3;
    a.history.push({ ...a.history[0], date: 3 });
    b.history.push(
      { ...b.history[0], date: 2 },
      { ...b.history[0], date: 3, grade: { percent: 80 } },
    );
    local.archivedSchoology = [{ ...a, id: "old" }];
    remote.archivedSchoology = [{ ...b, id: "old" }, b];
    remote.scenarios = {};
    local.gpa = { weighting: "equal", courses: {} };
    remote.gpa = { weighting: "credits", courses: {} };
    local.campusSelected = ["mine"];
    remote.campusSelected = ["other"];
    for (const preferRemote of [true, false]) {
      const merged = mergeSyncedState(local, remote, preferRemote);
      expect(merged.archivedSchoology?.map((c) => c.id)).toEqual(["old"]);
      for (const course of [...merged.courses, ...merged.archivedSchoology!]) {
        expect(course.history.map((h) => h.date)).toEqual([1, 2, 3, 3]);
        expect(course.assignments[0].title).toBe("Essay");
        expect(course.fetched).toBe(3);
        expect(course.removed.sort()).toEqual(["1", "2"]);
      }
      const preferred = preferRemote ? remote : local;
      expect(merged.scenarios).toEqual(preferred.scenarios);
      expect(merged.gpa).toEqual(preferred.gpa);
      expect(merged.metadata).toBe(local.metadata);
      expect(merged.campusSelected).toEqual(["mine"]);
    }
  });

  it("hydrates fresh grades and all preferences, then protects overrides and locked storage", async () => {
    const user = "new-device";
    await repo.unlock(user);
    const generation = await repo.generation(user);
    const appearance = {
      theme: "light",
      motion: "full",
      gradeOrder: "percent",
      courseDensity: "comfortable",
      courseLayout: "grid",
      dark: false,
      reducedMotion: false,
      setTheme: vi.fn(),
      setMotion: vi.fn(),
      setGradeOrder: vi.fn(),
      setCourseDensity: vi.fn(),
      setCourseLayout: vi.fn(),
    } as const;
    const remote = {
      revision: 1,
      saved: stripForSync(sample(user)),
      appearance: {
        theme: "dark",
        motion: "reduce",
        gradeOrder: "letter",
        courseDensity: "compact",
        courseLayout: "list",
      },
    } as const;
    const first = await pullWorkspace(
      user,
      remote.saved.account,
      emptyState(),
      0,
      1,
      generation,
      appearance,
      remote,
    );
    expect(first.changed).toBe(true);
    expect((await repo.load(user)).courses).toEqual(remote.saved.courses);
    expect(appearance.setTheme).toHaveBeenCalledWith("dark");
    expect(appearance.setMotion).toHaveBeenCalledWith("reduce");
    expect(appearance.setGradeOrder).toHaveBeenCalledWith("letter");
    expect(appearance.setCourseDensity).toHaveBeenCalledWith("compact");
    expect(appearance.setCourseLayout).toHaveBeenCalledWith("list");
    const pull = (revision: number) =>
      pullWorkspace(
        user,
        remote.saved.account,
        first.merged,
        revision - 1,
        revision,
        generation,
        appearance,
        { ...remote, revision },
      );
    expect((await pull(2)).changed).toBe(true);
    expect(appearance.setTheme).toHaveBeenCalledTimes(1);
    await repo.lock(user);
    expect((await pull(3)).changed).toBe(false);
    expect((await repo.refreshContext(user)).workspaceRevision).toBe(2);
    await repo.clear(undefined, user);
  });

  it("retries one conflict without uploading metadata and commits the revision with merged history", async () => {
    const user = "sync-conflict";
    const { generation } = await seed(user);
    const local = await repo.load(user);
    const remote = sample(user);
    remote.courses[0].history[0].date = 2;
    const requests: SaveWorkspaceRequest[] = [];
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      if (!init.body) return Response.json({ revision: 2, saved: remote });
      requests.push(JSON.parse(String(init.body)));
      return requests.length === 1
        ? Response.json({ error: "workspaceConflict" }, { status: 409 })
        : Response.json({ ok: true, revision: 3 });
    });
    try {
      const response = await pushWorkspace(user, local, 1, {}, generation);
      expect(response?.revision).toBe(3);
      expect(requests.map((r) => r.baseRevision)).toEqual([1, 2]);
      expect(requests.every((r) => !("metadata" in r.saved))).toBe(true);
      expect((await repo.load(user)).metadata).toEqual(local.metadata);
      expect((await repo.load(user)).courses[0].history).toHaveLength(2);
      expect((await repo.refreshContext(user)).workspaceRevision).toBe(3);
      await repo.clear(undefined, user);
      await repo.recordWorkspaceRevision(user, 4, generation, () => remote);
      expect((await repo.refreshContext(user)).workspaceRevision).toBe(0);
      expect((await repo.load(user)).courses).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("retains sign-in capabilities from refresh/start when hiding expired grades", async () => {
    const auth = { password: true, emailCode: false };
    const fetch = vi.fn(async () =>
      Response.json({
        status: { authenticated: false, connected: false, auth },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    try {
      const { status } = await beginRefresh(emptyState(), false, "active", 0);
      expect(signedOutStatus(status.auth)).toEqual({
        authenticated: false,
        connected: false,
        auth,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledWith(
        "/api/refresh/start",
        expect.anything(),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("optional Schoology title lookups", () => {
  it.each([false, true])(
    "batches folder levels and caps work (time expired: %s)",
    async (expired) => {
      const id = "title-test";
      repo.bindUser(id);
      await repo.clear(undefined, id);
      const fixture = syntheticPayload();
      const batches: string[][] = [];
      const single: string[] = [];
      const now = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now);
      const resources: Record<string, unknown> = {
        section: fixture.section,
        items: { assignment: [] },
        periods: { grading_period: fixture.periods },
        categories: { grading_category: fixture.categories },
        scales: { grading_scale: [] },
        assignment: {},
        assignmentList: { assignment: [] },
        folder: {
          "folder-item": Array.from({ length: 25 }, (_, i) => ({
            type: "folder",
            id: String(i + 1),
          })),
        },
      };
      vi.stubGlobal("navigator", {});
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        if (url.endsWith("/read-batch")) {
          const jobs: { resource: string; extra: string }[] = body.jobs;
          if (jobs[0].resource === "folder") {
            batches.push(jobs.map((job) => job.extra));
            if (expired) clock.mockReturnValue(now + 4001);
          }
          return Response.json({
            results: jobs.map((job) => ({
              ok: true,
              value: { data: resources[job.resource], next: false },
            })),
          });
        }
        if (url.endsWith("/read")) {
          single.push(body.resource);
          return Response.json({ data: resources[body.resource], next: false });
        }
        return Response.json({ ok: true });
      });
      try {
        const state = await readSnapshot(
          emptyState(),
          { authenticated: true, connected: true },
          undefined,
          false,
          {
            ok: true,
            value: {
              scan: "test",
              account: id,
              roots: {
                sections: { data: { section: [fixture.section] }, next: false },
                grades: {
                  ok: true,
                  value: { data: fixture.grades, next: false },
                },
              },
            },
          },
        );
        expect(state.courses.length).toBeGreaterThan(0);
        expect(batches.map((b) => b.length)).toEqual(expired ? [1] : [1, 15]);
        expect(single).not.toContain("folder");
        expect(
          state.courses.some((c) =>
            c.assignments.some((a) => a.fields.title_lookup_retry_after),
          ),
        ).toBe(true);
      } finally {
        clock.mockRestore();
        vi.unstubAllGlobals();
        await repo.clear(undefined, id);
      }
    },
  );

  it("auto-checks SW updates on resume/refresh and reloads safely once new SW controls an existing tab", async () => {
    const swListeners = new Map<string, Set<() => void>>();
    const docListeners = new Map<string, Set<() => void>>();
    const winListeners = new Map<string, Set<() => void>>();
    const postMessage = vi.fn();
    const update = vi.fn(async () => {});
    const reload = vi.fn();
    let clock = 100_000;
    let busy = false;
    let openDialog = false;
    let adminOpen = false;
    let activeTag = "BODY";
    const visibility: DocumentVisibilityState = "visible";
    const storageMap = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v);
      },
    } as unknown as Storage;
    const makeEmitter = (map: Map<string, Set<() => void>>) => ({
      addEventListener: (type: string, fn: () => void) => {
        let set = map.get(type);
        if (!set) map.set(type, (set = new Set()));
        set.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        map.get(type)?.delete(fn);
      },
    });
    const emit = (map: Map<string, Set<() => void>>, type: string) => {
      for (const fn of map.get(type) ?? []) fn();
    };

    const firstSw = {
      ...makeEmitter(swListeners),
      controller: null as { postMessage: typeof postMessage } | null,
      register: vi.fn(async () => ({ update }) as unknown as ServiceWorkerRegistration),
    } as unknown as ServiceWorkerContainer;
    const doc = {
      ...makeEmitter(docListeners),
      get visibilityState() {
        return visibility;
      },
      querySelector: (selector: string) =>
        openDialog || (adminOpen && selector.includes(".admin-screen"))
          ? ({} as Element)
          : null,
      get activeElement() {
        return { tagName: activeTag } as unknown as Element;
      },
    } as unknown as Document;
    const win = makeEmitter(winListeners) as unknown as Window;

    const first = createAppUpdater(
      {
        build: "build-1",
        serviceWorker: firstSw,
        document: doc,
        window: win,
        sessionStorage: fakeStorage,
        reload,
        now: () => clock,
      },
      () => busy,
    );
    await Promise.resolve();
    (firstSw as unknown as { controller: unknown }).controller = { postMessage };
    emit(swListeners, "controllerchange");
    expect(reload).not.toHaveBeenCalled();
    expect(first.isUpdateReady()).toBe(false);
    first.dispose();

    const secondSw = {
      ...makeEmitter(swListeners),
      controller: { postMessage },
      register: vi.fn(async () => ({ update }) as unknown as ServiceWorkerRegistration),
    } as unknown as ServiceWorkerContainer;
    const updater = createAppUpdater(
      {
        build: "build-1",
        serviceWorker: secondSw,
        document: doc,
        window: win,
        sessionStorage: fakeStorage,
        reload,
        now: () => clock,
      },
      () => busy,
    );
    await Promise.resolve();
    clock += 10_000;
    emit(docListeners, "visibilitychange");
    expect(update).toHaveBeenCalledTimes(0);
    updater.check(true);
    expect(update).toHaveBeenCalledTimes(1);
    clock += 31_000;
    emit(docListeners, "visibilitychange");
    expect(update).toHaveBeenCalledTimes(2);

    busy = true;
    emit(swListeners, "controllerchange");
    expect(updater.isUpdateReady()).toBe(true);
    expect(reload).not.toHaveBeenCalled();

    busy = false;
    adminOpen = true;
    expect(updater.applyPending()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    adminOpen = false;
    openDialog = true;
    expect(updater.applyPending()).toBe(false);
    openDialog = false;
    activeTag = "INPUT";
    expect(updater.applyPending()).toBe(false);

    activeTag = "BODY";
    expect(updater.applyPending()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    emit(swListeners, "controllerchange");
    expect(reload).toHaveBeenCalledTimes(1);
    updater.dispose();
  });

  it("refreshToLatest updates SW / clears stale caches once and respects offline + loop guards", async () => {
    const swListeners = new Map<string, Set<() => void>>();
    const docListeners = new Map<string, Set<() => void>>();
    const winListeners = new Map<string, Set<() => void>>();
    const deleted: string[] = [];
    let online = false;
    const reload = vi.fn();
    const storageMap = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v);
      },
    } as unknown as Storage;
    const makeEmitter = (map: Map<string, Set<() => void>>) => ({
      addEventListener: (type: string, fn: () => void) => {
        let set = map.get(type);
        if (!set) map.set(type, (set = new Set()));
        set.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        map.get(type)?.delete(fn);
      },
    });
    const sw = {
      ...makeEmitter(swListeners),
      controller: { postMessage: vi.fn() },
      register: vi.fn(
        async () =>
          ({
            update: vi.fn(async () => {}),
            installing: null,
            waiting: null,
          }) as unknown as ServiceWorkerRegistration,
      ),
    } as unknown as ServiceWorkerContainer;
    const doc = {
      ...makeEmitter(docListeners),
      visibilityState: "visible" as DocumentVisibilityState,
      querySelector: () => null,
      activeElement: { tagName: "BODY" },
    } as unknown as Document;
    const win = makeEmitter(winListeners) as unknown as Window;
    const fakeCaches = {
      keys: async () => ["gradeviewer-hosted-old", "unrelated-cache"],
      delete: async (k: string) => {
        deleted.push(k);
        return true;
      },
    } as unknown as CacheStorage;

    const updater = createAppUpdater(
      {
        build: "build-old",
        serviceWorker: sw,
        document: doc,
        window: win,
        caches: fakeCaches,
        navigator: {
          get onLine() {
            return online;
          },
        },
        sessionStorage: fakeStorage,
        reload,
      },
      () => false,
    );
    await Promise.resolve();

    // Offline -> refuses reload and keeps caches intact
    expect(await updater.refreshToLatest()).toBe(false);
    expect(deleted).toEqual([]);
    expect(reload).not.toHaveBeenCalled();

    // Online -> clears stale gradeviewer-* caches (not unrelated caches) and reloads once
    online = true;
    expect(await updater.refreshToLatest()).toBe(true);
    expect(deleted).toEqual(["gradeviewer-hosted-old"]);
    expect(reload).toHaveBeenCalledTimes(1);

    // Non-forced repeat on same build is blocked by loop guard; forced manual button still works
    expect(await updater.refreshToLatest()).toBe(false);
    expect(await updater.refreshToLatest(true)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
    updater.dispose();
  });
});
