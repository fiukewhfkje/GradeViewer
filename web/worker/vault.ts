import { ensure, json, failure, readBody, internal, type Env } from "./http";
import type {
  HostedStatus,
  SyncedAppearance,
  SyncedWorkspaceResponse,
  HostedUser,
  ImportBackupResponse,
  UserFeatures,
} from "../shared/contracts";

import { sanitizeSavedState } from "../shared/migration";
import {
  SCHOOLOGY_CREDITS,
  SCHOOLOGY_REFILL_MS,
  reserveSchoologyRead,
  schoologyDelay,
  type SchoologyBudget,
} from "./schoology-budget";
import { PortalService } from "./portal";
import {
  deriveUserRootKey,
  hash,
  random,
  seal,
  unseal,
  utf8ByteLength,
  type Credentials,
  type Envelope,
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
import { pooledFetcher } from "./request-pool";
import type { SchoologyVisibility } from "../src/core/model";
type Identity = { userId: string; vaultSalt: string; features: UserFeatures };
const visibilityLimit = 512;
interface VisibilityStore {
  account: string;
  revision: number;
  choices: Record<string, boolean>;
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
  workspaceRevision?: number;
  lastCommittedScan?: string;
  revision: string;
  scans: Record<string, Scan>;
  cooldown: number;
  schoologyBudget?: SchoologyBudget;
  resetId?: string;
  metadata: Record<
    string,
    { account: string; fingerprint: string; expires: number; owner: string }
  >;
  gradeLinks?: Record<
    string,
    { account: string; owner: string; expires: number }
  >;
}
function initial(): Vault {
  return {
    revision: random(),
    scans: {},
    cooldown: 0,
    metadata: {},
  };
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
  for (const resource of ["section", "items", "categories", "periods"]) {
    const marker = resource + ":" + section + ":";
    if (!scan.done.includes(marker)) scan.done.push(marker);
  }
  scan.owners[section] = vault.metadata[section].owner;
  if (!scan.reused.includes(section)) scan.reused.push(section);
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
function syncedAppearance(input: unknown): SyncedAppearance | undefined {
  if (input == null) return;
  ensure(typeof input === "object" && !Array.isArray(input));
  const { theme, motion, gradeOrder, courseDensity, courseLayout } =
    input as Record<string, unknown>;
  const value: SyncedAppearance = {};
  if (theme === "system" || theme === "light" || theme === "dark")
    value.theme = theme;
  if (motion === "system" || motion === "reduce" || motion === "full")
    value.motion = motion;
  if (gradeOrder === "percent" || gradeOrder === "letter")
    value.gradeOrder = gradeOrder;
  if (courseDensity === "comfortable" || courseDensity === "compact")
    value.courseDensity = courseDensity;
  if (courseLayout === "grid" || courseLayout === "list")
    value.courseLayout = courseLayout;
  return value;
}

export class UserVault {
  private lastSyncedProviders?: string;
  private queue: Promise<unknown> = Promise.resolve();
  private portalAcquisitions = new Set<"campus" | "carmen">();
  constructor(
    private ctx: DurableObjectState,
    private env: Env,
  ) {}
  protected upstream: Fetcher = fetch;

  private root!: CryptoKey;
  private identity!: Identity;
  private generation = 0;
  private async initialize(identity: Identity) {
    this.identity = identity;
    this.root = await deriveUserRootKey(
      this.env.MASTER_VAULT_SECRET,
      identity.userId,
      identity.vaultSalt,
    );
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
      const budget = (vault.schoologyBudget ??= { requests: [], total: 0 });
      if (Date.now() >= vault.cooldown)
        await reserveSchoologyRead(
          budget,
          request.signal,
          this.schoologyRefillMs,
        );
      return upstream(request);
    };
  }
  protected portals(
    kind: "campus" | "carmen" = "campus",
    upstream: Fetcher = this.upstream,
  ) {
    const generation = this.generation;
    const userId = this.identity.userId;
    const waitUntil = this.ctx.waitUntil?.bind(this.ctx);
    return new PortalService(
      this.ctx.storage,
      this.root,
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
                  if (generation === this.generation) await run();
                } finally {
                  this.portalAcquisitions.delete(kind);
                }
              }),
            ),
          );
        },
      },
      {
        context: userId,
        staggerOffsetMs: [...userId].reduce(
          (n, c) => (31 * n + c.charCodeAt(0)) % 60000,
          0,
        ),
        acquireBrowser: async (kind) =>
          (
            await internal<{ leaseId: string }>(this.env, "browser/acquire", {
              userId,
              kind,
            })
          ).leaseId,
        releaseBrowser: async (leaseId, durationMs, kind) => {
          await internal(this.env, "browser/release", {
            leaseId,
            durationMs,
            kind,
          });
        },
      },
    );
  }
  async alarm() {
    await this.enqueue(async () => {
      const identity = await this.ctx.storage.get<Identity>("identity");
      if (!identity) return;
      const { features } = await internal<{ features: UserFeatures | null }>(
        this.env,
        "user/features",
        { userId: identity.userId },
      );
      await this.initialize(identity);
      let retry = false;
      for (const kind of ["campus", "carmen"] as const) {
        try {
          if (!features?.[kind] || !identity.features[kind]) {
            await this.portals(kind).revokeSignIn();
            continue;
          }
          await this.portals(kind).expire();
        } catch (e) {
          if (!(e instanceof ApiError) || e.code !== "portalPasswordChanged")
            retry = true;
        }
      }

      await this.syncProviders(
        (await this.ctx.storage.get<Vault>("vault")) ?? initial(),
      );
      if (retry) {
        const next = Date.now() + 60_000;
        const current = await this.ctx.storage.getAlarm?.();
        if (!current || next < current) await this.ctx.storage.setAlarm(next);
      }
    });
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
      (await unseal<Credentials>(
        scan.credentials,
        this.root,
        this.identity.userId,
      ));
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
      const fingerprintJobs: Array<{ id: string; promise: Promise<string> }> =
        [];
      for (const row of list!) {
        const id = String(row.section_id ?? "");
        if (!validID(id) || row.period === undefined)
          throw new ApiError(502, "malformedProvider");
        if (section) {
          scan.owners[section] = id;
          fingerprintJobs.push({
            id: section,
            promise: hash(JSON.stringify(row)),
          });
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
      (await unseal<Credentials>(
        scan.credentials,
        this.root,
        this.identity.userId,
      ));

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
    const remainingBytes = 4_000_000 - utf8ByteLength(JSON.stringify(value));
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
            "folder",
          ].includes(String(job.resource)) &&
          typeof job.section === "string" &&
          scan.sections.includes(job.section) &&
          !job.next &&
          (job.resource === "assignment" || job.resource === "folder"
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
          (await unseal<Credentials>(
            scan.credentials,
            this.root,
            this.identity.userId,
          )));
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
          this.root,
          this.identity.userId,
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
    let account =
      b.key === undefined && vault.credentials ? vault.account : undefined;
    if (!account) {
      const me = await readProvider("users/me", credentials, upstream);
      account = String(me.uid ?? me.id ?? "");
    }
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
          : await seal(credentials, this.root, this.identity.userId),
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

  private async readWorkspace(): Promise<SyncedWorkspaceResponse | undefined> {
    const encrypted = await this.ctx.storage.get<Envelope>("workspace-sync");
    if (encrypted === undefined) return { revision: 0 };
    try {
      const { revision, updatedAt, saved, appearance } =
        await unseal<SyncedWorkspaceResponse>(
          encrypted,
          this.root,
          this.identity.userId,
        );
      return {
        revision,
        updatedAt,
        saved,
        ...(appearance ? { appearance } : {}),
      };
    } catch {
      return undefined;
    }
  }
  private workspacePayload(vault: Vault, b: Record<string, unknown>) {
    ensure(
      b.baseRevision === undefined ||
        (typeof b.baseRevision === "number" &&
          Number.isSafeInteger(b.baseRevision) &&
          b.baseRevision >= 0),
    );
    const sanitized = sanitizeSavedState(b.saved);
    ensure(sanitized);
    const { metadata: _, ...leanSaved } = sanitized;
    const appearance = syncedAppearance(b.appearance);
    const expectedAccount = vault.workspace ?? vault.account;
    if (
      expectedAccount
        ? leanSaved.account !== expectedAccount
        : !!leanSaved.account
    )
      throw new ApiError(409, "workspaceAccountMismatch");
    const currentRevision = vault.workspaceRevision ?? 0;
    if (b.baseRevision !== undefined && b.baseRevision !== currentRevision)
      return;
    return {
      schema: 1,
      revision: currentRevision + 1,
      updatedAt: Date.now(),
      saved: leanSaved,
      ...(appearance ? { appearance } : {}),
    };
  }
  private async status(
    vault: Vault,
    user: HostedUser,
    sessionExpires: number,
    refresh?: { kind: "campus" | "carmen"; service: PortalService },
  ): Promise<HostedStatus> {
    const { features } = user;
    const portal = (kind: "campus" | "carmen") =>
      features[kind]
        ? refresh?.kind === kind
          ? refresh.service.status(true)
          : this.portals(kind).status()
        : undefined;
    const schoologyConnected = features.schoology && !!vault.credentials;
    const [campus, carmen, schoologyVisibility] = await Promise.all([
      portal("campus"),
      portal("carmen"),
      schoologyConnected && vault.account
        ? this.visibility(vault).catch(() => undefined)
        : undefined,
    ]);
    if (carmen?.connected && !vault.workspace)
      vault.workspace = vault.account ?? "workspace:" + random();
    const now = Date.now(),
      delay = schoologyConnected ? this.schoologyRefreshDelay(vault, now) : 0;
    return {
      authenticated: true,
      user,
      sessionExpires,
      schoologyConnected,
      connected: schoologyConnected || !!carmen?.connected,
      portals: { campus, carmen },
      account: vault.workspace ?? vault.account,
      resetId: vault.resetId,
      revision: vault.revision,
      committedScan: features.schoology ? vault.lastCommittedScan : undefined,
      cooldown: features.schoology ? vault.cooldown : undefined,
      refreshAvailableAt: delay > 0 ? now + delay : undefined,
      schoologyVisibility,
      workspaceRevision: vault.workspaceRevision ?? 0,
    };
  }
  private async visibilityStore(vault: Vault): Promise<VisibilityStore> {
    const saved = vault.visibility
      ? await unseal<VisibilityStore>(
          vault.visibility,
          this.root,
          this.identity.userId,
        )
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
    ensure(choices.size <= visibilityLimit);
    const next = Object.fromEntries(choices);
    if (JSON.stringify(next) !== JSON.stringify(saved.choices)) {
      vault.visibility = await seal(
        { ...saved, revision: saved.revision + 1, choices: next },
        this.root,
        this.identity.userId,
      );
    }
    return this.visibility(vault);
  }
  private async startRefresh(
    vault: Vault,
    b: Record<string, unknown>,
    user: HostedUser,
    sessionExpires: number,
  ) {
    ensure(
      typeof b.provider === "string" &&
        ["schoology", "campus", "carmen"].includes(String(b.provider)) &&
        b.key === undefined &&
        b.secret === undefined &&
        (b.previousAccount === undefined ||
          typeof b.previousAccount === "string"),
    );
    scanOptions(b);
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
      user.features[kind] &&
      (kind === "carmen" ||
        (vault.account &&
          (b.provider === "campus" ||
            (b.provider === "schoology" && b.includeCampus === true))))
        ? this.portals(kind, kind === "campus" ? campusUpstream : this.upstream)
        : undefined;
    const status = await this.status(
      vault,
      user,
      sessionExpires,
      service && { kind, service },
    );
    if (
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
    const before = status.portals[kind];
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

    const after = status.portals[kind];
    if (
      before?.needsReconnect !== after?.needsReconnect ||
      before?.connected !== after?.connected
    )
      await this.syncProviders(vault);
    if (user.features.schoology) status.cooldown = vault.cooldown;
    return {
      status,
      schoology: scanResult,
      campus: campusResult,
      carmen: carmenResult,
    };
  }

  private async syncProviders(vault: Vault) {
    try {
      const [campus, carmen] = await Promise.all([
        this.portals().connected(),
        this.portals("carmen").connected(),
      ]);
      const providers = { schoology: !!vault.credentials, campus, carmen };
      const signature = JSON.stringify(providers);
      if (signature === this.lastSyncedProviders) return;
      await internal(this.env, "user/providers", {
        userId: this.identity.userId,
        providers,
      });
      this.lastSyncedProviders = signature;
    } catch {
      this.lastSyncedProviders = undefined;
    }
  }
  private async purge(keepBudget = false) {
    if (this.portalAcquisitions.size > 0) throw new ApiError(409, "resetBusy");
    const identity = await this.ctx.storage.get<Identity>("identity");
    if (identity) {
      await this.initialize(identity);
      let pendingCleanup = false;
      for (const kind of ["campus", "carmen"] as const) {
        const result = await this.portals(kind).revokeSignIn();
        if (result.pendingCleanup) pendingCleanup = true;
      }
      if (pendingCleanup || this.portalAcquisitions.size > 0)
        throw new ApiError(409, "resetBusy");
    }
    this.generation++;
    const budget = keepBudget
      ? await this.ctx.storage.get("portal-browser-budget")
      : undefined;
    await this.ctx.storage.deleteAlarm();
    this.lastSyncedProviders = undefined;
    await this.ctx.storage.deleteAll();
    if (budget) await this.ctx.storage.put("portal-browser-budget", budget);
  }
  private async importBackup(
    vault: Vault,
    b: Record<string, unknown>,
    features: UserFeatures,
  ): Promise<ImportBackupResponse> {
    const out: ImportBackupResponse = {
      ok: true,
      revision: vault.revision,
      schoology: { status: "skipped" },
      visibility: { status: "skipped", count: 0 },
      campus: { status: "skipped" },
      carmen: { status: "skipped" },
    };

    if (features.campus && b.campus !== undefined && b.campus !== null)
      await this.portals("campus").checkImportConflict(b.campus);
    if (features.carmen && b.carmen !== undefined && b.carmen !== null)
      await this.portals("carmen").checkImportConflict(b.carmen);

    const rawSchoology = b.schoology;
    if (rawSchoology !== undefined && rawSchoology !== null) {
      if (!features.schoology) {
        out.schoology = { status: "disabled" };
      } else if (
        typeof rawSchoology !== "object" ||
        Array.isArray(rawSchoology)
      ) {
        out.schoology = { status: "failed", error: "invalidBackupFile" };
      } else {
        const s = rawSchoology as Record<string, unknown>;
        if (
          vault.account &&
          typeof s.account === "string" &&
          s.account &&
          s.account !== vault.account
        )
          throw new ApiError(409, "disconnectBeforeSwitchingAccounts");
        const key = typeof s.key === "string" ? s.key.trim() : "";
        const secret = typeof s.secret === "string" ? s.secret.trim() : "";
        if (!key || !secret || key.length >= 1000 || secret.length >= 1000) {
          out.schoology = {
            status: "failed",
            error: "schoologyCredentialsRejected",
            ...(vault.credentials && vault.account
              ? { keptExisting: true }
              : {}),
          };
        } else {
          let reusedExisting = false;
          if (vault.credentials && vault.account) {
            try {
              const existing = await unseal<Credentials>(
                vault.credentials,
                this.root,
                this.identity.userId,
              );
              if (existing.key === key && existing.secret === secret) {
                reusedExisting = true;
                out.schoology = {
                  status: "connected",
                  account: vault.account,
                  keptExisting: true,
                };
              }
            } catch {}
          }
          if (!reusedExisting) {
            try {
              if (Date.now() < vault.cooldown)
                throw new ApiError(
                  429,
                  "rateLimited",
                  Math.ceil((vault.cooldown - Date.now()) / 1000),
                );
              const credentials: Credentials = { key, secret, account: "" };
              const me = await readProvider(
                "users/me",
                credentials,
                this.schoologyFetcher(vault),
              );
              const account = String(me.uid ?? me.id ?? "");
              if (!validID(account))
                throw new ApiError(502, "malformedProvider");
              if (vault.account && vault.account !== account)
                throw new ApiError(409, "disconnectBeforeSwitchingAccounts");
              const sameExistingAccount = vault.account === account;
              credentials.account = account;
              vault.credentials = await seal(
                credentials,
                this.root,
                this.identity.userId,
              );
              vault.account = account;
              vault.scans = {};
              if (!sameExistingAccount) {
                if (!vault.workspace) delete vault.workspaceRevision;
                vault.metadata = {};
                vault.gradeLinks = {};
              }
              vault.revision = random();
              out.schoology = { status: "connected", account };
            } catch (error) {
              const e =
                error instanceof ApiError
                  ? error
                  : new ApiError(502, "providerUnavailable");
              if (e.code === "disconnectBeforeSwitchingAccounts") throw e;
              out.schoology = {
                status: "failed",
                error: e.code,
                ...(vault.credentials && vault.account
                  ? { keptExisting: true }
                  : {}),
              };
            }
          }
        }
      }
    }

    const rawVisibility = b.visibility;
    if (
      features.schoology &&
      vault.account &&
      vault.credentials &&
      rawVisibility &&
      typeof rawVisibility === "object" &&
      !Array.isArray(rawVisibility)
    ) {
      const v = rawVisibility as Record<string, unknown>;
      const hidden = Array.isArray(v.hidden)
        ? [...new Set(v.hidden.filter((id): id is string => validID(id)))].slice(
            0,
            visibilityLimit,
          )
        : [];
      if (
        hidden.length > 0 &&
        (v.account === undefined || v.account === vault.account)
      ) {
        const saved = await this.visibilityStore(vault);
        const choices = new Map(Object.entries(saved.choices));
        for (const section of hidden) choices.set(section, true);
        if (choices.size <= visibilityLimit) {
          vault.visibility = await seal(
            {
              account: vault.account,
              revision: saved.revision + 1,
              choices: Object.fromEntries(choices),
            },
            this.root,
            this.identity.userId,
          );
          vault.visibilityScope ??= random();
          out.visibility = { status: "imported", count: hidden.length };
        }
      }
    }

    const importCampus = async () => {
      if (b.campus === undefined || b.campus === null) return;
      if (!features.campus) {
        out.campus = { status: "disabled" };
      } else if (!vault.account) {
        out.campus = { status: "failed", error: "schoologyFirst" };
      } else {
        try {
          out.campus = await this.portals("campus").importBackup(b.campus);
        } catch (error) {
          const e =
            error instanceof ApiError
              ? error
              : new ApiError(400, "invalidBackupFile");
          if (e.code === "disconnectBeforeSwitchingAccounts") throw e;
          out.campus = { status: "failed", error: e.code };
        }
      }
    };

    const importCarmen = async () => {
      if (b.carmen === undefined || b.carmen === null) return;
      if (!features.carmen) {
        out.carmen = { status: "disabled" };
      } else {
        try {
          const imported = await this.portals("carmen").importBackup(b.carmen);
          if (imported.status === "connected" && !vault.workspace)
            vault.workspace = vault.account ?? "workspace:" + random();
          out.carmen = {
            status: imported.status,
            ...(imported.keptExisting ? { keptExisting: true } : {}),
          };
        } catch (error) {
          const e =
            error instanceof ApiError
              ? error
              : new ApiError(400, "invalidBackupFile");
          if (e.code === "disconnectBeforeSwitchingAccounts") throw e;
          out.carmen = { status: "failed", error: e.code };
        }
      }
    };

    const portalResults = await Promise.allSettled([
      importCampus(),
      importCarmen(),
    ]);
    for (const settled of portalResults)
      if (settled.status === "rejected") throw settled.reason;

    if (
      out.schoology.status === "connected" ||
      out.campus.status === "connected" ||
      out.carmen.status === "connected" ||
      out.visibility.status === "imported"
    )
      out.account = vault.workspace ?? vault.account;
    out.revision = vault.revision;
    return out;
  }
  async fetch(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url),
        post = request.method === "POST";
      if (
        url.pathname === "/internal/purge" &&
        url.hostname === "vault.internal" &&
        post
      )
        return await this.enqueue(async () => {
          await this.purge();
          return json({ ok: true });
        });
      const headers = request.headers;
      const id = headers.get("X-GV-User-Id"),
        email = headers.get("X-GV-User-Email"),
        role = headers.get("X-GV-User-Role"),
        vaultSalt = headers.get("X-GV-Vault-Salt"),
        sessionExpires = Number(headers.get("X-GV-Session-Expires"));
      const features: UserFeatures = JSON.parse(
        headers.get("X-GV-User-Features") ?? "null",
      );
      if (
        !id ||
        !email ||
        (role !== "owner" && role !== "member") ||
        !vaultSalt ||
        !features ||
        !(sessionExpires > Date.now())
      )
        throw new ApiError(401, "signInRequired");
      const user: HostedUser = {
        id,
        email: decodeURIComponent(email),
        role,
        features,
      };
      const workspace = url.pathname === "/api/workspace";
      if (
        workspace &&
        headers.has("X-Workspace-User") &&
        headers.get("X-Workspace-User") !== id
      )
        throw new ApiError(403, "identityMismatch");
      const maxBody =
        url.pathname === "/api/account/import-backup"
          ? 3 * 1024 * 1024
          : workspace
            ? 2 * 1024 * 1024
            : 8192;
      const b = post && request.body ? await readBody(request, maxBody) : {};
      return await this.enqueue(async () => {
        if (!(sessionExpires > Date.now()))
          throw new ApiError(401, "signInRequired");
        const saved = await this.ctx.storage.get<Identity>("identity");
        if (saved && (saved.userId !== id || saved.vaultSalt !== vaultSalt))
          throw new ApiError(403, "identityMismatch");
        if (!saved) {
          const live = await internal<{ features: UserFeatures | null }>(
            this.env,
            "user/features",
            { userId: id },
          );
          if (!live.features) throw new ApiError(401, "signInRequired");
        }
        const identity = { userId: id, vaultSalt, features };
        await this.initialize(identity);
        if (JSON.stringify(saved) !== JSON.stringify(identity))
          await this.ctx.storage.put("identity", identity);
        const route = url.pathname.slice(5);
        const provider =
          route === "refresh/start"
            ? b.provider
            : route.startsWith("campus/")
              ? "campus"
              : route.startsWith("carmen/")
                ? "carmen"
                : route.startsWith("scan/") ||
                    route.startsWith("schoology/") ||
                    route === "course-visibility"
                  ? "schoology"
                  : undefined;
        if (
          (provider === "schoology" ||
            provider === "campus" ||
            provider === "carmen") &&
          !features[provider]
        )
          throw new ApiError(403, "featureDisabled");
        if (route === "account/clear-data" && post) {
          await this.purge(true);
          const vault = { ...initial(), resetId: random() };
          await this.ctx.storage.put({ vault, identity });
          await this.syncProviders(vault);
          return json({ ok: true, resetId: vault.resetId });
        }
        const now = Date.now(),
          stored = await this.ctx.storage.get<Vault>("vault"),
          vault = stored ?? initial(),
          previous = JSON.stringify(stored);
        vault.scans = Object.fromEntries(
          Object.entries(vault.scans).filter(([, scan]) => scan.expires > now),
        );

        const activeScan = () =>
          typeof b.scan === "string" && Object.hasOwn(vault.scans, b.scan)
            ? vault.scans[b.scan]
            : undefined;
        let result: Response;
        let workspaceWrite: Envelope | null | undefined;
        const previousRevision = vault.workspaceRevision;
        try {
          if (route === "status" && !post)
            result = json(await this.status(vault, user, sessionExpires));
          else if (workspace && !post) {
            const response = await this.readWorkspace();
            if (!response) {
              workspaceWrite = null;
              vault.workspaceRevision = 0;
            } else if (!response.revision && vault.workspaceRevision) {
              vault.workspaceRevision = 0;
            }
            result = json({
              ...(response ?? { revision: 0 }),
              status: await this.status(vault, user, sessionExpires),
            } satisfies SyncedWorkspaceResponse);
          } else if (workspace && post) {
            const payload = this.workspacePayload(vault, b);
            if (!payload)
              return json(
                {
                  error: "workspaceConflict",
                  revision: vault.workspaceRevision ?? 0,
                },
                409,
              );
            workspaceWrite = await seal(
              payload,
              this.root,
              this.identity.userId,
            );
            const { revision, updatedAt } = payload;
            vault.workspaceRevision = revision;
            result = json({ ok: true, revision, updatedAt });
          } else if (route === "refresh/start" && post) {
            result = json(
              await this.startRefresh(vault, b, user, sessionExpires),
            );
          } else if (route === "course-visibility" && post) {
            result = json(await this.changeVisibility(vault, b));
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
            if (kind === "campus" && !vault.account)
              throw new ApiError(409, "schoologyFirst");
            const value = await this.portals(kind).handle(action, b);
            if (
              kind === "carmen" &&
              !vault.workspace &&
              (("state" in value && value.state === "connected") ||
                ("connected" in value && value.connected))
            )
              vault.workspace = vault.account ?? "workspace:" + random();
            result = json(value);
          } else if (route === "schoology/disconnect" && post) {
            if (!(await this.portals("carmen").connected())) {
              workspaceWrite = null;
              delete vault.workspaceRevision;
              delete vault.workspace;
            }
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
          } else if (route === "scan/start" && post) {
            result = json(await this.startScan(vault, b, now));
          } else if (route === "scan/reuse" && post) {
            const scan = activeScan();
            const sections =
              b.sections === undefined ? [b.section] : b.sections;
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
            const scan = activeScan();
            if (!scan) throw new ApiError(409, "scanExpired");
            result = json((await this.roots(scan, vault, now)).value);
          } else if (["scan/read", "scan/read-batch"].includes(route) && post) {
            const scan = activeScan();
            if (!scan) throw new ApiError(409, "scanExpired");
            if (route === "scan/read")
              result = json(await this.read(scan, vault, b, now));
            else {
              result = json(await this.readBatch(scan, vault, b.jobs, now));
            }
          } else if (route === "scan/commit" && post) {
            const scan = activeScan();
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
              if (!vault.workspace) delete vault.workspaceRevision;
              delete vault.visibility;
              delete vault.visibilityScope;
            }
            vault.account = scan.account;
            vault.lastCommittedScan = scan.id;
            vault.revision = random();
            vault.scans = {};
            const budget = vault.schoologyBudget;
            if (
              budget &&
              scan.freshMetadata &&
              scan.initialRequests !== undefined
            )
              budget.fullScan = Math.min(
                SCHOOLOGY_CREDITS,
                Math.max(1, budget.total - scan.initialRequests),
              );
            const refreshDelay = this.schoologyRefreshDelay(vault, Date.now());
            result = json({ ok: true, revision: vault.revision, refreshDelay });
          } else if (route === "account/import-backup" && post) {
            result = json(await this.importBackup(vault, b, features));
          } else if (route === "scan/cancel" && post) {
            delete vault.scans[String(b.scan)];
            result = json({ ok: true });
          } else throw new ApiError(404, "notFound");

          return result;
        } finally {
          if (workspaceWrite) {
            await this.ctx.storage.put({
              vault,
              "workspace-sync": workspaceWrite,
            });
          } else if (
            workspaceWrite === null ||
            (previousRevision !== undefined &&
              vault.workspaceRevision === undefined)
          ) {
            await this.ctx.storage.transaction(async (txn) => {
              await txn.delete("workspace-sync");
              await txn.put("vault", vault);
            });
          } else if (JSON.stringify(vault) !== previous)
            await this.ctx.storage.put("vault", vault);
          if (
            post &&
            (route === "scan/commit" ||
              route === "schoology/disconnect" ||
              (route === "refresh/start" && !this.lastSyncedProviders) ||
              route === "account/import-backup" ||
              route.startsWith("campus/") ||
              route.startsWith("carmen/"))
          )
            await this.syncProviders(vault);
        }
      });
    } catch (error) {
      return failure(error);
    }
  }
}
