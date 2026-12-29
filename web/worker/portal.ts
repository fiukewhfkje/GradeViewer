import type { PortalStatus } from "../shared/contracts";
import { canvasChoices, canvasStudent, parseCanvas } from "../src/core/canvas";
import {
  canvasURL,
  canvasAllowed,
  canvasNext,
  canvasCoursesPath,
  canvasSessionHeaders,
  canvasRejection,
} from "./canvas";

import {
  campusURL,
  campusLogin,
  campusHome,
  campusCaptureHome,
  campusEntryURL,
} from "./campus-url";
import { Cookie, CookieJar } from "tough-cookie";
import {
  seal,
  unseal,
  importRootKey,
  hash,
  random,
  utf8ByteLength,
  type Envelope,
} from "./crypto";
import {
  ApiError,
  cancelBody,
  retryAfterSeconds,
  type Fetcher,
} from "./provider";
import { campusChoices, campusStudent, parseCampus } from "../src/core/campus";
import { nonempty, object } from "../src/core/parser";
import {
  carmenEvent,
  carmenFailure,
  newCarmenDiagnostics,
  type CarmenDiagnostics,
  type CarmenEvent,
  type CarmenStage,
  type CarmenTrigger,
  type CarmenRecoveryStep,
} from "../src/core/carmen-diagnostics";
import {
  boundedBrowser,
  browserQuotaRetryAfter,
  closeBrowserSession,
  portalBrowser,
  PortalBrowserError,
  type PortalBrowser,
  type BrowserState,
  type PortalBinding,
} from "./portal-browser";
import {
  compatibilityResource,
  observeCompatibility,
  type CarmenCompatibilityAttempt,
  type CarmenCompatibilityReport,
} from "./carmen-compatibility";

interface PortalConnection {
  portal: string;
  account?: string;
  subject?: string;

  keepConnected?: boolean;
  nextMaintenance?: number;
  maintenanceFailures?: number;
  lastKeepalive?: number;
  diagnostics?: CarmenDiagnostics;
  incidentHistory?: CarmenEvent[];
  compatibilityReport?: CarmenCompatibilityReport;
  recoveryBlocked?: CarmenRecoveryStep;
  maintenancePaused?: boolean;
  state?: BrowserState;
  jar?: ReturnType<CookieJar["serializeSync"]>;
  selected: string[];
  entry?: string;
  needsReconnect?: boolean;
  cooldown?: number;
  lastVerified?: number;

  renewalAfter?: number;
  recoveryExhausted?: boolean;
  recoveryTransientFailures?: number;
  profileAccount?: string;
  completed?: { attempt: string; firstConnection: boolean };
  closing?: {
    id: string;
    started: number;
    attempts: number;
    recovery?: boolean;
  };
  pending?: {
    id: string;
    attempt?: string;
    expires: number;
    started: number;
    error?: string | { code: string; status: number; retryAfter?: number };
  };
}
interface BrowserBudget {
  browserDay?: string;
  browserMs: number;
  renewalMs?: number;
  recoveryHistory?: { at: number; ms: number }[];
}
interface PortalStore extends BrowserBudget {
  connection?: PortalConnection;
}
interface PortalBackground {
  acquisitionPending(): boolean;
  schedule(task: Promise<() => Promise<void>>): void;
}
function portalBudget({
  browserDay,
  browserMs,
  renewalMs,
  recoveryHistory,
}: BrowserBudget) {
  return { browserDay, browserMs, renewalMs, recoveryHistory };
}
interface PortalReadContext {
  stage: CarmenStage;
  httpStatus?: number;
  rejection?: CarmenDiagnostics["lastHttpRejection"];
}
const portalActions = new Set([
  "status",
  "progress",
  "maintenance",
  "disconnect",
  "cancel",
  "start",
  "finish",
  "check",
  "courses",
  "select",
  "snapshot",
]);
function districtCookie(domain: string, hostname: string) {
  domain = domain.replace(/^\./, "");
  return hostname === domain || hostname.endsWith("." + domain);
}
const maxCookies = 400;
const maxCookieSize = 10000;

function importedJar(input: unknown, origin: URL) {
  const cookies = (input as { cookies?: unknown })?.cookies;
  if (!Array.isArray(cookies) || cookies.length > maxCookies)
    throw new ApiError(400, "invalidBackupFile");
  const jar = new CookieJar();
  for (const raw of cookies) {
    if (
      typeof raw?.key !== "string" ||
      typeof raw.value !== "string" ||
      raw.key.length + raw.value.length > maxCookieSize ||
      typeof raw.domain !== "string"
    )
      throw new ApiError(400, "invalidBackupFile");
    if (!districtCookie(raw.domain, origin.hostname)) continue;
    const cookie = Cookie.fromJSON(raw);
    if (!cookie || !cookie.validate())
      throw new ApiError(400, "invalidBackupFile");
    if ((cookie.expiryTime() ?? Infinity) <= Date.now()) continue;
    jar.setCookieSync(cookie, origin.origin + (cookie.path ?? "/"));
  }
  return jar;
}

export function browserJar(state: BrowserState, origin: string) {
  if (state.cookies.length > maxCookies) throw new ApiError(502, "malformedCampus");
  const jar = new CookieJar(),
    hostname = new URL(origin).hostname;
  for (const c of state.cookies) {
    if (c.expires >= 0 && c.expires <= Date.now() / 1000) continue;
    if (c.name.length + c.value.length > maxCookieSize)
      throw new ApiError(502, "malformedCampus");
    const domain = c.domain.replace(/^\./, "");

    if (!districtCookie(domain, hostname)) continue;
    jar.setCookieSync(
      new Cookie({
        key: c.name,
        value: c.value,
        domain,
        hostOnly: !c.domain.startsWith("."),
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        sameSite: c.sameSite.toLowerCase(),
        ...(c.expires > 0 ? { expires: new Date(c.expires * 1000) } : {}),
      }),
      origin + c.path,
    );
  }
  return jar;
}

async function captureCampusSession(
  browser: PortalBrowser,
  origin: string,
  waitForProfileMs = 0,
) {
  if (waitForProfileMs > 0 && browser.waitForProfile)
    await browser.waitForProfile(origin, waitForProfileMs).catch(() => {});
  const before = await browser.state();
  if (!browser.studentNumber)
    return { state: before, profileAccount: undefined };
  const number = await browser.studentNumber(origin);
  const after = await browser.state();
  const hostname = new URL(origin).hostname;
  const cookies = (state: BrowserState) =>
    state.cookies
      .filter((c) => districtCookie(c.domain, hostname))
      .map((c) =>
        JSON.stringify([
          c.name,
          c.value,
          c.domain,
          c.path,
          c.httpOnly,
          c.secure,
          c.sameSite,
        ]),
      )
      .sort();
  const initial = cookies(before),
    final = cookies(after);
  if (initial.length !== final.length || initial.some((c, i) => c !== final[i]))
    throw new ApiError(401, "portalSessionUnverified");
  return {
    state: after,
    profileAccount: await campusProfileAccount(origin, number),
  };
}

async function campusProfileAccount(
  origin: string,
  number: string | undefined,
) {
  return number
    ? (await hash(origin + "\0profile\0" + number)).replace(/[^a-zA-Z0-9]/g, "")
    : undefined;
}
function campusRosterNumber(roster: unknown) {
  const numbers = new Set<string>();
  const ids = new Set<string>();
  const entries: unknown[] = Array.isArray(roster) ? roster : [roster];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw new ApiError(502, "malformedCampus");
    const { studentNumber, personID, studentID, student } = object(entry);
    const nested =
      student && typeof student === "object" && !Array.isArray(student)
        ? object(student)
        : undefined;
    for (const number of [studentNumber, nested?.studentNumber]) {
      if (number == null) continue;
      const value = nonempty(number);
      if (!value) throw new ApiError(502, "malformedCampus");
      numbers.add(value);
    }
    const id = nonempty(personID ?? studentID ?? nested?.personID);
    if (id) ids.add(id);
  }
  if (numbers.size > 1 || ids.size > 1)
    throw new ApiError(409, "portalMultipleStudents");
  return numbers.values().next().value;
}

type BrowserKind = "interactive" | "recovery";
interface Coordinator {
  acquireBrowser?(kind: BrowserKind): Promise<string>;
  releaseBrowser?(
    leaseId: string,
    durationMs: number,
    kind: BrowserKind,
  ): Promise<void>;
  staggerOffsetMs?: number;
  context?: string;
}
interface BrowserLease {
  leaseId: string;
  started: number;
  kind: BrowserKind;
}
export class PortalService {
  static supports(action: string) {
    return portalActions.has(action);
  }
  constructor(
    protected storage: DurableObjectStorage,
    protected password: string | CryptoKey,
    protected binding?: PortalBinding,
    protected upstream: Fetcher = fetch,
    protected kind: "campus" | "carmen" = "campus",
    private background?: PortalBackground,
    private coordinator?: Coordinator,
  ) {}
  private requests = 0;
  private bytes = 0;
  private trigger: CarmenTrigger = "foreground";
  private context: PortalReadContext = { stage: "profile" };
  private failureContexts = new WeakMap<Error, PortalReadContext>();
  private preparedSnapshot?: PortalStore;
  private savedBudget?: string;
  private recordedError?: unknown;
  private lateAcquisition?: Promise<() => Promise<void>>;
  private compatibility?: CarmenCompatibilityAttempt;
  private cachedKey?: Promise<CryptoKey>;
  private async key(): Promise<string | CryptoKey> {
    if (typeof this.password !== "string") return this.password;
    return (this.cachedKey ??= importRootKey(this.password));
  }
  private diagnostics(c: PortalConnection) {
    return (c.diagnostics ??= newCarmenDiagnostics(Date.now()));
  }
  private event(
    c: PortalConnection,
    type: Parameters<typeof carmenEvent>[1]["type"],
    extra: Partial<Parameters<typeof carmenEvent>[1]> = {},
  ) {
    const diagnostics = this.diagnostics(c);
    if (this.kind === "campus")
      c.incidentHistory ??= diagnostics.events.filter(
        (event) => event.type === "failure" || event.type === "connected",
      );
    const record = carmenEvent(diagnostics, {
      at: Date.now(),
      type,
      trigger: this.trigger,
      stage: this.context.stage,
      ...extra,
    });
    if (c.incidentHistory) {
      const cutoff = record.at - 30 * 86400_000;
      c.incidentHistory = c.incidentHistory.filter(
        (event) => event.at >= cutoff,
      );
      if (
        type === "failure" ||
        type === "connected" ||
        type === "recovered" ||
        type === "recoveryFailed"
      )
        c.incidentHistory = [...c.incidentHistory.slice(-255), record];
    }
  }
  private failure(c: PortalConnection, error: unknown) {
    if (this.recordedError === error) return;
    this.recordedError = error;
    const { stage, httpStatus, rejection } = this.failureContext(error);
    if (rejection) this.diagnostics(c).lastHttpRejection = rejection;
    const detail = carmenFailure(
      error instanceof ApiError ? error.code : "unexpectedFailure",
      httpStatus,
    );
    this.event(c, "failure", { ...detail, stage, httpStatus });
  }
  private failureContext(error: unknown) {
    return (
      (error instanceof Error && this.failureContexts.get(error)) ||
      this.context
    );
  }
  private resetBudget(s: PortalStore) {
    const today = new Date().toISOString().slice(0, 10);
    if (s.browserDay !== today) {
      s.browserDay = today;
      s.browserMs = 0;
      s.renewalMs = 0;
    }
  }
  private portalURL(input: unknown) {
    return this.kind === "carmen" ? canvasURL(input) : campusURL(input);
  }
  private get summaryPath() {
    return this.kind === "carmen"
      ? canvasCoursesPath
      : "resources/portal/grades";
  }
  private get maintenanceInterval() {
    return (
      (this.kind === "campus" ? 20 : 90) * 60_000 +
      (this.coordinator?.staggerOffsetMs ?? 0)
    );
  }
  private startMaintenance(c: PortalConnection) {
    c.keepConnected = true;
    c.nextMaintenance = Date.now() + this.maintenanceInterval;
  }
  private choices(summary: unknown) {
    return this.kind === "carmen"
      ? canvasChoices(summary)
      : campusChoices(summary);
  }
  private retainState(state: BrowserState, portal: string): BrowserState {
    const hostname = this.portalURL(portal).hostname;
    const permitted = (host: string) =>
      host === hostname ||
      /(^|\.)(google\.com|microsoftonline\.com|live\.com|duosecurity\.com)$/.test(
        host,
      ) ||
      (this.kind === "carmen" &&
        /(^|\.)(ohio-state\.edu|osu\.edu|instructure\.com)$/.test(host));
    const filtered = {
      cookies: state.cookies.filter((x) =>
        permitted(x.domain.replace(/^\./, "")),
      ),
      origins:
        this.kind === "campus"
          ? []
          : state.origins.filter((x) => {
              try {
                return permitted(new URL(x.origin).hostname);
              } catch {
                return false;
              }
            }),
    };
    if (utf8ByteLength(JSON.stringify(filtered)) > 1_000_000)
      throw new ApiError(502, "portalTooLarge");
    return filtered;
  }
  private retainJar(c: PortalConnection, jar: CookieJar) {
    c.jar = jar.serializeSync();
    if (!c.state) return;
    const host = this.portalURL(c.portal).hostname;
    c.state.cookies = [
      ...c.state.cookies.filter((x) => !districtCookie(x.domain, host)),
      ...(c.jar?.cookies ?? [])
        .map((x) => Cookie.fromJSON(x))
        .filter(
          (x): x is Cookie =>
            !!x && !!x.domain && districtCookie(x.domain, host),
        )
        .map((x) => ({
          name: x.key,
          value: x.value,
          domain: x.hostOnly ? x.domain! : "." + x.domain!,
          path: x.path ?? "/",
          expires: Number.isFinite(x.expiryTime())
            ? x.expiryTime()! / 1000
            : -1,
          httpOnly: x.httpOnly,
          secure: x.secure,
          sameSite: (x.sameSite === "strict"
            ? "Strict"
            : x.sameSite === "none"
              ? "None"
              : "Lax") as "Strict" | "None" | "Lax",
        })),
    ];
  }
  private async openBrowser(
    saved: BrowserState | undefined,
    recovery: boolean,
    onLateSession: (late: Promise<string>) => void,
  ) {
    if (!this.coordinator?.acquireBrowser)
      return this.browser(saved, undefined, recovery, onLateSession);
    const kind = recovery ? "recovery" : "interactive";
    const leaseId = await this.coordinator.acquireBrowser(kind);
    const started = Date.now();
    let retained = false;
    try {
      await this.storage.put("browser-lease-" + this.kind, {
        leaseId,
        started,
        kind,
      });
      const browser = await this.browser(
        saved,
        undefined,
        recovery,
        onLateSession,
      );
      retained = true;
      return browser;
    } catch (error) {
      retained =
        error instanceof PortalBrowserError &&
        (error.acquisitionPending || !!error.sessionID);
      throw error;
    } finally {
      if (!retained) await this.releaseLease({ leaseId, started, kind });
    }
  }
  private async releaseLease(lease?: BrowserLease) {
    if (!this.coordinator?.releaseBrowser) return;
    const key = "browser-lease-" + this.kind;
    lease ??= await this.storage.get<BrowserLease>(key);
    if (!lease) return;
    try {
      await this.coordinator.releaseBrowser(
        lease.leaseId,
        Date.now() - lease.started,
        lease.kind,
      );
      await this.storage.delete(key);
    } catch {}
  }
  protected async browser(
    saved?: BrowserState,
    id?: string,
    recovery = false,
    onLateSession?: (late: Promise<string>) => void,
  ) {
    if (!this.binding) throw new PortalBrowserError(503, "browserUnavailable");
    return portalBrowser(
      this.binding,
      saved,
      id,
      (entry) => {
        if (!recovery)
          void this.storage
            .put(`portal-${this.kind}-entry`, entry)
            .catch(() => {});
      },
      (portal, sessionID) => {
        if (!id && !recovery && this.kind === "campus")
          void this.storage
            .put("portal-campus-discovered", { portal, sessionID })
            .catch(() => {});
      },
      recovery ? 30_000 : 240_000,
      onLateSession,
    );
  }
  private async load(prefetched?: Envelope): Promise<PortalStore> {
    const hasPrefetched = arguments.length > 0;
    const [encrypted, initialBudget] = await Promise.all([
      hasPrefetched
        ? Promise.resolve(prefetched)
        : this.storage.get<Envelope>(`portal-${this.kind}`),
      this.storage.get<BrowserBudget>("portal-browser-budget"),
    ]);
    let local: PortalStore = { browserMs: 0 };
    if (encrypted) {
      try {
        local = await unseal<PortalStore>(
          encrypted,
          await this.key(),
          this.coordinator?.context,
        );
      } catch {
        throw new ApiError(409, "portalPasswordChanged");
      }
    }
    let budget = initialBudget;
    this.savedBudget = budget && JSON.stringify(portalBudget(budget));
    if (!budget) {
      const legacy =
        this.kind === "carmen"
          ? await this.storage.get<Envelope>("portal-campus")
          : undefined;
      let used = local;
      if (legacy) {
        try {
          used = await unseal<PortalStore>(
            legacy,
            await this.key(),
            this.coordinator?.context,
          );
        } catch {
          used = {
            browserMs: 540_000,
            browserDay: new Date().toISOString().slice(0, 10),
            renewalMs: 120_000,
          };
        }
      }
      budget = portalBudget(used);
    }
    if (!budget.recoveryHistory && budget.renewalMs)
      budget.recoveryHistory = [{ at: Date.now(), ms: budget.renewalMs }];
    return { ...local, ...budget };
  }
  private async arm(
    next: number,
    storage: Pick<DurableObjectStorage, "getAlarm" | "setAlarm"> = this.storage,
  ) {
    const current = await storage.getAlarm?.();
    if (!current || next < current) await storage.setAlarm(next);
  }
  private async save(s: PortalStore, cleanupAt = Date.now() + 30_000) {
    const entries: Record<string, unknown> = {
      [`portal-${this.kind}`]: await seal(
        s,
        await this.key(),
        this.coordinator?.context,
      ),
    };
    const diagnosticsKey = `${this.kind}-diagnostics`;
    if (s.connection?.diagnostics) {
      const { diagnostics, incidentHistory } = s.connection;
      entries[diagnosticsKey] = {
        ...diagnostics,
        ...(incidentHistory && { incidentHistory }),
      };
    }
    const budget = portalBudget(s);
    const budgetFingerprint = JSON.stringify(budget);
    if (budgetFingerprint !== this.savedBudget)
      entries["portal-browser-budget"] = budget;
    const deadlines = [
      s.connection?.closing ? cleanupAt : s.connection?.pending?.expires,
      s.connection?.keepConnected &&
      !s.connection.pending &&
      !s.connection.closing
        ? s.connection.nextMaintenance
        : undefined,
    ].filter((x): x is number => typeof x === "number");
    await this.storage.transaction(async (storage) => {
      await storage.put(entries);
      if (!s.connection?.diagnostics) await storage.delete(diagnosticsKey);
      if (deadlines.length) await this.arm(Math.min(...deadlines), storage);
    });
    this.savedBudget = budgetFingerprint;
  }
  private campusOutage(c?: PortalConnection): PortalStatus["recentOutage"] {
    if (this.kind !== "campus" || !c?.diagnostics) return;
    const { lastSuccessAt, sessionStartedAt, events } = c.diagnostics;
    const since = lastSuccessAt ?? sessionStartedAt;
    const faults = (c.incidentHistory ?? events).filter(
      (event) => event.type === "failure" && event.at > since,
    );
    if (faults.some((event) => event.category === "maintenance"))
      return "maintenance";
    if (faults.some((event) => event.category === "server"))
      return "unavailable";
  }
  private connectionStatus(c?: PortalConnection): PortalStatus {
    return {
      connected: !!c?.account,
      needsReconnect: !!c?.needsReconnect || !!(c?.account && !c.jar),
      selected: c?.selected ?? [],
      portal: c?.portal,
      lastVerified: c?.lastVerified,
      cooldown: c?.cooldown,
      maintenance: !!c?.keepConnected,
      nextMaintenance: c?.keepConnected ? c.nextMaintenance : undefined,
      lastKeepalive: c?.lastKeepalive,
      recentOutage: this.campusOutage(c),
      diagnostics: c?.diagnostics,
      compatibilityReportAvailable: !!c?.compatibilityReport,
      recoveryBlocked: this.kind === "carmen" ? c?.recoveryBlocked : undefined,
    };
  }
  async connected() {
    const encrypted = await this.storage.get<Envelope>(`portal-${this.kind}`);
    if (!encrypted) return false;
    return !!(await this.load(encrypted)).connection?.account;
  }
  async status(prepareSnapshot = false): Promise<PortalStatus> {
    try {
      const encrypted = await this.storage.get<Envelope>(`portal-${this.kind}`);
      if (!encrypted) return this.connectionStatus(undefined);
      const s = await this.load(encrypted),
        c = s.connection;
      const deadline = c?.keepConnected ? c.nextMaintenance : undefined;
      if (
        c?.account &&
        c.jar &&
        !deadline &&
        !c.pending &&
        !c.closing &&
        !c.needsReconnect &&
        !c.maintenancePaused &&
        (this.kind === "campus" ||
          (!c.keepConnected && (c.maintenanceFailures ?? 0) < 3))
      ) {
        this.startMaintenance(c);
        await this.save(s);
      } else if (
        c &&
        deadline &&
        !c.pending &&
        !c.closing &&
        !c.needsReconnect &&
        !c.maintenancePaused
      ) {
        await this.arm(Math.max(Date.now(), deadline));
      }
      if (c?.closing) await this.arm(Date.now() + 30_000);
      if (prepareSnapshot) this.preparedSnapshot = s;
      return this.connectionStatus(c);
    } catch (error) {
      if (error instanceof ApiError && error.code === "portalPasswordChanged")
        return { connected: true, needsReconnect: true, selected: [] };
      throw error;
    }
  }
  async compatibilityReport() {
    return (await this.load()).connection?.compatibilityReport ?? null;
  }
  async revokeSignIn() {
    let s: PortalStore;
    try {
      s = await this.load();
    } catch (error) {
      if (error instanceof ApiError && error.code === "portalPasswordChanged")
        return { pendingCleanup: false };
      throw error;
    }
    const c = s.connection;
    if (!c?.pending && !c?.closing) return { pendingCleanup: false };
    if (c.pending) {
      const { id, started } = c.pending;
      c.closing ??= { id, started, attempts: 0 };
      delete c.pending;
      delete c.completed;
      await this.save(s, Date.now());
    }
    await this.close(s);
    await this.save(s);
    return { pendingCleanup: !!c.closing };
  }
  private async close(
    s: PortalStore,
    acquired?: PortalBrowser,
    timeout = acquired && s.connection?.closing?.recovery ? 3000 : 5000,
  ) {
    const c = s.connection;
    const session = c?.closing ?? c?.pending;
    if (!c || !session) return;
    try {
      await boundedBrowser(
        acquired
          ? acquired.close()
          : this.binding
            ? closeBrowserSession(this.binding, session.id, timeout)
            : this.browser(undefined, session.id).then((browser) =>
                browser.close(),
              ),
        timeout,
      );
    } catch {
      c.closing = {
        ...c.closing,
        id: session.id,
        started: session.started,
        attempts: (c.closing?.attempts ?? 0) + 1,
      };
      return;
    }
    await this.releaseLease();
    const recovery = c.closing?.recovery ?? false;
    this.recordBrowserTime(s, session.started, recovery);
    delete c.pending;
    delete c.closing;
    if (this.kind === "campus" && !recovery)
      await this.storage.delete("portal-campus-discovered");
  }
  private recordBrowserTime(
    s: PortalStore,
    started: number,
    recovery: boolean,
    acquired = true,
  ) {
    const reserved = recovery ? 60_000 : 240_000;
    const used = acquired
      ? Math.min(reserved, Math.max(1, Date.now() - started))
      : 0;
    const sameDay =
      s.browserDay === new Date(started).toISOString().slice(0, 10);
    if (sameDay) s.browserMs = Math.max(0, s.browserMs - reserved + used);
    if (recovery) {
      const reservation = s.recoveryHistory?.find((x) => x.at === started);
      if (reservation) {
        if (sameDay)
          s.renewalMs = Math.max(0, (s.renewalMs ?? 0) - reservation.ms + used);
        reservation.ms = used;
      }
    }
  }
  private get acquisitionPending() {
    return this.background?.acquisitionPending() ?? !!this.lateAcquisition;
  }
  private trackAcquisition(portal: string, started: number, recovery = false) {
    const settle = async (id?: string) => {
      const s = await this.load();
      this.resetBudget(s);
      if (id === undefined) {
        this.recordBrowserTime(s, started, recovery, false);
        await this.releaseLease();
      } else {
        const c = (s.connection ??= { portal, selected: [] });
        c.closing = { id, started, attempts: 0, ...(recovery && { recovery }) };
        await this.close(s, undefined, 3000);
        if (c.closing && recovery) {
          c.maintenancePaused = true;
          delete c.nextMaintenance;
          this.event(c, "recoveryFailed", {
            stage: "browser",
            ...carmenFailure("recoveryCleanupFailed"),
          });
        }
      }
      await this.save(s);
    };
    return (late: Promise<string>) => {
      const task = late.then(
        (id) => () => settle(id),
        () => () => settle(),
      );
      if (this.background) this.background.schedule(task);
      else this.lateAcquisition = task;
    };
  }
  private async finalizeLateAcquisition() {
    const task = this.lateAcquisition;
    this.lateAcquisition = undefined;
    if (task) await (await task)();
  }
  private async captureBrowser<T>(c: PortalConnection, run: () => Promise<T>) {
    const pending = c.pending!;
    try {
      return await run();
    } catch (error) {
      if (error instanceof ApiError && error.code === "portalSessionUnverified")
        throw error;
      c.closing = { id: pending.id, started: pending.started, attempts: 0 };
      throw new ApiError(502, "portalBrowserCaptureFailed");
    }
  }
  private recoveryTarget(c: PortalConnection) {
    if (
      !c.keepConnected ||
      c.maintenancePaused ||
      c.pending ||
      c.closing ||
      this.acquisitionPending ||
      !c.entry ||
      !c.state ||
      c.recoveryBlocked
    )
      return;
    if (this.kind === "campus") {
      if (
        !c.account ||
        !c.jar ||
        c.recoveryExhausted ||
        (c.renewalAfter ?? 0) > Date.now()
      )
        return;
    } else if ((c.renewalAfter ?? 0) > Date.now()) return;
    return { entry: c.entry, state: c.state };
  }
  private async recover(
    s: PortalStore,
    c: PortalConnection,
  ): Promise<"recovered" | "transient" | "hard"> {
    const target = this.recoveryTarget(c);
    if (!target) return "hard";
    this.resetBudget(s);
    s.recoveryHistory ??= s.renewalMs
      ? [{ at: Date.now(), ms: s.renewalMs }]
      : [];
    s.recoveryHistory = s.recoveryHistory.filter(
      (x) => x.at > Date.now() - 86400000,
    );
    const began = Date.now();
    if (this.kind === "campus") c.renewalAfter = began + 30_000;

    if (
      s.recoveryHistory.reduce((n, x) => n + x.ms, 0) + 60_000 > 120_000 ||
      s.browserMs + 60_000 > 540_000
    ) {
      this.event(c, "recoveryFailed", {
        stage: "browser",
        ...carmenFailure("portalBrowserBudget"),
      });
      if (this.kind === "campus") {
        const nextCount = (c.recoveryTransientFailures ?? 0) + 1;
        if (nextCount <= 2) {
          c.recoveryTransientFailures = nextCount;
          const history = s.recoveryHistory;
          let waitMs = browserQuotaRetryAfter() * 1000;
          if (s.browserMs + 60_000 <= 540_000 && history.length > 0) {
            const oldestNeeded = history[0].at + 86400_000 - Date.now();
            if (oldestNeeded > 0) waitMs = oldestNeeded;
          }
          const delay = Math.max(5 * 60_000, waitMs);
          c.renewalAfter = Date.now() + delay;
          c.nextMaintenance = c.renewalAfter;
          return "transient";
        }
        c.recoveryExhausted = true;
      }
      return "hard";
    }
    s.recoveryHistory.push({ at: began, ms: 60_000 });
    s.browserMs += 60_000;
    s.renewalMs = (s.renewalMs ?? 0) + 60_000;
    if (this.kind === "carmen") c.renewalAfter = began + 5 * 60_000;
    c.nextMaintenance = began + 30_000;
    this.event(c, "recoveryStarted", { stage: "browser" });
    await this.save(s);
    let browser: PortalBrowser | undefined,
      failedSession: string | undefined,
      stopped = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    this.context = { stage: "browser" };
    const opening = this.openBrowser(
      target.state,
      true,
      this.trackAcquisition(c.portal, began, true),
    );
    void opening.then(
      (late) => {
        if (stopped && !browser)
          void boundedBrowser(late.close(), 3000)
            .catch(() => {})
            .finally(() => this.releaseLease());
      },
      () => {},
    );
    try {
      const work = (async () => {
        const open = await opening;
        if (stopped) throw new ApiError(502, "recoveryTimedOut");
        browser = open;
        const origin = this.portalURL(c.portal).origin;
        await open.navigate(target.entry);
        await open.ready(origin);
        const { state, profileAccount: profile } =
          this.kind === "campus" && c.profileAccount
            ? await captureCampusSession(open, origin, 5000)
            : { state: await open.state(), profileAccount: undefined };
        const jar = browserJar(state, origin);
        const gradeJar = profile ? browserJar(state, origin) : jar;
        if (stopped) throw new ApiError(502, "recoveryTimedOut");
        const candidate = { ...c };
        this.diagnostics(c).profileChecks++;
        if (this.trigger === "alarm") this.diagnostics(c).backgroundChecks++;
        if (this.kind === "campus" && c.profileAccount && c.account) {
          if (!profile) throw new ApiError(502, "campusIdentityUnsupported");
          if (profile !== c.profileAccount)
            throw new ApiError(409, "portalAccountChanged");
          await this.verifyCampusProfile(candidate, jar);
          campusChoices(await this.read(candidate, this.summaryPath, gradeJar));
        } else await this.verify(candidate, jar, false);
        return {
          state: this.retainState(state, c.portal),
          jar: gradeJar,
          candidate,
        };
      })();
      const recovered = await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new ApiError(502, "recoveryTimedOut")),
            25_000,
          );
        }),
      ]);
      Object.assign(c, recovered.candidate);
      c.state = recovered.state;
      this.retainJar(c, recovered.jar);
      c.needsReconnect = false;
      c.maintenanceFailures = 0;
      delete c.recoveryBlocked;
      delete c.recoveryExhausted;
      delete c.recoveryTransientFailures;
      if (this.kind === "campus") delete c.renewalAfter;
      if (c.keepConnected && !c.maintenancePaused)
        c.nextMaintenance = Date.now() + this.maintenanceInterval;
      this.event(c, "httpSuccess", { httpStatus: 200 });
      this.event(c, "recovered", {
        stage: "browser",
        durationMs: Date.now() - began,
      });
      return "recovered";
    } catch (error) {
      stopped = true;
      if (error instanceof PortalBrowserError) failedSession = error.sessionID;
      if (
        !browser &&
        !(
          error instanceof PortalBrowserError &&
          (error.sessionID || error.acquisitionPending)
        )
      )
        this.recordBrowserTime(s, began, true, false);
      if (error instanceof ApiError && error.code === "portalRateLimited")
        c.cooldown = Math.max(
          c.cooldown ?? 0,
          Date.now() + (error.retryAfter ?? 60) * 1000,
        );
      let step: CarmenRecoveryStep = "unknown";
      if (browser?.recoveryStep) {
        let stop: ReturnType<typeof setTimeout> | undefined;
        try {
          step = await Promise.race([
            browser.recoveryStep(),
            new Promise<CarmenRecoveryStep>((resolve) => {
              stop = setTimeout(() => resolve("unknown"), 1500);
            }),
          ]);
        } catch {
        } finally {
          clearTimeout(stop);
        }
      }
      if (step !== "unknown") c.recoveryBlocked = step;
      const code =
        step === "duo"
          ? "recoveryDuo"
          : step === "credentials"
            ? "recoveryCredentials"
            : step === "policy"
              ? "recoveryPolicy"
              : error instanceof ApiError
                ? error.code
                : "recoveryUnknown";
      const { httpStatus } = this.failureContext(error);
      this.event(c, "recoveryFailed", {
        stage: "browser",
        ...carmenFailure(code, httpStatus),
        httpStatus,
        durationMs: Date.now() - began,
      });
      if (this.kind === "campus") {
        if (step === "unknown" && code === "portalBrowserMonthlyLimit") {
          const now = new Date();
          const nextMonth =
            Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) + 60_000;
          c.renewalAfter = nextMonth;
          c.nextMaintenance = nextMonth;
          return "transient";
        }
        const transient =
          step === "unknown" &&
          [
            "browserUnavailable",
            "recoveryTimedOut",
            "portalUnavailable",
            "portalTimeout",
            "portalRateLimited",
            "portalBrowserRateLimited",
            "portalBrowserBusy",
            "campusMaintenance",
            "portalBrowserBudget",
            "portalBrowserDailyLimit",
          ].includes(code);
        if (transient) {
          const nextCount = (c.recoveryTransientFailures ?? 0) + 1;
          if (nextCount <= 2) {
            c.recoveryTransientFailures = nextCount;
            const delay = Math.max(
              5 * 60_000,
              error instanceof ApiError && error.retryAfter
                ? error.retryAfter * 1000
                : 0,
            );
            c.renewalAfter = Date.now() + delay;
            c.nextMaintenance = c.renewalAfter;
            return "transient";
          }
        }
        c.recoveryExhausted = true;
      }
      return "hard";
    } finally {
      stopped = true;
      clearTimeout(timer);
      const id = browser?.id ?? failedSession;
      if (id) {
        c.closing = { id, started: began, attempts: 0, recovery: true };
        if (browser) await this.close(s, browser);
        if (c.closing) {
          c.maintenancePaused = true;
          delete c.nextMaintenance;
          this.event(c, "recoveryFailed", {
            stage: "browser",
            ...carmenFailure("recoveryCleanupFailed"),
          });
        }
      }
    }
  }
  async expire() {
    this.requests = 0;
    this.bytes = 0;
    this.trigger = "alarm";
    this.context = { stage: "profile" };
    this.recordedError = undefined;
    const s = await this.load(),
      c = s.connection;
    if (c?.closing) {
      const wasRecovery = !!c.closing.recovery;
      this.resetBudget(s);
      await this.close(s);
      if (
        this.kind === "campus" &&
        !c.closing &&
        wasRecovery &&
        c.maintenancePaused &&
        c.keepConnected &&
        !c.needsReconnect &&
        c.account &&
        c.jar
      ) {
        delete c.maintenancePaused;
        c.nextMaintenance = Math.max(
          Date.now(),
          c.renewalAfter ?? Date.now() + this.maintenanceInterval,
        );
      }
      await this.save(s);
      return;
    }
    if (c?.pending) {
      this.resetBudget(s);
      await this.monitorSignIn(s);
      return;
    }
    if (!c?.keepConnected || c.maintenancePaused || !c.nextMaintenance) return;
    if (c.nextMaintenance > Date.now()) {
      await this.arm(c.nextMaintenance);
      return;
    }
    this.resetBudget(s);
    try {
      if (c.cooldown && c.cooldown > Date.now()) {
        c.nextMaintenance = c.cooldown;
        return;
      }
      if (!c.jar) {
        delete c.nextMaintenance;
        return;
      }
      const jar = CookieJar.deserializeSync(c.jar);
      let identityVerified = false;
      try {
        if (this.kind === "campus" && c.profileAccount) {
          this.diagnostics(c).profileChecks++;
          this.diagnostics(c).backgroundChecks++;
          await this.verifyCampusProfile(c, jar);
          identityVerified = true;
          campusChoices(await this.read(c, this.summaryPath, jar));
          this.event(c, "httpSuccess", {
            stage: "courses",
            httpStatus: 200,
          });
        } else {
          await this.verify(c, jar);
          identityVerified = true;
          if (this.kind === "carmen") this.retainJar(c, jar);
        }
        c.lastKeepalive = Date.now();
        c.maintenanceFailures = 0;
        c.needsReconnect = false;
        delete c.recoveryExhausted;
        delete c.recoveryTransientFailures;
        c.nextMaintenance = Date.now() + this.maintenanceInterval;
      } catch (error) {
        this.failure(c, error);
        if (error instanceof ApiError && error.code === "portalRateLimited")
          c.cooldown = Date.now() + (error.retryAfter ?? 60) * 1000;
        if (
          error instanceof ApiError &&
          error.code === "portalSignInRequired"
        ) {
          const outcome = await this.recover(s, c);
          if (outcome === "recovered") {
            identityVerified = false;
            c.lastKeepalive = Date.now();
            return;
          }
          if (this.kind === "campus" && outcome === "transient") {
            identityVerified = false;
            c.needsReconnect = false;
            if (c.closing) delete c.nextMaintenance;
            return;
          }
        }
        c.maintenanceFailures = Math.min((c.maintenanceFailures ?? 0) + 1, 3);
        if (
          error instanceof ApiError &&
          [401, 403, 409].includes(error.status)
        ) {
          c.needsReconnect = true;
          delete c.nextMaintenance;
        } else if (this.kind === "carmen" && c.maintenanceFailures >= 3) {
          delete c.nextMaintenance;
        } else {
          const retryAfter =
            error instanceof ApiError && error.retryAfter
              ? error.retryAfter * 1000
              : 0;
          const backoff =
            c.maintenanceFailures >= 3
              ? this.maintenanceInterval
              : c.maintenanceFailures * 5 * 60_000;
          const delay =
            this.kind === "campus"
              ? Math.max(backoff, retryAfter)
              : retryAfter || backoff;
          c.nextMaintenance = Date.now() + Math.max(60_000, delay);
        }
      } finally {
        if (this.kind === "campus" && identityVerified) this.retainJar(c, jar);
      }
    } finally {
      await this.save(s);
      await this.finalizeLateAcquisition();
    }
  }
  private async monitorSignIn(s: PortalStore) {
    const c = s.connection,
      p = c?.pending;
    if (!p) return;
    if (
      p.expires <= Date.now() ||
      (c.completed?.attempt === p.attempt && p.attempt)
    ) {
      await this.close(s);
      await this.save(s);
      return;
    }
    await this.arm(p.expires);
    if (p.attempt && !p.error) {
      try {
        const result = await this.handle("finish", {}, true, undefined, s);
        if ("state" in result && result.state === "waiting")
          await this.arm(Math.min(p.expires, Date.now() + 4000));
      } catch (error) {
        const pending = s.connection?.pending;
        if (pending && pending.attempt === p.attempt) {
          pending.error =
            error instanceof ApiError
              ? {
                  code: error.code,
                  status: error.status,
                  ...(error.retryAfter !== undefined
                    ? { retryAfter: error.retryAfter }
                    : {}),
                }
              : { code: "portalBrowserCaptureFailed", status: 502 };
          await this.save(s);
        }
      }
    }
  }
  private async read(
    c: PortalConnection,
    path: string,
    jar: CookieJar,
    shouldStop?: () => boolean,
  ): Promise<unknown> {
    const first = new URL(
      this.kind === "carmen" ? path : "/campus/" + path,
      this.portalURL(c.portal),
    );
    const context: PortalReadContext = {
      stage: /\/(profile|roster)$/.test(first.pathname)
        ? "profile"
        : /\/(courses|grades)$/.test(first.pathname)
          ? "courses"
          : "assignments",
    };
    if (!shouldStop) this.context = context;
    let u: URL | undefined = first,
      output: unknown[] | undefined;
    const seen = new Set<string>();
    try {
      while (u && !shouldStop?.()) {
        if (seen.has(u.href) || seen.size >= 20)
          throw new ApiError(502, "malformedCanvas");
        seen.add(u.href);
        const { data, link } = await this.readPage(u, jar, context);
        if (this.kind !== "carmen" || !Array.isArray(data)) {
          if (output) throw new ApiError(502, "malformedCanvas");
          return data;
        }
        output ??= [];
        output.push(...data);
        u = canvasNext(link, u, first);
      }
      return output;
    } catch (error) {
      if (error instanceof Error) this.failureContexts.set(error, context);
      throw error;
    }
  }
  private async readPage(
    u: URL,
    jar: CookieJar,
    context: PortalReadContext,
  ): Promise<{ data: unknown; link: string | null }> {
    context.httpStatus = undefined;
    if (++this.requests > 45) throw new ApiError(502, "portalTooLarge");
    const path = u.pathname.replace(/^\/campus\//, "");
    if (
      this.kind === "carmen"
        ? !canvasAllowed(u)
        : !/^resources\/portal\/(?:roster|grades(?:\/detail\/[\w-]{1,100})?)$/.test(
            path,
          )
    )
      throw new ApiError(400, "invalidRequest");
    let r: Response;
    const request = new Request(u, {
      headers:
        this.kind === "carmen"
          ? canvasSessionHeaders(jar, u)
          : {
              Accept: "application/json",
              Cookie: jar.getCookieStringSync(u.href),
            },
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    try {
      const upstream = this.upstream;
      r = await upstream(request);
    } catch (error) {
      if (
        error instanceof ApiError &&
        ["portalRateLimited", "portalTooLarge"].includes(error.code)
      )
        throw error;
      throw new ApiError(
        502,
        request.signal.aborted ||
          (error instanceof Error &&
            ["TimeoutError", "AbortError"].includes(error.name))
          ? "portalTimeout"
          : "portalUnavailable",
      );
    }
    context.httpStatus = r.status;
    const resource = this.compatibility && compatibilityResource(u.pathname);
    if (this.compatibility && resource)
      observeCompatibility(this.compatibility, resource, r.status);
    if (
      this.kind === "campus" &&
      (r.ok || r.status >= 500) &&
      r.headers.get("Content-Type")?.includes("text/html") &&
      r.body
    ) {
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let heading = "";
      let remaining = 4096;
      try {
        while (remaining > 0) {
          const { value, done } = await reader.read();
          if (done) break;
          heading += decoder.decode(value.subarray(0, remaining), {
            stream: true,
          });
          remaining -= value.length;
        }
      } catch {
      } finally {
        await reader.cancel().catch(() => {});
      }
      if (
        /<(?:title|h1)\b[^>]*>\s*(?:infinite campus[ :–-]+)?(?:scheduled maintenance|maintenance in progress|(?:currently )?(?:down for|undergoing) maintenance)\b/i.test(
          heading,
        )
      )
        throw new ApiError(503, "campusMaintenance");
      throw new ApiError(502, r.ok ? "malformedCampus" : "portalUnavailable");
    }
    if (this.kind === "campus" && r.status >= 500) {
      await cancelBody(r.body);
      throw new ApiError(502, "portalUnavailable");
    }
    if (r.status === 429) {
      await cancelBody(r.body);
      throw new ApiError(
        429,
        "portalRateLimited",
        Math.min(3600, retryAfterSeconds(r.headers.get("Retry-After"))),
      );
    }
    if ([301, 302, 303, 307, 308].includes(r.status)) {
      const location = r.headers.get("Location");
      await cancelBody(r.body);
      let target: URL | undefined;
      try {
        target = location ? new URL(location, u) : undefined;
      } catch {
        throw new ApiError(502, "invalidPortalRedirect");
      }
      if (
        !target ||
        !(this.kind === "carmen"
          ? (target.origin === u.origin &&
              /^\/(login|saml2|SAML2)(?:\/|$)/i.test(target.pathname)) ||
            target.origin === "https://webauth.service.ohio-state.edu"
          : target.origin === u.origin &&
            /^\/campus\/(?:SSO(?:\/|$)|saml(?:\/|$)|verify(?:[/.]|$)|portal\/(?:students\/[\w-]+\.jsp|(?:login|signin|index)(?:\.jsp)?\/?$)|nav-wrapper\/.*\/(?:login|signin)(?:\/|$))/i.test(
              target.pathname,
            ))
      )
        throw new ApiError(502, "invalidPortalRedirect");
      throw new ApiError(401, "portalSignInRequired");
    }
    if (r.status === 401) {
      await cancelBody(r.body);
      throw new ApiError(401, "portalSignInRequired");
    }
    if (r.status !== 200) {
      if (r.status === 403 && this.kind === "carmen") {
        const rejection = await canvasRejection(r),
          cookies = jar.getCookiesSync(u.href);
        context.rejection = {
          at: Date.now(),
          stage: context.stage,
          httpStatus: r.status,
          ...rejection,
          sessionCookiePresent: cookies.some((x) =>
            ["_normandy_session", "canvas_session"].includes(x.key),
          ),
          csrfCookiePresent: cookies.some((x) => x.key === "_csrf_token"),
          csrfHeaderSent: request.headers.has("X-CSRF-Token"),
          clientHeaderSent: request.headers.has("User-Agent"),
        };
        throw new ApiError(
          403,
          rejection.reason === "permission"
            ? "portalAccessDenied"
            : "portalRequestBlocked",
        );
      }
      await cancelBody(r.body);
      if (r.status === 404 && path === "resources/portal/roster")
        throw new ApiError(502, "campusIdentityUnsupported");
      throw new ApiError(
        r.status === 403 ? 403 : 502,
        r.status === 403 ? "portalAccessDenied" : "portalUnavailable",
      );
    }
    if (!r.headers.get("Content-Type")?.includes("application/json")) {
      await cancelBody(r.body);
      throw new ApiError(502, "malformedCampus");
    }
    const reader = r.body?.getReader();
    if (!reader) throw new ApiError(502, "malformedCampus");
    let text = "",
      size = 0;
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        this.bytes += value.byteLength;
        if (size > 2_000_000 || this.bytes > 4_000_000)
          throw new ApiError(502, "portalTooLarge");
        text += decoder.decode(value, { stream: true });
      }
    } catch (error) {
      try {
        await reader.cancel();
      } catch {}
      throw error;
    }
    try {
      const data: unknown = JSON.parse(text + decoder.decode());
      for (const cookie of r.headers.getSetCookie())
        jar.setCookieSync(cookie, u.href);
      if (this.compatibility && resource)
        observeCompatibility(this.compatibility, resource, r.status, data);
      return {
        data,
        link: r.headers.get("Link"),
      };
    } catch {
      throw new ApiError(502, "malformedCampus");
    }
  }
  private async verify(
    c: PortalConnection,
    jar: CookieJar,
    observe = true,
    profile?: { captured: string } | { imported: string },
  ) {
    const profileAccount =
      profile && "captured" in profile ? profile.captured : undefined;
    if (this.compatibility) this.compatibility.phase = "profile";
    if (observe) {
      this.diagnostics(c).profileChecks++;
      if (this.trigger === "alarm") this.diagnostics(c).backgroundChecks++;
    }
    const roster = await this.read(
      c,
      this.kind === "carmen"
        ? "/api/v1/users/self/profile"
        : "resources/portal/roster",
      jar,
    ).catch((error) => {
      if (
        !c.account &&
        profileAccount &&
        error instanceof ApiError &&
        error.code === "campusIdentityUnsupported"
      )
        return [];
      throw error;
    });
    let subject: string;
    if (this.kind === "campus") {
      const number = campusRosterNumber(roster);
      if (profile && "imported" in profile) {
        if (!number) throw new ApiError(409, "campusIdentityUnsupported");
        await this.matchCampusProfile(c, number, profile.imported);
        c.profileAccount = profile.imported;
        return profile.imported;
      }
      if (profileAccount && number)
        await this.matchCampusProfile(c, number, profileAccount);
      try {
        subject = campusStudent(roster);
      } catch (error) {
        if (
          !c.account &&
          profileAccount &&
          error instanceof Error &&
          error.message === "campusIdentityUnsupported"
        )
          return profileAccount;
        throw error;
      }
    } else subject = canvasStudent(roster);
    const account = (
      await hash(this.portalURL(c.portal).origin + "\0" + subject)
    ).replace(/[^a-zA-Z0-9]/g, "");
    if (c.account && c.account !== account)
      throw new ApiError(409, "portalAccountChanged");
    c.subject = subject;
    if (observe)
      this.event(c, "httpSuccess", { stage: "profile", httpStatus: 200 });
    if (c.keepConnected && !c.maintenancePaused)
      c.nextMaintenance = Date.now() + this.maintenanceInterval;
    return account;
  }
  private async fetch(c: PortalConnection) {
    if (!c.jar) throw new ApiError(401, "portalSignInRequired");
    const jar = CookieJar.deserializeSync(c.jar);
    const profileBound =
      this.kind === "campus" && !!c.profileAccount && !!c.account;
    if (profileBound) this.diagnostics(c).profileChecks++;
    let identityVerified = false;
    try {
      if (profileBound) await this.verifyCampusProfile(c, jar);
      const account = profileBound ? c.account! : await this.verify(c, jar);
      identityVerified = true;
      if (this.compatibility) this.compatibility.phase = "courses";
      const summary = await this.read(c, this.summaryPath, jar);
      const choices = this.choices(summary),
        details: Record<string, unknown> = {};
      if (profileBound)
        this.event(c, "httpSuccess", { stage: "courses", httpStatus: 200 });
      this.diagnostics(c).courseCount = choices.length;
      this.diagnostics(c).lastCourseReadAt = Date.now();
      this.event(c, "coursesRead", { stage: "courses", httpStatus: 200 });
      if (
        !c.maintenancePaused &&
        (this.kind === "campus" || !c.keepConnected)
      ) {
        if (this.kind === "campus") c.maintenanceFailures = 0;
        this.startMaintenance(c);
      }

      return { account, summary, choices, details, jar };
    } finally {
      if (this.kind === "campus" && identityVerified) this.retainJar(c, jar);
    }
  }
  private async verifyCampusProfile(c: PortalConnection, jar: CookieJar) {
    let roster: unknown;
    try {
      roster = await this.read(c, "resources/portal/roster", jar);
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.code === "campusIdentityUnsupported"
      )
        return;
      throw error;
    }
    const number = campusRosterNumber(roster);
    if (number) {
      await this.matchCampusProfile(c, number, c.profileAccount!);
    }
  }
  private async matchCampusProfile(
    c: PortalConnection,
    number: string,
    expected: string,
  ) {
    if (
      (await campusProfileAccount(this.portalURL(c.portal).origin, number)) !==
      expected
    )
      throw new ApiError(409, "portalAccountChanged");
  }
  async handle(
    action: string,
    b: Record<string, unknown> = {},
    automatic = false,
    reportStatus?: (status: PortalStatus) => void,
    loaded?: PortalStore,
  ) {
    if (!PortalService.supports(action)) throw new ApiError(404, "notFound");
    if (action === "status") return this.status();
    this.requests = 0;
    this.bytes = 0;
    this.trigger = action === "check" ? "manual" : "foreground";
    this.context = { stage: "profile" };
    this.recordedError = undefined;
    let s: PortalStore;
    try {
      s = loaded ?? this.preparedSnapshot ?? (await this.load());
      this.preparedSnapshot = undefined;
    } catch (error) {
      if (action !== "disconnect") throw error;
      await this.storage.delete([
        `portal-${this.kind}`,
        `${this.kind}-diagnostics`,
      ]);
      return { ok: true };
    }
    let c = s.connection;
    const capture =
      this.kind === "carmen" && (action === "finish" || action === "snapshot");
    this.compatibility = capture
      ? {
          result: "waiting",
          phase: action === "finish" ? "signIn" : "profile",
          responses: {},
        }
      : undefined;
    if (action === "progress") {
      if (c?.completed && c.completed.attempt === b.attempt && !c.pending)
        return {
          state: "connected",
          firstConnection: c.completed.firstConnection,
          selected: c.selected,
        };
      const p = c?.pending;
      if (!p?.attempt || p.attempt !== b.attempt || p.expires <= Date.now())
        throw new ApiError(409, "portalSignInExpired");
      if (p.error) {
        if (b.retry !== true) {
          if (typeof p.error === "string") throw new ApiError(502, p.error);
          throw new ApiError(p.error.status, p.error.code, p.error.retryAfter);
        }
        delete p.error;
        await this.save(s);
        await this.arm(Date.now());
      }
      return { state: "waiting" };
    }

    if (action === "maintenance")
      throw new ApiError(409, "portalMaintenanceAutomatic");
    try {
      this.resetBudget(s);
      if (
        c?.pending &&
        !c.closing &&
        c.pending.expires < Date.now() &&
        !["start", "disconnect", "cancel"].includes(action)
      )
        await this.close(s);
      if (action === "disconnect") {
        await this.close(s);
        s = {
          connection: c?.closing
            ? { portal: c.portal, selected: [], closing: c.closing }
            : undefined,
          browserMs: s.browserMs,
          browserDay: s.browserDay,
          renewalMs: s.renewalMs,
          recoveryHistory: s.recoveryHistory,
        };
        return { ok: true };
      }
      if (action === "cancel") {
        if (b.attempt !== undefined && c?.pending?.attempt !== b.attempt)
          return { ok: true };
        await this.close(s);
        return { ok: true };
      }
      if (action === "start") {
        if (this.acquisitionPending)
          throw new ApiError(503, "browserUnavailable");
        if (c?.closing) {
          await this.close(s);
          if (c.closing) throw new ApiError(503, "browserUnavailable");
        }
        const requested = b.portal ?? c?.portal;
        const portal =
          this.kind === "campus" &&
          (requested === undefined || requested === campusLogin)
            ? campusLogin
            : this.portalURL(requested ?? "https://osu.instructure.com").href;
        const currentPortal = c?.portal
          ? this.kind === "campus" && c.portal === campusLogin
            ? campusLogin
            : this.portalURL(c.portal).href
          : undefined;
        if (c?.account && currentPortal !== portal)
          throw new ApiError(409, "portalDisconnectFirst");
        if (this.kind === "campus" && c?.account && c.jar) {
          if (c.cooldown && c.cooldown > Date.now())
            throw new ApiError(
              429,
              "portalRateLimited",
              Math.ceil((c.cooldown - Date.now()) / 1000),
            );

          try {
            await this.read(
              c,
              c.profileAccount ? this.summaryPath : "resources/portal/roster",
              CookieJar.deserializeSync(c.jar),
            );
          } catch (error) {
            if (
              !(error instanceof ApiError) ||
              [
                "campusMaintenance",
                "portalUnavailable",
                "portalRateLimited",
                "portalTimeout",
              ].includes(error.code)
            )
              throw error;
          }
        }
        this.context = { stage: "browser" };
        if (c?.pending) await this.close(s);
        if (c?.closing) throw new ApiError(503, "browserUnavailable");
        if (s.browserMs + 240_000 > 540_000)
          throw new ApiError(
            429,
            "portalBrowserBudget",
            browserQuotaRetryAfter(),
          );
        c ??= { portal, selected: [] };
        if (!c.account) c.portal = portal;
        s.connection = c;
        const began = Date.now();
        s.browserMs += 240_000;
        await this.save(s);
        let browser;
        try {
          browser = await this.openBrowser(
            c.state,
            false,
            this.trackAcquisition(portal, began),
          );
        } catch (error) {
          if (error instanceof PortalBrowserError && error.sessionID)
            c.closing = { id: error.sessionID, started: began, attempts: 0 };
          else if (!(
            error instanceof PortalBrowserError && error.acquisitionPending
          ))
            this.recordBrowserTime(s, began, false, false);
          throw error;
        }
        c.pending = {
          id: browser.id,
          attempt: random(),
          started: began,
          expires: began + 240_000,
        };
        try {
          await this.save(s);
        } catch (error) {
          await this.close(s, browser);
          throw error;
        }
        try {
          await this.storage.delete(`portal-${this.kind}-entry`);
          const destination = c.account && c.entry ? c.entry : portal;
          const [, url] = await Promise.all([
            browser.navigate(destination, "commit"),
            browser.live(),
          ]);
          await this.arm(Math.min(c.pending.expires, Date.now() + 1000));
          return {
            url,
            expires: c.pending.expires,
            attempt: c.pending.attempt,
          };
        } catch (error) {
          await this.close(s, browser);
          if (error instanceof ApiError && error.code === "portalUnavailable") {
            this.context.httpStatus = error.status;
            throw error;
          }
          throw new ApiError(502, "browserUnavailable");
        }
      }
      if (!c) throw new ApiError(409, "portalConnectRequired");
      if (action === "finish" && c.closing) {
        if (c.completed && c.pending?.attempt === c.completed.attempt)
          return {
            state: "connected",
            firstConnection: c.completed.firstConnection,
            selected: c.selected,
          };
        throw new ApiError(503, "browserUnavailable");
      }
      if (action === "finish" && this.kind === "carmen") {
        if (!c.pending) {
          if (c.completed)
            return {
              state: "connected",
              firstConnection: c.completed.firstConnection,
            };
          throw new ApiError(409, "portalSignInExpired");
        }
        const pending = c.pending,
          firstConnection = !c.account;
        if (automatic && this.binding) {
          const targets = await this.captureBrowser(c, () =>
            boundedBrowser(
              this.binding!.devtools.listTargets(pending.id),
              5000,
            ),
          );
          if (
            !targets.some((t) => {
              if (t.type !== "page") return false;
              try {
                const url = new URL(t.url);
                return (
                  url.origin === "https://osu.instructure.com" &&
                  !/^\/(login|saml2)(\/|$)/i.test(url.pathname)
                );
              } catch {
                return false;
              }
            })
          )
            return { state: "waiting" };
        }
        const browser = await this.captureBrowser(c, () =>
          this.browser(undefined, pending.id),
        );
        try {
          if (automatic && !this.binding && !(await browser.studentPortal?.()))
            return { state: "waiting" };
          const state = await this.captureBrowser(c, () => browser.state());
          const portal = c.portal;
          const candidate = { ...c, portal };
          candidate.diagnostics = this.diagnostics(c);
          const jar = browserJar(state, this.portalURL(portal).origin),
            account = await this.verify(candidate, jar);
          if (this.compatibility) this.compatibility.phase = "courses";
          this.choices(await this.read(candidate, this.summaryPath, jar));
          const retained = this.retainState(state, portal);
          Object.assign(c, candidate);
          c.portal = portal;
          c.state = retained;
          c.account = account;
          this.retainJar(c, jar);
          c.needsReconnect = false;
          c.lastVerified = Date.now();
          c.maintenanceFailures = 0;
          this.startMaintenance(c);
          c.entry = c.portal;
          delete c.recoveryBlocked;
          delete c.maintenancePaused;
          this.event(c, "connected");
          c.completed = { attempt: pending.attempt!, firstConnection };
          await this.close(s);
          if (this.compatibility) this.compatibility.result = "ok";
          return {
            state: "connected",
            firstConnection,
            selected: c.selected,
          };
        } catch (error) {
          if (
            automatic &&
            error instanceof ApiError &&
            error.code === "portalSignInRequired"
          )
            return { state: "waiting" };
          throw error;
        } finally {
          if (c.pending && !c.closing && browser.detach)
            await this.captureBrowser(c, () =>
              boundedBrowser(browser.detach!(), 3000),
            ).catch(() => {});
        }
      }
      if (action === "finish") {
        const p = c.pending;
        if (!p) {
          if (c.completed)
            return {
              state: "connected",
              firstConnection: c.completed.firstConnection,
              selected: c.selected,
            };
          throw new ApiError(409, "portalSignInExpired");
        }
        const discovered = await this.storage.get<{
          portal: string;
          sessionID: string;
        }>("portal-campus-discovered");
        const observed =
          discovered?.sessionID === p.id ? discovered.portal : undefined;
        let home: string | undefined;
        if (automatic && this.binding) {
          const targets = await this.captureBrowser(c, () =>
            boundedBrowser(this.binding!.devtools.listTargets(p.id), 5000),
          );
          const observedEntry = [...targets]
            .reverse()
            .filter((t) => t.type === "page")
            .map((t) => campusEntryURL(t.url))
            .find(Boolean);
          if (observedEntry)
            await this.storage
              .put("portal-campus-entry", observedEntry)
              .catch(() => {});
          home = [...targets]
            .reverse()
            .filter((t) => t.type === "page")
            .map((t) => {
              const modern = campusHome(t.url);
              if (modern) return modern;
              const legacy = campusCaptureHome(t.url);
              if (legacy && (legacy === c!.portal || legacy === observed))
                return legacy;
            })
            .find(Boolean);
          if (!home) return { state: "waiting" };
        }
        const browser = await this.captureBrowser(c, () =>
          this.browser(undefined, p.id),
        );
        let profileAccount: string | undefined;
        try {
          const found =
            home ??
            (await browser.studentPortal?.()) ??
            observed ??
            (c.portal !== campusLogin ? c.portal : undefined);
          if (!found || (automatic && !campusCaptureHome(found))) {
            if (automatic) return { state: "waiting" };
            throw new ApiError(409, "portalChooseStudent");
          }
          const portal = campusURL(found).href;
          const origin = campusURL(portal).origin;
          if (c.account && campusURL(c.portal).origin !== origin)
            throw new ApiError(409, "portalDisconnectFirst");
          const session = await this.captureBrowser(c, () =>
            captureCampusSession(browser, origin),
          );
          const { state } = session;
          profileAccount = session.profileAccount;
          const jar = browserJar(state, origin);
          const candidate = { ...c, portal };
          let account: string;
          if (c.profileAccount) {
            if (!profileAccount) {
              if (automatic) return { state: "waiting" };
              throw new ApiError(502, "campusIdentityUnsupported");
            }
            if (profileAccount !== c.profileAccount)
              throw new ApiError(409, "portalAccountChanged");
            await this.verifyCampusProfile(candidate, jar);
            account = c.account!;
          } else {
            try {
              account = await this.verify(
                candidate,
                jar,
                true,
                profileAccount ? { captured: profileAccount } : undefined,
              );
            } catch (error) {
              const noRosterIdentity =
                error instanceof Error &&
                error.message === "campusIdentityUnsupported";
              if (
                automatic &&
                !c.account &&
                noRosterIdentity &&
                !profileAccount
              )
                return { state: "waiting" };
              throw error;
            }
          }
          const gradeJar = profileAccount ? browserJar(state, origin) : jar;
          const courses = campusChoices(
            await this.read(candidate, this.summaryPath, gradeJar),
          );
          const retained = this.retainState(state, portal);
          const entry =
            (await this.storage.get<string>("portal-campus-entry")) ??
            (await browser.ssoEntry?.(origin).catch(() => undefined));
          if (entry && new URL(entry).origin === origin) c.entry = entry;
          const firstConnection = !c.account;
          c.portal = portal;
          c.state = retained;
          c.account = account;
          if (account === profileAccount) c.profileAccount = profileAccount;
          this.retainJar(c, gradeJar);
          c.needsReconnect = false;
          c.lastVerified = Date.now();
          c.maintenanceFailures = 0;
          delete c.maintenancePaused;
          delete c.renewalAfter;
          delete c.recoveryExhausted;
          delete c.recoveryTransientFailures;
          delete c.recoveryBlocked;
          this.startMaintenance(c);
          this.event(c, "connected", {
            trigger: "manual",
            stage: "profile",
          });
          if (p.attempt) c.completed = { attempt: p.attempt, firstConnection };

          await this.save(s);
          await this.close(s);
          return {
            state: "connected",
            firstConnection,
            courses,
            selected: c.selected,
          };
        } catch (error) {
          if (
            error instanceof ApiError &&
            error.code === "portalSignInRequired"
          ) {
            if (automatic && !profileAccount) return { state: "waiting" };
            const wrapped = new ApiError(401, "portalSessionUnverified");
            this.failureContexts.set(wrapped, this.failureContext(error));
            throw wrapped;
          }
          if (error instanceof ApiError && error.code === "portalUnavailable") {
            const wrapped = new ApiError(502, "portalVerificationUnavailable");
            this.failureContexts.set(wrapped, this.failureContext(error));
            throw wrapped;
          }
          throw error;
        } finally {
          if (c.pending && !c.closing && browser.detach)
            await this.captureBrowser(c, () =>
              boundedBrowser(browser.detach!(), 3000),
            ).catch(() => {});
        }
      }
      if (!c.account) throw new ApiError(409, "portalConnectRequired");
      if (c.cooldown && c.cooldown > Date.now())
        throw new ApiError(
          429,
          "portalRateLimited",
          Math.ceil((c.cooldown - Date.now()) / 1000),
        );
      let fresh;
      try {
        fresh = await this.fetch(c);
        c.needsReconnect = false;
        delete c.recoveryExhausted;
        delete c.recoveryTransientFailures;
      } catch (error) {
        if (
          !(error instanceof ApiError) ||
          error.code !== "portalSignInRequired"
        )
          throw error;
        c.needsReconnect = true;
        this.failure(c, error);
        if (
          this.kind === "campus" ||
          (await this.recover(s, c)) !== "recovered"
        )
          throw error;
        fresh = await this.fetch(c);
      }
      if (this.kind === "carmen" && action !== "snapshot")
        this.retainJar(c, fresh.jar);
      if (action === "check")
        return { ok: true, courseCount: fresh.choices.length };
      if (action === "courses")
        return { courses: fresh.choices, selected: c.selected };
      if (action === "select") {
        if (
          !Array.isArray(b.selected) ||
          b.selected.length > 20 ||
          b.selected.some(
            (x) =>
              typeof x !== "string" || !fresh.choices.some((y) => y.id === x),
          ) ||
          new Set(b.selected).size !== b.selected.length
        )
          throw new ApiError(400, "invalidRequest");
        c.selected = b.selected as string[];
        return { ok: true };
      }
      if (action === "snapshot") {
        if (this.compatibility) this.compatibility.phase = "details";
        if (this.kind === "carmen") c.selected = fresh.choices.map((x) => x.id);
        const live = fresh.choices.filter((x) => c!.selected.includes(x.id));
        if (live.length > 20) throw new ApiError(400, "portalTooManyCourses");

        try {
          let cursor = 0;
          let failure: { error: unknown } | undefined;
          const shouldStop = () => !!failure;
          const fail = (error: unknown) => {
            const limited =
              error instanceof ApiError && error.code === "portalRateLimited";
            const previous = failure?.error;
            if (
              !failure ||
              (limited &&
                (!(previous instanceof ApiError) ||
                  previous.code !== "portalRateLimited" ||
                  (error.retryAfter ?? 60) > (previous.retryAfter ?? 60)))
            )
              failure = { error };
          };
          const run = async () => {
            while (!failure && cursor < live.length) {
              const x = live[cursor++];
              try {
                if (this.kind === "carmen") {
                  fresh.details[x.id + ":groups"] = await this.read(
                    c!,
                    `/api/v1/courses/${x.id}/assignment_groups?include[]=assignments&include[]=submission&per_page=100`,
                    fresh.jar,
                    shouldStop,
                  );
                  if (shouldStop()) return;
                  fresh.details[x.id + ":enrollments"] = await this.read(
                    c!,
                    `/api/v1/courses/${x.id}/enrollments?user_id=${c!.subject}&type[]=StudentEnrollment&per_page=100`,
                    fresh.jar,
                    shouldStop,
                  );
                  continue;
                }
                fresh.details[x.section] = await this.read(
                  c!,
                  "resources/portal/grades/detail/" + x.section,
                  fresh.jar,
                  shouldStop,
                );
              } catch (error) {
                fail(error);
              }
            }
          };
          await Promise.all(
            Array.from({ length: Math.min(3, live.length) }, run),
          );
          if (failure) throw failure.error;
          if (live.length)
            this.context = { stage: "assignments", httpStatus: 200 };
        } finally {
          if (this.kind === "campus") this.retainJar(c, fresh.jar);
        }
        if (this.compatibility) this.compatibility.phase = "normalize";
        const fetched = Date.now();
        const courses =
          this.kind === "carmen"
            ? parseCanvas(
                fresh.summary,
                fresh.details,
                fresh.account,
                c.subject!,
                fetched,
              )
            : parseCampus(
                fresh.summary,
                fresh.details,
                c.selected,
                fresh.account,
                fetched,
              );
        c.lastVerified = fetched;
        c.needsReconnect = false;
        if (this.kind === "carmen") this.retainJar(c, fresh.jar);
        if (this.compatibility) this.compatibility.result = "ok";
        return { account: fresh.account, courses, fetched };
      }
      throw new ApiError(404, "notFound");
    } catch (error) {
      if (this.compatibility) {
        this.compatibility.result = "failed";
        const code = error instanceof Error ? error.message : "";
        this.compatibility.error = carmenFailure(
          code === "malformedCampus" ? "malformedCanvas" : code,
        ).code;
      }
      if (c) this.failure(c, error);
      if (error instanceof ApiError && error.code === "portalRateLimited" && c)
        c.cooldown = Math.max(
          c.cooldown ?? 0,
          Date.now() + (error.retryAfter ?? 60) * 1000,
        );
      if (error instanceof ApiError) {
        if (
          c &&
          [
            "portalSignInRequired",
            "portalAccountChanged",
            "portalMultipleStudents",
          ].includes(error.code)
        ) {
          const queued =
            this.kind === "campus" &&
            error.code === "portalSignInRequired" &&
            this.recoveryTarget(c);
          c.needsReconnect = !queued;
          if (queued) c.nextMaintenance = Date.now();
          else delete c.nextMaintenance;
        }
        if (this.kind === "carmen" && error.code === "malformedCampus")
          throw new ApiError(502, "malformedCanvas");
        throw error;
      }
      if (
        error instanceof Error &&
        [
          "campusIdentityUnsupported",
          "malformedCampus",
          "malformedCanvas",
          "malformed",
        ].includes(error.message)
      )
        throw new ApiError(502, error.message);
      throw new ApiError(502, "portalUnavailable");
    } finally {
      if (
        c &&
        this.compatibility &&
        Object.keys(this.compatibility.responses).length
      ) {
        const report = (c.compatibilityReport ??= { schema: 1 });
        if (action === "finish") {
          report.signIn = this.compatibility;
          if (this.compatibility.result === "ok") delete report.sync;
        } else report.sync = this.compatibility;
      }
      this.compatibility = undefined;
      await this.save(s);
      await this.finalizeLateAcquisition();
      reportStatus?.(this.connectionStatus(s.connection));
    }
  }
  async checkImportConflict(input: unknown): Promise<void> {
    if (!input || typeof input !== "object" || Array.isArray(input)) return;
    const raw = input as Record<string, unknown>;
    const s = await this.load();
    if (this.acquisitionPending || s.connection?.pending || s.connection?.closing)
      throw new ApiError(409, "portalSignInInProgress");
    if (
      s.connection?.account &&
      typeof raw.account === "string" &&
      raw.account &&
      raw.account !== s.connection.account
    )
      throw new ApiError(409, "disconnectBeforeSwitchingAccounts");
  }
  async importBackup(input: unknown): Promise<{
    status: "connected" | "needsReconnect";
    selectedCount: number;
    keptExisting?: boolean;
  }> {
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new ApiError(400, "invalidBackupFile");
    const raw = input as Record<string, unknown>;
    const portalUrl = this.portalURL(raw.portal);
    const portal = portalUrl.href;
    const rawSelected = Array.isArray(raw.selected) ? raw.selected : [];
    const selected = [
      ...new Set(
        rawSelected.filter(
          (id): id is string =>
            typeof id === "string" && id.trim().length > 0 && id.length <= 128,
        ),
      ),
    ].slice(0, 20);
    const parsedEntry =
      this.kind === "campus" && typeof raw.entry === "string"
        ? campusEntryURL(raw.entry)
        : undefined;
    const entry =
      this.kind === "carmen"
        ? portal
        : parsedEntry && new URL(parsedEntry).origin === portalUrl.origin
          ? parsedEntry
          : undefined;
    const rawState =
      raw.state &&
      typeof raw.state === "object" &&
      !Array.isArray(raw.state) &&
      Array.isArray((raw.state as BrowserState).cookies)
        ? (raw.state as BrowserState)
        : undefined;
    const retainedState = rawState
      ? this.retainState(rawState, portal)
      : undefined;
    let jar = raw.jar == null ? undefined : importedJar(raw.jar, portalUrl);
    if (!jar && retainedState) {
      try {
        jar = browserJar(retainedState, portalUrl.origin);
      } catch {}
    }
    const s = await this.load();
    if (this.acquisitionPending || s.connection?.pending || s.connection?.closing)
      throw new ApiError(409, "portalSignInInProgress");
    const existingAccount = s.connection?.account;
    const hadActive = Boolean(existingAccount && !s.connection?.needsReconnect);
    if (
      existingAccount &&
      typeof raw.account === "string" &&
      raw.account &&
      raw.account !== existingAccount
    )
      throw new ApiError(409, "disconnectBeforeSwitchingAccounts");
    if (
      hadActive &&
      typeof raw.account === "string" &&
      raw.account === existingAccount
    ) {
      return {
        status: "connected",
        selectedCount: s.connection!.selected.length,
        keptExisting: true,
      };
    }
    const fallback = {
      portal,
      selected,
      ...(entry ? { entry } : {}),
      needsReconnect: true,
    };
    const profile =
      this.kind === "campus" &&
      typeof raw.profileAccount === "string" &&
      raw.profileAccount.length <= 128
        ? raw.profileAccount
        : undefined;
    if (jar) {
      const candidate: PortalConnection = { ...fallback, state: retainedState };
      this.requests = 0;
      this.bytes = 0;
      this.trigger = "foreground";
      this.context = { stage: "profile" };
      try {
        const account = await this.verify(
          candidate,
          jar,
          false,
          profile ? { imported: profile } : undefined,
        );
        if (raw.account && account !== raw.account)
          throw new ApiError(409, "portalAccountChanged");
        if (existingAccount && account !== existingAccount)
          throw new ApiError(409, "disconnectBeforeSwitchingAccounts");
        candidate.account = account;
        candidate.needsReconnect = false;
        candidate.lastVerified = Date.now();
        this.retainJar(candidate, jar);
        this.startMaintenance(candidate);
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.code === "disconnectBeforeSwitchingAccounts"
        )
          throw error;
        candidate.needsReconnect = true;
      }
      if (!candidate.needsReconnect) {
        s.connection = candidate;
        await this.save(s);
        return { status: "connected", selectedCount: selected.length };
      }
    }
    if (!existingAccount) {
      s.connection = fallback;
      await this.save(s);
    }
    return {
      status: "needsReconnect",
      selectedCount: s.connection!.selected.length,
      ...(hadActive ? { keptExisting: true } : {}),
    };
  }
}
