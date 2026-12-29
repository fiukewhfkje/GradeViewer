import {
  MEMBER_DEFAULT_FEATURES,
  OWNER_DEFAULT_FEATURES,
  normalizeEmail,
  type AdminInviteResponse,
  type AdminOverview,
  type AdminUserSummary,
  type HostedUser,
  type InviteInspectResponse,
  type UserFeatures,
} from "../shared/contracts";
import {
  hash,
  equal,
  random,
  hashPassword,
  verifyPassword,
  validPassword,
  type PasswordHash,
} from "./crypto";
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

type InviteRecord = {
  tokenHash: string;
  expiresAt: number;
  createdAt: number;
  mode: "activate" | "reset";
};
type Member = {
  summary: AdminUserSummary;
  vaultSalt: string;
  sessions: { tokenHash: string; expires: number }[];
  requests: number[];
  otp?: { salt: string; digest: string; expires: number; attempts: number };
  password?: PasswordHash;
  lastPasswordReset?: string;
  invite?: InviteRecord;
  loginFailures?: { count: number; lockedUntil?: number };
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
  inviteFailures?: Record<string, number[]>;
};
function utcMonth(time: number) {
  return new Date(time).toISOString().slice(0, 7);
}
function usage(month: string) {
  return { month, usedMs: 0, recoveries: 0, interactiveLogins: 0 };
}
const lifetime = 90 * 86400,
  inviteLifetimeMs = 7 * 86400 * 1000,
  lockoutMs = 15 * 60 * 1000,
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
function summarizeMember(
  m: Member,
  now: number,
  adminEnabled: boolean,
): AdminUserSummary {
  return {
    ...m.summary,
    features: {
      ...m.summary.features,
      admin: m.summary.role === "owner" && adminEnabled,
    },
    hasPassword: Boolean(m.password),
    inviteExpiresAt:
      m.invite && m.invite.expiresAt > now ? m.invite.expiresAt : undefined,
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
        month = utcMonth(now);
      state.leases = state.leases.filter((l) => {
        if (l.startedAt + leaseLimit > now) return true;
        if (utcMonth(l.startedAt) === state.usage.month)
          state.usage.usedMs += leaseLimit;
        return false;
      });
      if (state.usage.month !== month) state.usage = usage(month);
      for (const m of state.members) {
        m.sessions = m.sessions.filter((s) => s.expires > now);
        if (m.invite && m.invite.expiresAt <= now) delete m.invite;
      }
      if (Array.isArray(state.inviteFailures)) delete state.inviteFailures;
      const failures = state.inviteFailures;
      if (failures) {
        for (const [key, times] of Object.entries(failures)) {
          const recent = times.filter((time) => time > now - lockoutMs);
          if (recent.length) failures[key] = recent;
          else delete failures[key];
        }
      }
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
      if (
        state.leases.length >= maxConcurrent ||
        state.leases.filter((l) => l.userId === target.summary.id).length >= 2
      )
        throw new ApiError(503, "portalBrowserBusy");
      const active = state.leases.filter((l) => utcMonth(l.startedAt) === usage.month);
      if (usage.usedMs + (active.length + 1) * leaseLimit > limitMs)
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
        if (utcMonth(lease.startedAt) !== usage.month) return json({ ok: true });
        usage.usedMs += Math.min(
          leaseLimit,
          Math.max(1, Math.ceil(b.durationMs)),
        );
        if (lease.kind === "interactive") usage.interactiveLogins++;
        else usage.recoveries++;
      }
      return json({ ok: true });
    }
    const issueSession = async (m: Member) => {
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
    };
    const issueInvite = async (m: Member, mode: "activate" | "reset") => {
      const inviteToken = random();
      const inviteExpiresAt = now + inviteLifetimeMs;
      m.invite = {
        tokenHash: await hash(inviteToken),
        expiresAt: inviteExpiresAt,
        createdAt: now,
        mode,
      };
      return { inviteToken, inviteExpiresAt };
    };
    const recordPasswordFailure = (m: Member) => {
      const count = (m.loginFailures?.count ?? 0) + 1;
      if (count >= 5) {
        m.loginFailures = { count: 0, lockedUntil: now + lockoutMs };
        return failure(
          new ApiError(429, "loginLimited", Math.ceil(lockoutMs / 1000)),
        );
      }
      m.loginFailures = { count };
      return failure(new ApiError(401, "invalidPassword"));
    };
    const findByInviteToken = async (rawToken: unknown) => {
      const client = headers.get("X-GV-Client-IP") ?? "local";
      const byClient = (state.inviteFailures ??= {});
      const failures = byClient[client] ?? [];
      const recordFailure = () => {
        delete byClient[client];
        const keys = Object.keys(byClient);
        if (keys.length >= 128) delete byClient[keys[0]];
        byClient[client] = [...failures, now];
      };
      if (failures.length >= 30) {
        throw new ApiError(
          429,
          "loginLimited",
          Math.max(1, Math.ceil((failures[0] + lockoutMs - now) / 1000)),
        );
      }
      if (
        typeof rawToken !== "string" ||
        rawToken.length < 20 ||
        rawToken.length > 128
      ) {
        recordFailure();
        return undefined;
      }
      const digest = await hash(rawToken);
      for (const m of members) {
        if (
          m.summary.approved &&
          !m.deleting &&
          m.invite &&
          m.invite.expiresAt > now &&
          (await equal(digest, m.invite.tokenHash))
        )
          return m;
      }
      recordFailure();
      return undefined;
    };
    if (path === "/api/auth/logout" || path === "/api/auth/logout-all") {
      if (current)
        current.sessions = path.endsWith("-all")
          ? []
          : current.sessions.filter((s) => s.tokenHash !== tokenHash);
      return json({ ok: true }, 200, cookie());
    }
    if (path === "/api/auth/login") {
      const email = address(b.email);
      if (
        typeof b.password !== "string" ||
        !b.password ||
        b.password.length > 256
      )
        throw new ApiError(401, "invalidPassword");
      const m = members.find((x) => x.summary.email === email);
      if (!m?.summary.approved) throw new ApiError(403, "inviteRequired");
      if (m.loginFailures?.lockedUntil && m.loginFailures.lockedUntil > now)
        throw new ApiError(
          429,
          "loginLimited",
          Math.ceil((m.loginFailures.lockedUntil - now) / 1000),
        );
      if (!m.password) {
        if (m.summary.role === "owner") {
          const bootstrap = this.env.OWNER_PASSWORD;
          if (!validPassword(bootstrap))
            throw new ApiError(503, "ownerPasswordNotConfigured");
          if (!(await equal(b.password, bootstrap)))
            return recordPasswordFailure(m);
          m.password = await hashPassword(b.password);
          delete m.loginFailures;
          return await issueSession(m);
        }
        throw new ApiError(401, "inviteLinkRequired");
      }
      const reset = this.env.OWNER_PASSWORD_RESET;
      const resetHash =
        m.summary.role === "owner" &&
        validPassword(reset) &&
        (await equal(b.password, reset))
          ? await hash(reset)
          : undefined;
      if (resetHash && m.lastPasswordReset !== resetHash) {
        m.password = await hashPassword(b.password);
        m.lastPasswordReset = resetHash;
        m.sessions = [];
        delete m.loginFailures;
        return await issueSession(m);
      }
      if (!(await verifyPassword(b.password, m.password)))
        return recordPasswordFailure(m);
      delete m.loginFailures;
      return await issueSession(m);
    }
    if (path === "/api/auth/invite/inspect") {
      const m = await findByInviteToken(b.token);
      if (!m?.invite) return failure(new ApiError(404, "invalidInviteLink"));
      return json({
        ok: true,
        email: m.summary.email,
        expiresAt: m.invite.expiresAt,
        mode: m.invite.mode,
      } satisfies InviteInspectResponse);
    }
    if (path === "/api/auth/invite/accept") {
      if (!validPassword(b.password))
        throw new ApiError(400, "passwordTooShort");
      const m = await findByInviteToken(b.token);
      if (!m?.invite) return failure(new ApiError(404, "invalidInviteLink"));
      const mode = m.invite.mode;
      m.password = await hashPassword(b.password);
      delete m.invite;
      delete m.otp;
      delete m.loginFailures;
      if (mode === "reset") m.sessions = [];
      return await issueSession(m);
    }
    if (path === "/api/auth/password") {
      if (!current) throw new ApiError(401, "signInRequired");
      if (!validPassword(b.newPassword))
        throw new ApiError(400, "passwordTooShort");
      if (
        current.loginFailures?.lockedUntil &&
        current.loginFailures.lockedUntil > now
      )
        throw new ApiError(
          429,
          "loginLimited",
          Math.ceil((current.loginFailures.lockedUntil - now) / 1000),
        );
      if (current.password) {
        if (
          typeof b.currentPassword !== "string" ||
          !(await verifyPassword(b.currentPassword, current.password))
        )
          return recordPasswordFailure(current);
      }
      current.password = await hashPassword(b.newPassword);
      delete current.loginFailures;
      current.sessions = current.sessions.filter(
        (s) => s.tokenHash === tokenHash,
      );
      return json({ ok: true });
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
      return await issueSession(m);
    }
    if (!path.startsWith("/api/admin/")) throw new ApiError(404, "notFound");
    if (!adminEnabled) throw new ApiError(404, "notFound");
    if (!current) throw new ApiError(401, "signInRequired");
    if (current.summary.role !== "owner")
      throw new ApiError(403, "adminRequired");
    if (path === "/api/admin/overview") {
      const users = members
        .map((m) => summarizeMember(m, now, adminEnabled))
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
      const { inviteToken, inviteExpiresAt } = await issueInvite(m, "activate");
      members.push(m);
      return json({
        ok: true,
        user: summarizeMember(m, now, adminEnabled),
        inviteToken,
        inviteExpiresAt,
      } satisfies AdminInviteResponse);
    }
    if (!target) throw new ApiError(404, "userNotFound");
    if (path === "/api/admin/users/invite-link") {
      if (target.deleting) throw new ApiError(409, "purgePending");
      if (target.summary.role === "owner")
        throw new ApiError(400, "cannotModifySelf");
      if (!target.summary.approved)
        throw new ApiError(409, "userRevoked");
      const { inviteToken, inviteExpiresAt } = await issueInvite(
        target,
        target.password ? "reset" : "activate",
      );
      return json({
        ok: true,
        user: summarizeMember(target, now, adminEnabled),
        inviteToken,
        inviteExpiresAt,
      } satisfies AdminInviteResponse);
    }
    if (path === "/api/admin/users/delete") {
      if (target.summary.role === "owner")
        throw new ApiError(400, "cannotModifySelf");
      target.deleting = true;
      target.summary.approved = false;
      target.sessions = [];
      delete target.otp;
      delete target.invite;
      delete target.password;
      delete target.loginFailures;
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
          delete target.invite;
        }
      }
      target.summary.features = edit(target.summary.features, b.features);
      return json({ ok: true, user: summarizeMember(target, now, adminEnabled) });
    }
    throw new ApiError(404, "notFound");
  }
}
