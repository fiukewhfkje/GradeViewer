import { useEffect, useState } from "react";
import {
  api,
  errorMessage,
  type RequestCodeResponse,
  type VerifyCodeResponse,
} from "./api";

export function AuthScreen({
  onSignedIn,
}: {
  onSignedIn: (response: VerifyCodeResponse) => Promise<void> | void;
}) {
  const [email, setEmail] = useState("");
  const [request, setRequest] = useState<RequestCodeResponse>();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [until, setUntil] = useState(0);
  const [seconds, setSeconds] = useState(0);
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
  async function submit(verify: boolean) {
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
  return (
    <main className="hosted-auth">
      <form
        className="hosted-card"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(!!request);
        }}
        aria-busy={busy}
      >
        <img src="/icon-192.png" alt="" width="52" height="52" />
        <header>
          <h1>{request ? "Check your email" : "Sign in to GradeViewer"}</h1>
          <p>
            {request ? (
              <>
                Enter the six-digit code for <strong>{request.email}</strong>.
              </>
            ) : (
              "GradeViewer is invite-only. Use the email address your host approved."
            )}
          </p>
        </header>
        {request ? (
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
          <label>
            Email address
            <input
              key="email"
              name="email"
              readOnly={busy}
              type="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              required
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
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
          {request ? "Verify and sign in" : "Send sign-in code"}
        </button>
        {request && (
          <div className="hosted-row">
            <button
              type="button"
              className="text-button"
              disabled={busy || seconds > 0}
              onClick={() => void submit(false)}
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
      </form>
    </main>
  );
}
