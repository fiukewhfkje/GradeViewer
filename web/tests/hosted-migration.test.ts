import { PortalService } from "../worker/portal";
import { hash, seal, unseal, type Envelope } from "../worker/crypto";
import type { PortalBinding } from "../worker/portal-browser";
import { CookieJar } from "tough-cookie";
import { describe, expect, it, vi } from "vitest";
import {
  encryptMigrationBackup,
  decryptMigrationBackup,
  MigrationError,
  type MigrationPayload,
} from "../shared/migration";
import { harness } from "./hosted-harness";
import { syntheticCourses } from "./schoology-fixture";
import { reconcile } from "../src/core/reconcile";

describe("encrypted .gvpack migration format", () => {
  it("encrypts and decrypts a complete backup and rejects wrong passwords or tampering", async () => {
    const now = Date.parse("2026-12-28T15:00:00Z");
    const courses = reconcile(syntheticCourses(now), [], now);
    const payload: MigrationPayload = {
      schema: 1,
      exportedAt: now,
      sourceOrigin: "https://gradeviewer.old-user.workers.dev",
      local: {
        saved: {
          schema: 1,
          account: "student-alpha",
          courses,
          scenarios: {
            [courses[0].id]: {
              scores: { "a-1": 98 },
              ignored: [],
              added: [],
            },
          },
          gpa: { weighting: "equal", courses: {} },
        },
        appearance: {
          theme: "dark",
          gradeOrder: "letter",
          courseDensity: "compact",
        },
      },
      credentials: {
        schoology: { key: "alpha", secret: "secret-alpha", account: "student-alpha" },
        visibility: { account: "student-alpha", hidden: ["999"] },
      },
    };

    const encrypted = await encryptMigrationBackup(payload, "my-old-password-123", 100_000);
    expect(encrypted).not.toContain("secret-alpha");
    expect(encrypted).not.toContain("student-alpha");

    const decrypted = await decryptMigrationBackup(encrypted, "my-old-password-123");
    expect(decrypted.local?.appearance?.theme).toBe("dark");
    expect(decrypted.local?.saved?.courses).toHaveLength(courses.length);
    expect(decrypted.credentials?.schoology?.key).toBe("alpha");
    expect(decrypted.credentials?.visibility?.hidden).toEqual(["999"]);

    await expect(
      decryptMigrationBackup(encrypted, "wrong-password-123"),
    ).rejects.toMatchObject({ code: "invalidBackupPassword" });

    const parsed = JSON.parse(encrypted);
    parsed.cipher.data = "AAAA" + parsed.cipher.data.slice(4);
    await expect(
      decryptMigrationBackup(JSON.stringify(parsed), "my-old-password-123"),
    ).rejects.toBeInstanceOf(MigrationError);

    await expect(
      decryptMigrationBackup('{"format":"wrong"}', "my-old-password-123"),
    ).rejects.toMatchObject({ code: "invalidBackupFile" });
  });
});

describe("hosted POST /api/account/import-backup", () => {
  it("verifies and seals Schoology keys, restores visibility, preserves expired IC selection, and enforces feature flags", async () => {
    const { call, pair } = harness();
    const { owner, member } = await pair();

    // Member imports Schoology + visibility + Campus (expired cookies) + smuggled Carmen
    const res = await call(
      "account/import-backup",
      {
        schoology: { key: "beta", secret: "beta-secret" },
        visibility: { account: "student-beta", hidden: ["202", "203"] },
        campus: {
          portal: "https://ohio.infinitecampus.org/campus/portal/students/dublin.jsp",
          selected: ["1:100", "1:101"],
        },
        carmen: {
          portal: "https://osu.instructure.com",
          selected: ["101"],
        },
      },
      member.cookie,
    );
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({
      ok: true,
      account: "student-beta",
      schoology: { status: "connected", account: "student-beta" },
      visibility: { status: "imported", count: 2 },
      campus: { status: "needsReconnect", selectedCount: 2 },
      carmen: { status: "disabled" },
    });

    // Member status immediately reflects imported Schoology + hidden courses + IC selection, and NO Carmen
    const memberStatus = await call("status", undefined, member.cookie);
    expect(memberStatus.data.schoologyConnected).toBe(true);
    expect(memberStatus.data.account).toBe("student-beta");
    expect(memberStatus.data.schoologyVisibility?.hidden).toEqual(["202", "203"]);
    expect(memberStatus.data.portals?.campus).toMatchObject({
      connected: false,
      needsReconnect: true,
      portal: "https://ohio.infinitecampus.org/campus/portal/students/dublin.jsp",
      selected: ["1:100", "1:101"],
    });
    expect(memberStatus.data.portals?.carmen).toBeUndefined();

    // Owner vault remains 100% untouched by Member's import
    const ownerStatus = await call("status", undefined, owner.cookie);
    expect(ownerStatus.data.schoologyConnected).toBe(false);
    expect(ownerStatus.data.account).toBeUndefined();

    // Admin overview reflects active verified connections (Schoology active; expired IC awaits reconnect)
    const overview = await call("admin/overview", undefined, owner.cookie);
    expect(overview.data.activeConnections).toEqual({
      schoology: 1,
      campus: 0,
      carmen: 0,
    });
  });

  it("handles invalid Schoology keys cleanly without corrupting vault", async () => {
    const { call, login } = harness();
    const owner = await login();
    const res = await call(
      "account/import-backup",
      {
        schoology: { key: "invalid-key", secret: "bad" },
      },
      owner.cookie,
    );
    expect(res.status).toBe(200);
    expect(res.data.schoology.status).toBe("failed");
    const status = await call("status", undefined, owner.cookie);
    expect(status.data.schoologyConnected).toBe(false);
  });
});

const campusPortal =
  "https://ohio.infinitecampus.org/campus/portal/students/dublin.jsp";
it("accepts a 3 MiB credential body and restores 512 hidden sections", async () => {
  const { call, login } = harness();
  const { cookie } = await login();
  const body = {
    schoology: { key: "alpha", secret: "secret" },
    visibility: {
      account: "student-alpha",
      hidden: Array.from({ length: 512 }, (_, i) => String(i + 1)),
    },
    padding: "",
  };
  body.padding = "x".repeat(3 * 1024 * 1024 - JSON.stringify(body).length);
  const result = await call("account/import-backup", body, cookie);
  expect(result.status).toBe(200);
  expect(result.data.visibility.count).toBe(512);
  expect(
    (await call("status", undefined, cookie)).data.schoologyVisibility.hidden,
  ).toHaveLength(512);
  body.padding += "x";
  const oversized = await call("account/import-backup", body, cookie, {
    "Content-Length": String(JSON.stringify(body).length),
  });
  expect(oversized.status).toBe(413);
  expect(oversized.data.error).toBe("requestTooLarge");
  expect((await call("account/import-backup", body, cookie)).status).toBe(413);
});

it("blocks declared and verified Schoology switches before importing any provider", async () => {
  const { call, login } = harness();
  const { cookie } = await login();
  const upload = (body: unknown) => call("account/import-backup", body, cookie);
  await upload({ schoology: { key: "alpha", secret: "secret" } });
  const before = (await call("status", undefined, cookie)).data;
  for (const account of [undefined, "student-beta"]) {
    const result = await upload({
      schoology: {
        key: account ? "invalid" : "beta",
        secret: "secret",
        account,
      },
      visibility: { hidden: ["999"] },
      campus: { portal: campusPortal, selected: ["test"] },
      carmen: { portal: "https://osu.instructure.com", selected: ["other"] },
    });
    expect(result.status).toBe(409);
    expect(result.data.error).toBe("disconnectBeforeSwitchingAccounts");
    expect(result.data.account).toBeUndefined();
    const after = (await call("status", undefined, cookie)).data;
    for (const field of [
      "account",
      "revision",
      "portals",
      "schoologyVisibility",
    ])
      expect(after[field]).toEqual(before[field]);
  }
  expect(
    (await upload({ schoology: { key: "invalid", secret: "secret" } })).data
      .account,
  ).toBeUndefined();
});

it.each(["history", "categories", "assignments", "removed", "account"])(
  "rejects malformed saved %s",
  async (field) => {
    const courses = reconcile(syntheticCourses(1), [], 1);
    const saved = { schema: 1 as const, courses, scenarios: {} };
    if (field === "account") Object.assign(saved, { account: 7 });
    else Object.assign(courses[0], { [field]: [{}] });
    const text = await encryptMigrationBackup(
      { schema: 1, exportedAt: 1, local: { saved } },
      "fixture-password",
      100000,
    );
    await expect(
      decryptMigrationBackup(text, "fixture-password"),
    ).rejects.toMatchObject({ code: "invalidBackupFile" });
  },
);

it("verifies the imported profile, filters jar cookies and preserves a healthy session on failure", async () => {
  const { stores, login, call } = harness();
  const { user, cookie } = await login();
  await call("status", undefined, cookie);
  const storage = stores.get(
    "user:" + user.id,
  )! as unknown as DurableObjectStorage;
  const upstream = vi.fn(async (_req: Request) =>
    Response.json([{ studentNumber: "12345" }]),
  );
  const service = new PortalService(storage, "synthetic", undefined, upstream);
  const jar = new CookieJar();
  jar.setCookieSync("district=yes; Path=/", campusPortal);
  jar.setCookieSync("foreign=no; Path=/", "https://example.test");
  const profileAccount = (
    await hash(new URL(campusPortal).origin + "\0profile\0" + "12345")
  ).replace(/[^a-zA-Z0-9]/g, "");
  const backup = {
    portal: campusPortal,
    selected: ["course"],
    jar: jar.serializeSync()!,
    profileAccount,
    account: profileAccount,
    subject: "not-trusted",
  };
  const stored = () => storage.get<Envelope>("portal-campus");
  const read = async () =>
    unseal<{
      connection: {
        account?: string;
        subject?: string;
        profileAccount?: string;
        jar?: { cookies: unknown[] };
      };
    }>((await stored())!, "synthetic");
  expect(
    (await service.importBackup({ ...backup, profileAccount: "wrong" })).status,
  ).toBe("needsReconnect");
  const fallback = (await read()).connection;
  expect(fallback.account).toBeUndefined();
  expect(fallback.profileAccount).toBeUndefined();
  expect(fallback.subject).toBeUndefined();
  expect((await service.importBackup(backup)).status).toBe("connected");
  expect(upstream.mock.calls.at(-1)?.[0].headers.get("Cookie")).toBe(
    "district=yes",
  );
  const verified = (await read()).connection;
  expect(verified.profileAccount).toBe(profileAccount);
  expect(verified.account).toBe(profileAccount);
  expect(verified.subject).toBeUndefined();
  expect(verified.jar?.cookies).toHaveLength(1);
  const before = await stored();
  expect(await service.importBackup({ ...backup, selected: [] })).toMatchObject({
    status: "connected",
    keptExisting: true,
    selectedCount: 1,
  });
  upstream.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(
    await service.importBackup({ ...backup, account: undefined, selected: [] }),
  ).toMatchObject({
    status: "needsReconnect",
    keptExisting: true,
  });
  for (const cookies of [
    Array(401).fill(backup.jar.cookies[0]),
    [{ ...backup.jar.cookies[0], value: "x".repeat(10001) }],
  ]) {
    await expect(
      service.importBackup({ ...backup, jar: { cookies } }),
    ).rejects.toMatchObject({ code: "invalidBackupFile" });
  }
  expect(await stored()).toEqual(before);
});

it("binds Carmen identity to the live profile and keeps it through an expired import", async () => {
  const { stores, login, call } = harness();
  const { user, cookie } = await login();
  await call("status", undefined, cookie);
  const storage = stores.get(
    "user:" + user.id,
  )! as unknown as DurableObjectStorage;
  const upstream = vi.fn(async () => Response.json({ id: 314 }));
  const service = new PortalService(
    storage,
    "synthetic",
    undefined,
    upstream,
    "carmen",
  );
  const portal = "https://osu.instructure.com";
  const jar = new CookieJar();
  jar.setCookieSync("canvas_session=synthetic; Path=/", portal);
  const backup = {
    portal,
    subject: "untrusted",
    profileAccount: "untrusted",
    jar: jar.serializeSync(),
  };
  expect((await service.importBackup(backup)).status).toBe("connected");
  const before = await storage.get<Envelope>("portal-carmen");
  const verified = await unseal<{
    connection: {
      portal: string;
      entry?: string;
      subject: string;
      profileAccount?: string;
    };
  }>(before!, "synthetic");
  expect(verified.connection.subject).toBe("314");
  expect(verified.connection.portal).toBe("https://osu.instructure.com/");
  expect(verified.connection.entry).toBe("https://osu.instructure.com/");
  expect(verified.connection.profileAccount).toBeUndefined();
  upstream.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect((await service.importBackup(backup)).status).toBe("needsReconnect");
  expect(await storage.get("portal-carmen")).toEqual(before);
  upstream.mockResolvedValueOnce(Response.json({ id: 999 }));
  await expect(service.importBackup(backup)).rejects.toMatchObject({
    status: 409,
    code: "disconnectBeforeSwitchingAccounts",
  });
  expect(await storage.get("portal-carmen")).toEqual(before);
});

it("keeps existing active Schoology on fast re-import and warns on rejected replacement keys", async () => {
  const { login, call } = harness();
  const { cookie } = await login();
  const first = await call(
    "account/import-backup",
    { schoology: { key: "alpha", secret: "secret-a", account: "student-alpha" } },
    cookie,
  );
  expect(first.status).toBe(200);
  expect(first.data.schoology).toEqual({
    status: "connected",
    account: "student-alpha",
  });

  const same = await call(
    "account/import-backup",
    { schoology: { key: "alpha", secret: "secret-a", account: "student-alpha" } },
    cookie,
  );
  expect(same.status).toBe(200);
  expect(same.data.schoology).toEqual({
    status: "connected",
    account: "student-alpha",
    keptExisting: true,
  });

  const bad = await call(
    "account/import-backup",
    {
      schoology: {
        key: "bad-key",
        secret: "bad-secret",
        account: "student-alpha",
      },
    },
    cookie,
  );
  expect(bad.status).toBe(200);
  expect(bad.data.schoology).toMatchObject({
    status: "failed",
    keptExisting: true,
  });
});

it("rejects portal backup import while a sign-in browser is active", async () => {
  const { stores, login, call } = harness();
  const { user, cookie } = await login();
  await call("status", undefined, cookie);
  const storage = stores.get(
    "user:" + user.id,
  )! as unknown as DurableObjectStorage;
  const service = new PortalService(storage, "synthetic", undefined, vi.fn(), "carmen");
  const sealed = await seal(
    {
      browserMs: 0,
      connection: {
        portal: "https://osu.instructure.com/",
        selected: [],
        pending: {
          id: "sess-1",
          attempt: "att-1",
          started: Date.now(),
          expires: Date.now() + 60_000,
        },
      },
    },
    "synthetic",
  );
  await storage.put("portal-carmen", sealed);
  await expect(
    service.checkImportConflict({ portal: "https://osu.instructure.com" }),
  ).rejects.toMatchObject({ status: 409, code: "portalSignInInProgress" });
});

it("keeps browser lease allocated if closing the browser fails", async () => {
  const { stores, login, call } = harness();
  const { user, cookie } = await login();
  await call("status", undefined, cookie);
  const storage = stores.get(
    "user:" + user.id,
  )! as unknown as DurableObjectStorage;
  const releaseBrowser = vi.fn(async () => {});
  const binding = {
    devtools: {
      close: vi.fn(async () => {
        throw new Error("close failed");
      }),
    },
  } as unknown as PortalBinding;
  const service = new PortalService(
    storage,
    "synthetic",
    binding,
    vi.fn(),
    "campus",
    undefined,
    { releaseBrowser },
  );
  await storage.put("browser-lease-campus", {
    leaseId: "lease-1",
    started: Date.now() - 1000,
    kind: "interactive",
  });
  await storage.put(
    "portal-campus",
    await seal(
      {
        browserMs: 0,
        connection: {
          portal: "https://ohio.infinitecampus.org/",
          selected: [],
          pending: {
            id: "sess-close-fail",
            attempt: "att-1",
            started: Date.now() - 1000,
            expires: Date.now() + 60_000,
          },
        },
      },
      "synthetic",
    ),
  );
  const revoked = await service.revokeSignIn();
  expect(revoked.pendingCleanup).toBe(true);
  expect(releaseBrowser).not.toHaveBeenCalled();
  expect(await storage.get("browser-lease-campus")).toBeDefined();
});

it("rejects duplicate course or assignment IDs and malformed scenarios or GPA in backups", async () => {
  const baseCourses = reconcile(syntheticCourses(1), [], 1);
  const badVariants: unknown[] = [
    {
      schema: 1,
      courses: [baseCourses[0], { ...baseCourses[0] }],
      scenarios: {},
    },
    {
      schema: 1,
      courses: [
        {
          ...baseCourses[0],
          assignments: [
            baseCourses[0].assignments[0],
            { ...baseCourses[0].assignments[0] },
          ],
        },
      ],
      scenarios: {},
    },
    {
      schema: 1,
      courses: baseCourses,
      scenarios: { [baseCourses[0].id]: { scores: { x: "bad" }, ignored: [], added: [] } },
    },
    {
      schema: 1,
      courses: baseCourses,
      scenarios: {},
      gpa: { weighting: "invalid", courses: {} },
    },
  ];
  for (const saved of badVariants) {
    const text = await encryptMigrationBackup(
      { schema: 1, exportedAt: 1, local: { saved: saved as never } },
      "fixture-password",
      100000,
    );
    await expect(
      decryptMigrationBackup(text, "fixture-password"),
    ).rejects.toMatchObject({ code: "invalidBackupFile" });
  }
});

it.each(["import", "scan"])(
  "clears a local workspace on first Schoology %s and keeps it on same-account reimport",
  async (method) => {
    const { login, call, stores } = harness();
    const { cookie, user } = await login();
    const saved = { schema: 1, courses: [], scenarios: {} };
    const schoology = {
      key: "alpha",
      secret: "secret-a",
      account: "student-alpha",
    };
    const restore = () => call("account/import-backup", { schoology }, cookie);
    expect((await call("workspace", { saved }, cookie)).data.revision).toBe(1);
    if (method === "import") {
      expect((await restore()).data.schoology.status).toBe("connected");
    } else {
      const start = await call(
        "scan/start",
        { ...schoology, includeRoots: true, prefetchMetadata: true },
        cookie,
      );
      expect(
        (await call("scan/commit", { scan: start.data.scan }, cookie)).status,
      ).toBe(200);
    }
    expect(stores.get("user:" + user.id)!.data.has("workspace-sync")).toBe(
      false,
    );
    expect(
      (await call("status", undefined, cookie)).data.workspaceRevision,
    ).toBe(0);
    const bound = { ...saved, account: schoology.account };
    expect(
      (await call("workspace", { saved: bound, baseRevision: 0 }, cookie)).data
        .revision,
    ).toBe(1);
    expect((await restore()).data.schoology.keptExisting).toBe(true);
    expect((await call("workspace", undefined, cookie)).data.saved).toEqual(
      bound,
    );
  },
);
