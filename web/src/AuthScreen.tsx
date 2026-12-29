import { useEffect, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import {
  api,
  errorMessage,
  RequestError,
  type AuthCapabilities,
  type CheckEmailResponse,
  type RequestCodeResponse,
  type Status,
  type VerifyCodeResponse,
} from "./api";

export function AuthScreen({
  auth: initialAuth,
  notice,
  onSignedIn,
}: {
  auth?: AuthCapabilities;
  notice?: string;
  onSignedIn: (response: VerifyCodeResponse) => Promise<void> | void;
}) {
  const finePointer =
    typeof matchMedia !== "function" || matchMedia("(pointer: fine)").matches;
  const [auth, setAuth] = useState<AuthCapabilities | undefined>(initialAuth);
  const [checked, setChecked] = useState<CheckEmailResponse>();
  const [useCode, setUseCode] = useState(false);
  const step = useCode ? "emailCode" : checked?.step;
  const creating = step === "setPassword";
  const resetting = checked?.mode === "reset";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [request, setRequest] = useState<RequestCodeResponse>();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState(notice ?? "");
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

  function changeEmail() {
    setChecked(undefined);
    setPassword("");
    setConfirmPassword("");
    setShowPassword(false);
    setShowConfirmPassword(false);
    setUseCode(false);
    setRequest(undefined);
    setCode("");
    setUntil(0);
    setError("");
    setInfo("");
  }

  async function submit(resend = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    setInfo("");
    try {
      if (!checked) {
        const result = await api<CheckEmailResponse>("auth/check-email", {
          email: email.trim(),
        });
        setEmail(result.email);
        setChecked(result);
      } else if (step === "emailCode") {
        if (request && !resend) {
          await onSignedIn(
            await api<VerifyCodeResponse>("auth/verify-code", { email, code }),
          );
        } else {
          const result = await api<RequestCodeResponse>("auth/request-code", {
            email,
          });
          setRequest(result);
          setCode("");
          setSeconds(Math.ceil(result.resendAfterMs / 1000));
          setUntil(Date.now() + result.resendAfterMs);
        }
      } else if (creating && password !== confirmPassword) {
        setError("Passwords don’t match. Enter the same password twice.");
      } else {
        await onSignedIn(
          await api<VerifyCodeResponse>(
            creating ? "auth/set-password" : "auth/login",
            { email, password },
          ),
        );
      }
    } catch (e) {
      if (
        e instanceof RequestError &&
        (e.code === "passwordSetupRequired" || e.code === "passwordAlreadySet")
      ) {
        try {
          const refreshed = await api<CheckEmailResponse>("auth/check-email", {
            email,
          });
          setEmail(refreshed.email);
          setChecked(refreshed);
          setUseCode(false);
          setPassword("");
          setConfirmPassword("");
          setShowPassword(false);
          setShowConfirmPassword(false);
          setInfo(
            refreshed.step === "setPassword"
              ? refreshed.mode === "reset"
                ? "Your host allowed a password reset. Choose your new password below."
                : "Choose your password below to finish setting up your account."
              : "Your password is already set. Enter it below to sign in.",
          );
          return;
        } catch (refreshError) {
          setError(errorMessage(refreshError));
          return;
        }
      }
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const title = creating
    ? resetting
      ? "Choose a new password"
      : "Create your password"
    : request
      ? "Check your email"
      : "Sign in to GradeViewer";
  const action = !checked
    ? "Continue"
    : creating
      ? resetting
        ? "Save new password & sign in"
        : "Create account & sign in"
      : step === "password"
        ? "Sign in"
        : request
          ? "Verify and sign in"
          : "Send sign-in code";

  return (
    <main className="hosted-auth">
      <form
        className="hosted-card"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        aria-busy={busy}
      >
        <img src="/icon-192.png" alt="" width="52" height="52" />
        <header>
          <h1>{title}</h1>
          {!checked && (
            <p>
              GradeViewer is invite-only. Enter your approved email to continue.
            </p>
          )}
          {checked && step === "password" && (
            <p>Enter your password to sign in.</p>
          )}
          {creating && (
            <p>
              {resetting
                ? "Your host allowed a password reset. Choose a new password (at least 12 characters) — older devices will be signed out."
                : "Your email is approved. Choose a password (at least 12 characters) so you can sign in on any device."}
            </p>
          )}
          {request && <p>Enter the 6-digit code sent to your email.</p>}
        </header>
        {!checked ? (
          <label>
            Email address
            <input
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
        ) : (
          <>
            <div className="hosted-approved-email">
              <strong translate="no">{email}</strong>
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={changeEmail}
              >
                Change
              </button>
            </div>
            <input
              type="email"
              name="email"
              autoComplete="username"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              readOnly
              value={email}
            />
            {step === "emailCode" ? (
              request && (
                <>
                  <label>
                    Verification code
                    <input
                      key="otp"
                      name="code"
                      readOnly={busy}
                      className="hosted-code"
                      autoFocus={finePointer}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      spellCheck={false}
                      pattern="[0-9]{6}"
                      value={code}
                      onChange={(e) =>
                        setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                      }
                      required
                    />
                  </label>
                  {request.delivery === "dev" &&
                    ["localhost", "127.0.0.1", "[::1]"].includes(
                      location.hostname,
                    ) &&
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
              )
            ) : (
              <>
                <label>
                  {creating ? "New password" : "Password"}
                  <span className="password-field">
                    <input
                      autoFocus={finePointer}
                      name="password"
                      type={showPassword ? "text" : "password"}
                      autoComplete={
                        creating ? "new-password" : "current-password"
                      }
                      spellCheck={false}
                      minLength={creating ? 12 : undefined}
                      maxLength={256}
                      required
                      readOnly={busy}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      className="password-toggle"
                      aria-label={
                        showPassword ? "Hide password" : "Show password"
                      }
                      aria-pressed={showPassword}
                      disabled={busy}
                      onClick={() => setShowPassword((value) => !value)}
                    >
                      {showPassword ? (
                        <EyeOff size={18} aria-hidden="true" />
                      ) : (
                        <Eye size={18} aria-hidden="true" />
                      )}
                    </button>
                  </span>
                </label>
                {creating && (
                  <label>
                    Confirm password
                    <span className="password-field">
                      <input
                        name="confirmPassword"
                        type={showConfirmPassword ? "text" : "password"}
                        autoComplete="new-password"
                        spellCheck={false}
                        minLength={12}
                        maxLength={256}
                        required
                        readOnly={busy}
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                      />
                      <button
                        type="button"
                        className="password-toggle"
                        aria-label={
                          showConfirmPassword
                            ? "Hide confirmation password"
                            : "Show confirmation password"
                        }
                        aria-pressed={showConfirmPassword}
                        disabled={busy}
                        onClick={() =>
                          setShowConfirmPassword((value) => !value)
                        }
                      >
                        {showConfirmPassword ? (
                          <EyeOff size={18} aria-hidden="true" />
                        ) : (
                          <Eye size={18} aria-hidden="true" />
                        )}
                      </button>
                    </span>
                  </label>
                )}
              </>
            )}
          </>
        )}
        {info && (
          <p className="admin-banner" role="status" aria-live="polite">
            {info}
          </p>
        )}
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        <button
          className="primary full"
          disabled={busy || (!!request && code.length !== 6)}
        >
          {busy ? "Please wait…" : action}
        </button>
        {step === "password" && (
          <p className="muted">
            Forgot your password? Ask your host to allow a password reset.
          </p>
        )}
        {request && (
          <button
            type="button"
            className="text-button"
            disabled={busy || seconds > 0}
            onClick={() => void submit(true)}
          >
            {seconds ? "Resend in " + seconds + "s" : "Resend code"}
          </button>
        )}
        {checked &&
          checked.step !== "emailCode" &&
          auth?.emailCode &&
          !request && (
            <button
              type="button"
              className="text-button hosted-auth-switch"
              disabled={busy}
              onClick={() => {
                setUseCode(!useCode);
                setError("");
                setPassword("");
                setConfirmPassword("");
              }}
            >
              {useCode
                ? "Use a password instead"
                : "Sign in with a 6-digit email code instead"}
            </button>
          )}
      </form>
    </main>
  );
}
