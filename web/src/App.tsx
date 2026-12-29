import { compactQuery, iosEase, useEdgeSwipeBack, useScrollHeader } from "./iosNavigation";
import {
  ConnectionDisclosure,
  PortalConnection,
  type PortalSignIn,
} from "./PortalConnection";
import {
  AppearanceSettings,
  useAppearance,
} from "./Appearance";
import {
  measureCategoryDisclosure,
  followingRows,
  measureRowMotion,
} from "./useDisclosureMotion";
import { LoadingIndicator, RefreshIcon } from "./LoadingIndicator";
import {
  portalDisconnected,
  validPortalStatus,
} from "./portal-status";
import {
  useCallback,
  useEffect,
  useId,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ChevronRight,
  ChevronLeft,
  User,
  Settings,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Bookmark,
  Copy,
  ExternalLink,
  Download,
  Globe,
  LockKeyhole,
  KeyRound,
  Plus,
  X,
  Layers,
  Calculator,
  RotateCcw,
  ArchiveRestore,
  EyeOff,
  Pencil,
  Trash2,
  CircleMinus,
  CirclePlus,
  WifiOff,
} from "lucide-react";
import {
  api,
  isOffline,
  requestFeedback,
  RequestError,
  type RequestFeedback,
  type Status,
} from "./api";
import * as repository from "./repository";
import type { RefreshRetry } from "./refresh-retry";
import {
  beginRefresh,
  type RefreshScope,
  type RefreshStart,
} from "./refresh-start";
import {
  type Course,
  type Assignment,
  type Category,
  type SavedState,
  type Scenario,
  emptyState,
  emptyScenario,
  sameCourseScope,
  percentText,
  pointsText,
  recent,
  hasTitle,
  graded,
  isSchoology,
  hasSavedGrades,
  updateAge,
} from "./core/model";
import {
  visibleCourses,
  overall,
  assignmentPeriods,
  descriptor,
  exams,
  estimateQuarter,
  latestGradeUpdate,
  physicalKey,
} from "./core/periods";
import {
  schoologyHidden,
  workspaceCourses as selectWorkspaceCourses,
  parseVisibility,
} from "./core/visibility";
import {
  configuredCategoryWeights,
  projectCourse,
  scenarioPeriods,
} from "./core/calculator";
import { AssignmentScore } from "./AssignmentScore";
import { GpaSummary, type GpaEdit } from "./GpaSummary";
import { version } from "../package.json";
import { compareVersions } from "./release";
import {
  checkForAppUpdate,
  cleanupAppCaches,
  readOfficialRelease,
  isNewAppShell,
  readInstallation,
  updateMessage as describeUpdate,
  updateDispatchMessage,
  updatingProgressMessage,
  type Installation,
  type OfficialRelease,
  type UpdateDispatchInfo,
  type UpdateDispatchResult,
  type UpdateWorkflowStatus,
} from "./updates";
import { GradeGraph } from "./GradeGraph";
import { GitHubUpdateDialog } from "./GitHubUpdateDialog";
import { synchronizeVisibility } from "./course-visibility";
import { PullRefresh } from "./PullRefresh";
import {
  Grade,
  Menu,
  PeriodPills,
  QuarterSummary,
  SummaryGrade,
  measureFeedbackExit,
  useMenuDismissal,
} from "./GradePrimitives";
import { ScoreDialog, Dialog, type Modal, type ScenarioEdit } from "./Dialogs";
import { FinalCalculator } from "./FinalCalculator";
import { ChoosePassword, Connection, PasswordChange, ResetAppData, Unlock } from "./SettingsAuth";
import { SetupGuide } from "./SetupGuide";
import { SetupCourses } from "./SetupCourses";
import { MigrationExport } from "./MigrationExport";
import { HOSTED_APP_URL, MIGRATION_BANNER_DISMISSED_KEY } from "./core/migration";

const setupPreference = "gradeviewer:setup-seen";
type SetupStage = "open" | "carmen" | "courses" | "appearance" | "updates" | "install";
type InstallEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<unknown>;
};
type SchoologyCheck = "verified" | "offline" | "failed" | "reconnect";
type AppFeedback =
  | RequestFeedback
  | { tone: "portal-offline" | "site-unavailable"; message: string };

function schoologyFailure(error: unknown): SchoologyCheck {
  if (isOffline(error)) return "offline";
  return error instanceof RequestError &&
    ["schoologyCredentialsRejected", "reenterSchoologyKeys"].includes(
      error.code,
    )
    ? "reconnect"
    : "failed";
}
function hasProviderData(state: SavedState, provider: "campus" | "carmen") {
  if (provider === "campus" && state.campusSelected !== undefined) return true;
  if (provider === "carmen" && state.carmenGpa !== undefined) return true;
  if (state.courses.some((c) => c.fields.provider === provider)) return true;
  const prefix = provider + ":";
  if (Object.keys(state.scenarios).some((id) => id.startsWith(prefix)))
    return true;
  const token = '"' + prefix;
  return Object.keys(state.gpa?.courses ?? {}).some((key) =>
    key.includes(token),
  );
}
function resetAssignment(s: Scenario, id: string): Scenario {
  const scores = { ...s.scores };
  const possiblePoints = { ...s.possiblePoints };
  delete scores[id];
  delete possiblePoints[id];
  return {
    ...s,
    scores,
    possiblePoints,
    ignored: s.ignored.filter((ignored) => ignored !== id),
  };
}

function UpdatedAge({
  age,
}: {
  age: NonNullable<ReturnType<typeof updateAge>>;
}) {
  const lastSpace = age.text.lastIndexOf(" ");
  const Icon = age.fresh ? CheckCircle2 : Clock;
  return (
    <>
      {age.text.slice(0, lastSpace + 1)}
      <span className="updated-inline">
        {age.text.slice(lastSpace + 1)}
        <Icon size={14} className="updated-icon" aria-hidden="true" />
      </span>
    </>
  );
}

export default function App({
  initial,
}: {
  initial?: repository.WorkspaceData;
} = {}) {
  const initialLocked = !!initial?.receipt?.locked;
  const initialReadable =
    !initialLocked &&
    !!initial &&
    repository.canReadCache(initial.saved, initial.receipt);
  const [state, setState] = useState<SavedState>(() =>
      initialReadable ? initial!.saved : emptyState(),
    ),
    stateRef = useRef(state),
    [status, setStatus] = useState<Status | undefined>(() =>
      initialLocked ? { authenticated: false, connected: false } : undefined,
    ),
    statusRef = useRef<Status | undefined>(status),
    [schoologyCheck, setSchoologyCheck] = useState<{
      account?: string;
      result: SchoologyCheck;
    }>(),
    [tab, setActiveTab] = useState(() => (initialLocked ? "profile" : "grades")),
    [busy, setBusy] = useState(true),
    [fresh, setFresh] = useState(initialReadable),
    [setup, setSetup] = useState<"pending" | "seen" | SetupStage>(() => {
      try {
        const saved = localStorage.getItem(setupPreference);
        if (saved === "1") return "seen";
        if (
          saved === "open" || saved === "carmen" ||
          saved === "courses" || saved === "appearance" ||
          saved === "updates" || saved === "install"
        )
          return saved;
      } catch {}
      return "pending";
    }),
    [cachedUntil, setCachedUntil] = useState<number | undefined>(() =>
      initialReadable ? initial!.cachedUntil : undefined,
    ),
    [error, setError] = useState<AppFeedback>(),
    [compact, setCompact] = useState(() => matchMedia(compactQuery).matches),
    [online, setOnline] = useState(() => navigator.onLine),
    [visibilitySaving, setVisibilitySaving] = useState(false),
    [visibilityError, setVisibilityError] = useState(""),
    [deadline, setDeadline] = useState(0),
    [refreshRetry, setRefreshRetry] = useState<RefreshRetry>(),
    [retryingStatus, setRetryingStatus] = useState(false),
    [selected, setSelectedCourse] = useState<string>(),
    [view, setView] = useState<"detail" | "assignments">("detail"),
    [period, setPeriod] = useState<string>(),
    [modal, setModal] = useState<Modal>(),
    [changingPassword, setChangingPassword] = useState(false),
    [resetOpen, setResetOpen] = useState(false),
    [migrationOpen, setMigrationOpen] = useState(false),
    [migrationDismissed, setMigrationDismissed] = useState(() => {
      try {
        return localStorage.getItem(MIGRATION_BANNER_DISMISSED_KEY) === "1";
      } catch {
        return false;
      }
    }),
    [passwordChanged, setPasswordChanged] = useState(false),
    [openConnections, setOpenConnections] = useState({
      schoology: false,
      campus: false,
      carmen: false,
    }),
    [portalSignIns, setPortalSignIns] = useState<
      Record<"campus" | "carmen", PortalSignIn>
    >({
      campus: { opened: false },
      carmen: { opened: false },
    }),
    [install, setInstall] = useState(false),
    closeInstall = useRef<(immediate?: boolean) => void>(undefined),
    [prompt, setPrompt] = useState<InstallEvent>(),
    [copied, setCopied] = useState(false),
    [siteCopyMessage, setSiteCopyMessage] = useState(""),
    [update, setUpdate] = useState<ServiceWorker>(),
    [checkingUpdate, setCheckingUpdate] = useState(false),
    [switchingLms, setSwitchingLms] = useState(false),
    [updateMessage, setUpdateMessage] = useState(""),
    [updateWorkflowUrl, setUpdateWorkflowUrl] = useState<string>(),
    [githubUpdate, setGitHubUpdate] = useState<{
      github: NonNullable<UpdateDispatchInfo["github"]>;
      workflowUrl?: string;
    }>(),
    [updatingCopy, setUpdatingCopy] = useState<{
      version: string;
      phase: "starting" | "running" | "deploying";
      account?: string;
      startedAt: number;
      dispatchedAfter?: number;
    }>(),
    [installation, setInstallation] = useState<Installation>();
  const [finalOpen, setFinalOpen] = useState(false);
  const [categories, setCategories] = useState(
    () => new Map<string, "open" | "closing">(),
  );
  const categoryPrefix = useId();
  const setSelected = useCallback((id?: string) => {
    setFinalOpen(false);
    setSelectedCourse(id);
  }, []);
  const setTab = useCallback((next: string) => {
    setFinalOpen(false);
    setActiveTab(next);
  }, []);
  const appearance = useAppearance();
  const desktopInstall = matchMedia("(pointer: fine)").matches;
  const flight = useRef<Promise<void> | undefined>(undefined),
    channel = useRef<BroadcastChannel | undefined>(undefined),
    cacheGeneration = useRef(0),
    updateCheckInFlight = useRef<number>(undefined),
    navBar = useRef<HTMLDivElement>(null),
    app = useRef<HTMLDivElement>(null),
    refreshContent = useRef<HTMLDivElement>(null),
    content = useRef<HTMLElement>(null),
    quarterBody = useRef<HTMLDivElement>(null),
    heading = useRef<HTMLHeadingElement>(null),
    desktopRefresh = useRef<HTMLButtonElement>(null),
    desktopRefreshOwner = useRef<HTMLButtonElement | null>(null),
    retryButton = useRef<HTMLButtonElement>(null),
    retryHadFocus = useRef(false),
    courseOpener = useRef<string>(undefined),
    assignmentsOpener = useRef<string>(undefined),
    nextFocus = useRef<string>(undefined),
    gradesScroll = useRef(0),
    detailScroll = useRef(0),
    nextScroll = useRef<number>(undefined),
    pendingCategoryMotion = useRef<(() => void) | undefined>(undefined),
    pendingScenarioMotion = useRef<(() => void) | undefined>(undefined),
    pendingQuarterExit =
      useRef<ReturnType<typeof measureFeedbackExit>>(undefined),
    campusWindow = useRef<Window | null>(null),
    carmenWindow = useRef<Window | null>(null);
  const previousNavigation = useRef<
    | { tab: string; selected?: string; view: string }
    | undefined
  >(undefined);
  const previousPeriod = useRef({ period, selected, view });
  useMenuDismissal(app);
  useEffect(() => {
    const root = document.documentElement;
    const pointerFocus = () => root.toggleAttribute("data-pointer-focus", true);
    const keyboardFocus = (event: KeyboardEvent) => {
      if (!event.altKey && !event.ctrlKey && !event.metaKey)
        root.removeAttribute("data-pointer-focus");
    };
    document.addEventListener("pointerdown", pointerFocus, true);
    document.addEventListener("keydown", keyboardFocus, true);
    return () => {
      document.removeEventListener("pointerdown", pointerFocus, true);
      document.removeEventListener("keydown", keyboardFocus, true);
      root.removeAttribute("data-pointer-focus");
    };
  }, []);
  useLayoutEffect(() => {
    const play = pendingCategoryMotion.current;
    pendingCategoryMotion.current = undefined;
    if (!appearance.reducedMotion) play?.();
  }, [categories, appearance.reducedMotion]);
  useLayoutEffect(() => {
    const play = pendingScenarioMotion.current;
    pendingScenarioMotion.current = undefined;
    pendingQuarterExit.current = undefined;
    if (!appearance.reducedMotion) play?.();
  }, [state, appearance.reducedMotion]);

  function setCategoryOpen(id: string, open: boolean) {
    const panel = document.getElementById(id);
    if (!panel || (!panel.hidden && !panel.inert) === open) return;
    if (!open && panel.contains(document.activeElement))
      panel.previousElementSibling
        ?.querySelector<HTMLElement>(".assignment-group-trigger")
        ?.focus({ preventScroll: true });
    const play = appearance.reducedMotion
      ? undefined
      : measureCategoryDisclosure(panel, open, () => {
          setCategories((previous) => {
            if (previous.get(id) !== "closing") return previous;
            const next = new Map(previous);
            next.delete(id);
            return next;
          });
        });
    pendingCategoryMotion.current = play;
    setCategories((previous) => {
      const next = new Map(previous);
      if (open) next.set(id, "open");
      else if (play) next.set(id, "closing");
      else next.delete(id);
      return next;
    });
  }
  useLayoutEffect(() => {
    statusRef.current = status;
  }, [status]);
  function apply(s: SavedState) {
    stateRef.current = s;
    setState(s);
  }
  function broadcast(message: string) {
    try {
      channel.current?.postMessage(message);
    } catch {}
  }
  async function observeReset(remote: Status) {
    if (!remote.resetId || !(await repository.clear(remote.resetId))) return false;
    closePortalSignIns();
    hideCache(remote);
    apply(emptyState());
    try {
      for (const key of [setupPreference, "theme", "motion", "gradeOrder", "courseDensity", "courseLayout"])
        localStorage.removeItem(key);
    } catch {}
    broadcast("reset");
    location.reload();
    return true;
  }
  async function resetAppData(password: string) {
    let remote: Status;
    try {
      remote = await api<Status>("reset", { password });
      if (!remote.resetId || !remote.needsPassword)
        throw new RequestError("invalidResponse");
    } catch (error) {
      if (error instanceof RequestError) {
        if (error.status === 404 || error.status === 405)
          throw new RequestError("resetRequiresUpdate");
        if (error.status && error.status >= 400 && error.status < 500)
          throw error;
      }
      const confirmed = await api<Status>(
        "status",
        undefined,
        AbortSignal.timeout(5000),
      ).catch(() => undefined);
      if (
        !confirmed?.needsPassword ||
        !confirmed.resetId ||
        confirmed.resetId === status?.resetId
      )
        throw new RequestError("resetUnconfirmed");
      remote = confirmed;
    }
    if (!(await observeReset(remote))) location.reload();
  }
  function closePortalSignIns(provider?: "campus" | "carmen") {
    if (!provider || provider === "campus") {
      campusWindow.current?.close();
      campusWindow.current = null;
    }
    if (!provider || provider === "carmen") {
      carmenWindow.current?.close();
      carmenWindow.current = null;
    }
    setPortalSignIns((previous) =>
      provider
        ? { ...previous, [provider]: { login: undefined, opened: false } }
        : {
            campus: { login: undefined, opened: false },
            carmen: { login: undefined, opened: false },
          },
    );
  }
  async function receiveVisibility(local: SavedState, remote: Status) {
    try {
      const next = await synchronizeVisibility(local, remote);
      setVisibilityError("");
      return next;
    } catch {
      setVisibilityError(
        "Couldn’t sync course visibility. Your saved choices are retained; try refreshing when connected.",
      );
      return local;
    }
  }
  async function restoreCache() {
    const operation = cacheGeneration.current;
    const { saved, receipt, cachedUntil } = await repository.workspace();
    if (operation !== cacheGeneration.current) return;
    if (receipt?.locked) {
      setStatus({ authenticated: false, connected: false });
      setTab("profile");
    } else if (repository.canReadCache(saved, receipt)) {
      apply(saved);
      setCachedUntil(cachedUntil);
      setFresh(true);
    }
  }
  function dismissScoreDialog() {
    setModal(undefined);
  }
  function invalidateRefresh() {
    cacheGeneration.current++;
    flight.current = undefined;
    setBusy(false);
    setCheckingUpdate(false);
    setUpdatingCopy(undefined);
  }
  function hideCache(remote?: Status) {
    invalidateRefresh();
    setError(undefined);
    setUpdateWorkflowUrl(undefined);
    setUpdateMessage("");
    setGitHubUpdate(undefined);
    setSchoologyCheck(undefined);
    setCachedUntil(undefined);
    setFresh(false);
    setRefreshRetry(undefined);
    setVisibilityError("");
    setSelected(undefined);
    setPeriod(undefined);
    setChangingPassword(false);
    dismissScoreDialog();
    setStatus(
      remote?.needsPassword
        ? remote
        : {
            authenticated: false,
            connected: false,
            ...(remote?.sunset ? { sunset: true } : {}),
          },
    );
    setTab("profile");
  }
  async function openAfterUnlock(keyboard: boolean) {
    await repository.unlock();
    invalidateRefresh();
    if (keyboard) nextFocus.current = "#connections-heading";
    try {
      await refresh(undefined, false, "active", false, true);
    } catch (error) {
      if (nextFocus.current === "#connections-heading")
        nextFocus.current = undefined;
      throw error;
    }
  }
  const accessUntil = status?.authenticated ? status.sessionExpires : cachedUntil;
  const accessExpired = accessUntil !== undefined && Date.now() >= accessUntil;
  const cachedUnlocked = cachedUntil !== undefined && !accessExpired;
  const expireCache = useEffectEvent(() => {
    if (accessUntil !== undefined && Date.now() >= accessUntil) hideCache();
  });
  useLayoutEffect(() => {
    if (accessExpired) expireCache();
  }, [accessExpired]);
  useEffect(() => {
    if (accessUntil === undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const remaining = accessUntil - Date.now();
      if (remaining <= 0) expireCache();
      else timer = setTimeout(schedule, Math.min(remaining, 2_147_000_000));
    };
    schedule();
    const onFocus = () => expireCache();
    window.addEventListener("focus", onFocus);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [accessUntil]);
  function normalizeStatus(remote: Status): Status {
    const remoteCampus = remote.portals?.campus;
    const carmen = remote.portals?.carmen;
    return {
      ...remote,
      portals: remote.portals && {
        campus: validPortalStatus(remoteCampus) ? remoteCampus : undefined,
        carmen: validPortalStatus(carmen) ? carmen : undefined,
      },
    };
  }
  async function publishVerified(
    remote: Status,
    generation: number,
    eligible: () => boolean,
    ready?: boolean,
    requireSavedAccount = remote.connected,
  ) {
    if (!remote.authenticated || !eligible()) return false;
    const verified = normalizeStatus(remote);
    const campus = verified.portals?.campus;
    const saved = await repository.confirmAccess(
      remote.account,
      remote.sessionExpires,
      generation,
      eligible,
      requireSavedAccount,
      campus?.selected,
    );
    if (!eligible()) return false;
    if (!saved) {
      hideCache();
      return false;
    }
    const accountMatches = saved.account === remote.account;
    apply(accountMatches ? saved : emptyState());
    setStatus(verified);
    setCachedUntil(undefined);
    if (!remote.connected || !accountMatches) setFresh(false);
    else if (ready !== undefined) setFresh(ready);
    return true;
  }
  async function recordRefreshFailure(
    error: unknown,
    account: string | undefined,
    generation: number,
    eligible: () => boolean,
    automatic: boolean,
  ) {
    if (!account) return;
    let next: RefreshRetry | undefined;
    if (error instanceof RequestError && error.code === "rateLimited") {
      next = await repository.planRetry(
        account,
        error.retryAfter ?? 60,
        generation,
      );
    } else if (automatic) {
      await repository.finishRetry(account, false, generation);
      next = await repository.refreshRetry();
    } else return;
    if (eligible())
      setRefreshRetry(next?.account === account ? next : undefined);
  }
  async function refresh(
    credentials?: { key: string; secret: string },
    manual = false,
    scope: RefreshScope = "active",
    automaticRetry = false,
    verifySession = false,
  ) {
    if (flight.current) return flight.current;
    const queuedAt = Date.now();
    const operation = cacheGeneration.current;
    const current = () => operation === cacheGeneration.current;
    const onlineAndVisible = () =>
      current() && document.visibilityState === "visible" && navigator.onLine;
    const verification = verifySession
      ? repository.generation().then(async (generation) => ({
          generation,
          status: await api<Status>("status"),
        }))
      : undefined;
    void verification?.catch(() => {});
    let task: Promise<void>;
    const run = async () => {
      if (!current() || (automaticRetry && !onlineAndVisible())) return;
      let account: string | undefined;
      let storageGeneration: number | undefined;
      let retryClaimed = false;
      let statusChecked = false;
      desktopRefreshOwner.current =
        document.activeElement === desktopRefresh.current
          ? desktopRefresh.current
          : null;
      setBusy(true);
      try {
        const before = await repository.refreshContext();
        const recovered = before.pending;
        let { saved: latest } = before;
        const { generation, receipt } = before;
        storageGeneration = generation;
        if (!current()) return;
        if (
          automaticRetry &&
          (!onlineAndVisible() ||
            !receipt?.account ||
            receipt.locked ||
            receipt.account !== latest.account ||
            (receipt.expires ?? 0) <= Date.now() ||
            latest.primaryLms === "carmen")
        )
          return;
        if (automaticRetry) account = latest.account;

        const mayCoalesce =
          !manual &&
          latest.courses.length > 0 &&
          latest.courses.every((c) => c.fetched >= queuedAt);
        const primaryLms = latest.primaryLms ?? stateRef.current.primaryLms;
        const target = credentials
          ? "schoology"
          : scope === "active"
            ? primaryLms === "carmen"
              ? "carmen"
              : "schoology"
            : scope;
        const portalOnly = target === "campus" || target === "carmen";
        const pendingRetry =
          !credentials && !manual && !portalOnly
            ? before.refreshRetry
            : undefined;
        const waitingRetry =
          pendingRetry?.account === latest.account &&
          pendingRetry?.phase === "waiting"
            ? pendingRetry
            : undefined;
        const dueRetry = !!waitingRetry && waitingRetry.due <= Date.now();
        const claimSchoology = automaticRetry || dueRetry;
        let deferSchoology = !!waitingRetry && !dueRetry;
        const hasSavedMetadata =
          !!before.metadataSummary &&
          Object.keys(before.metadataSummary).length > 0;
        const metadataPromise =
          !portalOnly && !credentials && hasSavedMetadata
            ? repository.loadMetadata().catch(() => undefined)
            : Promise.resolve(undefined);
        const snapshotModulePromise = !portalOnly
          ? import("./refresh")
          : undefined;
        void snapshotModulePromise?.catch(() => {});
        const verified = await verification;
        if (!current() || (verified && verified.generation !== generation))
          return;
        const startup: RefreshStart =
          verified ??
          (credentials ||
          claimSchoology ||
          deferSchoology ||
          receipt?.locked ||
          mayCoalesce ||
          recovered ||
          statusRef.current?.sunset
            ? { status: await api<Status>("status") }
            : await beginRefresh(
                { ...latest, primaryLms },
                manual,
                scope,
                generation,
                before.metadataSummary,
              ));
        const s = startup.status;
        statusChecked = true;
        if (!current() || await observeReset(s)) return;
        const checked = await repository.refreshContext();
        if (
          !current() ||
          checked.generation !== generation ||
          !s.authenticated ||
          checked.receipt?.locked ||
          (checked.receipt?.account && checked.receipt.account !== s.account)
        ) {
          if (startup.schoology?.ok)
            void api("scan/cancel", {
              scan: startup.schoology.value.scan,
            }).catch(() => {});
          if (!current() || checked.generation !== generation) return;
          if (
            checked.receipt?.locked ||
            (await repository.revokeAccess(receipt, generation, current))
          ) {
            if (current()) hideCache(s);
          }
          return;
        }
        account = s.account;
        latest = checked.saved;
        if (latest.account && latest.account !== s.account) {
          setCachedUntil(undefined);
          setFresh(false);
          setSelected(undefined);
          setPeriod(undefined);
          dismissScoreDialog();
        }
        const retry = checked.refreshRetry;
        if (!current()) return;
        setRefreshRetry(retry?.account === s.account ? retry : undefined);
        if (s.sunset) {
          if (
            await publishVerified(
              s,
              generation,
              current,
              s.connected &&
                latest.account === s.account &&
                hasSavedGrades(latest),
            )
          ) {
            setError(undefined);
          }
          return;
        }
        if (claimSchoology) {
          if (
            !onlineAndVisible() ||
            !s.account ||
            !s.schoologyConnected ||
            retry?.account !== s.account ||
            retry.phase !== "waiting" ||
            latest.account !== s.account ||
            latest.primaryLms === "carmen" ||
            checked.receipt?.account !== s.account ||
            (checked.receipt.expires ?? 0) <= Date.now()
          ) {
            deferSchoology = true;
          } else if (s.cooldown && s.cooldown > Date.now()) {
            const next = await repository.planRetry(
              s.account,
              Math.ceil((s.cooldown - Date.now()) / 1000),
              generation,
            );
            if (current()) setRefreshRetry(next);
            deferSchoology = true;
          }
          if (automaticRetry && deferSchoology) return;
        } else if (
          manual &&
          !portalOnly &&
          s.account &&
          retry?.account === s.account
        ) {
          await repository.finishRetry(s.account, true, generation);
          setRefreshRetry(undefined);
        }
        if (!current()) return;
        if (!s.connected && !credentials) {
          if (s.account && latest.account === s.account)
            for (const provider of ["campus", "carmen"] as const)
              if (
                portalDisconnected(s.portals?.[provider]) &&
                hasProviderData(latest, provider)
              ) {
                const { refreshCampus } = await import("./portal-refresh");
                latest = await refreshCampus(
                  latest,
                  s.portals?.[provider],
                  provider,
                  undefined,
                  generation,
                );
              }
          if (await publishVerified(s, generation, current, false)) {
            setError(undefined);
            setSelected(undefined);
            setPeriod(undefined);
            dismissScoreDialog();
            setTab("profile");
          }
          return;
        }
        if (recovered && s.connected && recovered.account === s.account) {
          const canActivate =
            s.committedScan !== undefined
              ? s.committedScan === recovered.scan
              : s.revision !== recovered.previousRevision &&
                s.schoologyConnected !== false;
          if (canActivate) {
            try {
              latest = await repository.activate(recovered.state, {
                scan: recovered.scan,
                expectedGeneration: recovered.generation ?? generation,
                provider: "schoology",
                schoologyAccount: recovered.schoologyAccount,
              });
            } catch (e) {
              if (!(e instanceof Error && e.message === "accountChanged"))
                throw e;
            }
          } else if (s.committedScan !== undefined) {
            await repository.cancel(recovered.scan);
          }
        }
        if (!current()) return;
        latest = await receiveVisibility(latest, s);
        if (!current()) return;
        if (
          !credentials &&
          !manual &&
          latest.account === s.account &&
          latest.courses.length &&
          latest.courses.every((c) => c.fetched >= queuedAt)
        ) {
          if (await publishVerified(s, generation, current, true)) {
            setError(undefined);
            setDeadline(
              Math.max(s.cooldown ?? 0, s.refreshAvailableAt ?? 0),
            );
          }
          return;
        }
        let schoologyError:
          { cause: unknown; result: SchoologyCheck } | undefined;
        let schoologyCooldown: number | undefined;
        let next =
          latest.account === s.account
            ? latest
            : {
                ...emptyState(),
                primaryLms: !latest.account ? primaryLms : undefined,
              };
        if (portalOnly && latest.account !== s.account) {
          const { readSnapshotWithCooldown } = await (
            snapshotModulePromise ?? import("./refresh")
          );
          ({ state: next } = await readSnapshotWithCooldown(
            next,
            { ...s, schoologyConnected: false },
            undefined,
            false,
            undefined,
            generation,
          ));
        }
        try {
          if (claimSchoology && !deferSchoology) {
            if (
              s.account &&
              retry &&
              (await repository.claimRetry(s.account, Date.now(), {
                eligible: onlineAndVisible,
                generation,
                due: retry.due,
              }))
            ) {
              if (onlineAndVisible()) {
                retryClaimed = true;
                setRefreshRetry({ ...retry, phase: "attempted" });
              } else {
                await repository.releaseRetry(s.account, retry.due, generation);
              }
            } else {
              const savedRetry = await repository.refreshRetry();
              if (current())
                setRefreshRetry(
                  savedRetry?.account === s.account ? savedRetry : undefined,
                );
            }
            deferSchoology = !retryClaimed;
            if (automaticRetry && deferSchoology) return;
          }
          if (!portalOnly && !deferSchoology) {
            if (!startup.schoology && s.cooldown && s.cooldown > Date.now())
              throw new RequestError(
                "rateLimited",
                Math.ceil((s.cooldown - Date.now()) / 1000),
              );
            if (!current()) return;
            const { readSnapshotWithCooldown } = await (
              snapshotModulePromise ?? import("./refresh")
            );
            ({ state: next, cooldown: schoologyCooldown } =
              await readSnapshotWithCooldown(
                next,
                s,
                credentials,
                manual,
                startup.schoology,
                generation,
                next.account === s.account ? metadataPromise : undefined,
              ));
            if (!current()) return;
            if (credentials || (s.schoologyConnected ?? s.connected))
              setSchoologyCheck({
                account: next.account,
                result: "verified",
              });
            if (s.account && (retry?.account === s.account || retryClaimed))
              await repository.finishRetry(s.account, true, generation);
            setRefreshRetry(undefined);
          }
        } catch (e) {
          if (!current()) return;
          if (credentials) throw e;
          const result = schoologyFailure(e);
          schoologyError = { cause: e, result };
          setSchoologyCheck({ account: s.account, result });
          if (result === "reconnect")
            setOpenConnections((previous) => ({
              ...previous,
              schoology: true,
            }));
          if (next.account !== s.account)
            next = { ...next, account: s.account };
        }
        if (!current()) return;
        let portalFailed = false;
        let portalProblem: AppFeedback | undefined;
        for (const provider of ["campus", "carmen"] as const) {
          if (
            target !== "all" &&
            target !== provider &&
            !(target === "schoology" && provider === "campus")
          )
            continue;
          const portalStatus = s.portals?.[provider];
          const shouldClearDisconnected =
            portalDisconnected(portalStatus) &&
            !!next.account &&
            hasProviderData(next, provider);
          if (portalStatus?.connected !== true && !shouldClearDisconnected)
            continue;
          try {
            const { refreshCampus } = await import("./portal-refresh");
            next = await refreshCampus(
              next,
              portalStatus,
              provider,
              startup[provider],
              generation,
            );
          } catch (e) {
            if (!current()) return;
            portalFailed = true;
            if (
              provider === "carmen" ||
              !(e instanceof RequestError && e.code === "portalSignInRequired")
            ) {
              const feedback = requestFeedback(e);
              if (feedback.tone === "offline") {
                const name =
                  provider === "campus" ? "Infinite Campus" : "CarmenCanvas";
                const saved = next.courses.some((c) => c.fields.provider === provider)
                  ? ` Saved ${name} grades are still available.`
                  : "";
                portalProblem = {
                  tone: "portal-offline",
                  message: `Couldn’t refresh ${name}.${saved}`,
                };
              } else portalProblem = feedback;
            }
          }
          if (!current()) return;
        }
        const baseStatus =
          credentials ||
          ((portalFailed || target === "carmen") &&
            !(target === "carmen"
              ? startup.carmen
              : target === "all"
                ? undefined
                : startup.campus))
            ? await api<Status>("status").catch((e) => {
                if (credentials) throw e;
                return s;
              })
            : s;
        if (!current()) return;
        if (!baseStatus.authenticated || baseStatus.account !== next.account) {
          if (
            await repository.revokeAccess(checked.receipt, generation, current)
          )
            hideCache();
          return;
        }
        const rateLimit =
          schoologyError?.cause instanceof RequestError
            ? schoologyError.cause
            : undefined;
        const cooldown =
          rateLimit?.code === "rateLimited"
            ? rateLimit.retryAfter
              ? Date.now() + rateLimit.retryAfter * 1000
              : baseStatus.cooldown
            : portalOnly || deferSchoology
              ? Math.max(
                  baseStatus.cooldown ?? 0,
                  baseStatus.refreshAvailableAt ?? 0,
                ) || undefined
              : schoologyCooldown;
        if (credentials || latest.account !== next.account)
          await receiveVisibility(next, baseStatus);
        const ready =
          (!schoologyError && !deferSchoology) || hasSavedGrades(next);
        if (
          !(await publishVerified(
            { ...baseStatus, cooldown },
            generation,
            current,
            ready,
            ready,
          ))
        )
          return;
        if (schoologyError) {
          const { cause, result } = schoologyError;
          setError(requestFeedback(cause));
          if (
            result === "reconnect" &&
            !next.courses.some(
              (c) => (c.fields.provider ?? "schoology") === "schoology",
            )
          )
            setTab("profile");
          await recordRefreshFailure(
            cause,
            s.account,
            generation,
            current,
            retryClaimed,
          );
          if (current()) setDeadline(cooldown ?? 0);
        } else {
          setError(portalProblem);
          if (!portalOnly) setDeadline(cooldown ?? 0);
        }
        if (current() && ready) broadcast("saved");
      } catch (e) {
        if (!current()) return;
        const siteUnavailable =
          !statusChecked && e instanceof RequestError &&
          (e.code === "invalidResponse" ||
            (e.code === "requestFailed" && (e.status ?? 0) >= 500));
        setError(siteUnavailable
          ? { tone: "site-unavailable", message: "Can’t reach GradeViewer right now." }
          : requestFeedback(e));
        if (storageGeneration !== undefined)
          await recordRefreshFailure(
            e,
            account,
            storageGeneration,
            current,
            retryClaimed || (automaticRetry && !statusChecked && onlineAndVisible()),
          );
        if (current() && e instanceof RequestError && e.retryAfter)
          setDeadline(Date.now() + e.retryAfter * 1000);
        throw e;
      }
    };
    const work: Promise<unknown> = navigator.locks
      ? navigator.locks.request("gradeviewer-refresh", run)
      : run();
    task = work.then(() => {}).finally(() => {
      if (flight.current !== task) return;
      setBusy(false);
      flight.current = undefined;
    });
    flight.current = task;
    return task;
  }
  useEffect(() => {
    let active = true;
    let registration: ServiceWorkerRegistration | undefined;
    let checkingShell = false;
    let maintenanceStarted = false;
    let deferredTimer: number | undefined;
    const offer = (worker: ServiceWorker) => {
      void isNewAppShell(worker)
        .then((changed) => {
          if (active && changed) setUpdate(worker);
        })
        .catch(() => {});
    };
    const checkInstalledShell = () => {
      if (
        !active || !registration || checkingShell || !navigator.onLine ||
        document.visibilityState !== "visible"
      ) return;
      checkingShell = true;
      void checkForAppUpdate(registration)
        .then((worker) => {
          if (worker) offer(worker);
        })
        .catch(() => {})
        .finally(() => {
          checkingShell = false;
        });
    };
    const shellTimer = window.setInterval(checkInstalledShell, 60_000);
    if (!initial) void restoreCache().catch(() => {});
    void refresh().catch(() => {});
    const onMessage = (event: MessageEvent) => {
      if (!active) return;
      if (event.data === "reset") {
        closePortalSignIns();
        location.reload();
        return;
      }
      const operation = cacheGeneration.current;
      const eligible = () => active && operation === cacheGeneration.current;
      void (async () => {
        const { saved, receipt, generation } = await repository.workspace();
        if (!eligible()) return;
        if (event.data === "locked") {
          if (receipt?.locked) hideCache();
          return;
        }
        if (event.data === "disconnect") {
          if (!saved.account && !receipt?.account) {
            hideCache();
            apply(emptyState());
          }
          return;
        }
        const remote = await api<Status>("status");
        if (!eligible()) return;
        if (await observeReset(remote)) return;
        if (!remote.authenticated) {
          if (await repository.revokeAccess(receipt, generation, eligible))
            hideCache();
          return;
        }
        await receiveVisibility(saved, remote);
        const retry = await repository.refreshRetry();
        if (!eligible()) return;
        if (
          await publishVerified(
            remote,
            generation,
            eligible,
            remote.connected &&
              saved.account === remote.account &&
              (event.data === "saved" || hasSavedGrades(saved)),
          )
        ) {
          setDeadline(
            Math.max(remote.cooldown ?? 0, remote.refreshAvailableAt ?? 0),
          );
          setRefreshRetry(
            retry?.account === remote.account ? retry : undefined,
          );
          if (!remote.connected) {
            setSelected(undefined);
            setPeriod(undefined);
            dismissScoreDialog();
            setTab("profile");
          }
        }
      })().catch((e) => {
        if (eligible()) setError(requestFeedback(e));
      });
    };
    const openChannel = () => {
      if (channel.current) return;
      const bc = new BroadcastChannel("gradeviewer");
      bc.onmessage = onMessage;
      channel.current = bc;
    };
    const closeChannel = () => {
      channel.current?.close();
      channel.current = undefined;
    };
    openChannel();
    let wasHidden = document.visibilityState === "hidden";
    const visibility = () => {
      expireCache();
      const returning = document.visibilityState === "visible" && wasHidden;
      wasHidden = document.visibilityState === "hidden";
      if (returning) {
        if (!statusRef.current?.sunset) void refresh().catch(() => {});
        checkInstalledShell();
      }
    };
    const installer = (e: Event) => {
      e.preventDefault();
      if (active) setPrompt(e as InstallEvent);
    };
    const onPageHide = () => {
      closeChannel();
    };
    const onPageShow = (e: PageTransitionEvent) => {
      expireCache();
      if (!e.persisted) return;
      openChannel();
      if (!statusRef.current?.sunset) void refresh().catch(() => {});
      checkInstalledShell();
    };
    window.addEventListener("beforeinstallprompt", installer);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    const connectivity = () => {
      setOnline(navigator.onLine);
      checkInstalledShell();
    };
    window.addEventListener("online", connectivity);
    window.addEventListener("offline", connectivity);
    document.addEventListener("visibilitychange", visibility);
    const runPostStartup = () => {
      if (!active || maintenanceStarted) return;
      maintenanceStarted = true;
      window.clearTimeout(deferredTimer);
      void readInstallation()
        .then((value) => {
          if (active) setInstallation(value);
        })
        .catch(() => {});
      if ("serviceWorker" in navigator) {
        void cleanupAppCaches(navigator.serviceWorker).catch(() => {});
        if (registration?.active && !registration.waiting)
          checkInstalledShell();
      }
    };
    void (flight.current ?? Promise.resolve()).then(runPostStartup, runPostStartup);
    deferredTimer = window.setTimeout(runPostStartup, 250);
    let onUpdateFound: (() => void) | undefined;
    let onControllerChange: (() => void) | undefined;
    if ("serviceWorker" in navigator) {
      const serviceWorker = navigator.serviceWorker;
      let hadController = !!serviceWorker.controller;
      const cleanCaches = () => {
        void cleanupAppCaches(serviceWorker).catch(() => {});
      };
      void navigator.serviceWorker
        .register("/sw.js", { updateViaCache: "none" })
        .then((reg) => {
          if (!active) return;
          registration = reg;
          if (reg.waiting) offer(reg.waiting);
          else if (reg.active && maintenanceStarted) checkInstalledShell();
          const observe = () => {
            const worker = reg.installing;
            worker?.addEventListener("statechange", () => {
              if (
                worker.state === "installed" &&
                navigator.serviceWorker.controller
              )
                offer(worker);
            });
          };
          onUpdateFound = observe;
          observe();
          reg.addEventListener("updatefound", observe);
        })
        .catch(() => {});
      onControllerChange = () => {
        cleanCaches();
        if (hadController && navigator.serviceWorker.controller)
          offer(navigator.serviceWorker.controller);
        hadController = true;
      };
      navigator.serviceWorker.addEventListener(
        "controllerchange",
        onControllerChange,
      );
    }
    return () => {
      active = false;
      window.clearTimeout(deferredTimer);
      window.clearInterval(shellTimer);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("beforeinstallprompt", installer);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("online", connectivity);
      window.removeEventListener("offline", connectivity);
      if (registration && onUpdateFound)
        registration.removeEventListener("updatefound", onUpdateFound);
      if (onControllerChange && "serviceWorker" in navigator)
        navigator.serviceWorker.removeEventListener(
          "controllerchange",
          onControllerChange,
        );
      closeChannel();
      campusWindow.current?.close();
      campusWindow.current = null;
      carmenWindow.current?.close();
      carmenWindow.current = null;
    };
  }, []);
  const updateAccount = status?.account;
  const updateAuthenticated = status?.authenticated;
  const updateSessionExpires = status?.sessionExpires;
  useLayoutEffect(() => {
    if (!updatingCopy || updatingCopy.phase === "starting") return;
    if (
      update ||
      !updateAuthenticated ||
      updateAccount !== updatingCopy.account
    ) {
      setUpdatingCopy(undefined);
      return;
    }

    const { phase, version: target, startedAt, dispatchedAfter } = updatingCopy;
    const interval = 3000;
    const cap = startedAt + 240_000;
    const deadline = Math.min(cap, updateSessionExpires ?? cap);
    const operation = cacheGeneration.current;
    const scope = new AbortController();
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let nextCheck = phase === "running" ? startedAt + interval : Date.now();
    let nextWorkflowCheck = startedAt + 15_000;
    const sameOperation = () => cacheGeneration.current === operation;
    const visibleOnline = () =>
      document.visibilityState === "visible" && navigator.onLine;
    const stop = () => {
      scope.abort();
      request?.abort();
      clearTimeout(timer);
      clearTimeout(expiry);
    };
    const finish = (message?: string) => {
      stop();
      setUpdatingCopy(undefined);
      if (message) setUpdateMessage(message);
    };
    const expire = () => {
      if (sameOperation())
        finish(
          Date.now() >= cap
            ? updatingProgressMessage(target, "timeout")
            : undefined,
        );
      else stop();
    };
    const schedule = () => {
      clearTimeout(timer);
      if (scope.signal.aborted || !sameOperation()) return;
      if (Date.now() >= deadline) return expire();
      if (!visibleOnline()) {
        request?.abort();
        return;
      }
      if (!request)
        timer = setTimeout(
          () => void poll(),
          Math.max(0, nextCheck - Date.now()),
        );
    };
    const poll = async () => {
      if (!visibleOnline() || !sameOperation() || Date.now() >= deadline)
        return schedule();
      const { signal } = (request = new AbortController());
      nextCheck = Date.now() + interval;
      const current = () =>
        !signal.aborted &&
        sameOperation() &&
        visibleOnline() &&
        Date.now() < deadline;
      try {
        const registration = await navigator.serviceWorker?.getRegistration();
        if (!current()) return;
        if (registration?.waiting) {
          setUpdate(registration.waiting);
          finish();
          return;
        }
        const deployed = await readInstallation(signal).catch(() => undefined);
        if (!current()) return;
        if (deployed) setInstallation(deployed);
        if (
          phase === "running" &&
          (!deployed || deployed.version === version) &&
          Date.now() >= nextWorkflowCheck
        ) {
          nextWorkflowCheck = Date.now() + 15_000;
          const workflow = await api<UpdateWorkflowStatus>(
            "updates/status",
            undefined,
            AbortSignal.any([signal, AbortSignal.timeout(3000)]),
          );
          if (!current()) return;
          const previousRun =
            dispatchedAfter !== undefined &&
            workflow.updatedAt &&
            Date.parse(workflow.updatedAt) < dispatchedAfter;
          if (!previousRun && workflow.state === "failed") {
            finish(updatingProgressMessage(target, "failed"));
            return;
          }
          if (!previousRun && workflow.state === "succeeded") {
            setUpdatingCopy({ ...updatingCopy, phase: "deploying" });
            return;
          }
        }
        if (deployed?.version === version) return;
        const shell = await (registration && checkForAppUpdate(
          registration, undefined, signal,
        ).catch(() => undefined));
        if (!current()) return;
        if (shell) {
          setUpdate(shell);
          finish();
        } else if (
          phase === "running" &&
          deployed && deployed.version !== version
        ) {
          setUpdatingCopy({ ...updatingCopy, phase: "deploying" });
        }
      } catch (error) {
        if (current() && error instanceof RequestError && error.status === 401)
          finish();
      } finally {
        request = undefined;
        schedule();
      }
    };
    const expiry = setTimeout(expire, Math.max(0, deadline - Date.now()));
    document.addEventListener("visibilitychange", schedule, {
      signal: scope.signal,
    });
    window.addEventListener("online", schedule, { signal: scope.signal });
    window.addEventListener("offline", schedule, { signal: scope.signal });
    schedule();
    return stop;
  }, [
    updatingCopy,
    update,
    updateAuthenticated,
    updateAccount,
    updateSessionExpires,
  ]);
  useEffect(() => {
    if (!passwordChanged) return;
    const timer = setTimeout(() => setPasswordChanged(false), 5000);
    return () => clearTimeout(timer);
  }, [passwordChanged]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(timer);
  }, [copied]);
  const refreshBlockedUntil = Math.max(
    deadline,
    refreshRetry?.phase === "waiting" ? refreshRetry.due : 0,
  );
  useEffect(() => {
    if (!refreshBlockedUntil) return;
    const remaining = refreshBlockedUntil - Date.now();
    if (remaining <= 0) {
      if (deadline) setDeadline(0);
      return;
    }
    const timer = setTimeout(() => {
      setDeadline((current) => (current <= Date.now() ? 0 : current));
      setRefreshRetry((current) =>
        current && current.phase === "waiting" && current.due <= Date.now()
          ? { ...current }
          : current,
      );
    }, Math.min(remaining, 2_147_000_000));
    return () => clearTimeout(timer);
  }, [refreshBlockedUntil, deadline]);
  useEffect(() => {
    if (
      !refreshRetry ||
      refreshRetry.phase !== "waiting" ||
      busy ||
      !status?.authenticated ||
      status.sunset ||
      !status.schoologyConnected ||
      status.account !== refreshRetry.account ||
      (status.sessionExpires !== undefined &&
        status.sessionExpires <= Date.now()) ||
      state.primaryLms === "carmen"
    )
      return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = () => {
      clearTimeout(timer);
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      const delay = refreshRetry.due - Date.now();
      if (delay > 0) {
        timer = setTimeout(attempt, Math.min(delay, 2_147_000_000));
        return;
      }
      void refresh(undefined, true, "schoology-only", true).catch(() => {});
    };
    attempt();
    document.addEventListener("visibilitychange", attempt);
    window.addEventListener("online", attempt);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", attempt);
      window.removeEventListener("online", attempt);
    };
  }, [refreshRetry, busy, status, state.primaryLms]);
  async function persist(
    mutate: (current: SavedState) => SavedState | undefined,
    dialog = false,
    beforeApply?: () => void,
  ) {
    const operation = cacheGeneration.current;
    const account = stateRef.current.account;
    try {
      const generation = await repository.generation();
      await flight.current?.catch(() => {});
      if (operation !== cacheGeneration.current) return false;
      const saved = await repository.update(account, mutate, generation);
      if (!saved) return false;
      if (operation !== cacheGeneration.current || saved.account !== account)
        return false;
      beforeApply?.();
      apply(saved);
      broadcast("local");
      return true;
    } catch (e) {
      if (operation === cacheGeneration.current) {
        if (!dialog) setError(requestFeedback(e));
      }
      return false;
    }
  }
  const saveDublinGpa = useCallback(
    (edit: GpaEdit) =>
      persist((current) => {
        const gpa = edit(current.gpa, selectWorkspaceCourses(current));
        return gpa ? { ...current, gpa } : undefined;
      }),
    [],
  );
  const saveCarmenGpa = useCallback(
    (edit: GpaEdit) =>
      persist((current) => {
        const carmenGpa = edit(
          current.carmenGpa,
          selectWorkspaceCourses(current),
        );
        return carmenGpa ? { ...current, carmenGpa } : undefined;
      }),
    [],
  );
  function scenario(c: Course) {
    return state.scenarios[c.id] ?? emptyScenario();
  }
  function measureScenarioMotion() {
    const main = content.current;
    const summary = main?.querySelector(".summary");
    if (!main || !summary || appearance.reducedMotion) return;
    const quarter = main.querySelector<HTMLElement>(
      ".quarter-summary:not([data-leaving])",
    );
    if (quarter) pendingQuarterExit.current = measureFeedbackExit(quarter);
    pendingScenarioMotion.current = measureRowMotion([
      ...main.querySelectorAll<HTMLElement>(
        ".summary > .grade, .quarter-summary:not([data-leaving]) .grade",
      ),
      ...followingRows(quarter ?? summary, main),
    ]);
  }
  function saveScenario(
    owner: Course,
    edit: ScenarioEdit,
    dialog = false,
    beforeApply = measureScenarioMotion,
  ) {
    return persist(
      (current) => {
        const course = current.courses.find((c) => sameCourseScope(c, owner));
        if (!course) return;
        const next = edit(
          current.scenarios[course.id] ?? emptyScenario(),
          course,
        );
        if (next)
          return {
            ...current,
            scenarios: { ...current.scenarios, [course.id]: next },
          };
      },
      dialog,
      beforeApply,
    );
  }
  function resetCourse(owner: Course) {
    return persist(
      (current) => {
        const course = current.courses.find((c) => sameCourseScope(c, owner));
        if (!course) return;
        const scenarios = { ...current.scenarios };
        const base = overall(course, current.courses);
        for (const period of scenarioPeriods(base, current.courses))
          delete scenarios[period.id];
        return { ...current, scenarios };
      },
      false,
      measureScenarioMotion,
    );
  }
  function changeRemoved(owner: Course, edit: (current: Course) => string[]) {
    void persist((current) => {
      const position = current.courses.findIndex((c) =>
        sameCourseScope(c, owner),
      );
      if (position < 0) return;
      const courses = [...current.courses];
      const course = courses[position];
      courses[position] = { ...course, removed: edit(course) };
      return { ...current, courses };
    });
  }
  const usingCarmen = state.primaryLms === "carmen";
  const gradeOrder = appearance.gradeOrder;
  const listDublinFallback =
    gradeOrder === "letter" && !usingCarmen ? "fallback" : undefined;
  const workspaceCourses = useMemo(
    () => selectWorkspaceCourses(state),
    [state],
  );
  const displayedCourses = useMemo(
    () => visibleCourses(workspaceCourses),
    [workspaceCourses],
  );
  const hiddenSchoology = useMemo(
    () =>
      [
        ...new Map(
          [...state.courses, ...(state.archivedSchoology ?? [])]
            .filter((c) => schoologyHidden(c, state.hiddenSchoology))
            .map((c) => [physicalKey(c), c]),
        ).values(),
      ].sort((a, b) => a.title.localeCompare(b.title)),
    [state.courses, state.archivedSchoology, state.hiddenSchoology],
  );
  const coursesByPhysical = useMemo(() => {
    const map = new Map<string, Course[]>();
    for (const c of workspaceCourses) {
      const key = physicalKey(c);
      const list = map.get(key);
      if (list) list.push(c);
      else map.set(key, [c]);
    }
    return map;
  }, [workspaceCourses]);
  const courseMeta = useMemo(
    () =>
      new Map(
        displayedCourses.map((c) => {
          const siblings = coursesByPhysical.get(physicalKey(c)) ?? [c];
          return [
            c.id,
            {
              overall: overall(c, siblings),
              age: updateAge(latestGradeUpdate(c, siblings)),
            },
          ];
        }),
      ),
    [displayedCourses, coursesByPhysical],
  );
  async function setSchoologyHidden(
    c: Course,
    hidden: boolean,
    keyboard: boolean,
  ) {
    if (visibilitySaving) return;
    setVisibilitySaving(true);
    setVisibilityError("");
    try {
      const local = stateRef.current;
      const source = status?.schoologyVisibility ?? local.schoologyVisibility;
      if (!navigator.onLine || !source || !local.account)
        throw new Error("offline");
      const remote = parseVisibility(
        await api("course-visibility", {
          account: source.account,
          scope: source.scope,
          section: physicalKey(c),
          hidden,
        }),
      );
      const next = await repository.mergeVisibility(
        local.account,
        remote,
        local.schoologyVisibility?.scope,
      );
      if (!next) throw new Error("accountChanged");
      const navigation = previousNavigation.current;
      if (
        hidden &&
        navigation?.tab === "grades" &&
        navigation.selected === selected
      ) {
        if (keyboard) nextFocus.current = "h1";
        setSelected(undefined);
        setPeriod(undefined);
        setView("detail");
      } else if (keyboard && !hidden && navigation?.tab === "profile") {
        const remaining = hiddenSchoology.filter((course) =>
          schoologyHidden(course, next.hiddenSchoology),
        );
        const target =
          remaining[hiddenSchoology.indexOf(c)] ?? remaining.at(-1);
        nextFocus.current = target
          ? `.hidden-course[data-course-id="${CSS.escape(physicalKey(target))}"] button`
          : "h1";
      }
      apply(next);
      broadcast("local");
    } catch {
      setVisibilityError(
        "Couldn’t sync this change. Connect and try again; your existing choices are retained.",
      );
    } finally {
      setVisibilitySaving(false);
    }
  }
  const archivedIDs = useMemo(
    () => new Set((state.archivedSchoology ?? []).map((c) => c.id)),
    [state.archivedSchoology],
  );
  const original = workspaceCourses.find((c) => c.id === selected);
  const selectedPeriod =
    period && original
      ? workspaceCourses.find(
          (c) => c.id === period && physicalKey(c) === physicalKey(original),
        )
      : undefined;
  const course = view === "detail" ? original : selectedPeriod;
  const selectedCourseArchived = Boolean(course && archivedIDs.has(course.id));
  const activeSiblings = useMemo(
    () =>
      course
        ? (coursesByPhysical.get(physicalKey(course)) ?? workspaceCourses)
        : workspaceCourses,
    [course, coursesByPhysical, workspaceCourses],
  );
  const courseGrades = useMemo(
    () =>
      course &&
      projectCourse(
        course,
        selectedCourseArchived ? {} : state.scenarios,
        activeSiblings,
      ),
    [course, selectedCourseArchived, state.scenarios, activeSiblings],
  );
  const activeCourseSummary = useMemo(
    () =>
      course
        ? {
            scope: descriptor(course),
            est: estimateQuarter(course, activeSiblings),
            age: updateAge(latestGradeUpdate(course, activeSiblings)),
          }
        : undefined,
    [course, activeSiblings],
  );
  const modalCourse =
    modal &&
    workspaceCourses.find(
      (c) =>
        !archivedIDs.has(c.id) &&
        c.id === modal.courseId &&
        c.term.id === modal.periodId &&
        sameCourseScope(c, modal.owner),
    );
  useEffect(() => {
    if (selected && !original) {
      setSelected(undefined);
      setPeriod(undefined);
      setView("detail");
    } else if (period && !selectedPeriod) {
      setPeriod(original?.id);
      setView("detail");
    }
    if (modal && !modalCourse) dismissScoreDialog();
    if (!course) setFinalOpen(false);
  }, [
    selected,
    original,
    period,
    selectedPeriod,
    modal,
    modalCourse,
    course,
    setSelected,
  ]);
  const choose = (c: Course, source: "list" | "sidebar") => {
    if (selected === c.id && view === "detail" && tab === "grades") {
      heading.current?.focus({ preventScroll: true });
      return;
    }
    const list = source === "list" ? ".courses" : ".sidebar-courses";
    if (tab === "grades" && !selected)
      gradesScroll.current = app.current?.scrollTop ?? 0;
    courseOpener.current = `${list} [data-course-id="${CSS.escape(c.id)}"]`;
    nextFocus.current = "h1";
    setSelected(c.id);
    setPeriod(c.id);
    setView("detail");
  };
  function showAssignments(c: Course, opener: string) {
    if (view === "assignments") return;
    detailScroll.current = app.current?.scrollTop ?? 0;
    assignmentsOpener.current = opener;
    nextFocus.current = "h1";
    setCategories(new Map());
    setView("assignments");
    setPeriod(c.id);
  }
  function returnToGrades() {
    nextFocus.current = courseOpener.current ?? "h1";
    nextScroll.current = gradesScroll.current;
    setSelected(undefined);
    setView("detail");
  }
  function back() {
    if (view === "detail") returnToGrades();
    else {
      nextFocus.current = assignmentsOpener.current ?? "h1";
      nextScroll.current = detailScroll.current;
      setView("detail");
    }
  }
  function scrollToTop() {
    app.current?.scrollTo({
      top: 0,
      behavior: appearance.reducedMotion ? "instant" : "smooth",
    });
  }
  function navigate(next: "grades" | "profile", keyboard: boolean) {
    if (next === tab && !selected) {
      if (keyboard) heading.current?.focus({ preventScroll: true });
      scrollToTop();
      return;
    }
    if (keyboard) nextFocus.current = "h1";
    setTab(next);
    setSelected(undefined);
    setView("detail");
  }
  function list(
    c: Course,
    all = false,
    readOnly = false,
    subset?: Assignment[],
  ) {
    const s = readOnly ? emptyScenario() : scenario(c),
      addedIDs = new Set(readOnly ? [] : s.added.map((a) => a.id)),
      rows =
        subset ??
        (readOnly
          ? c.assignments.filter((a) => !c.removed.includes(a.id))
          : [
              ...s.added,
              ...c.assignments.filter((a) => !c.removed.includes(a.id)),
            ]),
      added = rows.filter((a) => addedIDs.has(a.id)).reverse(),
      actual = rows.filter((a) => !addedIDs.has(a.id)),
      items =
        readOnly && !subset
          ? all
            ? recent(rows)
            : recent(rows).slice(0, 5)
          : all
            ? [
                ...added,
                ...recent(actual),
                ...actual
                  .filter((a) => !graded(a) && hasTitle(a))
                  .sort(
                    (a, b) =>
                      (a.due ?? Infinity) - (b.due ?? Infinity) ||
                      a.title.localeCompare(b.title) ||
                      a.id.localeCompare(b.id),
                  ),
              ]
            : [...added, ...recent(actual)].slice(0, 5);
    return items.length ? (
      <div className="rows">
        {items.map((a) => {
          const dropped = s.ignored.includes(a.id),
            modified =
              s.scores[a.id] !== undefined ||
              s.possiblePoints?.[a.id] !== undefined ||
              addedIDs.has(a.id) ||
              dropped,
            age = graded(a) ? updateAge(a.updated) : undefined;
          const edit = () =>
            setModal({
              kind: "edit",
              assignment: a,
              courseId: c.id,
              periodId: c.term.id,
              owner: c,
            });
          const details = (
            <>
              <span className="row-text">
                <strong>{a.title}</strong>
                <small
                  className={
                    age ? (age.fresh ? "updated fresh" : "updated") : undefined
                  }
                >
                  {age ? <UpdatedAge age={age} /> : !graded(a) && "Not graded"}
                  {a.excluded ? " · Not counted" : ""}
                  {dropped && <span className="dropped-tag">Dropped</span>}
                </small>
              </span>
              <span className={"score " + (modified ? "modified" : "")}>
                <AssignmentScore
                  score={a.score}
                  override={s.scores[a.id]}
                  possibleOverride={s.possiblePoints?.[a.id]}
                />
              </span>
            </>
          );
          return (
            <div
              key={a.id}
              className={"assignment row " + (dropped ? "dropped" : "")}
            >
              {readOnly ? details : (
                <button
                  type="button"
                  className="assignment-main"
                  tabIndex={0}
                  onClick={edit}
                >
                  {details}
                </button>
              )}
              {!readOnly && (
                <Menu label={"Options for " + a.title}>
                  <button onClick={edit}>
                    <Pencil size={15} aria-hidden="true" />
                    Edit Grade
                  </button>
                  <button
                    onClick={() =>
                      void saveScenario(c, (current, target) => {
                        if (
                          !current.added.some((row) => row.id === a.id) &&
                          !target.assignments.some((row) => row.id === a.id)
                        )
                          return;
                        return {
                          ...current,
                          ignored: dropped
                            ? current.ignored.filter((id) => id !== a.id)
                            : [...new Set([...current.ignored, a.id])],
                        };
                      })
                    }
                  >
                    {dropped ? (
                      <CirclePlus size={15} aria-hidden="true" />
                    ) : (
                      <CircleMinus size={15} aria-hidden="true" />
                    )}
                    {dropped ? "Undrop Assignment" : "Drop Assignment"}
                  </button>
                  {addedIDs.has(a.id) ? (
                    <button
                      onClick={() =>
                        void saveScenario(c, (current) => ({
                          ...resetAssignment(current, a.id),
                          added: current.added.filter((x) => x.id !== a.id),
                        }))
                      }
                    >
                      <Trash2 size={15} aria-hidden="true" />
                      Remove Grade
                    </button>
                  ) : (
                    <>
                      <button
                        disabled={!modified}
                        onClick={() =>
                          void saveScenario(c, (current) =>
                            resetAssignment(current, a.id),
                          )
                        }
                      >
                        <RotateCcw size={15} aria-hidden="true" />
                        Reset Assignment
                      </button>
                      {!hasTitle(a) && (
                        <button
                          onClick={() =>
                            changeRemoved(c, (current) =>
                              current.assignments.some((row) => row.id === a.id)
                                ? [...new Set([...current.removed, a.id])]
                                : current.removed,
                            )
                          }
                        >
                          <Trash2 size={15} aria-hidden="true" />
                          Remove Assignment
                        </button>
                      )}
                    </>
                  )}
                </Menu>
              )}
            </div>
          );
        })}
      </div>
    ) : (
      <p className="muted">
        {subset
          ? "No assignments yet."
          : readOnly && all
            ? "No graded exam assignments."
            : `No ${all ? "assignments" : "graded assignments"} in this period.`}
      </p>
    );
  }
  function groupedAssignments(c: Course, readOnly = false) {
    const assignments = [
      ...c.assignments.filter(
        (a) => !c.removed.includes(a.id) && (graded(a) || hasTitle(a)),
      ),
      ...(readOnly ? [] : scenario(c).added),
    ];
    const { weights, total } = configuredCategoryWeights(c);
    const groups: {
      id: string;
      title: string;
      rows: Assignment[];
      add?: { category?: Category };
      weight?: number;
    }[] = [];
    if (!c.categories.length) {
      groups.push({
        id: "total",
        title: "Total Points",
        rows: assignments,
        add: {},
      });
    } else {
      const used = new Set<string>();
      for (const category of c.categories) {
        const rows = assignments.filter((a) => a.categoryID === category.id);
        rows.forEach((a) => used.add(a.id));
        if (rows.length || !category.excluded)
          groups.push({
            id: "category:" + category.id,
            title: category.name,
            rows,
            add: category.excluded ? undefined : { category },
            weight: weights.get(category.id),
          });
      }
      const other = assignments.filter((a) => !used.has(a.id));
      if (other.length)
        groups.push({ id: "other", title: "Other Assignments", rows: other });
    }
    return groups.length ? (
      groups.map((group) => {
        const panelId = `${categoryPrefix}-${encodeURIComponent(c.id)}-${encodeURIComponent(group.id)}`;
        const weightId = `${panelId}-weight`;
        const phase = categories.get(panelId);
        const open = phase === "open";
        return (
          <div
            key={panelId}
            className="assignment-group"
            data-open={open ? "true" : "false"}
          >
            <div className="assignment-group-header">
              <button
                type="button"
                className="assignment-group-trigger"
                tabIndex={0}
                aria-label={group.title}
                aria-expanded={open}
                aria-controls={panelId}
                aria-describedby={
                  group.weight === undefined ? undefined : weightId
                }
                onClick={() => setCategoryOpen(panelId, !open)}
              >
                <span className="group-chevron">
                  <ChevronRight size={17} aria-hidden="true" />
                </span>
                <span className="assignment-group-title">
                  <strong>{group.title}</strong>
                  {group.weight !== undefined && (
                    <small id={weightId} className="muted">
                      {total
                        ? `${percentText((group.weight / total) * 100)} weight`
                        : `Weight ${pointsText(group.weight)}`}
                    </small>
                  )}
                </span>
                {group.id === "total" && (
                  <Grade
                    {...c.grade}
                    order={gradeOrder}
                    dublinLetter={isSchoology(c) ? "derived" : undefined}
                  />
                )}
              </button>
              {!readOnly && group.add && (
                <button
                  type="button"
                  className="icon category-add"
                  tabIndex={0}
                  aria-label={`Add Grade to ${group.title}`}
                  onClick={(event) => {
                    event.currentTarget.focus({ preventScroll: true });
                    setModal({
                      kind: "add",
                      ...group.add,
                      groupId: panelId,
                      courseId: c.id,
                      periodId: c.term.id,
                      owner: c,
                    });
                  }}
                >
                  <Plus size={21} aria-hidden="true" />
                </button>
              )}
            </div>
            <div
              className="disclosure-clip"
              id={panelId}
              hidden={phase === undefined}
              inert={phase === "closing"}
            >
              <div className="disclosure-body">
                {phase && list(c, true, readOnly, group.rows)}
              </div>
            </div>
            <div className="disclosure-surface" aria-hidden="true">
              <div className="disclosure-surface-clip">
                <div className="disclosure-surface-fill" />
              </div>
            </div>
          </div>
        );
      })
    ) : (
      <p className="muted">No assignments in this period.</p>
    );
  }
  function summary(
    c: Course,
    showQuarter: boolean,
    {
      base,
      separateSemester,
      hasChanges,
      periodProjection,
      periodProblem,
      overallProjection,
    }: ReturnType<typeof projectCourse>,
  ) {
    const { scope, est, age } =
      c === course && activeCourseSummary
        ? activeCourseSummary
        : {
            scope: descriptor(c),
            est: estimateQuarter(c, coursesByPhysical.get(physicalKey(c)) ?? state.courses),
            age: updateAge(latestGradeUpdate(c, coursesByPhysical.get(physicalKey(c)) ?? state.courses)),
          };
    const dublinLetter = isSchoology(c)
      ? "derived"
      : usingCarmen ? undefined : "fallback";
    const courseSummary = (
      <div className="summary row">
        <div className="row-text">
          <div className="period-grade-heading">
            <strong>Course Grade</strong>
            {overallProjection && <span className="projection-badge">What-if</span>}
            {hasChanges && (
              <button
                type="button"
                className="summary-reset"
                onClick={(event) => {
                  event.currentTarget
                    .closest(".summary")
                    ?.querySelector<HTMLElement>(
                      'summary[aria-label="Course options"]',
                    )
                    ?.focus({ preventScroll: true });
                  void resetCourse(c);
                }}
              >
                <RotateCcw size={12} aria-hidden="true" /> Reset
              </button>
            )}
          </div>
          <div className="summary-meta">
            <small>
              {separateSemester
                ? descriptor(base).label + " overall"
                : scope.label}
            </small>
            {base.fields.overall_override === "true" && (
              <small>
                <span className="override-tag">Teacher override</span>
              </small>
            )}
            {age && (
              <small className={age.fresh ? "updated fresh" : "updated"}>
                <UpdatedAge age={age} />
              </small>
            )}
          </div>
        </div>
        <SummaryGrade
          label="What-If grade"
          order={appearance.gradeOrder}
          projection={overallProjection}
          actual={base.grade}
          dublinLetter={dublinLetter}
        />
        <Menu label="Course options">
          {view !== "assignments" && (
            <button
              onClick={() => showAssignments(c, ".summary .menu > summary")}
            >
              <Layers size={15} aria-hidden="true" />
              Categories
            </button>
          )}
          <button onClick={() => setFinalOpen(true)}>
            <Calculator size={15} aria-hidden="true" />
            Final Grade Calculator
          </button>
          <button
            disabled={!hasChanges}
            onClick={() => void resetCourse(c)}
          >
            <RotateCcw size={15} aria-hidden="true" />
            Reset All Changes
          </button>
          {!selectedCourseArchived && !!c.removed.length && (
            <button onClick={() => changeRemoved(c, () => [])}>
              <ArchiveRestore size={15} aria-hidden="true" />
              Restore Removed Assignments
            </button>
          )}
          {(c.fields.provider ?? "schoology") === "schoology" && (
            <button
              disabled={
                busy ||
                visibilitySaving ||
                !(status?.schoologyVisibility || state.schoologyVisibility)
              }
              title="Hide from Grades and GPA on your devices"
              onClick={(event) =>
                void setSchoologyHidden(c, true, event.detail === 0)
              }
            >
              <EyeOff size={15} aria-hidden="true" />
              Hide Schoology course
            </button>
          )}
        </Menu>
      </div>
    );
    const quarterSummary = (
      <QuarterSummary
        exitPlacement={pendingQuarterExit}
        show={separateSemester && (!!periodProjection || (showQuarter && scope.kind === "quarter"))}
      >
        <div className="section-heading">
          <div className="period-grade-heading">
            <h2>{scope.label} Grade</h2>
            {periodProjection && <span className="projection-badge">What-if</span>}
          </div>
          <SummaryGrade
            label={scope.kind === "quarter" ? "What-If quarter grade" : "What-If period grade"}
            order={appearance.gradeOrder}
            projection={periodProjection}
            actual={est ? { percent: est.percent, digits: est.digits, estimate: true } : c.grade}
            dublinLetter={dublinLetter}
          />
        </div>
        {!periodProjection && est && (
          <p className="muted">
            *Estimated from {est.semester} and reported period weights.
            {est.blankExam ? " Blank exam omitted." : ""} Rounded totals limit
            precision. Replaced when grades are available.
          </p>
        )}
      </QuarterSummary>
    );
    return (
      <>
        {showQuarter ? (
          <div className="summary-pair">
            {courseSummary}
            {quarterSummary}
          </div>
        ) : (
          <>
            {courseSummary}
            {quarterSummary}
          </>
        )}
        {periodProblem && (
          <p className="muted">
            {{
              unknownRules: "A What-if grade needs the grading rules for this period.",
              incompleteData: "A What-if grade needs the missing numeric scores or assignment categories for this period.",
              invalidInput: "A What-if grade needs valid point totals and grading rules for this period.",
              noGradedAssignments: "A What-if grade needs at least one counted assignment worth points.",
              zeroPointPercentage: "This category averages assignment percentages. Try adding extra credit to an existing score.",
            }[periodProblem]}
          </p>
        )}
        {hasChanges && separateSemester && !overallProjection && !periodProblem && (
          <p className="muted">
            {periodProjection
              ? "The period What-if grade is shown above. The semester total needs matching period grades and weights."
              : "Open the edited period to see its What-if result. The posted semester grade is shown here."}
          </p>
        )}
      </>
    );
  }
  function setUpdateDispatch(dispatch: UpdateDispatchInfo) {
    setStatus((current) => current?.authenticated ? { ...current, updateDispatch: dispatch } : current);
  }
  async function checkUpdates(connected?: UpdateDispatchInfo) {
    const operation = cacheGeneration.current;
    if (updateCheckInFlight.current === operation || updatingCopy) return;
    updateCheckInFlight.current = operation;
    setCheckingUpdate(true);
    setUpdateMessage("");
    setUpdateWorkflowUrl(undefined);
    const current = () => operation === cacheGeneration.current;
    // Allow the Worker's ten-second GitHub check to finish before giving up.
    const deadlineController = new AbortController();
    const deadline = deadlineController.signal;
    const deadlineTimer = setTimeout(
      () => deadlineController.abort(new DOMException("Timed out", "TimeoutError")),
      12_000,
    );
    try {
      const shell = navigator.serviceWorker
        ?.getRegistration()
        .then((registration) => registration && checkForAppUpdate(registration))
        .catch(() => undefined);
      const waitSignal = (ms: number) =>
        new Promise<void>((resolve) => {
          if (deadline.aborted) return resolve();
          const done = () => {
            clearTimeout(timer);
            deadline.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, ms);
          deadline.addEventListener("abort", done, { once: true });
        });
      const transientFailure = (error: unknown) =>
        isOffline(error) ||
        error instanceof TypeError ||
        error instanceof SyntaxError ||
        (error instanceof DOMException && error.name === "TimeoutError") ||
        (error instanceof RequestError &&
          (error.code === "invalidResponse" ||
            error.code === "releaseCheckUnavailable" ||
            error.code === "requestFailed" ||
            (error.status !== undefined && error.status >= 500))) ||
        (error instanceof Error &&
          error.message === "Deployment information unavailable.");
      const loadMetadata = async () => {
        let savedDeployment: Installation | undefined;
        let savedOfficial:
          | { channel: Installation["channel"]; value: OfficialRelease }
          | undefined;
        let lastDeployed: PromiseSettledResult<Installation> = {
          status: "rejected",
          reason: new Error("Deployment information unavailable."),
        };
        let lastOfficial: PromiseSettledResult<OfficialRelease> = {
          status: "rejected",
          reason: new RequestError("releaseCheckUnavailable"),
        };
        const delays = [450, 900, 1800, 3000];
        for (let attempt = 0; attempt <= delays.length; attempt++) {
          const deployment = savedDeployment
            ? Promise.resolve(savedDeployment)
            : readInstallation(deadline);
          const canReuseOfficial =
            savedOfficial !== undefined &&
            savedDeployment !== undefined &&
            savedOfficial.channel === savedDeployment.channel;
          const [deployed, official] = await Promise.allSettled([
            deployment,
            canReuseOfficial
              ? Promise.resolve(savedOfficial!.value)
              : readOfficialRelease(
                  savedDeployment ?? installation,
                  deployment,
                  (path) => api<OfficialRelease>(path, undefined, deadline),
                ),
          ]);
          if (deployed.status === "fulfilled") {
            savedDeployment = deployed.value;
            lastDeployed = deployed;
          } else lastDeployed = deployed;
          if (official.status === "fulfilled") {
            savedOfficial = {
              channel:
                deployed.status === "fulfilled"
                  ? deployed.value.channel
                  : (savedDeployment ?? installation)?.channel,
              value: official.value,
            };
          }
          lastOfficial = official;
          const retryDeployment =
            deployed.status === "rejected" && transientFailure(deployed.reason);
          const retryOfficial =
            official.status === "rejected" &&
            (deployed.status !== "fulfilled" ||
              deployed.value.version === version) &&
            transientFailure(official.reason);
          if (
            attempt === delays.length ||
            (!retryDeployment && !retryOfficial) ||
            !current() ||
            deadline.aborted
          )
            break;
          await waitSignal(delays[attempt]);
          if (!current() || deadline.aborted) break;
        }
        return [lastDeployed, lastOfficial] as const;
      };
      const metadata = loadMetadata();
      const ready = shell?.then((worker) => {
        if (!worker) return metadata;
        if (current()) setUpdate(worker);
      });
      const checked = ready
        ? await Promise.race([ready, metadata])
        : await metadata;
      if (!current() || !checked) return;
      const [deployed, official] = checked;
      if (deployed.status === "fulfilled") setInstallation(deployed.value);
      if (!update || update.state === "redundant") {
        if (deployed.status === "rejected") throw deployed.reason;
        const installed = deployed.value;
        if (official.status === "rejected") {
          if (installed.version === version) throw official.reason;
          setUpdateMessage(describeUpdate(version, installed, undefined, false));
          return;
        }
        const release = official.value;
        const newerRelease =
          installed.version === version &&
          compareVersions(release.version, version) > 0;
        setUpdateMessage(
          connected && installed.version === version && !newerRelease
            ? "GitHub connected. You’re up to date."
            : describeUpdate(version, installed, release, false),
        );
        if (
          !newerRelease ||
          !(status?.authenticated || cachedUnlocked) ||
          installed.automation !== "installed"
        )
          return;

        let dispatch = connected ?? status?.updateDispatch;
        let account = status?.authenticated ? status.account : undefined;
        if (!dispatch || !account) {
          const { generation, receipt } = await repository.workspace();
          const latest = await api<Status>("status", undefined, deadline).catch(
            () => undefined,
          );
          if (!current() || !latest || (await observeReset(latest))) return;
          if (!latest.authenticated) {
            if (await repository.revokeAccess(receipt, generation, current))
              hideCache(latest);
            return;
          }
          if (!status?.authenticated) {
            const verified = normalizeStatus(latest);
            const confirmed = await repository.confirmAccess(
              latest.account,
              latest.sessionExpires,
              generation,
              current,
              latest.connected,
              verified.portals?.campus?.selected,
            );
            if (!current()) return;
            if (!confirmed) {
              hideCache();
              return;
            }
            const accountMatches = confirmed.account === latest.account;
            if (!accountMatches) {
              apply(emptyState());
              setFresh(false);
            } else if (!latest.connected) {
              setFresh(false);
            }
            setStatus((existing) =>
              existing?.authenticated
                ? existing.account === verified.account &&
                  verified.updateDispatch
                  ? { ...existing, updateDispatch: verified.updateDispatch }
                  : existing
                : verified,
            );
            setCachedUntil(undefined);
            account = latest.account;
            dispatch = latest.updateDispatch;
          } else if (latest.account === status.account) {
            account = latest.account;
            dispatch = latest.updateDispatch;
            if (dispatch) setUpdateDispatch(dispatch);
          }
        }
        if (!dispatch || !account || !current()) return;
        if (!dispatch.configured) {
          if (dispatch.github) setGitHubUpdate({ github: dispatch.github, workflowUrl: dispatch.workflowUrl });
          else setUpdateWorkflowUrl(dispatch.workflowUrl);
          return;
        }
        setUpdatingCopy({
          version: release.version,
          phase: "starting",
          account,
          startedAt: Date.now(),
        });
        setCheckingUpdate(false);
        const dispatchedAfter = Math.floor(Date.now() / 1000) * 1000;
        const result = await api<UpdateDispatchResult>("updates/dispatch", {
          channel: installed.channel ?? "stable",
          currentVersion: version,
        }).catch((): UpdateDispatchResult => ({ status: "unavailable" }));
        if (!current()) return;
        if (
          result.status === "dispatched" ||
          result.status === "alreadyRunning"
        ) {
          setUpdateMessage("");
          setUpdatingCopy({
            version: result.version ?? release.version,
            phase: "running",
            account,
            startedAt: Date.now(),
            dispatchedAfter:
              result.status === "dispatched" ? dispatchedAfter : undefined,
          });
        } else {
          setUpdateMessage(updateDispatchMessage(release.version, result));
          if (result.status === "notConfigured" && dispatch.github) {
            const github = { ...dispatch.github, connected: false };
            setUpdateDispatch({ ...dispatch, configured: false, github });
            setGitHubUpdate({ github, workflowUrl: dispatch.workflowUrl });
            return;
          }
          if (result.status !== "upToDate")
            setUpdateWorkflowUrl(result.workflowUrl ?? dispatch.workflowUrl);
        }
      }
    } catch (error) {
      if (!current()) return;
      setUpdateMessage(
        deadline.aborted
          ? "The update check timed out. Try again."
          : isOffline(error) || error instanceof TypeError
            ? "Couldn’t check for updates. Try again later."
            : error instanceof RequestError && error.code === "releaseCheckUnavailable"
              ? "Couldn’t check official releases right now. Try again later."
              : "Couldn’t verify update information. Try again later.",
      );
    } finally {
      clearTimeout(deadlineTimer);
      if (current()) {
        updateCheckInFlight.current = undefined;
        setCheckingUpdate(false);
        setUpdatingCopy((copy) =>
          copy?.phase === "starting" ? undefined : copy,
        );
      }
    }
  }
  async function disconnectGitHubUpdates() {
    try {
      setUpdateDispatch(await api<UpdateDispatchInfo>("updates/disconnect", {}));
      setUpdateMessage("Manual GitHub connection removed. Remove the GitHub App in your repository to stop release-day updates.");
    } catch (error) {
      setUpdateMessage(requestFeedback(error).message);
    }
  }
  async function disconnect() {
    setFinalOpen(false);
    if (status?.portals?.carmen?.connected) {
      const generation = await repository.generation();
      await api("schoology/disconnect", {});
      closePortalSignIns("campus");
      const current = stateRef.current;
      const next = {
        ...current,
        courses: current.courses.filter((c) => c.fields.provider === "carmen"),
        scenarios: Object.fromEntries(
          Object.entries(current.scenarios).filter(([id]) =>
            id.startsWith("carmen:"),
          ),
        ),
        metadata: undefined,
        archivedSchoology: undefined,
        gpa: undefined,
        hiddenSchoology: undefined,
        schoologyVisibility: undefined,
      };
      await repository.save(next, {
        clearVisibility: true,
        expectedGeneration: generation,
      });
      apply(next);
      await refresh(undefined, true).catch(() => {});
      return;
    }
    await api("disconnect", {});
    closePortalSignIns();
    hideCache();
    apply(emptyState());
    await repository.clear();
    broadcast("disconnect");
  }
  const swipeCompleted = useEdgeSwipeBack({
    container: app,
    content,
    enabled: !!selected && !!course,
    onBack: back,
  });
  useLayoutEffect(() => {
    const previous = previousNavigation.current;
    previousNavigation.current = { tab, selected, view };
    if (
      previous &&
      previous.tab === tab &&
      previous.selected === selected &&
      previous.view === view
    )
      return;
    app.current?.scrollTo({
      top: nextScroll.current ?? 0,
      behavior: "instant",
    });
    nextScroll.current = undefined;
    const element = content.current;
    if (swipeCompleted.current) {
      swipeCompleted.current = false;
      return;
    }
    if (!element?.animate || appearance.reducedMotion) return;

    const returning =
      previous &&
      ((previous.selected && !selected) ||
        (previous.view !== "detail" && view === "detail"));
    const horizontal =
      previous &&
      previous.tab === tab &&
      (previous.selected !== selected || previous.view !== view);
    const compact = matchMedia(compactQuery).matches;
    const from = compact
      ? horizontal
        ? `translate3d(${returning ? -14 : 28}%, 0, 0)`
        : "translate3d(0, 6px, 0)"
      : horizontal
      ? `translate3d(${returning ? -18 : 22}px, 0, 0)`
      : "translate3d(0, 8px, 0)";

    element.style.willChange = compact ? "transform" : "transform, opacity";
    const animation = element.animate(
      compact
        ? [{ transform: from }, { transform: "translate3d(0, 0, 0)" }]
        : [
            { opacity: 0.55, transform: from },
            { opacity: 1, transform: "translate3d(0, 0, 0)" },
          ],
      compact
        ? { duration: horizontal ? 250 : 160, easing: iosEase }
        : { duration: 180, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    );
    const cleanup = () => {
      element.style.willChange = "";
    };
    void animation.finished.then(cleanup, cleanup);
    return () => {
      animation.cancel();
      cleanup();
    };
  }, [tab, selected, view, appearance.reducedMotion]);
  useLayoutEffect(() => {
    const previous = previousPeriod.current;
    previousPeriod.current = { period, selected, view };
    const body = quarterBody.current;
    if (
      !body ||
      previous.period === period ||
      previous.selected !== selected ||
      previous.view !== view ||
      appearance.reducedMotion
    )
      return;
    const options = original ? assignmentPeriods(original, activeSiblings) : [];
    const index = (id?: string) => options.findIndex((item) => item.id === id);
    const offset = index(period) > index(previous.period) ? 14 : -14;
    const animation = body.animate(
      [
        { opacity: 0.65, transform: `translate3d(${offset}px, 0, 0)` },
        { opacity: 1, transform: "translate3d(0, 0, 0)" },
      ],
      { duration: 180, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    );
    return () => animation.cancel();
  }, [period, selected, view, appearance.reducedMotion]);
  const locked = accessExpired || (!status?.authenticated && !cachedUnlocked);
  const setupStage = !status?.authenticated || status.sunset || setup === "seen"
    ? undefined
    : setup === "pending" && !status.connected
      ? "open"
      : setup === "pending" ? undefined : setup;
  const setupOpen = !!setupStage;
  useEffect(() => {
    if (setup === "pending" && status?.authenticated)
      setSetup(status.connected ? "seen" : "open");
  }, [setup, status]);
  useEffect(() => {
    if (setup === "seen") {
      try {
        if (localStorage.getItem(setupPreference) !== "1")
          localStorage.setItem(setupPreference, "1");
      } catch {}
    }
  }, [setup]);
  function advanceSetup(stage: SetupStage) {
    try {
      localStorage.setItem(setupPreference, stage);
    } catch {}
    setSetup(stage);
  }
  const updateProgress =
    !update &&
    updatingCopy &&
    status?.authenticated &&
    updatingCopy.account === status.account
      ? updatingCopy
      : undefined;
  const updateBusy = checkingUpdate || !!updateProgress;
  const githubUpdates = status?.updateDispatch?.github;
  const canConnectSetupUpdates =
    !!githubUpdates &&
    !status?.updateDispatch?.configured &&
    installation?.automation === "installed";
  function connectGitHubUpdates() {
    if (!githubUpdates) return;
    setGitHubUpdate({
      github: githubUpdates,
      workflowUrl: status?.updateDispatch?.workflowUrl,
    });
  }
  useLayoutEffect(() => {
    const selector = nextFocus.current;
    if (!selector) return;
    nextFocus.current = undefined;
    const scroller = app.current;
    const match = scroller?.querySelector<HTMLElement>(selector);
    const target = match?.getClientRects().length ? match : heading.current;
    if (!scroller || !target) return;
    target.focus({ preventScroll: true });
    const rect = target.getBoundingClientRect();
    const viewport = scroller.getBoundingClientRect();
    const bar = scroller.querySelector(".ios-nav-bar");
    const barRect = bar?.getBoundingClientRect();
    const top =
      bar &&
      barRect &&
      getComputedStyle(bar).position === "fixed" &&
      barRect.bottom > viewport.top
        ? Math.max(viewport.top, barRect.bottom)
        : viewport.top;
    const nav = scroller.querySelector("footer");
    const navRect = nav?.getBoundingClientRect();
    const bottom =
      nav &&
      navRect &&
      getComputedStyle(nav).position === "fixed" &&
      navRect.top > viewport.top
        ? Math.min(viewport.bottom, navRect.top)
        : viewport.bottom;
    if (rect.top < top || rect.bottom > bottom)
      target.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [tab, selected, view, locked, visibilitySaving, setupOpen]);
  useLayoutEffect(() => {
    if (busy || retryingStatus) return;
    const retryLostFocus = retryHadFocus.current && !retryButton.current;
    const target = retryLostFocus
      ? desktopRefresh.current
      : desktopRefreshOwner.current;
    retryHadFocus.current = false;
    desktopRefreshOwner.current = null;
    if (document.activeElement !== document.body) return;
    if (
      target?.isConnected &&
      !target.disabled &&
      target.getClientRects().length
    )
      target.focus({ preventScroll: true });
    else if (retryLostFocus) heading.current?.focus();
  }, [busy, retryingStatus]);
  const gradesReady =
    fresh && !locked && (cachedUnlocked || status?.account === state.account);
  useLayoutEffect(() => {
    const media = matchMedia(compactQuery);
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const starting = !status && !cachedUnlocked && !error && busy;
  useScrollHeader(
    app,
    navBar,
    compact && !setupOpen && !starting && !(locked && status?.needsPassword),
    tab,
    selected,
    view,
  );
  const screenTitle =
    tab === "profile"
      ? "Settings"
      : !selected
        ? "My grades"
        : view === "detail"
          ? original?.title
          : "Assignments";
  const closeButton = selected && (
    <button
      className="icon close-course"
      aria-label="Close course"
      onClick={returnToGrades}
    >
      <X aria-hidden="true" />
    </button>
  );
  const backButton = selected && (
    <button className="back" aria-label="Back" onClick={back}>
      <ChevronLeft size={22} strokeWidth={2.2} aria-hidden="true" />
      <span>{view === "detail" ? "My grades" : original?.title}</span>
    </button>
  );
  const navigationBar = (
    <div
      ref={navBar}
      className="ios-nav-bar"
      data-view={selected ? view : "root"}
      onClick={(event) => {
        if (!(event.target as Element).closest("button")) scrollToTop();
      }}
    >
      {backButton}
      <span className="ios-title" aria-hidden="true">
        {screenTitle}
      </span>
      {closeButton}
    </div>
  );
  const gradesHome = tab === "grades" && !selected && gradesReady;
  const offline = error?.tone === "offline" || !online;
  const offlineGrades = offline && tab === "grades";
  const showRetry = !setupOpen && gradesReady && tab === "grades";
  const cachedSchoology =
    cachedUnlocked &&
    !status &&
    (!!state.schoologyVisibility ||
      state.courses.some(isSchoology) ||
      (!!state.account &&
        !state.account.startsWith("workspace:") &&
        state.primaryLms !== "carmen" &&
        !state.courses.some((c) => c.fields.provider === "carmen")));
  const schoologyConnected =
    status?.schoologyConnected ?? status?.connected ?? cachedSchoology;
  const schoologyHealth = offline
    ? "offline"
    : error?.tone === "site-unavailable"
      ? "unavailable"
      : schoologyCheck?.account === status?.account
        ? schoologyCheck?.result
        : undefined;
  const campusNeedsSignIn =
    !locked && !usingCarmen && status?.portals?.campus?.needsReconnect;
  const disclose = (kind: keyof typeof openConnections, open: boolean) =>
    setOpenConnections((previous) =>
      previous[kind] === open ? previous : { ...previous, [kind]: open },
    );
  const schoologyForm = (
    <Connection
      connected={schoologyConnected}
      needsReconnect={schoologyHealth === "reconnect"}
      busy={busy}
      connect={async (credentials) => {
        await refresh(credentials);
        if (setupOpen) advanceSetup("courses");
        else setTab("grades");
      }}
      disconnect={disconnect}
      retainsCarmen={!!status?.portals?.carmen?.connected}
    />
  );
  function finishSetup() {
    setSetup("seen");
    setTab(status?.connected ? "grades" : "profile");
    nextFocus.current = status?.connected ? "h1" : "#connections-heading";
  }
  const canRefresh =
    !busy &&
    !locked &&
    (!!status?.connected || cachedUnlocked) &&
    (usingCarmen || (deadline <= Date.now() &&
      !(refreshRetry?.phase === "waiting" && refreshRetry.due > Date.now())));
  async function retrySavedGrades() {
    if (!canRefresh || flight.current) return;
    setRetryingStatus(true);
    try {
      await refresh(undefined, true);
    } catch {
    } finally {
      retryHadFocus.current =
        !!retryButton.current && document.activeElement === retryButton.current;
      setRetryingStatus(false);
    }
  }
  const refreshStrip = showRetry &&
    (offline || (error && error.tone !== "cooldown") || retryingStatus) && (
    <div className={offline ? "refresh-status offline" : "refresh-status"} role="status">
      {offline && <WifiOff size={16} aria-hidden="true" />}
      <span>
        {error?.tone === "portal-offline" && !offline
          ? error.message
          : "Showing saved grades."}
      </span>
      {!retryingStatus && !offline && !usingCarmen &&
        schoologyHealth === "reconnect" ? (
          <button
            onClick={() => {
              disclose("schoology", true);
              setTab("profile");
            }}
          >
            Reconnect Schoology
          </button>
        ) : (
          <button
            ref={retryButton}
            aria-busy={retryingStatus || busy}
            aria-disabled={!retryingStatus && !busy && !canRefresh}
            onClick={() => void retrySavedGrades()}
          >
            Retry
          </button>
        )}
    </div>
  );
  async function refreshStatus() {
    const operation = cacheGeneration.current;
    const eligible = () => operation === cacheGeneration.current;
    const { saved, generation, receipt } = await repository.workspace();
    const remote = await api<Status>("status");
    if (!eligible()) return;
    if (await observeReset(remote)) return;
    if (!remote.authenticated) {
      if (await repository.revokeAccess(receipt, generation, eligible))
        hideCache();
      return;
    }
    await receiveVisibility(saved, remote);
    if (await publishVerified(remote, generation, eligible))
      setDeadline(
        Math.max(remote.cooldown ?? 0, remote.refreshAvailableAt ?? 0),
      );
  }
  async function saveCampusSelection(selected: string[]) {
    const operation = cacheGeneration.current;
    const account = stateRef.current.account;
    const generation = await repository.generation();
    const save = async () => {
      if (
        operation !== cacheGeneration.current ||
        generation !== (await repository.generation())
      )
        throw new Error("accountChanged");
      await api("campus/select", { selected });
      if (operation !== cacheGeneration.current)
        throw new Error("accountChanged");
      const saved = await repository.update(
        account,
        (current) => ({ ...current, campusSelected: selected }),
        generation,
      );
      if (!saved || operation !== cacheGeneration.current)
        throw new Error("accountChanged");
      apply(saved);
      setStatus((previous) => {
        const campus = previous?.portals?.campus;
        return previous && previous.portals && campus
          ? {
              ...previous,
              portals: {
                ...previous.portals,
                campus: { ...campus, selected },
              },
            }
          : previous;
      });
      broadcast("local");
    };
    await flight.current?.catch(() => {});
    if (navigator.locks)
      await navigator.locks.request("gradeviewer-refresh", save);
    else await save();
  }
  async function switchLms(carmen: boolean) {
    const before = stateRef.current.primaryLms;
    const primaryLms = carmen ? "carmen" : "schoology";
    setSwitchingLms(true);
    setError((previous) =>
      previous?.tone === "offline" ? previous : undefined,
    );
    apply({ ...stateRef.current, primaryLms });
    setSelected(undefined);
    setPeriod(undefined);
    try {
      if (!(await persist((current) => ({ ...current, primaryLms })))) {
        apply({ ...stateRef.current, primaryLms: before });
      }
    } catch (e) {
      apply({ ...stateRef.current, primaryLms: before });
      throw e;
    } finally {
      setSwitchingLms(false);
    }
  }
  const carmenConnection = (
    <PortalConnection
      provider="carmen"
      status={status?.portals?.carmen}
      refreshStatus={refreshStatus}
      disabled={!status?.authenticated || busy}
      open={setupStage === "carmen" || openConnections.carmen}
      onToggle={(open) => {
        if (!setupStage) disclose("carmen", open);
      }}
      signIn={portalSignIns.carmen}
      onSignInChange={(next) =>
        setPortalSignIns((previous) => ({
          ...previous,
          carmen:
            typeof next === "function"
              ? next(previous.carmen)
              : next,
        }))
      }
      signInWindow={carmenWindow}
      refresh={async () => {
        await flight.current?.catch(() => {});
        await refresh(undefined, true, "carmen");
      }}
    >
      <div className="portal-body">
        <label className="gpa-check">
          <input
            type="checkbox"
            role="switch"
            checked={usingCarmen}
            disabled={busy || switchingLms}
            onChange={(event) =>
              void switchLms(
                event.target.checked,
              ).catch((e) =>
                setError(requestFeedback(e)),
              )
            }
          />
          <span
            className="gpa-toggle-track"
            aria-hidden="true"
          />
          <span>Use Carmen as main LMS</span>
        </label>
      </div>
    </PortalConnection>
  );
  if (locked && status?.needsPassword) {
    return (
      <div className="onboarding-screen app-scroll" ref={app}>
        <main className="owner-setup-layout" ref={content}>
          <div className="owner-setup-heading">
            <img src="/icon-192.png" alt="" width="60" height="60" />
            <h1 ref={heading} tabIndex={-1}>Choose a password</h1>
            <p>You’ll use it to unlock your personal GradeViewer.</p>
          </div>
          <div className="settings-card">
            <ChoosePassword
              onComplete={async (keyboard) => {
                advanceSetup("open");
                await openAfterUnlock(keyboard);
              }}
              onAlreadySet={async () => {
                const remote = await api<Status>("status");
                if (remote.authenticated) await openAfterUnlock(false);
                else if (!remote.needsPassword) {
                  setError(requestFeedback(new RequestError("passwordAlreadySet")));
                  setStatus((current) => (current?.needsPassword ? remote : current));
                }
              }}
            />
          </div>
        </main>
      </div>
    );
  }
  if (starting) return null;
  return (
    <>
      {setupOpen && <div className="onboarding-screen" aria-hidden="true" />}
      {!setupOpen && <div
        className="app-scroll"
        ref={app}
        onInputCapture={(e) => {
          const form = (e.target as HTMLElement).closest("form");
          if (form) form.dataset.dirty = "true";
        }}
      >
        <div
          className={
            "app" +
            (tab === "profile" ? " settings-screen" : "") +
            (tab === "grades" && selected && gradesReady
              ? " course-screen"
              : "")
          }
        >
          {compact && navigationBar}
          <PullRefresh
            container={app}
            content={refreshContent}
            active={tab === "grades" && gradesReady}
            enabled={
              canRefresh &&
              tab === "grades" &&
              gradesReady &&
              !modal &&
              !finalOpen &&
              !install
            }
            refresh={() => refresh(undefined, true)}
          />
          <div className="refresh-content" ref={refreshContent}>
            <main ref={content}>
              <header
                className={
                  selected
                    ? "course-header"
                    : gradesHome
                      ? "grades-header"
                      : undefined
                }
              >
                {!compact && backButton}
                <div>
                  <h1 ref={heading} tabIndex={-1}>{screenTitle}</h1>
                </div>
                {!compact && closeButton}
                {!selected && (
                  <div className="header-actions">
                    {gradesHome &&
                      (!usingCarmen ? (
                        <GpaSummary
                          key={state.account}
                          courses={workspaceCourses}
                          settings={state.gpa}
                          save={saveDublinGpa}
                        />
                      ) : (
                        <GpaSummary
                          key={state.account + ":carmen"}
                          policy="osu"
                          courses={workspaceCourses}
                          settings={state.carmenGpa}
                          save={saveCarmenGpa}
                        />
                      ))}
                    {!locked && (
                      <button
                        ref={desktopRefresh}
                        className="icon desktop-refresh"
                        aria-label="Refresh grades"
                        aria-busy={busy}
                        disabled={!canRefresh}
                        onClick={() =>
                          void refresh(undefined, true).catch(() => {})
                        }
                      >
                        <RefreshIcon size={24} loading={busy} />
                      </button>
                    )}
                  </div>
                )}
              </header>
              {error?.tone === "error" && !offlineGrades && (
                  <p role="alert" className="notice error">
                    {error.message}
                  </p>
                )}
              {visibilityError && (
                <p role="status" className="notice">
                  {visibilityError}
                </p>
              )}
              {refreshStrip}
              {gradesHome &&
                status?.authenticated &&
                !offline &&
                !migrationDismissed && (
                  <div className="migration-banner" role="region" aria-label="GradeViewer migration">
                    <span>
                      <strong>GradeViewer moved</strong> — export your backup and
                      switch in 30 seconds.
                    </span>
                    <div className="migration-banner-actions">
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => setMigrationOpen(true)}
                      >
                        Move now
                      </button>
                      <button
                        type="button"
                        className="icon"
                        aria-label="Dismiss migration notice"
                        onClick={() => {
                          setMigrationDismissed(true);
                          try {
                            localStorage.setItem(
                              MIGRATION_BANNER_DISMISSED_KEY,
                              "1",
                            );
                          } catch {}
                        }}
                      >
                        <X size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}
              {tab === "grades" && !offline && campusNeedsSignIn && (
                <div className="refresh-status campus-sign-in">
                  <span role="status">Infinite Campus sign-in needed.</span>
                  <button
                    onClick={() => {
                      disclose("campus", true);
                      setTab("profile");
                    }}
                  >
                    Connection settings
                  </button>
                </div>
              )}
              <div
                className={
                  tab === "profile"
                    ? "profile"
                    : course && view === "detail"
                      ? "course-detail"
                      : undefined
                }
              >
                {tab === "profile" ? (
                  <>
                    <div className="settings-layout">
                      <div className="settings-column settings-connections">
                        {locked ? (
                          <section className="settings-group">
                            <h2>Unlock GradeViewer</h2>
                            {status?.sunset && (
                              <div className="migration-banner" role="region" aria-label="GradeViewer moved">
                                <span>
                                  <strong>GradeViewer has moved.</strong> Unlock
                                  to export history graphs or disconnect this old
                                  copy, or start fresh on the new app.
                                </span>
                                <a
                                  className="secondary migration-link-btn"
                                  href={HOSTED_APP_URL}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                >
                                  Open new GradeViewer
                                </a>
                              </div>
                            )}
                            <div className="settings-card">
                              <div
                                className="connection-card-surface"
                                aria-hidden="true"
                              >
                                <div className="connection-card-surface-clip">
                                  <div className="connection-card-surface-fill" />
                                </div>
                              </div>
                              <Unlock
                                onUnlock={async (password, keyboard) => {
                                  await api("login", { password });
                                  await openAfterUnlock(keyboard);
                                }}
                              />
                            </div>
                          </section>
                        ) : (
                          <section className="settings-group">
                            <h2 id="connections-heading" tabIndex={-1}>
                              Connections
                            </h2>
                            <div className="settings-card">
                              <div
                                className="connection-card-surface"
                                aria-hidden="true"
                              >
                                <div className="connection-card-surface-clip">
                                  <div className="connection-card-surface-fill" />
                                </div>
                              </div>
                              {!usingCarmen && (
                                <>
                                  {schoologyConnected ? (
                                    <ConnectionDisclosure
                                      title="Schoology"
                                      icon={<User size={20} aria-hidden="true" />}
                                      label={
                                        schoologyHealth === "offline"
                                          ? "Offline"
                                          : schoologyHealth === "unavailable"
                                            ? "Unavailable"
                                            : schoologyHealth === "reconnect"
                                              ? "Reconnect"
                                              : schoologyHealth === "failed"
                                                ? "Check failed"
                                                : schoologyHealth === "verified"
                                                  ? "Connected"
                                                  : busy
                                                  ? "Checking…"
                                                  : "Keys saved"
                                      }
                                      tone={
                                        schoologyHealth === "verified"
                                          ? "connected"
                                          : schoologyHealth === "failed" ||
                                              schoologyHealth === "reconnect"
                                            ? "error"
                                            : "neutral"
                                      }
                                      open={openConnections.schoology}
                                      onToggle={(open) =>
                                        disclose("schoology", open)
                                      }
                                    >
                                      {(schoologyHealth === "offline" || schoologyHealth === "unavailable") && (
                                        <p className="schoology-offline-note">
                                          Your Schoology connection is saved.
                                          Check again when you have a
                                          connection.
                                        </p>
                                      )}
                                      {status?.authenticated && schoologyForm}
                                    </ConnectionDisclosure>
                                  ) : (
                                    <>
                                      <div className="connection-heading">
                                        <span className="settings-icon">
                                          <User size={20} aria-hidden="true" />
                                        </span>
                                        <span className="connection-labels">
                                          <strong>Schoology</strong>
                                          <span
                                            className="connection"
                                            data-health="neutral"
                                          >
                                            <span className="status-dot" />
                                            Set up
                                          </span>
                                        </span>
                                      </div>
                                      {!setupOpen && schoologyForm}
                                    </>
                                  )}
                                  <PortalConnection
                                    status={status?.portals?.campus}
                                    saveSelection={saveCampusSelection}
                                    refreshStatus={refreshStatus}
                                    disabled={!schoologyConnected}
                                    open={openConnections.campus}
                                    onToggle={(open) => disclose("campus", open)}
                                    signIn={portalSignIns.campus}
                                    onSignInChange={(next) =>
                                      setPortalSignIns((previous) => ({
                                        ...previous,
                                        campus:
                                          typeof next === "function"
                                            ? next(previous.campus)
                                            : next,
                                      }))
                                    }
                                    signInWindow={campusWindow}
                                    refresh={async () => {
                                      await flight.current?.catch(() => {});
                                      await refresh(undefined, true, "campus");
                                    }}
                                  />
                                </>
                              )}
                              {carmenConnection}
                            </div>
                          </section>
                        )}
                        <section className="settings-group">
                          <h2>Preferences</h2>
                          <AppearanceSettings appearance={appearance} />
                        </section>
                        {!locked &&
                          !usingCarmen &&
                          hiddenSchoology.length > 0 && (
                            <section className="settings-group hidden-courses">
                              <h2 id="hidden-courses-heading" tabIndex={-1}>
                                Hidden Schoology courses
                              </h2>
                              <div className="settings-card hidden-course-card">
                                <p className="settings-description">
                                  {state.schoologyVisibility
                                    ? "Hidden from Grades and GPA across your devices. Restore at any time."
                                    : "Saved on this device. Connect to sync your hidden courses."}
                                </p>
                                {hiddenSchoology.map((c) => (
                                  <div
                                    className="hidden-course"
                                    key={physicalKey(c)}
                                    data-course-id={physicalKey(c)}
                                  >
                                    <span className="hidden-course-name">
                                      <strong>{c.title}</strong>
                                      {c.teacher && <small>{c.teacher}</small>}
                                    </span>
                                    <button
                                      className="secondary"
                                      aria-label={"Restore " + c.title}
                                      disabled={
                                        busy ||
                                        visibilitySaving ||
                                        !(
                                          status?.schoologyVisibility ||
                                          state.schoologyVisibility
                                        )
                                      }
                                      aria-busy={visibilitySaving}
                                      onClick={(event) =>
                                        void setSchoologyHidden(
                                          c,
                                          false,
                                          event.detail === 0,
                                        )
                                      }
                                    >
                                      Restore
                                    </button>
                                  </div>
                                ))}
                              </div>
                            </section>
                          )}
                      </div>
                      <div className="settings-column settings-preferences">
                        {!locked && (
                          <section className="settings-group app-actions">
                            <h2>Security</h2>
                            <div className="settings-card">
                              <button
                                disabled={!status?.authenticated || busy}
                                onClick={(event) => {
                                  event.currentTarget.focus({ preventScroll: true });
                                  setPasswordChanged(false);
                                  setChangingPassword(true);
                                }}
                              >
                                <KeyRound size={18} aria-hidden="true" /> Change
                                app password
                                <ChevronRight size={17} aria-hidden="true" />
                              </button>
                              {(status?.authenticated || cachedUnlocked) && (
                                <button
                                  className="secondary"
                                  onClick={async (event) => {
                                    const keyboard = event.detail === 0;
                                    try {
                                      closePortalSignIns();
                                      invalidateRefresh();
                                      await repository.lock();
                                      if (keyboard) nextFocus.current = 'input[name="password"]';
                                      hideCache();
                                      app.current?.scrollTo({
                                        top: 0,
                                        behavior: "instant",
                                      });
                                      broadcast("locked");
                                      await api("logout", {});
                                    } catch (e) {
                                      setError(requestFeedback(e));
                                    }
                                  }}
                                >
                                  <LockKeyhole size={18} aria-hidden="true" />{" "}
                                  Lock app
                                </button>
                              )}
                            </div>
                            {passwordChanged && (
                              <p className="settings-note" role="status">
                                App password changed.
                              </p>
                            )}
                          </section>
                        )}
                        {status?.authenticated && (
                          <section className="settings-group app-actions">
                            <h2>App data</h2>
                            <div className="settings-card">
                              <button
                                className="secondary"
                                disabled={busy}
                                onClick={() => setMigrationOpen(true)}
                              >
                                <ArrowRight size={18} aria-hidden="true" /> Move
                                to new GradeViewer
                              </button>
                              <button className="secondary danger" disabled={busy} onClick={() => setResetOpen(true)}>
                                <Trash2 size={18} aria-hidden="true" /> Reset app data
                              </button>
                            </div>
                          </section>
                        )}
                        <section className="settings-group personal-site">
                          <h2>Your personal website</h2>
                          <div className="settings-card site-card">
                            <div className="site-heading">
                              <span className="settings-icon">
                                <Globe size={20} aria-hidden="true" />
                              </span>
                              <strong>Your app address</strong>
                            </div>
                            <label>
                              <span className="sr-only">Website address</span>
                              <input
                                readOnly
                                value={location.origin}
                                onFocus={(e) => e.target.select()}
                              />
                            </label>
                            <div className="button-row">
                              <button
                                className="secondary"
                                aria-label="Copy address"
                                onClick={async () => {
                                  try {
                                    await navigator.clipboard.writeText(
                                      location.origin,
                                    );
                                    setCopied(true);
                                    setSiteCopyMessage("");
                                  } catch {
                                    setCopied(false);
                                    setSiteCopyMessage(
                                      "Select the website address above and copy it.",
                                    );
                                  }
                                }}
                              >
                                {copied ? (
                                  <Check size={17} aria-hidden="true" />
                                ) : (
                                  <Copy size={17} aria-hidden="true" />
                                )}{" "}
                                {copied ? "Copied" : "Copy address"}
                              </button>
                              <a
                                className="secondary"
                                href={location.origin}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <ExternalLink size={16} aria-hidden="true" /> Open
                              </a>
                            </div>
                            <p
                              className={
                                siteCopyMessage ? "site-feedback muted" : "sr-only"
                              }
                              role="status"
                              aria-live="polite"
                            >
                              {copied ? "Address copied." : siteCopyMessage}
                            </p>
                            <button
                              className="settings-action"
                              onClick={(event) => {
                                event.currentTarget.focus({
                                  preventScroll: true,
                                });
                                setInstall(true);
                              }}
                            >
                              <Download size={18} aria-hidden="true" /> Add to
                              Home Screen{" "}
                              <ChevronRight size={17} aria-hidden="true" />
                            </button>
                          </div>
                        </section>
                        <section className="settings-group app-actions">
                          <h2>App</h2>
                          <div className="settings-card">
                            <div className="app-update-row">
                              <span
                                className="app-update-icon"
                                aria-hidden="true"
                              >
                                {updateBusy ? (
                                  <LoadingIndicator size={18} />
                                ) : (
                                  <Download size={18} />
                                )}
                              </span>
                              <div className="app-update-copy">
                                {!update && (
                                  <button
                                    className="update-action"
                                    aria-disabled={updateBusy || !!modal}
                                    onClick={() => {
                                      if (!updateBusy && !modal) void checkUpdates();
                                    }}
                                    aria-busy={updateBusy}
                                    aria-label={updateProgress ? "Preparing update" : "Check for updates"}
                                  >
                                    {updateProgress ? "Preparing" : "Check"}
                                  </button>
                                )}
                                <strong>App updates</strong>
                                <div className="update-feedback">
                                  <p className="update-result" role="status">
                                    {update
                                      ? "Updated automatically. This window will use the new version next time it opens."
                                        : checkingUpdate
                                          ? "Checking for updates…"
                                          : updateProgress
                                            ? updatingProgressMessage(
                                                updateProgress.version,
                                                updateProgress.phase,
                                              )
                                            : updateMessage ||
                                              `Version ${version}`}
                                  </p>
                                  {status?.authenticated &&
                                    !update &&
                                    !updateBusy &&
                                    updateWorkflowUrl && (
                                      <a
                                        href={updateWorkflowUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                      >
                                        Run update on GitHub
                                        <ExternalLink
                                          size={14}
                                          aria-hidden="true"
                                        />
                                      </a>
                                    )}
                                  {status?.authenticated &&
                                    !update && !updateBusy &&
                                    installation?.automation === "installed" && githubUpdates && (
                                      <button type="button" onClick={() => {
                                        if (githubUpdates.connected) void disconnectGitHubUpdates();
                                        else connectGitHubUpdates();
                                      }}>
                                        {githubUpdates.connected ? "Disconnect GitHub" : "Connect GitHub"}
                                      </button>
                                    )}
                                </div>
                              </div>
                            </div>
                            {(status?.authenticated || cachedUnlocked) && (
                              <button
                                className="secondary full"
                                disabled={!canRefresh}
                                aria-busy={busy}
                                onClick={() =>
                                  void refresh(undefined, true).catch(() => {})
                                }
                              >
                                <RefreshIcon size={18} loading={busy} /> Refresh
                                grades
                              </button>
                            )}
                          </div>
                        </section>
                      </div>
                    </div>
                    {installation?.automation === "missing" && (
                      <p className="settings-note" role="status">
                        Automatic updates need a one-time setup repair.{" "}
                        <a
                          href="https://github.com/fiukewhfkje/GradeViewer/blob/main/docs/AUTOMATIC_UPDATES.md"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Setup guide
                        </a>
                      </p>
                    )}
                  </>
                ) : !gradesReady ? (
                  busy ? (
                    <div className="gate" role="status">
                      <LoadingIndicator size={28} />
                      <span>Loading grades…</span>
                    </div>
                  ) : offline || error?.tone === "site-unavailable" || error?.tone === "portal-offline" ? (
                    <div className="gate offline" role="status">
                      <WifiOff size={26} aria-hidden="true" />
                      <h2>Can’t connect right now</h2>
                      <p>{error?.tone === "portal-offline"
                        ? error.message
                        : "Try again when the connection is available."}</p>
                      <button
                        className="secondary"
                        disabled={deadline > Date.now()}
                        onClick={() =>
                          void refresh(undefined, true).catch(() => {})
                        }
                      >
                        Retry
                      </button>
                    </div>
                  ) : (
                    <div className="gate">
                      <>
                        <h2>
                          {locked && status
                            ? "Unlock GradeViewer"
                            : "Fresh grades unavailable"}
                        </h2>
                        <p>
                          {locked && status
                            ? "Unlock GradeViewer in Settings to see your grades."
                            : hasSavedGrades(state)
                              ? "Your saved data is retained. Retry or check your connection in Settings."
                              : "Retry to load grades or check your connection in Settings."}
                        </p>
                        <button
                          className="primary"
                          disabled={!(locked && status) && deadline > Date.now()}
                          onClick={() => {
                            if (locked && status) {
                              nextFocus.current = 'input[name="password"]';
                              setTab("profile");
                            } else void refresh(undefined, true).catch(() => {});
                          }}
                        >
                          {locked && status ? "Open Settings" : "Retry"}
                        </button>
                      </>
                    </div>
                  )
                ) : !course || !courseGrades ? (
                  displayedCourses.length > 0 ? (
                    <div
                      className="courses"
                      data-density={appearance.courseDensity}
                      data-layout={appearance.courseLayout}
                    >
                      {displayedCourses.map((c, index) => {
                        const meta = courseMeta.get(c.id),
                          grade = meta?.overall.grade ?? c.grade,
                          age = meta?.age;
                        return (
                          <button
                            className="course row"
                            key={c.id}
                            data-course-id={c.id}
                            style={{
                              animationDelay: `${Math.min(index, 7) * 18}ms`,
                            }}
                            onClick={() => choose(c, "list")}
                          >
                            <div className="row-text">
                              <strong>{c.title}</strong>
                              {age && (
                                <small
                                  className={
                                    age.fresh ? "updated fresh" : "updated"
                                  }
                                >
                                  <UpdatedAge age={age} />
                                </small>
                              )}
                            </div>
                            <Grade
                              {...grade}
                              order={gradeOrder}
                              dublinLetter={isSchoology(c) ? "derived" : listDublinFallback}
                            />
                            <ChevronRight size={22} aria-hidden="true" />
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="gate">
                      <h2>
                        {usingCarmen
                          ? "No Carmen grades yet"
                          : hasSavedGrades(state)
                            ? "No courses shown"
                            : "No grades yet"}
                      </h2>
                      {usingCarmen && (
                        <p>
                          {status?.portals?.carmen?.connected
                            ? "The connection can still be checked in Settings even when your course list is empty."
                            : "Connect CarmenCanvas in Settings to start the session experiment."}
                        </p>
                      )}
                      {!usingCarmen && hiddenSchoology.length > 0 && (
                        <p>
                          Restore a hidden Schoology course in Settings to show
                          it here.
                        </p>
                      )}
                      <button
                        className="primary"
                        onClick={() => {
                          if (!usingCarmen && hiddenSchoology.length > 0)
                            nextFocus.current = "#hidden-courses-heading";
                          setTab("profile");
                        }}
                      >
                        Open Settings
                      </button>
                    </div>
                  )
                ) : view === "assignments" ? (
                  <>
                    <PeriodPills
                      periods={assignmentPeriods(
                        original ?? course,
                        activeSiblings,
                      )}
                      active={course.id}
                      select={(id) => {
                        if (id === period) return;
                        setCategories(new Map());
                        setPeriod(id);
                      }}
                    />
                    <div className="quarter-body" ref={quarterBody}>
                      {summary(course, true, courseGrades)}
                      {groupedAssignments(course, selectedCourseArchived)}
                      {exams(course, activeSiblings).map((exam) => (
                        <section key={exam.id}>
                          <div className="section-heading">
                            <h2>Exam</h2>
                            {(exam.grade.percent !== undefined ||
                              exam.grade.letter) && (
                              <Grade
                                {...exam.grade}
                                order={gradeOrder}
                                dublinLetter={isSchoology(exam) ? "derived" : undefined}
                              />
                            )}
                          </div>
                          <div className="exam-card">{list(exam, true, true)}</div>
                        </section>
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="course-overview">
                      {summary(course, false, courseGrades)}
                      <GradeGraph
                        key={course.id}
                        course={course}
                        all={activeSiblings}
                      />
                    </div>
                    <section className="recent-assignments">
                      <h2>Recently graded</h2>
                      <div className="recent-card">
                        {list(course, false, selectedCourseArchived)}
                      </div>
                      <div className="detail-actions">
                        <button
                          className="primary view-all"
                          onClick={() => showAssignments(course, ".view-all")}
                        >
                          View All Assignments{" "}
                          <ArrowRight size={20} aria-hidden="true" />
                        </button>
                        <button
                          className="secondary"
                          onClick={(event) => {
                            event.currentTarget.focus({ preventScroll: true });
                            setFinalOpen(true);
                          }}
                        >
                          Final Grade Calculator
                        </button>
                      </div>
                    </section>
                  </>
                )}
              </div>
            </main>
          </div>
          <footer>
            <img
              className="sidebar-brand"
              src="/icon-192.png"
              alt=""
              width={56}
              height={56}
            />
            <nav
              className="primary-nav"
              data-tab={tab}
              aria-label="Main navigation"
            >
              <button
                className={tab === "grades" ? "active" : ""}
                aria-label="Grades"
                aria-pressed={tab === "grades"}
                onClick={(event) => navigate("grades", event.detail === 0)}
              >
                <span className="tab-grade">A+</span>
                <span>Grades</span>
              </button>
              <button
                className={tab === "profile" ? "active" : ""}
                aria-label="Settings"
                aria-pressed={tab === "profile"}
                onClick={(event) => navigate("profile", event.detail === 0)}
              >
                <Settings strokeWidth={1.85} aria-hidden="true" />
                <span>Settings</span>
              </button>
            </nav>
            {gradesReady && displayedCourses.length > 0 && (
              <div className="sidebar-courses">
                <span className="sidebar-label">Your courses</span>
                {displayedCourses.map((c) => {
                  const grade = courseMeta.get(c.id)?.overall.grade ?? c.grade;
                  return (
                    <button
                      key={c.id}
                      data-course-id={c.id}
                      aria-current={
                        tab === "grades" && selected === c.id
                          ? "page"
                          : undefined
                      }
                      onClick={() => {
                        setTab("grades");
                        choose(c, "sidebar");
                      }}
                    >
                      <span>{c.title}</span>
                      <Grade
                        {...grade}
                        order={gradeOrder}
                        dublinLetter={isSchoology(c) ? "derived" : listDublinFallback}
                      />
                    </button>
                  );
                })}
              </div>
            )}
          </footer>
        </div>
      </div>}
      {setupStage && setupStage !== "install" && !githubUpdate && (
        <SetupGuide
          connected={!!status?.connected}
          busy={busy}
          connection={
            <>
              {schoologyForm}
            </>
          }
          courseStep={(setupStage === "open" || setupStage === "courses") && schoologyConnected ? (
            <SetupCourses
              courses={state.courses}
              hidden={state.hiddenSchoology ?? []}
              visibilitySaving={visibilitySaving}
              visibilityError={visibilityError}
              setHidden={(course, hidden) => setSchoologyHidden(course, hidden, false)}
              gpa={state.gpa}
              saveGpa={saveDublinGpa}
              next={() => advanceSetup("appearance")}
            />
          ) : undefined}
          carmen={setupStage === "carmen" ? carmenConnection : undefined}
          backToSchoology={() => advanceSetup("open")}
          appearance={appearance}
          updateStep={setupStage === "updates"}
          openUpdates={canConnectSetupUpdates ? () => advanceSetup("updates") : undefined}
          connectUpdates={canConnectSetupUpdates ? connectGitHubUpdates : undefined}
          openCarmen={() => advanceSetup("carmen")}
          install={() => advanceSetup("install")}
        />
      )}
      {gradesReady && finalOpen && courseGrades && (
        <Dialog title="Final grade" close={() => setFinalOpen(false)}>
          <FinalCalculator
            course={courseGrades.base}
            whatIfPercent={courseGrades.overallProjection?.percent}
          />
        </Dialog>
      )}
      {gradesReady && modal && modalCourse && (
        <ScoreDialog
          key={
            modal.courseId +
            ":" +
            (modal.kind === "edit" ? modal.assignment.id : modal.category?.id)
          }
          modal={modal}
          scenario={scenario(modalCourse)}
          close={dismissScoreDialog}
          save={(edit) =>
            saveScenario(
              modalCourse,
              edit,
              true,
              modal.kind === "add"
                ? () => setCategoryOpen(modal.groupId, true)
                : undefined,
            )
          }
        />
      )}
      {changingPassword && !locked && (
        <PasswordChange
          close={() => setChangingPassword(false)}
          changed={(expires) => {
            void repository
              .rememberAccess(stateRef.current.account, expires)
              .catch(() => {});
            setStatus(
              (previous) =>
                previous && { ...previous, sessionExpires: expires },
            );
            setChangingPassword(false);
            setPasswordChanged(true);
          }}
        />
      )}
      {githubUpdate && status?.authenticated && (
        <GitHubUpdateDialog
          github={githubUpdate.github}
          close={() => setGitHubUpdate(undefined)}
          connected={() => {
            const dispatch = {
              configured: true,
              workflowUrl: githubUpdate.workflowUrl,
              github: { ...githubUpdate.github, connected: true },
            };
            if (setupStage === "updates") advanceSetup("install");
            else nextFocus.current = ".update-action";
            setUpdateDispatch(dispatch);
            setGitHubUpdate(undefined);
            void checkUpdates(dispatch);
          }}
        />
      )}
      {(migrationOpen || (status?.authenticated && status?.sunset)) && (
        <MigrationExport
          blocking={Boolean(status?.sunset)}
          connected={Boolean(status?.connected)}
          workflowUrl={status?.updateDispatch?.workflowUrl}
          onCleanupOldCopy={async () => {
            const wasSunset = Boolean(status?.sunset);
            await api("disconnect", {});
            closePortalSignIns();
            apply(emptyState());
            await repository.clear();
            if (wasSunset) {
              setMigrationOpen(true);
              hideCache({
                authenticated: false,
                connected: false,
                sunset: true,
              });
            } else {
              setStatus((prev) =>
                prev
                  ? {
                      ...prev,
                      connected: false,
                      schoologyConnected: false,
                      account: undefined,
                      portals: undefined,
                    }
                  : prev,
              );
            }
            broadcast("disconnect");
          }}
          close={() => {
            setMigrationOpen(false);
            if (!stateRef.current.account && !status?.connected) hideCache();
          }}
        />
      )}
      {resetOpen && status?.authenticated && (
        <ResetAppData close={() => setResetOpen(false)} reset={resetAppData} />
      )}
      {(install || setupStage === "install") && (
        <Dialog
          title="Add to Home Screen"
          closeRef={closeInstall}
          dismissible={setupStage !== "install"}
          hideClose={setupStage === "install"}
          close={() => {
            if (setupStage === "install") finishSetup();
            else setInstall(false);
          }}
        >
          <div className="install-shell">
            <div className="install-body" tabIndex={0}>
              <div className="bookmark-reminder">
                <span className="settings-icon" aria-hidden="true">
                  <Bookmark size={18} />
                </span>
                <div>
                  <strong>Bookmark this page</strong>
                  <p className="muted">
                    Save your personal address so you can find GradeViewer again.
                    You can also copy it from Settings.
                  </p>
                </div>
              </div>
              {desktopInstall && (
                <>
                  <h3>On your computer</h3>
                  <p>In Chrome or Edge, use your browser’s install option if available. On macOS Safari, choose <strong>File → Add to Dock</strong>.</p>
                </>
              )}
              {prompt && (
                <button
                  className="primary full"
                  onClick={async () => {
                    await prompt.prompt();
                    await prompt.userChoice;
                    setPrompt(undefined);
                  }}
                >
                  Install GradeViewer
                </button>
              )}
              <h3>iPhone / iPad</h3>
              <p>
                Open your GradeViewer address in Safari. Tap{" "}
                <strong>Share → Add to Home Screen</strong>. Tap{" "}
                <strong>View More</strong> if you don’t see it. Turn on{" "}
                <strong>Open as Web App</strong> if shown, then tap <strong>Add</strong>.
              </p>
              <h3>Android</h3>
              <p>
                Open your GradeViewer address in Chrome. Tap the <strong>⋮ menu</strong>,
                then <strong>Add to Home screen</strong> or <strong>Install app</strong>.
              </p>
              <p className="muted">
                Use the same website address on each device. You may need to
                unlock again after installation. Each browser keeps its own grade
                history and local edits.
              </p>
            </div>
            {setupStage === "install" && (
              <button
                className="primary full"
                onClick={() => closeInstall.current?.(true)}
              >
                {status?.connected ? "View my grades" : "Finish setup"}
              </button>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}
