import { PortalService } from "../worker/portal";
import { afterEach, expect, it, vi } from "vitest";
import worker from "../worker/index";
import { harness, ownerEmail, memberEmail } from "./hosted-harness";
import { sendLoginCode } from "../worker/email";
import { internal, directory } from "../worker/http";
import { OWNER_DEFAULT_FEATURES } from "../shared/contracts";

afterEach(() => vi.useRealTimers());
it("bootstraps the owner, rotates single-use codes and revokes sessions", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { call, login } = harness();
  const request = await call("auth/request-code", { email: ownerEmail });
  expect(request.data).toMatchObject({
    delivery: "dev",
    devCode: expect.stringMatching(/^\d{6}$/),
    resendAfterMs: 30000,
  });
  expect((await call("auth/request-code", { email: ownerEmail })).status).toBe(
    429,
  );
  const body = { email: ownerEmail, code: request.data.devCode };
  const first = await call("auth/verify-code", body);
  expect(first.data.user).toMatchObject({
    role: "owner",
    features: OWNER_DEFAULT_FEATURES,
    email: ownerEmail,
  });
  expect(first.headers.get("Set-Cookie")).toMatch(
    /^__Host-gradeviewer-hosted=.*; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=7776000$/,
  );
  expect((await call("auth/verify-code", body)).status).toBe(401);
  vi.setSystemTime(Date.now() + 30000);
  const second = await login();
  expect(
    (await call("auth/logout", {}, first.cookie)).headers.get("Set-Cookie"),
  ).toContain("Max-Age=0");
  expect(
    (await call("status", undefined, first.cookie)).data.authenticated,
  ).toBe(false);
  expect(
    (await call("status", undefined, second.cookie)).data.authenticated,
  ).toBe(true);
  await call("auth/logout-all", {}, second.cookie);
  expect(
    (await call("status", undefined, second.cookie)).data.authenticated,
  ).toBe(false);
});
it("rejects invalid addresses, uninvited users, guesses, replay and expired codes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { call } = harness();
  const request = (email: string) => call("auth/request-code", { email });
  expect((await request("bad")).status).toBe(400);
  expect(await request(memberEmail)).toMatchObject({
    status: 403,
    data: { error: "inviteRequired" },
  });
  const code = (await request(ownerEmail)).data.devCode;
  const verify = (code: string) =>
    call("auth/verify-code", { email: ownerEmail, code });
  for (let i = 1; i <= 5; i++)
    expect((await verify(code === "000000" ? "111111" : "000000")).status).toBe(
      i === 5 ? 429 : 401,
    );
  expect((await verify(code)).status).toBe(401);
  vi.setSystemTime(Date.now() + 30000);
  const next = await request(ownerEmail);
  vi.setSystemTime(next.data.expiresAt);
  expect(await verify(next.data.devCode)).toMatchObject({
    status: 401,
    data: { error: "codeExpired" },
  });
});
it("fails closed without mail and delivers only through the configured sender", async () => {
  expect(
    await harness({ DEV_AUTH_MODE: undefined }).call("auth/request-code", {
      email: ownerEmail,
    }),
  ).toMatchObject({ status: 503, data: { error: "emailDeliveryUnavailable" } });
  const message = { email: ownerEmail, code: "012345", expiresMinutes: 10 };
  const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({}));
  expect(
    await sendLoginCode(
      {
        RESEND_API_KEY: "fixture",
        AUTH_FROM_EMAIL: ownerEmail,
        DEV_AUTH_MODE: "1",
      },
      message,
      send,
    ),
  ).toEqual({ delivery: "email" });
  const [url, init] = send.mock.calls[0];
  expect(url).toBe("https://api.resend.com/emails");
  expect(JSON.parse(String(init?.body))).toMatchObject({
    html: expect.stringContaining(message.code),
    text: expect.stringContaining(message.code),
  });
  expect(
    await sendLoginCode(
      {
        AUTH_EMAIL_WEBHOOK_URL: "https://hook.test",
        AUTH_EMAIL_WEBHOOK_SECRET: "fixture",
      },
      message,
      send,
    ),
  ).toEqual({ delivery: "webhook" });
  expect(send.mock.calls[1][1]).toMatchObject({
    body: JSON.stringify(message),
    headers: { Authorization: "Bearer fixture" },
  });
  send.mockResolvedValueOnce(new Response(null, { status: 400 }));
  await expect(
    sendLoginCode(
      { AUTH_EMAIL_WEBHOOK_URL: "https://hook.test", DEV_AUTH_MODE: "1" },
      message,
      send,
    ),
  ).rejects.toMatchObject({ status: 503 });
});
it("enforces owner-only administration, approval limits and immediate revocation", async () => {
  const { call, pair } = harness({ MAX_USERS: "2" });
  const { owner, member } = await pair();
  const admin = (route: string, b: unknown) =>
    call("admin/users/" + route, b, owner.cookie);
  expect(await admin("invite", { email: memberEmail })).toMatchObject({
    status: 409,
    data: { error: "userAlreadyExists" },
  });
  expect(await admin("invite", { email: "new@example.test" })).toMatchObject({
    status: 409,
    data: { error: "userLimitReached" },
  });
  for (const route of ["delete", "update"])
    expect(
      await admin(route, { userId: owner.user.id, approved: false }),
    ).toMatchObject({ status: 400, data: { error: "cannotModifySelf" } });
  expect(
    (await admin("update", { userId: member.user.id, approved: false })).status,
  ).toBe(200);
  expect(
    (await call("status", undefined, member.cookie)).data.authenticated,
  ).toBe(false);
  expect((await call("auth/request-code", { email: memberEmail })).status).toBe(
    403,
  );
  expect(
    (
      await admin("invite", {
        email: "new@example.test",
        features: { admin: true, carmen: true },
      })
    ).data.user.features,
  ).toMatchObject({ admin: false, carmen: true });
  expect(
    (await admin("update", { userId: member.user.id, approved: true })).status,
  ).toBe(409);
});
it("serializes global leases, counts each release once and rolls over UTC months", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-11-30T23:59:00Z"));
  const { pair, call, env } = harness({ MONTHLY_BROWSER_LIMIT_MINUTES: "18" });
  const { owner, member } = await pair();
  const acquire = (userId = owner.user.id) =>
    internal<{ leaseId: string }>(env, "browser/acquire", {
      userId,
      kind: "interactive",
    });
  const release = (leaseId: string, durationMs: number) =>
    internal(env, "browser/release", { leaseId, durationMs, kind: "recovery" });
  const [a, b] = await Promise.all([acquire(), acquire()]);
  await expect(acquire()).rejects.toMatchObject({ code: "portalBrowserBusy" });
  const other = await acquire(member.user.id);
  await expect(acquire()).rejects.toMatchObject({
    status: 503,
    code: "portalBrowserBusy",
  });
  await release(a.leaseId, 1000);
  await release(a.leaseId, 1000);
  await release(b.leaseId, 59000);
  await acquire();
  await expect(acquire()).rejects.toMatchObject({
    status: 429,
    code: "portalBrowserMonthlyLimit",
  });
  const overview = async () =>
    (await call("admin/overview", undefined, owner.cookie)).data;
  expect((await overview()).browser).toMatchObject({
    activeSessions: 2,
    usedMs: 60000,
    interactiveLogins: 2,
    recoveries: 0,
  });
  vi.setSystemTime(Date.now() + 60000);
  expect((await overview()).browser).toMatchObject({
    month: "2026-12",
    usedMs: 0,
  });
  await release(other.leaseId, 30000);
  vi.setSystemTime(Date.now() + 360000);
  expect((await overview()).browser).toMatchObject({
    activeSessions: 0,
    usedMs: 0,
    interactiveLogins: 0,
  });
  await acquire();
  vi.setSystemTime(Date.now() + 360001);
  expect((await overview()).browser.usedMs).toBe(360000);
  expect(
    (
      await directory(env).fetch(
        new Request("https://public.test/internal/browser/acquire", {
          method: "POST",
        }),
      )
    ).status,
  ).toBe(404);
});
it("rejects unsafe origins, missing configuration, and SPA fallbacks for assets", async () => {
  const { call, env } = harness();
  expect(
    (await call("status", undefined, "", { "Sec-Fetch-Site": "cross-site" }))
      .status,
  ).toBe(403);
  expect(
    (
      await call("auth/request-code", { email: ownerEmail }, "", {
        Origin: "https://bad.test",
      })
    ).status,
  ).toBe(403);
  expect(
    (await harness({ MASTER_VAULT_SECRET: "short" }).call("status")).status,
  ).toBe(503);
  const response = await worker.fetch(
    new Request("https://fixture.test/assets/missing.js"),
    env,
  );
  expect(response.status).toBe(404);
  expect(response.headers.get("X-Frame-Options")).toBe("DENY");
  expect((await call("refresh/start", {})).data.status.authenticated).toBe(
    false,
  );
});

it("limits requests over a rolling hour and evicts only the oldest of eleven sessions", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { call, login } = harness();
  const cookies: string[] = [];
  for (let i = 0; i < 10; i++) {
    cookies.push((await login()).cookie);
    vi.setSystemTime(Date.now() + 30000);
  }
  expect(await call("auth/request-code", { email: ownerEmail })).toMatchObject({
    status: 429,
    data: { error: "codeRateLimited" },
  });
  vi.setSystemTime(Date.now() + 55 * 60000);
  const last = await login();
  const status = async (cookie: string) =>
    (await call("status", undefined, cookie)).data.authenticated;
  expect(await status(cookies[0])).toBe(false);
  expect(await status(cookies[1])).toBe(true);
  expect(await status(last.cookie)).toBe(true);
  vi.setSystemTime(Date.now() + 90 * 86400000);
  expect(await status(last.cookie)).toBe(false);
});
it("invalidates pending OTPs on revocation even after reapproval", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { call, pair } = harness();
  const { owner, member } = await pair();
  vi.setSystemTime(Date.now() + 30000);
  const { data } = await call("auth/request-code", { email: memberEmail });
  for (const approved of [false, true])
    expect(
      (
        await call(
          "admin/users/update",
          { userId: member.user.id, approved },
          owner.cookie,
        )
      ).status,
    ).toBe(200);
  expect(
    (await call("auth/verify-code", { email: memberEmail, code: data.devCode }))
      .status,
  ).toBe(401);
  expect(
    (await call("status", undefined, member.cookie)).data.authenticated,
  ).toBe(false);
});
it("issues an insecure development cookie only on loopback HTTP", async () => {
  const { call } = harness();
  const origin = "http://localhost:8787",
    email = ownerEmail;
  const { data } = await call("auth/request-code", { email }, "", {}, origin);
  const result = await call(
    "auth/verify-code",
    { email, code: data.devCode },
    "",
    {},
    origin,
  );
  expect(result.headers.get("Set-Cookie")).toMatch(
    /^gradeviewer-hosted=.*; Path=\/; HttpOnly; SameSite=Strict;/,
  );
  expect(
    (await call("status", undefined, result.cookie, {}, origin)).data
      .authenticated,
  ).toBe(true);
  expect(
    (await call("status", undefined, result.cookie)).data.authenticated,
  ).toBe(false);
  expect(
    (await call("status", undefined, result.cookie, {}, "http://fixture.test"))
      .status,
  ).toBe(403);
});
it("holds an interactive slot across requests until the temporary browser closes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { call, login, env, stores } = harness();
  const { user, cookie } = await login();
  await call("status", undefined, cookie);
  const storage = stores.get(
    "user:" + user.id,
  )! as unknown as DurableObjectStorage;
  const closed = vi.fn(async () => {});
  class Service extends PortalService {
    protected async browser() {
      return {
        id: "fixture",
        state: async () => ({ cookies: [], origins: [] }),
        live: async () => "https://live.browser.run/ui/view",
        navigate: async () => {},
        url: () => "https://osu.instructure.com/",
        ready: async () => {},
        close: closed,
      };
    }
  }
  const service = () =>
    new Service(storage, "fixture", undefined, fetch, "carmen", undefined, {
      acquireBrowser: async (kind) =>
        (
          await internal<{ leaseId: string }>(env, "browser/acquire", {
            userId: user.id,
            kind,
          })
        ).leaseId,
      releaseBrowser: async (leaseId, durationMs, kind) => {
        await internal(env, "browser/release", { leaseId, durationMs, kind });
      },
    });
  const usage = async () =>
    (await call("admin/overview", undefined, cookie)).data.browser;
  await service().handle("start");
  expect((await usage()).activeSessions).toBe(1);
  vi.setSystemTime(Date.now() + 15000);
  await service().handle("cancel");
  expect(closed).toHaveBeenCalledOnce();
  expect(await usage()).toMatchObject({
    activeSessions: 0,
    interactiveLogins: 1,
    usedMs: 15000,
  });
});

it("disables admin completely unless ADMIN_ENABLED=1 and enforces ALLOWED_ORIGIN host lock", async () => {
  const locked = harness({
    ADMIN_ENABLED: undefined,
    ALLOWED_ORIGIN: "https://gradeviewer-hosted.fiukewhfkje.workers.dev",
  });
  const wrongOrigin = await locked.call(
    "status",
    undefined,
    "",
    {},
    "https://other-deployment.workers.dev",
  );
  expect(wrongOrigin.status).toBe(403);
  expect(wrongOrigin.data.error).toBe("originRejected");

  const allowedOrigin = "https://gradeviewer-hosted.fiukewhfkje.workers.dev";
  const req = await locked.call(
    "auth/request-code",
    { email: ownerEmail },
    "",
    {},
    allowedOrigin,
  );
  expect(req.status).toBe(200);
  const ver = await locked.call(
    "auth/verify-code",
    { email: ownerEmail, code: req.data.devCode },
    "",
    {},
    allowedOrigin,
  );
  expect(ver.status).toBe(200);
  expect(ver.data.user.features.admin).toBe(false);

  const status = await locked.call(
    "status",
    undefined,
    ver.cookie,
    {},
    allowedOrigin,
  );
  expect(status.data.user.features.admin).toBe(false);

  const adminAttempt = await locked.call(
    "admin/overview",
    undefined,
    ver.cookie,
    {},
    allowedOrigin,
  );
  expect(adminAttempt.status).toBe(404);
  expect(adminAttempt.data.error).toBe("notFound");

  const enabled = harness({
    ADMIN_ENABLED: "1",
    ALLOWED_ORIGIN: allowedOrigin,
  });
  const req2 = await enabled.call(
    "auth/request-code",
    { email: ownerEmail },
    "",
    {},
    allowedOrigin,
  );
  const ver2 = await enabled.call(
    "auth/verify-code",
    { email: ownerEmail, code: req2.data.devCode },
    "",
    {},
    allowedOrigin,
  );
  expect(ver2.data.user.features.admin).toBe(true);
  const overview = await enabled.call(
    "admin/overview",
    undefined,
    ver2.cookie,
    {},
    allowedOrigin,
  );
  expect(overview.status).toBe(200);
  expect(overview.data.deployment).toEqual({
    host: "gradeviewer-hosted.fiukewhfkje.workers.dev",
    emailDelivery: "dev",
    originLocked: true,
  });
});

it("protects owner bootstrap and routes unconfigured owners to email codes", async () => {
  const { call, env } = harness();
  const email = ownerEmail;
  expect((await call("auth/check-email", { email })).data.step).toBe(
    "emailCode",
  );
  env.DEV_AUTH_MODE = undefined;
  expect((await call("auth/check-email", { email })).data.step).toBe(
    "password",
  );
  expect(
    await call("auth/set-password", {
      email,
      password: "unauthorized-password",
    }),
  ).toMatchObject({ status: 409, data: { error: "passwordAlreadySet" } });
  for (const path of ["auth/check-email", "auth/set-password"]) {
    expect(await call(path, { email: "bad" })).toMatchObject({
      status: 400,
      data: { error: "invalidEmail" },
    });
    expect(
      await call(path, {
        email: "unknown@example.test",
        password: "example-password",
      }),
    ).toMatchObject({ status: 403, data: { error: "inviteRequired" } });
  }
});

it("supports owner bootstrap, member setup, password change and reset without email delivery", async () => {
  const friendEmail = "friend@example.test";
  const h = harness({
    DEV_AUTH_MODE: undefined,
    OWNER_PASSWORD: "owner-initial-password-123",
  });

  // Unauthenticated status reports password auth enabled and email codes disabled
  const unauthStatus = await h.call("status");
  expect(unauthStatus.status).toBe(200);
  expect(unauthStatus.data.auth).toEqual({ password: true, emailCode: false });

  // Stranger rejected on password login
  const stranger = await h.call("auth/login", {
    email: "stranger@example.test",
    password: "any-password-1234",
  });
  expect(stranger.status).toBe(403);
  expect(stranger.data.error).toBe("inviteRequired");

  // Wrong owner password rejected, right OWNER_PASSWORD signs in & persists hash
  const badOwner = await h.call("auth/login", {
    email: ownerEmail,
    password: "wrong-password-1234",
  });
  expect(badOwner.status).toBe(401);
  expect(badOwner.data.error).toBe("invalidPassword");

  const ownerLogin = await h.call("auth/login", {
    email: ownerEmail,
    password: "owner-initial-password-123",
  });
  expect(ownerLogin.status).toBe(200);
  expect(ownerLogin.data.user.role).toBe("owner");
  expect(ownerLogin.cookie).toContain("__Host-gradeviewer-hosted=");

  const email = friendEmail;
  const admin = (action: string, body: object) =>
    h.call("admin/users/" + action, body, ownerLogin.cookie);
  const invited = await admin("invite", { email });
  expect(invited.status).toBe(200);
  expect(Object.keys(invited.data).sort()).toEqual(["ok", "user"]);
  expect(invited.data.user.hasPassword).toBe(false);
  const userId = invited.data.user.id;
  const check = async () =>
    (await h.call("auth/check-email", { email: email.toUpperCase() })).data;
  expect(await check()).toEqual({
    ok: true,
    email,
    step: "setPassword",
    mode: "setup",
  });
  const credentials = { email, password: "friend-secure-password-1" };
  expect(await h.call("auth/login", credentials)).toMatchObject({
    status: 409,
    data: { error: "passwordSetupRequired" },
  });
  for (const password of ["short", "x".repeat(257)])
    expect(
      await h.call("auth/set-password", { email, password }),
    ).toMatchObject({ status: 400, data: { error: "invalidPasswordFormat" } });
  const attempts = await Promise.all([
    h.call("auth/set-password", credentials),
    h.call("auth/set-password", credentials),
  ]);
  const accepted = attempts.find((r) => r.status === 200)!;
  expect(accepted.cookie).toContain("__Host-gradeviewer-hosted=");
  expect(attempts.find((r) => r.status === 409)?.data.error).toBe(
    "passwordAlreadySet",
  );
  expect(await check()).toEqual({ ok: true, email, step: "password" });

  // Friend can sign in on a second device with email + password
  const secondDevice = await h.call("auth/login", {
    email: friendEmail,
    password: "friend-secure-password-1",
  });
  expect(secondDevice.status).toBe(200);

  // Friend changes password -> revokes other device session
  const changed = await h.call(
    "auth/password",
    {
      currentPassword: "friend-secure-password-1",
      newPassword: "friend-updated-password-2",
    },
    secondDevice.cookie,
  );
  expect(changed.status).toBe(200);
  expect(
    (await h.call("status", undefined, accepted.cookie)).data.authenticated,
  ).toBe(false);
  expect(
    (await h.call("status", undefined, secondDevice.cookie)).data.authenticated,
  ).toBe(true);

  expect(
    await admin("allow-reset", { userId: ownerLogin.data.user.id }),
  ).toMatchObject({ status: 400, data: { error: "ownerCannotReset" } });
  expect(await admin("allow-reset", { userId })).toMatchObject({
    status: 200,
    data: { user: { passwordResetAllowed: true } },
  });
  expect(
    (await h.call("status", undefined, secondDevice.cookie)).data.authenticated,
  ).toBe(false);
  expect(await check()).toEqual({
    ok: true,
    email,
    step: "setPassword",
    mode: "reset",
  });
  const old = { email, password: "friend-updated-password-2" };
  expect(await h.call("auth/login", old)).toMatchObject({
    status: 409,
    data: { error: "passwordSetupRequired" },
  });
  const next = { email, password: "friend-reset-password-3" };
  const reset = await h.call("auth/set-password", next);
  expect(
    (await h.call("status", undefined, reset.cookie)).data.authenticated,
  ).toBe(true);
  expect((await h.call("auth/login", old)).status).toBe(401);
  expect((await h.call("auth/login", next)).status).toBe(200);
  expect((await h.call("auth/set-password", next)).status).toBe(409);
  await admin("allow-reset", { userId });
  await admin("update", { userId, approved: false });
  expect(await admin("allow-reset", { userId })).toMatchObject({
    status: 409,
    data: { error: "userNotApproved" },
  });
  expect((await h.call("auth/set-password", next)).status).toBe(403);
  expect((await admin("invite", { email })).data.user.id).toBe(userId);
  expect((await check()).step).toBe("password");
});

it("reserves the full runtime of concurrent leases and reconciles elapsed time", async () => {
  const { env, login } = harness({ MONTHLY_BROWSER_LIMIT_MINUTES: "7" });
  const { user } = await login();
  const acquire = () =>
    internal<{ leaseId: string }>(env, "browser/acquire", {
      userId: user.id,
      kind: "recovery",
    });
  const [first, second] = await Promise.allSettled([acquire(), acquire()]);
  expect(second).toMatchObject({
    status: "rejected",
    reason: { code: "portalBrowserMonthlyLimit" },
  });
  if (first.status !== "fulfilled") throw first.reason;
  await internal(env, "browser/release", {
    leaseId: first.value.leaseId,
    durationMs: 60000,
  });
  await expect(acquire()).resolves.toHaveProperty("leaseId");
});

it("consumes each owner reset once, even after a subsequent password change", async () => {
  const { call, env } = harness({ OWNER_PASSWORD: "initial-password-1234" });
  const login = (password: string) =>
    call("auth/login", { email: ownerEmail, password });
  const active = async (cookie: string) =>
    (await call("status", undefined, cookie)).data.authenticated;
  const original = await login(env.OWNER_PASSWORD!);
  const reset = (env.OWNER_PASSWORD_RESET = "first-reset-password-1234");
  const first = await login(reset);
  expect(await active(original.cookie)).toBe(false);
  expect((await login(reset)).status).toBe(200);
  expect(await active(first.cookie)).toBe(true);
  expect(
    (
      await call(
        "auth/password",
        {
          currentPassword: reset,
          newPassword: "changed-password-1234",
        },
        first.cookie,
      )
    ).status,
  ).toBe(200);
  expect((await login(reset)).status).toBe(401);
  expect(await active(first.cookie)).toBe(true);
  env.OWNER_PASSWORD_RESET = "second-reset-password-1234";
  expect((await login(env.OWNER_PASSWORD_RESET)).status).toBe(200);
  expect(await active(first.cookie)).toBe(false);
});

it("isolates email throttling by trusted client address and expires failures", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { call, login } = harness();
  const { cookie } = await login();
  await call("admin/users/invite", { email: memberEmail }, cookie);
  const inspect = (ip: string, email = "unknown@example.test") =>
    call("auth/check-email", { email }, "", {
      "CF-Connecting-IP": ip,
      "X-GV-Client-IP": crypto.randomUUID(),
    });
  for (let i = 0; i < 30; i++)
    expect((await inspect("2001:DB8::1")).status).toBe(403);
  expect((await inspect("2001:db8::1", memberEmail)).status).toBe(429);
  expect((await inspect("2001:db8::2", memberEmail)).status).toBe(200);
  vi.setSystemTime(Date.now() + 900001);
  expect((await inspect("2001:db8::1", memberEmail)).status).toBe(200);
});

it("evicts the oldest client when the email failure map is full", async () => {
  const { call } = harness();
  const fail = (client: number) =>
    call(
      "auth/set-password",
      { email: "unknown@example.test", password: "example-password" },
      "",
      {
        "CF-Connecting-IP": "192.0.2." + client,
      },
    );
  for (let i = 0; i < 30; i++) await fail(1);
  expect((await fail(1)).status).toBe(429);
  for (let i = 2; i <= 128; i++) await fail(i);
  expect((await fail(1)).status).toBe(429);
  await fail(129);
  expect((await fail(1)).status).toBe(403);
});

it("locks password login for 15 minutes on the fifth failure", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const password = "owner-bootstrap-test";
  const { call } = harness({ OWNER_PASSWORD: password });
  const login = (value: string) =>
    call("auth/login", { email: ownerEmail, password: value });
  for (let i = 0; i < 4; i++) expect((await login("wrong")).status).toBe(401);
  expect(await login("wrong")).toMatchObject({
    status: 429,
    data: { error: "loginLimited" },
  });
  vi.setSystemTime(Date.now() + 899999);
  expect((await login(password)).status).toBe(429);
  vi.setSystemTime(Date.now() + 1);
  expect((await login(password)).status).toBe(200);
});

it("expires password reset grants after 24 hours and supports admin cancellation", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const h = harness({
    DEV_AUTH_MODE: undefined,
    OWNER_PASSWORD: "owner-initial-password-123",
  });
  const owner = await h.call("auth/login", {
    email: ownerEmail,
    password: "owner-initial-password-123",
  });
  const email = "reset-ttl@example.test";
  const invited = await h.call(
    "admin/users/invite",
    { email },
    owner.cookie,
  );
  const userId = invited.data.user.id;
  await h.call("auth/set-password", {
    email,
    password: "member-first-password-123",
  });
  const allowed = await h.call(
    "admin/users/allow-reset",
    { userId },
    owner.cookie,
  );
  expect(allowed.status).toBe(200);
  expect(allowed.data.user.passwordResetAllowed).toBe(true);
  expect(allowed.data.user.passwordResetExpiresAt).toBeGreaterThan(Date.now());
  const canceled = await h.call(
    "admin/users/cancel-reset",
    { userId },
    owner.cookie,
  );
  expect(canceled.status).toBe(200);
  expect(canceled.data.user.passwordResetAllowed).toBeUndefined();
  expect((await h.call("auth/check-email", { email })).data.step).toBe(
    "password",
  );
  expect(
    (
      await h.call("auth/login", {
        email,
        password: "member-first-password-123",
      })
    ).status,
  ).toBe(200);

  await h.call("admin/users/allow-reset", { userId }, owner.cookie);
  expect((await h.call("auth/check-email", { email })).data.step).toBe(
    "setPassword",
  );
  vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000 + 1);
  expect((await h.call("auth/check-email", { email })).data.step).toBe(
    "password",
  );
  expect(
    (
      await h.call("auth/set-password", {
        email,
        password: "late-reset-password-123",
      })
    ).status,
  ).toBe(409);
});

it("applies IP rate limiting to unapproved login attempts", async () => {
  const { call } = harness();
  const attempt = (ip: string) =>
    call(
      "auth/login",
      { email: "stranger@example.test", password: "some-password-123" },
      "",
      { "CF-Connecting-IP": ip },
    );
  for (let i = 0; i < 30; i++) expect((await attempt("198.51.100.5")).status).toBe(403);
  expect((await attempt("198.51.100.5")).status).toBe(429);
  expect((await attempt("198.51.100.6")).status).toBe(403);
});

it("returns invalidPasswordFormat for overlong or whitespace-only password changes", async () => {
  const h = harness({
    DEV_AUTH_MODE: undefined,
    OWNER_PASSWORD: "owner-initial-password-123",
  });
  const owner = await h.call("auth/login", {
    email: ownerEmail,
    password: "owner-initial-password-123",
  });
  const spaces = await h.call(
    "auth/password",
    { currentPassword: "owner-initial-password-123", newPassword: " ".repeat(16) },
    owner.cookie,
  );
  expect(spaces.status).toBe(400);
  expect(spaces.data.error).toBe("invalidPasswordFormat");
  const overlong = await h.call(
    "auth/password",
    { currentPassword: "owner-initial-password-123", newPassword: "a".repeat(257) },
    owner.cookie,
  );
  expect(overlong.status).toBe(400);
  expect(overlong.data.error).toBe("invalidPasswordFormat");
});

it("resolves warm sessions without directory reads or writes and persists expiry", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { login, call, stores } = harness();
  const { cookie } = await login();
  const status = () => call("status", undefined, cookie);
  const { sessionExpires } = (await status()).data;
  const storage = stores.get("directory")!;
  const get = vi.spyOn(storage, "get");
  const put = vi.spyOn(storage, "put");
  vi.setSystemTime(Date.now() + 299999);
  expect((await status()).data.authenticated).toBe(true);
  expect(get).not.toHaveBeenCalled();
  expect(put).not.toHaveBeenCalled();
  vi.setSystemTime(Date.now() + 1);
  expect((await status()).data.authenticated).toBe(true);
  expect(put).toHaveBeenCalledTimes(1);
  vi.setSystemTime(sessionExpires);
  expect((await status()).data.authenticated).toBe(false);
  expect(put).toHaveBeenCalledTimes(2);
  expect(storage.data.get("directory")).toMatchObject({
    members: [{ sessions: [] }],
  });
});

it("reloads after failed directory writes and checks the configured owner on warm reads", async () => {
  const { login, call, stores, env } = harness();
  const { cookie } = await login();
  const storage = stores.get("directory")!;
  const get = vi.spyOn(storage, "get");
  vi.spyOn(storage, "put").mockRejectedValueOnce(new Error("write failed"));
  expect((await call("auth/logout", {}, cookie)).status).toBe(500);
  expect((await call("status", undefined, cookie)).data.authenticated).toBe(
    true,
  );
  expect(get).toHaveBeenCalledTimes(1);
  env.OWNER_EMAIL = memberEmail;
  expect(await call("status", undefined, cookie)).toMatchObject({
    status: 503,
    data: { error: "serverConfigRequired" },
  });
});

const localSaved = { schema: 1, courses: [], scenarios: {} };

it("syncs lean local workspaces across sessions and serializes competing revisions", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { login, call, stores } = harness();
  const { cookie, user } = await login();
  vi.setSystemTime(Date.now() + 30000);
  const second = await login();
  const read = () =>
    call("workspace", undefined, second.cookie, {
      "X-Workspace-User": user.id,
    });
  expect((await read()).data).toMatchObject({
    revision: 0,
    status: { user, workspaceRevision: 0 },
  });
  const appearance = {
    theme: "dark",
    motion: "reduce",
    gradeOrder: "letter",
    courseDensity: "compact",
    courseLayout: "list",
  };
  const metadata = {
    one: {
      account: "unused",
      fetched: 1,
      fingerprint: "f",
      payload: { text: "x".repeat(10000) },
    },
  };
  const write = await call(
    "workspace",
    {
      baseRevision: 0,
      saved: { ...localSaved, metadata },
      appearance: { ...appearance, extra: true },
    },
    cookie,
  );
  expect(write.data).toEqual({ ok: true, revision: 1, updatedAt: Date.now() });
  const storage = stores.get("user:" + user.id)!;
  const get = vi.spyOn(storage, "get");
  expect((await call("status", undefined, cookie)).data.workspaceRevision).toBe(
    1,
  );
  expect(get).not.toHaveBeenCalledWith("workspace-sync");
  expect((await read()).data).toEqual({
    revision: 1,
    updatedAt: write.data.updatedAt,
    saved: localSaved,
    appearance,
    status: expect.objectContaining({
      authenticated: true,
      user,
      workspaceRevision: 1,
    }),
  });
  const writes = await Promise.all(
    [cookie, second.cookie].map((session, i) =>
      call(
        "workspace",
        {
          baseRevision: 1,
          saved: { ...localSaved, hiddenSchoology: [String(i)] },
          appearance: { motion: "invalid", theme: "light" },
        },
        session,
      ),
    ),
  );
  const winner = writes.findIndex((r) => r.status === 200);
  expect(winner).toBeGreaterThanOrEqual(0);
  expect(writes[1 - winner]).toMatchObject({
    status: 409,
    data: { error: "workspaceConflict", revision: 2 },
  });
  const latest = (await read()).data;
  expect(latest.saved.hiddenSchoology).toEqual([String(winner)]);
  expect(latest.appearance).toEqual({ theme: "light" });
});

it("validates workspace inputs and the local account boundary before writing", async () => {
  const { login, call } = harness();
  const { cookie } = await login();
  const write = (body: object) =>
    call("workspace", { saved: localSaved, ...body }, cookie);
  for (const bad of [
    { saved: { schema: 1 } },
    { appearance: [] },
    { appearance: 1 },
    ...[-1, 0.5, Number.MAX_SAFE_INTEGER + 1, null, "0"].map(
      (baseRevision) => ({ baseRevision }),
    ),
  ])
    expect(await write(bad)).toMatchObject({
      status: 400,
      data: { error: "invalidRequest" },
    });
  expect(
    await write({ saved: { ...localSaved, account: "other" } }),
  ).toMatchObject({
    status: 409,
    data: { error: "workspaceAccountMismatch" },
  });
  expect((await write({ extra: "x".repeat(2 * 1024 * 1024) })).status).toBe(
    413,
  );
  expect((await write({ appearance: null })).data.revision).toBe(1);
});
