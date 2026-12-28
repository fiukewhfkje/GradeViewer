import "fake-indexeddb/auto";
import { describe, it, expect, vi, afterEach } from "vitest";
import { campusChoices, campusStudent, parseCampus } from "../src/core/campus";
import type { Row } from "../src/core/parser";
import { portalHealth } from "../src/portal-health";
import { reconcile } from "../src/core/reconcile";
import {
  physicalKey,
  visibleCourses,
  descriptor,
  overall,
} from "../src/core/periods";
import {
  calculate,
  configuredCategoryWeights,
  hypothetical,
} from "../src/core/calculator";
import { gpaSemesters, estimateGpa } from "../src/core/gpa";
import { syntheticCourses } from "./schoology-fixture";
import { recentProgression } from "../src/core/progression";
import { PortalService, browserJar } from "../worker/portal";
import { ApiError } from "../worker/provider";
import {
  campusURL,
  campusEntryURL,
  observedCampusPortal,
} from "../worker/campus-url";
import type { PortalBinding, PortalBrowser } from "../worker/portal-browser";
import { portalBrowser } from "../worker/portal-browser";
import { seal, unseal, type Envelope } from "../worker/crypto";
import {
  campusSummary,
  campusDetail,
  campusPortal,
  campusState,
  campusCompositeFixture,
  campusBackfillFixture,
} from "./campus-fixture";
const now = Date.parse("2026-11-04T17:00:00Z");
const campusEntry =
  "https://fixture.infinitecampus.org/campus/SSO/fixture/portal/students?configID=1";
afterEach(() => vi.useRealTimers());
const parsed = () =>
  parseCampus(
    campusSummary,
    { "100": campusDetail },
    ["1:100"],
    "account",
    now,
  );
describe("selected IC normalization", () => {
  it("keeps calendar days local and preserves explicitly zoned score times", () => {
    const details = structuredClone(campusDetail);
    const assignment = details.details[0].categories[0].assignments[0];
    for (const [modified, expected] of [
      ["2026-10-21T00:00", new Date(2026, 9, 21).getTime()],
      ["2026-10-21T00:00:00Z", Date.parse("2026-10-21T00:00:00Z")],
      ["", new Date(2026, 9, 20).getTime()],
    ] as const) {
      assignment.scoreModifiedDate = modified;
      const courses = reconcile(
        parseCampus(campusSummary, { 100: details }, ["1:100"], "account", now),
        [],
        now,
      );
      expect(recentProgression(courses[0], courses, now)[0].date).toBe(expected);
    }
  });
  it("backfills dated semester events using task category options and explicit composite child weights", () => {
    const { summary, detail } = campusBackfillFixture();
    const before = JSON.stringify({ summary, detail });
    const sources = parseCampus(
      summary,
      { "100": detail },
      ["1:100"],
      "account",
      now,
    );
    const courses = reconcile(sources, [], now);
    const q1 = courses.find((c) => c.term.id === "501:1")!;
    const q2 = courses.find((c) => c.term.id === "502:1")!;
    const final = overall(q2, courses);
    expect([q1.method, q2.method]).toEqual([
      "weightedCategories",
      "weightedCategories",
    ]);
    expect([q1.term.weight, q2.term.weight]).toEqual([3, 4]);
    expect([calculate(q1), calculate(q2)]).toEqual([82, 96]);
    expect(configuredCategoryWeights(q2).total).toBe(1);
    expect([...configuredCategoryWeights(q2).weights.values()]).toEqual([
      0.4, 0.6,
    ]);
    const points = recentProgression(q2, courses, now);
    expect(points.map((p) => p.date)).toEqual(
      ["2026-09-10", "2026-09-20", "2026-09-25", "2026-10-05", "2026-10-20"]
        .map((day) => Date.parse(day + "T00:00:00"))
        .concat(now),
    );
    const expected = [50, 70, 82, (82 * 3 + 100 * 4) / 7, 90, 90];
    points.forEach((p, i) => expect(p.percent).toBeCloseTo(expected[i]));
    expect(points.slice(0, -1).every((p) => p.calculated)).toBe(true);
    expect(points.at(-1)?.calculated).toBe(false);
    expect(final.history).toHaveLength(1);
    expect(final.grade.percent).toBe(90);
    expect(JSON.stringify({ summary, detail })).toBe(before);
  });
  it("withholds composite backfill for missing/conflicting rules, invalid weights and incompatible totals", () => {
    for (const problem of [
      "missing",
      "negative",
      "conflicting",
      "baseline",
      "ambiguous",
    ]) {
      const { summary, detail } = campusBackfillFixture();
      const final = detail.details.find(
        (entry) => entry.task.termID === 502 && entry.task.taskID === 4,
      )!;
      if (problem === "missing") delete final.children![0].calculationWeight;
      if (problem === "negative") final.children![0].calculationWeight = -1;
      if (problem === "conflicting")
        detail.details[0].categories[0].isWeighted = false;
      if (problem === "baseline")
        summary[0].terms[1].courses[0].gradingTasks.find(
          (t) => t.taskID === 4,
        )!.progressPercent = 91;
      if (problem === "ambiguous") {
        const duplicate = { ...final.task, taskID: 6 };
        summary[0].terms[1].courses[0].gradingTasks.push(duplicate);
        detail.details.push({ ...structuredClone(final), task: duplicate });
      }
      const courses = reconcile(
        parseCampus(summary, { "100": detail }, ["1:100"], "account", now),
        [],
        now,
      );
      const q2 = courses.find((c) => c.term.id === "502:1")!;
      if (problem === "ambiguous") {
        expect(courses.every((c) => c.term.weight === undefined)).toBe(true);
        continue;
      }
      const points = recentProgression(q2, courses, now);
      if (problem === "conflicting") {
        expect(
          points.filter((p) => p.date < Date.parse("2026-10-02")),
          problem,
        ).toEqual([]);
      } else {
        expect(points, problem).toHaveLength(1);
        expect(points[0].calculated, problem).toBe(false);
      }
    }
  });
  it("maps Q2/Q4 Final tasks to semesters using their explicit child links", () => {
    const { summary, detail } = campusCompositeFixture();
    const courses = parseCampus(
      summary,
      { "100": detail },
      ["1:100"],
      "account",
      now,
    );
    const finals = courses.filter((c) => descriptor(c).kind === "semester");
    expect(finals.map((c) => descriptor(c).label)).toEqual(["S1", "S2"]);
    expect(finals[0].term.start).toBe(Date.parse("2026-08-15"));
    expect(finals[0].term.end).toBe(Date.parse("2026-12-18"));
    expect(finals[0].grade.percent).toBe(90);
    expect(finals[0].assignments).toEqual([]);
    expect(courses.every((c) => c.term.weight === undefined)).toBe(true);
    const current = visibleCourses(reconcile(courses), now)[0];
    expect(descriptor(current).label).toBe("Q2");
    expect(overall(current, courses).id).toBe(finals[0].id);
    for (const q of courses.filter((c) =>
      ["Q1", "Q2"].includes(descriptor(c).label),
    ))
      expect(overall(q, courses).id).toBe(finals[0].id);
    const schoology = syntheticCourses(now),
      term = gpaSemesters(schoology, now)[0];
    const result = estimateGpa([...schoology, ...courses], term, {
      weighting: "equal",
      courses: {},
    });
    expect(result.rows).toHaveLength(6);
    expect(
      result.rows.find((r) => r.title === "Synthetic IC-only course"),
    ).toMatchObject({ points: 3.67, reason: undefined });
  });
  it("withholds inferred semester spans for invalid child links", () => {
    for (const problem of [
      "missing",
      "duplicate",
      "foreign",
      "wrong-quarter",
      "self",
    ]) {
      const { summary, detail } = campusCompositeFixture();
      const final = detail.details.find(
        (entry) => entry.children?.length === 3,
      )!;
      if (problem === "missing") delete final.children;
      else if (problem === "duplicate")
        final.children!.push({ ...final.children![0] });
      else if (problem === "foreign") final.children![0].sectionID = 999;
      else if (problem === "wrong-quarter") final.children![0].termID = 503;
      else final.children![0].taskID = 4;
      const courses = parseCampus(
        summary,
        { "100": detail },
        ["1:100"],
        "account",
        now,
      );
      const s = courses.find((c) => c.term.id === "502:4")!;
      expect(s.term.start).toBeUndefined();
      expect(s.grade.percent).toBe(90);
      expect(
        gpaSemesters(courses, now).some((term) => term.course.id === s.id),
      ).toBe(true);
      const row = estimateGpa(
        [...syntheticCourses(now), ...courses],
        gpaSemesters(syntheticCourses(now), now)[0],
        { weighting: "equal", courses: {} },
      ).rows.find((r) => r.title === s.title);
      expect(row?.points).toBeUndefined();
    }
  });
  it("uses sectionID, scoped identities and normal calculator/GPA behavior", () => {
    expect(campusChoices(campusSummary)[0]).toMatchObject({
      id: "1:100",
      section: "100",
    });
    const source = parsed()[0];
    expect(calculate(source)).toBe(90);
    expect(source.grade).toEqual({ percent: 90, letter: "A-" });
    expect(
      hypothetical(source, {
        scores: { [source.assignments[0].id]: 10 },
        ignored: [],
        added: [],
      })?.percent,
    ).toBe(100);
    const term = gpaSemesters([source], now)[0];
    expect(
      estimateGpa([source], term, { weighting: "equal", courses: {} })
        .unweighted,
    ).toBe(3.67);
    const courses = reconcile([source], [], now);
    expect(courses[0].history[0].provider).toBe("campus");
    expect(physicalKey(source)).not.toBe("100");
    expect(
      visibleCourses([...syntheticCourses(now), ...courses], now).some(
        (x) => x.id === source.id,
      ),
    ).toBe(true);
  });
  it("includes IC in the existing GPA semester despite different instructional start dates, preserving Schoology keys", () => {
    const schoology = syntheticCourses(now),
      baseline = gpaSemesters(schoology, now)[0],
      courses = [...schoology, ...parsed()];
    expect(gpaSemesters(courses, now)).toHaveLength(
      gpaSemesters(schoology, now).length,
    );
    expect(gpaSemesters(courses, now)[0].id).toBe(baseline.id);
    expect(
      estimateGpa(courses, baseline, {
        weighting: "equal",
        courses: {},
      }).rows.some(
        (r) => r.title === "Synthetic IC-only course" && r.points === 3.67,
      ),
    ).toBe(true);
  });
  it("imports only selected courses and keeps real zero separate from posted grades", () => {
    expect(parseCampus(campusSummary, {}, [], "account")).toEqual([]);
    expect(parseCampus([], {}, ["1:100"], "account")).toEqual([]);
    const summary = structuredClone(campusSummary),
      task = summary[0].terms[0].courses[0].gradingTasks[0];
    Object.assign(task, {
      progressPercent: 0,
      progressScore: "F",
      percent: 99,
      score: "A",
    });
    expect(
      parseCampus(summary, { "100": campusDetail }, ["1:100"], "account")[0]
        .grade,
    ).toEqual({ percent: 0, letter: "F" });
  });
  it("honors an excused score even when exempt is false", () => {
    const details = structuredClone(campusDetail);
    const rows = details.details[0].categories[0].assignments;
    rows.push(
      Object.assign({}, rows[0], {
        objectSectionID: 8,
        scorePoints: 0,
        exempt: false,
        excused: true,
      }),
    );
    const [course] = parseCampus(
      campusSummary,
      { 100: details },
      ["1:100"],
      "account",
      now,
    );
    expect(calculate(course)).toBe(90);
  });
  it("rejects malformed summaries", () => {
    for (const input of [{}, "<html>login</html>", { schoolID: 1 }, null]) {
      expect(() => campusChoices(input)).toThrow();
    }
  });
  it("rejects malformed details", () => {
    for (const detail of [
      undefined,
      { details: null },
      {
        details: [
          {
            task: { termID: 5, taskID: 1 },
            categories: [{ name: "Invalid", assignments: [] }],
          },
        ],
      },
    ]) {
      expect(() =>
        parseCampus(campusSummary, { "100": detail }, ["1:100"], "account"),
      ).toThrow();
    }
  });
  it("requires student identity and refuses nested teacher identities", () => {
    expect(campusStudent({ personID: 101 })).toBe("101");
    expect(() => campusStudent([{ teacher: { personID: 101 } }])).toThrow(
      "campusIdentityUnsupported",
    );
    expect(() => campusStudent([])).toThrow();
  });
  it("calculates unweighted score percentages without raw-point/category reweighting", () => {
    for (const rules of ["category", "task"]) {
      const detail = structuredClone(campusDetail),
        cat = detail.details[0].categories[0];
      if (rules === "category") Object.assign(cat, { useScorePercent: true });
      else
        Object.assign(detail.details[0].task, {
          groupWeighted: false,
          usePercent: true,
        });
      cat.assignments.push({
        ...cat.assignments[0],
        objectSectionID: 8,
        scorePoints: 0,
        totalPoints: 100,
      });
      expect(
        calculate(
          parseCampus(
            campusSummary,
            { "100": detail },
            ["1:100"],
            "account",
          )[0],
        ),
        rules,
      ).toBe(45);
    }
  });
  it("uses unweighted points when Campus omits weights and weighting declarations", () => {
    const detail = structuredClone(campusDetail);
    const category = detail.details[0].categories[0] as Row;
    delete category.isWeighted;
    for (const weight of [undefined, 0, 20]) {
      category.weight = weight;
      const course = parseCampus(
        campusSummary,
        { "100": detail },
        ["1:100"],
        "account",
      )[0];
      expect(course.method).toBe(weight === 20 ? "unknown" : "points");
      expect(configuredCategoryWeights(course).weights.size).toBe(0);
      if (course.method === "points") expect(calculate(course)).toBe(90);
    }
  });
});
function harness(withBinding = false) {
  const data = new Map<string, unknown>();
  let selectedPortal: string | undefined = campusPortal;
  let browserState = campusState;
  const navigations: string[] = [];
  let browserCalls = 0,
    closed = 0;
  let identity: string | undefined = "101",
    studentNumber: string | undefined,
    duringProfile: (() => void) | undefined,
    failure = false,
    rosterFailure: ((request: Request) => Response) | undefined,
    gradesResponse: ((request: Request) => Response) | undefined,
    unavailable = false,
    malformed = false;
  let alarmAt: number | undefined;
  const calls: string[] = [];
  const storage = {
    get: async (k: string) => structuredClone(data.get(k)),
    put: async (key: string | Record<string, unknown>, value?: unknown) => {
      for (const [k, v] of typeof key === "string"
        ? ([[key, value]] as const)
        : Object.entries(key))
        data.set(k, structuredClone(v));
    },
    delete: async (keys: string | string[]) => {
      for (const key of [keys].flat()) data.delete(key);
    },
    async transaction(
      fn: (storage: DurableObjectTransaction) => Promise<unknown>,
    ) {
      return fn(this as unknown as DurableObjectTransaction);
    },
    setAlarm: async (at: number) => {
      alarmAt = at;
    },
  } as unknown as DurableObjectStorage;
  const upstream = async function (this: unknown, req: Request) {
    if (this !== undefined) throw new TypeError("Illegal invocation");
    const u = new URL(req.url);
    calls.push(u.pathname);
    expect(req.method).toBe("GET");
    expect(u.hostname).toBe("fixture.infinitecampus.org");
    expect(req.redirect).toBe("manual");
    if (failure) return Response.json({}, { status: 401 });
    if (u.pathname.endsWith("/roster")) {
      if (rosterFailure) return rosterFailure(req);
      return Response.json(
        identity ? { personID: identity } : [{ sectionID: 100 }],
      );
    }
    if (u.pathname.endsWith("/grades"))
      return gradesResponse?.(req) ??
        (unavailable
          ? Response.json({}, { status: 503 })
          : Response.json(campusSummary));
    if (u.pathname.endsWith("/detail/100"))
      return Response.json(malformed ? [] : campusDetail);
    return Response.json({}, { status: 404 });
  };
  class Service extends PortalService {
    protected async browser(): Promise<PortalBrowser> {
      browserCalls++;
      return {
        id: "synthetic-browser",
        state: async () => structuredClone(browserState),
        live: async () =>
          "https://live.browser.run/ui/view?mode=tab&synthetic=true",
        navigate: async (url) => {
          navigations.push(url);
        },
        studentPortal: async () => selectedPortal,
        studentNumber: async () => {
          duringProfile?.();
          return studentNumber;
        },
        url: () => campusPortal,
        ready: async () => {},
        close: async () => {
          closed++;
        },
      };
    }
  }
  const binding = withBinding
    ? ({
        devtools: {
          listTargets: async () => [
            {
              type: "page",
              url: selectedPortal ?? "https://www.infinitecampus.com/login",
            },
          ],
        },
        closeSession: async () => {
          closed++;
          return { status: "closed" };
        },
      } as unknown as PortalBinding)
    : undefined;
  return {
    service: new Service(
      storage,
      "synthetic-owner-password-123456",
      binding,
      upstream,
    ),
    data,
    calls,
    navigations,
    alarmAt: () => alarmAt,
    browserCalls: () => browserCalls,
    closed: () => closed,
    setBrowserState: (value: typeof campusState) => {
      browserState = value;
    },
    setStudentNumber: (value: string) => {
      identity = undefined;
      studentNumber = value;
    },
    duringProfile: (change?: () => void) => {
      duringProfile = change;
    },
    setUnavailable: (value: boolean) => {
      unavailable = value;
    },
    setRosterFailure: (response?: (request: Request) => Response) => {
      rosterFailure = response;
    },
    setGradesResponse: (response: (request: Request) => Response) => {
      gradesResponse = response;
    },
    selectPortal: (url?: string) => {
      selectedPortal = url;
    },
    changeIdentity: () => {
      identity = "202";
    },
    expire: () => {
      failure = true;
    },
    malform: () => {
      malformed = true;
    },
  };
}
describe("encrypted IC session and selected snapshots", () => {
  it.each([
    [false, 0],
    [undefined, 0],
    [true, 3],
  ] as const)(
    "reschedules saved IC sessions with keepConnected %s and %i failed checks",
    async (keepConnected, maintenanceFailures) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(now);
      const h = harness();
      await h.service.handle("start", { portal: campusPortal });
      await h.service.handle("finish");
      await h.service.handle("select", { selected: ["1:100"] });
      const key = "portal-campus";
      const password = "synthetic-owner-password-123456";
      const legacy = await unseal<{
        connection: {
          keepConnected?: boolean;
          nextMaintenance?: number;
          maintenanceFailures?: number;
        };
      }>(h.data.get(key) as Envelope, password);
      legacy.connection.keepConnected = keepConnected;
      legacy.connection.maintenanceFailures = maintenanceFailures;
      delete legacy.connection.nextMaintenance;
      h.data.set(key, await seal(legacy, password));
      h.calls.length = 0;
      const browsers = h.browserCalls();
      const status = await h.service.status();
      expect(status).toMatchObject({
        connected: true,
        selected: ["1:100"],
        maintenance: true,
        nextMaintenance: now + 20 * 60000,
      });
      expect(h.calls).toEqual([]);
      vi.setSystemTime(now + 60000);
      expect((await h.service.status()).nextMaintenance).toBe(
        status.nextMaintenance,
      );
      await expect(
        h.service.handle("maintenance", { enabled: false }),
      ).rejects.toThrow("portalMaintenanceAutomatic");
      expect(h.calls).toEqual([]);
      vi.setSystemTime(now + 20 * 60000);
      await h.service.expire();
      expect(h.calls).toEqual(["/campus/resources/portal/roster"]);
      expect(h.browserCalls()).toBe(browsers);
    },
  );
  it("keeps the IC alarm scheduled through an outage and resumes the 20-minute cadence", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const h = harness();
    await h.service.handle("start", { portal: campusPortal });
    await h.service.handle("finish");
    await h.service.handle("select", { selected: ["1:100"] });
    const browsers = h.browserCalls();
    h.calls.length = 0;
    h.setRosterFailure(
      () =>
        new Response(null, {
          status: 502,
          headers: { "Set-Cookie": "JSESSIONID=; Path=/campus; Max-Age=0" },
        }),
    );

    for (const [due, next] of [
      [20, 25],
      [25, 35],
      [35, 55],
      [55, 75],
    ]) {
      vi.setSystemTime(now + due * 60000);
      await h.service.expire();
      expect(h.alarmAt()).toBe(now + next * 60000);
    }
    expect(h.calls).toEqual(Array(4).fill("/campus/resources/portal/roster"));
    const delayed = await h.service.status();
    expect(delayed).toMatchObject({
      needsReconnect: false,
      nextMaintenance: now + 75 * 60000,
      recentOutage: "unavailable",
    });
    expect(portalHealth(delayed, "campus").label).toBe("Check delayed");
    h.setRosterFailure(
      () =>
        new Response(null, {
          status: 429,
          headers: { "Retry-After": "1800" },
        }),
    );
    vi.setSystemTime(now + 75 * 60000);
    await h.service.expire();
    expect(h.alarmAt()).toBe(now + 105 * 60000);
    h.setRosterFailure((request) =>
      request.headers.get("Cookie") === "JSESSIONID=synthetic-session"
        ? Response.json({ personID: "101" })
        : new Response(null, { status: 401 }),
    );
    vi.setSystemTime(now + 105 * 60000);
    await h.service.expire();
    expect(await h.service.status()).toMatchObject({
      needsReconnect: false,
      selected: ["1:100"],
      lastKeepalive: now + 105 * 60000,
      nextMaintenance: now + 125 * 60000,
    });
    expect(h.browserCalls()).toBe(browsers);
    h.setRosterFailure();
    for (let due = 125; due <= 765; due += 20) {
      vi.setSystemTime(now + due * 60000);
      await h.service.expire();
    }
    expect(
      (await h.service.status()).diagnostics?.events.every(
        (event) => event.type === "httpSuccess",
      ),
    ).toBe(true);
    expect(h.data.get("campus-diagnostics")).toMatchObject({
      incidentHistory: [
        { type: "connected" },
        ...Array.from({ length: 4 }, () => ({
          type: "failure",
          trigger: "alarm",
          stage: "profile",
          httpStatus: 502,
        })),
        { type: "failure", httpStatus: 429 },
      ],
    });
  });
  it("reports Campus maintenance and preserves the saved connection if reconnect is attempted during it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const h = harness();
    await h.service.handle("start", { portal: campusPortal });
    await h.service.handle("finish");
    await h.service.handle("select", { selected: ["1:100"] });
    const browsers = h.browserCalls();
    h.setRosterFailure(
      () =>
        new Response("<title>Infinite Campus: Scheduled Maintenance</title>", {
          status: 503,
          headers: { "Content-Type": "text/html" },
        }),
    );
    vi.setSystemTime(now + 20 * 60000);
    await h.service.expire();
    vi.setSystemTime(now + 40 * 60000);
    await expect(h.service.handle("start")).rejects.toMatchObject({
      status: 503,
      code: "campusMaintenance",
    });
    expect(h.browserCalls()).toBe(browsers);
    expect(await h.service.status()).toMatchObject({
      connected: true,
      needsReconnect: false,
      selected: ["1:100"],
      recentOutage: "maintenance",
    });
    h.setRosterFailure(() => new Response(null, { status: 401 }));
    vi.setSystemTime(now + 41 * 60000);
    await h.service.expire();
    expect(await h.service.status()).toMatchObject({
      needsReconnect: true,
      recentOutage: "maintenance",
    });
    await h.service.handle("start");
    expect(h.browserCalls()).toBe(browsers + 1);
    h.setRosterFailure();
    await h.service.handle("finish");
    expect(await h.service.status()).toMatchObject({
      needsReconnect: false,
      selected: ["1:100"],
      recentOutage: undefined,
      nextMaintenance: now + 61 * 60000,
    });
  });
  it.each([false, true])(
    "checks IC at 20 minutes without a browser or grade freshness change (profile-bound %s)",
    async (profileBound) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(now);
      const h = harness();
      if (profileBound) h.setStudentNumber("123456");
      await h.service.handle("start", { portal: campusPortal });
      await h.service.handle("finish");
      await h.service.handle("select", { selected: ["1:100"] });
      expect(await h.service.status()).toMatchObject({
        maintenance: true,
        nextMaintenance: now + 20 * 60000,
      });
      const verified = (await h.service.status()).lastVerified,
        browsers = h.browserCalls();
      h.calls.length = 0;
      vi.setSystemTime(now + 19 * 60000);
      await h.service.expire();
      expect(h.calls).toEqual([]);
      vi.setSystemTime(now + 20 * 60000);
      await h.service.expire();
      expect(h.calls).toEqual([
        "/campus/resources/portal/roster",
        ...(profileBound ? ["/campus/resources/portal/grades"] : []),
      ]);
      expect(h.browserCalls()).toBe(browsers);
      expect((await h.service.status()).diagnostics?.backgroundChecks).toBe(1);
      expect(await h.service.status()).toMatchObject({
        selected: ["1:100"],
        maintenance: true,
        lastVerified: verified,
        lastKeepalive: now + 20 * 60000,
        nextMaintenance: now + 40 * 60000,
      });
      h.expire();
      vi.setSystemTime(now + 40 * 60000);
      await h.service.expire();
      expect(await h.service.status()).toMatchObject({
        needsReconnect: true,
        nextMaintenance: undefined,
        selected: ["1:100"],
      });
      h.calls.length = 0;
      vi.setSystemTime(now + 90 * 60000);
      await h.service.expire();
      expect(h.calls).toEqual([]);
      expect(h.browserCalls()).toBe(browsers);
    },
  );
  it.each([
    ["429: Browser time limit exceeded for today", "portalBrowserDailyLimit"],
    ["429: Too many requests", "portalBrowserRateLimited"],
  ])("classifies Browser Run launch failure %s", async (message, code) => {
    const binding = {
      acquire: async () => {
        throw new Error(message);
      },
    } as unknown as PortalBinding;
    await expect(portalBrowser(binding)).rejects.toMatchObject({
      code,
      status: 429,
      retryAfter: expect.any(Number),
    });
  });
  it("waits at district sign-in, then verifies the short Campus home and closes the same browser", async () => {
    const h = harness(true);
    const { attempt } = (await h.service.handle("start")) as {
      attempt: string;
    };
    await h.service.expire();
    expect(h.browserCalls()).toBe(1);
    expect(h.calls).toEqual([]);
    expect(await h.service.handle("progress", { attempt })).toEqual({
      state: "waiting",
    });
    await expect(
      h.service.handle("progress", { attempt: "another-attempt" }),
    ).rejects.toThrow("portalSignInExpired");
    expect(h.closed()).toBe(0);

    h.selectPortal(new URL("/campus/nav-wrapper", campusPortal).href);
    h.setStudentNumber("123456");
    h.setUnavailable(true);
    await h.service.expire();
    await expect(h.service.handle("progress", { attempt })).rejects.toThrow(
      "portalVerificationUnavailable",
    );
    expect((await h.service.status()).connected).toBe(false);
    expect(h.closed()).toBe(0);

    h.setUnavailable(false);
    await h.service.handle("progress", { attempt, retry: true });
    await h.service.expire();
    expect(h.closed()).toBe(1);
    expect(await h.service.handle("progress", { attempt })).toMatchObject({
      state: "connected",
      firstConnection: true,
    });
    await h.service.handle("select", { selected: ["1:100"] });
    expect(await h.service.handle("snapshot")).toMatchObject({
      courses: [expect.anything()],
    });

    const reconnect = (await h.service.handle("start")) as { attempt: string };
    h.setStudentNumber("234567");
    await h.service.expire();
    await expect(
      h.service.handle("progress", { attempt: reconnect.attempt }),
    ).rejects.toThrow("portalAccountChanged");
    expect((await h.service.status()).selected).toEqual(["1:100"]);
    h.setStudentNumber("123456");
    await h.service.handle("progress", {
      attempt: reconnect.attempt,
      retry: true,
    });
    await h.service.expire();
    expect(
      await h.service.handle("progress", { attempt: reconnect.attempt }),
    ).toMatchObject({
      state: "connected",
      firstConnection: false,
      selected: ["1:100"],
    });
    expect(h.closed()).toBe(2);
  });
  it("retains a rotated roster cookie for the next profile-bound refresh", async () => {
    const h = harness(true);
    h.setStudentNumber("123456");
    await h.service.handle("start", { portal: campusPortal });
    await h.service.handle("finish");
    h.setRosterFailure(() =>
      Response.json([{ sectionID: 100 }], {
        headers: {
          "Set-Cookie": "JSESSIONID=synthetic-rotated; Path=/campus; Secure",
        },
      }),
    );
    await h.service.handle("select", { selected: ["1:100"] });
    h.setRosterFailure((request) => {
      expect(request.headers.get("Cookie")).toContain(
        "JSESSIONID=synthetic-rotated",
      );
      return Response.json({ studentNumber: "123456" });
    });
    expect(await h.service.handle("snapshot")).toMatchObject({
      courses: [expect.anything()],
    });
  });
  it.each(["snapshot", "maintenance"])(
    "discards IC cookies from a rejected identity during %s before the next roster read",
    async (action) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(now);
      const h = harness(true);
      h.setStudentNumber("123456");
      await h.service.handle("start", { portal: campusPortal });
      await h.service.handle("finish");
      await h.service.handle("select", { selected: ["1:100"] });
      const saved = async () =>
        (await unseal<{ connection: { jar: unknown; state: unknown } }>(
          h.data.get("portal-campus") as Envelope,
          "synthetic-owner-password-123456",
        )).connection;
      const before = await saved();
      const rejected = "synthetic-other-student-session";
      h.setRosterFailure(() => Response.json({ studentNumber: "234567" }, {
        headers: { "Set-Cookie": "JSESSIONID=" + rejected + "; Path=/campus; Secure" },
      }));
      h.calls.length = 0;
      if (action === "snapshot") {
        await expect(h.service.handle("snapshot")).rejects.toMatchObject({
          code: "portalAccountChanged",
        });
      } else {
        vi.setSystemTime(now + 20 * 60_000);
        await h.service.expire();
        expect((await h.service.status()).needsReconnect).toBe(true);
        expect((await h.service.status()).diagnostics?.currentFailure?.code)
          .toBe("portalAccountChanged");
      }
      expect(h.calls).toEqual(["/campus/resources/portal/roster"]);
      expect(await saved()).toMatchObject({ jar: before.jar, state: before.state });
      const noIdentity = vi.fn((request: Request) => {
        expect(request.headers.get("Cookie")).toContain(campusState.cookies[0].value);
        expect(request.headers.get("Cookie")).not.toContain(rejected);
        return Response.json([{ sectionID: 100 }]);
      });
      h.setRosterFailure(noIdentity);
      expect(await h.service.handle("snapshot")).toMatchObject({
        courses: [expect.objectContaining({ grade: expect.anything() })],
      });
      expect(noIdentity).toHaveBeenCalledOnce();
    },
  );
  it.each(["sign-in", "recovery"])(
    "keeps cookies rotated by profile-bound IC grade reads during %s",
    async (action) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(now);
      const h = harness(true);
      h.setStudentNumber("123456");
      await h.service.handle("start", { portal: campusPortal });
      h.data.set("portal-campus-entry", campusEntry);
      const original = campusState.cookies[0].value;
      const captured = action === "sign-in" ? original : "synthetic-browser-recovered";
      if (action === "recovery") {
        await h.service.handle("finish");
        await h.service.handle("select", { selected: ["1:100"] });
        const restored = structuredClone(campusState);
        restored.cookies[0].value = captured;
        h.setBrowserState(restored);
        h.setRosterFailure((request) =>
          request.headers.get("Cookie")?.includes("JSESSIONID=" + original)
            ? new Response(null, { status: 401 })
            : Response.json([{ sectionID: 100 }]),
        );
      }
      const rotated = "synthetic-grade-rotated";
      let issued = false;
      h.setGradesResponse((request) => {
        const cookie = request.headers.get("Cookie") ?? "";
        if (!issued && cookie.includes("JSESSIONID=" + captured)) {
          issued = true;
          return Response.json(campusSummary, {
            headers: { "Set-Cookie": "JSESSIONID=" + rotated + "; Path=/campus; Secure" },
          });
        }
        return cookie.includes("JSESSIONID=" + rotated)
          ? Response.json(campusSummary)
          : new Response(null, { status: 401 });
      });
      if (action === "sign-in") {
        await h.service.handle("finish");
        await h.service.handle("select", { selected: ["1:100"] });
      } else {
        vi.setSystemTime(now + 20 * 60_000);
        await h.service.expire();
        expect((await h.service.status()).diagnostics?.recoveriesSucceeded).toBe(1);
      }
      expect(issued).toBe(true);
      expect(await h.service.handle("snapshot")).toMatchObject({
        courses: [expect.objectContaining({ grade: expect.anything() })],
      });
    },
  );
  it("rejects a district session change during profile capture and saves the verified browser cookies", async () => {
    const h = harness(true);
    h.setStudentNumber("123456");
    await h.service.handle("start", { portal: campusPortal });
    const switched = structuredClone(campusState);
    switched.cookies[0].value = "synthetic-switched";
    h.duringProfile(() => {
      h.setBrowserState(switched);
      h.setStudentNumber("234567");
    });
    await expect(h.service.handle("finish")).rejects.toThrow(
      "portalSessionUnverified",
    );
    expect(h.calls).toEqual([]);
    expect((await h.service.status()).connected).toBe(false);

    h.duringProfile();
    h.setBrowserState(campusState);
    h.setStudentNumber("123456");
    h.setRosterFailure((request) => {
      expect(request.headers.get("Cookie")).toContain(
        campusState.cookies[0].value,
      );
      return Response.json([{ sectionID: 100 }], {
        headers: {
          "Set-Cookie": "JSESSIONID=synthetic-probe; Path=/campus; Secure",
        },
      });
    });
    expect(await h.service.handle("finish")).toMatchObject({
      state: "connected",
    });
    const saved = await unseal<{
      connection: {
        profileAccount: string;
        state: typeof campusState;
        jar: { cookies: { value: string }[] };
      };
    }>(
      h.data.get("portal-campus") as Envelope,
      "synthetic-owner-password-123456",
    );
    expect(saved.connection.profileAccount).toBeTruthy();
    expect(saved.connection.state.cookies).toContainEqual(
      campusState.cookies[0],
    );
    expect(
      saved.connection.jar.cookies.map((cookie) => cookie.value),
    ).toContain(campusState.cookies[0].value);
    expect(
      saved.connection.jar.cookies.map((cookie) => cookie.value),
    ).not.toContain("synthetic-probe");
  });
  it.each([
    [403, "portalAccessDenied"],
    [502, "portalUnavailable"],
    [503, "portalUnavailable"],
  ])(
    "keeps a profile-bound selection and skips recovery after roster HTTP %i",
    async (status, code) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(now);
      const h = harness(true);
      h.setStudentNumber("123456");
      await h.service.handle("start", { portal: campusPortal });
      h.data.set("portal-campus-entry", campusEntry);
      await h.service.handle("finish");
      await h.service.handle("select", { selected: ["1:100"] });
      const { lastVerified } = await h.service.status();
      const browsers = h.browserCalls();
      h.calls.length = 0;
      h.setRosterFailure(() => new Response(null, { status }));
      vi.setSystemTime(now + 20 * 60_000);
      await h.service.expire();
      expect(h.calls).toEqual(["/campus/resources/portal/roster"]);
      expect(h.browserCalls()).toBe(browsers);
      await expect(h.service.handle("snapshot")).rejects.toMatchObject({
        code,
      });
      expect(h.browserCalls()).toBe(browsers);
      expect(await h.service.status()).toMatchObject({
        lastVerified,
        selected: ["1:100"],
      });
    },
  );
  it("rejects multiple identifiable roster students before reading grades", async () => {
    const h = harness(true);
    h.setStudentNumber("123456");
    await h.service.handle("start", { portal: campusPortal });
    await h.service.handle("finish");
    h.calls.length = 0;
    h.setRosterFailure(() =>
      Response.json([
        { studentNumber: "123456", personID: "101" },
        { student: { studentNumber: "234567", personID: "202" } },
      ]),
    );
    await expect(h.service.handle("snapshot")).rejects.toMatchObject({
      status: 409,
      code: "portalMultipleStudents",
    });
    expect(h.calls).toEqual(["/campus/resources/portal/roster"]);
  });
  it("stages sign-in, verifies identity, encrypts cookies and reads only selected sectionID details", async () => {
    const h = harness();
    await h.service.handle("start", { portal: campusPortal });
    expect((await h.service.status()).connected).toBe(false);
    await expect(h.service.handle("courses")).rejects.toThrow(
      "portalConnectRequired",
    );
    expect((await h.service.status()).needsReconnect).toBe(false);
    await h.service.handle("finish");
    expect((await h.service.status()).connected).toBe(true);
    expect(JSON.stringify([...h.data.values()])).not.toContain(
      "synthetic-session",
    );
    await h.service.handle("select", { selected: ["1:100"] });
    expect(
      ((await h.service.handle("snapshot")) as { courses: unknown[] }).courses,
    ).toHaveLength(1);
    expect(h.calls).toContain("/campus/resources/portal/grades/detail/100");
    expect(h.calls.some((x) => x.includes("wrong-detail-id"))).toBe(false);
    await h.service.handle("disconnect");
    expect((await h.service.status()).connected).toBe(false);
  });
  it("silently recovers a rejected IC session after gateway errors without changing grade freshness", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const h = harness();
    await h.service.handle("start", { portal: campusPortal });
    h.data.set("portal-campus-entry", campusEntry);
    await h.service.handle("finish");
    await h.service.handle("select", { selected: ["1:100"] });
    const lastVerified = (await h.service.status()).lastVerified;
    const browsers = h.browserCalls(),
      closed = h.closed();
    const recovered = structuredClone(campusState);
    recovered.cookies[0].value = "synthetic-renewed";
    h.setBrowserState(recovered);
    h.setRosterFailure(() => new Response(null, { status: 502 }));
    vi.setSystemTime(now + 20 * 60000);
    await h.service.expire();
    expect(h.browserCalls()).toBe(browsers);
    h.setRosterFailure((request) =>
      request.headers.get("Cookie") === "JSESSIONID=synthetic-renewed"
        ? Response.json({ personID: "101" })
        : new Response(null, { status: 401 }),
    );
    vi.setSystemTime(now + 25 * 60000);
    await h.service.expire();
    expect(h.browserCalls()).toBe(browsers + 1);
    expect(h.closed()).toBe(closed + 1);
    expect(h.navigations.at(-1)).toBe(campusEntry);
    expect(await h.service.status()).toMatchObject({
      needsReconnect: false,
      selected: ["1:100"],
      lastVerified,
      nextMaintenance: now + 45 * 60000,
      diagnostics: { recoveriesAttempted: 1, recoveriesSucceeded: 1 },
    });
    expect(await h.service.handle("snapshot")).toMatchObject({
      courses: [expect.any(Object)],
    });
  });
  it("defers foreground IC recovery and preserves the connection if SSO returns a different student", async () => {
    const h = harness();
    await h.service.handle("start", { portal: campusPortal });
    h.data.set("portal-campus-entry", campusEntry);
    await h.service.handle("finish");
    await h.service.handle("select", { selected: ["1:100"] });
    const before = h.browserCalls(),
      closed = h.closed();
    const wrong = structuredClone(campusState);
    wrong.cookies[0].value = "synthetic-wrong-account";
    h.setBrowserState(wrong);
    h.setRosterFailure((request) =>
      request.headers.get("Cookie") === "JSESSIONID=synthetic-wrong-account"
        ? Response.json({ personID: "202" })
        : new Response(null, { status: 401 }),
    );
    await expect(h.service.handle("snapshot")).rejects.toThrow(
      "portalSignInRequired",
    );
    expect(h.browserCalls()).toBe(before);
    expect(await h.service.status()).toMatchObject({
      needsReconnect: false,
      nextMaintenance: expect.any(Number),
    });
    await h.service.expire();
    expect(h.browserCalls()).toBe(before + 1);
    expect(h.closed()).toBe(closed + 1);
    await expect(h.service.handle("snapshot")).rejects.toThrow(
      "portalSignInRequired",
    );
    await h.service.expire();
    expect(h.browserCalls()).toBe(before + 1);
    expect(await h.service.status()).toMatchObject({
      connected: true,
      needsReconnect: true,
      selected: ["1:100"],
    });
    await h.service.handle("start");
    expect(h.browserCalls()).toBe(before + 2);
    expect(h.navigations.at(-1)).toBe(campusEntry);
    await h.service.handle("cancel");
  });
  it("rejects a partial grade summary before it can clear selected courses", async () => {
    const h = harness();
    await h.service.handle("start", { portal: campusPortal });
    await h.service.handle("finish");
    await h.service.handle("select", { selected: ["1:100"] });
    h.setGradesResponse(() => Response.json([], { status: 206 }));
    await expect(h.service.handle("snapshot")).rejects.toThrow(
      "portalUnavailable",
    );
  });
  it("rejects account changes and malformed selected details", async () => {
    const h = harness();
    await h.service.handle("start", { portal: campusPortal });
    await h.service.handle("finish");
    await h.service.handle("select", { selected: ["1:100"] });
    h.malform();
    await expect(h.service.handle("snapshot")).rejects.toThrow();
    h.changeIdentity();
    await expect(h.service.handle("courses")).rejects.toThrow(
      "portalAccountChanged",
    );
    expect((await h.service.status()).selected).toEqual(["1:100"]);
  });
  it("rejects unsafe district URLs", () => {
    for (const url of [
      "http://fixture.infinitecampus.org/campus/portal/students/x.jsp",
      "https://evil.test/campus/portal/students/x.jsp",
      "https://localhost/campus/portal/students/x.jsp",
      "https://fixture.infinitecampus.org/campus/portal/students/x.jsp?token=bad",
    ]) {
      expect(() => campusURL(url)).toThrow();
    }
  });
  it("isolates cookie host/path and never sends IdP cookies with grade reads", () => {
    const state = structuredClone(campusState);
    state.cookies.push({
      ...state.cookies[0],
      domain: "accounts.google.com",
      name: "IdP",
      value: "never-forward",
    });
    const jar = browserJar(state, new URL(campusPortal).origin);
    expect(
      jar.getCookieStringSync(
        "https://fixture.infinitecampus.org/campus/resources/portal/grades",
      ),
    ).toBe("JSESSIONID=synthetic-session");
    expect(jar.getCookieStringSync("https://evil.test/campus")).toBe("");
    expect(
      jar.getCookieStringSync("https://fixture.infinitecampus.org/other"),
    ).toBe("");
  });
});

describe("IC account reset and local privacy", () => {
  it("allows explicit disconnect after an app-password change", async () => {
    const h = harness();
    await h.service.handle("start", { portal: campusPortal });
    await h.service.handle("finish");
    const storage = {
      get: async (k: string) => structuredClone(h.data.get(k)),
      put: async (key: string | Record<string, unknown>, value?: unknown) => {
        for (const [k, v] of typeof key === "string"
          ? ([[key, value]] as const)
          : Object.entries(key))
          h.data.set(k, structuredClone(v));
      },
      delete: async (keys: string | string[]) => {
        for (const key of [keys].flat()) h.data.delete(key);
      },
      async transaction(
        fn: (storage: DurableObjectTransaction) => Promise<unknown>,
      ) {
        return fn(this as unknown as DurableObjectTransaction);
      },
    } as unknown as DurableObjectStorage;
    const changed = new PortalService(
      storage,
      "different-synthetic-app-password",
    );
    expect(await changed.status()).toMatchObject({
      connected: true,
      needsReconnect: true,
    });
    await changed.handle("disconnect");
    expect((await h.service.status()).connected).toBe(false);
  });
  it("clears only IC grades, scenarios and GPA preferences on provider disconnect", async () => {
    const repository = await import("../src/repository"),
      { refreshCampus } = await import("../src/portal-refresh");
    const own = parsed()[0],
      sg = syntheticCourses(now)[0];
    const key = JSON.stringify(["term", physicalKey(own)]),
      sgKey = JSON.stringify(["term", physicalKey(sg)]);
    const state = {
      schema: 1 as const,
      account: "synthetic-owner",
      courses: reconcile([own, sg], [], now),
      scenarios: {
        [own.id]: { scores: {}, ignored: [], added: [] },
        [sg.id]: { scores: {}, ignored: [], added: [] },
      },
      gpa: {
        weighting: "equal" as const,
        courses: { [key]: { excluded: true }, [sgKey]: { excluded: true } },
      },
    };
    repository.bindUser("synthetic-campus-user");
    await repository.save(state);
    const result = await refreshCampus(state, {
      connected: false,
      needsReconnect: false,
      selected: [],
    });
    expect(result.courses.some((c) => c.fields.provider === "campus")).toBe(
      false,
    );
    expect(result.scenarios[own.id]).toBeUndefined();
    expect(result.scenarios[sg.id]).toBeDefined();
    expect(result.gpa?.courses[key]).toBeUndefined();
    expect(result.gpa?.courses[sgKey]).toBeDefined();
    await repository.clear();
  });
  it("keeps a reported grade when a zero multiplier prevents supported local math", () => {
    const detail = structuredClone(campusDetail);
    detail.details[0].categories[0].assignments[0].multiplier = 0;
    const course = parseCampus(
      campusSummary,
      { "100": detail },
      ["1:100"],
      "account",
    )[0];
    expect(course.grade.percent).toBe(90);
    expect(course.method).toBe("unknown");
  });
});

describe("district finder sign-in and modern Student URLs", () => {
  it("opens the official district finder without a pasted URL, then verifies the selected district", async () => {
    const h = harness();
    await h.service.handle("start");
    expect(h.navigations).toEqual(["https://www.infinitecampus.com/login"]);
    await h.service.handle("finish");
    expect((await h.service.status()).portal).toBe(campusPortal);
    await h.service.handle("start");
    expect(h.navigations[1]).toBe(campusPortal);
  });
  it("keeps sign-in pending until a Student portal is selected", async () => {
    const h = harness();
    h.selectPortal(undefined);
    await h.service.handle("start");
    await expect(h.service.handle("finish")).rejects.toThrow(
      "portalChooseStudent",
    );
    expect((await h.service.status()).connected).toBe(false);
    h.selectPortal(campusPortal);
    await h.service.handle("finish");
    expect((await h.service.status()).connected).toBe(true);
  });
  it("recognizes the historical modern home and safely discards transient SAML fields", async () => {
    const modern =
      "https://fixture.infinitecampus.org/campus/nav-wrapper/student/portal/student/home?appName=fixture";
    expect(campusURL(modern).href).toBe(modern);
    expect(
      observedCampusPortal(
        modern + "&SAMLResponse=private&RelayState=private#secret",
      ),
    ).toBe(modern);
    expect(
      observedCampusPortal(
        "https://fixture.infinitecampus.org/campus/SSO/fixture/portal/students?configID=1&SAMLRequest=private",
      ),
    ).toBe(campusPortal);
    expect(
      observedCampusPortal(
        "https://evil.test/campus/portal/students/fixture.jsp",
      ),
    ).toBeUndefined();
    expect(
      observedCampusPortal(
        "https://fixture.infinitecampus.org/campus/nav-wrapper/parent/portal/student/home",
      ),
    ).toBeUndefined();
  });
});

it("applies a declared drop rule to unweighted Campus points and rejects malformed explicit drops", () => {
  const detail = structuredClone(campusDetail);
  const category = detail.details[0].categories[0];
  category.assignments.push({
    ...category.assignments[0],
    objectSectionID: 8,
    scorePoints: 1,
  });
  const parse = () =>
    parseCampus(campusSummary, { "100": detail }, ["1:100"], "account", now);
  Object.assign(category, { dropLowest: 1 });
  const [course] = parse();
  expect(course.method).toBe("points");
  expect(calculate(course)).toBe(90);
  Object.assign(category, { dropLowest: "unsupported" });
  expect(parse).toThrow();
});

describe("hardened IC session keepalive and SSO recovery", () => {
  function customHarness({
    withBinding = true,
    onDetail,
    onListTargets,
    onBrowser,
  }: {
    withBinding?: boolean;
    onDetail?: (req: Request) => Response;
    onListTargets?: () => { type: string; url: string }[];
    onBrowser?: () => PortalBrowser;
  } = {}) {
    const data = new Map<string, unknown>();
    const calls: string[] = [];
    const navigations: string[] = [];
    let alarmAt: number | null = null;
    let browserCalls = 0;
    let closed = 0;
    let rosterHandler: ((req: Request) => Response) | undefined;
    let gradesHandler: ((req: Request) => Response) | undefined;
    let browserState = structuredClone(campusState);
    let studentNumber: string | undefined;
    let identity: string | undefined = "101";

    const storage = {
      get: async (k: string) => structuredClone(data.get(k)),
      put: async (key: string | Record<string, unknown>, value?: unknown) => {
        for (const [k, v] of typeof key === "string"
          ? ([[key, value]] as const)
          : Object.entries(key))
          data.set(k, structuredClone(v));
      },
      delete: async (keys: string | string[]) => {
        for (const k of [keys].flat()) data.delete(k);
      },
      getAlarm: async () => alarmAt,
      setAlarm: async (t: number) => {
        alarmAt = t;
      },
      async transaction(
        fn: (tx: DurableObjectTransaction) => Promise<unknown>,
      ) {
        return fn(this as unknown as DurableObjectTransaction);
      },
    } as unknown as DurableObjectStorage;

    const upstream = async (req: Request) => {
      const u = new URL(req.url);
      calls.push(u.pathname);
      if (u.pathname.endsWith("/roster")) {
        if (rosterHandler) return rosterHandler(req);
        return Response.json(
          identity ? { personID: identity } : [{ sectionID: 100 }],
        );
      }
      if (u.pathname.endsWith("/grades"))
        return gradesHandler ? gradesHandler(req) : Response.json(campusSummary);
      if (u.pathname.endsWith("/detail/100"))
        return onDetail ? onDetail(req) : Response.json(campusDetail);
      return Response.json({}, { status: 404 });
    };

    class Service extends PortalService {
      protected async browser(): Promise<PortalBrowser> {
        browserCalls++;
        if (onBrowser) return onBrowser();
        return {
          id: "synthetic-browser",
          state: async () => structuredClone(browserState),
          live: async () => "https://live.browser.run/ui/view?mode=tab",
          navigate: async (url) => {
            navigations.push(url);
          },
          studentPortal: async () => campusPortal,
          studentNumber: async () => studentNumber,
          url: () => campusPortal,
          ready: async () => {},
          close: async () => {
            closed++;
          },
        };
      }
    }

    const binding = withBinding
      ? ({
          devtools: {
            listTargets: async () =>
              onListTargets
                ? onListTargets()
                : [{ type: "page", url: campusPortal }],
          },
          closeSession: async () => {
            closed++;
            return { status: "closed" };
          },
        } as unknown as PortalBinding)
      : undefined;

    return {
      service: new Service(
        storage,
        "synthetic-owner-password-123456",
        binding,
        upstream,
      ),
      data,
      calls,
      navigations,
      setAlarm: (time: number | null) => { alarmAt = time; },
      alarmAt: () => alarmAt,
      browserCalls: () => browserCalls,
      closed: () => closed,
      setBrowserState: (next: typeof campusState) => {
        browserState = next;
      },
      setStudentNumber: (n: string | undefined) => {
        identity = undefined;
        studentNumber = n;
      },
      setRoster: (fn?: (req: Request) => Response) => {
        rosterHandler = fn;
      },
    };
  }

  it("captures SSO entry URL from targets or CDP history fallback for subsequent silent recovery", async () => {
    expect(
      campusEntryURL(
        "https://fixture.infinitecampus.org/campus/SSO/fixture/portal/students?configID=1&SAMLRequest=private#frag",
      ),
    ).toBe(campusEntry);
    expect(
      campusEntryURL("https://evil.test/campus/SSO/fixture/portal/students"),
    ).toBeUndefined();

    const hTargets = customHarness({
      onListTargets: () => [
        {
          type: "page",
          url: campusEntry + "&SAMLResponse=private",
        },
        { type: "page", url: campusPortal },
      ],
    });
    await hTargets.service.handle("start", { portal: campusPortal });
    expect(await hTargets.service.handle("finish", {}, true)).toMatchObject({
      state: "connected",
    });
    const savedFromTargets = await unseal<{ connection: { entry?: string } }>(
      hTargets.data.get("portal-campus") as Envelope,
      "synthetic-owner-password-123456",
    );
    expect(savedFromTargets.connection.entry).toBe(campusEntry);

    let ssoFallbackCalls = 0;
    const renewed = structuredClone(campusState);
    renewed.cookies[0].value = "synthetic-cdp-renewed";
    const hCdp = customHarness({
      onBrowser: () => ({
        id: "synthetic-cdp-browser",
        state: async () =>
          structuredClone(ssoFallbackCalls > 0 ? renewed : campusState),
        live: async () => "https://live.browser.run/ui/view?mode=tab",
        navigate: async (url) => {
          hCdp.navigations.push(url);
        },
        studentPortal: async () => campusPortal,
        ssoEntry: async () => campusEntry,
        url: () => campusPortal,
        ready: async () => {},
        close: async () => {},
      }),
    });
    await hCdp.service.handle("start", { portal: campusPortal });
    await hCdp.service.handle("finish");
    await hCdp.service.handle("select", { selected: ["1:100"] });
    ssoFallbackCalls = 1;
    hCdp.setRoster((req) =>
      req.headers.get("Cookie") === "JSESSIONID=synthetic-cdp-renewed"
        ? Response.json({ personID: "101" })
        : new Response(null, { status: 401 }),
    );
    await expect(hCdp.service.handle("snapshot")).rejects.toThrow(
      "portalSignInRequired",
    );
    await hCdp.service.expire();
    expect(hCdp.navigations.at(-1)).toBe(campusEntry);
    expect(await hCdp.service.handle("snapshot")).toMatchObject({
      courses: [expect.any(Object)],
    });
  });

  it("waits for profile readiness and tolerates sliding expiry while still rejecting cookie swaps", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    let waitCalls = 0;
    let recoveredState = structuredClone(campusState);
    recoveredState.cookies[0].value = "synthetic-sliding";
    recoveredState.cookies[0].expires = Math.floor(now / 1000) + 3600;
    let afterReloadState = structuredClone(recoveredState);
    afterReloadState.cookies[0].expires = Math.floor(now / 1000) + 7200;
    let phase: "initial" | "sliding" | "swapped" = "initial";
    let readCount = 0;

    const h = customHarness({
      onBrowser: () => ({
        id: "synthetic-profile-browser",
        waitForProfile: async () => {
          waitCalls++;
        },
        state: async () => {
          readCount++;
          if (phase === "sliding")
            return structuredClone(
              readCount % 2 === 1 ? recoveredState : afterReloadState,
            );
          if (phase === "swapped") {
            const swapped = structuredClone(recoveredState);
            if (readCount % 2 === 0)
              swapped.cookies[0].value = "synthetic-swapped";
            return swapped;
          }
          return structuredClone(campusState);
        },
        live: async () => "https://live.browser.run/ui/view?mode=tab",
        navigate: async (url) => {
          h.navigations.push(url);
        },
        studentPortal: async () => campusPortal,
        studentNumber: async () => "123456",
        ssoEntry: async () => campusEntry,
        url: () => campusPortal,
        ready: async () => {},
        close: async () => {},
      }),
    });
    h.setStudentNumber("123456");
    await h.service.handle("start", { portal: campusPortal });
    await h.service.handle("finish");
    await h.service.handle("select", { selected: ["1:100"] });

    phase = "sliding";
    readCount = 0;
    h.setRoster((req) =>
      req.headers.get("Cookie")?.includes("JSESSIONID=synthetic-sliding")
        ? Response.json([{ sectionID: 100 }])
        : new Response(null, { status: 401 }),
    );
    vi.setSystemTime(now + 20 * 60_000);
    await h.service.expire();
    expect(waitCalls).toBe(1);
    expect((await h.service.status()).needsReconnect).toBe(false);

    phase = "swapped";
    readCount = 0;
    const callsBeforeSwap = waitCalls;
    h.setRoster(() => new Response(null, { status: 401 }));
    vi.setSystemTime(now + 40 * 60_000);
    await h.service.expire();
    expect(waitCalls).toBe(callsBeforeSwap + 1);
    const afterSwap = await h.service.status();
    expect(afterSwap.needsReconnect).toBe(true);
    expect(afterSwap.nextMaintenance).toBeUndefined();
    vi.setSystemTime(now + 60 * 60_000);
    await h.service.expire();
    expect(waitCalls).toBe(callsBeforeSwap + 1);
  });

  it("retries transient recovery errors with 5-minute spacing up to the cap", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    let browserMode: "initial" | "fail" | "recover" = "initial";
    const renewed = structuredClone(campusState);
    renewed.cookies[0].value = "synthetic-transient-recovered";

    const h = customHarness({
      onBrowser: () => {
        if (browserMode === "fail")
          throw new ApiError(502, "browserUnavailable");
        return {
          id: "synthetic-ok-browser",
          state: async () =>
            structuredClone(browserMode === "recover" ? renewed : campusState),
          live: async () => "https://live.browser.run/ui/view?mode=tab",
          navigate: async (url) => {
            h.navigations.push(url);
          },
          studentPortal: async () => campusPortal,
          ssoEntry: async () => campusEntry,
          url: () => campusPortal,
          ready: async () => {},
          close: async () => {},
        };
      },
    });
    await h.service.handle("start", { portal: campusPortal });
    await h.service.handle("finish");
    await h.service.handle("select", { selected: ["1:100"] });

    browserMode = "fail";
    h.setRoster((req) =>
      req.headers.get("Cookie") === "JSESSIONID=synthetic-transient-recovered"
        ? Response.json({ personID: "101" })
        : new Response(null, { status: 401 }),
    );
    vi.setSystemTime(now + 20 * 60_000);
    await h.service.expire();
    expect(await h.service.status()).toMatchObject({
      needsReconnect: false,
      nextMaintenance: now + 25 * 60_000,
    });

    vi.setSystemTime(now + 25 * 60_000);
    await h.service.expire();
    expect(await h.service.status()).toMatchObject({
      needsReconnect: false,
      nextMaintenance: now + 30 * 60_000,
    });

    browserMode = "recover";
    vi.setSystemTime(now + 30 * 60_000);
    await h.service.expire();
    expect(await h.service.status()).toMatchObject({
      needsReconnect: false,
      nextMaintenance: now + 50 * 60_000,
    });

    browserMode = "fail";
    h.setRoster(() => new Response(null, { status: 401 }));
    vi.setSystemTime(now + 50 * 60_000);
    await h.service.expire();
    vi.setSystemTime(now + 55 * 60_000);
    await h.service.expire();
    vi.setSystemTime(now + 60 * 60_000);
    await h.service.expire();
    expect(await h.service.status()).toMatchObject({
      needsReconnect: true,
      nextMaintenance: undefined,
    });
  });

  it("does not postpone another provider's due alarm during a status read", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const h = customHarness();
    await h.service.handle("start", { portal: campusPortal });
    await h.service.handle("finish");
    h.setAlarm(now);
    await h.service.status();
    expect(h.alarmAt()).toBe(now);
  });

  it("resumes IC 20-minute keepalive after recovery cleanup closes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    let closeShouldFail = false;
    let recoveredPhase = false;
    const renewed = structuredClone(campusState);
    renewed.cookies[0].value = "synthetic-cleanup-recovered";

    const h = customHarness({
      onBrowser: () => ({
        id: "synthetic-cleanup-browser",
        state: async () =>
          structuredClone(recoveredPhase ? renewed : campusState),
        live: async () => "https://live.browser.run/ui/view?mode=tab",
        navigate: async (url) => {
          h.navigations.push(url);
        },
        studentPortal: async () => campusPortal,
        ssoEntry: async () => campusEntry,
        url: () => campusPortal,
        ready: async () => {},
        close: async () => {
          if (closeShouldFail) throw new Error("close failed");
        },
      }),
    });
    await h.service.handle("start", { portal: campusPortal });
    await h.service.handle("finish");
    await h.service.handle("select", { selected: ["1:100"] });

    closeShouldFail = true;
    recoveredPhase = true;
    h.setRoster((req) =>
      req.headers.get("Cookie") === "JSESSIONID=synthetic-cleanup-recovered"
        ? Response.json({ personID: "101" })
        : new Response(null, { status: 401 }),
    );
    vi.setSystemTime(now + 20 * 60_000);
    h.setAlarm(null);
    await h.service.expire();
    expect(h.alarmAt()).toBe(now + 20 * 60_000 + 30_000);

    closeShouldFail = false;
    vi.setSystemTime(now + 20 * 60_000 + 30_000);
    await h.service.expire();
    expect(await h.service.status()).toMatchObject({
      needsReconnect: false,
      maintenance: true,
      nextMaintenance: now + 40 * 60_000 + 30_000,
    });
  });

  it("queues alarm recovery when 401 arrives during assignments read and recognizes modern login redirects", async () => {
    let recoveredDetail = false;
    const h = customHarness({
      onDetail: (req) =>
        req.headers.get("Cookie") === "JSESSIONID=synthetic-detail-renewed"
          ? Response.json(campusDetail)
          : new Response(null, { status: 401 }),
      onBrowser: () => {
        const renewed = structuredClone(campusState);
        if (recoveredDetail)
          renewed.cookies[0].value = "synthetic-detail-renewed";
        return {
          id: "synthetic-detail-browser",
          state: async () => renewed,
          live: async () => "https://live.browser.run/ui/view?mode=tab",
          navigate: async (url) => {
            h.navigations.push(url);
          },
          studentPortal: async () => campusPortal,
          ssoEntry: async () => campusEntry,
          url: () => campusPortal,
          ready: async () => {},
          close: async () => {},
        };
      },
    });
    await h.service.handle("start", { portal: campusPortal });
    await h.service.handle("finish");
    await h.service.handle("select", { selected: ["1:100"] });
    recoveredDetail = true;

    await expect(h.service.handle("snapshot")).rejects.toThrow(
      "portalSignInRequired",
    );
    expect(await h.service.status()).toMatchObject({
      needsReconnect: false,
      nextMaintenance: expect.any(Number),
    });
    h.setRoster((req) =>
      req.headers.get("Cookie") === "JSESSIONID=synthetic-detail-renewed"
        ? Response.json({ personID: "101" })
        : new Response(null, { status: 401 }),
    );
    await h.service.expire();
    expect(h.navigations.at(-1)).toBe(campusEntry);
    expect(await h.service.handle("snapshot")).toMatchObject({
      courses: [expect.any(Object)],
    });

    for (const loc of [
      "https://fixture.infinitecampus.org/campus/saml/sso?RelayState=1",
      "https://fixture.infinitecampus.org/campus/nav-wrapper/student/portal/student/login",
    ]) {
      h.setRoster(
        () => new Response(null, { status: 302, headers: { Location: loc } }),
      );
      await expect(h.service.handle("courses")).rejects.toThrow(
        "portalSignInRequired",
      );
    }
    h.setRoster(
      () =>
        new Response(null, {
          status: 302,
          headers: { Location: "https://evil.test/login" },
        }),
    );
    await expect(h.service.handle("courses")).rejects.toThrow(
      "invalidPortalRedirect",
    );
  });
});
