import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  School,
  ChevronDown,
  ChevronRight,
  LogIn,
  ListChecks,
  ExternalLink,
  WifiOff,
} from "lucide-react";
import {
  api as request,
  requestFeedback,
  type RequestFeedback,
  RequestError,
  type PortalStatus,
} from "./api";
import type { CampusChoice } from "./core/campus";
import { usePortalHealth, type ConnectionTone } from "./portal-health";
import { CarmenReport } from "./CarmenReport";
import { LoadingIndicator } from "./LoadingIndicator";
import { useDisclosureMotion } from "./useDisclosureMotion";

type PortalLogin = { url: string; expires: number; attempt?: string };
export type PortalSignIn = { login?: PortalLogin; opened: boolean };
type SignInProgress =
  { state: "waiting" } | { state: "connected"; firstConnection: boolean };

export function ConnectionDisclosure({
  title,
  icon,
  label,
  tone = "neutral",
  open,
  onToggle,
  lockedOpen = false,
  className = "",
  experimental = false,
  children,
}: {
  title: string;
  icon: ReactNode;
  label: string;
  tone?: ConnectionTone;
  open: boolean;
  onToggle: (open: boolean) => void;
  lockedOpen?: boolean;
  className?: string;
  experimental?: boolean;
  children: ReactNode;
}) {
  const disclosure = useDisclosureMotion(lockedOpen ? true : open, onToggle);
  if (lockedOpen) {
    return (
      <div className={"settings-provider " + className}>
        <div className="connection-heading">
          <span className="settings-icon">{icon}</span>
          <span className="connection-labels">
            <strong>
              {title}
              {experimental && (
                <small className="carmen-label">Experimental</small>
              )}
            </strong>
            <span className="connection" data-health={tone}>
              <span className="status-dot" />
              {label}
            </span>
          </span>
        </div>
        <div className="connection-body">{children}</div>
      </div>
    );
  }
  return (
    <details className={"settings-provider " + className} ref={disclosure.ref}>
      <summary
        className="connection-heading"
        aria-expanded={open}
        onClick={disclosure.toggle}
      >
        <span className="settings-icon">{icon}</span>
        <span className="connection-labels">
          <strong>
            {title}
            {experimental && (
              <small className="carmen-label">Experimental</small>
            )}
          </strong>
          <span className="connection" data-health={tone}>
            <span className="status-dot" />
            {label}
          </span>
        </span>
        <span className="provider-chevron" aria-hidden="true">
          <ChevronDown size={16} />
        </span>
      </summary>
      <div className="connection-content">
        <div className="connection-reveal">
          <div className="connection-body">{children}</div>
        </div>
      </div>
    </details>
  );
}

export function PortalConnection({
  status,
  disabled,
  refresh,
  onConnected,
  provider = "campus",
  refreshStatus = refresh,
  saveSelection,
  open,
  onToggle,
  lockedOpen = false,
  disabledLabel,
  signIn,
  onSignInChange,
  signInWindow,
  children,
}: {
  provider?: "campus" | "carmen";
  status?: PortalStatus;
  disabled: boolean;
  refresh: () => Promise<void>;
  onConnected?: () => Promise<void>;
  refreshStatus?: () => Promise<void>;
  saveSelection?: (selected: string[]) => Promise<void>;
  open: boolean;
  onToggle: (open: boolean) => void;
  lockedOpen?: boolean;
  disabledLabel?: string;
  signIn: PortalSignIn;
  onSignInChange: (
    next: PortalSignIn | ((prev: PortalSignIn) => PortalSignIn),
  ) => void;
  signInWindow: RefObject<Window | null>;
  children?: ReactNode;
}) {
  const carmen = provider === "carmen",
    title = carmen ? "CarmenCanvas" : "Infinite Campus";
  const api = <T,>(path: string, data?: unknown) =>
    request<T>(path.replace("campus/", provider + "/"), data);
  const [working, setWorking] = useState(""),
    [message, setMessage] = useState<RequestFeedback>(),
    [courses, setCourses] = useState<CampusChoice[]>(),
    [choosing, setChoosing] = useState(false),
    [selected, setSelected] = useState(status?.selected ?? []);
  const workingOwner = useRef(false);
  const openSignInLink = useRef<HTMLAnchorElement>(null);
  const connectButton = useRef<HTMLButtonElement>(null);
  const pickerHeading = useRef<HTMLHeadingElement>(null);
  const choicesButton = useRef<HTMLButtonElement>(null);
  const focus = useRef<"open" | "connect" | "picker" | "choices">(undefined);
  const { login, opened: signInOpened } = signIn;
  const busy = !!working;
  useLayoutEffect(() => {
    if (!focus.current) return;
    const targets = {
      open: openSignInLink.current,
      connect: connectButton.current,
      picker: pickerHeading.current,
      choices: choicesButton.current,
    };
    const target = targets[focus.current];
    if (target && !(target instanceof HTMLButtonElement && target.disabled)) {
      focus.current = undefined;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  });
  const health = usePortalHealth(
    status,
    disabled || busy,
    refreshStatus,
    provider,
  );
  const needsReconnect = health.tone === "error";
  async function run(task: () => Promise<void>, label = "Working…") {
    if (workingOwner.current) return;
    workingOwner.current = true;
    setWorking(label);
    setMessage(undefined);
    try {
      await task();
    } catch (e) {
      if (
        e instanceof RequestError &&
        (e.code === "portalSignInRequired" ||
          e.code === "portalPasswordChanged" ||
          e.code === "portalAccountChanged")
      ) {
        setChoosing(false);
        const current = await refreshStatus().then(
          () => true,
          () => false,
        );
        if (current && !carmen && e.code === "portalSignInRequired") return;
      }
      setMessage(requestFeedback(e));
    } finally {
      workingOwner.current = false;
      setWorking("");
    }
  }
  async function choices() {
    if (!choosing) focus.current = "picker";
    setChoosing(true);
    setSelected(status?.selected ?? []);
    if (courses !== undefined) return;
    const r = await api<{ courses: CampusChoice[]; selected: string[] }>(
      "campus/courses",
      {},
    );
    setCourses(r.courses);
    setSelected(r.selected);
  }
  function closePicker() {
    focus.current = "choices";
    setChoosing(false);
  }
  function closeSignIn() {
    signInWindow.current?.close();
    signInWindow.current = null;
    onSignInChange({ login: undefined, opened: false });
  }
  async function completeConnection(firstConnection: boolean) {
    closeSignIn();
    try {
      if (!carmen && firstConnection) await choices();
    } finally {
      await refresh();
    }
    await onConnected?.();
  }
  const finishAutomatically = useEffectEvent((firstConnection: boolean) =>
    run(() => completeConnection(firstConnection)),
  );
  useEffect(() => {
    if (!login?.attempt || message || busy) return;
    const attempt = login.attempt;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const result = await api<SignInProgress>("campus/progress", {
          attempt,
        });
        if (!active) return;
        if (result.state === "connected")
          await finishAutomatically(result.firstConnection);
        else timer = setTimeout(check, 2000);
      } catch (error) {
        if (!active) return;
        if (
          error instanceof RequestError &&
          error.code === "portalSignInExpired"
        )
          closeSignIn();
        setMessage(requestFeedback(error));
        if (carmen) await refreshStatus().catch(() => {});
      }
    }
    void check();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [login, message, busy]);

  async function start() {
    onSignInChange({ login: undefined, opened: false });
    const pending = await api<PortalLogin>("campus/start", {});
    setCourses(undefined);
    setChoosing(false);
    focus.current = "open";
    onSignInChange({ login: pending, opened: false });
  }
  const count = status?.selected.length ?? 0;
  const phoneSignIn = !disabled && (
    <p className="portal-description portal-phone-sign-in">
      Use a computer to sign in if the phone keyboard doesn’t open. Then reopen
      GradeViewer here to use the same connection.
    </p>
  );
  return (
    <ConnectionDisclosure
      title={title}
      icon={<School size={20} aria-hidden="true" />}
      className="portal-connection"
      experimental={carmen}
      tone={login ? "neutral" : health.tone}
      label={
        login
          ? signInOpened
            ? "Signing in…"
            : "Ready to sign in"
          : disabled && disabledLabel && !status?.connected
            ? disabledLabel
            : health.label
      }
      open={open}
      onToggle={onToggle}
      lockedOpen={lockedOpen}
    >
      <div className="portal-panels" aria-busy={busy}>
        {children}
        {login ? (
          <div className="portal-body">
            {phoneSignIn}
            <div className="portal-login-note">
              <LogIn size={22} aria-hidden="true" />
              <div>
                <strong>
                  {carmen
                    ? "Sign in to CarmenCanvas"
                    : "Sign in to Campus Student"}
                </strong>
                <p>
                  {carmen ? (
                    "Complete Ohio State sign-in in the other window. GradeViewer will verify the connection and close the temporary browser automatically."
                  ) : (
                    <>
                      Find your district and complete your school’s sign-in.
                      {login.attempt
                        ? " GradeViewer will verify the connection and close the temporary browser automatically."
                        : " Then return here to finish connecting."}
                    </>
                  )}
                </p>
              </div>
            </div>
            <div className="portal-actions">
              <a
                ref={openSignInLink}
                className="portal-command"
                href={login.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => {
                  onSignInChange((prev) => ({ ...prev, opened: true }));
                  if (
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  )
                    return;
                  const existing = signInWindow.current;
                  if (existing && !existing.closed) {
                    event.preventDefault();
                    existing.focus();
                    return;
                  }
                  const popup = window.open("about:blank", "_blank");
                  if (!popup) return;
                  event.preventDefault();
                  popup.opener = null;
                  popup.location.replace(login.url);
                  signInWindow.current = popup;
                }}
              >
                {carmen ? "Open CarmenCanvas" : "Open Campus Student"}{" "}
                <ExternalLink size={15} aria-hidden="true" />
              </a>
              <button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api("campus/cancel", { attempt: login.attempt });
                    focus.current = "connect";
                    closeSignIn();
                    await refresh();
                  })
                }
              >
                Cancel sign-in
              </button>
              {(!login.attempt || message) && (
                <button
                  className="portal-command"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      if (login.attempt) {
                        const result = await api<SignInProgress>(
                          "campus/progress",
                          {
                            attempt: login.attempt,
                            retry: true,
                          },
                        );
                        if (result.state === "connected")
                          await completeConnection(result.firstConnection);
                      } else {
                        await api("campus/finish", {});
                        await completeConnection(!status?.connected);
                      }
                    })
                  }
                >
                  {login.attempt
                    ? "Retry connection check"
                    : "Finish connecting"}
                </button>
              )}
            </div>
          </div>
        ) : choosing ? (
          <div className="portal-body portal-selection">
            <form
              className="portal-selection-form"
              onChange={(e) => {
                e.currentTarget.dataset.dirty = "true";
              }}
              onSubmit={(e) => {
                e.preventDefault();
                if (
                  busy ||
                  disabled ||
                  courses === undefined ||
                  !saveSelection
                )
                  return;
                const form = e.currentTarget;
                void run(async () => {
                  await saveSelection(selected);
                  delete form.dataset.dirty;
                  closePicker();
                  await refresh();
                }, "Saving IC courses…");
              }}
            >
              <div className="portal-selection-heading">
                <h3 ref={pickerHeading} tabIndex={-1}>
                  Choose your classes
                </h3>
                <span className="portal-count">
                  {selected.length} selected
                </span>
                <p>
                  Choose the classes you want from IC. If a class also appears
                  in Schoology, hide its Schoology copy from Course options to
                  avoid counting both toward GPA.
                </p>
              </div>
              <fieldset disabled={busy || disabled}>
                <legend className="sr-only">Include these IC classes</legend>
                <div className="portal-course-list">
                  {courses === undefined ? (
                    <p className="muted" role="status">
                      {busy
                        ? "Loading IC courses…"
                        : "IC courses couldn’t load."}
                    </p>
                  ) : courses.length ? (
                    courses.map((c) => (
                      <label className="gpa-check portal-course" key={c.id}>
                        <input
                          type="checkbox"
                          role="switch"
                          checked={selected.includes(c.id)}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setSelected((prev) =>
                              checked
                                ? [...prev, c.id]
                                : prev.filter((x) => x !== c.id),
                            );
                          }}
                        />
                        <span
                          className="gpa-toggle-track"
                          aria-hidden="true"
                        />
                        <span className="portal-course-name">
                          <strong>{c.title}</strong>
                          {c.teacher && <small>{c.teacher}</small>}
                        </span>
                      </label>
                    ))
                  ) : (
                    <p className="muted">No IC classes are available yet.</p>
                  )}
                </div>
              </fieldset>
              <div className="button-row">
                <button
                  type="button"
                  className="secondary"
                  disabled={busy && courses !== undefined}
                  onClick={(e) => {
                    if (e.currentTarget.form)
                      delete e.currentTarget.form.dataset.dirty;
                    closePicker();
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="primary"
                  disabled={busy || disabled || courses === undefined}
                >
                  Save IC courses
                </button>
                {!busy && courses === undefined && (
                  <button
                    type="button"
                    className="primary"
                    onClick={() => void run(choices, "Loading IC courses…")}
                  >
                    Retry loading courses
                  </button>
                )}
              </div>
            </form>
          </div>
        ) : status?.connected ? (
          <>
            {!carmen && !needsReconnect && (
              <button
                ref={choicesButton}
                className="settings-action portal-action"
                disabled={disabled || busy}
                aria-label="Choose IC courses"
                onClick={() => void run(choices, "Loading IC courses…")}
              >
                <ListChecks size={19} aria-hidden="true" />
                <span>
                  <strong>Choose IC courses</strong>
                  <small>
                    {count
                      ? `${count} ${count === 1 ? "class" : "classes"} included`
                      : "Choose the classes to add"}
                  </small>
                </span>
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            )}
            <div className="portal-body">
              {needsReconnect && phoneSignIn}
              {!carmen && needsReconnect && !message && (
                <p className="portal-reconnect-note" role="alert">
                  {status.recentOutage === "maintenance"
                    ? "Campus recently reported maintenance. Sign in again to resume grade updates."
                    : status.recentOutage === "unavailable"
                      ? "Campus recently stopped responding. This can happen during maintenance. Sign in again to refresh grades."
                      : "Sign in again to refresh grades. Your saved grades are still available."}
                </p>
              )}
              <div className="portal-actions">
                <button
                  ref={connectButton}
                  className="portal-command"
                  aria-label={`Reconnect ${title}`}
                  disabled={disabled || busy}
                  onClick={() =>
                    void run(start, "Preparing the sign-in browser…")
                  }
                >
                  <LogIn size={17} aria-hidden="true" />
                  Reconnect
                </button>
                <button
                  className="danger"
                  aria-label={`Disconnect ${title}`}
                  disabled={disabled || busy}
                  onClick={() =>
                    void run(async () => {
                      await api("campus/disconnect", {});
                      closeSignIn();
                      setCourses(undefined);
                      setChoosing(false);
                      await refresh();
                    })
                  }
                >
                  Disconnect
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="portal-body">
            <p className="portal-description">
              {carmen
                ? "Connect your Ohio State student courses with your regular school sign-in."
                : disabled
                  ? "Connect Schoology first to add Infinite Campus classes."
                  : "Find your district and sign in to add classes that only use Infinite Campus. The temporary sign-in browser closes when you finish."}
            </p>
            {phoneSignIn}
            <button
              ref={connectButton}
              className="primary portal-connect"
              disabled={disabled || busy}
              onClick={() => void run(start, "Preparing the sign-in browser…")}
            >
              <LogIn size={18} aria-hidden="true" />
              Connect {title}
            </button>
          </div>
        )}
        {carmen && (
          <CarmenReport
            available={!!status?.compatibilityReportAvailable}
            busy={busy || disabled}
          />
        )}
        {busy && !(choosing && courses === undefined) && (
          <div className="portal-progress" role="status">
            <LoadingIndicator size={16} /> {working}
          </div>
        )}
        {message && (
          <p
            className={`portal-notice ${message.tone}`}
            role={message.tone === "offline" ? "status" : "alert"}
          >
            {message.tone === "offline" && (
              <WifiOff size={16} aria-hidden="true" />
            )}
            {message.message}
          </p>
        )}
      </div>
    </ConnectionDisclosure>
  );
}
