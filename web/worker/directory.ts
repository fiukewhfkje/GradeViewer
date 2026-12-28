import {
  MEMBER_DEFAULT_FEATURES,
  OWNER_DEFAULT_FEATURES,
  normalizeEmail,
  type AdminOverview,
  type AdminUserSummary,
  type HostedUser,
  type UserFeatures,
} from "../shared/contracts";
import { hash, equal, random } from "./crypto";
import { sendLoginCode } from "./email";
import {
  cookieName,
  ensure,
  failure,
  json,
  readBody,
  userVault,
  type Env,
} from "./http";
import { ApiError } from "./provider";

type Member = {
  summary: AdminUserSummary;
  vaultSalt: string;
  sessions: { tokenHash: string; expires: number }[];
  requests: number[];
  otp?: { salt: string; digest: string; expires: number; attempts: number };
  deleting?: boolean;
};
type Lease = {
  leaseId: string;
  userId: string;
  kind: "interactive" | "recovery";
  startedAt: number;
};
type State = {
  members: Member[];
  leases: Lease[];
  usage: ReturnType<typeof usage>;
};
function usage(month: string) {
  return { month, usedMs: 0, recoveries: 0, interactiveLogins: 0 };
}
const lifetime = 90 * 86400,
  leaseLimit = 360000;
function member(email: string, owner = false): Member {
  return {
    summary: {
      id: "u_" + random(),
      email,
      role: owner ? "owner" : "member",
      features: {
        ...(owner ? OWNER_DEFAULT_FEATURES : MEMBER_DEFAULT_FEATURES),
      },
      approved: true,
      createdAt: Date.now(),
      providers: { campus: false, carmen: false, schoology: false },
    },
    vaultSalt: random(),
    sessions: [],
    requests: [],
  };
}
function hosted(
  { id, email, role, features }: AdminUserSummary,
  adminEnabled: boolean,
): HostedUser {
  return {
    id,
    email,
    role,
    features: {
      ...features,
      admin: role === "owner" && adminEnabled,
    },
  };
}
function emailDeliveryMode(env: Env): AdminOverview["deployment"]["emailDelivery"] {
  if (env.RESEND_API_KEY && env.AUTH_FROM_EMAIL) return "resend";
  if (env.AUTH_EMAIL_WEBHOOK_URL) return "webhook";
  if (env.DEV_AUTH_MODE === "1") return "dev";
  return "unconfigured";
}
function edit(current: UserFeatures, patch: unknown) {
  if (patch === undefined) return current;
  ensure(patch && typeof patch === "object" && !Array.isArray(patch));
  const next = { ...current };
  for (const key of Object.keys(current) as (keyof UserFeatures)[]) {
    if (key === "admin" || !Object.hasOwn(patch, key)) continue;
    const value = (patch as Record<string, unknown>)[key];
    ensure(typeof value === "boolean");
    next[key] = value;
  }
  return next;
}
function address(input: unknown) {
  const email = normalizeEmail(input);
  if (!email) throw new ApiError(400, "invalidEmail");
  return email;
}
function numericCode() {
  const sample = new Uint32Array(1);
  do {
    crypto.getRandomValues(sample);
  } while (sample[0] >= 4294000000);
  return String(sample[0] % 1000000).padStart(6, "0");
}
function limit(value: string | undefined, fallback: number) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

export class Directory {
  private queue: Promise<void> = Promise.resolve();
  constructor(
    private ctx: DurableObjectState,
    private env: Env,
  ) {}
  private change<T>(operation: (state: State) => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      const owner = normalizeEmail(this.env.OWNER_EMAIL);
      if (!owner) throw new ApiError(503, "serverConfigRequired");
      const saved = await this.ctx.storage.get<State>("directory");
      const state = saved ?? {
        members: [member(owner, true)],
        leases: [],
        usage: usage(""),
      };
      if (
        state.members.find((m) => m.summary.role === "owner")?.summary.email !==
        owner
      )
        throw new ApiError(503, "serverConfigRequired");
      const before = JSON.stringify(saved);
      const now = Date.now(),
        month = new Date(now).toISOString().slice(0, 7);
      if (state.usage.month !== month) state.usage = usage(month);
      state.leases = state.leases.filter((l) => {
        if (l.startedAt + leaseLimit > now) return true;
        state.usage.usedMs += leaseLimit;
        return false;
      });
      for (const m of state.members)
        m.sessions = m.sessions.filter((s) => s.expires > now);
      const response = await operation(state);
      if (before !== JSON.stringify(state))
        await this.ctx.storage.put("directory", state);
      return response;
    });
    this.queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  async fetch(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (
        url.pathname.startsWith("/internal/") &&
        url.hostname !== "directory.internal"
      )
        throw new ApiError(404, "notFound");
      const overview = url.pathname === "/api/admin/overview";
      if (request.method !== (overview ? "GET" : "POST"))
        throw new ApiError(405, "methodNotAllowed");
      const body = overview || !request.body ? {} : await readBody(request);
      const response = await this.change((state) =>
        this.route(state, url.pathname, body, request.headers),
      );
      return typeof response === "function" ? await response() : response;
    } catch (e) {
      return failure(e);
    }
  }
  private async route(
    state: State,
    path: string,
    b: Record<string, unknown>,
    headers: Headers,
  ): Promise<Response | (() => Promise<Response>)> {
    const now = Date.now();
    const { members, usage } = state;
    const maxUsers = limit(this.env.MAX_USERS, 20),
      maxConcurrent = limit(this.env.MAX_CONCURRENT_BROWSERS, 3),
      limitMs = limit(this.env.MONTHLY_BROWSER_LIMIT_MINUTES, 570) * 60000;
    const adminEnabled = this.env.ADMIN_ENABLED === "1";
    const approvedCount = members.filter((m) => m.summary.approved).length;
    const target = members.find((m) => m.summary.id === b.userId);
    const tokenHash =
      path === "/internal/session/resolve"
        ? b.tokenHash
        : headers.get("X-GV-Token-Hash");
    const current = members.find(
      (m) =>
        m.summary.approved && m.sessions.some((s) => s.tokenHash === tokenHash),
    );
    const secure = headers.get("X-GV-Secure") !== "0";
    const cookie = (token = "") => ({
      "Set-Cookie":
        cookieName(secure) +
        "=" +
        token +
        "; Path=/; " +
        (secure ? "Secure; " : "") +
        "HttpOnly; SameSite=Strict; Max-Age=" +
        (token ? lifetime : 0),
    });
    if (path === "/internal/session/resolve") {
      if (!current) return json({ authenticated: false });
      if (
        !current.summary.lastSeenAt ||
        now - current.summary.lastSeenAt >= 300000
      )
        current.summary.lastSeenAt = now;
      return json({
        authenticated: true,
        user: hosted(current.summary, adminEnabled),
        sessionExpires: current.sessions.find((s) => s.tokenHash === tokenHash)!
          .expires,
        vaultSalt: current.vaultSalt,
      });
    }
    if (path === "/internal/user/features")
      return json({
        features: target?.summary.approved ? target.summary.features : null,
      });
    if (path === "/internal/user/providers") {
      ensure(target && b.providers && typeof b.providers === "object");
      const flags = b.providers as Record<string, unknown>;
      for (const k of ["schoology", "campus", "carmen"] as const)
        if (typeof flags[k] === "boolean")
          target.summary.providers[k] = flags[k];
      return json({ ok: true });
    }
    if (path === "/internal/browser/acquire") {
      if (!target?.summary.approved) throw new ApiError(403, "inviteRequired");
      ensure(b.kind === "interactive" || b.kind === "recovery");
      if (state.leases.length >= maxConcurrent)
        throw new ApiError(503, "portalBrowserBusy");
      if (usage.usedMs >= limitMs)
        throw new ApiError(429, "portalBrowserMonthlyLimit");
      const leaseId = random();
      state.leases.push({
        leaseId,
        userId: target.summary.id,
        kind: b.kind,
        startedAt: now,
      });
      return json({ ok: true, leaseId });
    }
    if (path === "/internal/browser/release") {
      const lease = state.leases.find((l) => l.leaseId === b.leaseId);
      if (lease) {
        ensure(
          typeof b.durationMs === "number" && Number.isFinite(b.durationMs),
        );
        state.leases = state.leases.filter((l) => l !== lease);
        usage.usedMs += Math.min(
          leaseLimit,
          Math.max(1, Math.ceil(b.durationMs)),
        );
        if (lease.kind === "interactive") usage.interactiveLogins++;
        else usage.recoveries++;
      }
      return json({ ok: true });
    }
    if (path === "/api/auth/logout" || path === "/api/auth/logout-all") {
      if (current)
        current.sessions = path.endsWith("-all")
          ? []
          : current.sessions.filter((s) => s.tokenHash !== tokenHash);
      return json({ ok: true }, 200, cookie());
    }
    if (path === "/api/auth/request-code" || path === "/api/auth/verify-code") {
      const email = address(b.email),
        m = members.find((m) => m.summary.email === email);
      if (!m?.summary.approved) throw new ApiError(403, "inviteRequired");
      if (path.endsWith("/request-code")) {
        m.requests = m.requests.filter((t) => t > now - 3600000);
        const next = Math.max(
          (m.requests.at(-1) ?? -Infinity) + 30000,
          m.requests.length >= 10 ? m.requests[0] + 3600000 : 0,
        );
        if (now < next)
          throw new ApiError(
            429,
            "codeRateLimited",
            Math.ceil((next - now) / 1000),
          );
        const code = numericCode(),
          salt = random(),
          expiresAt = now + 600000;
        m.requests.push(now);
        m.otp = {
          salt,
          digest: await hash(salt + code),
          expires: expiresAt,
          attempts: 0,
        };
        return async () => {
          try {
            const sent = await sendLoginCode(this.env, {
              email,
              code,
              expiresMinutes: 10,
            });
            return json({
              ok: true,
              email,
              expiresAt,
              resendAfterMs: 30000,
              ...sent,
            });
          } catch (error) {
            await this.change(async (state) => {
              const failed = state.members.find((x) => x.otp?.salt === salt);
              if (failed) delete failed.otp;
            });
            throw error;
          }
        };
      }
      const otp = m.otp;
      if (!otp || otp.expires <= now) {
        delete m.otp;
        return failure(new ApiError(401, "codeExpired"));
      }
      if (
        typeof b.code !== "string" ||
        !/^\d{6}$/.test(b.code) ||
        !(await equal(await hash(otp.salt + b.code), otp.digest))
      ) {
        if (++otp.attempts >= 5) {
          delete m.otp;
          return failure(new ApiError(429, "loginLimited"));
        }
        return failure(new ApiError(401, "invalidCode"));
      }
      delete m.otp;
      const token = random(),
        sessionExpires = now + lifetime * 1000;
      m.sessions.push({
        tokenHash: await hash(token),
        expires: sessionExpires,
      });
      m.sessions = m.sessions.slice(-10);
      m.summary.lastSeenAt = now;
      return json(
        { ok: true, user: hosted(m.summary, adminEnabled), sessionExpires },
        200,
        cookie(token),
      );
    }
    if (!path.startsWith("/api/admin/")) throw new ApiError(404, "notFound");
    if (!adminEnabled) throw new ApiError(404, "notFound");
    if (!current) throw new ApiError(401, "signInRequired");
    if (current.summary.role !== "owner")
      throw new ApiError(403, "adminRequired");
    if (path === "/api/admin/overview") {
      const users = members
        .map((m) => ({
          ...m.summary,
          features: {
            ...m.summary.features,
            admin: m.summary.role === "owner" && adminEnabled,
          },
        }))
        .sort(
          (a, b) =>
            Number(b.role === "owner") - Number(a.role === "owner") ||
            a.createdAt - b.createdAt,
        );
      const activeConnections = { schoology: 0, campus: 0, carmen: 0 };
      for (const u of users)
        if (u.approved)
          for (const k of ["campus", "carmen", "schoology"] as const)
            if (u.providers[k]) activeConnections[k]++;
      return json({
        deployment: {
          host: headers.get("X-GV-Host") || "unknown",
          emailDelivery: emailDeliveryMode(this.env),
          originLocked: Boolean(this.env.ALLOWED_ORIGIN?.trim()),
        },
        maxUsers,
        approvedCount,
        users,
        activeConnections,
        browser: {
          ...usage,
          limitMs,
          maxConcurrent,
          activeSessions: state.leases.length,
        },
      } satisfies AdminOverview);
    }
    if (path === "/api/admin/users/invite") {
      const email = address(b.email);
      if (members.some((m) => m.summary.email === email))
        throw new ApiError(409, "userAlreadyExists");
      if (approvedCount >= maxUsers)
        throw new ApiError(409, "userLimitReached");
      const m = member(email);
      m.summary.features = edit(m.summary.features, b.features);
      members.push(m);
      return json({ ok: true, user: m.summary });
    }
    if (!target) throw new ApiError(404, "userNotFound");
    if (path === "/api/admin/users/delete") {
      if (target.summary.role === "owner")
        throw new ApiError(400, "cannotModifySelf");
      target.deleting = true;
      target.summary.approved = false;
      target.sessions = [];
      delete target.otp;
      const id = target.summary.id;
      return async () => {
        const result = await userVault(this.env, id).fetch(
          new Request("https://vault.internal/internal/purge", {
            method: "POST",
          }),
        );
        if (!result.ok) throw new ApiError(503, "purgeFailed");
        await this.change(async (s) => {
          s.members = s.members.filter((m) => m.summary.id !== id);
        });
        return json({ ok: true });
      };
    }
    if (path === "/api/admin/users/update") {
      if (target.deleting) throw new ApiError(409, "purgePending");
      if (b.approved !== undefined) {
        if (target === current) throw new ApiError(400, "cannotModifySelf");
        ensure(typeof b.approved === "boolean");
        if (b.approved && !target.summary.approved && approvedCount >= maxUsers)
          throw new ApiError(409, "userLimitReached");
        target.summary.approved = b.approved;
        if (!b.approved) {
          target.sessions = [];
          delete target.otp;
        }
      }
      target.summary.features = edit(target.summary.features, b.features);
      return json({ ok: true, user: target.summary });
    }
    throw new ApiError(404, "notFound");
  }
}
