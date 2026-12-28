import { describe, expect, it } from "vitest";
import { CredentialVault, type Env } from "../worker/index";
import {
  encryptMigrationBackup,
  decryptMigrationBackup,
  repositorySettingsUrl,
  type MigrationPayload,
} from "../src/core/migration";
import { syntheticPayload } from "./schoology-fixture";

class MemoryStorage {
  private map = new Map<string, unknown>();
  alarm: number | null = null;
  async get<T>(key: string) {
    return structuredClone(this.map.get(key)) as T | undefined;
  }
  async put(key: string | Record<string, unknown>, value?: unknown) {
    for (const [k, v] of Object.entries(
      typeof key === "string" ? { [key]: value } : key,
    ))
      this.map.set(k, structuredClone(v));
  }
  async delete(keys: string | string[]) {
    for (const k of [keys].flat()) this.map.delete(k);
  }
  async list() {
    return new Map(this.map);
  }
  async getAlarm() {
    return this.alarm;
  }
  async setAlarm(v: number) {
    this.alarm = v;
  }
  async deleteAlarm() {
    this.alarm = null;
  }
  async transaction<T>(fn: (tx: MemoryStorage) => Promise<T>) {
    return fn(this);
  }
}

class TestVault extends CredentialVault {
  protected upstream = async (request: Request) => {
    const p = syntheticPayload("100");
    const path = new URL(request.url).pathname.slice(4);
    const routes: Record<string, unknown> = {
      "users/me": { uid: "student-1" },
      "users/student-1/sections": { section: [p.section] },
      "users/student-1/grades": p.grades,
      "sections/100": p.section,
      "sections/100/grade_items": { assignment: p.items },
      "sections/100/grading_categories": { grading_category: p.categories },
      "sections/100/grading_periods": { grading_period: p.periods },
    };
    return Object.hasOwn(routes, path)
      ? Response.json(routes[path])
      : new Response(null, { status: 404 });
  };
}

function makeVault(extraEnv: Partial<Env> = {}) {
  const storage = new MemoryStorage();
  const env = {
    APP_PASSWORD: "owner-app-password-1234",
    ...extraEnv,
  } as unknown as Env;
  const vault = new TestVault(
    { storage } as unknown as DurableObjectState,
    env,
  );
  async function call(path: string, body?: unknown, cookie = "") {
    const res = await vault.fetch(
      new Request("https://personal.workers.dev/api/" + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://personal.workers.dev",
          Cookie: cookie,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    return {
      status: res.status,
      data: await res.json<Record<string, any>>(),
      cookie: res.headers.get("Set-Cookie")?.split(";")[0] ?? "",
    };
  }
  return { call, storage, vault };
}

describe("v0.3.7 migration export", () => {
  it("requires authentication and current app password, exports Schoology keys & visibility without modifying vault", async () => {
    const { call } = makeVault();
    const unauth = await call("migration/export", {
      password: "owner-app-password-1234",
    });
    expect(unauth.status).toBe(401);

    const login = await call("login", { password: "owner-app-password-1234" });
    expect(login.status).toBe(200);
    const cookie = login.cookie;

    // Connect Schoology and hide one course
    const start = await call(
      "scan/start",
      {
        key: "schoology-key-1",
        secret: "schoology-secret-1",
        includeRoots: true,
        prefetchMetadata: true,
      },
      cookie,
    );
    expect(start.status).toBe(200);
    const commit = await call("scan/commit", { scan: start.data.scan }, cookie);
    expect(commit.status).toBe(200);
    const st = await call("status", undefined, cookie);
    await call(
      "course-visibility",
      {
        account: "student-1",
        scope: st.data.schoologyVisibility.scope,
        section: "100",
        hidden: true,
      },
      cookie,
    );

    // Wrong password rejected
    const wrong = await call(
      "migration/export",
      { password: "wrong-password-1234" },
      cookie,
    );
    expect(wrong.status).toBe(401);

    // Correct password exports credentials + visibility and leaves vault intact
    const exported = await call(
      "migration/export",
      { password: "owner-app-password-1234" },
      cookie,
    );
    expect(exported.status).toBe(200);
    expect(exported.data.schoology).toEqual({
      key: "schoology-key-1",
      secret: "schoology-secret-1",
      account: "student-1",
    });
    expect(exported.data.visibility).toEqual({
      account: "student-1",
      hidden: ["100"],
    });

    // Vault remains connected and untouched after export
    const after = await call("status", undefined, cookie);
    expect(after.data.schoologyConnected).toBe(true);
    expect(after.data.account).toBe("student-1");
  });

  it("encrypts and decrypts .gvpack payloads and resolves GitHub repo settings URLs", async () => {
    const payload: MigrationPayload = {
      schema: 1,
      exportedAt: Date.now(),
      credentials: {
        schoology: { key: "k", secret: "s", account: "student-1" },
      },
    };
    const encrypted = await encryptMigrationBackup(
      payload,
      "owner-app-password-1234",
      100_000,
    );
    expect(encrypted).not.toContain('"secret":"s"');
    const decrypted = await decryptMigrationBackup(
      encrypted,
      "owner-app-password-1234",
    );
    expect(decrypted.credentials?.schoology?.secret).toBe("s");

    expect(
      repositorySettingsUrl(
        "https://github.com/alice/gradeviewer/actions/workflows/gradeviewer-update.yml",
      ),
    ).toBe("https://github.com/alice/gradeviewer/settings");
    expect(repositorySettingsUrl(undefined)).toBe(
      "https://github.com/?tab=repositories",
    );
  });

  it("stops scheduled IC/Carmen alarms automatically and advertises sunset mode when MIGRATION_SUNSET=1", async () => {
    const { call, storage, vault } = makeVault({ MIGRATION_SUNSET: "1" });
    await storage.setAlarm(Date.now() + 60_000);
    expect(await storage.getAlarm()).not.toBeNull();

    // Even if user never opens the tab again, the next alarm clears itself permanently
    await vault.alarm();
    expect(await storage.getAlarm()).toBeNull();

    // Unauthenticated and authenticated status both report sunset: true
    const locked = await call("status");
    expect(locked.status).toBe(200);
    expect(locked.data.sunset).toBe(true);

    const login = await call("login", { password: "owner-app-password-1234" });
    const unlocked = await call("status", undefined, login.cookie);
    expect(unlocked.data.sunset).toBe(true);

    // Export still works before disconnect, and disconnect clears any scheduled alarm
    await storage.setAlarm(Date.now() + 120_000);
    const exp = await call(
      "migration/export",
      { password: "owner-app-password-1234" },
      login.cookie,
    );
    expect(exp.status).toBe(200);
    const disc = await call("disconnect", {}, login.cookie);
    expect(disc.status).toBe(200);
    expect(await storage.getAlarm()).toBeNull();
  });
});
