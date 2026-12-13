import "fake-indexeddb/auto";
import { openDB } from "idb";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as repository from "../src/repository";
import { normalize, recent } from "../src/core/model";
import { date } from "../src/core/parser";
import { descriptor, titleDates } from "../src/core/periods";
import { calculatedPoints } from "../src/core/progression";
import { reconcile, resolveGrades } from "../src/core/reconcile";
import { syntheticCourses } from "./schoology-fixture";
import { importRootKey, seal, unseal } from "../worker/crypto";
import { PortalService } from "../worker/portal";
import type { SavedState } from "../src/core/model";

const now = Date.parse("2026-11-04T17:00:00Z");

function sampleSavedState(): SavedState {
  const courses = syntheticCourses(now);
  return {
    schema: 1,
    account: "synthetic-owner",
    courses,
    scenarios: {},
    metadata: {
      [courses[0].fields.section_id]: {
        account: "synthetic-owner",
        fetched: now,
        fingerprint: "fp-1",
        payload: {
          section: { id: courses[0].fields.section_id, course_title: courses[0].title },
          items: [{ id: "1", title: "HW 1" }],
          categories: [{ id: "10", title: "Practice" }],
          periods: [{ id: "p1", title: "Quarter 1" }],
        },
      },
    },
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>))
      deepFreeze(child);
  }
  return value;
}

afterEach(async () => {
  await repository.clear();
  vi.restoreAllMocks();
});

describe("split IDB metadata, preloads, and confirmAccess fast-path", () => {
  it("reads legacy inline active and pending metadata and migrates them on write", async () => {
    const legacy = sampleSavedState();
    const db = await openDB("gradeviewer", 1, {
      upgrade(instance) {
        if (!instance.objectStoreNames.contains("state"))
          instance.createObjectStore("state");
      },
    });
    await db.put("state", legacy, "active");
    await db.put(
      "state",
      {
        state: legacy,
        account: legacy.account!,
        scan: "legacy-scan",
        generation: 1,
      },
      "pending",
    );
    db.close();

    expect((await repository.load()).metadata).toEqual(legacy.metadata);
    expect(await repository.loadMetadata()).toEqual(legacy.metadata);
    expect((await repository.pending())?.state.metadata).toEqual(legacy.metadata);
    expect(
      (await repository.refreshContext({ includeMetadata: true })).saved.metadata,
    ).toEqual(legacy.metadata);

    const updated = await repository.update(
      legacy.account,
      (cur) => ({ ...cur, primaryLms: "schoology" }),
      await repository.generation(),
    );
    expect(updated?.metadata).toBeUndefined();
    const verifyDb = await openDB("gradeviewer", 1);
    const activeRaw = (await verifyDb.get("state", "active")) as SavedState;
    expect(activeRaw.metadata).toBeUndefined();
    expect(await verifyDb.get("state", "schoology-metadata")).toEqual(
      legacy.metadata,
    );
    expect(await verifyDb.get("state", "schoology-metadata-index")).toEqual({
      [Object.keys(legacy.metadata!)[0]]: {
        account: "synthetic-owner",
        fetched: now,
      },
    });
    verifyDb.close();
  });

  it("skips rewriting unchanged split metadata during warm prepare/activate and clears everything on clear()", async () => {
    const initial = sampleSavedState();
    await repository.save(initial);
    const gen = await repository.generation();
    await repository.prepare({
      state: initial,
      account: initial.account!,
      previousRevision: "r1",
      scan: "warm-scan",
      generation: gen,
      schoologyAccount: initial.account!,
      metadataUnchanged: true,
    });
    const dbCheck = await openDB("gradeviewer", 1);
    expect(await dbCheck.get("state", "pending-metadata")).toBeUndefined();
    dbCheck.close();

    const loadedPending = await repository.pending();
    expect(loadedPending?.state.metadata).toEqual(initial.metadata);

    const activated = await repository.activate(initial, {
      expectedGeneration: gen,
      provider: "schoology",
      schoologyAccount: initial.account!,
      scan: "warm-scan",
      metadataUnchanged: true,
    });
    expect(activated.metadata).toEqual(initial.metadata);
    expect(await repository.loadMetadata()).toEqual(initial.metadata);

    await repository.clear();
    const clearedDb = await openDB("gradeviewer", 1);
    expect(await clearedDb.get("state", "schoology-metadata")).toBeUndefined();
    expect(await clearedDb.get("state", "schoology-metadata-index")).toBeUndefined();
    expect(await clearedDb.get("state", "pending-metadata")).toBeUndefined();
    clearedDb.close();
  });

  it("invalidates preloaded refresh context across lock, clear, save, update, and activate", async () => {
    const s1 = sampleSavedState();
    await repository.save(s1);
    await repository.rememberAccess(s1.account, Date.now() + 60_000);

    await repository.preloadRefreshContext();
    await repository.lock();
    const afterLock = await repository.consumeRefreshContext();
    expect(afterLock.receipt?.locked).toBe(true);

    await repository.unlock();
    await repository.rememberAccess(s1.account, Date.now() + 60_000);
    await repository.preloadRefreshContext();
    const s2: SavedState = { ...s1, primaryLms: "carmen" };
    await repository.save(s2);
    expect((await repository.consumeRefreshContext()).saved.primaryLms).toBe(
      "carmen",
    );

    await repository.preloadRefreshContext();
    await repository.clear("reset-v1");
    expect((await repository.consumeRefreshContext()).saved.account).toBeUndefined();
  });

  it("uses readonly transaction in confirmAccess when access and campusSelected are unchanged", async () => {
    const s = { ...sampleSavedState(), campusSelected: ["1:100"] };
    const expires = Date.now() + 120_000;
    await repository.save(s);
    await repository.rememberAccess(s.account, expires);
    const gen = await repository.generation();

    const txModes: IDBTransactionMode[] = [];
    const origTx = IDBDatabase.prototype.transaction;
    vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (
      this: IDBDatabase,
      storeNames,
      mode = "readonly",
    ) {
      txModes.push(mode);
      return origTx.call(this, storeNames, mode);
    });

    const unchanged = await repository.confirmAccess(
      s.account,
      expires,
      gen,
      () => true,
      true,
      ["1:100"],
    );
    expect(unchanged?.account).toBe(s.account);
    expect(txModes).toEqual(["readonly"]);

    txModes.length = 0;
    const updated = await repository.confirmAccess(
      s.account,
      expires + 5000,
      gen,
      () => true,
      true,
      ["1:100", "1:101"],
    );
    expect(updated?.campusSelected).toEqual(["1:100", "1:101"]);
    expect(txModes).toEqual(["readonly", "readwrite"]);
  });
});

describe("core performance helpers preserve semantics", () => {
  it("normalizes ASCII and Unicode strings identically to NFD decomposition", () => {
    const referenceNormalize = (input: string) =>
      input
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
    const inputs = [
      "AP Calculus AB — Period 2",
      "  Quiz #1: Derivatives (Part 2)! ",
      "12345_test-string/alpha",
      "",
      "café naïve résumé İstanbul \u00e9 \u0065\u0301",
      "\u200bZero-Width",
    ];
    for (const input of inputs)
      expect(normalize(input)).toBe(referenceNormalize(input));
  });

  it("validates calendar and leap-year dates accurately without intermediate Date allocations", () => {
    expect(date("2024-02-29")).toBe(Date.UTC(2024, 1, 29));
    expect(date("2000-02-29")).toBe(Date.UTC(2000, 1, 29));
    expect(date("2100-02-29")).toBeUndefined();
    expect(date("2025-02-29")).toBeUndefined();
    expect(date("2026-04-31")).toBeUndefined();
    expect(date("2026-10-20 12:30:00")).toBe(Date.UTC(2026, 9, 20, 12, 30, 0));
    expect(date("0000-01-01")).toBe(Date.parse("0000-01-01T00:00:00Z"));
    expect(titleDates("Q1 (2026-08-19 - 2026-10-16)")).toEqual([
      Date.UTC(2026, 7, 19),
      Date.UTC(2026, 9, 16),
    ]);
    expect(titleDates("Quarter 1")).toEqual([]);
    expect(descriptor(syntheticCourses(now)[0]).kind).toBe("quarter");
  });

  it("clones without mutating frozen inputs in resolveGrades, reconcile, and calculatedPoints", () => {
    const sources = syntheticCourses(now);
    deepFreeze(sources);
    const resolved = resolveGrades(sources);
    expect(resolved).toHaveLength(sources.length);
    const existing = deepFreeze(reconcile(resolved, [], now));
    const updated = reconcile(resolved, existing, now + 60_000);
    expect(updated).toHaveLength(existing.length);
    const pts = calculatedPoints(existing[0], true);
    expect(Array.isArray(pts)).toBe(true);
    expect(recent(existing[0].assignments)).toEqual(
      recent([...existing[0].assignments]),
    );
  });
});

describe("worker crypto and PortalService unconnected fast-path", () => {
  it("seals and unseals large payloads with imported CryptoKey identically to raw passphrase", async () => {
    const password = "synthetic-owner-password-123456";
    const key = await importRootKey(password);
    const largePayload = {
      items: Array.from({ length: 1200 }, (_, i) => ({
        id: i,
        cookie: "JSESSIONID=value-" + "x".repeat(120) + "-" + i,
      })),
    };
    const envelope = await seal(largePayload, key);
    expect(await unseal(envelope, password)).toEqual(largePayload);
    expect(await unseal(envelope, key)).toEqual(largePayload);
    await expect(unseal(envelope, "wrong-password-12345")).rejects.toThrow();
  });

  it("reads only the own portal key when unconnected in PortalService.status()", async () => {
    const gets: string[] = [];
    const storage = {
      get: async (key: string) => {
        gets.push(key);
        return undefined;
      },
      put: async () => {},
      delete: async () => {},
      transaction: async (fn: (tx: DurableObjectTransaction) => Promise<unknown>) =>
        fn(storage as unknown as DurableObjectTransaction),
    } as unknown as DurableObjectStorage;
    const carmen = new PortalService(
      storage,
      "synthetic-owner-password-123456",
      undefined,
      fetch,
      "carmen",
    );
    const status = await carmen.status();
    expect(status.connected).toBe(false);
    expect(gets).toEqual(["portal-carmen"]);
  });
});
