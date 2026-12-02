import { describe, expect, it, vi } from "vitest";
import { connect } from "@cloudflare/playwright";
import { PortalService, browserJar } from "../worker/portal";
import { hash, seal, unseal, type Envelope } from "../worker/crypto";
import {
  portalBrowser,
  type PortalBinding,
  type PortalBrowser,
} from "../worker/portal-browser";
import { canvasCourses, canvasState } from "./canvas-fixture";
import {
  campusSummary,
  campusDetail,
  campusState,
  campusPortal,
} from "./campus-fixture";

vi.mock("@cloudflare/playwright", () => ({
  connect: vi.fn(),
  endpointURLString: () => "https://browser.test/session",
}));

async function fixture() {
  const values = new Map<string, unknown>();
  const password = "synthetic-portal-pool-password";
  const account = (
    await hash(new URL(campusPortal).origin + "\0" + "101")
  ).replace(/[^a-zA-Z0-9]/g, "");
  values.set(
    "portal-campus",
    await seal(
      {
        browserMs: 0,
        connection: {
          portal: campusPortal,
          account,
          selected: Array.from({ length: 6 }, (_, i) => `1:${100 + i}`),
          jar: browserJar(
            campusState,
            new URL(campusPortal).origin,
          ).serializeSync(),
        },
      },
      password,
    ),
  );
  const storage = {
    get: async (key: string) => structuredClone(values.get(key)),
    put: async (key: string | Record<string, unknown>, value?: unknown) => {
      for (const [k, v] of typeof key === "string"
        ? ([[key, value]] as const)
        : Object.entries(key))
        values.set(k, structuredClone(v));
    },
    delete: async (keys: string | string[]) => {
      for (const key of [keys].flat()) values.delete(key);
    },
    async transaction(
      fn: (storage: DurableObjectTransaction) => Promise<unknown>,
    ) {
      return fn(this as unknown as DurableObjectTransaction);
    },
    getAlarm: async () => undefined,
    setAlarm: async () => {},
  } as unknown as DurableObjectStorage;
  const summary = structuredClone(campusSummary);
  const course = summary[0].terms[0].courses[0];
  summary[0].terms[0].courses = Array.from({ length: 6 }, (_, i) => ({
    ...course,
    sectionID: 100 + i,
  }));
  const calls: { section: string; cookie: string }[] = [];
  const pending = new Map<string, (response: Response) => void>();
  let active = 0,
    peak = 0;
  const service = new PortalService(
    storage,
    password,
    undefined,
    async (request) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith("/roster"))
        return Response.json({ personID: "101" });
      if (url.pathname.endsWith("/grades")) return Response.json(summary);
      const section = url.pathname.split("/").at(-1)!;
      calls.push({ section, cookie: request.headers.get("Cookie") ?? "" });
      active++;
      peak = Math.max(peak, active);
      try {
        return await new Promise<Response>((resolve) =>
          pending.set(section, resolve),
        );
      } finally {
        active--;
      }
    },
  );
  return {
    service,
    calls,
    pending,
    peak: () => peak,
    active: () => active,
  };
}

describe("bounded portal detail scheduling", () => {
  it("refills three slots as each read finishes and retains rotated cookies", async () => {
    const h = await fixture();
    const snapshot = h.service.handle("snapshot");
    await expect.poll(() => h.calls.length).toBe(3);
    h.pending.get("101")!(
      Response.json(campusDetail, {
        headers: {
          "Set-Cookie":
            "rotation=synthetic-rotated; Path=/campus; Secure; HttpOnly",
        },
      }),
    );
    await expect.poll(() => h.calls.length).toBe(4);
    expect(h.calls[3].section).toBe("103");
    expect(h.calls[3].cookie).toContain("rotation=synthetic-rotated");
    h.pending.get("102")!(Response.json(campusDetail));
    await expect.poll(() => h.calls.length).toBe(5);
    h.pending.get("103")!(Response.json(campusDetail));
    await expect.poll(() => h.calls.length).toBe(6);
    for (const section of ["100", "104", "105"])
      h.pending.get(section)!(Response.json(campusDetail));
    expect(await snapshot).toMatchObject({ courses: expect.any(Array) });
    expect(h.peak()).toBe(3);
    expect(h.active()).toBe(0);
  });
  it("stops queued work on 429, drains peers and honors the saved cooldown without retrying", async () => {
    const h = await fixture();

    const snapshot = h.service
      .handle("snapshot")
      .catch((error: unknown) => error);
    await expect.poll(() => h.calls.length).toBe(3);
    h.pending.get("100")!(
      new Response(null, {
        status: 429,
        headers: { "Retry-After": "120" },
      }),
    );
    await expect.poll(() => h.active()).toBe(2);

    await new Promise((resolve) => setTimeout(resolve, 0));
    h.pending.get("101")!(Response.json(campusDetail));
    h.pending.get("102")!(Response.json(campusDetail));
    expect(await snapshot).toMatchObject({
      code: "portalRateLimited",
      retryAfter: 120,
    });
    expect(h.calls).toHaveLength(3);
    expect(h.active()).toBe(0);
    expect(await h.service.status()).toMatchObject({
      connected: true,
      needsReconnect: false,
      cooldown: expect.any(Number),
    });
    await expect(h.service.handle("snapshot")).rejects.toMatchObject({
      code: "portalRateLimited",
    });
    expect(h.calls).toHaveLength(3);
  });
  it("retains a peer's 429 cooldown even when another read already failed", async () => {
    const h = await fixture();
    const snapshot = h.service
      .handle("snapshot")
      .catch((error: unknown) => error);
    await expect.poll(() => h.calls.length).toBe(3);
    h.pending.get("100")!(new Response(null, { status: 401 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    h.pending.get("101")!(
      new Response(null, {
        status: 429,
        headers: { "Retry-After": "120" },
      }),
    );
    h.pending.get("102")!(Response.json(campusDetail));
    expect(await snapshot).toMatchObject({
      code: "portalRateLimited",
      retryAfter: 120,
    });
    expect(h.calls).toHaveLength(3);
    expect(
      (await h.service.status()).diagnostics?.currentFailure,
    ).toMatchObject({
      stage: "assignments",
      httpStatus: 429,
    });
    await expect(h.service.handle("snapshot")).rejects.toMatchObject({
      code: "portalRateLimited",
    });
    expect(h.calls).toHaveLength(3);
  });
  it("keeps the longest cooldown when in-flight peers return different 429 delays", async () => {
    const h = await fixture();
    const snapshot = h.service
      .handle("snapshot")
      .catch((error: unknown) => error);
    await expect.poll(() => h.calls.length).toBe(3);
    h.pending.get("100")!(
      new Response(null, {
        status: 429,
        headers: { "Retry-After": "120" },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    h.pending.get("101")!(
      new Response(null, { status: 429, headers: { "Retry-After": "1" } }),
    );
    h.pending.get("102")!(Response.json(campusDetail));
    expect(await snapshot).toMatchObject({
      code: "portalRateLimited",
      retryAfter: 120,
    });
    expect((await h.service.status()).cooldown).toBeGreaterThan(
      Date.now() + 119000,
    );
    expect(h.calls).toHaveLength(3);
  });
});

function portalStorage() {
  const values = new Map<string, unknown>();
  let alarm: number | undefined;
  const storage = {
    get: async (key: string) => structuredClone(values.get(key)),
    put: async (key: string | Record<string, unknown>, value?: unknown) => {
      for (const [k, v] of typeof key === "string"
        ? ([[key, value]] as const)
        : Object.entries(key))
        values.set(k, structuredClone(v));
    },
    delete: async (keys: string | string[]) => {
      for (const key of [keys].flat()) values.delete(key);
    },
    async transaction(
      fn: (storage: DurableObjectTransaction) => Promise<unknown>,
    ) {
      return fn(this as unknown as DurableObjectTransaction);
    },
    getAlarm: async () => alarm,
    setAlarm: async (at: number) => {
      alarm = at;
    },
  } as unknown as DurableObjectStorage;
  return {
    values,
    storage,
    alarm: () => alarm,
    clearAlarm: () => {
      alarm = undefined;
    },
  };
}

it("persists maintenance initialized by the status action", async () => {
  const { storage, values } = portalStorage();
  const password = "synthetic-status-password";
  const connection = {
    portal: campusPortal,
    account: "synthetic",
    selected: [],
    jar: browserJar(campusState, new URL(campusPortal).origin).serializeSync(),
  };
  values.set(
    "portal-campus",
    await seal({ browserMs: 0, connection }, password),
  );
  const service = new PortalService(storage, password);
  const status = await service.handle("status");
  expect(status).toMatchObject({
    maintenance: true,
    nextMaintenance: expect.any(Number),
  });
  expect(
    await unseal(values.get("portal-campus") as Envelope, password),
  ).toMatchObject({
    connection: {
      keepConnected: true,
      nextMaintenance: (status as { nextMaintenance?: number }).nextMaintenance,
    },
  });
});

it("rejects a different Campus profile student before reading grades", async () => {
  const { storage, values } = portalStorage();
  const password = "synthetic-identity-password";
  const origin = new URL(campusPortal).origin;
  const account = (await hash(origin + "\0profile\0" + "123456")).replace(
    /[^a-zA-Z0-9]/g,
    "",
  );
  values.set(
    "portal-campus",
    await seal(
      {
        browserMs: 0,
        connection: {
          portal: campusPortal,
          account,
          profileAccount: account,
          selected: ["1:100"],
          jar: browserJar(campusState, origin).serializeSync(),
        },
      },
      password,
    ),
  );
  const upstream = vi.fn(async () =>
    Response.json({ studentNumber: "234567" }),
  );
  const service = new PortalService(storage, password, undefined, upstream);
  await expect(service.handle("snapshot")).rejects.toMatchObject({
    code: "portalAccountChanged",
  });
  expect(upstream).toHaveBeenCalledOnce();
  expect(await service.status()).toMatchObject({
    needsReconnect: true,
    selected: ["1:100"],
  });
});

it("keeps the browser reservation after a close timeout and cleans up from an alarm before relaunching", async () => {
  const h = portalStorage();
  const password = "synthetic-cleanup-password";
  let closeStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    closeStarted = resolve;
  });
  const closeSession = vi.fn<PortalBinding["closeSession"]>(async () => {
    closeStarted();
    return new Promise(() => {});
  });
  const open = vi.fn(async (): Promise<PortalBrowser> => ({
    id: "synthetic-session",
    state: async () => campusState,
    live: async () => "https://live.browser.run/synthetic",
    navigate: async () => {},
    ready: async () => {},
    url: () => campusPortal,
    close: async () => {},
  }));
  class Service extends PortalService {
    protected browser = open;
  }
  const service = () =>
    new Service(h.storage, password, {
      closeSession,
    } as unknown as PortalBinding);
  await service().handle("start", { portal: campusPortal });
  h.clearAlarm();
  vi.useFakeTimers();
  try {
    const cancel = service().handle("cancel");
    await started;
    await vi.advanceTimersByTimeAsync(5000);
    await cancel;
    expect(h.alarm()).toBe(Date.now() + 30_000);
    expect(
      await unseal(h.values.get("portal-campus") as Envelope, password),
    ).toMatchObject({
      connection: {
        pending: { id: "synthetic-session" },
        closing: { id: "synthetic-session", attempts: 1 },
      },
      browserMs: 240_000,
    });
    closeSession.mockRejectedValueOnce(
      new Error("synthetic cleanup unavailable"),
    );
    await expect(service().handle("start")).rejects.toMatchObject({
      code: "browserUnavailable",
    });
    expect(open).toHaveBeenCalledOnce();
    closeSession.mockResolvedValueOnce({ status: "closed" });
    h.clearAlarm();
    await vi.advanceTimersByTimeAsync(30_000);
    await service().expire();
    expect(
      await unseal(h.values.get("portal-campus") as Envelope, password),
    ).not.toHaveProperty("connection.closing");
    await service().handle("start");
    expect(open).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("retains an acquired browser and its reservation until the Browser Run session is gone", async () => {
  const h = portalStorage();
  const password = "synthetic-acquired-cleanup-password";
  const id = "synthetic-acquired";
  const closeSession = vi
    .fn<PortalBinding["closeSession"]>()
    .mockResolvedValueOnce({ status: "closing" })
    .mockRejectedValueOnce(new Error("synthetic session gone"));
  const getSession = vi
    .fn<NonNullable<PortalBinding["getSession"]>>()
    .mockResolvedValueOnce({ sessionId: id })
    .mockResolvedValueOnce(null);
  const page = { on: vi.fn(), goto: async () => ({ status: () => 200 }) };
  vi.mocked(connect).mockResolvedValueOnce({
    sessionId: () => id,
    contexts: () => [{ on: vi.fn(), pages: () => [page] }],
  } as unknown as Awaited<ReturnType<typeof connect>>);
  const binding = {
    acquire: async () => ({ sessionId: id }),
    getLiveView: async () => {
      throw new Error("synthetic Live View failure");
    },
    closeSession,
    getSession,
  } as unknown as PortalBinding;
  const service = new PortalService(h.storage, password, binding);
  const saved = () =>
    unseal<{ browserMs: number; connection: unknown }>(
      h.values.get("portal-campus") as Envelope,
      password,
    );
  await expect(
    service.handle("start", { portal: campusPortal }),
  ).rejects.toThrow("browserUnavailable");
  expect(await saved()).toMatchObject({
    browserMs: 240_000,
    connection: { closing: { id, attempts: 1 } },
  });
  await service.expire();
  expect(closeSession.mock.calls).toEqual([[id], [id]]);
  expect(getSession.mock.calls).toEqual([[id], [id]]);
  const state = await saved();
  expect(state.connection).not.toHaveProperty("closing");
  expect(state.connection).not.toHaveProperty("pending");
  expect(state.browserMs).toBeLessThan(240_000);
});

it("extracts the Infinite Campus student number from the reloaded district frame", async () => {
  const id = "synthetic-profile-page";
  const evaluate = vi
    .fn()
    .mockResolvedValueOnce("111111")
    .mockResolvedValueOnce(undefined);
  const waitForNavigation = vi.fn(async () => ({ ok: () => true }));
  const waitForFunction = vi.fn(async () => ({
    jsonValue: async () => "222222",
  }));
  const frame = {
    url: () => campusPortal,
    evaluate,
    waitForNavigation,
    waitForFunction,
  };
  const page = { on: vi.fn(), url: () => campusPortal, frames: () => [frame] };
  vi.mocked(connect).mockResolvedValueOnce({
    sessionId: () => id,
    contexts: () => [{ on: vi.fn(), pages: () => [page] }],
  } as unknown as Awaited<ReturnType<typeof connect>>);
  const browser = await portalBrowser({} as PortalBinding, undefined, id);
  expect(await browser.studentNumber?.(new URL(campusPortal).origin)).toBe(
    "222222",
  );
  expect(waitForNavigation).toHaveBeenCalledOnce();
  expect(evaluate).toHaveBeenCalledTimes(2);
});

it("bounds a stalled target listing and retries cleanup using the saved session", async () => {
  const h = portalStorage();
  const password = "synthetic-target-deadline-password";
  let listed!: () => void;
  const started = new Promise<void>((resolve) => {
    listed = resolve;
  });
  const closeSession = vi.fn<PortalBinding["closeSession"]>(async () => ({
    status: "closed",
  }));
  const binding = {
    closeSession,
    devtools: {
      listTargets: async () => {
        listed();
        await new Promise<void>(() => {});
      },
    },
  } as unknown as PortalBinding;
  class Service extends PortalService {
    protected async browser(): Promise<PortalBrowser> {
      return {
        id: "synthetic-target-session",
        state: async () => campusState,
        live: async () => "https://live.browser.run/synthetic",
        navigate: async () => {},
        ready: async () => {},
        url: () => campusPortal,
        close: async () => {},
      };
    }
  }
  const service = () => new Service(h.storage, password, binding);
  await service().handle("start", { portal: campusPortal });
  h.clearAlarm();
  vi.useFakeTimers();
  try {
    const capture = service().expire();
    await started;
    await vi.advanceTimersByTimeAsync(5000);
    await capture;
    expect(
      await unseal(h.values.get("portal-campus") as Envelope, password),
    ).toHaveProperty("connection.closing.id", "synthetic-target-session");
    expect(closeSession).not.toHaveBeenCalled();
    h.clearAlarm();
    await vi.advanceTimersByTimeAsync(30_000);
    await service().expire();
    expect(closeSession).toHaveBeenCalledWith("synthetic-target-session");
    expect(
      await unseal(h.values.get("portal-campus") as Envelope, password),
    ).not.toHaveProperty("connection.closing");
  } finally {
    vi.useRealTimers();
  }
});

it("stops Carmen pagination and enrollments after a peer 429", async () => {
  const { storage, values } = portalStorage();
  const origin = "https://osu.instructure.com";
  const password = "synthetic-carmen-password";
  const account = (await hash(origin + "\0" + "77")).replace(
    /[^a-zA-Z0-9]/g,
    "",
  );
  values.set(
    "portal-carmen",
    await seal(
      {
        browserMs: 0,
        connection: {
          portal: origin,
          account,
          selected: [],
          jar: browserJar(canvasState, origin).serializeSync(),
        },
      },
      password,
    ),
  );
  const pending = new Map<string, (r: Response) => void>();
  const paths: string[] = [];
  const service = new PortalService(
    storage,
    password,
    undefined,
    async (request) => {
      const url = new URL(request.url);
      paths.push(url.pathname + url.search);
      if (url.pathname.endsWith("/profile")) return Response.json({ id: 77 });
      if (url.pathname.endsWith("/courses"))
        return Response.json([
          canvasCourses[0],
          { ...canvasCourses[0], id: 102 },
        ]);
      return new Promise<Response>((resolve) =>
        pending.set(url.pathname, resolve),
      );
    },
    "carmen",
  );
  const snapshot = service.handle("snapshot").catch((error: unknown) => error);
  await expect.poll(() => pending.size).toBe(2);
  pending.get("/api/v1/courses/101/assignment_groups")!(
    new Response(null, { status: 429, headers: { "Retry-After": "120" } }),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  pending.get("/api/v1/courses/102/assignment_groups")!(
    Response.json([], {
      headers: {
        Link: `<${origin}${paths.find((path) => path.startsWith("/api/v1/courses/102/"))}&page=2>; rel="next"`,
      },
    }),
  );
  expect(await snapshot).toMatchObject({
    code: "portalRateLimited",
    retryAfter: 120,
  });
  expect(paths).toHaveLength(4);
  expect((await service.status()).diagnostics?.currentFailure).toMatchObject({
    stage: "assignments",
    httpStatus: 429,
  });
});

it("persists a Carmen cooldown when silent recovery itself is throttled", async () => {
  const { storage, values } = portalStorage();
  const origin = "https://osu.instructure.com";
  const password = "synthetic-recovery-cooldown";
  const account = (await hash(origin + "\0" + "77")).replace(
    /[^a-zA-Z0-9]/g,
    "",
  );
  values.set(
    "portal-carmen",
    await seal(
      {
        browserMs: 0,
        connection: {
          portal: origin,
          entry: origin,
          account,
          selected: [],
          keepConnected: true,
          state: canvasState,
          jar: browserJar(canvasState, origin).serializeSync(),
        },
      },
      password,
    ),
  );
  const close = vi.fn(async () => {});
  class Service extends PortalService {
    protected async browser(): Promise<PortalBrowser> {
      return {
        id: "synthetic-recovery",
        state: async () => canvasState,
        live: async () => "https://live.browser.run/synthetic",
        navigate: async () => {},
        ready: async () => {},
        url: () => origin,
        close,
      };
    }
  }
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(
      new Response(null, {
        status: 429,
        headers: { "Retry-After": "120" },
      }),
    );
  const service = new Service(storage, password, undefined, fetcher, "carmen");
  await expect(service.handle("snapshot")).rejects.toMatchObject({
    code: "portalSignInRequired",
  });
  expect((await service.status()).cooldown).toBeGreaterThan(
    Date.now() + 119_000,
  );
  await expect(service.handle("snapshot")).rejects.toMatchObject({
    code: "portalRateLimited",
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledOnce();
});
