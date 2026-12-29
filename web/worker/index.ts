import {
  SCHOOLOGY_CREDITS,
  SCHOOLOGY_REFILL_MS,
  reserveSchoologyRead,
  schoologyDelay,
  type SchoologyBudget,
} from "./schoology-budget";
import { PortalService } from "./portal";
import type { PortalBinding } from "./portal-browser";
import {
  hash,
  equal,
  random,
  seal,
  unseal,
  importRootKey,
  utf8ByteLength,
  passwordVerifier,
  type Credentials,
  type Envelope,
  type PasswordVerifier,
} from "./crypto";
import {
  ApiError,
  cooldownFetcher,
  readProvider,
  rows,
  validID,
  nextPage,
  origin as schoologyOrigin,
  type Fetcher,
} from "./provider";
import {
  dispatchUpdateWorkflow,
  latestRelease,
  readUpdateWorkflowStatus,
  updateDispatchConfig,
} from "./updates";
import { GitHubUpdateAuth, githubUpdateApp } from "./github-update-auth";
import { pooledFetcher } from "./request-pool";
import type { SchoologyVisibility } from "../src/core/model";
import { compareVersions, releaseVersion } from "../src/release";
import type { UpdateDispatchResult } from "../src/updates";
interface VisibilityStore {
  account: string;
  revision: number;
  choices: Record<string, boolean>;
}
export interface Env {
  APP_PASSWORD?: string;
  APP_PASSWORD_RESET?: string;
  CARMEN_DIAGNOSTICS_KEY?: string;
  GITHUB_UPDATE_TOKEN?: string;
  GITHUB_UPDATE_REPO?: string;
  GITHUB_UPDATE_BRANCH?: string;
  MIGRATION_SUNSET?: string;
  BROWSER?: PortalBinding;
  VAULT: DurableObjectNamespace;
  ASSETS: FetcherAssets;
}
interface FetcherAssets {
  fetch(request: Request): Promise<Response>;
}
interface Scan {
  id: string;
  expires: number;
  account: string;
  credentials: Envelope;
  sections: string[];
  owners: Record<string, string>;
  done: string[];
  cursors: Record<string, string>;
  pages: Record<string, number>;
  fingerprints: Record<string, string>;
  reused: string[];
  replacement: boolean;
  cachedOwners?: string[];
  freshMetadata?: boolean;
  initialRequests?: number;
}
interface Vault {
  visibility?: Envelope;
  visibilityScope?: string;
  credentials?: Envelope;
  account?: string;
  workspace?: string;
  lastCommittedScan?: string;
  revision: string;
  scans: Record<string, Scan>;
  cooldown: number;
  schoologyBudget?: SchoologyBudget;
  sessions: Record<string, number>;
  failures: number;
  blockedUntil: number;
  passwordHash: string;
  ownerManaged?: true;
  resetId?: string;
  setupClaim?: string;
  loginVerifier?: PasswordVerifier;
  lastPasswordReset?: PasswordVerifier;
  metadata: Record<
    string,
    { account: string; fingerprint: string; expires: number; owner: string }
  >;
  gradeLinks?: Record<
    string,
    { account: string; owner: string; expires: number }
  >;
}
const cookieName = "__Host-gradeviewer";
const keyObjectName = "encryption-key";
const keyAddress = "https://gradeviewer-key.invalid/key";
export const json = (
  value: unknown,
  status = 200,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify(value), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
const setCookie = (token: string, seconds = 60 * 60 * 24 * 90) =>
  `${cookieName}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${seconds}`;
function cookie(request: Request, name: string) {
  return request.headers
    .get("Cookie")
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(name + "="))
    ?.slice(name.length + 1);
}
function initial(): Vault {
  return {
    revision: random(),
    scans: {},
    cooldown: 0,
    sessions: {},
    failures: 0,
    blockedUntil: 0,
    passwordHash: "",
    metadata: {},
  };
}
function ensure(value: unknown): asserts value {
  if (!value) throw new ApiError(400, "invalidRequest");
}
function validNewPassword(password: unknown): password is string {
  return (
    typeof password === "string" &&
    password.length >= 12 &&
    password.length <= 256 &&
    !!password.trim()
  );
}
function metadataReady(scan: Scan, section: string, doneSet?: Set<string>) {
  const suffix = ":" + section + ":";
  if (doneSet) {
    return (
      doneSet.has("section" + suffix) &&
      doneSet.has("items" + suffix) &&
      doneSet.has("categories" + suffix) &&
      doneSet.has("periods" + suffix)
    );
  }
  return ["section", "items", "categories", "periods"].every((r) =>
    scan.done.includes(r + suffix),
  );
}
function reusableMetadata(
  scan: Scan,
  vault: Vault,
  section: string,
  now: number,
) {
  const cached = vault.metadata?.[section];
  return !!(
    !scan.replacement &&
    !scan.freshMetadata &&
    scan.sections.includes(section) &&
    cached &&
    cached.account === scan.account &&
    cached.expires > now &&
    cached.fingerprint === scan.fingerprints[section]
  );
}
function reuseMetadata(scan: Scan, vault: Vault, section: string) {
  for (const resource of ["section", "items", "categories", "periods"])
    scan.done.push(resource + ":" + section + ":");
  scan.owners[section] = vault.metadata[section].owner;
  scan.reused.push(section);
}
function snapshotReady(scan: Scan) {
  const doneSet = new Set(scan.done);
  const complete = (r: string, s = "") => doneSet.has(r + ":" + s + ":");
  if (!complete("sections")) return false;
  const readyByOwner = new Set<string>();
  for (const [enrollment, owner] of Object.entries(scan.owners)) {
    if (
      !readyByOwner.has(owner) &&
      metadataReady(scan, enrollment, doneSet) &&
      ((complete("grades") && owner === enrollment) ||
        complete("grades", enrollment))
    )
      readyByOwner.add(owner);
  }
  return scan.sections.every(
    (s) =>
      (scan.owners[s] === "empty" && complete("grades", s)) ||
      (readyByOwner.has(scan.owners[s] ?? s) &&
        (scan.owners[s] !== undefined || doneSet.has("gradesDenied:" + s))),
  );
}
type PreReadBody =
  { ok: true; value: Record<string, unknown> } | { ok: false; error: ApiError };

async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (
    !request.headers.get("Content-Type")?.startsWith("application/json") ||
    Number(request.headers.get("Content-Length")) > 8192
  )
    throw new ApiError(400, "invalidRequest");
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400, "invalidRequest");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const text = await Promise.race([
      (async () => {
        const decoder = new TextDecoder();
        let s = "",
          size = 0;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return s + decoder.decode();
          size += value.byteLength;
          if (size > 8192) throw new ApiError(413, "requestTooLarge");
          s += decoder.decode(value, { stream: true });
        }
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new ApiError(400, "invalidRequest")),
          10000,
        );
      }),
    ]);
    const v = JSON.parse(text);
    ensure(v && typeof v === "object" && !Array.isArray(v));
    return v;
  } catch (error) {
    void reader.cancel().catch(() => {});
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "invalidRequest");
  } finally {
    clearTimeout(timer);
  }
}
function scanOptions(b: Record<string, unknown>) {
  const reuse = b.reuse ?? [];
  ensure(
    Array.isArray(reuse) &&
      reuse.length <= 32 &&
      reuse.every(validID) &&
      new Set(reuse).size === reuse.length,
  );
  const prefetch = b.prefetch ?? [];
  ensure(
    Array.isArray(prefetch) &&
      prefetch.length <= 32 &&
      prefetch.every(
        (job) =>
          job &&
          typeof job === "object" &&
          ["section", "items", "categories", "periods", "scales"].includes(
            job.resource,
          ) &&
          validID(job.section) &&
          job.extra === undefined &&
          !job.next,
      ),
  );
  return { reuse, prefetch };
}
export class CredentialVault {
  private queue: Promise<unknown> = Promise.resolve();
  private updateDispatchRunning = false;
  private portalAcquisitions = new Set<"campus" | "carmen">();
  private managedVaultKey?: string;
  private cachedRootKey?: { secret: string; key: CryptoKey };
  private cachedPasswordHash?: { secret: string; hash: string };
  constructor(
    private ctx: DurableObjectState,
    private env: Env,
  ) {}
  protected upstream: Fetcher = fetch;
  protected vaultKey() {
    const key = this.managedVaultKey ?? this.env.APP_PASSWORD;
    if (!key) throw new ApiError(503, "deploymentPasswordRequired");
    return key;
  }
  private async vaultHash() {
    const secret = this.vaultKey();
    if (this.cachedPasswordHash?.secret === secret)
      return this.cachedPasswordHash.hash;
    const digest = await hash(secret);
    this.cachedPasswordHash = { secret, hash: digest };
    return digest;
  }
  private async resolveRootKey() {
    const secret = this.vaultKey();
    if (this.cachedRootKey?.secret === secret) return this.cachedRootKey.key;
    const key = await importRootKey(secret);
    this.cachedRootKey = { secret, key };
    return key;
  }
  private currentRootKey(): string | CryptoKey {
    const secret = this.vaultKey();
    return this.cachedRootKey?.secret === secret
      ? this.cachedRootKey.key
      : secret;
  }
  private async loadManagedKey(method: "GET" | "POST" | "PUT" = "GET") {
    if (this.managedVaultKey && method !== "PUT") return this.managedVaultKey;
    const response = await this.env.VAULT.get(
      this.env.VAULT.idFromName(keyObjectName),
    ).fetch(keyAddress, { method });
    if (!response.ok) throw new ApiError(503, "requestFailed");
    const key = await response.text();
    if (!/^[\w-]{43}$/.test(key)) throw new ApiError(503, "requestFailed");
    this.managedVaultKey = key;
    return key;
  }
  private async serveVaultKey(request: Request) {
    if (
      this.ctx.id.toString() !== this.env.VAULT.idFromName(keyObjectName).toString() ||
      !["GET", "POST", "PUT", "DELETE"].includes(request.method)
    )
      return json({ error: "notFound" }, 404);
    if (request.method === "DELETE") {
      await this.ctx.storage.delete("key");
      return new Response(null, { status: 204 });
    }
    let key = await this.ctx.storage.get<string>("key");
    if (request.method === "PUT" || (!key && request.method === "POST")) {
      key = random();
      await this.ctx.storage.put("key", key);
    }
    return new Response(key ?? null, {
      status: key ? 200 : 404,
      headers: { "Cache-Control": "no-store" },
    });
  }
  private async setFirstPassword(password: unknown, resetId?: string) {
    if (!validNewPassword(password))
      throw new ApiError(400, "invalidNewPassword");
    const key = await this.loadManagedKey(resetId ? "PUT" : "POST");
    const session = random();
    const vault = initial();
    vault.ownerManaged = true;
    vault.resetId = resetId;
    vault.passwordHash = await hash(key);
    vault.loginVerifier = passwordVerifier(password);
    vault.sessions[await hash(session)] = Date.now() + 90 * 86400000;
    await this.ctx.storage.put("vault", vault);
    return json({ ok: true }, 200, { "Set-Cookie": setCookie(session) });
  }
  private async resetVault(session: string) {
    const resetId = random();
    await this.ctx.storage.transaction(async (tx) => {
      const keys = [...(await tx.list()).keys()];
      if (keys.length) await tx.delete(keys);
      await tx.deleteAlarm();
      await tx.put("vault", { ...initial(), ownerManaged: true, resetId, setupClaim: session });
    });
    this.managedVaultKey = undefined;
    this.cachedRootKey = undefined;
    this.cachedPasswordHash = undefined;
    // A retry of password setup rotates the key even if this cleanup failed.
    await this.env.VAULT.get(this.env.VAULT.idFromName(keyObjectName))
      .fetch(keyAddress, { method: "DELETE" })
      .catch(() => {});
    return json({ authenticated: false, connected: false, needsPassword: true, resetId });
  }
  private enqueue<T>(task: () => Promise<T>) {
    const result = this.queue.then(task);
    this.queue = result.catch(() => {});
    return result;
  }
  protected schoologyRefillMs = SCHOOLOGY_REFILL_MS;
  private schoologyRefreshDelay(vault: Vault, now: number) {
    const budget = vault.schoologyBudget;
    if (!budget || !vault.credentials) return 0;
    const sections = Object.keys(vault.gradeLinks ?? {}).length;
    const estimate = Math.min(
      SCHOOLOGY_CREDITS,
      Math.max(budget.fullScan ?? 0, 3 + 4 * sections),
    );
    return schoologyDelay(budget, estimate, now, this.schoologyRefillMs);
  }
  private schoologyFetcher(vault: Vault) {
    const upstream = cooldownFetcher(
      this.upstream,
      () => vault.cooldown,
      (until) => {
        vault.cooldown = until;
      },
    );
    return async (request: Request) => {
      const budget = vault.schoologyBudget ??= { requests: [], total: 0 };
      if (Date.now() >= vault.cooldown)
        await reserveSchoologyRead(
          budget,
          request.signal,
          this.schoologyRefillMs,
        );
      return upstream(request);
    };
  }
  private isSunset() {
    return this.env.MIGRATION_SUNSET === "1";
  }
  private async revokePortalSignIns() {
    const campus = await this.portals("campus").revokeSignIn();
    const carmen = await this.portals("carmen").revokeSignIn();
    return campus.pendingCleanup || carmen.pendingCleanup;
  }
  protected portals(
    kind: "campus" | "carmen" = "campus",
    upstream: Fetcher = this.upstream,
  ) {
    const waitUntil = this.ctx.waitUntil?.bind(this.ctx);
    return new PortalService(
      this.ctx.storage,
      this.currentRootKey(),
      this.env.BROWSER,
      upstream,
      kind,
      waitUntil && {
        acquisitionPending: () => this.portalAcquisitions.has(kind),
        schedule: (task) => {
          this.portalAcquisitions.add(kind);
          waitUntil(
            task.then((run) =>
              this.enqueue(async () => {
                try {
                  await run();
                } finally {
                  this.portalAcquisitions.delete(kind);
                }
              }),
            ),
          );
        },
      },
      this.isSunset(),
    );
  }
  async alarm() {
    await this.enqueue(async () => {
      if (this.isSunset()) {
        await this.ctx.storage.deleteAlarm?.();
        return;
      }
      if ((await this.ctx.storage.get<Vault>("vault"))?.ownerManaged)
        await this.loadManagedKey();
      let retry = false;
      for (const kind of ["campus", "carmen"] as const) {
        try {
          await this.portals(kind).expire();
        } catch (e) {
          if (!(e instanceof ApiError) || e.code !== "portalPasswordChanged")
            retry = true;
        }
      }
      if (retry) {
        const next = Date.now() + 60_000;
        const current = await this.ctx.storage.getAlarm?.();
        if (!current || next < current) await this.ctx.storage.setAlarm(next);
      }
    });
  }
  private async requirePassword(
    vault: Vault,
    password: unknown,
    now: number,
    allowReset = false,
  ) {
    if (now < vault.blockedUntil)
      throw new ApiError(
        429,
        "loginLimited",
        Math.ceil((vault.blockedUntil - now) / 1000),
      );
    const reset = allowReset ? this.env.APP_PASSWORD_RESET : undefined;
    if (
      typeof password === "string" &&
      reset &&
      reset.length >= 12 &&
      reset.length <= 256 &&
      reset.trim() &&
      (await equal(password, reset))
    ) {
      const previous = vault.lastPasswordReset;
      if (
        !previous ||
        !(await equal(
          passwordVerifier(reset, previous.salt).digest,
          previous.digest,
        ))
      ) {
        const portalCleanupPending = await this.revokePortalSignIns();
        vault.loginVerifier = passwordVerifier(reset);
        vault.lastPasswordReset = vault.loginVerifier;
        vault.sessions = {};
        vault.scans = {};
        vault.failures = 0;
        return { password, portalCleanupPending };
      }
    }
    const verifier = vault.loginVerifier;
    const deployPassword = vault.ownerManaged ? undefined : this.env.APP_PASSWORD;
    const valid =
      typeof password === "string" &&
      (verifier
        ? await equal(
            passwordVerifier(password, verifier.salt).digest,
            verifier.digest,
          )
        : deployPassword !== undefined &&
          (await equal(password, deployPassword)));
    if (valid) {
      vault.failures = 0;
      return { password };
    }
    if (++vault.failures >= 5) {
      vault.blockedUntil = now + 15 * 60 * 1000;
      vault.failures = 0;
    }
    throw new ApiError(401, "incorrectAppPassword");
  }
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.href === keyAddress)
      return this.enqueue(() => this.serveVaultKey(request));
    if (url.pathname === "/api/updates/status") {
      if (request.method !== "GET")
        return json({ error: "methodNotAllowed" }, 405);
      const origin = request.headers.get("Origin");
      const site = request.headers.get("Sec-Fetch-Site");
      if (
        (origin !== null && origin !== url.origin) ||
        site === "same-site" ||
        site === "cross-site"
      )
        return json({ error: "originRejected" }, 403);
    }
    const preReadBody =
      request.method === "POST"
        ? await (
            request.body === null &&
            url.pathname === "/api/updates/dispatch"
              ? Promise.resolve({})
              : readBody(request)
          ).then<PreReadBody, PreReadBody>(
            (value) => ({ ok: true, value }),
            (error) => ({
              ok: false,
              error:
                error instanceof ApiError
                  ? error
                  : new ApiError(400, "invalidRequest"),
            }),
          )
        : undefined;
    const result = await this.enqueue(() =>
      this.handle(request, url, preReadBody),
    );
    return typeof result === "function" ? result() : result;
  }
  private async read(
    scan: Scan,
    vault: Vault,
    b: Record<string, unknown>,
    now: number,
    upstream: Fetcher = this.schoologyFetcher(vault),
    prefetched?: Record<string, unknown>,
    verifiedCredentials?: Credentials,
  ) {
    const resource = String(b.resource),
      section = String(b.section ?? ""),
      extra = String(b.extra ?? "");
    if (
      ![
        "sections",
        "grades",
        "section",
        "items",
        "categories",
        "periods",
        "scales",
        "assignment",
        "assignmentList",
        "folder",
      ].includes(resource)
    )
      throw new ApiError(400, "invalidResource");
    if (
      !["sections", "grades"].includes(resource) &&
      (!validID(section) || !scan.sections.includes(section))
    )
      throw new ApiError(403, "sectionNotEnrolled");
    const collections: Record<string, string> = {
      sections: "section",
      grades: "section",
      items: "assignment",
      categories: "grading_category",
      periods: "grading_period",
      scales: "grading_scale",
      assignmentList: "assignment",
      folder: "folder-item",
    };
    let path =
      resource === "sections"
        ? `users/${scan.account}/sections?limit=200`
        : resource === "grades"
          ? `users/${scan.account}/grades?${section ? "section_id=" + section + "&" : ""}limit=200`
          : resource === "section"
            ? `sections/${section}`
            : `sections/${section}/${({ items: "grade_items", categories: "grading_categories", periods: "grading_periods", scales: "grading_scales", assignmentList: "assignments" } as Record<string, string>)[resource]}?limit=200`;
    if (resource === "grades" && section && !scan.sections.includes(section))
      throw new ApiError(403, "sectionNotEnrolled");
    if (resource === "assignment" || resource === "folder") {
      ensure(validID(extra));
      path =
        resource === "assignment"
          ? `sections/${section}/assignments/${extra}`
          : `courses/${section}/folder/${extra}`;
    }
    const key = resource + ":" + section + ":" + extra;
    if (b.next === true) {
      if (!scan.cursors[key]) throw new ApiError(400, "invalidPagination");
      path = scan.cursors[key];
    } else {
      scan.pages[key] = 0;
      delete scan.cursors[key];
    }
    if ((scan.pages[key] ?? 0) >= 100) throw new ApiError(502, "tooManyPages");
    if (now < vault.cooldown)
      throw new ApiError(
        429,
        "rateLimited",
        Math.ceil((vault.cooldown - now) / 1000),
      );
    const credentials =
      verifiedCredentials ??
      (await unseal<Credentials>(scan.credentials, this.currentRootKey()));
    let data: Record<string, unknown>;
    try {
      data = prefetched ?? (await readProvider(path, credentials, upstream));
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) {
        if (resource === "grades" && section)
          scan.done.push("gradesDenied:" + section);
        if (resource === "periods") scan.done.push(key);
      }
      throw e;
    }
    const list = collections[resource]
      ? rows(data, collections[resource])
      : undefined;
    if (resource === "sections") {
      for (const row of list!) {
        const id = String(row.id ?? "");
        if (!validID(id)) throw new ApiError(502, "malformedProvider");
        if (!scan.sections.includes(id)) scan.sections.push(id);
      }
    }
    if (resource === "grades" && section && list!.length === 0)
      scan.owners[section] = "empty";
    if (resource === "grades") {
      const sectionSet = section ? undefined : new Set(scan.sections);
      const fingerprintJobs: Array<{ id: string; promise: Promise<string> }> = [];
      for (const row of list!) {
        const id = String(row.section_id ?? "");
        if (!validID(id) || row.period === undefined)
          throw new ApiError(502, "malformedProvider");
        if (section) {
          scan.owners[section] = id;
          fingerprintJobs.push({ id: section, promise: hash(JSON.stringify(row)) });
        } else if (sectionSet!.has(id)) {
          scan.owners[id] = id;
          fingerprintJobs.push({ id, promise: hash(JSON.stringify(row)) });
        }
      }
      if (fingerprintJobs.length) {
        const digests = await Promise.all(
          fingerprintJobs.map((job) => job.promise),
        );
        for (let i = 0; i < fingerprintJobs.length; i++)
          scan.fingerprints[fingerprintJobs[i].id] = digests[i];
      }
    }

    if (resource === "grades" && !section && !scan.freshMetadata) {
      const bySection = new Map<string, Record<string, unknown>[]>();
      for (const row of list!) {
        const sid = String(row.section_id);
        let group = bySection.get(sid);
        if (!group) {
          group = [];
          bySection.set(sid, group);
        }
        group.push(row);
      }
      const linkJobs: Array<{
        enrollment: string;
        owner: string;
        promise: Promise<string>;
      }> = [];
      for (const enrollment of scan.sections) {
        if (scan.owners[enrollment]) continue;
        const link = vault.gradeLinks?.[enrollment];
        const matches = link ? bySection.get(link.owner) : undefined;
        if (
          link?.account === scan.account &&
          link.expires > now &&
          matches?.length === 1
        ) {
          linkJobs.push({
            enrollment,
            owner: link.owner,
            promise: hash(JSON.stringify(matches[0])),
          });
        }
      }
      if (linkJobs.length) {
        const digests = await Promise.all(linkJobs.map((job) => job.promise));
        for (let i = 0; i < linkJobs.length; i++) {
          const job = linkJobs[i];
          scan.owners[job.enrollment] = job.owner;
          scan.fingerprints[job.enrollment] = digests[i];
          scan.done.push("grades:" + job.enrollment + ":");
          scan.cachedOwners ??= [];
          scan.cachedOwners.push(job.enrollment);
        }
      }
    }
    const next = collections[resource] ? nextPage(data, path) : undefined;
    if (next === path) throw new ApiError(502, "invalidPagination");
    scan.pages[key] = (scan.pages[key] ?? 0) + 1;
    if (next) scan.cursors[key] = next;
    else {
      delete scan.cursors[key];
      if (!scan.done.includes(key)) scan.done.push(key);
    }
    return {
      data,
      next: !!next,
      ...(resource === "grades" && !section ? { owners: scan.owners } : {}),
    };
  }
  private async roots(
    scan: Scan,
    vault: Vault,
    now: number,
    verifiedCredentials?: Credentials,
    upstream: Fetcher = this.schoologyFetcher(vault),
  ) {
    if (now < vault.cooldown)
      throw new ApiError(
        429,
        "rateLimited",
        Math.ceil((vault.cooldown - now) / 1000),
      );
    const credentials =
      verifiedCredentials ??
      (await unseal<Credentials>(scan.credentials, this.currentRootKey()));

    const [sectionResult, gradeResult] = await Promise.allSettled([
      readProvider(
        `users/${scan.account}/sections?limit=200`,
        credentials,
        upstream,
      ),
      readProvider(
        `users/${scan.account}/grades?limit=200`,
        credentials,
        upstream,
      ),
    ]);
    let rateLimited: ApiError | undefined;
    for (const r of [sectionResult, gradeResult])
      if (
        r.status === "rejected" &&
        r.reason instanceof ApiError &&
        r.reason.code === "rateLimited"
      ) {
        if (
          !rateLimited ||
          (r.reason.retryAfter ?? 60) > (rateLimited.retryAfter ?? 60)
        )
          rateLimited = r.reason;
      }
    if (rateLimited) throw rateLimited;
    if (sectionResult.status === "rejected") throw sectionResult.reason;

    const staged = structuredClone(scan);
    const sections = await this.read(
      staged,
      vault,
      { resource: "sections" },
      now,
      upstream,
      sectionResult.value,
      credentials,
    );
    let grades;
    try {
      if (gradeResult.status === "rejected") throw gradeResult.reason;
      grades = {
        ok: true as const,
        value: await this.read(
          staged,
          vault,
          { resource: "grades" },
          now,
          upstream,
          gradeResult.value,
          credentials,
        ),
      };
    } catch (error) {
      const e =
        error instanceof ApiError ? error : new ApiError(500, "requestFailed");
      grades = {
        ok: false as const,
        error: e.code,
        status: e.status,
        retryAfter: e.retryAfter,
      };
    }
    const value = { sections, grades };
    const remainingBytes =
      4_000_000 - utf8ByteLength(JSON.stringify(value));
    if (remainingBytes < 0) throw new ApiError(502, "providerTooLarge");
    Object.assign(scan, staged);
    return { value, remainingBytes };
  }
  private async readBatch(
    scan: Scan,
    vault: Vault,
    input: unknown,
    now: number,
    provider: Fetcher = this.schoologyFetcher(vault),
    responseBudget = 4000000,
    verifiedCredentials?: Credentials,
  ) {
    ensure(Array.isArray(input) && input.length > 0 && input.length <= 32);
    const jobs = input as Record<string, unknown>[];
    ensure(
      jobs.every(
        (job) =>
          job &&
          typeof job === "object" &&
          [
            "grades",
            "section",
            "items",
            "categories",
            "periods",
            "scales",
            "assignment",
          ].includes(String(job.resource)) &&
          typeof job.section === "string" &&
          scan.sections.includes(job.section) &&
          !job.next &&
          (job.resource === "assignment"
            ? typeof job.extra === "string" && validID(job.extra)
            : job.extra === undefined),
      ),
    );
    ensure(
      new Set(
        jobs.map(
          (job) => job.resource + ":" + job.section + ":" + (job.extra ?? ""),
        ),
      ).size === jobs.length,
    );

    const credentials =
      now < vault.cooldown
        ? undefined
        : (verifiedCredentials ??
          (await unseal<Credentials>(scan.credentials, this.currentRootKey())));
    const results: unknown[] = new Array(jobs.length);

    const required = jobs.flatMap((j, i) =>
        j.resource === "scales" ? [] : [i],
      ),
      optional = jobs.flatMap((j, i) => (j.resource === "scales" ? [i] : []));
    let scheduled = required;

    let cursor = 0,
      subrequests = 0,
      responseBytes = 0;
    const originalUpstream = provider;
    const upstream: Fetcher = (request) => {
      if (subrequests >= 44) throw new ApiError(502, "batchDeferred");
      subrequests++;
      return originalUpstream(request);
    };
    const run = async () => {
      while (cursor < scheduled.length) {
        const index = scheduled[cursor++];
        const job = jobs[index];
        const section = String(job.section);
        const key = job.resource + ":" + section + ":" + (job.extra ?? "");
        const staged: Scan = {
          ...scan,
          done: [],
          owners: {},
          fingerprints: {},
          cursors: {},
          pages: {},
          cachedOwners: undefined,
        };
        let result;
        try {
          const value = await this.read(
            staged,
            vault,
            job,
            now,
            upstream,
            undefined,
            credentials,
          );
          result = { ok: true, value };
        } catch (error) {
          const e =
            error instanceof ApiError
              ? error
              : new ApiError(500, "requestFailed");
          result = {
            ok: false,
            error: e.code,
            status: e.status,
            retryAfter: e.retryAfter,
          };
        }
        if (result.ok || staged.done.length) {
          const bytes = utf8ByteLength(
            JSON.stringify(result.ok ? result.value : result),
          );
          if (responseBytes + bytes > responseBudget) {
            results[index] = {
              ok: false,
              error: "batchDeferred",
              status: 502,
            };
            continue;
          }
          responseBytes += bytes;
          for (const done of staged.done)
            if (!scan.done.includes(done)) scan.done.push(done);
          if (result.ok) {
            if (staged.owners[section] !== undefined)
              scan.owners[section] = staged.owners[section];
            if (staged.fingerprints[section] !== undefined)
              scan.fingerprints[section] = staged.fingerprints[section];
          }
          scan.pages[key] = staged.pages[key];
          if (staged.cursors[key]) scan.cursors[key] = staged.cursors[key];
          else delete scan.cursors[key];
        }
        results[index] = result;
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(5, scheduled.length) }, run),
    );
    if (snapshotReady(scan)) {
      scheduled = optional;
      cursor = 0;
      await Promise.all(
        Array.from({ length: Math.min(5, scheduled.length) }, run),
      );
    } else
      for (const index of optional)
        results[index] = {
          ok: false,
          error: "batchDeferred",
          status: 502,
        };
    return { results };
  }
  private async startScan(
    vault: Vault,
    b: Record<string, unknown>,
    now: number,
    provider: Fetcher = this.schoologyFetcher(vault),
    requestBudget = 44,
  ) {
    const { reuse, prefetch } = scanOptions(b);

    let subrequests = 0;
    const upstream: Fetcher = (request) => {
      if (subrequests >= requestBudget)
        throw new ApiError(502, "batchDeferred");
      subrequests++;
      return provider(request);
    };
    let credentials: Credentials;
    if (b.key !== undefined || b.secret !== undefined) {
      ensure(
        typeof b.key === "string" &&
          typeof b.secret === "string" &&
          b.key.trim().length > 0 &&
          b.key.length < 1000 &&
          b.secret.trim().length > 0 &&
          b.secret.length < 1000,
      );
      credentials = {
        key: (b.key as string).trim(),
        secret: (b.secret as string).trim(),
        account: "",
      };
    } else {
      if (!vault.credentials) throw new ApiError(409, "connectRequired");
      try {
        credentials = await unseal<Credentials>(
          vault.credentials,
          this.currentRootKey(),
        );
      } catch {
        throw new ApiError(409, "reenterSchoologyKeys");
      }
    }
    if (now < vault.cooldown)
      throw new ApiError(
        429,
        "rateLimited",
        Math.ceil((vault.cooldown - now) / 1000),
      );
    const budget = vault.schoologyBudget;
    const initialRequests = budget?.total ?? 0;
    const me = await readProvider("users/me", credentials, upstream),
      account = String(me.uid ?? me.id ?? "");
    if (!validID(account)) throw new ApiError(502, "malformedProvider");
    if (vault.account && vault.account !== account)
      throw new ApiError(409, "disconnectBeforeSwitchingAccounts");
    credentials.account = account;
    const id = random();
    if (Object.keys(vault.scans).length >= 3)
      delete vault.scans[Object.keys(vault.scans)[0]];
    vault.scans[id] = {
      id,
      expires: now + 15 * 60 * 1000,
      account,
      credentials:
        b.key === undefined && vault.credentials && vault.account === account
          ? vault.credentials
          : await seal(credentials, this.currentRootKey()),
      sections: [],
      owners: {},
      done: [],
      cursors: {},
      pages: {},
      fingerprints: {},
      reused: [],
      replacement: b.key !== undefined,
      initialRequests,
      freshMetadata: b.refreshMetadata === true || b.key !== undefined,
      cachedOwners: [],
    };
    const scan = vault.scans[id];
    const rootRead =
      b.includeRoots === true
        ? await this.roots(scan, vault, Date.now(), credentials, upstream)
        : undefined;
    const roots = rootRead?.value;

    if (roots)
      for (const section of reuse)
        if (reusableMetadata(scan, vault, section, Date.now()))
          reuseMetadata(scan, vault, section);
    let prefetched;
    if (
      b.prefetchMetadata === true &&
      rootRead &&
      roots &&
      !roots.sections.next &&
      roots.grades.ok &&
      !roots.grades.value.next
    ) {
      const jobs = new Map<string, { resource: string; section: string }>();
      const add = (resource: string, section: string) =>
        jobs.set(resource + ":" + section, { resource, section });
      for (const section of scan.sections)
        if (!scan.owners[section]) add("grades", section);

      const doneSet = new Set(scan.done);
      const sectionSet = new Set(scan.sections);
      const ownerCounts = new Map<string, number>();
      for (const owner of Object.values(scan.owners))
        ownerCounts.set(owner, (ownerCounts.get(owner) ?? 0) + 1);
      for (const section of scan.sections) {
        const owner = scan.owners[section];
        if (
          owner &&
          owner !== "empty" &&
          !metadataReady(scan, section, doneSet) &&
          ownerCounts.get(owner) === 1
        )
          for (const resource of ["section", "items", "categories", "periods"])
            add(resource, section);
      }
      for (const job of prefetch)
        if (
          sectionSet.has(job.section) &&
          !doneSet.has(job.resource + ":" + job.section + ":")
        )
          add(job.resource, job.section);
      const selected = [...jobs.values()]
        .sort(
          (a, b) =>
            Number(a.resource === "scales") - Number(b.resource === "scales"),
        )
        .slice(0, 32);
      const responseBudget = rootRead.remainingBytes;
      if (selected.length && responseBudget > 0)
        prefetched = {
          jobs: selected,
          ...(await this.readBatch(
            scan,
            vault,
            selected,
            Date.now(),
            upstream,
            responseBudget,
            credentials,
          )),
        };
    }
    return {
      scan: id,
      account,
      revision: vault.revision,
      ...(roots ? { roots, reused: scan.reused } : {}),
      ...(prefetched ? { prefetched } : {}),
    };
  }
  private async status(
    vault: Vault,
    authenticated: boolean,
    session: string,
    refresh?: { kind: "campus" | "carmen"; service: PortalService },
  ) {
    const [campus, visibility, updateDispatch] = authenticated
      ? await Promise.all([
          refresh?.kind === "campus"
            ? refresh.service.status(true)
            : this.portals().status(),
          vault.account && vault.credentials
            ? this.visibility(vault).catch(() => undefined)
            : Promise.resolve(undefined),
          this.updateInfo(),
        ])
      : [undefined, undefined, undefined];
    const carmen = authenticated
      ? await (refresh?.kind === "carmen"
          ? refresh.service.status(true)
          : this.portals("carmen").status())
      : undefined;
    if (carmen?.connected && !vault.workspace)
      vault.workspace = vault.account ?? "workspace:" + random();

    const now = Date.now();
    const refreshDelay = authenticated
      ? this.schoologyRefreshDelay(vault, now)
      : 0;
    return {
      ...(visibility ? { schoologyVisibility: visibility } : {}),
      ...(authenticated
        ? { portals: { campus, carmen }, updateDispatch }
        : {}),
      authenticated,
      resetId: vault.resetId,
      connected: authenticated && (!!vault.credentials || !!carmen?.connected),
      schoologyConnected: authenticated && !!vault.credentials,
      account: authenticated ? (vault.workspace ?? vault.account) : undefined,
      sessionExpires: authenticated ? vault.sessions[session] : undefined,
      revision: authenticated ? vault.revision : undefined,
      committedScan: authenticated ? vault.lastCommittedScan : undefined,
      cooldown: authenticated ? vault.cooldown : undefined,
      ...(refreshDelay > 0 ? { refreshAvailableAt: now + refreshDelay } : {}),
      ...(this.isSunset() ? { sunset: true } : {}),
    };
  }
  private async prepareUpdateDispatch({
    channel = "stable",
    currentVersion,
  }: Record<string, unknown>) {
    ensure(channel === "stable" || channel === "preview");
    ensure(
      currentVersion === undefined ||
        (typeof currentVersion === "string" &&
          releaseVersion.test(currentVersion)),
    );
    const { configured, repository, branch, officialRepo, workflowUrl } =
      updateDispatchConfig(this.env);
    const respond = (result: UpdateDispatchResult) => json(result);
    if (officialRepo) return respond({ status: "officialRepo" });
    const github = this.githubUpdateAuth(repository);
    if (!repository || (!configured && !(await github?.info())?.connected))
      return respond({ status: "notConfigured", workflowUrl });
    if (this.updateDispatchRunning)
      return respond({ status: "alreadyRunning", workflowUrl });

    const lastDispatch = await this.ctx.storage.get<number>("updateDispatchAt");
    if (lastDispatch !== undefined && Date.now() - lastDispatch < 3 * 60000)
      return respond({ status: "alreadyRunning", workflowUrl });

    return async () => {
      try {
        const official = await latestRelease(channel).catch(() => undefined);
        if (!official) return respond({ status: "unavailable", workflowUrl });
        if (
          currentVersion !== undefined &&
          compareVersions(official.version, currentVersion) <= 0
        )
          return respond({
            status: "upToDate",
            version: official.version,
            workflowUrl,
          });
        const connectedToken = github && (await this.enqueue(() => github.token()));
        const token = connectedToken ?? (configured ? this.env.GITHUB_UPDATE_TOKEN : undefined);
        if (!token) return respond({ status: "notConfigured", workflowUrl });
        const result = await dispatchUpdateWorkflow({
          repository,
          branch,
          token,
          fetchFn: this.upstream,
        });
        if (result.status === "dispatched")
          await this.ctx.storage.put("updateDispatchAt", Date.now());
        if (result.status === "unauthorized" && github && connectedToken) {
          await this.enqueue(() => github.disconnect());
          if (!configured) return respond({ status: "notConfigured", workflowUrl });
        }
        return respond(result);
      } catch {
        return json({ error: "requestFailed" }, 500);
      } finally {
        this.updateDispatchRunning = false;
      }
    };
  }
  private githubUpdateAuth(repository: string | undefined) {
    if (repository)
      return new GitHubUpdateAuth(
        this.ctx.storage,
        this.currentRootKey(),
        repository,
        githubUpdateApp,
        this.upstream,
      );
  }
  private async updateInfo() {
    const { configured, repository, workflowUrl } = updateDispatchConfig(
      this.env,
    );
    const github = await this.githubUpdateAuth(repository)?.info();
    return {
      configured: configured || github?.connected === true,
      workflowUrl,
      github,
    };
  }
  private async visibilityStore(vault: Vault): Promise<VisibilityStore> {
    const saved = vault.visibility
      ? await unseal<VisibilityStore>(vault.visibility, this.currentRootKey())
      : undefined;
    return saved && saved.account === vault.account
      ? saved
      : {
          account: vault.account!,
          revision: 0,
          choices: {},
        };
  }
  private async visibility(vault: Vault): Promise<SchoologyVisibility> {
    const saved = await this.visibilityStore(vault);
    return {
      account: saved.account,
      scope: (vault.visibilityScope ??= random()),
      revision: saved.revision,
      hidden: Object.keys(saved.choices)
        .filter((key) => saved.choices[key])
        .sort(),
    };
  }
  private async changeVisibility(vault: Vault, b: Record<string, unknown>) {
    if (
      !vault.account ||
      !vault.credentials ||
      b.account !== vault.account ||
      !vault.visibilityScope ||
      b.scope !== vault.visibilityScope
    )
      throw new ApiError(409, "visibilityAccountChanged");
    const importing = b.import !== undefined;
    ensure(
      importing
        ? Array.isArray(b.import) &&
            b.import.length <= 64 &&
            b.import.every(validID) &&
            b.section === undefined &&
            b.hidden === undefined
        : validID(b.section) && typeof b.hidden === "boolean",
    );
    const saved = await this.visibilityStore(vault);
    const choices = new Map(Object.entries(saved.choices));
    if (importing) {
      for (const section of b.import as string[])
        if (!choices.has(section)) choices.set(section, true);
    } else choices.set(b.section as string, b.hidden as boolean);
    ensure(choices.size <= 512);
    const next = Object.fromEntries(choices);
    if (JSON.stringify(next) !== JSON.stringify(saved.choices)) {
      vault.visibility = await seal(
        { ...saved, revision: saved.revision + 1, choices: next },
        this.currentRootKey(),
      );
    }
    return this.visibility(vault);
  }
  private async startRefresh(
    vault: Vault,
    b: Record<string, unknown>,
    authenticated: boolean,
    session: string,
  ) {
    ensure(
      ["schoology", "campus", "carmen"].includes(String(b.provider)) &&
        b.key === undefined &&
        b.secret === undefined &&
        (b.previousAccount === undefined ||
          typeof b.previousAccount === "string"),
    );
    scanOptions(b);
    if (this.isSunset()) {
      return { status: await this.status(vault, authenticated, session) };
    }
    const schoologyUpstream = this.schoologyFetcher(vault);
    let campusCooldown = 0;
    const limitedCampus = cooldownFetcher(
      this.upstream,
      () => campusCooldown,
      (until) => {
        campusCooldown = until;
      },
      "portalRateLimited",
      3600,
    );
    const shared = pooledFetcher((request) =>
      (new URL(request.url).origin === schoologyOrigin
        ? schoologyUpstream
        : limitedCampus)(request),
    );

    let campusBudget = 0,
      campusRequests = 0;
    const campusUpstream: Fetcher = (request) => {
      if (++campusRequests > campusBudget)
        throw new ApiError(502, "portalTooLarge");
      return shared(request);
    };
    const kind = b.provider === "carmen" ? "carmen" : "campus";
    const service =
      authenticated &&
      (kind === "carmen" ||
        (vault.account &&
          (b.provider === "campus" ||
            (b.provider === "schoology" && b.includeCampus === true))))
        ? this.portals(kind, kind === "campus" ? campusUpstream : this.upstream)
        : undefined;
    const status = await this.status(
      vault,
      authenticated,
      session,
      service && { kind, service },
    );
    if (
      !authenticated ||
      !status.portals ||
      (b.previousAccount && b.previousAccount !== status.account)
    )
      return { status };
    const schoology = b.provider === "schoology" && status.schoologyConnected;
    const campus =
      kind === "campus" && service && status.portals.campus?.connected;
    const carmen =
      kind === "carmen" && service && status.portals.carmen?.connected;
    campusBudget = campus
      ? 2 + Math.min(20, status.portals.campus!.selected.length)
      : 0;
    const attempt = async (operation?: () => Promise<unknown>) => {
      if (!operation) return;
      try {
        return { ok: true as const, value: await operation() };
      } catch (error) {
        const e =
          error instanceof ApiError
            ? error
            : new ApiError(500, "requestFailed");
        const retryAfter =
          e.code === "rateLimited"
            ? Math.max(
                e.retryAfter ?? 60,
                Math.ceil((vault.cooldown - Date.now()) / 1000),
              )
            : e.retryAfter;
        return {
          ok: false as const,
          error: e.code,
          status: e.status,
          retryAfter,
        };
      }
    };
    const [scanResult, campusResult, carmenResult] = await Promise.all([
      attempt(
        schoology
          ? () =>
              this.startScan(vault, b, Date.now(), shared, 44 - campusBudget)
          : undefined,
      ),
      attempt(
        campus
          ? () =>
              service!.handle("snapshot", {}, false, (updated) => {
                status.portals!.campus = updated;
              })
          : undefined,
      ),
      attempt(
        carmen
          ? () =>
              service!.handle("snapshot", {}, false, (updated) => {
                status.portals!.carmen = updated;
              })
          : undefined,
      ),
    ]);

    status.cooldown = vault.cooldown;
    return {
      status,
      schoology: scanResult,
      campus: campusResult,
      carmen: carmenResult,
    };
  }
  private async handle(request: Request, url: URL, preReadBody?: PreReadBody) {
    function body() {
      if (!preReadBody) throw new ApiError(400, "invalidRequest");
      if (!preReadBody.ok) throw preReadBody.error;
      return preReadBody.value;
    }
    let vault: Vault | undefined;
    let previous: string | undefined;
    try {
      if (
        ["/api/carmen/diagnostics", "/api/campus/diagnostics"].includes(
          url.pathname,
        ) &&
        request.method === "GET"
      ) {
        const expected = this.env.CARMEN_DIAGNOSTICS_KEY;
        const supplied = request.headers.get("Authorization") ?? "";
        if (
          !expected ||
          expected.length < 32 ||
          supplied.length > 256 ||
          !(await equal(supplied, "Bearer " + expected))
        )
          throw new ApiError(401, "diagnosticsUnauthorized");
        return json({
          diagnostics:
            (await this.ctx.storage.get(
              url.pathname.includes("/campus/")
                ? "campus-diagnostics"
                : "carmen-diagnostics",
            )) ?? null,
        });
      }
      const saved = await this.ctx.storage.get<Vault>("vault");
      const newInstallation = !saved && !this.env.APP_PASSWORD;
      const personalBuild =
        newInstallation && !!updateDispatchConfig({}).repository;
      const needsPassword =
        !!saved?.setupClaim ||
        (personalBuild &&
          /^https:\/\/gradeviewer(?:-[a-z\d]+)*\.[a-z\d][a-z\d-]{0,62}\.workers\.dev$/.test(
            url.origin,
          ));
      if (
        !needsPassword &&
        !saved?.ownerManaged &&
        (!this.env.APP_PASSWORD || this.env.APP_PASSWORD.length < 12)
      ) {
        const error = saved ? "deploymentPasswordRequired"
          : !newInstallation ? "setupPasswordTooShort"
          : personalBuild ? "setupWorkerAddressRequired"
          : "setupGitDeploymentRequired";
        throw new ApiError(503, error);
      }
      const route = url.pathname.slice(5),
        post = request.method === "POST";
      if (!post && (request.method !== "GET" || route === "updates/dispatch"))
        throw new ApiError(405, "methodNotAllowed");
      if (
        post &&
        (request.headers.get("Origin") !== url.origin ||
          request.headers.get("Sec-Fetch-Site") === "cross-site")
      )
        throw new ApiError(403, "originRejected");

      const token = cookie(request, cookieName);
      const session = token ? await hash(token) : "";
      if (route === "setup/finish" && post && !needsPassword)
        throw new ApiError(409, "passwordAlreadySet");
      if (needsPassword) {
        const status = {
          authenticated: false,
          connected: false,
          needsPassword: true,
          resetId: saved?.resetId,
          ...(this.isSunset() ? { sunset: true } : {}),
        };
        if (route === "setup/finish" && post) {
          const { password } = body();
          const recovery = this.env.APP_PASSWORD_RESET;
          if (saved?.setupClaim && session !== saved.setupClaim &&
            !(validNewPassword(password) && recovery && await equal(password, recovery)))
            throw new ApiError(403, "resetSetupBrowserRequired");
          return await this.setFirstPassword(password, saved?.resetId);
        }
        if (route === "reset" && post && saved?.setupClaim === session)
          return json(status);
        if (route === "status" && !post) return json(status);
        if (route === "refresh/start" && post) return json({ status });
        throw new ApiError(403, "passwordSetupRequired");
      }
      if (saved?.ownerManaged) await this.loadManagedKey();
      vault = saved ?? initial();
      previous = JSON.stringify(vault);
      if (!Number.isFinite(vault.cooldown) || vault.cooldown < 0)
        vault.cooldown = 0;
      const now = Date.now();
      const fingerprint = vault.ownerManaged
        ? vault.passwordHash
        : await this.vaultHash();
      if (vault.passwordHash !== fingerprint) {
        vault.sessions = {};
        vault.scans = {};
        delete vault.loginVerifier;
        vault.passwordHash = fingerprint;
      }
      vault.sessions = Object.fromEntries(
        Object.entries(vault.sessions).filter(([, expiry]) => expiry > now),
      );
      vault.scans = Object.fromEntries(
        Object.entries(vault.scans).filter(([, scan]) => scan.expires > now),
      );
      const authenticated = !!vault.sessions[session];
      if (authenticated) await this.resolveRootKey();
      let result: Response | (() => Promise<Response>);
      if (route === "login" && post) {
        const b = body();
        const { portalCleanupPending } = await this.requirePassword(
          vault,
          b.password,
          now,
          true,
        );
        const id = random();
        vault.sessions[await hash(id)] = now + 90 * 86400000;
        const ids = Object.keys(vault.sessions);
        if (ids.length > 10) delete vault.sessions[ids[0]];
        result = json(
          { ok: true, ...(portalCleanupPending && { portalCleanupPending }) },
          200,
          { "Set-Cookie": setCookie(id) },
        );
      } else if (route === "status" && !post) {
        result = json(await this.status(vault, authenticated, session));
      } else if (route === "refresh/start" && post) {
        result = json(
          await this.startRefresh(vault, body(), authenticated, session),
        );
      } else {
        if (!authenticated) throw new ApiError(401, "unlockRequired");
        if (route === "reset" && post) {
          await this.requirePassword(vault, body().password, now);
          if (this.updateDispatchRunning || this.portalAcquisitions.size ||
            await this.revokePortalSignIns())
            throw new ApiError(409, "resetBusy");
          vault = undefined;
          return await this.resetVault(session);
        } else if (route === "migration/export" && post) {
          await this.requirePassword(vault, body().password, now);
          const errors: string[] = [];
          let schoology: Credentials | undefined;
          if (vault.credentials) {
            try {
              schoology = await unseal<Credentials>(
                vault.credentials,
                this.currentRootKey(),
              );
            } catch {
              errors.push("schoology");
            }
          }
          let visibility:
            | { account: string; hidden: string[] }
            | undefined;
          if (vault.account && vault.credentials) {
            try {
              const saved = await this.visibility(vault);
              visibility = {
                account: saved.account,
                hidden: saved.hidden,
              };
            } catch {
              errors.push("visibility");
            }
          }
          const [campusResult, carmenResult] = await Promise.all([
            this.portals("campus")
              .exportBackup()
              .then((value) => ({ ok: true as const, value }))
              .catch(() => ({ ok: false as const })),
            this.portals("carmen")
              .exportBackup()
              .then((value) => ({ ok: true as const, value }))
              .catch(() => ({ ok: false as const })),
          ]);
          if (!campusResult.ok) errors.push("campus");
          if (!carmenResult.ok) errors.push("carmen");
          if (errors.length > 0 || !campusResult.ok || !carmenResult.ok) {
            result = json({ error: "migrationExportFailed", errors }, 500);
          } else {
            const campus = campusResult.value;
            const carmen = carmenResult.value;
            result = json({
              ...(schoology ? { schoology } : {}),
              ...(visibility ? { visibility } : {}),
              ...(campus ? { campus } : {}),
              ...(carmen ? { carmen } : {}),
            });
          }
        } else if (route === "updates/dispatch" && post) {
          result = await this.prepareUpdateDispatch(body());
        } else if (
          post &&
          ["updates/connect", "updates/authorize", "updates/disconnect"].includes(route)
        ) {
          const github = this.githubUpdateAuth(
            updateDispatchConfig(this.env).repository,
          );
          if (!github) throw new ApiError(404, "githubAuthorizationUnavailable");
          if (route === "updates/disconnect") {
            await github.disconnect();
            result = json(await this.updateInfo());
          } else {
            result = json(
              await (route === "updates/connect"
                ? github.begin(session)
                : github.complete(session)),
            );
          }
        } else if (route === "updates/status") {
          const { configured, repository } = updateDispatchConfig(this.env);
          const github = this.githubUpdateAuth(repository);
          result =
            repository && (configured || (await github?.info())?.connected)
              ? async () => {
                  const connectedToken = github && (await this.enqueue(() => github.token()));
                  const token = connectedToken ?? (configured ? this.env.GITHUB_UPDATE_TOKEN : undefined);
                  return json(
                    token
                      ? await readUpdateWorkflowStatus({
                          repository,
                          token,
                          fetchFn: this.upstream,
                        })
                      : { state: "idle" },
                  );
                }
              : json({ state: "idle" });
        } else if (route === "course-visibility" && post) {
          result = json(await this.changeVisibility(vault, body()));
        } else if (route === "password" && post) {
          const { currentPassword, newPassword } = body();
          if (!validNewPassword(newPassword))
            throw new ApiError(400, "invalidNewPassword");
          const { password: current } = await this.requirePassword(
            vault,
            currentPassword,
            now,
          );
          if (await equal(newPassword, current))
            throw new ApiError(400, "passwordUnchanged");
          const verifier = passwordVerifier(newPassword);
          const id = random(),
            expires = now + 90 * 86400000;
          const nextSession = await hash(id);
          const portalCleanupPending = await this.revokePortalSignIns();
          vault.loginVerifier = verifier;
          vault.sessions = { [nextSession]: expires };
          vault.scans = {};
          result = json(
            {
              sessionExpires: expires,
              ...(portalCleanupPending && { portalCleanupPending }),
            },
            200,
            { "Set-Cookie": setCookie(id) },
          );
        } else if (route === "carmen/compatibility" && !post) {
          result = json(await this.portals("carmen").compatibilityReport());
        } else if (
          (route.startsWith("carmen/") || route.startsWith("campus/")) &&
          post
        ) {
          const kind = route.startsWith("carmen/") ? "carmen" : "campus";
          const action = route.slice(7);
          if (!PortalService.supports(action))
            throw new ApiError(404, "notFound");
          if (action === "start" && this.isSunset())
            throw new ApiError(409, "migrationSunsetActive");
          if (kind === "campus" && !vault.account)
            throw new ApiError(409, "schoologyFirst");
          const value = await this.portals(kind).handle(action, body());
          if (
            kind === "carmen" &&
            !vault.workspace &&
            (("state" in value && value.state === "connected") ||
              ("connected" in value && value.connected))
          )
            vault.workspace = vault.account ?? "workspace:" + random();
          result = json(value);
        } else if (route === "schoology/disconnect" && post) {
          delete vault.visibility;
          delete vault.visibilityScope;
          delete vault.credentials;
          delete vault.account;
          delete vault.lastCommittedScan;
          delete vault.schoologyBudget;
          vault.scans = {};
          vault.metadata = {};
          vault.gradeLinks = {};
          vault.cooldown = 0;
          vault.revision = random();
          await this.portals().handle("disconnect");
          result = json({ ok: true });
        } else if (route === "logout" && post) {
          delete vault.sessions[session];
          result = json({ ok: true }, 200, {
            "Set-Cookie": setCookie("", 0),
          });
        } else if (route === "disconnect" && post) {
          const portalCleanupPending = await this.revokePortalSignIns();
          if (this.portalAcquisitions.size || portalCleanupPending)
            throw new ApiError(409, "disconnectBusy");
          await this.portals().handle("disconnect");
          await this.portals("carmen").handle("disconnect");
          await this.ctx.storage.deleteAlarm?.();
          vault = {
            ...initial(),
            ownerManaged: vault.ownerManaged,
            resetId: vault.resetId,
            loginVerifier: vault.loginVerifier,
            lastPasswordReset: vault.lastPasswordReset,
          };
          vault.passwordHash = fingerprint;
          result = json({ ok: true }, 200, {
            "Set-Cookie": setCookie("", 0),
          });
        } else if (route === "scan/start" && post) {
          if (this.isSunset())
            throw new ApiError(409, "migrationSunsetActive");
          result = json(await this.startScan(vault, body(), now));
        } else if (route === "scan/reuse" && post) {
          const b = body(),
            scan = vault.scans[String(b.scan)];
          const sections = b.sections === undefined ? [b.section] : b.sections;
          ensure(
            Array.isArray(sections) &&
              sections.length > 0 &&
              sections.length <= 32 &&
              sections.every((s) => typeof s === "string") &&
              new Set(sections).size === sections.length,
          );
          if (
            !scan ||
            sections.some(
              (section) => !reusableMetadata(scan, vault!, section, now),
            )
          )
            throw new ApiError(409, "metadataExpired");
          for (const section of sections) reuseMetadata(scan, vault, section);
          result = json({ ok: true });
        } else if (route === "scan/roots" && post) {
          const b = body(),
            scan = vault.scans[String(b.scan)];
          if (!scan) throw new ApiError(409, "scanExpired");
          result = json((await this.roots(scan, vault, now)).value);
        } else if (["scan/read", "scan/read-batch"].includes(route) && post) {
          const b = body(),
            scan = vault.scans[String(b.scan)];
          if (!scan) throw new ApiError(409, "scanExpired");
          if (route === "scan/read")
            result = json(await this.read(scan, vault, b, now));
          else {
            result = json(await this.readBatch(scan, vault, b.jobs, now));
          }
        } else if (route === "scan/commit" && post) {
          const b = body(),
            scan = vault.scans[String(b.scan)];
          if (!scan) throw new ApiError(409, "scanExpired");
          if (!snapshotReady(scan))
            throw new ApiError(409, "incompleteSnapshot");
          vault.metadata ??= {};
          const links: NonNullable<Vault["gradeLinks"]> = {};
          for (const s of scan.sections) {
            const owner = scan.owners[s] ?? s;
            if (
              owner !== "empty" &&
              Object.entries(scan.owners).some(
                ([enrollment, id]) =>
                  id === owner && metadataReady(scan, enrollment),
              )
            ) {
              links[s] =
                scan.cachedOwners?.includes(s) && vault.gradeLinks?.[s]
                  ? vault.gradeLinks[s]
                  : {
                      account: scan.account,
                      owner,
                      expires: now + 5 * 60000,
                    };
            }
          }
          vault.gradeLinks = links;
          for (const s of scan.sections)
            if (
              !scan.reused.includes(s) &&
              metadataReady(scan, s) &&
              scan.fingerprints[s]
            )
              vault.metadata[s] = {
                account: scan.account,
                fingerprint: scan.fingerprints[s],
                expires: now + 5 * 60000,
                owner: scan.owners[s],
              };
          vault.credentials = scan.credentials;
          if (vault.account !== scan.account) {
            delete vault.visibility;
            delete vault.visibilityScope;
          }
          vault.account = scan.account;
          vault.lastCommittedScan = scan.id;
          vault.revision = random();
          vault.scans = {};
          const budget = vault.schoologyBudget;
          if (budget && scan.freshMetadata && scan.initialRequests !== undefined)
            budget.fullScan = Math.min(
              SCHOOLOGY_CREDITS,
              Math.max(1, budget.total - scan.initialRequests),
            );
          const refreshDelay = this.schoologyRefreshDelay(vault, Date.now());
          result = json({ ok: true, revision: vault.revision, refreshDelay });
        } else if (route === "scan/cancel" && post) {
          const b = body();
          delete vault.scans[String(b.scan)];
          result = json({ ok: true });
        } else throw new ApiError(404, "notFound");
      }
      if (JSON.stringify(vault) !== previous)
        await this.ctx.storage.put("vault", vault);
      if (route === "updates/dispatch" && typeof result === "function")
        this.updateDispatchRunning = true;
      return result;
    } catch (error) {
      const e =
        error instanceof ApiError ? error : new ApiError(500, "requestFailed");
      if (vault) {
        if (JSON.stringify(vault) !== previous)
          await this.ctx.storage.put("vault", vault);
      }
      return json(
        { error: e.code, retryAfter: e.retryAfter },
        e.status,
        e.retryAfter ? { "Retry-After": String(e.retryAfter) } : {},
      );
    }
  }
}
export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    const hashedAsset = url.pathname.startsWith("/assets/");
    let response: Response;
    if (url.pathname.startsWith("/api/")) {
      if (request.headers.get("Sec-Fetch-Site") === "cross-site")
        response = json({ error: "originRejected" }, 403);
      else if (url.pathname === "/api/releases/latest") {
        const channel = url.searchParams.get("channel") ?? "stable";
        if (request.method !== "GET")
          response = json({ error: "methodNotAllowed" }, 405);
        else if (
          (channel !== "stable" && channel !== "preview") ||
          url.searchParams.getAll("channel").length > 1
        )
          response = json({ error: "invalidRequest" }, 400);
        else
          try {
            response = json(await latestRelease(channel));
          } catch {
            response = json({ error: "releaseCheckUnavailable" }, 503);
          }
      } else {
        try {
          response = await env.VAULT.get(env.VAULT.idFromName("owner")).fetch(
            request,
          );
        } catch {
          response = json({ error: "requestFailed" }, 503);
        }
      }
    } else response = await env.ASSETS.fetch(request);
    if (hashedAsset) {
      const assetType = (value: string | null) =>
        Boolean(
          value && !/^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(value),
        );
      const type = response.headers.get("Content-Type");
      let validAsset =
        response.status === 200
          ? assetType(type)
          : response.status === 304 &&
            (assetType(type) ||
              (!type &&
                (await (async () => {
                  const probe = await env.ASSETS.fetch(
                    new Request(request.url, { method: "HEAD" }),
                  );
                  const ok =
                    probe.status === 200 &&
                    assetType(probe.headers.get("Content-Type"));
                  void probe.body?.cancel().catch(() => {});
                  return ok;
                })())));
      if (!validAsset) {
        void response.body?.cancel().catch(() => {});
        response = new Response("Not found", {
          status: 404,
          headers: {
            "Content-Type": "text/plain",
            "Cache-Control": "no-store",
          },
        });
      }
    }
    const secured = new Response(response.body, response);
    secured.headers.set("X-Content-Type-Options", "nosniff");
    secured.headers.set("Referrer-Policy", "no-referrer");
    secured.headers.set("Cross-Origin-Opener-Policy", "same-origin");
    secured.headers.set("X-Frame-Options", "DENY");
    secured.headers.set(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=()",
    );
    secured.headers.set(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    if (
      url.pathname === "/sw.js" ||
      url.pathname === "/index.html" ||
      url.pathname === "/"
    )
      secured.headers.set("Cache-Control", "no-cache");
    else if (url.pathname === "/installation.json")
      secured.headers.set("Cache-Control", "no-store");
    else if (hashedAsset)
      secured.headers.set(
        "Cache-Control",
        response.status === 200 || response.status === 304
          ? "public, max-age=31536000, immutable"
          : "no-store",
      );
    return secured;
  },
};
