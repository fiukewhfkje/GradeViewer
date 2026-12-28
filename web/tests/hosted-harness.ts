import worker, { Directory, UserVault, type Env } from "../worker/index";
import { syntheticPayload } from "./schoology-fixture";
import type { PortalBinding } from "../worker/portal-browser";
import type { HostedUser } from "../shared/contracts";

class MemoryStorage {
  data = new Map<string, unknown>();
  alarm: number | null = null;
  async get<T>(key: string) {
    return structuredClone(this.data.get(key)) as T | undefined;
  }
  async put(key: string | Record<string, unknown>, value?: unknown) {
    for (const [k, v] of Object.entries(
      typeof key === "string" ? { [key]: value } : key,
    ))
      this.data.set(k, structuredClone(v));
  }
  async delete(keys: string | string[]) {
    for (const k of [keys].flat()) this.data.delete(k);
  }
  async deleteAll() {
    this.data.clear();
  }
  async getAlarm() {
    return this.alarm;
  }
  async setAlarm(value: number) {
    this.alarm = value;
  }
  async deleteAlarm() {
    this.alarm = null;
  }
  async transaction<T>(run: (storage: MemoryStorage) => Promise<T>) {
    return run(this);
  }
}
class SyntheticVault extends UserVault {
  protected upstream = async (request: Request) => {
    const key = request.headers
      .get("Authorization")
      ?.match(/oauth_consumer_key="([^"]+)"/)?.[1];
    if (!key || !["alpha", "beta"].includes(key))
      return new Response(null, { status: 401 });
    const account = "student-" + key,
      section = key === "alpha" ? "100" : "101";
    const p = syntheticPayload(section),
      path = new URL(request.url).pathname.slice(4);
    const routes: Record<string, unknown> = {
      "users/me": { uid: account },
      ["users/" + account + "/sections"]: { section: [p.section] },
      ["users/" + account + "/grades"]: p.grades,
      ["sections/" + section]: p.section,
      ["sections/" + section + "/grade_items"]: { assignment: p.items },
      ["sections/" + section + "/grading_categories"]: {
        grading_category: p.categories,
      },
      ["sections/" + section + "/grading_periods"]: {
        grading_period: p.periods,
      },
    };
    return Object.hasOwn(routes, path)
      ? Response.json(routes[path])
      : new Response(null, { status: 404 });
  };
}
export const ownerEmail = "owner@example.test",
  memberEmail = "member@example.test";
export function harness(overrides: Partial<Env> = {}) {
  const stores = new Map<string, MemoryStorage>();
  const env: Env = {
    OWNER_EMAIL: " OWNER@Example.test ",
    MASTER_VAULT_SECRET: "synthetic-master-secret-for-tests",
    DEV_AUTH_MODE: "1",
    ADMIN_ENABLED: "1",
    ASSETS: {
      fetch: async () =>
        new Response("page", { headers: { "Content-Type": "text/html" } }),
    },
    BROWSER: {
      acquire: async () => {
        throw new Error("unavailable");
      },
    } as unknown as PortalBinding,
    DIRECTORY: namespace(Directory),
    USER_VAULT: namespace(SyntheticVault),
    ...overrides,
  };
  function namespace(Class: typeof Directory | typeof SyntheticVault) {
    const instances = new Map<string, Directory | UserVault>();
    return {
      idFromName: (name: string) => name,
      get(id: string) {
        if (!instances.has(id)) {
          const storage = new MemoryStorage();
          stores.set(id, storage);
          instances.set(
            id,
            new Class({ storage } as unknown as DurableObjectState, env),
          );
        }
        return instances.get(id);
      },
    } as unknown as DurableObjectNamespace;
  }
  async function call(
    path: string,
    body?: unknown,
    cookie = "",
    headers: Record<string, string> = {},
    origin = "https://fixture.test",
  ) {
    const response = await worker.fetch(
      new Request(origin + "/api/" + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
          Cookie: cookie,
          ...headers,
        },
        body: JSON.stringify(body),
      }),
      env,
    );
    const data = await response.json<Record<string, any>>();
    return {
      status: response.status,
      data,
      headers: response.headers,
      cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "",
    };
  }
  async function login(email = ownerEmail) {
    const { data } = await call("auth/request-code", { email });
    const result = await call("auth/verify-code", {
      email,
      code: data.devCode,
    });
    if (!result.cookie) throw new Error("Synthetic login failed");
    return { cookie: result.cookie, user: result.data.user as HostedUser };
  }
  async function pair() {
    const owner = await login();
    await call("admin/users/invite", { email: memberEmail }, owner.cookie);
    const member = await login(memberEmail);
    return { owner, member };
  }
  return { call, login, pair, env, stores };
}
