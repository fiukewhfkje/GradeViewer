import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { FixtureVault } from "./fixture-worker";
import { fixtureTimestamp } from "./schoology-fixture";
import type { Env } from "../worker/index";
import {
  beginRefresh,
  readSnapshot,
  readSnapshotWithCooldown,
} from "../src/refresh";
import { api, errorMessage, RequestError, type Status } from "../src/api";
import { emptyState } from "../src/core/model";
import * as repository from "../src/repository";
import { visibleCourses } from "../src/core/periods";
import * as parser from "../src/core/parser";
import { refreshCampus, validPortalStatus } from "../src/portal-refresh";
import { campusDetail, campusSummary } from "./campus-fixture";
import { parseCampus } from "../src/core/campus";
describe("complete snapshot and cache integration", () => {
  let requests = 0,
    appRequests: string[] = [],
    legacyWorker = false,
    changedGrades = false,
    cookie = "",
    omitBulkOwner = false,
    omitPeriod = false,
    slow = false,
    redirects = false,
    large = false,
    limited = false,
    limitSeconds = 30,
    active = 0,
    maximumActive = 0,
    batches: string[][] = [],
    metadataCompleted = 0,
    scalesAfterMetadata: number[] = [];
  let missingTitles = false,
    limitTitleReads = false,
    scaledSection = false,
    optionalTitleReads = 0;
  let cooldownDelivered: Promise<void>, resumeCooldownPeers: () => void;
  beforeEach(async () => {
    await repository.clear();
    requests = 0;
    appRequests = [];
    legacyWorker = changedGrades = false;
    cookie = "";
    omitPeriod = omitBulkOwner = false;
    slow = limited = redirects = large = false;
    limitSeconds = 30;
    active = maximumActive = 0;
    batches = [];
    metadataCompleted = 0;
    scalesAfterMetadata = [];
    missingTitles = scaledSection = false;
    limitTitleReads = false;
    optionalTitleReads = 0;
    cooldownDelivered = new Promise((resolve) => {
      resumeCooldownPeers = resolve;
    });
    const data = new Map();
    const redirectCounts = new Map<string, number>();
    class RecordingVault extends FixtureVault {
      constructor(ctx: DurableObjectState, env: Env) {
        super(ctx, env);
        this.schoologyRefillMs = 1;
        const original = this.upstream;
        this.upstream = async (req) => {
          requests++;
          const requestURL = new URL(req.url);
          if (/\/assignments(?:\/|$)|\/folder\//.test(requestURL.pathname)) {
            optionalTitleReads++;
            if (limitTitleReads)
              return new Response("synthetic cooldown", {
                status: 429,
                headers: { "Retry-After": "30" },
              });
          }
          if (requestURL.pathname.endsWith("/grading_scales"))
            scalesAfterMetadata.push(metadataCompleted);
          if (redirects) {
            const count = redirectCounts.get(req.url) ?? 0;
            if (count < 3) {
              redirectCounts.set(req.url, count + 1);
              return new Response(null, {
                status: 302,
                headers: { Location: req.url },
              });
            }
            redirectCounts.delete(req.url);
          }
          active++;
          maximumActive = Math.max(maximumActive, active);
          let response: Response;
          try {
            if (
              limited &&
              /^\/v1\/sections\//.test(requestURL.pathname) &&
              !requestURL.pathname.endsWith("/grade_items")
            )
              await cooldownDelivered;
            if (slow) await new Promise((r) => setTimeout(r, 5));
            response =
              limited && new URL(req.url).pathname.endsWith("/grade_items")
                ? new Response("synthetic cooldown", {
                    status: 429,
                    headers: { "Retry-After": String(limitSeconds) },
                  })
                : await original(req);
            if (limited && response.status === 429)
              setTimeout(resumeCooldownPeers, 0);
          } finally {
            active--;
            if (
              /\/sections\/\d+(\/(grade_items|grading_categories|grading_periods))?$/.test(
                requestURL.pathname,
              )
            )
              metadataCompleted++;
          }
          const url = new URL(req.url);
          if (omitPeriod && url.pathname.endsWith("/grades")) {
            const value = await response.json() as {
              section: { period: unknown[]; final_grade: unknown[] }[];
            };
            value.section[0].period.shift();
            value.section[0].final_grade.shift();
            return Response.json(value);
          }
          if (scaledSection && url.pathname.endsWith("/grades")) {
            const value = (await response.json()) as {
              section: {
                section_id: string;
                final_grade: { scale_id: number }[];
              }[];
            };
            const row = value.section.find(
              (entry) => String(entry.section_id) === "100",
            );
            if (row?.final_grade[0]) row.final_grade[0].scale_id = 777;
            return Response.json(value);
          }
          if (scaledSection && url.pathname.endsWith("/grading_scales"))
            return Response.json({
              grading_scale: [{ id: 777, type: 0, hide_numeric: 0 }],
            });
          if (changedGrades && url.pathname.endsWith("/grades")) {
            const value = (await response.json()) as {
              section: Record<string, unknown>[];
            };
            return Response.json({
              ...value,
              section: value.section.map((row, i) =>
                i === 0 ? { ...row, syntheticRevision: 2 } : row,
              ),
            });
          }
          if (missingTitles && url.pathname.endsWith("/grade_items")) {
            const value = (await response.json()) as {
              assignment: Record<string, unknown>[];
            };
            return Response.json({
              assignment: value.assignment.map(({ title, ...item }) => item),
            });
          }
          if (large && /^\/v1\/sections\/\d+$/.test(url.pathname))
            return Response.json({
              ...((await response.json()) as Record<string, unknown>),
              syntheticPadding: "x".repeat(1000000),
            });
          if (
            omitBulkOwner &&
            url.pathname.endsWith("/grades") &&
            !url.searchParams.has("section_id")
          ) {
            const data = (await response.json()) as { section: unknown[] };
            return Response.json({ ...data, section: data.section.slice(1) });
          }
          return response;
        };
      }
    }
    const vault = new RecordingVault(
      {
        storage: {
          get: async (k: string) => structuredClone(data.get(k)),
          put: async (k: string, v: unknown) => data.set(k, structuredClone(v)),
        },
      } as unknown as DurableObjectState,
      { APP_PASSWORD: "synthetic-owner-password-for-tests-only" } as Env,
    );
    vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
      appRequests.push(path);
      if (legacyWorker && path === "/api/scan/start") {
        const { reuse, prefetch, prefetchMetadata, ...body } = JSON.parse(
          String(init.body),
        );
        init = { ...init, body: JSON.stringify(body) };
      }
      if (path === "/api/scan/read-batch")
        batches.push(
          JSON.parse(String(init.body)).jobs.map(
            (j: { resource: string }) => j.resource,
          ),
        );
      const headers = new Headers(init.headers);
      headers.set("Cookie", cookie);
      headers.set("Origin", "https://app.test");
      const r = await vault.fetch(
        new Request("https://app.test" + path, { ...init, headers }),
      );
      const next = r.headers.get("Set-Cookie");
      if (next) cookie = next.split(";")[0];
      if (path === "/api/scan/start" && r.ok) {
        const start = (await r.clone().json()) as {
          prefetched?: { jobs: { resource: string }[] };
        };
        if (start.prefetched)
          batches.push(start.prefetched.jobs.map((job) => job.resource));
      }
      return r;
    });
    await api("login", { password: "synthetic-owner-password-for-tests-only" });
  });
  afterEach(() => vi.unstubAllGlobals());
  const status = () => api<Status>("status");
  it("bounds hosted batches to five provider reads and validates every job before any read", async () => {
    slow = true;
    await readSnapshot(emptyState(), await status(), {
      key: "fixture",
      secret: "fixture-secret",
    });
    expect(maximumActive).toBe(5);
    const { scan } = await api<{ scan: string }>("scan/start", {});
    await api("scan/read", { scan, resource: "sections" });
    const count = requests;
    for (const jobs of [
      [],
      Array.from({ length: 33 }, () => ({ resource: "items", section: "100" })),
      [
        { resource: "items", section: "100" },
        { resource: "items", section: "999" },
      ],
      [
        { resource: "items", section: "100" },
        { resource: "items", section: "100" },
      ],
    ]) {
      await expect(
        api("scan/read-batch", { scan, jobs }),
      ).rejects.toMatchObject({ status: 400 });
    }
    expect(requests).toBe(count);
    await api("scan/cancel", { scan });
  });
  it("bounds all redirect subrequests and defers excess work to a new invocation", async () => {
    const { scan } = await api<{ scan: string }>("scan/start", {
      key: "fixture",
      secret: "fixture-secret",
    });
    await api("scan/read", { scan, resource: "sections" });
    requests = 0;
    redirects = true;
    const { results } = await api<{
      results: { ok: boolean; error?: string }[];
    }>("scan/read-batch", {
      scan,
      jobs: ["100", "101", "102", "103", "104"].flatMap((section) =>
        ["section", "items", "categories", "periods", "scales", "grades"].map(
          (resource) => ({ resource, section }),
        ),
      ),
    });
    expect(requests).toBe(44);
    expect(results.some((r) => r.error === "batchDeferred")).toBe(true);
    expect(results.every((r) => r.ok || r.error === "batchDeferred")).toBe(
      true,
    );
    await api("scan/read", { scan, resource: "items", section: "100" });
    expect(requests).toBe(48);
    await api("scan/cancel", { scan });
  });
  it("runs optional scale jobs only after all required metadata completes, retaining result order", async () => {
    slow = true;
    const { scan } = await api<{ scan: string }>("scan/start", {
      key: "fixture",
      secret: "fixture-secret",
    });
    await api("scan/roots", { scan });
    const result = await api<{
      results: { ok: boolean; value: { data: unknown } }[];
    }>("scan/read-batch", {
      scan,
      jobs: [
        { resource: "scales", section: "100" },
        ...["100", "101", "102", "103", "104"].flatMap((section) =>
          ["section", "items", "categories", "periods"].map((resource) => ({
            resource,
            section,
          })),
        ),
      ],
    });
    expect(result.results.every((r) => r.ok)).toBe(true);
    expect(result.results[0].value.data).toEqual({ grading_scale: [] });
    expect(scalesAfterMetadata).toEqual([20]);
    await api("scan/commit", { scan });
  });
  it("defers optional scales when required reads are incomplete", async () => {
    const { scan } = await api<{ scan: string }>("scan/start", {
      key: "fixture",
      secret: "fixture-secret",
    });
    await api("scan/roots", { scan });
    const count = requests;
    const result = await api<{ results: { ok: boolean; error?: string }[] }>(
      "scan/read-batch",
      {
        scan,
        jobs: [{ resource: "scales", section: "100" }],
      },
    );
    expect(result.results).toEqual([
      { ok: false, error: "batchDeferred", status: 502 },
    ]);
    expect(requests).toBe(count);
    expect(scalesAfterMetadata).toEqual([]);
    await api("scan/cancel", { scan });
  });
  it("limits aggregate batch response size and retries deferred reads without losing a snapshot", async () => {
    large = true;
    const state = await readSnapshot(emptyState(), await status(), {
      key: "fixture",
      secret: "fixture-secret",
    });
    expect(state.courses.length).toBeGreaterThan(0);
    expect(requests).toBeGreaterThan(23);
    expect((await status()).connected).toBe(true);
  });
  it("stops queued batch reads when Schoology announces a cooldown", async () => {
    const { scan } = await api<{ scan: string }>("scan/start", {
      key: "fixture",
      secret: "fixture-secret",
    });
    await api("scan/read", { scan, resource: "sections" });
    requests = 0;
    slow = limited = true;
    const result = await api<{ results: { ok: boolean; error?: string }[] }>(
      "scan/read-batch",
      {
        scan,
        jobs: ["100", "101", "102"].flatMap((section) =>
          ["items", "section", "categories", "periods"].map((resource) => ({
            resource,
            section,
          })),
        ),
      },
    );
    expect(requests).toBeLessThanOrEqual(5);
    expect(
      result.results.filter((r) => !r.ok && r.error === "rateLimited").length,
    ).toBeGreaterThanOrEqual(8);
    await expect(
      api("scan/start", { key: "fixture", secret: "fixture-secret" }),
    ).rejects.toMatchObject({ code: "rateLimited" });
    await api("scan/cancel", { scan });
  });
  it("uses three unchanged provider reads after a complete cold snapshot, with fixed cache expiry", async () => {
    const cold = await readSnapshot(emptyState(), await status(), {
      key: "fixture",
      secret: "fixture-secret",
    });
    expect(requests).toBe(23);
    expect(appRequests.slice(-3)).toEqual([
      "/api/status",
      "/api/scan/start",
      "/api/scan/commit",
    ]);
    const cacheStamp = cold.metadata!["100"].fetched;
    requests = 0;
    appRequests = [];
    const warm = await readSnapshot(cold, await status());
    expect(requests).toBe(3);
    expect(appRequests).toEqual([
      "/api/status",
      "/api/scan/start",
      "/api/scan/commit",
    ]);
    expect(warm.metadata!["100"].fetched).toBe(cacheStamp);
    requests = 0;
    appRequests = [];
    await readSnapshot(warm, await status(), undefined, true);
    expect(requests).toBe(23);
    expect(appRequests).toEqual([
      "/api/status",
      "/api/scan/start",
      "/api/scan/commit",
    ]);
  });
  it("shares the initial invocation's redirect budget with prefetched metadata", async () => {
    redirects = true;
    requests = 0;
    const started = await api<{
      scan: string;
      prefetched: { results: { ok: boolean; error?: string }[] };
    }>("scan/start", {
      key: "fixture",
      secret: "fixture-secret",
      includeRoots: true,
      prefetchMetadata: true,
    });
    expect(requests).toBe(44);
    expect(
      started.prefetched.results.some(
        (result) => result.error === "batchDeferred",
      ),
    ).toBe(true);
    await expect(
      api("scan/commit", { scan: started.scan }),
    ).rejects.toMatchObject({ code: "incompleteSnapshot" });
    await api("scan/cancel", { scan: started.scan });
  });
  it("falls back to scan/reuse when an older Worker does not fold receipts into scan/start", async () => {
    const cold = await readSnapshot(emptyState(), await status(), {
      key: "fixture",
      secret: "fixture-secret",
    });
    legacyWorker = true;
    requests = 0;
    appRequests = [];
    const warm = await readSnapshot(cold, await status());
    expect(requests).toBe(3);
    expect(appRequests).toContain("/api/scan/reuse");
    expect(warm.metadata).toEqual(cold.metadata);
  });
  it("renews changed fingerprints instead of accepting the browser's reuse proposal", async () => {
    const cold = await readSnapshot(emptyState(), await status(), {
      key: "fixture",
      secret: "fixture-secret",
    });
    changedGrades = true;
    requests = 0;
    const next = await readSnapshot(cold, await status());
    expect(requests).toBe(7);
    expect(next.metadata!["100"].fingerprint).not.toBe(
      cold.metadata!["100"].fingerprint,
    );
    expect(next.metadata!["101"]).toEqual(cold.metadata!["101"]);
  });
  it("validates reuse proposals before provider reads and rejects missing, expired or manual receipts", async () => {
    await readSnapshot(emptyState(), await status(), {
      key: "fixture",
      secret: "fixture-secret",
    });
    requests = 0;
    for (const reuse of [
      ["100", "100"],
      ["100/grades"],
      Array(33).fill("100"),
      "100",
    ]) {
      await expect(
        api("scan/start", { reuse, includeRoots: true }),
      ).rejects.toMatchObject({ status: 400 });
    }
    expect(requests).toBe(0);
    const started = await api<{ scan: string; reused: string[] }>(
      "scan/start",
      { includeRoots: true, reuse: ["100", "999"] },
    );
    expect(started.reused).toEqual(["100"]);
    await expect(
      api("scan/commit", { scan: started.scan }),
    ).rejects.toMatchObject({ code: "incompleteSnapshot" });
    await api("scan/cancel", { scan: started.scan });
    const manual = await api<{ scan: string; reused: string[] }>("scan/start", {
      includeRoots: true,
      reuse: ["100"],
      refreshMetadata: true,
    });
    expect(manual.reused).toEqual([]);
    await api("scan/cancel", { scan: manual.scan });
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.now() + 5 * 60000 + 1);
    try {
      const expired = await api<{ scan: string; reused: string[] }>(
        "scan/start",
        { includeRoots: true, reuse: ["100"] },
      );
      expect(expired.reused).toEqual([]);
      await api("scan/cancel", { scan: expired.scan });
    } finally {
      clock.mockRestore();
    }
  });
  it("does not retry a short provider rate limit inside the same scan", async () => {
    limited = true;
    limitSeconds = 1;
    await expect(
      readSnapshot(emptyState(), await status(), {
        key: "fixture",
        secret: "fixture-secret",
      }),
    ).rejects.toMatchObject({ code: "rateLimited" });
    expect(requests).toBeLessThanOrEqual(8);
    expect((await status()).connected).toBe(false);
  });
  it("omits blank enrollments while retaining normal gradebooks and metadata reuse", async () => {
    const cold = await readSnapshot(emptyState(), await status(), {
      key: "fixture-blank",
      secret: "fixture-secret",
    });
    const shown = visibleCourses(cold.courses, Date.parse("2026-11-04"));
    expect(shown).toHaveLength(5);
    expect(
      cold.courses.some((c) => ["105", "106"].includes(c.fields.section_id)),
    ).toBe(false);
    expect(cold.metadata!["105"]).toBeUndefined();
    expect(cold.metadata!["106"]).toBeUndefined();
    const stamp = cold.metadata!["100"].fetched;
    requests = 0;
    const warm = await readSnapshot(cold, await status());
    expect(requests).toBe(5);
    expect(warm.metadata!["100"].fetched).toBe(stamp);
    expect(visibleCourses(warm.courses, Date.parse("2026-11-04"))).toHaveLength(
      5,
    );
  });
  it("defers optional title traversal on returning opens and retries it on manual refresh", { timeout: 25000 }, async () => {
    const cold = await readSnapshot(emptyState(), await status(), {
      key: "fixture",
      secret: "fixture-secret",
    });
    missingTitles = true;
    const previous = structuredClone(cold);

    for (const c of previous.courses)
      for (const a of c.assignments) a.title = "Untitled assignment";
    for (const m of Object.values(previous.metadata!))
      for (const item of m.payload.items) delete item.title;
    await repository.save(previous);
    optionalTitleReads = 0;
    const returning = await readSnapshot(previous, await status());
    expect(optionalTitleReads).toBe(0);
    expect(returning.courses).toHaveLength(cold.courses.length);
    const manual = await readSnapshot(
      returning,
      await status(),
      undefined,
      true,
    );
    expect(optionalTitleReads).toBeGreaterThan(0);
    optionalTitleReads = 0;
    await readSnapshot(manual, await status(), undefined, true);
    expect(optionalTitleReads).toBe(0);
  });
  it("commits valid grades and returns the cooldown from an optional lookup", async () => {
    missingTitles = true;
    limitTitleReads = true;
    const started = Date.now();
    const result = await readSnapshotWithCooldown(
      emptyState(),
      await status(),
      {
        key: "fixture",
        secret: "fixture-secret",
      },
    );
    expect(result.state.courses.length).toBeGreaterThan(0);
    expect(visibleCourses(result.state.courses)).toHaveLength(5);
    expect(await repository.load()).toEqual(result.state);
    expect(optionalTitleReads).toBeGreaterThan(0);
    expect(result.cooldown).toBeGreaterThanOrEqual(started + 30_000);
    expect(result.cooldown).toBeLessThanOrEqual(Date.now() + 30_000);
  });
  it("retains the active account/snapshot after malformed credential replacement", async () => {
    const cold = await readSnapshot(emptyState(), await status(), {
        key: "fixture",
        secret: "fixture-secret",
      }),
      before = await status();
    await expect(
      readSnapshot(cold, before, {
        key: "fixture-malformed",
        secret: "fixture-secret",
      }),
    ).rejects.toThrow();
    expect(await repository.load()).toEqual(cold);
    expect((await status()).revision).toBe(before.revision);
    expect(await repository.pending()).toBeUndefined();
  });
  it("reuses only recent server-verified aliases with fresh bulk grades and renews them on manual refresh", { timeout: 15000 }, async () => {
    const cold = await readSnapshot(emptyState(), await status(), {
      key: "fixture-aliases",
      secret: "fixture-secret",
    });
    expect(cold.courses.length).toBeGreaterThan(0);
    expect(requests).toBe(28);
    const stamp = cold.metadata!["1000"].fetched;
    requests = 0;
    const warm = await readSnapshot(cold, await status());
    expect(requests).toBe(3);
    expect(warm.courses).toHaveLength(cold.courses.length);
    expect(warm.metadata!["1000"].fetched).toBe(stamp);
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.now() + 5 * 60000 + 1);
    try {
      requests = 0;
      batches = [];
      await readSnapshot(warm, await status());
      expect(requests).toBe(28);
      expect(batches).toHaveLength(1);
      expect(batches[0].filter((r) => r === "grades")).toHaveLength(5);
      expect(batches[0].filter((r) => r !== "grades")).toHaveLength(20);
    } finally {
      clock.mockRestore();
    }
    requests = 0;
    await readSnapshot(warm, await status(), undefined, true);
    expect(requests).toBe(28);
  });
  it("performs an authoritative section read when a cached alias owner disappears from fresh bulk grades", async () => {
    const cold = await readSnapshot(emptyState(), await status(), {
      key: "fixture-aliases",
      secret: "fixture-secret",
    });
    requests = 0;
    omitBulkOwner = true;
    const next = await readSnapshot(cold, await status());
    expect(requests).toBe(4);
    expect(next.courses).toHaveLength(cold.courses.length);
  });
  it("preserves newest local scenarios and hidden-course preferences rather than an older in-flight copy", async () => {
    const cold = await readSnapshot(emptyState(), await status(), {
        key: "fixture",
        secret: "fixture-secret",
      }),
      latest = structuredClone(cold),
      id = latest.courses[0].id;
    latest.scenarios[id] = { scores: {}, ignored: ["synthetic"], added: [] };
    latest.hiddenSchoology = ["synthetic-hidden-section"];
    await repository.save(latest);
    const next = await readSnapshot(cold, await status());
    expect(next.scenarios[id].ignored).toEqual(["synthetic"]);
    expect(next.hiddenSchoology).toEqual(latest.hiddenSchoology);
  });
  it("accepts a verified schema-valid empty account without resurrecting old records", { timeout: 15000 }, async () => {
    const cold = await readSnapshot(emptyState(), await status(), {
      key: "fixture",
      secret: "fixture-secret",
    });
    const next = await readSnapshot(cold, await status(), {
      key: "fixture-empty",
      secret: "fixture-secret",
    });
    expect(next.courses).toEqual([]);
    expect(next.archivedSchoology).toEqual(cold.courses);
    const again = await readSnapshot(next, await status());
    expect(again.archivedSchoology).toEqual(cold.courses);
    expect(repository.schoologyState(again, "different").archivedSchoology).toBeUndefined();
    const saved = cold.courses.find((c) => c.history.length)!;
    const restored = await readSnapshot(again, await status(), {
      key: "fixture", secret: "fixture-secret",
    });
    expect(restored.archivedSchoology).toBeUndefined();
    expect(restored.courses.find((c) => c.id === saved.id)?.history)
      .toEqual(saved.history);
    expect((await status()).connected).toBe(true);
  });
  it("preserves a missing period even when schedule metadata remains and restores its observations", async () => {
    const cold = await readSnapshot(emptyState(), await status(), {
      key: "fixture", secret: "fixture-secret",
    });
    const course = cold.courses.find((c) => c.id === "schoology:100:p1")!;
    omitPeriod = true;
    const partial = await readSnapshot(cold, await status());
    expect(partial.archivedSchoology).toEqual([course]);
    expect(partial.courses).toHaveLength(cold.courses.length - 1);
    omitPeriod = false;
    const restored = await readSnapshot(partial, await status());
    expect(restored.archivedSchoology).toBeUndefined();
    expect(restored.courses.find((c) => c.id === course.id)?.history).toEqual(course.history);
  });
  it("keeps the active grades until the Worker confirms a prepared replacement", async () => {
    const cold = await readSnapshot(emptyState(), await status(), {
      key: "fixture",
      secret: "fixture-secret",
    });
    const fetcher = globalThis.fetch;
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) =>
      path === "/api/scan/commit"
        ? Response.json({ ok: false })
        : fetcher(path, init),
    );
    await expect(
      readSnapshot(cold, await status(), {
        key: "fixture-empty",
        secret: "fixture-secret",
      }),
    ).rejects.toMatchObject({ code: "invalidResponse" });
    expect((await repository.load()).courses).toEqual(cold.courses);
    expect((await repository.pending())?.state.courses).toEqual([]);
  });
  it.each(["networkUnavailable", "invalidResponse", "scanExpired"])(
    "handles commit failure %s without discarding a potentially committed scan",
    async (code) => {
      const fetcher = globalThis.fetch;
      vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
        if (path !== "/api/scan/commit") return fetcher(path, init);
        expect(await repository.pending()).toMatchObject({
          scan: JSON.parse(String(init.body)).scan,
        });
        if (code === "scanExpired")
          return Response.json({ error: code }, { status: 409 });
        await fetcher(path, init);
        if (code === "networkUnavailable")
          throw new Error("synthetic dropped reply");
        return new Response("synthetic invalid JSON", { status: 200 });
      });
      await expect(
        readSnapshot(emptyState(), await status(), {
          key: "fixture",
          secret: "fixture-secret",
        }),
      ).rejects.toMatchObject({ code });
      expect((await repository.load()).courses).toEqual([]);
      const prepared = await repository.pending();
      if (code === "scanExpired") {
        expect(prepared).toBeUndefined();
        expect(appRequests).toContain("/api/scan/cancel");
      } else {
        expect(prepared).toBeDefined();
        expect((await status()).committedScan).toBe(prepared?.scan);
        expect(appRequests).not.toContain("/api/scan/cancel");
        expect((await repository.activate(prepared!.state)).courses).toEqual(
          prepared!.state.courses,
        );
      }
    },
  );

  it.each(["clear", "lock"] as const)(
    "rejects a Schoology commit response after %s",
    async (transition) => {
      const fetcher = globalThis.fetch;
      vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
        const response = await fetcher(path, init);
        if (path === "/api/scan/commit") await repository[transition]();
        return response;
      });
      await expect(
        readSnapshot(emptyState(), await status(), {
          key: "fixture",
          secret: "fixture-secret",
        }),
      ).rejects.toThrow("accountChanged");
      expect((await repository.load()).courses).toEqual([]);
      expect(await repository.pending()).toBeUndefined();
    },
  );

  it("carries the prefetch generation through combined refresh responses", async () => {
    const current = await readSnapshot(emptyState(), await status(), {
      key: "fixture",
      secret: "fixture-secret",
    });
    const start = await beginRefresh(current);
    expect(start.schoology?.ok).toBe(true);
    await repository.clear();
    await expect(
      readSnapshot(current, start.status, undefined, false, start.schoology),
    ).rejects.toThrow("accountChanged");
    expect((await repository.load()).courses).toEqual([]);
  });

  it("preserves concurrent scenario, GPA, LMS, removal, and portal edits during the commit wait", async () => {
    const cold = await readSnapshot(emptyState(), await status(), {
      key: "fixture",
      secret: "fixture-secret",
    });
    const id = cold.courses[0].id;
    const carmen = {
      ...cold.courses[0],
      id: "carmen:synthetic",
      fields: { provider: "carmen", grade_basis: "reportedPosted" },
    };
    const gpa = {
      weighting: "equal" as const,
      courses: { synthetic: { excluded: true } },
    };
    const fetcher = globalThis.fetch;
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      if (path === "/api/scan/commit") {
        await repository.update(cold.account!, (current) => ({
          ...current,
          primaryLms: "carmen",
          gpa,
          carmenGpa: gpa,
          scenarios: {
            [id]: { scores: {}, ignored: ["synthetic"], added: [] },
          },
          courses: current.courses.map((c) =>
            c.id === id ? { ...c, order: -1, removed: ["synthetic"] } : c,
          ),
        }));
        await repository.mergeProvider(cold.account!, "carmen", [carmen], {
          connected: true,
          expectedGeneration: await repository.generation(),
        });
      }
      return fetcher(path, init);
    });
    const fresh = await readSnapshot(cold, await status());
    expect(fresh.courses[0]).toMatchObject({
      id,
      order: -1,
      removed: ["synthetic"],
    });
    expect(fresh.courses).toContainEqual(
      expect.objectContaining({ id: carmen.id }),
    );
    expect(fresh).toMatchObject({
      primaryLms: "carmen",
      gpa,
      carmenGpa: gpa,
      scenarios: { [id]: { ignored: ["synthetic"] } },
    });
  });

  it.each(["student-changed", "legacy"])(
    "handles %s Schoology ownership with the same workspace ID",
    async (mode) => {
      const cold = await readSnapshot(emptyState(), await status(), {
        key: "fixture",
        secret: "fixture-secret",
      });
      const [original] = cold.courses;
      const old = structuredClone(cold);
      const student = original.fields.user_id;
      for (const course of old.courses) {
        if (mode === "student-changed")
          course.fields.user_id = "former-student";
        else delete course.fields.user_id;
      }
      old.courses[0].removed = ["personal-edit"];
      old.courses[0].history.push({
        id: "old-observation",
        date: 1,
        grade: { percent: 98 },
        provider: "schoology",
      });
      const carmen = {
        ...original,
        id: "carmen:synthetic",
        fields: { provider: "carmen" },
      };
      old.courses.push(carmen);
      old.schoologyVisibility = {
        account: mode === "student-changed" ? "former-student" : student,
        scope: "fixture",
        revision: 1,
      };
      old.hiddenSchoology = ["synthetic-hidden"];
      const scenario = { scores: {}, ignored: ["synthetic"], added: [] };
      old.scenarios = { [original.id]: scenario, [carmen.id]: scenario };
      old.gpa = old.carmenGpa = { weighting: "equal", courses: {} };
      await repository.save(old);
      const next = await readSnapshot(old, await status());
      const refreshed = next.courses.find((c) => c.id === original.id)!;
      expect(refreshed.fields.user_id).toBe(student);
      expect(next.courses).toContainEqual(carmen);
      expect(next.scenarios[carmen.id]).toEqual(scenario);
      expect(next.carmenGpa).toEqual(old.carmenGpa);
      if (mode === "student-changed") {
        expect(refreshed.removed).toEqual([]);
        expect(refreshed.history.some((h) => h.id === "old-observation")).toBe(
          false,
        );
        expect(next.scenarios[original.id]).toBeUndefined();
        expect(next.gpa).toBeUndefined();
        expect(next.hiddenSchoology).toBeUndefined();
      } else {
        expect(refreshed.removed).toEqual(["personal-edit"]);
        expect(refreshed.history.some((h) => h.id === "old-observation")).toBe(
          true,
        );
        expect(next.scenarios[original.id]).toEqual(scenario);
        expect(next.gpa).toEqual(old.gpa);
        expect(next.hiddenSchoology).toEqual(old.hiddenSchoology);
      }
    },
  );

  it.each([false, true])(
    "parses only sections receiving a new grading scale twice (%s)",
    async (needsScale) => {
      scaledSection = needsScale;
      const parse = vi.spyOn(parser, "parseSection");
      try {
        const result = await readSnapshot(emptyState(), await status(), {
          key: "fixture",
          secret: "fixture-secret",
        });
        const parsed = parse.mock.calls.filter(
          ([payload]) => payload.fetched !== fixtureTimestamp(),
        );
        const owners = [
          ...new Set(result.courses.map((c) => c.fields.grade_section_id)),
        ];
        expect(parsed.map(([payload]) => payload.owner).sort()).toEqual(
          (needsScale ? [...owners, "100"] : owners).sort(),
        );
        expect(
          result.courses.some((c) => c.fields.overall_scale_type === "0"),
        ).toBe(needsScale);
      } finally {
        parse.mockRestore();
      }
    },
  );

  it("rejects a portal response received after the workspace was cleared", async () => {
    const previous = { ...emptyState(), account: "synthetic" };
    await repository.save(previous);
    vi.stubGlobal("fetch", async () => {
      await repository.clear();
      return Response.json({ account: "synthetic-portal", courses: [] });
    });
    await expect(
      refreshCampus(previous, {
        connected: true,
        needsReconnect: false,
        selected: [],
      }),
    ).rejects.toThrow("accountChanged");
    expect(await repository.load()).toEqual(emptyState());
  });

  it("ignores out-of-order portal snapshots, including empty ones", async () => {
    const base = { ...emptyState(), account: "workspace" };
    await repository.save(base);
    const account = "synthetic-campus";
    const status = {
      connected: true,
      needsReconnect: false,
      selected: ["1:100"],
    };
    const apply = (fetched: number, empty: boolean) => {
      const courses = empty
        ? []
        : parseCampus(
            campusSummary,
            { 100: campusDetail },
            status.selected,
            account,
            fetched,
          );
      const value = { account, courses, fetched };
      return refreshCampus(base, status, "campus", { ok: true, value });
    };
    const newer = await apply(200, false);
    expect(newer.courses).toHaveLength(1);
    expect(await apply(100, true)).toEqual(newer);
    expect(await apply(150, false)).toEqual(newer);
    expect(await repository.load()).toEqual(newer);
    const cleared = await apply(300, true);
    expect(cleared.courses).toEqual([]);
    expect(await apply(250, false)).toEqual(cleared);
    expect(await repository.load()).toEqual(cleared);
  });
  it("keeps the portal partition on missing, malformed, or mismatched provider data", async () => {
    const state = { ...emptyState(), account: "workspace" };
    const account = "synthetic-campus";
    const courses = parseCampus(
      campusSummary,
      { 100: campusDetail },
      ["1:100"],
      account,
    );
    const connected = {
      connected: true,
      needsReconnect: false,
      selected: ["1:100"],
    };
    const unavailable = {
      connected: false,
      needsReconnect: true,
      selected: [],
    };
    const disconnected = {
      connected: false,
      needsReconnect: false,
      selected: [],
    };
    await repository.save(state);
    const saved = await refreshCampus(state, connected, "campus", {
      ok: true,
      value: { account, courses },
    });
    expect(saved.courses).toHaveLength(1);
    expect(await refreshCampus(saved)).toBe(saved);
    expect(await refreshCampus(saved, unavailable)).toBe(saved);
    expect(validPortalStatus({ connected: false, needsReconnect: false })).toBe(
      false,
    );
    expect(validPortalStatus({ ...disconnected, selected: [null] })).toBe(
      false,
    );
    for (const value of [
      { courses: [] },
      { account, courses: null },
      { account, courses: [], fetched: "invalid" },
      { account, courses, fetched: courses[0].fetched + 1 },
      { account, courses: [{}] },
      { account, courses: [{ ...courses[0], assignments: [null] }] },
      { account: "different-student", courses },
    ]) {
      vi.stubGlobal("fetch", async () => Response.json(value));
      await expect(refreshCampus(saved, connected)).rejects.toMatchObject({
        code: "invalidResponse",
      });
      expect(await repository.load()).toEqual(saved);
    }
    await expect(
      refreshCampus(saved, connected, "campus", {
        ok: true,
        value: { account: "different-student", courses: [] },
      }),
    ).rejects.toThrow("accountChanged");
    expect(await repository.load()).toEqual(saved);
    expect(
      (
        await refreshCampus(saved, connected, "campus", {
          ok: true,
          value: { account, courses: [] },
        })
      ).courses,
    ).toEqual([]);
    const restored = await refreshCampus(saved, connected, "campus", {
      ok: true,
      value: { account, courses },
    });
    expect((await refreshCampus(restored, disconnected)).courses).toEqual([]);
  });

  it("leaves the persisted retry available when eligibility changes before the claim", async () => {
    const account = "synthetic-retry";
    await repository.save({ ...emptyState(), account });
    const generation = await repository.generation();
    const retry = await repository.planRetry(account, 1);
    await repository.rememberAccess(account, retry.due + 60_000);
    let onlineAndVisible = true;
    const options = {
      generation,
      due: retry.due,
      eligible: () => onlineAndVisible,
    };
    const claim = repository.claimRetry(account, retry.due, options);
    onlineAndVisible = false;
    expect(await claim).toBe(false);
    expect(await repository.refreshRetry()).toEqual(retry);
    await repository.lock();
    onlineAndVisible = true;
    expect(await repository.claimRetry(account, retry.due, options)).toBe(
      false,
    );
    expect(await repository.refreshRetry()).toEqual(retry);
    await repository.unlock();
    await repository.rememberAccess(account, retry.due + 60_000);
    expect(await repository.claimRetry(account, retry.due, options)).toBe(
      false,
    );
    const unlockedGeneration = await repository.generation();
    expect(
      await repository.claimRetry(account, retry.due, {
        ...options,
        generation: unlockedGeneration,
      }),
    ).toBe(true);
    await repository.releaseRetry(account, retry.due, unlockedGeneration);
    expect(await repository.refreshRetry()).toEqual(retry);
  });
});

it("preserves HTTP status for non-JSON and primitive error replies", async () => {
  try {
    vi.stubGlobal(
      "fetch",
      async () => new Response("not JSON", { status: 405 }),
    );
    await expect(api("refresh/start", {})).rejects.toMatchObject({
      code: "invalidResponse",
      status: 405,
    });
    for (const value of [null, 5, "bad"]) {
      vi.stubGlobal("fetch", async () => Response.json(value, { status: 429 }));
      await expect(api("carmen/snapshot", {})).rejects.toMatchObject({
        code: "requestFailed",
        status: 429,
        provider: "carmen",
      });
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it("does not treat a partial API response as an empty portal snapshot", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({ account: "test", courses: [] }, { status: 206 }),
  );
  try {
    await expect(api("campus/snapshot", {})).rejects.toMatchObject({
      code: "invalidResponse",
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("uses the safe fallback for inherited error names", () => {
  const fallback = errorMessage(new RequestError("unknown"));
  for (const code of ["constructor", "__proto__", "toString"])
    expect(errorMessage(new RequestError(code, undefined, 502, "carmen"))).toBe(
      fallback,
    );
});

it("uses Carmen terminology when shared portal messages refer to Campus", () => {
  expect(
    errorMessage(
      new RequestError("portalSessionUnverified", undefined, 400, "carmen"),
    ),
  ).toContain("CarmenCanvas opened");
  const message = errorMessage(
    new RequestError("portalVerificationUnavailable", undefined, 503, "carmen"),
  );
  expect(message).toContain("Carmen is temporarily unavailable");
  expect(message).toContain("when Carmen is back");
  expect(
    errorMessage(
      new RequestError("portalSessionUnverified", undefined, 400, "campus"),
    ),
  ).toContain("Campus Student opened");
});
