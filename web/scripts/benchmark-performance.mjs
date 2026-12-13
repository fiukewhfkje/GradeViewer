import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync, brotliCompressSync } from "node:zlib";
import { build as esbuild } from "esbuild";
import { chromium } from "playwright-core";

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(webDir);

const args = process.argv.slice(2);
const modeArg =
  args.find((a) => a.startsWith("--mode="))?.slice(7) ?? "all";
assert.ok(["core", "browser", "all"].includes(modeArg), `Invalid mode: ${modeArg}`);
const jsonOut = args.find((a) => a.startsWith("--json="))?.slice(7);

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) / 2;
  const p95Index = Math.min(
    sorted.length - 1,
    Math.ceil(sorted.length * 0.95) - 1,
  );
  return {
    n: sorted.length,
    median: Number(median.toFixed(3)),
    p95: Number(sorted[p95Index].toFixed(3)),
    mean: Number((sum / sorted.length).toFixed(3)),
    min: Number(sorted[0].toFixed(3)),
    max: Number(sorted[sorted.length - 1].toFixed(3)),
  };
}

function resolveChromiumExecutable() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const defaultPath = chromium.executablePath();
  if (existsSync(defaultPath)) return defaultPath;
  const cacheDir = join(homedir(), "Library", "Caches", "ms-playwright");
  if (existsSync(cacheDir)) {
    return (async () => {
      const entries = (await readdir(cacheDir))
        .filter((d) => d.startsWith("chromium_headless_shell-"))
        .sort()
        .reverse();
      for (const entry of entries) {
        const candidate = join(
          cacheDir,
          entry,
          "chrome-headless-shell-mac-arm64",
          "chrome-headless-shell",
        );
        if (existsSync(candidate)) return candidate;
      }
      return undefined;
    })();
  }
  return undefined;
}

async function bundleInfo() {
  const assetsDir = resolve("dist/assets");
  if (!existsSync(assetsDir)) return undefined;
  const files = (await readdir(assetsDir)).sort();
  const entries = await Promise.all(
    files.map(async (file) => {
      const buf = await readFile(join(assetsDir, file));
      return {
        file,
        rawBytes: buf.length,
        gzipBytes: gzipSync(buf).length,
        brotliBytes: brotliCompressSync(buf).length,
      };
    }),
  );
  const jsFiles = entries.filter((e) => e.file.endsWith(".js"));
  const indexHtml = await readFile("dist/index.html", "utf8");
  const entryMatch = indexHtml.match(/src="\/assets\/([^"]+\.js)"/);
  const entryFile = entryMatch?.[1];
  const entry = entries.find((e) => e.file === entryFile);
  return {
    entryFile,
    entryRawBytes: entry?.rawBytes ?? 0,
    entryGzipBytes: entry?.gzipBytes ?? 0,
    entryBrotliBytes: entry?.brotliBytes ?? 0,
    totalJsBytes: jsFiles.reduce((s, f) => s + f.rawBytes, 0),
    totalJsGzipBytes: jsFiles.reduce((s, f) => s + f.gzipBytes, 0),
    jsChunkCount: jsFiles.length,
    files: entries,
  };
}

const coreRunnerSource = `
import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import * as repository from "./src/repository";
import { emptyState, recent, calculationSource, type SavedState, type SourceCourse, type Course } from "./src/core/model";
import { parseSection, type Row } from "./src/core/parser";
import { reconcile } from "./src/core/reconcile";
import { visibleCourses, overall, latestGradeUpdate, descriptor } from "./src/core/periods";
import { workspaceCourses } from "./src/core/visibility";
import { gpaSemesters, estimateGpa } from "./src/core/gpa";
import { projectCourse, calculate } from "./src/core/calculator";
import { recentProgression, gradeCurve } from "./src/core/progression";
import { estimateQuarter } from "./src/core/periods";
import { api, type Status } from "./src/api";
import { beginRefresh, readSnapshot } from "./src/refresh";
import { refreshCampus } from "./src/portal-refresh";
import { FixtureVault } from "./tests/fixture-worker";
import { campusPortal, campusState, campusSummary, campusDetail } from "./tests/campus-fixture";
import { browserJar } from "./worker/portal";
import { hash, seal, unseal } from "./worker/crypto";
import type { Env } from "./worker/index";

function stats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const p95Index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return {
    n: sorted.length,
    median: Number(median.toFixed(3)),
    p95: Number(sorted[p95Index].toFixed(3)),
    mean: Number((sum / sorted.length).toFixed(3)),
    min: Number(sorted[0].toFixed(3)),
    max: Number(sorted[sorted.length - 1].toFixed(3)),
  };
}

function buildHeavyDataset(now = Date.parse("2026-11-15T12:00:00Z")) {
  const year = new Date(now).getUTCFullYear();
  const start = year + "-08-15";
  const q1End = year + "-10-15";
  const q2Start = year + "-10-16";
  const end = year + "-12-20";
  const titles = [
    "AP Biology",
    "AP Physics 1",
    "Computer Science A",
    "English Literature",
    "Calculus BC",
    "US History",
    "Honors Chemistry",
    "Spanish 4",
  ];
  const periods = [
    { id: "1", title: "Quarter 1", start, end: q1End, weight: 45 },
    { id: "2", title: "Quarter 2", start: q2Start, end, weight: 45 },
    { id: "3", title: "Semester 1", start, end, weight: 100 },
    { id: "4", title: "Exam", start: year + "-12-18", end, weight: 10 },
  ];
  const payloads: {
    section: Row;
    grades: Row;
    items: Row[];
    categories: Row[];
    periods: Row[];
    owner: string;
    fetched: number;
  }[] = [];
  const metadata: NonNullable<SavedState["metadata"]> = {};
  const rawSources: SourceCourse[] = [];
  const previousSources: SourceCourse[] = [];
  const paddingText = "Synthetic curriculum standards, rubric criteria, and assignment notes for realistic payload sizing. ".repeat(14);

  for (let c = 0; c < 8; c++) {
    const sectionID = String(100 + c);
    const items: Row[] = [];
    const gradePeriods: Row[] = [];
    const totals: Row[] = [];
    for (const pid of ["1", "2"]) {
      const rows: Row[] = [];
      const periodStart = Date.parse(pid === "1" ? start : q2Start);
      const periodEnd = Math.min(now, Date.parse(pid === "1" ? q1End : end) + 86399000);
      for (let i = 0; i < 40; i++) {
        const id = String(Number(pid) * 10000 + i);
        const category = i % 3 === 2 ? "2" : "1";
        const possible = i % 3 === 2 ? 100 : 20;
        const earned = possible - ((i + c) % 5);
        const bucket = Math.floor(i / 4);
        const updated = periodStart + ((periodEnd - periodStart) * (bucket + 1)) / 12;
        items.push({
          id,
          grade_item_id: id,
          type: "assignment",
          title: "Assignment " + i + " — " + titles[c],
          description: paddingText,
          grading_category: category,
          grading_period: pid,
          max_points: possible,
          due: new Date(updated + 86400000).toISOString(),
          factor: 1,
        });
        rows.push({
          assignment_id: id,
          type: "assignment",
          grade: earned,
          max_points: possible,
          category_id: category,
          exception: 0,
          timestamp: Math.floor(updated / 1000),
        });
      }
      for (let u = 0; u < 10; u++) {
        items.push({
          id: pid + "900" + u,
          title: "Upcoming task " + u,
          description: paddingText,
          type: "assignment",
          grading_period: pid,
          grading_category: "1",
          max_points: 20,
        });
      }
      gradePeriods.push({ period_id: "p" + pid, assignment: { grade: rows } });
      totals.push({ period_id: "p" + pid, grade: 93 - c, scale_id: 0, weight: 45 });
    }
    const section: Row = {
      id: sectionID,
      course_title: titles[c],
      teacher_display: "Sample Teacher " + c,
      description: paddingText.repeat(3),
      options: { weighted_grading_categories: 1 },
    };
    const categories: Row[] = [
      { id: "1", title: "Practice", weight: 30, calculation_type: 2, drop_lowest: 0 },
      { id: "2", title: "Assessments", weight: 70, calculation_type: 2, drop_lowest: 0 },
    ];
    const grades: Row = {
      section: [{ section_id: sectionID, period: gradePeriods, final_grade: totals }],
    };
    const parsed = parseSection({ section, grades, items, categories, periods, owner: sectionID, fetched: now });
    for (const p of parsed.filter((x) => x.term.id === "p1" || x.term.id === "p2")) {
      const total = totals.find((t) => t.period_id === p.term.id)!;
      total.grade = calculate(p);
    }
    totals.push({
      period_id: "p3",
      grade: totals.reduce((s, r) => s + Number(r.grade), 0) / 2,
      scale_id: 0,
      weight: 100,
    });
    const payload = { section, grades, items, categories, periods, owner: sectionID, fetched: now };
    payloads.push(payload);
    metadata[sectionID] = {
      account: "sample-student",
      fetched: now,
      fingerprint: "fp-" + sectionID,
      payload: { section, items, categories, periods },
    };
    rawSources.push(...parseSection(payload));
    previousSources.push(...parseSection({ ...payload, fetched: now - 3600_000 }));
  }

  let courses: Course[] = reconcile(previousSources, [], now - 3600_000).map((course) => {
    if (descriptor(course).kind !== "semester") return course;
    const history = Array.from({ length: 30 }, (_, i) => ({
      id: "obs-" + course.id + "-" + i,
      date: now - (30 - i) * 86400_000,
      grade: { percent: 88 + (i % 7) * 0.8 },
      provider: "schoology",
    }));
    return { ...course, history };
  });

  const icCourses: Course[] = [];
  for (let i = 0; i < 2; i++) {
    const sec = String(200 + i);
    const physical = "campus:synthetic-ic:1:" + sec;
    for (const [tid, tname, tstart, tend, weight] of [
      ["501", "Q1", start, q1End, 50],
      ["502", "Q2", q2Start, end, 50],
      ["502:4", "Semester 1", start, end, 100],
    ] as const) {
      icCourses.push({
        id: "campus:synthetic-ic:1:" + sec + ":" + tid,
        title: "IC Course " + (i + 1),
        teacher: "IC Teacher",
        term: { id: tid, name: tname, start: Date.parse(tstart), end: Date.parse(tend), weight },
        grade: { percent: 91 + i },
        categories: [{ id: "cat:" + sec, name: "Work", method: "points", dropLowest: 0, excluded: false }],
        assignments: [],
        method: "points",
        fetched: now,
        fields: { provider: "campus", provider_account: "synthetic-ic", physical_key: physical, section_id: sec },
        history: [],
        hidden: false,
        order: 32 + i * 3,
        removed: [],
      });
    }
  }
  courses = [...courses, ...icCourses];
  const state: SavedState = {
    schema: 1,
    account: "sample-student",
    courses,
    campusSelected: ["1:200", "1:201"],
    scenarios: {
      [courses[0].id]: { scores: { [courses[0].assignments[0].id]: 19.5 }, ignored: [], added: [] },
    },
    gpa: { weighting: "equal", courses: {} },
    metadata,
  };
  const metadataBytes = Buffer.byteLength(JSON.stringify(metadata));
  return { now, payloads, state, previousSchoology: courses.filter((c) => !c.fields.provider), metadataBytes };
}

let idbTxCount = 0;
const origTransaction = IDBDatabase.prototype.transaction;
IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase["transaction"]>) {
  idbTxCount++;
  return origTransaction.apply(this, args);
};

async function measureAsync(warmup, count, fn) {
  for (let i = 0; i < warmup; i++) await fn(i);
  const samples: number[] = [];
  for (let i = 0; i < count; i++) {
    const start = performance.now();
    await fn(i);
    samples.push(performance.now() - start);
  }
  return stats(samples);
}

function measureSync(warmup, count, fn) {
  for (let i = 0; i < warmup; i++) fn(i);
  const samples: number[] = [];
  for (let i = 0; i < count; i++) {
    const start = performance.now();
    fn(i);
    samples.push(performance.now() - start);
  }
  return stats(samples);
}

async function main() {
  const dataset = buildHeavyDataset();
  const results: Record<string, unknown> = {};

  await repository.clear();
  await repository.save(dataset.state);
  await repository.rememberAccess(dataset.state.account!, Date.now() + 3600_000);

  let workspaceTx = 0;
  results.idb_cached_startup_workspace = {
    ...(await measureAsync(5, 40, async () => {
      const before = idbTxCount;
      const ws = await repository.workspace();
      workspaceTx = idbTxCount - before;
      assert.equal(ws.saved.courses.length, 38);
    })),
    idbTxCount: workspaceTx,
    metadataBytes: dataset.metadataBytes,
  };

  let editTx = 0;
  const targetCourseId = dataset.state.courses[0].id;
  const targetAssignmentId = dataset.state.courses[0].assignments[0].id;
  results.idb_local_edit_persist = {
    ...(await measureAsync(5, 40, async (i) => {
      const before = idbTxCount;
      const gen = await repository.generation();
      const updated = await repository.update(
        dataset.state.account!,
        (current) => ({
          ...current,
          scenarios: {
            ...current.scenarios,
            [targetCourseId]: { scores: { [targetAssignmentId]: 15 + (i % 5) }, ignored: [], added: [] },
          },
        }),
        gen,
      );
      assert.ok(updated);
      editTx = idbTxCount - before;
    })),
    idbTxCount: editTx,
  };

  let prepActTx = 0;
  results.idb_warm_prepare_activate = {
    ...(await measureAsync(3, 30, async (i) => {
      const before = idbTxCount;
      const gen = await repository.generation();
      const scan = "warm-scan-" + i;
      await repository.prepare({
        state: dataset.state,
        account: dataset.state.account!,
        previousRevision: "rev-0",
        scan,
        generation: gen,
        schoologyAccount: dataset.state.account!,
        metadataUnchanged: true,
      } as repository.Pending & { metadataUnchanged?: boolean });
      const active = await repository.activate(dataset.state, {
        expectedGeneration: gen,
        provider: "schoology",
        schoologyAccount: dataset.state.account!,
        scan,
        metadataUnchanged: true,
      } as Parameters<typeof repository.activate>[1] & { metadataUnchanged?: boolean });
      assert.equal(active.courses.length, 38);
      prepActTx = idbTxCount - before;
    })),
    idbTxCount: prepActTx,
  };

  results.core_parse_and_reconcile = measureSync(5, 40, () => {
    const incoming = dataset.payloads.flatMap((p) => parseSection(p));
    const reconciled = reconcile(incoming, dataset.previousSchoology, dataset.now);
    assert.equal(reconciled.length, 32);
  });

  const homeState = dataset.state;
  results.core_home_derive = measureSync(5, 50, () => {
    const wsCourses = workspaceCourses(homeState);
    const shown = visibleCourses(wsCourses, dataset.now);
    const meta = shown.map((c) => ({
      o: overall(c, homeState.courses),
      u: latestGradeUpdate(c, homeState.courses),
    }));
    const terms = gpaSemesters(wsCourses, dataset.now);
    const gpa = estimateGpa(wsCourses, terms[0], homeState.gpa!, {}, "dublin");
    assert.equal(meta.length, 10);
    assert.ok(gpa.rows.length > 0);
  });

  const quarterCourse = dataset.state.courses[0];
  const semesterCourse = dataset.state.courses[2];
  const ungradedQ2 = {
    ...dataset.state.courses[1],
    grade: {},
    assignments: dataset.state.courses[1].assignments.map((a) => ({
      ...a,
      score: { possible: a.score.possible, excused: false },
    })),
  };
  const detailCourses = dataset.state.courses.map((c, idx) => (idx === 1 ? ungradedQ2 : c));
  results.core_course_detail_and_graph = measureSync(5, 50, () => {
    const proj = projectCourse(quarterCourse, dataset.state.scenarios, dataset.state.courses);
    const est = estimateQuarter(ungradedQ2, detailCourses);
    const prog = recentProgression(semesterCourse, dataset.state.courses, dataset.now);
    const curve = gradeCurve(prog);
    const rec = recent(quarterCourse.assignments);
    assert.ok(proj.overallProjection);
    assert.ok(curve.points.length > 0);
    assert.equal(rec.length, 40);
    void est;
  });

  // Worker benchmarks
  const password = "synthetic-benchmark-password";
  const largeState = {
    ...campusState,
    cookies: Array.from({ length: 120 }, (_, idx) => ({
      name: "cookie_" + idx,
      value: "x".repeat(1000),
      domain: "fixture.infinitecampus.org",
      path: "/campus",
      expires: -1,
      httpOnly: true,
      secure: true,
      sameSite: "Lax" as const,
    })),
    origins: [],
  };
  const sampleEnvelope = await seal(
    {
      browserMs: 0,
      connection: {
        portal: campusPortal,
        account: "synthetic-ic-account",
        selected: ["1:100"],
        state: largeState,
        jar: browserJar(campusState, new URL(campusPortal).origin).serializeSync(),
      },
    },
    password,
  );
  results.worker_portal_unseal_seal = {
    ...(await measureAsync(5, 30, async () => {
      const plain = await unseal<Record<string, unknown>>(sampleEnvelope, password);
      const re = await seal(plain, password);
      assert.ok(re.data.length > 0);
    })),
    envelopeBytes: Buffer.byteLength(JSON.stringify(sampleEnvelope)),
  };

  async function runWorkerHarness(upstreamDelayMs: number) {
    await repository.clear();
    const values = new Map<string, unknown>();
    let doGets = 0;
    let doPuts = 0;
    let providerCalls = 0;
    let activeUpstream = 0;
    let peakUpstream = 0;
    let appRequests: string[] = [];

    const storage = {
      get: async (key: string) => {
        doGets++;
        return structuredClone(values.get(key));
      },
      put: async (key: string | Record<string, unknown>, value?: unknown) => {
        doPuts++;
        for (const [k, v] of typeof key === "string" ? ([[key, value]] as const) : Object.entries(key)) {
          values.set(k, structuredClone(v));
        }
      },
      delete: async (keys: string | string[]) => {
        for (const key of [keys].flat()) values.delete(key);
      },
      async transaction(fn: (tx: DurableObjectTransaction) => Promise<unknown>) {
        return fn(this as unknown as DurableObjectTransaction);
      },
      getAlarm: async () => undefined,
      setAlarm: async () => {},
    } as unknown as DurableObjectStorage;

    class BenchVault extends FixtureVault {
      constructor() {
        super({ storage } as unknown as DurableObjectState, { APP_PASSWORD: password } as Env);
        const orig = this.upstream;
        this.upstream = async (req: Request) => {
          providerCalls++;
          activeUpstream++;
          peakUpstream = Math.max(peakUpstream, activeUpstream);
          try {
            if (upstreamDelayMs > 0) await new Promise((r) => setTimeout(r, upstreamDelayMs));
            const u = new URL(req.url);
            if (u.hostname === "fixture.infinitecampus.org") {
              if (u.pathname.endsWith("/roster")) return Response.json({ personID: "101" });
              if (u.pathname.endsWith("/grades")) return Response.json(campusSummary);
              return Response.json(campusDetail);
            }
            return await orig(req);
          } finally {
            activeUpstream--;
          }
        };
      }
    }

    const vault = new BenchVault();
    let cookie = "";
    viStubFetch(async (path: string, init: RequestInit = {}) => {
      appRequests.push(path);
      const headers = new Headers(init.headers);
      headers.set("Origin", "https://app.test");
      headers.set("Cookie", cookie);
      const res = await vault.fetch(new Request("https://app.test" + path, { ...init, headers }));
      const next = res.headers.get("Set-Cookie");
      if (next) cookie = next.split(";")[0];
      return res;
    });

    await api("login", { password });
    let prev = await readSnapshot(emptyState(), await api<Status>("status"), {
      key: "fixture",
      secret: "fixture-secret",
    });
    const account = (await hash(new URL(campusPortal).origin + "\\0" + "101")).replace(/[^a-zA-Z0-9]/g, "");
    await storage.put(
      "portal-campus",
      await seal(
        {
          browserMs: 0,
          connection: {
            portal: campusPortal,
            account,
            selected: ["1:100"],
            state: largeState,
            jar: browserJar(campusState, new URL(campusPortal).origin).serializeSync(),
          },
        },
        password,
      ),
    );
    prev = await refreshCampus(prev, { connected: true, needsReconnect: false, selected: ["1:100"] });
    await repository.rememberAccess(prev.account!, Date.now() + 3600_000);
    // Warm up status once so maintenance is initialized on portal-campus
    await api<Status>("status");

    return {
      prev,
      resetCounters() {
        doGets = doPuts = providerCalls = peakUpstream = 0;
        appRequests = [];
      },
      counters() {
        return { doGets, doPuts, providerCalls, peakUpstream, appRequests: [...appRequests] };
      },
      async resetToCold() {
        await repository.clear();
        const empty = emptyState();
        return empty;
      },
    };
  }

  let fetchStub: typeof globalThis.fetch = globalThis.fetch;
  const realFetch = globalThis.fetch;
  function viStubFetch(fn: (path: string, init?: RequestInit) => Promise<Response>) {
    fetchStub = fn as typeof globalThis.fetch;
    globalThis.fetch = fetchStub;
  }

  try {
    const h0 = await runWorkerHarness(0);
    let statusGets = 0;
    results.worker_status = {
      ...(await measureAsync(5, 40, async () => {
        h0.resetCounters();
        const s = await api<Status>("status");
        assert.equal(s.authenticated, true);
        statusGets = h0.counters().doGets;
      })),
      doGets: statusGets,
    };

    let warm0Stats: ReturnType<typeof h0.counters> | undefined;
    let warm0IdbTx = 0;
    results.refresh_warm_combined_0ms = {
      ...(await measureAsync(3, 20, async () => {
        h0.resetCounters();
        const txBefore = idbTxCount;
        const start = await beginRefresh(h0.prev, false);
        assert.equal(start.schoology?.ok, true);
        assert.equal(start.campus?.ok, true);
        const s = await readSnapshot(h0.prev, start.status, undefined, false, start.schoology);
        const next = await refreshCampus(s, start.status.portals?.campus, "campus", start.campus);
        await repository.confirmAccess(start.status.account, start.status.sessionExpires, await repository.generation(), () => true, true, start.status.portals?.campus?.selected);
        assert.ok(next.courses.length > 0);
        warm0IdbTx = idbTxCount - txBefore;
        warm0Stats = h0.counters();
      })),
      ...warm0Stats,
      idbTxCount: warm0IdbTx,
    };

    let coldStats: ReturnType<typeof h0.counters> | undefined;
    results.refresh_cold_schoology_0ms = {
      ...(await measureAsync(2, 15, async () => {
        await repository.clear();
        h0.resetCounters();
        const st = await api<Status>("status");
        const snap = await readSnapshot(emptyState(), st, { key: "fixture", secret: "fixture-secret" });
        assert.ok(snap.courses.length > 0);
        coldStats = h0.counters();
      })),
      ...coldStats,
    };

    const h15 = await runWorkerHarness(15);
    let warm15Stats: ReturnType<typeof h15.counters> | undefined;
    results.refresh_warm_combined_15ms = {
      ...(await measureAsync(2, 15, async () => {
        h15.resetCounters();
        const start = await beginRefresh(h15.prev, false);
        const s = await readSnapshot(h15.prev, start.status, undefined, false, start.schoology);
        await refreshCampus(s, start.status.portals?.campus, "campus", start.campus);
        await repository.confirmAccess(start.status.account, start.status.sessionExpires, await repository.generation(), () => true, true, start.status.portals?.campus?.selected);
        warm15Stats = h15.counters();
      })),
      ...warm15Stats,
    };
  } finally {
    globalThis.fetch = realFetch;
  }

  console.log(JSON.stringify(results));
}

void main();
`;

async function runCoreBenchmarks() {
  await mkdir(".local-test", { recursive: true });
  const tmpDir = await mkdtemp(resolve(".local-test/bench-core-"));
  const outMjs = join(tmpDir, "runner.mjs");
  try {
    await esbuild({
      stdin: {
        contents: coreRunnerSource,
        resolveDir: webDir,
        loader: "ts",
        sourcefile: "bench-runner.ts",
      },
      bundle: true,
      platform: "node",
      format: "esm",
      outfile: outMjs,
      packages: "external",
      logLevel: "silent",
    });
    const out = execFileSync(process.execPath, [outMjs], {
      cwd: webDir,
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    });
    return JSON.parse(out.trim().split("\n").at(-1));
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

async function runBrowserBenchmarks() {
  const port = 8911;
  const base = `https://localhost:${port}`;
  await mkdir(".local-test", { recursive: true });
  const directory = await mkdtemp(".local-test/bench-browser-");
  const assets = resolve(directory, "dist");
  await cp("dist", assets, { recursive: true });
  await cp("package.json", resolve(directory, "package.json"));

  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
      "-keyout",
      directory + "/localhost.key",
      "-out",
      directory + "/localhost.crt",
    ],
    { stdio: "ignore" },
  );

  let server;
  let serverClosed;
  let browser;
  let log = "";

  try {
    server = spawn(
      "node",
      [
        "node_modules/wrangler/bin/wrangler.js",
        "dev",
        "--config",
        "wrangler.test.jsonc",
        "--port",
        String(port),
        "--inspector-port",
        String(port + 1000),
        "--assets",
        assets,
        "--ip",
        "127.0.0.1",
        "--local-protocol",
        "https",
        "--https-cert-path",
        directory + "/localhost.crt",
        "--https-key-path",
        directory + "/localhost.key",
        "--persist-to",
        directory + "/state",
      ],
      {
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      },
    );
    serverClosed = new Promise((resolveExit) => server.once("close", resolveExit));
    for (const stream of [server.stdout, server.stderr])
      stream.on("data", (chunk) => {
        log += chunk;
      });
    const prevReject = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    let ready = false;
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(base + "/api/status")).ok) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    if (prevReject === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = prevReject;
    if (!ready) throw new Error("Wrangler did not start: " + log.slice(-1000));

    const publicKey = execFileSync("openssl", [
      "x509",
      "-in",
      directory + "/localhost.crt",
      "-pubkey",
      "-noout",
    ]);
    const spki = execFileSync("openssl", ["pkey", "-pubin", "-outform", "DER"], {
      input: publicKey,
    });
    const certificatePin = createHash("sha256").update(spki).digest("base64");
    const executablePath = await resolveChromiumExecutable();
    browser = await chromium.launch({
      executablePath,
      args: [
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--ignore-certificate-errors-spki-list=" + certificatePin,
      ],
    });

    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      ignoreHTTPSErrors: true,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);

    await page.addInitScript(() => {
      let txCount = 0;
      const origTx = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (...txArgs) {
        txCount++;
        return origTx.apply(this, txArgs);
      };
      const marks = {
        firstGradesMs: null,
        firstGradesPaintMs: null,
        idbTxAtFirstGrades: 0,
        settledMs: null,
        idbTxAtSettled: 0,
      };
      (window).__bench = {
        get idbTxCount() {
          return txCount;
        },
        resetTx() {
          txCount = 0;
        },
        marks,
      };
      let seenGrades = false;
      const checkState = () => {
        if (!seenGrades) {
          const grade = document.querySelector(".courses .course .grade");
          if (grade && grade.textContent && grade.textContent.trim().length > 0) {
            seenGrades = true;
            marks.firstGradesMs = performance.now();
            marks.idbTxAtFirstGrades = txCount;
            requestAnimationFrame(() => {
              marks.firstGradesPaintMs = performance.now();
            });
          }
        }
        if (marks.settledMs === null) {
          const btn = document.querySelector(".desktop-refresh");
          if (btn && !btn.hasAttribute("disabled")) {
            marks.settledMs = performance.now();
            marks.idbTxAtSettled = txCount;
          }
        }
      };
      const observer = new MutationObserver(checkState);
      const startObserver = () => {
        if (!document.documentElement) return false;
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["disabled"],
        });
        checkState();
        return true;
      };
      if (!startObserver()) {
        const docObs = new MutationObserver(() => {
          if (startObserver()) docObs.disconnect();
        });
        docObs.observe(document, { childList: true });
      }
      document.addEventListener("DOMContentLoaded", checkState);
    });

    await page.goto(base);
    await page.getByLabel("App password", { exact: true }).fill("synthetic-owner-password-for-tests-only");
    await page.getByRole("button", { name: "Unlock app", exact: true }).click();
    const connection = page.getByRole("dialog", { name: "Connect your grades" });
    await connection.waitFor();
    await connection.getByLabel("Schoology API key", { exact: true }).fill("fixture");
    await connection.getByLabel("Schoology API secret", { exact: true }).fill("fixture-secret");
    await connection.getByRole("button", { name: "Connect Schoology", exact: true }).click();
    const classesDialog = page.getByRole("dialog", { name: "Classes and GPA" });
    await classesDialog.waitFor();
    await classesDialog.getByRole("button", { name: "Continue", exact: true }).click();
    const appearanceDialog = page.getByRole("dialog", { name: "Appearance" });
    await appearanceDialog.waitFor();
    await appearanceDialog.getByRole("button", { name: "Continue", exact: true }).click();
    const installDialog = page.getByRole("dialog", { name: "Add to Home Screen" });
    await installDialog.waitFor();
    await installDialog.getByRole("button", { name: "View my grades", exact: true }).click();
    await page.locator(".courses .course").first().waitFor();
    await page.waitForFunction(() => !document.querySelector(".desktop-refresh")?.hasAttribute("disabled"));
    await page.evaluate(async () => {
      if ("serviceWorker" in navigator) {
        await navigator.serviceWorker.ready;
      }
    });
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => !document.querySelector(".desktop-refresh")?.hasAttribute("disabled"));
    const swControlled = await page.evaluate(() => !!navigator.serviceWorker?.controller);

    // Enrich the saved snapshot in IDB with realistic heavy assignments, history, and ~800 KB metadata
    const heavySnapshot = await page.evaluate(async () => {
      const db = await new Promise((resolveDb, rejectDb) => {
        const req = indexedDB.open("gradeviewer", 1);
        req.onsuccess = () => resolveDb(req.result);
        req.onerror = () => rejectDb(req.error);
      });
      const tx = db.transaction("state", "readonly");
      const store = tx.objectStore("state");
      const getKey = (k) =>
        new Promise((res) => {
          const r = store.get(k);
          r.onsuccess = () => res(r.result);
        });
      const active = await getKey("active");
      const access = await getKey("access");
      const metaKey = await getKey("schoology-metadata");
      const metadata = metaKey ?? active.metadata ?? {};
      const pad = "Synthetic curriculum standards, rubric criteria, and assignment feedback. ".repeat(14);
      const courses = active.courses.map((course) => {
        const nextCourse = structuredClone(course);
        if (nextCourse.term.id === "p1" || nextCourse.term.id === "p2") {
          const baseAssignments = nextCourse.assignments;
          const expanded = [];
          for (let i = 0; i < 40; i++) {
            const tmpl = baseAssignments[i % Math.max(1, baseAssignments.length)];
            expanded.push({
              ...tmpl,
              id: tmpl.id + ":bench:" + i,
              title: tmpl.title + " #" + i,
            });
          }
          nextCourse.assignments = expanded;
        }
        if (nextCourse.term.id === "p3") {
          const now = Date.now();
          nextCourse.history = Array.from({ length: 30 }, (_, i) => ({
            id: "bench-obs-" + nextCourse.id + "-" + i,
            date: now - (30 - i) * 86400_000,
            grade: { percent: 89 + (i % 6) * 0.7 },
            provider: "schoology",
          }));
        }
        return nextCourse;
      });
      const keys = Object.keys(metadata);
      for (const k of keys) {
        const entry = metadata[k];
        entry.payload.section.description = pad.repeat(20);
        entry.payload.items = Array.from({ length: 120 }, (_, i) => ({
          ...(entry.payload.items[i % Math.max(1, entry.payload.items.length)] ?? { id: String(i), title: "Item " + i }),
          description: pad,
        }));
      }
      db.close();
      return {
        active: { ...active, courses, metadata },
        access,
        metadataBytes: JSON.stringify(metadata).length,
      };
    });

    const seedHeavyIdb = async () => {
      await page.evaluate(async ({ active, access }) => {
        const now = Date.now();
        const seededMetadata = structuredClone(active.metadata);
        for (const k of Object.keys(seededMetadata)) seededMetadata[k].fetched = now;
        const db = await new Promise((resolveDb, rejectDb) => {
          const req = indexedDB.open("gradeviewer", 1);
          req.onsuccess = () => resolveDb(req.result);
          req.onerror = () => rejectDb(req.error);
        });
        const tx = db.transaction("state", "readwrite");
        const store = tx.objectStore("state");
        const hasSplitMeta = await new Promise((res) => {
          const r = store.get("schoology-metadata");
          r.onsuccess = () => res(r.result !== undefined);
        });
        if (hasSplitMeta) {
          const { metadata: _omit, ...lean } = active;
          const idx = Object.fromEntries(
            Object.entries(seededMetadata).map(([k, v]) => [k, { account: v.account, fetched: v.fetched }]),
          );
          store.put(lean, "active");
          store.put(seededMetadata, "schoology-metadata");
          store.put(idx, "schoology-metadata-index");
        } else {
          store.put({ ...active, metadata: seededMetadata }, "active");
        }
        if (access) store.put({ ...access, expires: now + 3600_000 }, "access");
        await new Promise((res, rej) => {
          tx.oncomplete = () => res();
          tx.onerror = () => rej(tx.error);
        });
        db.close();
      }, heavySnapshot);
    };

    const setFixtureDelay = async (ms) => {
      await context.request.post(base + "/api/fixture/delay", { data: { ms } });
    };

    // 1. Cached startup first grades (250ms upstream delay isolates cached render)
    await setFixtureDelay(250);
    const startupRawSamples = [];
    const startupPaintSamples = [];
    let startupTxCount = 0;
    for (let i = 0; i < 17; i++) {
      await seedHeavyIdb();
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => (window).__bench?.marks?.firstGradesPaintMs !== null);
      const m = await page.evaluate(() => (window).__bench.marks);
      await page.waitForFunction(() => !document.querySelector(".desktop-refresh")?.hasAttribute("disabled"));
      if (i >= 2) {
        startupRawSamples.push(m.firstGradesMs);
        startupPaintSamples.push(m.firstGradesPaintMs);
        startupTxCount = m.idbTxAtFirstGrades;
      }
    }

    // 2. Reload to fully settled (0ms upstream delay, warm metadata reuse)
    await setFixtureDelay(0);
    const reloadSettledSamples = [];
    let reloadTxCount = 0;
    let reloadNetworkCount = 0;
    for (let i = 0; i < 17; i++) {
      await seedHeavyIdb();
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => (window).__bench?.marks?.settledMs !== null);
      const info = await page.evaluate(() => ({
        settledMs: (window).__bench.marks.settledMs,
        tx: (window).__bench.marks.idbTxAtSettled,
        resources: performance.getEntriesByType("resource").length,
      }));
      if (i >= 2) {
        reloadSettledSamples.push(info.settledMs);
        reloadTxCount = info.tx;
        reloadNetworkCount = info.resources;
      }
    }

    // 3. Open course detail + GradeGraph rendered
    await seedHeavyIdb();
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => !document.querySelector(".desktop-refresh")?.hasAttribute("disabled"));
    const openCourseSamples = [];
    for (let i = 0; i < 17; i++) {
      const start = await page.evaluate(() => performance.now());
      await page.locator(".courses .course").first().click();
      await page.locator(".chart-line").waitFor();
      const elapsed = await page.evaluate((t0) => new Promise((res) => requestAnimationFrame(() => res(performance.now() - t0))), start);
      if (i >= 2) openCourseSamples.push(elapsed);
      await page.getByLabel("Close course", { exact: true }).click();
      await page.locator(".courses .course").first().waitFor();
    }

    // 4. What-if edit save latency
    await page.locator(".courses .course").first().click();
    await page.locator(".chart-line").waitFor();
    const whatIfSamples = [];
    for (let i = 0; i < 17; i++) {
      const menuTrigger = page.locator(".assignment .menu summary").first();
      await menuTrigger.click();
      await page.getByRole("button", { name: "Edit Grade", exact: true }).click();
      const scoreInput = page.getByLabel("Score", { exact: true });
      const nextScore = i % 2 === 0 ? "10" : "19";
      await scoreInput.fill(nextScore);
      const prevGradeText = await page.locator(".summary .grade").first().textContent();
      await page.evaluate(() => (window).__bench.resetTx());
      const t0 = await page.evaluate(() => performance.now());
      await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page.waitForFunction(
        (before) => {
          const el = document.querySelector(".summary .grade.what-if");
          return !!el && el.textContent !== before;
        },
        prevGradeText,
      );
      const info = await page.evaluate(
        (start) =>
          new Promise((res) =>
            requestAnimationFrame(() =>
              res({
                ms: performance.now() - start,
                tx: (window).__bench.idbTxCount,
              }),
            ),
          ),
        t0,
      );
      if (i >= 2) whatIfSamples.push(info);
    }

    await context.close();
    return {
      swControlled,
      metadataBytes: heavySnapshot.metadataBytes,
      browser_cached_startup_first_grades: {
        ...stats(startupPaintSamples),
        domMedian: stats(startupRawSamples).median,
        idbTxCount: startupTxCount,
      },
      browser_reload_to_settled: {
        ...stats(reloadSettledSamples),
        idbTxCount: reloadTxCount,
        resourceCount: reloadNetworkCount,
      },
      browser_open_course_and_graph: stats(openCourseSamples),
      browser_whatif_edit_save: {
        ...stats(whatIfSamples.map((x) => x.ms)),
        idbTxCount: whatIfSamples.at(-1)?.tx ?? 0,
      },
    };
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) {
      server.kill("SIGTERM");
      const timer = setTimeout(() => {
        try {
          process.kill(-server.pid, "SIGKILL");
        } catch {}
      }, 3000);
      await serverClosed.catch(() => {});
      clearTimeout(timer);
    }
    await rm(directory, { recursive: true, force: true });
  }
}

const report = {
  timestamp: new Date().toISOString(),
  node: process.version,
  platform: process.platform + "/" + process.arch,
  bundle: await bundleInfo(),
};
if (modeArg === "core" || modeArg === "all") {
  report.core = await runCoreBenchmarks();
}
if (modeArg === "browser" || modeArg === "all") {
  report.browser = await runBrowserBenchmarks();
}
if (jsonOut) {
  await mkdir(dirname(resolve(jsonOut)), { recursive: true });
  await writeFile(resolve(jsonOut), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
