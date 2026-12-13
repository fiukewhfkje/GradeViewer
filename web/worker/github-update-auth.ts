import type {
  GitHubUpdateAuthorization,
  UpdateDispatchInfo,
} from "../src/updates";
import { seal, unseal, type Envelope } from "./crypto";
import { ApiError, type Fetcher } from "./provider";
import { isObject, readUpdateJson, requestGitHub, updateWorkflowPath } from "./updates";

const connectionKey = "github-update-connection";
const pendingKey = "github-update-device";
export const githubUpdateApp = {
  clientId: "Iv23liVYvhWKxgeIMza2",
  installUrl: "https://github.com/apps/gradeviewer-updates-by-fiukewhfkje/installations/new",
};

type App = typeof githubUpdateApp;
interface Tokens {
  access: string;
  refresh: string;
  expires: number;
  refreshExpires: number;
}
interface Connection extends Tokens {
  repository: string;
  clientId: string;
}
interface Pending {
  session: string;
  repository: string;
  clientId: string;
  code: string;
  device: string;
  expires: number;
  interval: number;
  next: number;
}

function seconds(value: unknown, max: number) {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > max
  )
    throw new ApiError(502, "githubAuthorizationUnavailable");
  return value * 1000;
}

function tokens(value: Record<string, unknown>, now: number): Tokens {
  if (
    typeof value.access_token !== "string" ||
    !/^ghu_[A-Za-z0-9_]{8,512}$/.test(value.access_token) ||
    typeof value.refresh_token !== "string" ||
    !/^ghr_[A-Za-z0-9_]{8,512}$/.test(value.refresh_token)
  )
    throw new ApiError(502, "githubAuthorizationUnavailable");
  return {
    access: value.access_token,
    refresh: value.refresh_token,
    expires: now + seconds(value.expires_in, 8 * 3600),
    refreshExpires: now + seconds(value.refresh_token_expires_in, 366 * 86400),
  };
}

export class GitHubUpdateAuth {
  constructor(
    private storage: DurableObjectStorage,
    private vaultKey: string | CryptoKey,
    private repository: string,
    private app: App,
    private fetcher: Fetcher,
  ) {}

  private async read<T>(key: string) {
    const saved = await this.storage.get<Envelope>(key);
    return saved
      ? await unseal<T>(saved, this.vaultKey).catch(() => undefined)
      : undefined;
  }

  private async save(key: string, value: Connection | Pending) {
    await this.storage.put(key, await seal(value, this.vaultKey));
  }

  private async oauth(
    path: "/login/device/code" | "/login/oauth/access_token",
    values: Record<string, string>,
  ) {
    const fetcher = this.fetcher;
    try {
      const response = await fetcher(
        new Request("https://github.com" + path, {
          method: "POST",
          headers: {
            Accept: "application/json",
            "User-Agent": "GradeViewer-updates",
          },
          body: new URLSearchParams({ client_id: this.app.clientId, ...values }),
          redirect: "manual",
          signal: AbortSignal.timeout(8000),
        }),
      );
      const data = await readUpdateJson(response);
      if (isObject(data)) return data;
    } catch {
      throw new ApiError(502, "githubAuthorizationUnavailable");
    }
    throw new ApiError(502, "githubAuthorizationUnavailable");
  }

  private async connection() {
    const saved = await this.read<Connection>(connectionKey);
    if (
      saved?.repository === this.repository &&
      saved.clientId === this.app.clientId &&
      saved.refreshExpires > Date.now()
    )
      return saved;
  }

  async info(): Promise<NonNullable<UpdateDispatchInfo["github"]>> {
    return {
      repository: this.repository,
      installUrl: this.app.installUrl,
      connected: !!(await this.connection()),
    };
  }

  private view(pending: Pending): GitHubUpdateAuthorization {
    return {
      state: "pending",
      code: pending.code,
      expires: pending.expires,
      interval: pending.interval,
    };
  }

  private async pending(session: string) {
    const saved = await this.read<Pending>(pendingKey);
    if (
      saved?.session === session &&
      saved.repository === this.repository &&
      saved.clientId === this.app.clientId &&
      saved.expires > Date.now()
    )
      return saved;
  }

  async begin(session: string): Promise<GitHubUpdateAuthorization> {
    if (await this.connection()) return { state: "connected" };
    const existing = await this.pending(session);
    if (existing) return this.view(existing);
    const data = await this.oauth("/login/device/code", {
      scope: "offline_access",
    });
    if (
      typeof data.user_code !== "string" ||
      !/^[A-Z0-9-]{6,20}$/.test(data.user_code) ||
      typeof data.device_code !== "string" ||
      !/^[A-Za-z0-9_]{10,512}$/.test(data.device_code)
    )
      throw new ApiError(502, "githubAuthorizationUnavailable");
    const now = Date.now();
    const interval = seconds(data.interval, 60);
    const pending = {
      session,
      repository: this.repository,
      clientId: this.app.clientId,
      device: data.device_code,
      code: data.user_code,
      expires: now + seconds(data.expires_in, 3600),
      interval,
      next: now + interval,
    };
    await this.save(pendingKey, pending);
    return this.view(pending);
  }

  async complete(session: string): Promise<GitHubUpdateAuthorization> {
    if (await this.connection()) return { state: "connected" };
    const pending = await this.pending(session);
    if (!pending) return { state: "expired" };
    if (pending.next > Date.now()) return this.view(pending);
    const now = Date.now();
    pending.next = now + pending.interval;
    await this.save(pendingKey, pending);
    const data = await this.oauth("/login/oauth/access_token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: pending.device,
    });
    if (data.error === "authorization_pending") return this.view(pending);
    if (data.error === "slow_down") {
      pending.interval = Math.min(60_000, pending.interval + 5000);
      pending.next = Date.now() + pending.interval;
      await this.save(pendingKey, pending);
      return this.view(pending);
    }
    await this.storage.delete(pendingKey);
    if (data.error === "access_denied") return { state: "denied" };
    if (
      data.error === "expired_token" ||
      data.error === "bad_verification_code"
    )
      return { state: "expired" };
    const grant = tokens(data, now);
    const user = await readUpdateJson(
      await requestGitHub(
        this.fetcher,
        "https://api.github.com/user",
        grant.access,
      ),
    );
    if (
      !isObject(user) ||
      typeof user.login !== "string" ||
      user.login.toLowerCase() !== this.repository.split("/")[0].toLowerCase()
    )
      return { state: "wrongAccount" };
    const response = await requestGitHub(
      this.fetcher,
      `https://api.github.com/repos/${this.repository}${updateWorkflowPath}`,
      grant.access,
    );
    if (response.status === 403 || response.status === 404) {
      await response.body?.cancel();
      return { state: "repositoryRequired" };
    }
    const definition = await readUpdateJson(response);
    if (!isObject(definition) || definition.state !== "active")
      return { state: "repositoryRequired" };
    await this.save(connectionKey, {
      ...grant,
      clientId: this.app.clientId,
      repository: this.repository,
    });
    return { state: "connected" };
  }

  async token() {
    const connection = await this.connection();
    if (!connection) return undefined;
    const now = Date.now();
    if (connection.expires > now + 30_000) return connection.access;
    const refreshed = await this.oauth("/login/oauth/access_token", {
      grant_type: "refresh_token",
      refresh_token: connection.refresh,
    });
    if (refreshed.error === "bad_refresh_token") {
      await this.storage.delete(connectionKey);
      return undefined;
    }
    const grant = tokens(refreshed, now);
    await this.save(connectionKey, { ...connection, ...grant });
    return grant.access;
  }

  async disconnect() {
    await this.storage.delete([connectionKey, pendingKey]);
  }
}
