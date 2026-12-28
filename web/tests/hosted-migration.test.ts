import { describe, expect, it } from "vitest";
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
