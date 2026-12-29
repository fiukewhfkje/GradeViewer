import { useEffect, useState } from "react";
import {
  api,
  errorMessage,
  type AuthCapabilities,
  type InviteInspectResponse,
  type RequestCodeResponse,
  type Status,
  type VerifyCodeResponse,
} from "./api";

export function extractInviteHash(): string | undefined {
  return location.hash.match(/^#invite=([A-Za-z0-9_-]{20,128})$/)?.[1];
}

export function clearInviteHash() {
  if (!location.hash.startsWith("#invite=")) return;
  try {
    history.replaceState(history.state, "", location.pathname + location.search);
  } catch {}
  return true;
}

export function AuthScreen({
  auth: initialAuth,
  onSignedIn,
}: {
  auth?: AuthCapabilities;
  onSignedIn: (response: VerifyCodeResponse) => Promise<void> | void;
}) {
  const [inviteToken, setInviteToken] = useState<string | undefined>(() =>
    extractInviteHash(),
  );
  useEffect(() => {
    clearInviteHash();
  }, []);
  const [inviteInfo, setInviteInfo] = useState<InviteInspectResponse>();
  const [inviteChecking, setInviteChecking] = useState(() => Boolean(inviteToken));
  const [inviteError, setInviteError] = useState("");
  const [auth, setAuth] = useState<AuthCapabilities | undefined>(initialAuth);
  const [mode, setMode] = useState<"password" | "code">("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [request, setRequest] = useState<RequestCodeResponse>();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [until, setUntil] = useState(0);
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    if (initialAuth) setAuth(initialAuth);
  }, [initialAuth]);

  useEffect(() => {
    if (auth) return;
    const controller = new AbortController();
    void api<Status>("status", undefined, controller.signal)
      .then((s) => {
        if (!controller.signal.aborted && s.auth) setAuth(s.auth);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [auth]);

  useEffect(() => {
    if (!inviteToken) return;
    const controller = new AbortController();
    setInviteChecking(true);
    setInviteError("");
    void api<InviteInspectResponse>(
      "auth/invite/inspect",
      { token: inviteToken },
      controller.signal,
    )
      .then((info) => {
        if (!controller.signal.aborted) {
          setInviteInfo(info);
          setEmail(info.email);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setInviteError(errorMessage(e));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setInviteChecking(false);
      });
    return () => controller.abort();
  }, [inviteToken]);

  useEffect(() => {
    if (!until) return;
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setSeconds(remaining);
      if (!remaining) clearInterval(timer);
    };
    const timer = setInterval(tick, 250);
    tick();
    return () => clearInterval(timer);
  }, [until]);

  async function submitInvite() {
    if (busy || !inviteToken) return;
    if (password.length < 12) {
      setError("Choose a password with at least 12 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSignedIn(
        await api<VerifyCodeResponse>("auth/invite/accept", {
          token: inviteToken,
          password,
        }),
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function submitPassword() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onSignedIn(
        await api<VerifyCodeResponse>("auth/login", {
          email: email.trim(),
          password,
        }),
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(verify: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (verify && request) {
        await onSignedIn(
          await api<VerifyCodeResponse>("auth/verify-code", {
            email: request.email,
            code,
          }),
        );
      } else {
        const response = await api<RequestCodeResponse>("auth/request-code", {
          email: email.trim(),
        });
        setRequest(response);
        setEmail(response.email);
        setCode("");
        setSeconds(Math.ceil(response.resendAfterMs / 1000));
        setUntil(Date.now() + response.resendAfterMs);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (inviteToken) {
    return (
      <main className="hosted-auth">
        <form
          className="hosted-card"
          onSubmit={(e) => {
            e.preventDefault();
            if (inviteInfo) void submitInvite();
          }}
          aria-busy={busy || inviteChecking}
        >
          <img src="/icon-192.png" alt="" width="52" height="52" />
          {inviteChecking ? (
            <header>
              <h1>Checking your invite</h1>
              <p>Verifying your one-time GradeViewer link…</p>
            </header>
          ) : inviteError || !inviteInfo ? (
            <>
              <header>
                <h1>Invite link unavailable</h1>
                <p>
                  {inviteError ||
                    "This invite link has already been used or expired."}
                </p>
              </header>
              <button
                type="button"
                className="primary full"
                onClick={() => {
                  setInviteToken(undefined);
                  setInviteError("");
                  setError("");
                }}
              >
                Go to sign in
              </button>
            </>
          ) : (
            <>
              <header>
                <h1>
                  {inviteInfo.mode === "reset"
                    ? "Reset your password"
                    : "Finish setting up GradeViewer"}
                </h1>
                <p>
                  {inviteInfo.mode === "reset"
                    ? "Choose a new password for your approved account. Older devices will be signed out."
                    : "Your host approved this email. Choose a password so you can sign in on any device."}
                </p>
              </header>
              <div className="hosted-invite-email" aria-label="Approved email">
                <span className="muted">Approved email</span>
                <strong translate="no">{inviteInfo.email}</strong>
              </div>
              <input
                type="email"
                name="username"
                autoComplete="username"
                value={inviteInfo.email}
                readOnly
                hidden
              />
              <label>
                New password
                <input
                  key="invite-pw"
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={256}
                  placeholder="At least 12 characters…"
                  readOnly={busy}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </label>
              <label>
                Confirm password
                <input
                  key="invite-pw-confirm"
                  name="confirmPassword"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={256}
                  placeholder="Re-enter password…"
                  readOnly={busy}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                />
              </label>
              {error && (
                <p className="notice error" role="alert">
                  {error}
                </p>
              )}
              <button
                className="primary full"
                disabled={busy || password.length < 12 || !confirmPassword}
              >
                {busy
                  ? "Saving…"
                  : inviteInfo.mode === "reset"
                    ? "Save new password & sign in"
                    : "Create account & sign in"}
              </button>
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={() => {
                  setInviteToken(undefined);
                  setInviteInfo(undefined);
                  setPassword("");
                  setConfirmPassword("");
                  setError("");
                }}
              >
                Already have a password? Sign in
              </button>
            </>
          )}
        </form>
      </main>
    );
  }

  const emailCodeAvailable = auth?.emailCode === true;

  return (
    <main className="hosted-auth">
      <form
        className="hosted-card"
        onSubmit={(e) => {
          e.preventDefault();
          if (mode === "password") void submitPassword();
          else void submitCode(!!request);
        }}
        aria-busy={busy}
      >
        <img src="/icon-192.png" alt="" width="52" height="52" />
        <header>
          <h1>
            {mode === "code" && request
              ? "Check your email"
              : "Sign in to GradeViewer"}
          </h1>
          <p>
            {mode === "code" && request ? (
              <>
                Enter the six-digit code for <strong>{request.email}</strong>.
              </>
            ) : (
              "GradeViewer is invite-only. Sign in with your approved email and password."
            )}
          </p>
        </header>
        {mode === "code" && request ? (
          <>
            <label>
              Verification code
              <input
                key="otp"
                name="code"
                readOnly={busy}
                className="hosted-code"
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                pattern="[0-9]{6}"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                required
              />
            </label>
            {request.delivery === "dev" &&
              ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname) &&
              request.devCode && (
                <div className="hosted-row dev-code">
                  <span>
                    Local code <code>{request.devCode}</code>
                  </span>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => setCode(request.devCode!)}
                  >
                    Fill code
                  </button>
                </div>
              )}
          </>
        ) : (
          <>
            <label>
              Email address
              <input
                key="email"
                name="email"
                readOnly={busy}
                type="email"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={email}
                required
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            {mode === "password" && (
              <label>
                Password
                <input
                  key="password"
                  name="password"
                  readOnly={busy}
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  required
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
            )}
          </>
        )}
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        <button
          className="primary full"
          disabled={
            busy ||
            (mode === "code" && !!request && code.length !== 6) ||
            (mode === "password" && (!email.trim() || !password))
          }
        >
          {mode === "password"
            ? busy
              ? "Signing in…"
              : "Sign in"
            : request
              ? "Verify and sign in"
              : "Send sign-in code"}
        </button>
        {mode === "code" && request && (
          <div className="hosted-row">
            <button
              type="button"
              className="text-button"
              disabled={busy || seconds > 0}
              onClick={() => void submitCode(false)}
            >
              {seconds ? "Resend in " + seconds + "s" : "Resend code"}
            </button>
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => {
                setRequest(undefined);
                setError("");
                setUntil(0);
              }}
            >
              Use a different email
            </button>
          </div>
        )}
        {emailCodeAvailable && !(mode === "code" && request) && (
          <button
            type="button"
            className="text-button hosted-auth-switch"
            disabled={busy}
            onClick={() => {
              setMode(mode === "password" ? "code" : "password");
              setRequest(undefined);
              setError("");
            }}
          >
            {mode === "password"
              ? "Sign in with a 6-digit email code instead"
              : "Sign in with password instead"}
          </button>
        )}
      </form>
    </main>
  );
}
