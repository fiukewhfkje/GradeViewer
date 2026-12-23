import { compareVersions, releaseVersion } from "./release";
export interface Installation {
  version: string;
  automation: "installed" | "missing";
  channel?: "stable" | "preview";
}
export interface OfficialRelease {
  version: string;
  publishedAt?: string;
}
export interface UpdateDispatchInfo {
  configured: boolean;
  workflowUrl?: string;
  github?: { repository: string; installUrl: string; connected: boolean };
}
export type GitHubUpdateAuthorization =
  | { state: "pending"; code: string; expires: number; interval: number }
  | { state: "connected" | "expired" | "denied" | "repositoryRequired" | "wrongAccount" };
export interface UpdateDispatchResult {
  status:
    | "dispatched"
    | "alreadyRunning"
    | "unauthorized"
    | "unavailable"
    | "notConfigured"
    | "officialRepo"
    | "upToDate";
  version?: string;
  workflowUrl?: string;
}
export interface UpdateWorkflowStatus {
  state: "running" | "succeeded" | "failed" | "idle" | "unavailable";
  updatedAt?: string;
}
export type UpdateProgressPhase =
  | "starting"
  | "running"
  | "deploying"
  | "failed"
  | "timeout";

export function updatingProgressMessage(
  version: string,
  phase: UpdateProgressPhase,
): string {
  switch (phase) {
    case "starting":
      return `Starting update to ${version}…`;
    case "running":
      return `Updating to ${version}…`;
    case "deploying":
      return `Deploying ${version}…`;
    case "failed":
      return "Update couldn’t finish. Try Check again; your saved data is retained.";
    case "timeout":
      return `Update ${version} is taking longer than expected. Check again in a minute.`;
  }
}

export function updateDispatchMessage(
  officialVersion: string,
  result: UpdateDispatchResult,
): string {
  switch (result.status) {
    case "dispatched":
      return `Update requested for ${officialVersion}.`;
    case "alreadyRunning":
      return `An update for ${officialVersion} is already running or was recently requested.`;
    case "unauthorized":
      return `Update ${officialVersion} is available. Check your GitHub token’s Actions permissions to request it now.`;
    case "unavailable":
      return `The update workflow is unavailable right now. Try again later or check GitHub Actions.`;
    case "notConfigured":
      return `Update ${officialVersion} is available. Your copy checks automatically at midnight Eastern.`;
    case "officialRepo":
      return `Update ${officialVersion} is available. In-app workflow requests are available for personal copies.`;
    case "upToDate":
      return "You’re up to date.";
  }
}
const releasePath = (installation?: Installation) =>
  installation?.channel === "preview"
    ? "releases/latest?channel=preview"
    : "releases/latest";
export async function readOfficialRelease(
  cached: Installation | undefined,
  deployment: Promise<Installation>,
  read: (path: string) => Promise<OfficialRelease>,
) {
  const requested = releasePath(cached);
  const [official, fresh] = await Promise.allSettled([
    read(requested),
    deployment,
  ]);
  if (fresh.status === "fulfilled") {
    const confirmed = releasePath(fresh.value);
    if (confirmed !== requested) return read(confirmed);
  }
  if (official.status === "rejected") throw official.reason;
  return official.value;
}
export function updateMessage(
  current: string,
  deployed: Installation,
  official: OfficialRelease | undefined,
  ready: boolean,
  now = Date.now(),
) {
  if (![current, deployed.version].every((v) => releaseVersion.test(v)))
    throw new Error("Invalid update information.");
  if (ready)
    return "Update ready. Save any open changes, then choose Update now.";
  const setup =
    deployed.automation === "missing"
      ? " Automatic updates need a one-time setup repair. See the setup guide."
      : "";
  if (deployed.version !== current)
    return (
      "Your website has changed, but the app update could not finish caching. Retry when online." +
      setup
    );
  if (!official || !releaseVersion.test(official.version))
    throw new Error("Invalid official release information.");
  if (compareVersions(official.version, current) > 0) {
    const age = official.publishedAt
      ? now - Date.parse(official.publishedAt)
      : 0;
    if (age > 48 * 3600000)
      return (
        `Update stalled: ${official.version} has not reached your website. Automatic updates may be paused or the Cloudflare build may have failed. Your saved data is retained.` +
        setup
      );
    return (
      `Update available: ${official.version}.` +
      (setup ||
        " Your copy checks automatically at midnight Eastern; deployment can take a little longer.")
    );
  }
  return "You’re up to date." + setup;
}
export async function readInstallation(
  signal?: AbortSignal,
): Promise<Installation> {
  const timeout = AbortSignal.timeout(10_000);
  const response = await fetch("/installation.json", {
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new Error("Deployment information unavailable.");
  const value = (await response.json()) as Installation;
  if (
    !value ||
    typeof value.version !== "string" ||
    !releaseVersion.test(value.version) ||
    (value.channel !== undefined &&
      value.channel !== "stable" &&
      value.channel !== "preview") ||
    !["installed", "missing"].includes(value.automation)
  )
    throw new Error("Deployment information unavailable.");
  return value;
}
export async function activateAppUpdate(
  worker: ServiceWorker,
  reload: () => void,
  container = typeof navigator !== "undefined"
    ? navigator.serviceWorker
    : undefined,
  canReload?: () => boolean,
) {
  if (worker.state !== "activated")
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        worker.removeEventListener("statechange", changed);
        error ? reject(error) : resolve();
      };
      const changed = () => {
        if (worker.state === "activated") finish();
        if (worker.state === "redundant")
          finish(new Error("Update activation failed."));
      };
      const timer = setTimeout(
        () => finish(new Error("Update activation timed out.")),
        20000,
      );
      worker.addEventListener("statechange", changed);
      worker.postMessage({ type: "ACTIVATE" });
      changed();
    });

  if (container && container.controller !== worker)
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        container.removeEventListener("controllerchange", changed);
        error ? reject(error) : resolve();
      };
      const changed = () => {
        if (container.controller === worker) finish();
      };
      const timer = setTimeout(
        () => finish(new Error("Update takeover timed out.")),
        20000,
      );
      container.addEventListener("controllerchange", changed);
      changed();
    });
  if (canReload && !canReload())
    throw new Error("Update activation postponed.");
  reload();
}

export async function isNewAppShell(
  worker: ServiceWorker,
  signal?: AbortSignal,
) {
  if (!["installed", "activating", "activated"].includes(worker.state))
    return false;
  const current = pageBuild();
  if (!current) return true;
  const build = await shellBuild(worker, signal);
  return build !== undefined && build !== current;
}

function pageBuild() {
  return document.querySelector<HTMLMetaElement>(
    'meta[name="gradeviewer-build"]',
  )?.content;
}

function shellBuild(worker: ServiceWorker, signal?: AbortSignal) {
  return new Promise<string | undefined>((resolve) => {
    const channel = new MessageChannel();
    const finish = (build?: string) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", aborted);
      channel.port1.close();
      channel.port2.close();
      resolve(build);
    };
    const aborted = () => finish();
    const timer = setTimeout(finish, 3000);
    if (signal?.aborted) return aborted();
    signal?.addEventListener("abort", aborted, { once: true });
    channel.port1.onmessage = (event) =>
      finish(
        typeof event.data?.build === "string" ? event.data.build : undefined,
      );
    try {
      worker.postMessage({ type: "SHELL_INFO" }, [channel.port2]);
    } catch {
      finish();
    }
  });
}

export async function cleanupAppCaches(
  container: ServiceWorkerContainer,
  build = pageBuild(),
) {
  const worker = container.controller;
  if (
    worker &&
    build &&
    (await shellBuild(worker)) === build &&
    container.controller === worker
  )
    worker.postMessage({ type: "CLEANUP_CACHES", build });
}

export async function checkForAppUpdate(
  registration: ServiceWorkerRegistration,
  container = typeof navigator !== "undefined"
    ? navigator.serviceWorker
    : undefined,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (registration.waiting) return registration.waiting;
  await registration.update();
  signal?.throwIfAborted();
  if (registration.waiting) return registration.waiting;
  const worker = registration.installing;
  if (worker)
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
        worker.removeEventListener("statechange", changed);
        error ? reject(error) : resolve();
      };
      const aborted = () => finish(new Error("Update check aborted"));
      const changed = () => {
        if (worker.state === "installed" || worker.state === "activated")
          finish();
        else if (worker.state === "redundant")
          finish(new Error("Update installation failed"));
      };
      const timer = setTimeout(
        () => finish(new Error("Update check timed out")),
        20000,
      );
      worker.addEventListener("statechange", changed);
      signal?.addEventListener("abort", aborted, { once: true });
      changed();
    });
  if (registration.waiting) return registration.waiting;
  const controller = container?.controller;
  if (
    controller &&
    pageBuild() &&
    (await isNewAppShell(controller, signal)) &&
    container?.controller === controller
  )
    return controller;
  return undefined;
}
