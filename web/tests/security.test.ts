import { describe, it, expect, vi } from "vitest";
import { createHmac, pbkdf2Sync } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import {
  seal,
  unseal,
  authorization,
  encode,
  base64,
  passwordVerifier,
  type Envelope,
} from "../worker/crypto";
import { canvasAllowed } from "../worker/canvas";
import {
  safeURL,
  nextPage,
  readProvider,
  retryAfterSeconds,
  ApiError,
} from "../worker/provider";
import worker, { CredentialVault, type Env } from "../worker/index";
import { PortalService } from "../worker/portal";
import type { PortalBinding } from "../worker/portal-browser";
import * as updates from "../worker/updates";
import type { Status } from "../src/api";
const password = "synthetic-password-at-least-20-characters";
describe("vault cryptography", () => {
  it("preserves verifiers derived with Node PBKDF2 at 600,000 iterations", () => {
    const password = "synthetic-pässword-🔒";
    const salt = "synthetic-salt";
    const digest = pbkdf2Sync(password, salt, 600_000, 32, "sha256").toString("base64");
    expect(passwordVerifier(password, salt)).toEqual({ salt, digest });
  });
  it("preserves base64 compatibility for large envelopes and views", async () => {
    const input = Buffer.alloc(930_057, 231).subarray(1, 930_056);
    expect(base64(input)).toBe(input.toString("base64"));
    const value = { state: "é".repeat(400_000) };
    expect(await unseal(await seal(value, password), password)).toEqual(value);
  });
  it("encrypts credentials, randomizes nonces and rejects tampering/wrong roots", async () => {
    const value = { key: "synthetic-key", secret: "synthetic-secret" },
      a = await seal(value, password),
      b = await seal(value, password);
    expect(JSON.stringify(a)).not.toContain(value.secret);
    expect(a.nonce).not.toBe(b.nonce);
    expect(await unseal(a, password)).toEqual(value);
    await expect(unseal(a, password + "wrong")).rejects.toThrow();
    a.data = a.data.slice(0, -4) + "AAAA";
    await expect(unseal(a, password)).rejects.toThrow();
  });
  it("matches an independent OAuth HMAC computation including duplicate queries", async () => {
    const url = new URL("https://api.schoology.com/v1/users/me?x=a%20b&x=%2B"),
      header = await authorization(
        url,
        { key: "test-key", secret: "test-secret" },
        "fixed-nonce",
        "1234567890",
      ),
      fields = Object.fromEntries(
        [...header.matchAll(/(oauth_\w+)="([^"]*)"/g)].map((m) => [
          m[1],
          decodeURIComponent(m[2]),
        ]),
      ),
      signature = fields.oauth_signature;
    delete fields.oauth_signature;
    const pairs = [...url.searchParams, ...Object.entries(fields)]
      .map(([k, v]) => [encode(k), encode(v)])
      .sort((a, b) => a.join("=").localeCompare(b.join("="), "en"));
    const expected = createHmac("sha1", "test-secret&")
      .update(
        [
          "GET",
          encode(url.origin + url.pathname),
          encode(pairs.map((p) => p.join("=")).join("&")),
        ].join("&"),
      )
      .digest("base64");
    expect(signature).toBe(expected);
  });
});
describe("read-only provider transport", () => {
  it("honors Retry-After seconds and HTTP dates with a safe fallback", () => {
    const now = Date.parse("2026-11-12T12:00:00Z");
    expect(retryAfterSeconds("120", now)).toBe(120);
    expect(retryAfterSeconds("Thu, 12 Nov 2026 12:02:00 GMT", now)).toBe(120);
    expect(retryAfterSeconds("Thu, 12 Nov 2026 11:00:00 GMT", now)).toBe(1);
    expect(retryAfterSeconds("invalid", now)).toBe(60);
    expect(retryAfterSeconds(null, now)).toBe(60);
    expect(retryAfterSeconds("-1", now)).toBe(60);
    expect(retryAfterSeconds("9".repeat(400), now)).toBe(86400);
    expect(retryAfterSeconds("Sat, 14 Nov 2026 12:00:00 GMT", now)).toBe(86400);
  });
  it("rejects duplicate scalar parameters and preserves allowed Canvas arrays", () => {
    for (const key of ["limit", "start", "offset", "section_id"])
      expect(() =>
        safeURL(
          `https://api.schoology.com/v1/users/1/grades?${key}=1&${key}=2`,
        ),
      ).toThrow();
    const path = "https://osu.instructure.com/api/v1/courses?";
    for (const key of ["page", "per_page"])
      expect(canvasAllowed(new URL(`${path}${key}=1&${key}=2`))).toBe(false);
    expect(
      canvasAllowed(
        new URL(path + "include[]=term&include[]=teachers&type[]=A&type[]=B"),
      ),
    ).toBe(true);
  });
  it.each([
    [undefined, "invalidRedirect"],
    ["http://[", "invalidRedirect"],
    ["https://other.test/v1/users/1/grades?section_id=5", "unsafeProviderURL"],
    ["/v1/users/1/grades?section_id=6", "invalidRedirect"],
  ])(
    "cancels a rejected redirect body to %s and preserves the error",
    async (location, code) => {
      const cancel = vi.fn(() => {
        throw new Error("synthetic close failure");
      });
      const fetcher = vi.fn(
        async () =>
          new Response(new ReadableStream({ cancel }), {
            status: 302,
            headers: location ? { Location: location } : {},
          }),
      );
      await expect(
        readProvider(
          "users/1/grades?section_id=5",
          { key: "test", secret: "test" },
          fetcher,
        ),
      ).rejects.toMatchObject({ code });
      expect(cancel).toHaveBeenCalledOnce();
      expect(fetcher).toHaveBeenCalledOnce();
    },
  );
  it("preserves a cooldown enforced by the shared transport", async () => {
    const rateLimit = new ApiError(429, "rateLimited", 12);
    await expect(
      readProvider("users/me", { key: "test", secret: "test" }, async () => {
        throw rateLimit;
      }),
    ).rejects.toBe(rateLimit);
  });
  it.each(["start", "offset", "limit"])(
    "rejects a same-path redirect changing %s",
    async (key) => {
      const path = "users/1/grades?section_id=5";
      const fetcher = vi.fn(
        async () =>
          new Response(null, {
            status: 302,
            headers: { Location: `/v1/${path}&${key}=20` },
          }),
      );
      await expect(
        readProvider(
          `${path}&${key}=10`,
          { key: "test", secret: "test" },
          fetcher,
        ),
      ).rejects.toMatchObject({ code: "invalidRedirect" });
      expect(fetcher).toHaveBeenCalledOnce();
    },
  );
  it("rejects unsafe provider URLs", () => {
    for (const url of [
      "http://api.schoology.com/v1/users/me",
      "https://evil.test/v1/users/me",
      "https://api.schoology.com/v1/users/me#secret",
      "https://api.schoology.com/v1/users/me?url=bad",
      "https://api.schoology.com/v1/users/me?limit=10000",
    ]) {
      expect(() => safeURL(url)).toThrow();
    }
  });
  it("re-signs owner redirects and sends only GET", async () => {
    const headers: string[] = [];
    let calls = 0;
    const result = await readProvider(
      "users/me",
      { key: "test", secret: "test" },
      async (request) => {
        expect(request.method).toBe("GET");
        expect(request.redirect).toBe("manual");
        headers.push(request.headers.get("Authorization")!);
        return calls++ === 0
          ? new Response(null, {
              status: 303,
              headers: { Location: "/v1/users/123" },
            })
          : Response.json({ uid: "123" });
      },
    );
    expect(result.uid).toBe("123");
    expect(headers[0]).not.toBe(headers[1]);
  });
  it("never forwards authorization to another origin", async () => {
    let calls = 0;
    await expect(
      readProvider("users/me", { key: "test", secret: "test" }, async () => {
        calls++;
        return new Response(null, {
          status: 302,
          headers: { Location: "https://evil.test/v1/users/me" },
        });
      }),
    ).rejects.toThrow("unsafeProviderURL");
    expect(calls).toBe(1);
  });
  it("returns a bounded cooldown without logging provider errors", async () => {
    await expect(
      readProvider(
        "users/me",
        { key: "test", secret: "test" },
        async () =>
          new Response("private response", {
            status: 429,
            headers: { "Retry-After": "7" },
          }),
      ),
    ).rejects.toMatchObject({ code: "rateLimited", retryAfter: 7 });
  });
  it("rejects collection changes and wrong section pagination", () => {
    expect(() =>
      nextPage(
        {
          links: {
            next: "https://api.schoology.com/v1/users/123/sections?start=200",
          },
        },
        "users/123/grades?limit=200",
      ),
    ).toThrow();
    expect(() =>
      nextPage(
        {
          links: {
            next: "https://api.schoology.com/v1/users/123/grades?section_id=9&start=200",
          },
        },
        "users/123/grades?section_id=8&limit=200",
      ),
    ).toThrow();
  });
});
function harness() {
  let vaultWrites = 0;
  let alarm: number | undefined;
  const values = new Map<string, unknown>(),
    storage = {
      get: async (k: string) => structuredClone(values.get(k)),
      put: async (key: string | Record<string, unknown>, value?: unknown) => {
        for (const [k, v] of typeof key === "string"
          ? ([[key, value]] as const)
          : Object.entries(key)) {
          if (k === "vault") vaultWrites++;
          values.set(k, structuredClone(v));
        }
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
    };
  const env = { APP_PASSWORD: password } as Env;
  let upstreamCalls = 0;
  let override:
    ((req: Request) => Response | Promise<Response> | undefined) | undefined;
  class TestVault extends CredentialVault {
    protected upstream = async (req: Request) => {
      upstreamCalls++;
      const response = await override?.(req);
      if (response) return response;
      const u = new URL(req.url);
      if (u.pathname.endsWith("/users/me"))
        return Response.json({ uid: "student" });
      if (u.pathname.endsWith("/sections"))
        return Response.json({ section: [] });
      if (u.pathname.endsWith("/grades")) return Response.json({ section: [] });
      return Response.json({}, { status: 403 });
    };
  }
  let instance = new TestVault(
      { storage } as unknown as DurableObjectState,
      env,
    ),
    cookie = "";
  const send = async (
    route: string,
    data?: unknown,
    origin = "https://app.test",
  ) => {
    const r = await instance.fetch(
      new Request("https://app.test/api/" + route, {
        method: data === undefined ? "GET" : "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          Cookie: cookie,
        },
        body: data === undefined ? undefined : JSON.stringify(data),
      }),
    );
    const next = r.headers.get("Set-Cookie");
    if (next) cookie = next.split(";")[0];
    return r;
  };
  return {
    send,
    values,
    env,
    alarm: () => alarm,
    runAlarm: () => {
      alarm = undefined;
      return instance.alarm();
    },
    respond: (response: typeof override) => {
      override = response;
    },
    fetch: (request: Request) => instance.fetch(request),
    writes: () => vaultWrites,
    get cookie() {
      return cookie;
    },
    get calls() {
      return upstreamCalls;
    },
    restart() {
      instance = new TestVault(
        { storage } as unknown as DurableObjectState,
        env,
      );
    },
  };
}

it("requires the deploying GitHub owner and the initiating browser to set a first password", async () => {
  vi.stubGlobal("__GRADEVIEWER_REPO__", "synthetic-owner/gradeviewer");
  vi.stubGlobal("__GRADEVIEWER_BRANCH__", "main");
  try {
    const h = harness();
    delete h.env.APP_PASSWORD;
    const origin = "https://gradeviewer-setup-test.synthetic-owner.workers.dev";
    const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
    const jwk = { ...(await exportJWK(publicKey)), kid: "fixture-key" };
    h.respond((request) => {
      expect(request.url).toBe("https://token.actions.githubusercontent.com/.well-known/jwks");
      return Response.json({ keys: [jwk] });
    });
    let key = "";
    h.env.VAULT = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (_url: string, options: RequestInit) => {
          if (options.method === "POST") key ||= "a".repeat(43);
          return new Response(key);
        },
      }),
    } as unknown as DurableObjectNamespace;
    const send = (path: string, options?: RequestInit) =>
      h.fetch(new Request(origin + "/api/" + path, options));
    const open = await send("status");
    const privateCookie = open.headers.getSetCookie()[0];
    const browser = privateCookie.split(";")[0];
    expect(privateCookie).toContain("Secure; HttpOnly; SameSite=Strict");
    const { ownerSetup } = await open.json<Status>();
    expect(ownerSetup?.verified).toBe(false);
    const target = new URL(new URL(ownerSetup!.url).searchParams.get("body")!);
    expect(target.origin).toBe(origin);
    expect(target.href).not.toContain(browser.split("=")[1]);

    const finish = (cookie: string, chosen: string) => send("setup/finish", {
      method: "POST",
      headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ password: chosen }),
    });
    const claims = {
      repository: "synthetic-owner/gradeviewer",
      repository_visibility: "private",
      actor: "synthetic-owner",
      actor_id: "123",
      repository_owner_id: "123",
      event_name: "issues",
      ref: "refs/heads/main",
      workflow_ref: "synthetic-owner/gradeviewer/.github/workflows/gradeviewer-owner.yml@refs/heads/main",
    };
    const proof = async (payload = claims, audience = target.href) => {
      const token = await new SignJWT(payload)
        .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
        .setIssuer("https://token.actions.githubusercontent.com")
        .setAudience(audience)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);
      return h.fetch(new Request(target, {
        method: "POST",
        headers: { Authorization: "Bearer " + token },
      }));
    };
    expect((await finish(browser, password)).status).toBe(403);
    expect((await proof({ ...claims, actor_id: "456" })).status).toBe(403);
    expect((await proof({ ...claims, repository: "another-owner/gradeviewer" })).status).toBe(403);
    expect((await proof({ ...claims, workflow_ref: claims.workflow_ref.replace("owner.yml", "another.yml") })).status).toBe(403);
    expect((await proof(claims, target.href + "wrong")).status).toBe(403);
    expect((await proof()).status).toBe(200);
    expect((await finish("", password)).status).toBe(403);
    expect((await finish(browser, "a".repeat(11))).status).toBe(400);
    const saved = await finish(browser, password);
    expect(saved.status).toBe(200);
    expect(saved.headers.getSetCookie()).toHaveLength(2);
    const session = saved.headers.getSetCookie()[0].split(";")[0];
    h.restart();
    expect(await (await send("status", { headers: { Cookie: session } })).json())
      .toMatchObject({ authenticated: true, connected: false });
    expect((await proof()).status).toBe(403);
    expect((await finish(browser, "different-password")).status).toBe(401);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["namespace", "stub"])(
  "returns a secured API response when Durable Object %s dispatch fails",
  async (failure) => {
    const error = new Error("synthetic private storage failure");
    const response = await worker.fetch(
      new Request("https://app.test/api/status"),
      {
        APP_PASSWORD: password,
        ASSETS: { fetch: vi.fn() },
        VAULT: {
          idFromName: () => {
            if (failure === "namespace") throw error;
            return {};
          },
          get: () => ({
            fetch: async () => {
              throw error;
            },
          }),
        } as unknown as Env["VAULT"],
      },
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await response.json()).toEqual({ error: "requestFailed" });
  },
);

it.each(["standalone", "combined"])(
  "stops queued Schoology requests in %s refresh when 429 body cancellation is pending",
  async (mode) => {
    const h = harness();
    await h.send("login", { password });
    const { scan } = await (
      await h.send("scan/start", {
        key: "synthetic-key",
        secret: "synthetic-secret",
      })
    ).json<{ scan: string }>();
    await h.send("scan/read", { scan, resource: "sections" });
    expect((await h.send("scan/commit", { scan })).status).toBe(200);
    const sections = Array.from({ length: 8 }, (_, i) => String(i + 100));
    const jobs = sections.map((section) => ({ resource: "section", section }));
    const peers: ((response: Response) => void)[] = [];
    const paths: string[] = [];
    let cancelStarted!: () => void, finishCancel!: () => void;
    const started = new Promise<void>((resolve) => {
      cancelStarted = resolve;
    });
    const halted = new Promise<void>((resolve) => {
      finishCancel = resolve;
    });
    h.respond((request) => {
      const path = new URL(request.url).pathname;
      if (path === "/v1/users/student/sections")
        return Response.json({ section: sections.map((id) => ({ id })) });
      if (mode === "combined" && path === "/v1/users/student/grades")
        return Response.json({
          section: sections.map((section_id) => ({ section_id, period: [] })),
        });
      if (!path.startsWith("/v1/sections/")) return;
      paths.push(path);
      if (paths.length > 5) return Response.json({});
      return new Promise<Response>((resolve) => peers.push(resolve));
    });
    let request;
    if (mode === "standalone") {
      const { scan } = await (
        await h.send("scan/start", {})
      ).json<{ scan: string }>();
      await h.send("scan/read", { scan, resource: "sections" });
      request = h.send("scan/read-batch", { scan, jobs });
    } else {
      request = h.send("refresh/start", {
        provider: "schoology",
        includeRoots: true,
        prefetchMetadata: true,
      });
    }
    await expect.poll(() => peers.length).toBe(5);
    peers.shift()!(
      new Response(
        new ReadableStream({
          cancel() {
            cancelStarted();
            return halted;
          },
        }),
        { status: 429, headers: { "Retry-After": "60" } },
      ),
    );
    try {
      await started;
      for (const finish of peers)
        finish(
          Response.json({
            assignment: [],
            grading_period: [],
            grading_category: [],
          }),
        );
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(paths).toHaveLength(5);
    } finally {
      finishCancel();
    }
    const data = await (
      await request
    ).json<{
      results?: unknown[];
      schoology?: { value: { prefetched: { results: unknown[] } } };
    }>();
    const results =
      mode === "standalone"
        ? data.results
        : data.schoology?.value.prefetched.results;
    expect(results).toContainEqual(
      expect.objectContaining({ error: "rateLimited", status: 429 }),
    );
    expect(await (await h.send("status")).json()).toMatchObject({
      cooldown: expect.any(Number),
    });
    expect(paths).toHaveLength(5);
  },
);

it.each(
  ["password", "reset secret"].flatMap((mode) =>
    ["closed", "closing", "rejected"].map((closure) => ({ mode, closure })),
  ),
)(
  "revokes and attempts to close both Live Views before $mode rotation returns when close is $closure",
  async ({ mode, closure }) => {
    const h = harness();
    const check = async (kind: string) =>
      (
        await unseal<{ connection: unknown }>(
          h.values.get("portal-" + kind) as Envelope,
          password,
        )
      ).connection;
    const beforeClose = new Map<string, unknown>();
    let firstCampusClose = true;
    const closeSession = vi.fn<PortalBinding["closeSession"]>(async (id) => {
      const kind = id.split("-")[0];
      beforeClose.set(kind, await check(kind));
      if (kind === "campus" && firstCampusClose) {
        firstCampusClose = false;
        if (closure === "rejected") throw new Error("synthetic close failure");
        if (closure === "closing") return { status: "closing" };
      }
      return { status: "closed" };
    });
    h.env.BROWSER = { closeSession } as unknown as PortalBinding;
    await h.send("login", { password });
    const vault = h.values.get("vault") as { account?: string };
    vault.account = "synthetic-schoology";
    const began = Date.now();
    const verified = {
      account: "synthetic-verified-account",
      jar: {
        cookies: [{ key: "synthetic-session", value: "synthetic-verified" }],
      },
      selected: [],
      keepConnected: true,
      nextMaintenance: began + 90 * 60_000,
    };
    for (const kind of ["campus", "carmen"]) {
      const portal =
        kind === "campus"
          ? "https://fixture.infinitecampus.org/campus/portal/students/fixture.jsp"
          : "https://osu.instructure.com/";
      h.values.set(
        "portal-" + kind,
        await seal(
          {
            browserDay: new Date(began).toISOString().slice(0, 10),
            browserMs: 480_000,
            connection: {
              ...verified,
              portal,
              pending: {
                id: kind + "-live",
                attempt: kind + "-old-attempt",
                started: began,
                expires: began + 240_000,
              },
            },
          },
          password,
        ),
      );
    }
    const newPassword = "synthetic-new-portal-owner-password";
    if (mode === "reset secret") h.env.APP_PASSWORD_RESET = newPassword;
    const result =
      mode === "password"
        ? await h.send("password", { currentPassword: password, newPassword })
        : await h.send("login", { password: newPassword });
    expect(result.status).toBe(200);
    expect(closeSession.mock.calls).toEqual([["campus-live"], ["carmen-live"]]);
    const pending = closure !== "closed";
    const resultBody = await result.json();
    if (pending) {
      expect(resultBody).toMatchObject({ portalCleanupPending: true });
      expect(h.alarm()).toBeLessThanOrEqual(Date.now() + 30_000);
    } else {
      expect(resultBody).not.toHaveProperty("portalCleanupPending");
    }
    for (const kind of ["campus", "carmen"]) {
      expect(beforeClose.get(kind)).toMatchObject({
        ...verified,
        closing: { id: kind + "-live" },
      });
      expect(beforeClose.get(kind)).not.toHaveProperty("pending");
      const connection = await check(kind);
      expect(connection).toMatchObject(verified);
      expect(connection).not.toHaveProperty("pending");
      if (pending && kind === "campus")
        expect(connection).toHaveProperty("closing.id", "campus-live");
      else
        expect(connection).not.toHaveProperty("closing");
      expect(
        (await h.send(kind + "/progress", { attempt: kind + "-old-attempt" }))
          .status,
      ).toBe(409);
    }
    if (pending) {
      await h.runAlarm();
      expect(closeSession.mock.calls).toEqual([
        ["campus-live"], ["carmen-live"], ["campus-live"],
      ]);
      expect(await check("campus")).not.toHaveProperty("closing");
    }
  },
);
it.each(["password", "reset secret"])(
  "completes %s rotation and Carmen cleanup even when Campus ciphertext uses an older key",
  async (mode) => {
    const h = harness();
    const closeSession = vi.fn<PortalBinding["closeSession"]>(async () => ({
      status: "closed",
    }));
    h.env.BROWSER = { closeSession } as unknown as PortalBinding;
    await h.send("login", { password });
    const began = Date.now();
    h.values.set(
      "portal-campus",
      await seal(
        {
          browserMs: 0,
          connection: {
            portal: "https://fixture.infinitecampus.org/",
            selected: [],
          },
        },
        "previous-owner-password-for-campus",
      ),
    );
    h.values.set(
      "portal-carmen",
      await seal(
        {
          browserDay: new Date(began).toISOString().slice(0, 10),
          browserMs: 240_000,
          connection: {
            account: "synthetic-verified-account",
            jar: { cookies: [] },
            selected: [],
            portal: "https://osu.instructure.com/",
            pending: {
              id: "carmen-live",
              attempt: "carmen-attempt",
              started: began,
              expires: began + 240_000,
            },
          },
        },
        password,
      ),
    );
    const newPassword = "synthetic-new-owner-password-after-campus-mismatch";
    if (mode === "reset secret") h.env.APP_PASSWORD_RESET = newPassword;
    const response =
      mode === "password"
        ? await h.send("password", { currentPassword: password, newPassword })
        : await h.send("login", { password: newPassword });
    expect(response.status).toBe(200);
    expect(closeSession).toHaveBeenCalledTimes(1);
    expect(closeSession).toHaveBeenCalledWith("carmen-live");
  },
);
describe("owner authentication and persistent lifecycle", () => {
  it("requires an owner session and same-origin POST before exposing workflow metadata", async () => {
    const h = harness();
    const repository = "synthetic-owner/private-copy";
    const workflowUrl = `https://github.com/${repository}/actions/workflows/gradeviewer-update.yml`;
    h.env.GITHUB_UPDATE_REPO = repository;
    const status = await h.send("status");
    expect(status.headers.get("Cache-Control")).toBe("no-store");
    const anonymous = await status.json();
    expect(anonymous).not.toHaveProperty("updateDispatch");
    expect(JSON.stringify(anonymous)).not.toContain(repository);
    const denied = await h.send("updates/dispatch", {});
    expect(denied.status).toBe(401);
    expect(await denied.json()).toEqual({ error: "unlockRequired" });

    await h.send("login", { password });
    expect((await h.send("updates/dispatch")).status).toBe(405);
    expect(
      (await h.send("updates/dispatch", {}, "https://other.test")).status,
    ).toBe(403);
    const forwarded = vi.fn(h.fetch);
    const response = await worker.fetch(
      new Request("https://app.test/api/updates/dispatch", {
        method: "POST",
        headers: {
          "Sec-Fetch-Site": "cross-site",
          Origin: "https://app.test",
          Cookie: h.cookie,
        },
      }),
      {
        ...h.env,
        VAULT: {
          idFromName: vi.fn(),
          get: () => ({ fetch: forwarded }),
        } as unknown as Env["VAULT"],
      },
    );
    expect(response.status).toBe(403);
    expect(forwarded).not.toHaveBeenCalled();
    expect(await (await h.send("status")).json()).toMatchObject({
      updateDispatch: { configured: false, workflowUrl },
    });
    const missingToken = await h.fetch(
      new Request("https://app.test/api/updates/dispatch", {
        method: "POST",
        headers: { Origin: "https://app.test", Cookie: h.cookie },
      }),
    );
    expect(missingToken.headers.get("Cache-Control")).toBe("no-store");
    expect(await missingToken.json()).toEqual({
      status: "notConfigured",
      workflowUrl,
    });
    expect(h.calls).toBe(0);
  });

  it("requires a same-origin owner GET for workflow status and returns idle for an unconfigured copy", async () => {
    const h = harness();
    h.env.GITHUB_UPDATE_REPO = "synthetic-owner/private-copy";
    h.env.GITHUB_UPDATE_TOKEN = "synthetic-dispatch-token";
    const forwarded = vi.fn(h.fetch);
    const env = {
      ...h.env,
      VAULT: {
        idFromName: vi.fn(),
        get: () => ({ fetch: forwarded }),
      } as unknown as Env["VAULT"],
    };
    const url = "https://app.test/api/updates/status";
    const anonymous = await worker.fetch(new Request(url), env);
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("Cache-Control")).toBe("no-store");
    expect(await anonymous.json()).toEqual({ error: "unlockRequired" });

    await h.send("login", { password });
    for (const site of ["same-site", "cross-site"]) {
      const response = await worker.fetch(
        new Request(url, {
          headers: { "Sec-Fetch-Site": site, Cookie: h.cookie },
        }),
        env,
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "originRejected" });
    }
    expect(forwarded).toHaveBeenCalledTimes(2);
    expect(
      (await h.send("updates/status", undefined, "https://other.test")).status,
    ).toBe(403);
    for (const method of ["POST", "HEAD", "DELETE"]) {
      const response = await h.fetch(
        new Request(url, { method, headers: { Cookie: h.cookie } }),
      );
      expect(response.status).toBe(405);
    }

    delete h.env.GITHUB_UPDATE_TOKEN;
    const idle = await h.send("updates/status");
    expect(idle.status).toBe(200);
    expect(idle.headers.get("Cache-Control")).toBe("no-store");
    expect(await idle.json()).toEqual({ state: "idle" });
    expect(h.calls).toBe(0);
  });

  it("serves app status, dispatch, and logout while GitHub workflow status is pending", async () => {
    const h = harness();
    const repository = "synthetic-owner/private-copy";
    const token = "synthetic-dispatch-token";
    h.env.GITHUB_UPDATE_REPO = repository;
    h.env.GITHUB_UPDATE_TOKEN = token;
    const updatedAt = "2026-12-03T14:00:00Z";
    let release!: () => void;
    let received!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (received = resolve));
    const latest = vi.spyOn(updates, "latestRelease").mockResolvedValue({
      version: "0.2.11",
      publishedAt: undefined,
    });
    const github = vi.fn(async (_request: Request) => {
      received();
      await held;
      return Response.json({
        workflow_runs: [
          {
            status: "in_progress",
            updated_at: updatedAt,
            token,
            repository,
            html_url: `https://github.com/${repository}/actions/runs/1`,
          },
        ],
      });
    });
    h.respond(github);
    await h.send("login", { password });
    const pending = h.send("updates/status");
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          await started;
          expect(await (await h.send("status")).json()).toMatchObject({
            authenticated: true,
          });
          const dispatch = await h.send("updates/dispatch", {
            currentVersion: "0.2.11",
          });
          expect(await dispatch.json()).toMatchObject({ status: "upToDate" });
          expect((await h.send("logout", {})).status).toBe(200);
          expect((await h.send("updates/status")).status).toBe(401);
        })(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error("Vault requests waited for GitHub")),
            1500,
          );
        }),
      ]);
      release();
      const response = await pending;
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(await response.json()).toEqual({ state: "running", updatedAt });
      expect(github).toHaveBeenCalledOnce();
      expect(github.mock.calls[0][0].url).toBe(
        `https://api.github.com/repos/${repository}/actions/workflows/gradeviewer-update.yml/runs?per_page=1`,
      );
    } finally {
      clearTimeout(timeout);
      release();
      await pending;
      latest.mockRestore();
    }
  });

  it("rejects the official repository and validates dispatch options", async () => {
    const h = harness();
    h.env.GITHUB_UPDATE_REPO = "FIUKEWHFKJE/gradeviewer";
    h.env.GITHUB_UPDATE_TOKEN = "synthetic-dispatch-token";
    await h.send("login", { password });
    expect(await (await h.send("status")).json()).toMatchObject({
      updateDispatch: { configured: false },
    });
    expect(await (await h.send("updates/dispatch", {})).json()).toEqual({
      status: "officialRepo",
    });
    expect(await (await h.send("updates/status")).json()).toEqual({
      state: "idle",
    });
    for (const input of [
      null,
      [],
      { channel: "other" },
      { channel: null },
      { currentVersion: 1 },
      { currentVersion: "invalid" },
    ]) {
      expect((await h.send("updates/dispatch", input)).status).toBe(400);
    }
    expect(h.calls).toBe(0);
  });

  it("verifies the requested release channel before invoking GitHub Actions", async () => {
    const h = harness();
    h.env.GITHUB_UPDATE_REPO = "synthetic-owner/private-copy";
    h.env.GITHUB_UPDATE_TOKEN = "synthetic-dispatch-token";
    const workflowUrl =
      "https://github.com/synthetic-owner/private-copy/actions/workflows/gradeviewer-update.yml";
    const latest = vi
      .spyOn(updates, "latestRelease")
      .mockResolvedValueOnce({ version: "0.3.0-rc.1", publishedAt: undefined })
      .mockRejectedValueOnce(new Error("private release check failure"));
    try {
      await h.send("login", { password });
      expect(
        await (
          await h.send("updates/dispatch", {
            channel: "preview",
            currentVersion: "0.3.0-rc.1",
          })
        ).json(),
      ).toEqual({
        status: "upToDate",
        version: "0.3.0-rc.1",
        workflowUrl,
      });
      expect(
        await (
          await h.send("updates/dispatch", { currentVersion: "0.2.10" })
        ).json(),
      ).toEqual({
        status: "unavailable",
        workflowUrl,
      });
      expect(latest.mock.calls).toEqual([["preview"], ["stable"]]);
      expect(h.calls).toBe(0);
    } finally {
      latest.mockRestore();
    }
  });

  it("dispatches once for concurrent requests and preserves the three-minute cooldown after restart", async () => {
    const h = harness();
    const repository = "synthetic-owner/private-copy";
    const token = "synthetic-dispatch-token";
    const workflowUrl = `https://github.com/${repository}/actions/workflows/gradeviewer-update.yml`;
    h.env.GITHUB_UPDATE_REPO = repository;
    h.env.GITHUB_UPDATE_TOKEN = token;
    h.env.GITHUB_UPDATE_BRANCH = "main";
    const latest = vi
      .spyOn(updates, "latestRelease")
      .mockResolvedValue({ version: "0.2.11", publishedAt: undefined });
    const github = vi.fn((request: Request) =>
      request.method === "GET"
        ? Response.json({ workflow_runs: [] })
        : new Response(null, { status: 204 }),
    );
    h.respond(github);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const now = Date.now();
      await h.send("login", { password });
      const status = await (await h.send("status")).json();
      expect(status).toMatchObject({
        updateDispatch: {
          configured: true,
          workflowUrl,
          github: { repository: "synthetic-owner/private-copy", connected: false },
        },
      });
      expect(JSON.stringify(status)).not.toContain(token);
      const dispatch = async () =>
        (await h.send("updates/dispatch", { currentVersion: "0.2.10" })).json();
      expect(await Promise.all([dispatch(), dispatch()])).toEqual(
        expect.arrayContaining([
          { status: "dispatched", workflowUrl },
          { status: "alreadyRunning", workflowUrl },
        ]),
      );
      h.restart();
      vi.setSystemTime(now + 179999);
      expect(await dispatch()).toEqual({
        status: "alreadyRunning",
        workflowUrl,
      });
      expect(github).toHaveBeenCalledTimes(2);
      vi.setSystemTime(now + 180000);
      expect(await dispatch()).toEqual({ status: "dispatched", workflowUrl });
      expect(github.mock.calls.map(([request]) => request.method)).toEqual([
        "GET",
        "POST",
        "GET",
        "POST",
      ]);
    } finally {
      vi.useRealTimers();
      latest.mockRestore();
    }
  });

  it.each(["release check", "workflow dispatch"] as const)(
    "serves status, duplicate dispatch, and logout during a pending GitHub %s",
    async (phase) => {
      const h = harness();
      const repository = "synthetic-owner/private-copy";
      const workflowUrl = `https://github.com/${repository}/actions/workflows/gradeviewer-update.yml`;
      h.env.GITHUB_UPDATE_REPO = repository;
      h.env.GITHUB_UPDATE_TOKEN = "synthetic-dispatch-token";
      h.env.GITHUB_UPDATE_BRANCH = "main";
      let release!: () => void;
      let received!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      const started = new Promise<void>((resolve) => (received = resolve));
      const latest = vi
        .spyOn(updates, "latestRelease")
        .mockImplementation(async () => {
          if (phase === "release check") {
            received();
            await held;
          }
          return { version: "0.2.11", publishedAt: undefined };
        });
      const github = vi.fn(async (request: Request) => {
        if (request.method === "GET")
          return Response.json({ workflow_runs: [] });
        if (phase === "workflow dispatch") {
          received();
          await held;
        }
        return new Response(null, { status: 204 });
      });
      h.respond(github);
      let timeout: ReturnType<typeof setTimeout> | undefined;
      await h.send("login", { password });
      const cookie = h.cookie;
      const dispatch = () =>
        h.send("updates/dispatch", { currentVersion: "0.2.10" });
      const pending = dispatch();
      try {
        await Promise.race([
          (async () => {
            await started;
            expect(await (await h.send("status")).json()).toMatchObject({
              authenticated: true,
            });
            expect(await (await dispatch()).json()).toEqual({
              status: "alreadyRunning",
              workflowUrl,
            });
            expect((await h.send("logout", {})).status).toBe(200);
          })(),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error("Vault requests waited for GitHub")),
              1500,
            );
          }),
        ]);
        release();
        expect(await (await pending).json()).toEqual({
          status: "dispatched",
          workflowUrl,
        });
        expect(latest).toHaveBeenCalledOnce();
        expect(github.mock.calls.map(([request]) => request.method)).toEqual([
          "GET",
          "POST",
        ]);
        const status = await h.fetch(
          new Request("https://app.test/api/status", {
            headers: { Cookie: cookie },
          }),
        );
        expect(await status.json()).toMatchObject({ authenticated: false });
      } finally {
        clearTimeout(timeout);
        release();
        await pending;
        latest.mockRestore();
      }
    },
  );

  it("returns 404 for unknown portal actions before provider work", async () => {
    const h = harness();
    await h.send("login", { password });
    for (const area of ["campus", "carmen"]) {
      const response = await h.send(area + "/missing", {});
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "notFound" });
    }
  });
  it("runs both portal alarms and preserves an earlier retry deadline", async () => {
    const now = Date.now();
    let alarm: number | undefined;
    const storage = {
      get: async () => undefined,
      getAlarm: async () => alarm,
      setAlarm: async (at: number) => {
        alarm = at;
      },
    } as unknown as DurableObjectStorage;
    const calls: string[] = [];
    class Vault extends CredentialVault {
      protected portals(kind: "campus" | "carmen") {
        const portal = new PortalService(storage, password);
        portal.expire = async () => {
          calls.push(kind);
          if (kind === "campus") throw new Error("synthetic storage failure");
        };
        return portal;
      }
    }
    const vault = new Vault(
      { storage } as DurableObjectState,
      { APP_PASSWORD: password } as Env,
    );
    await vault.alarm();
    expect(calls).toEqual(["campus", "carmen"]);
    expect(alarm).toBeGreaterThanOrEqual(now + 60_000);
    expect(alarm).toBeLessThanOrEqual(Date.now() + 60_000);
    alarm = now + 30_000;
    await vault.alarm();
    expect(alarm).toBe(now + 30_000);
  });
  it("does not queue behind a slow POST and cancels its read after ten seconds", async () => {
    const h = harness();
    await h.send("login", { password });
    vi.useFakeTimers();
    try {
      const cancel = vi.fn();
      const stalled = h.fetch(
        new Request("https://app.test/api/scan/start", {
          method: "POST",
          headers: {
            Origin: "https://app.test",
            Cookie: h.cookie,
            "Content-Type": "application/json",
          },
          body: new ReadableStream({ cancel }),
          duplex: "half",
        } as RequestInit),
      );
      expect((await h.send("status")).status).toBe(200);
      expect(cancel).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await stalled).status).toBe(400);
      expect(cancel).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
  it("applies the UTF-8 limit after deployment, method, origin and authentication checks", async () => {
    const h = harness();
    const oversized = { padding: "é".repeat(4096) };
    h.env.APP_PASSWORD = "";
    expect(
      (await h.send("scan/start", oversized, "https://other.test")).status,
    ).toBe(503);
    h.env.APP_PASSWORD = password;
    expect(
      (
        await h.fetch(
          new Request("https://app.test/api/scan/start", { method: "PUT" }),
        )
      ).status,
    ).toBe(405);
    expect(
      (await h.send("scan/start", oversized, "https://other.test")).status,
    ).toBe(403);
    expect((await h.send("scan/start", oversized)).status).toBe(401);
    await h.send("login", { password });
    expect((await h.send("scan/start", oversized)).status).toBe(413);
    expect((await h.send("scan/start", "invalid object")).status).toBe(400);
  });
  it("sanitizes stored cooldowns once and skips unchanged vault writes", async () => {
    const h = harness();
    await h.send("login", { password });
    for (const cooldown of [-1, Infinity, NaN]) {
      const vault = h.values.get("vault") as { cooldown: number };
      h.values.set("vault", { ...vault, cooldown });
      const writes = h.writes();
      expect(await (await h.send("status")).json()).toMatchObject({
        cooldown: 0,
      });
      expect(await (await h.send("status")).json()).toMatchObject({
        cooldown: 0,
      });
      expect(h.writes()).toBe(writes + 1);
    }
  });
  it("unlocks with a 12-character deployment password and rejects shorter configuration", async () => {
    const h = harness();
    for (const value of ["", "test-only12"]) {
      h.env.APP_PASSWORD = value;
      expect((await h.send("login", { password: value })).status).toBe(503);
      expect(h.calls).toBe(0);
    }
    h.env.APP_PASSWORD = "test-only123";
    expect(
      (await h.send("login", { password: h.env.APP_PASSWORD })).status,
    ).toBe(200);
    expect(((await (await h.send("status")).json()) as any).authenticated).toBe(
      true,
    );
  });
  it("requires app owner unlock before any provider request", async () => {
    const h = harness();
    expect((await h.send("scan/start", {})).status).toBe(401);
    expect(h.calls).toBe(0);
  });
  it("rejects cross-origin mutations", async () => {
    const h = harness();
    expect(
      (await h.send("login", { password }, "https://evil.test")).status,
    ).toBe(403);
  });
  it("issues a secure HttpOnly host cookie and persists only its hash", async () => {
    const h = harness(),
      r = await h.send("login", { password });
    expect(r.headers.get("Set-Cookie")).toMatch(
      /__Host-gradeviewer=.*Secure; HttpOnly; SameSite=Strict/,
    );
    expect(JSON.stringify([...h.values.values()])).not.toContain(
      h.cookie.split("=")[1],
    );
    expect(((await (await h.send("status")).json()) as any).authenticated).toBe(
      true,
    );
    h.restart();
    expect(((await (await h.send("status")).json()) as any).authenticated).toBe(
      true,
    );
  });
  it("limits incorrect owner passwords durably", async () => {
    const h = harness();
    for (let i = 0; i < 5; i++)
      expect((await h.send("login", { password: "wrong" })).status).toBe(401);
    h.restart();
    expect((await h.send("login", { password })).status).toBe(429);
  });
  it("requires the current password and keeps rotation across disconnect and restart", async () => {
    const h = harness();
    const newPassword = "synthetic-replacement-app-password";
    const change = { currentPassword: password, newPassword };
    expect((await h.send("password", change)).status).toBe(401);
    await h.send("login", { password });
    expect((await h.send("password", change, "https://evil.test")).status).toBe(
      403,
    );
    expect(
      (await h.send("password", { ...change, currentPassword: "wrong" }))
        .status,
    ).toBe(401);
    expect(
      (await h.send("password", { ...change, newPassword: "short" })).status,
    ).toBe(400);
    const before = h.cookie;
    expect((await h.send("password", change)).status).toBe(200);
    expect(h.cookie).not.toBe(before);
    expect(JSON.stringify([...h.values.values()])).not.toContain(newPassword);
    expect((await h.send("disconnect", {})).status).toBe(200);
    h.restart();
    expect((await h.send("login", { password })).status).toBe(401);
    expect((await h.send("login", { password: newPassword })).status).toBe(200);
    expect(h.calls).toBe(0);
  });
  it("keeps the new password after each use and removal of the Cloudflare reset secret", async () => {
    const h = harness();
    await h.send("login", { password });
    let previousPassword = password;
    for (const newPassword of [
      "synthetic-cloudflare-reset-password",
      "synthetic-second-reset-password",
    ]) {
      h.env.APP_PASSWORD_RESET = newPassword;
      expect((await h.send("login", { password: newPassword })).status).toBe(
        200,
      );
      delete h.env.APP_PASSWORD_RESET;
      h.restart();
      expect(
        (await h.send("login", { password: previousPassword })).status,
      ).toBe(401);
      expect((await h.send("login", { password: newPassword })).status).toBe(
        200,
      );
      previousPassword = newPassword;
    }
  }, 15_000);
  it("stages encrypted keys and rejects early commit", async () => {
    const h = harness();
    await h.send("login", { password });
    const { scan } = (await (
      await h.send("scan/start", { key: "test", secret: "secret-value" })
    ).json()) as any;
    expect(JSON.stringify([...h.values.values()])).not.toContain(
      "secret-value",
    );
    expect((await h.send("scan/commit", { scan })).status).toBe(409);
    expect(
      (
        await h.send("scan/read", {
          scan,
          resource: "section",
          section: "not-enrolled",
        })
      ).status,
    ).toBe(403);
  });
  it("commits a schema-valid empty snapshot and retains credentials across restarts", async () => {
    const h = harness();
    await h.send("login", { password });
    const { scan } = (await (
      await h.send("scan/start", { key: "test", secret: "secret-value" })
    ).json()) as any;
    await h.send("scan/read", { scan, resource: "sections" });
    expect((await h.send("scan/commit", { scan })).status).toBe(200);
    h.restart();
    expect(await (await h.send("status")).json()).toMatchObject({
      connected: true,
      committedScan: scan,
    });
    const committed = h.values.get("vault") as { credentials: unknown };
    const next = (await (await h.send("scan/start", {})).json()) as {
      scan: string;
    };
    const current = h.values.get("vault") as {
      scans: Record<string, { credentials: unknown }>;
    };
    expect(current.scans[next.scan].credentials).toEqual(committed.credentials);
    await h.send("logout", {});
    expect(await (await h.send("status")).json()).not.toHaveProperty(
      "committedScan",
    );
    await h.send("login", { password });
    await h.send("schoology/disconnect", {});
    expect(await (await h.send("status")).json()).not.toHaveProperty(
      "committedScan",
    );
  });
  it("disconnect revokes all sessions and ciphertext", async () => {
    const h = harness();
    await h.send("login", { password });
    expect((await h.send("disconnect", {})).status).toBe(200);
    const data = (await (await h.send("status")).json()) as any;
    expect(data.authenticated).toBe(false);
    expect(JSON.stringify([...h.values.values()])).not.toContain("credentials");
  });
  it("password rotation revokes old sessions without deleting encrypted recovery material", async () => {
    const h = harness();
    await h.send("login", { password });
    h.env.APP_PASSWORD = password + "rotated";
    h.restart();
    expect(((await (await h.send("status")).json()) as any).authenticated).toBe(
      false,
    );
  });
  it("expires sessions server-side", async () => {
    const h = harness();
    await h.send("login", { password });
    const vault = h.values.get("vault") as any;
    for (const key of Object.keys(vault.sessions))
      vault.sessions[key] = Date.now() - 1;
    h.values.set("vault", vault);
    expect((await h.send("scan/start", {})).status).toBe(401);
  });
  it("does not expose arbitrary upstream routes or provider write methods", async () => {
    const h = harness();
    await h.send("login", { password });
    expect((await h.send("proxy", { url: "https://evil.test" })).status).toBe(
      404,
    );
  });
});

describe("shared Schoology visibility", () => {
  async function connected() {
    const h = harness();
    await h.send("login", { password });
    const { scan } = (await (
      await h.send("scan/start", {
        key: "test",
        secret: "synthetic-secret",
      })
    ).json()) as { scan: string };
    await h.send("scan/read", { scan, resource: "sections" });
    expect((await h.send("scan/commit", { scan })).status).toBe(200);
    const status = (await (await h.send("status")).json()) as {
      schoologyVisibility: { scope: string };
    };
    return {
      ...h,
      get calls() {
        return h.calls;
      },
      scope: status.schoologyVisibility.scope,
    };
  }
  it("requires owner auth, same-origin mutations, matching student and bounded valid input without provider reads", async () => {
    const h = harness();
    const initialEdit = {
      account: "student",
      section: "visibility-course-a",
      hidden: true,
    };
    expect((await h.send("course-visibility", initialEdit)).status).toBe(401);
    await h.send("login", { password });
    expect((await h.send("course-visibility", initialEdit)).status).toBe(409);
    const active = await connected(),
      before = active.calls;
    const edit = { ...initialEdit, scope: active.scope };
    expect(
      (await active.send("course-visibility", edit, "https://evil.test"))
        .status,
    ).toBe(403);
    expect(
      (
        await active.send("course-visibility", {
          ...edit,
          account: "other-student",
        })
      ).status,
    ).toBe(409);
    for (const invalid of [
      { ...edit, hidden: "true" },
      { ...edit, section: "../other" },
      {
        account: "student",
        scope: active.scope,
        import: Array(65).fill("course"),
      },
      { ...edit, import: ["course"] },
    ])
      expect((await active.send("course-visibility", invalid)).status).toBe(
        400,
      );
    expect(active.calls).toBe(before);
    expect(
      ((await (await active.send("status")).json()) as any).schoologyVisibility
        .hidden,
    ).toEqual([]);
  });
  it("patches independent courses atomically, keeps restore tombstones during late legacy imports and persists only ciphertext", async () => {
    const h = await connected(),
      before = h.calls;
    const edit = (section: string, hidden: boolean) =>
      h.send("course-visibility", {
        account: "student",
        scope: h.scope,
        section,
        hidden,
      });
    await Promise.all([
      edit("visibility-course-a", true),
      edit("visibility-course-b", true),
    ]);
    expect(
      ((await (await h.send("status")).json()) as any).schoologyVisibility,
    ).toEqual({
      account: "student",
      scope: h.scope,
      revision: 2,
      hidden: ["visibility-course-a", "visibility-course-b"],
    });
    const unchanged = JSON.stringify(h.values.get("vault"));
    await edit("visibility-course-b", true);
    expect(JSON.stringify(h.values.get("vault"))).toBe(unchanged);
    await edit("visibility-course-a", false);
    const imported = (await (
      await h.send("course-visibility", {
        account: "student",
        scope: h.scope,
        import: ["visibility-course-a", "visibility-course-c"],
      })
    ).json()) as any;
    expect(imported.hidden).toEqual([
      "visibility-course-b",
      "visibility-course-c",
    ]);
    expect(JSON.stringify([...h.values.values()])).not.toContain(
      "visibility-course-",
    );
    h.restart();
    expect(
      ((await (await h.send("status")).json()) as any).schoologyVisibility,
    ).toEqual(imported);
    expect(h.calls).toBe(before);
    const vault = h.values.get("vault") as { visibility: { data: string } };
    vault.visibility.data = "invalid-ciphertext";
    h.values.set("vault", vault);
    const unreadable = (await (await h.send("status")).json()) as {
      schoologyVisibility?: unknown;
      connected: boolean;
    };
    expect(unreadable.connected).toBe(true);
    expect(unreadable.schoologyVisibility).toBeUndefined();
    await h.send("logout", {});
    expect(
      ((await (await h.send("status")).json()) as any).schoologyVisibility,
    ).toBeUndefined();
  });
  it("preserves visibility through password changes and clears its student scope on Schoology disconnect", async () => {
    const h = await connected();
    await h.send("course-visibility", {
      account: "student",
      scope: h.scope,
      section: "visibility-course-a",
      hidden: true,
    });
    await h.send("password", {
      currentPassword: password,
      newPassword: "synthetic-new-owner-password",
    });
    expect(
      ((await (await h.send("status")).json()) as any).schoologyVisibility
        .hidden,
    ).toEqual(["visibility-course-a"]);
    const vault = h.values.get("vault") as any;
    vault.account = "other-student";
    h.values.set("vault", vault);
    expect(
      ((await (await h.send("status")).json()) as any).schoologyVisibility
        .hidden,
    ).toEqual([]);
    expect(
      (
        await h.send("course-visibility", {
          account: "student",
          scope: h.scope,
          section: "visibility-course-a",
          hidden: false,
        })
      ).status,
    ).toBe(409);
    await h.send("schoology/disconnect", {});
    expect((h.values.get("vault") as any).visibility).toBeUndefined();
    expect(
      ((await (await h.send("status")).json()) as any).schoologyVisibility,
    ).toBeUndefined();
  });
});
