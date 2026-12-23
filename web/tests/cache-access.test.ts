import "fake-indexeddb/auto";
import { openDB } from "idb";
import { afterEach, expect, it, vi } from "vitest";
import { syntheticCourses } from "./schoology-fixture";
import * as repository from "../src/repository";
import { workspaceCourses } from "../src/core/visibility";
import { physicalKey } from "../src/core/periods";
import { estimateGpa, gpaSemesters } from "../src/core/gpa";
import { synchronizeVisibility } from "../src/course-visibility";
import { emptyState, sameCourseScope } from "../src/core/model";
import { reconcile } from "../src/core/reconcile";
const state = {
  schema: 1 as const,
  account: "synthetic-owner",
  courses: syntheticCourses(),
  scenarios: {},
};
afterEach(async () => {
  await repository.clear();
  vi.unstubAllGlobals();
});
it("allows immediate local reads only for a matching, previously unlocked, unexpired browser", () => {
  const receipt = { locked: false, account: state.account, expires: 200 };
  expect(repository.canReadCache(state, receipt, 100)).toBe(true);
  expect(repository.canReadCache(state, receipt, 201)).toBe(false);
  expect(
    repository.canReadCache(state, { ...receipt, locked: true }, 100),
  ).toBe(false);
  expect(
    repository.canReadCache(state, { ...receipt, account: "other" }, 100),
  ).toBe(false);
  expect(repository.canReadCache(state, undefined, 100)).toBe(false);
});
it("rejects malformed receipts for both cached startup and retry claims", async () => {
  await repository.save(state);
  const retry = await repository.planRetry(state.account, 1);
  const db = await openDB("gradeviewer", 1);
  try {
    for (const receipt of [
      { account: state.account, expires: retry.due + 1 },
      { locked: false, account: state.account, expires: Infinity },
      { locked: false, account: state.account, expires: String(retry.due + 1) },
    ]) {
      await db.put("state", receipt, "access");
      const workspace = await repository.workspace();
      expect(repository.canReadCache(workspace.saved, workspace.receipt)).toBe(
        false,
      );
      expect(await repository.claimRetry(state.account, retry.due)).toBe(false);
    }
  } finally {
    db.close();
  }
});
it("does not persist unbounded session expiries", async () => {
  await repository.save(state);
  await repository.rememberAccess(state.account, Infinity);
  expect(await repository.access()).toBeUndefined();
  expect(
    await repository.confirmAccess(
      state.account,
      Infinity,
      await repository.generation(),
      () => true,
    ),
  ).toBeUndefined();
  expect(await repository.access()).toBeUndefined();
});
it("an explicit local lock survives stale in-flight verification and requires a new unlock", async () => {
  const expiry = Date.now() + 60_000;
  await repository.rememberAccess(state.account, expiry);
  expect(repository.canReadCache(state, await repository.access())).toBe(true);
  await repository.lock();
  await repository.rememberAccess(state.account, expiry);
  expect(repository.canReadCache(state, await repository.access())).toBe(false);
  await repository.unlock();
  expect(repository.canReadCache(state, await repository.access())).toBe(false);
  await repository.rememberAccess(state.account, expiry);
  expect(repository.canReadCache(state, await repository.access())).toBe(true);
});
it("confirms the saved account and current receipt before publishing, and ignores stale pre-unlock work", async () => {
  await repository.save(state);
  const generation = await repository.generation();
  const expires = Date.now() + 60_000;
  const current = () => true;
  await repository.lock();
  const locked = await repository.access();
  expect(await repository.generation()).toBe(generation + 1);
  expect(
    await repository.confirmAccess(
      state.account,
      expires,
      generation,
      current,
    ),
  ).toBeUndefined();
  await repository.unlock();
  const unlockedGeneration = await repository.generation();
  expect(unlockedGeneration).toBe(generation + 2);
  expect(
    await repository.confirmAccess(
      state.account,
      expires,
      generation,
      current,
    ),
  ).toBeUndefined();
  await expect(
    repository.save(state, { expectedGeneration: generation }),
  ).rejects.toThrow("accountChanged");
  expect(await repository.revokeAccess(locked, generation, current)).toBe(
    false,
  );
  expect(
    await repository.confirmAccess(
      "another-account",
      expires,
      unlockedGeneration,
      current,
    ),
  ).toBeUndefined();
  expect(
    await repository.confirmAccess(
      state.account,
      expires,
      unlockedGeneration,
      () => false,
    ),
  ).toBeUndefined();
  expect(await repository.access()).toBeUndefined();
  expect(
    await repository.confirmAccess(
      state.account,
      expires,
      unlockedGeneration,
      current,
    ),
  ).toEqual(state);
  expect((await repository.workspace()).cachedUntil).toBe(expires);
  await repository.lock();
  expect((await repository.workspace()).cachedUntil).toBeUndefined();
  expect(
    await repository.confirmAccess(
      state.account,
      expires,
      unlockedGeneration,
      current,
    ),
  ).toBeUndefined();
});

it("advances a schema-1 generation record atomically across connections and rejects stale writes after reconnect", async () => {
  const generation = await repository.generation();
  await repository.save(state);
  await repository.rememberAccess(state.account, Date.now() + 60_000);
  await repository.planRetry(state.account, 15);
  await repository.prepare({
    state,
    account: state.account,
    scan: "synthetic",
    generation,
  });
  const observer = await openDB("gradeviewer", 1);
  try {
    await observer.put("state", {}, "metadata");
    vi.resetModules();
    const peer = await import("../src/repository");
    await Promise.all([repository.clear(), peer.clear()]);
    expect(await observer.getAllKeys("state")).toEqual(["generation"]);
    expect(await observer.get("state", "generation")).toEqual({
      value: generation + 2,
    });
    expect(await peer.generation()).toBe(generation + 2);
    expect(await peer.load()).toEqual(emptyState());
    await peer.save(state);
    await expect(
      repository.save(
        { ...state, courses: [] },
        { expectedGeneration: generation },
      ),
    ).rejects.toThrow("accountChanged");
    expect(
      await repository.update(
        state.account,
        (saved) => ({ ...saved, courses: [] }),
        generation,
      ),
    ).toBeUndefined();
    expect(await peer.load()).toEqual(state);
  } finally {
    observer.close();
  }
});

it("merges score and drop operations on one scenario and skips a stale provider owner", async () => {
  const [owner] = state.courses;
  const id = owner.id;
  const initial = { scores: {}, ignored: [], added: [] };
  await repository.save({ ...state, scenarios: { [id]: initial } });
  await Promise.all([
    repository.update(state.account, (current) => {
      const scenario = current.scenarios[id];
      return {
        ...current,
        scenarios: {
          ...current.scenarios,
          [id]: {
            ...scenario,
            scores: { ...scenario.scores, quiz: 86 },
          },
        },
      };
    }),
    repository.update(state.account, (current) => {
      const scenario = current.scenarios[id];
      return {
        ...current,
        scenarios: {
          ...current.scenarios,
          [id]: {
            ...scenario,
            ignored: [...scenario.ignored, "synthetic-homework"],
          },
        },
      };
    }),
  ]);
  const edited = await repository.load();
  expect(edited.scenarios[id]).toEqual({
    scores: { quiz: 86 },
    ignored: ["synthetic-homework"],
    added: [],
  });
  const replacement = {
    ...owner,
    fields: { ...owner.fields, user_id: "different-student" },
  };
  await repository.save({
    ...edited,
    courses: [replacement, ...edited.courses.slice(1)],
  });
  expect(
    await repository.update(state.account, (current) =>
      current.courses.some((c) => sameCourseScope(c, owner))
        ? { ...current, scenarios: {} }
        : undefined,
    ),
  ).toBeUndefined();
  expect((await repository.load()).scenarios).toEqual(edited.scenarios);
});
it("removes legacy blank placeholders and restores hidden classes before cached startup or recovery", async () => {
  const previous = structuredClone(state);
  previous.courses[0].hidden = true;
  const placeholder = {
    ...structuredClone(previous.courses[0]),
    id: "schoology:blank:ungraded",
    fields: { section_id: "blank", metadata_only: "true" },
    grade: {},
    history: [],
    hidden: false,
  };
  previous.courses.push(placeholder);
  const edits = { scores: { synthetic: 95 }, added: [], ignored: [] };
  const saved = {
    ...previous,
    hiddenSchoology: [physicalKey(previous.courses[0])],
    scenarios: { [previous.courses[0].id]: edits },
    gpa: {
      weighting: "equal" as const,
      courses: { synthetic: { excluded: true } },
    },
  };
  await repository.save(saved);
  await repository.prepare({
    state: saved,
    account: saved.account,
    scan: "synthetic",
  });
  for (const restored of [
    await repository.load(),
    (await repository.pending())!.state,
  ]) {
    expect(restored.courses).toHaveLength(state.courses.length);
    expect(
      restored.courses.some(
        (c) => c.hidden || c.fields.metadata_only === "true",
      ),
    ).toBe(false);
    expect(restored.courses[0].grade).toEqual(previous.courses[0].grade);
    expect(restored.courses[0].history).toEqual(previous.courses[0].history);
    expect(restored.scenarios).toEqual(saved.scenarios);
    expect(restored.gpa).toEqual(saved.gpa);
    expect(restored.hiddenSchoology).toEqual(saved.hiddenSchoology);
  }
});
it("hides every Schoology scope locally while keeping IC, Carmen and same-title sections independent", () => {
  const course = state.courses.find((c) => c.term.name === "Semester 1")!;
  const campus = {
    ...course,
    id: "campus:replacement",
    fields: {
      ...course.fields,
      provider: "campus",
      physical_key: "campus:replacement",
    },
  };
  const unrelated = {
    ...course,
    id: "different-schoology-section",
    fields: { ...course.fields, physical_key: "different-schoology-section" },
  };
  const carmen = {
    ...course,
    id: "carmen:independent",
    fields: {
      ...course.fields,
      provider: "carmen",
      physical_key: "carmen:independent",
    },
  };
  const saved = {
    ...state,
    courses: [...state.courses, campus, unrelated, carmen],
    hiddenSchoology: [physicalKey(course)],
  };
  const before = structuredClone(saved);
  const visible = workspaceCourses(saved);
  expect(visible.filter((c) => physicalKey(c) === physicalKey(course))).toEqual(
    [],
  );
  expect(visible).toContain(campus);
  expect(visible).toContain(unrelated);
  expect(visible).not.toContain(carmen);
  const term = gpaSemesters(visible)[0];
  const gpa = estimateGpa(visible, term, { weighting: "equal", courses: {} });
  expect(
    gpa.rows.some((r) => JSON.parse(r.key)[1] === physicalKey(course)),
  ).toBe(false);
  expect(
    gpa.rows.some((r) => JSON.parse(r.key)[1] === physicalKey(campus)),
  ).toBe(true);
  expect(workspaceCourses({ ...saved, primaryLms: "carmen" })).toEqual([
    carmen,
  ]);
  expect(workspaceCourses({ ...saved, hiddenSchoology: [] })).toContain(course);
  expect(saved).toEqual(before);
});
it("merges only remote visibility into the latest local snapshot and ignores older revisions and stale student replies", async () => {
  const saved = {
    ...structuredClone(state),
    scenarios: { synthetic: { scores: { a: 17.25 }, added: [], ignored: [] } },
  };
  await repository.save(saved);
  const remote = {
    account: "student",
    scope: "original-connection",
    revision: 2,
    hidden: ["course-a"],
  };
  const merged = (await repository.mergeVisibility(state.account, remote))!;
  expect(merged.courses).toEqual(saved.courses);
  expect(merged.scenarios).toEqual(saved.scenarios);
  expect(
    (await repository.mergeVisibility(
      state.account,
      { ...remote, revision: 1, hidden: [] },
      "original-connection",
    ))!.hiddenSchoology,
  ).toEqual(["course-a"]);
  expect(
    await repository.mergeVisibility("other-owner", remote),
  ).toBeUndefined();
  expect(
    (
      await repository.save({
        ...saved,
        ...merged,
        schoologyVisibility: { ...merged.schoologyVisibility!, revision: 1 },
        hiddenSchoology: [],
      })
    ).hiddenSchoology,
  ).toEqual(["course-a"]);
  await repository.mergeVisibility(
    state.account,
    {
      account: "student",
      scope: "new-connection",
      revision: 1,
      hidden: [],
    },
    "original-connection",
  );
  expect(
    await repository.mergeVisibility(
      state.account,
      remote,
      "original-connection",
    ),
  ).toBeUndefined();
  expect((await repository.load()).hiddenSchoology).toEqual([]);
});
it("imports legacy browser choices once, accepts the server's protected restores and retains local data after failed or malformed sync", async () => {
  const saved = {
    ...structuredClone(state),
    hiddenSchoology: ["course-a", "course-b"],
    courses: state.courses.slice(0, 2).map((course, i) => ({
      ...course,
      fields: {
        ...course.fields,
        user_id: "student",
        physical_key: i ? "course-b" : "course-a",
      },
    })),
  };
  await repository.save(saved, { clearVisibility: true });
  const remote = {
    account: "student",
    scope: "original-connection",
    revision: 4,
    hidden: ["course-z"],
  };
  const status = {
    authenticated: true,
    connected: true,
    account: state.account,
    schoologyVisibility: remote,
  };
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    expect(JSON.parse(init.body as string)).toEqual({
      account: "student",
      scope: "original-connection",
      import: saved.hiddenSchoology,
    });
    return Response.json({
      ...remote,
      revision: 5,
      hidden: ["course-b", "course-z"],
    });
  });
  vi.stubGlobal("fetch", fetcher);
  const synced = await synchronizeVisibility(saved, status);
  expect(synced.hiddenSchoology).toEqual(["course-b", "course-z"]);
  expect(synced.courses).toEqual(saved.courses);
  await synchronizeVisibility(synced, status);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await expect(
    synchronizeVisibility(synced, {
      ...status,
      schoologyVisibility: { ...remote, hidden: null as any },
    }),
  ).rejects.toThrow("malformed");
  await repository.save(saved, { clearVisibility: true });
  fetcher.mockRejectedValueOnce(new Error("offline"));
  await expect(synchronizeVisibility(saved, status)).rejects.toThrow();
  expect(await repository.load()).toEqual(saved);
});

it("serializes local mutation deltas with visibility and blocks wrong-account or locked edits", async () => {
  const [course] = state.courses;
  const visibility = { account: "student", scope: "connection", revision: 1 };
  await repository.save({
    ...state,
    schoologyVisibility: visibility,
    hiddenSchoology: ["hidden"],
  });
  const first = repository.update(state.account, (current) => ({
    ...current,
    scenarios: {
      [course.id]: { scores: { synthetic: 93 }, added: [], ignored: [] },
    },
  }));
  const second = repository.update(state.account, (current) => ({
    ...current,
    primaryLms: "carmen",
  }));
  await first;
  const result = await second;
  expect(result).toMatchObject({
    scenarios: { [course.id]: { scores: { synthetic: 93 } } },
    primaryLms: "carmen",
    schoologyVisibility: visibility,
    hiddenSchoology: ["hidden"],
  });
  const mutate = vi.fn((current) => current);
  expect(await repository.update("other", mutate)).toBeUndefined();
  await repository.lock();
  expect(await repository.update(state.account, mutate)).toBeUndefined();
  expect(mutate).not.toHaveBeenCalled();
  expect(await repository.load()).toEqual(result);
});

it("migrates local assignment changes when Schoology retires a duplicate alias", async () => {
  const canonicalID = "101:a:123",
    legacyID = "101:123",
    canonicalOverrideID = "101:a:456",
    legacyOverrideID = "101:456",
    incompatibleID = "101:789";
  const base = state.courses.find(
    (course) => course.title === "AP Physics 1" && course.term.id === "p1",
  )!;
  const assignment = {
    ...base.assignments[0],
    id: canonicalID,
    score: { earned: 13, possible: 20, excused: false },
    fields: { matched_item: "123" },
  };
  const course = {
    ...base,
    id: "101",
    assignments: [
      assignment,
      { ...assignment, id: legacyID, fields: {} },
      {
        ...assignment,
        id: canonicalOverrideID,
        fields: { matched_item: "a:456" },
      },
      { ...assignment, id: legacyOverrideID, fields: { matched_item: "456" } },
      {
        ...assignment,
        id: incompatibleID,
        score: { ...assignment.score, possible: 30 },
        fields: {},
      },
    ],
    removed: [legacyID, canonicalID, incompatibleID],
  };
  await repository.save({
    ...state,
    courses: [course],
    scenarios: {
      [course.id]: {
        scores: {
          [legacyID]: 7,
          [legacyOverrideID]: 8,
          [canonicalOverrideID]: 9,
          [incompatibleID]: 6,
        },
        possiblePoints: {
          [legacyID]: 25,
          [legacyOverrideID]: 24,
          [canonicalOverrideID]: 23,
        },
        ignored: [legacyOverrideID, canonicalOverrideID],
        added: [],
      },
    },
  });
  const incoming = reconcile(
    [
      {
        ...course,
        assignments: [
          assignment,
          {
            ...assignment,
            id: canonicalOverrideID,
            fields: { matched_item: "a:456", matched_item_alias: "456" },
          },
          { ...assignment, id: "101:a:789", fields: { matched_item: "789" } },
        ],
      },
    ],
    [course],
  );
  const activated = await repository.activate(
    { ...state, courses: incoming },
    { provider: "schoology" },
  );
  expect(activated.courses[0].removed).toEqual([canonicalID, incompatibleID]);
  expect(activated.scenarios[course.id]).toEqual({
    scores: { [canonicalID]: 7, [canonicalOverrideID]: 9, [incompatibleID]: 6 },
    possiblePoints: { [canonicalID]: 25, [canonicalOverrideID]: 23 },
    ignored: [canonicalOverrideID],
    added: [],
  });
  expect(await repository.load()).toEqual(activated);
});

it("guards activation and portal merges after a clear and retains unrelated prepared scans", async () => {
  const generation = await repository.generation();
  await repository.prepare({
    state,
    account: state.account,
    scan: "old",
    generation,
  });
  await repository.clear();
  expect(await repository.generation()).toBe(generation + 1);
  await repository.prepare({ state, account: state.account, scan: "new" });
  await expect(
    repository.activate(state, { expectedGeneration: generation, scan: "old" }),
  ).rejects.toThrow("accountChanged");
  expect(await repository.pending()).toMatchObject({ scan: "new" });
  expect(
    await repository.mergeProvider(state.account, "campus", [], {
      connected: true,
      expectedGeneration: generation,
      fallbackBase: state,
    }),
  ).toBeUndefined();
  expect((await repository.load()).courses).toEqual([]);
});

it("disconnects only one portal partition and keeps the other providers' snapshots and settings", async () => {
  const [c] = state.courses;
  const campus = { ...c, id: "campus:course", fields: { provider: "campus" } };
  const carmen = { ...c, id: "carmen:course", fields: { provider: "carmen" } };
  const campusKey = JSON.stringify(["term", campus.id]),
    carmenKey = JSON.stringify(["term", carmen.id]);
  const scenario = { scores: { synthetic: 70 }, ignored: [], added: [] };
  const saved = {
    ...state,
    courses: [c, campus, carmen],
    scenarios: { [campus.id]: scenario, [carmen.id]: scenario },
    gpa: {
      weighting: "equal" as const,
      courses: {
        [campusKey]: { excluded: true },
        [carmenKey]: { excluded: true },
      },
    },
    carmenGpa: { weighting: "equal" as const, courses: {} },
  };
  await repository.save(saved);
  const options = {
    connected: false,
    expectedGeneration: await repository.generation(),
  };
  const next = await repository.mergeProvider(
    state.account,
    "carmen",
    [],
    options,
  );
  expect(next?.courses).toEqual(
    [c, campus].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)),
  );
  expect(next?.carmenGpa).toBeUndefined();
  expect(next?.scenarios).toEqual({ [campus.id]: scenario });
  expect(next?.gpa?.courses).toEqual({ [campusKey]: { excluded: true } });
  await repository.lock();
  expect(
    await repository.mergeProvider(state.account, "campus", [], options),
  ).toBeUndefined();
  expect(await repository.load()).toEqual(next);
});
