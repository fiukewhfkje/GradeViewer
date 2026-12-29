import { PortalService } from "../worker/portal";
import { expect, it, vi } from "vitest";
import { harness } from "./hosted-harness";
import {
  deriveUserRootKey,
  seal,
  unseal,
  type Envelope,
} from "../worker/crypto";
import { OWNER_DEFAULT_FEATURES } from "../shared/contracts";
import { directory, userVault } from "../worker/http";

const saved = (account: string) => ({
  schema: 1,
  courses: [],
  scenarios: {},
  account,
});

async function connected() {
  const h = harness(),
    { owner, member } = await h.pair();
  async function connect(cookie: string, key: string, section: string) {
    const start = await h.call(
      "scan/start",
      {
        key,
        secret: "synthetic-" + key,
        includeRoots: true,
        prefetchMetadata: true,
      },
      cookie,
    );
    expect(start.status).toBe(200);
    expect(start.data.roots.grades.value.data.section[0].section_id).toBe(
      section,
    );
    const result = await h.call(
      "scan/commit",
      { scan: start.data.scan },
      cookie,
    );
    expect(result.data).toMatchObject({ ok: true });
    const { account, scope } = (await h.call("status", undefined, cookie)).data
      .schoologyVisibility;
    const visibility = await h.call(
      "course-visibility",
      { account, scope, section, hidden: true },
      cookie,
    );
    expect(visibility.data.hidden).toEqual([section]);
  }
  await Promise.all([
    connect(owner.cookie, "alpha", "100"),
    connect(member.cookie, "beta", "101"),
  ]);
  return { ...h, owner, member };
}
it("isolates encrypted credentials, scans, provider results and visibility across forged identity headers", async () => {
  const { call, env, stores, owner, member } = await connected();
  const spoof = {
    "X-GV-User-Id": owner.user.id,
    "X-GV-User-Role": "owner",
    "X-GV-User-Features": JSON.stringify(OWNER_DEFAULT_FEATURES),
    "X-GV-Vault-Salt": "fake",
    "X-GV-User-Email": owner.user.email,
  };
  const status = await call("status", undefined, member.cookie, spoof);
  expect(status.data).toMatchObject({
    user: member.user,
    account: "student-beta",
    schoologyVisibility: { hidden: ["101"] },
  });
  const a = await call(
    "refresh/start",
    { provider: "schoology", includeRoots: true },
    owner.cookie,
  );
  const b = await call(
    "refresh/start",
    { provider: "schoology", includeRoots: true },
    member.cookie,
    spoof,
  );
  expect(
    a.data.schoology.value.roots.grades.value.data.section[0].section_id,
  ).toBe("100");
  expect(
    b.data.schoology.value.roots.grades.value.data.section[0].section_id,
  ).toBe("101");
  expect(
    (
      await call(
        "scan/roots",
        { scan: a.data.schoology.value.scan },
        member.cookie,
        spoof,
      )
    ).status,
  ).toBe(409);
  expect(
    (
      await call(
        "course-visibility",
        { ...a.data.status.schoologyVisibility, section: "100", hidden: false },
        member.cookie,
        spoof,
      )
    ).status,
  ).toBe(409);
  expect(
    (await call("admin/overview", undefined, member.cookie, spoof)).status,
  ).toBe(403);
  expect((await call("admin/overview", undefined, "", spoof)).status).toBe(401);
  const store = (id: string) => stores.get("user:" + id)!;
  async function root(id: string) {
    const identity = await store(id).get<{ vaultSalt: string }>("identity");
    return deriveUserRootKey(env.MASTER_VAULT_SECRET, id, identity!.vaultSalt);
  }
  const vault = await store(owner.user.id).get<{
    credentials: Envelope;
    visibility: Envelope;
  }>("vault");
  const first = await root(owner.user.id),
    second = await root(member.user.id);
  for (const envelope of [vault!.credentials, vault!.visibility]) {
    await expect(unseal(envelope, first, owner.user.id)).resolves.toMatchObject(
      { account: "student-alpha" },
    );
    await expect(unseal(envelope, second, owner.user.id)).rejects.toThrow();
    await expect(unseal(envelope, first, member.user.id)).rejects.toThrow();
  }
  const overview = (await call("admin/overview", undefined, owner.cookie)).data;
  expect(overview.activeConnections.schoology).toBe(2);
  expect(JSON.stringify(overview)).not.toMatch(
    /student-alpha|student-beta|vaultSalt|credentials|tokenHash|synthetic-alpha/,
  );
});
it("checks provider features on every request and verifies owner authority inside Directory", async () => {
  const { call, pair, env } = harness(),
    { owner, member } = await pair();
  const request = (path: string, b?: unknown) =>
    call(path, b, member.cookie, {
      "X-GV-User-Features": JSON.stringify(OWNER_DEFAULT_FEATURES),
    });
  expect((await request("status")).data.portals).not.toHaveProperty("carmen");
  for (const response of [
    await request("carmen/status", {}),
    await request("carmen/compatibility"),
    await request("refresh/start", { provider: "carmen" }),
  ])
    expect(response).toMatchObject({
      status: 403,
      data: { error: "featureDisabled" },
    });
  expect(await request("admin/overview")).toMatchObject({
    status: 403,
    data: { error: "adminRequired" },
  });
  expect(
    (
      await directory(env).fetch(
        new Request("https://directory.internal/api/admin/overview", {
          headers: { "X-GV-User-Role": "owner" },
        }),
      )
    ).status,
  ).toBe(401);
  await call(
    "admin/users/update",
    {
      userId: member.user.id,
      features: { carmen: true, campus: false, schoology: false, admin: true },
    },
    owner.cookie,
  );
  const status = (await request("status")).data;
  expect(status.portals).toHaveProperty("carmen");
  expect(status.portals).not.toHaveProperty("campus");
  expect(status.user.features.admin).toBe(false);
  expect((await request("carmen/compatibility")).status).toBe(200);
  for (const path of [
    "campus/status",
    "scan/start",
    "course-visibility",
    "schoology/disconnect",
  ])
    expect(await request(path, {})).toMatchObject({
      status: 403,
      data: { error: "featureDisabled" },
    });
  expect(
    (await request("refresh/start", { provider: "schoology" })).status,
  ).toBe(403);
});
it("clears only the caller, rotates reset IDs and keeps the other user's visibility", async () => {
  const { call, owner, member } = await connected();
  expect(
    (await call("workspace", { saved: saved("student-beta") }, member.cookie))
      .data.revision,
  ).toBe(1);
  const clear = () => call("account/clear-data", {}, member.cookie);
  const reset = (await clear()).data.resetId;
  expect(reset).toBeTruthy();
  const workspace = (await call("workspace", undefined, member.cookie)).data;
  expect(workspace.saved).toBeUndefined();
  expect(workspace.status).toMatchObject({
    resetId: reset,
    workspaceRevision: 0,
  });
  expect((await call("status", undefined, member.cookie)).data).toMatchObject({
    resetId: reset,
    connected: false,
    schoologyConnected: false,
  });
  expect((await clear()).data.resetId).not.toBe(reset);
  expect(
    (await call("status", undefined, owner.cookie)).data.schoologyVisibility
      .hidden,
  ).toEqual(["100"]);
  expect(
    (await call("admin/overview", undefined, owner.cookie)).data
      .activeConnections.schoology,
  ).toBe(1);
});
it("purges the deleted member's storage and alarm while preserving the owner", async () => {
  const { call, stores, owner, member } = await connected();
  const target = stores.get("user:" + member.user.id)!;
  await call("workspace", { saved: saved("student-beta") }, member.cookie);
  expect(target.data.has("workspace-sync")).toBe(true);
  await target.setAlarm(Date.now() + 60000);
  expect(
    (await call("admin/users/delete", { userId: member.user.id }, owner.cookie))
      .status,
  ).toBe(200);
  expect(target.data.size).toBe(0);
  expect(target.alarm).toBeNull();
  expect(
    (await call("status", undefined, member.cookie)).data.authenticated,
  ).toBe(false);
  expect((await call("status", undefined, owner.cookie)).data.account).toBe(
    "student-alpha",
  );
  expect(
    (await call("admin/overview", undefined, owner.cookie)).data.users,
  ).toHaveLength(1);
});
it("releases the global slot when Browser Run fails to open", async () => {
  const { call, login } = harness();
  const owner = await login();
  expect(
    (await call("carmen/start", {}, owner.cookie)).status,
  ).toBeGreaterThanOrEqual(500);
  const { browser } = (await call("admin/overview", undefined, owner.cookie))
    .data;
  expect(browser).toMatchObject({ activeSessions: 0, interactiveLogins: 1 });
});

it("gates live provider alarms after an admin disables a connected provider", async () => {
  const { call, pair, env, stores } = harness();
  const { owner, member } = await pair();
  await call("status", undefined, member.cookie);
  const store = stores.get("user:" + member.user.id)!;
  const identity = await store.get<{ vaultSalt: string }>("identity");
  const root = await deriveUserRootKey(
    env.MASTER_VAULT_SECRET,
    member.user.id,
    identity!.vaultSalt,
  );
  const saved = await seal(
    {
      browserMs: 0,
      connection: {
        portal: "https://example.test/campus/",
        account: "fixture",
        selected: [],
        keepConnected: true,
        nextMaintenance: Date.now() - 1000,
      },
    },
    root,
    member.user.id,
  );
  await store.put("portal-campus", saved);
  await call(
    "admin/users/update",
    { userId: member.user.id, features: { campus: false } },
    owner.cookie,
  );
  const vault = env.USER_VAULT.get(
    env.USER_VAULT.idFromName("user:" + member.user.id),
  ) as unknown as { alarm(): Promise<void> };
  await vault.alarm();
  expect(await store.get("portal-campus")).toEqual(saved);
  expect(store.alarm).toBeNull();
});

it("invalidates only the reset member’s sessions, preserving the owner session", async () => {
  const { call, pair, login } = harness();
  const { owner, member } = await pair();
  const email = member.user.email;
  const target = { userId: member.user.id };
  expect(
    (await call("admin/users/allow-reset", target, member.cookie)).status,
  ).toBe(403);
  expect(
    (await call("admin/users/allow-reset", target, owner.cookie)).status,
  ).toBe(200);
  const active = async (cookie: string) =>
    (await call("status", undefined, cookie)).data.authenticated;
  expect(await active(member.cookie)).toBe(false);
  expect(await active(owner.cookie)).toBe(true);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 31000);
  const duringReset = await login(email).finally(() => vi.useRealTimers());
  expect(await active(duringReset.cookie)).toBe(true);
  const reset = await call("auth/set-password", {
    email,
    password: "new-password-123",
  });
  expect(await active(duringReset.cookie)).toBe(false);
  expect(reset.data.user.id).toBe(member.user.id);
  expect(await active(reset.cookie)).toBe(true);
  expect(await active(owner.cookie)).toBe(true);
});

it("binds encrypted workspaces to the hosted user, key, and connected account", async () => {
  const { call, env, stores, owner, member } = await connected();
  const a = stores.get("user:" + owner.user.id)!;
  const b = stores.get("user:" + member.user.id)!;
  const write = { saved: saved("student-alpha") };
  expect((await call("workspace", write, owner.cookie)).data.revision).toBe(1);
  expect(
    (await call("workspace", undefined, member.cookie)).data.saved,
  ).toBeUndefined();
  for (const body of [undefined, { saved: saved("student-beta") }])
    expect(
      await call("workspace", body, member.cookie, {
        "X-Workspace-User": owner.user.id,
      }),
    ).toMatchObject({ status: 403, data: { error: "identityMismatch" } });
  for (const account of ["student-alpha", ""])
    expect(
      await call("workspace", { saved: saved(account) }, member.cookie),
    ).toMatchObject({
      status: 409,
      data: { error: "workspaceAccountMismatch" },
    });
  const envelope = (await a.get<Envelope>("workspace-sync"))!;
  expect(JSON.stringify([...a.data])).not.toContain('"scenarios"');
  const key = async (id: string) => {
    const identity = await stores
      .get("user:" + id)!
      .get<{ vaultSalt: string }>("identity");
    return deriveUserRootKey(env.MASTER_VAULT_SECRET, id, identity!.vaultSalt);
  };
  const root = await key(owner.user.id);
  await expect(unseal(envelope, root, owner.user.id)).resolves.toMatchObject({
    schema: 1,
    ...write,
  });
  await expect(unseal(envelope, root, member.user.id)).rejects.toThrow();
  await expect(
    unseal(envelope, await key(member.user.id), owner.user.id),
  ).rejects.toThrow();
  expect(
    (await call("workspace", { saved: saved("student-beta") }, member.cookie))
      .data.revision,
  ).toBe(1);
  await b.put("workspace-sync", envelope);
  const recovered = (await call("workspace", undefined, member.cookie)).data;
  expect(recovered).toMatchObject({
    revision: 0,
    status: { workspaceRevision: 0 },
  });
  expect(recovered.saved).toBeUndefined();
  expect(b.data.has("workspace-sync")).toBe(false);
  expect(
    (await call("status", undefined, member.cookie)).data.workspaceRevision,
  ).toBe(0);
  expect((await call("workspace", undefined, owner.cookie)).data.saved).toEqual(
    write.saved,
  );
});

it("keeps the synced workspace on Schoology disconnect only while Carmen is connected", async () => {
  const { call, env, stores, owner, member } = await connected();
  const store = stores.get("user:" + owner.user.id)!;
  const identity = await store.get<{ vaultSalt: string }>("identity");
  const root = await deriveUserRootKey(
    env.MASTER_VAULT_SECRET,
    owner.user.id,
    identity!.vaultSalt,
  );
  await store.put(
    "portal-carmen",
    await seal(
      {
        browserMs: 0,
        connection: {
          account: "carmen-account",
          selected: [],
          portal: "https://osu.instructure.com/",
        },
      },
      root,
      owner.user.id,
    ),
  );
  for (const { cookie, user } of [owner, member]) {
    const account = (await call("status", undefined, cookie)).data.account;
    expect(
      (await call("workspace", { saved: saved(account) }, cookie)).data
        .revision,
    ).toBe(1);
    expect((await call("schoology/disconnect", {}, cookie)).status).toBe(200);
    const preserved = user.id === owner.user.id;
    expect(stores.get("user:" + user.id)!.data.has("workspace-sync")).toBe(
      preserved,
    );
    const result = (await call("workspace", undefined, cookie)).data;
    expect(result.status.workspaceRevision).toBe(preserved ? 1 : 0);
    expect(result.saved).toEqual(preserved ? saved(account) : undefined);
  }
});

it("batches folder reads and checks stored credentials on roots without a users/me request", async () => {
  const { env, call, owner } = await connected();
  const vault = userVault(env, owner.user.id) as unknown as {
    upstream: (request: Request) => Promise<Response>;
  };
  const upstream = vault.upstream;
  const requests = vi
    .spyOn(vault, "upstream")
    .mockImplementation(async (request) => {
      const path = new URL(request.url).pathname;
      if (path.includes("/folder/"))
        return Response.json({
          "folder-item": [{ id: path.split("/").pop() }],
        });
      return upstream(request);
    });
  const start = () => call("scan/start", { includeRoots: true }, owner.cookie);
  const {
    data: { scan },
  } = await start();
  expect(
    requests.mock.calls.map(([r]) => new URL(r.url).pathname).sort(),
  ).toEqual([
    "/v1/users/student-alpha/grades",
    "/v1/users/student-alpha/sections",
  ]);
  const batch = (...ids: string[]) =>
    call(
      "scan/read-batch",
      {
        scan,
        jobs: ids.map((extra) => ({
          resource: "folder",
          section: "100",
          extra,
        })),
      },
      owner.cookie,
    );
  expect((await batch("11", "12")).data.results).toEqual(
    ["11", "12"].map((id) => ({
      ok: true,
      value: { data: { "folder-item": [{ id }] }, next: false },
    })),
  );
  expect((await batch("../invalid")).status).toBe(400);
  requests.mockImplementation(async () => new Response(null, { status: 401 }));
  expect(await start()).toMatchObject({
    status: 401,
    data: { error: "schoologyCredentialsRejected" },
  });
});

it("skips provider probes on warm refresh and unchanged Directory updates on commit", async () => {
  const { env, call, owner } = await connected();
  const rpc = vi.spyOn(directory(env), "fetch");
  const connectedProbe = vi.spyOn(PortalService.prototype, "connected");
  try {
    const refresh = await call(
      "refresh/start",
      { provider: "schoology", includeRoots: true, prefetchMetadata: true },
      owner.cookie,
    );
    expect(connectedProbe).not.toHaveBeenCalled();
    const { scan } = refresh.data.schoology.value;
    expect((await call("scan/commit", { scan }, owner.cookie)).status).toBe(
      200,
    );
    const updates = () =>
      rpc.mock.calls.filter(
        ([input]) =>
          input instanceof Request &&
          input.url.endsWith("/internal/user/providers"),
      );
    expect(updates()).toHaveLength(0);
    expect((await call("schoology/disconnect", {}, owner.cookie)).status).toBe(
      200,
    );
    expect(updates()).toHaveLength(1);
  } finally {
    connectedProbe.mockRestore();
    rpc.mockRestore();
  }
});
