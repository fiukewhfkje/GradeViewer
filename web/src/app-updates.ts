const RELOAD_GUARD_KEY = "gradeviewer-hosted:sw-reloaded";
const UPDATE_THROTTLE_MS = 30_000;

export interface UpdateEnvironment {
  build: string;
  serviceWorker: ServiceWorkerContainer;
  document: Document;
  window: Window;
  sessionStorage?: Storage;
  reload: () => void;
  now?: () => number;
}

export function canSafelyReload(doc: Document, isBusy: () => boolean): boolean {
  if (isBusy()) return false;
  if (doc.querySelector("dialog[open], .onboarding-screen, form[data-dirty='true']"))
    return false;
  const active = doc.activeElement;
  if (
    active &&
    (active.tagName === "INPUT" ||
      active.tagName === "TEXTAREA" ||
      active.tagName === "SELECT" ||
      (active as HTMLElement).isContentEditable)
  )
    return false;
  return true;
}

export function createAppUpdater(
  env: UpdateEnvironment,
  isBusy: () => boolean,
) {
  const now = env.now ?? Date.now;
  let registration: ServiceWorkerRegistration | undefined;
  let hadController = Boolean(env.serviceWorker.controller);
  let updateReady = false;
  let lastCheck = 0;
  let disposed = false;

  const cleanupCaches = () => {
    env.serviceWorker.controller?.postMessage({
      type: "CLEANUP_CACHES",
      build: env.build,
    });
  };

  const applyPending = (): boolean => {
    if (disposed || !updateReady) return false;
    if (!canSafelyReload(env.document, isBusy)) return false;
    try {
      if (env.sessionStorage?.getItem(RELOAD_GUARD_KEY) === env.build)
        return false;
      env.sessionStorage?.setItem(RELOAD_GUARD_KEY, env.build);
    } catch {}
    updateReady = false;
    env.reload();
    return true;
  };

  const check = (force = false) => {
    if (disposed || !registration) return;
    const t = now();
    if (!force && t - lastCheck < UPDATE_THROTTLE_MS) return;
    lastCheck = t;
    void registration.update().catch(() => {});
  };

  const onControllerChange = () => {
    cleanupCaches();
    if (!hadController) {
      hadController = true;
      return;
    }
    updateReady = true;
    applyPending();
  };

  const onVisibilityChange = () => {
    if (env.document.visibilityState !== "visible") return;
    if (!applyPending()) check(false);
  };

  const onOnline = () => {
    check(false);
  };

  env.serviceWorker.addEventListener("controllerchange", onControllerChange);
  env.document.addEventListener("visibilitychange", onVisibilityChange);
  env.window.addEventListener("online", onOnline);

  void env.serviceWorker
    .register("/sw.js", { updateViaCache: "none" })
    .then((reg) => {
      if (disposed) return;
      registration = reg;
      lastCheck = now();
      cleanupCaches();
    })
    .catch(() => {});

  return {
    check,
    applyPending,
    isUpdateReady: () => updateReady,
    dispose() {
      disposed = true;
      env.serviceWorker.removeEventListener(
        "controllerchange",
        onControllerChange,
      );
      env.document.removeEventListener("visibilitychange", onVisibilityChange);
      env.window.removeEventListener("online", onOnline);
    },
  };
}

let activeUpdater: ReturnType<typeof createAppUpdater> | undefined;
let busyCheck: () => boolean = () => false;

export function setAppUpdateBusyCheck(fn: () => boolean) {
  busyCheck = fn;
  return () => {
    if (busyCheck === fn) busyCheck = () => false;
  };
}

export function startAppUpdates() {
  const build = document.querySelector<HTMLMetaElement>(
    'meta[name="gradeviewer-build"]',
  )?.content;
  if (!build || !("serviceWorker" in navigator)) return () => {};
  const updater = createAppUpdater(
    {
      build,
      serviceWorker: navigator.serviceWorker,
      document,
      window,
      sessionStorage: (() => {
        try {
          return window.sessionStorage;
        } catch {
          return undefined;
        }
      })(),
      reload: () => location.reload(),
    },
    () => busyCheck(),
  );
  activeUpdater = updater;
  return () => {
    updater.dispose();
    if (activeUpdater === updater) activeUpdater = undefined;
  };
}

export function checkForAppUpdate(force = false) {
  activeUpdater?.check(force);
}

export function applyPendingAppUpdate() {
  return activeUpdater?.applyPending() ?? false;
}
