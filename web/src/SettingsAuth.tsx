import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { ChevronRight, ExternalLink, WifiOff } from "lucide-react";
import {
  api,
  RequestError,
  requestFeedback,
  type RequestFeedback,
} from "./api";
import { Dialog } from "./Dialogs";
import { useDisclosureMotion } from "./useDisclosureMotion";

function AuthNotice({ feedback }: { feedback: RequestFeedback }) {
  return (
    <p
      className={`notice ${feedback.tone}`}
      role={feedback.tone === "offline" ? "status" : "alert"}
    >
      {feedback.tone === "offline" && <WifiOff size={16} aria-hidden="true" />}
      {feedback.message}
    </p>
  );
}

export function ChoosePassword({
  onComplete,
  onAlreadySet,
}: {
  onComplete: (keyboard: boolean) => Promise<void>;
  onAlreadySet: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RequestFeedback>();
  const keyboard = useRef(false);

  return (
    <form
      className="owner-setup"
      onInput={({ currentTarget }) => {
        currentTarget.dataset.dirty = "true";
      }}
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const password = new FormData(form).get("password");
        if (
          typeof password !== "string" ||
          password.length < 12 ||
          password.length > 256 ||
          !password.trim()
        ) {
          setError(requestFeedback(new RequestError("invalidNewPassword")));
          return;
        }
        setBusy(true);
        setError(undefined);
        try {
          await api("setup/finish", { password });
          delete form.dataset.dirty;
          await onComplete(keyboard.current);
        } catch (failure) {
          setError(requestFeedback(failure));
          if (
            failure instanceof RequestError &&
            failure.code === "passwordAlreadySet"
          ) {
            await onAlreadySet().catch(() => {});
          }
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        App password
        <input
          name="password"
          autoComplete="new-password"
          type="password"
          minLength={12}
          maxLength={256}
          aria-describedby="setup-password-length"
          required
          disabled={busy}
        />
      </label>
      <p className="muted" id="setup-password-length">
        Use 12 to 256 characters.
      </p>
      {error && <AuthNotice feedback={error} />}
      <button
        className="primary full"
        disabled={busy}
        onClick={(event) => {
          keyboard.current = event.detail === 0;
        }}
      >
        {busy ? "Saving…" : "Save password and continue"}
      </button>
    </form>
  );
}

export function PasswordChange({
  close,
  changed,
}: {
  close: () => void;
  changed: (expires: number) => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<RequestFeedback>(),
    [isDirty, setDirty] = useState(false);
  const closeDialog = useRef<(immediate?: boolean) => void>(undefined);
  const savedExpiry = useRef<number>(undefined);
  return (
    <Dialog
      title="Change app password"
      dismissible={!busy}
      closeRef={closeDialog}
      close={() => {
        if (savedExpiry.current === undefined) close();
        else changed(savedExpiry.current);
      }}
    >
      <form
        className="dialog-form"
        data-dirty={isDirty ? "true" : undefined}
        onInput={({ currentTarget: form }) => {
          const fields = form.querySelectorAll<HTMLInputElement>(
            'input[type="password"]',
          );
          setDirty(Array.from(fields).some((field) => field.value !== ""));
        }}
        onReset={() => setDirty(false)}
        onSubmit={async (event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const currentPassword = form.get("currentPassword");
          const newPassword = form.get("newPassword");
          if (
            typeof newPassword !== "string" ||
            newPassword.length < 12 ||
            newPassword.length > 256 ||
            !newPassword.trim()
          ) {
            setError({
              tone: "error",
              message: "Choose a password with 12 to 256 characters.",
            });
            return;
          }
          if (newPassword !== form.get("confirmPassword")) {
            setError({
              tone: "error",
              message: "The new passwords don’t match.",
            });
            return;
          }
          setBusy(true);
          setError(undefined);
          try {
            const { sessionExpires } = await api<{ sessionExpires: number }>(
              "password",
              { currentPassword, newPassword },
            );
            savedExpiry.current = sessionExpires;
            closeDialog.current?.();
          } catch (error) {
            setError(requestFeedback(error));
          } finally {
            setBusy(false);
          }
        }}
      >
        <p className="muted">
          Your connections stay saved. Other browsers will need to unlock again.
        </p>
        <label>
          Current password
          <input
            name="currentPassword"
            autoComplete="current-password"
            type="password"
            required
            disabled={busy}
          />
        </label>
        <label>
          New password
          <input
            name="newPassword"
            autoComplete="new-password"
            type="password"
            minLength={12}
            maxLength={256}
            required
            disabled={busy}
          />
        </label>
        <label>
          Confirm new password
          <input
            name="confirmPassword"
            autoComplete="new-password"
            type="password"
            minLength={12}
            maxLength={256}
            required
            disabled={busy}
          />
        </label>
        {error && <AuthNotice feedback={error} />}
        <button className="primary full" disabled={busy}>
          {busy ? "Saving…" : "Save password"}
        </button>
      </form>
    </Dialog>
  );
}

export function ResetAppData({ reset, close }: {
  reset: (password: string) => Promise<void>;
  close: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RequestFeedback>();
  const closeDialog = useRef<(immediate?: boolean) => void>(undefined);
  const [isDirty, setDirty] = useState(false);
  return (
    <Dialog
      title="Reset GradeViewer data?"
      close={close}
      closeRef={closeDialog}
      dismissible={!busy}
    >
      <form
        className="dialog-form"
        data-dirty={isDirty ? "true" : undefined}
        onInput={({ currentTarget }) => {
          setDirty(
            !!currentTarget.querySelector<HTMLInputElement>(
              'input[name="password"]',
            )?.value,
          );
        }}
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          const password = new FormData(event.currentTarget).get("password");
          if (typeof password !== "string" || !password) return;
          setBusy(true);
          setError(undefined);
          try {
            await reset(password);
          } catch (failure) {
            setError(requestFeedback(failure));
            setBusy(false);
          }
        }}
      >
        <p>
          This removes your app password, saved connections, grades, history,
          what-if changes and preferences. Choose a new password in this browser
          after the reset.
        </p>
        <label>
          Current app password
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            required
            disabled={busy}
          />
        </label>
        {error && <AuthNotice feedback={error} />}
        <button className="primary full destructive-action" disabled={busy}>
          {busy ? "Resetting…" : "Reset all app data"}
        </button>
        <button
          type="button"
          className="secondary full"
          onClick={() => closeDialog.current?.()}
          disabled={busy}
        >
          Cancel
        </button>
      </form>
    </Dialog>
  );
}

export function Unlock({
  onUnlock,
}: {
  onUnlock: (password: string, keyboard: boolean) => Promise<void>;
}) {
  const [password, setPassword] = useState(""),
    [error, setError] = useState<RequestFeedback>(),
    [busy, setBusy] = useState(false);
  const keyboard = useRef(false);
  const help = useDisclosureMotion();
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        setBusy(true);
        setError(undefined);
        try {
          await onUnlock(password, keyboard.current);
          delete form.dataset.dirty;
          setPassword("");
        } catch (e) {
          setError(requestFeedback(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <p>Enter the app password you set during setup.</p>
      <label>
        App password
        <input
          name="password"
          autoComplete="current-password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          disabled={busy}
        />
      </label>
      {error && <AuthNotice feedback={error} />}
      <button
        className="primary full"
        disabled={busy || !password}
        onClick={(event) => {
          keyboard.current = event.detail === 0;
        }}
      >
        {busy ? "Unlocking…" : "Unlock app"}
      </button>
      <details className="password-help" ref={help.ref}>
        <summary onClick={help.toggle}>
          <ChevronRight size={18} aria-hidden="true" />
          Forgot your app password?
        </summary>
        <div className="disclosure-clip">
          <div className="disclosure-body">
            <ol>
              <li>
                In{" "}
                <a
                  href="https://dash.cloudflare.com/?to=/:account/workers-and-pages"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Cloudflare
                </a>
                , open your Worker’s{" "}
                <strong>Settings → Variables and Secrets</strong>.
              </li>
              <li>
                Add a <strong>Secret</strong> named{" "}
                <code>APP_PASSWORD_RESET</code>. Set its value to the new
                password you want (at least 12 characters) and click{" "}
                <strong>Deploy</strong>.
              </li>
              <li>
                Unlock GradeViewer with that password once. It automatically
                becomes your regular app password.
              </li>
              <li>
                Delete <code>APP_PASSWORD_RESET</code> in Cloudflare and click{" "}
                <strong>Deploy</strong> to apply the deletion. Your new password
                still works.
              </li>
            </ol>
          </div>
        </div>
      </details>
    </form>
  );
}

export function Connection({
  connected,
  needsReconnect,
  busy,
  connect,
  disconnect,
  retainsCarmen = false,
}: {
  connected: boolean;
  needsReconnect: boolean;
  busy: boolean;
  connect: (c: { key: string; secret: string }) => Promise<void>;
  disconnect: () => Promise<void>;
  retainsCarmen?: boolean;
}) {
  const [editing, setEditing] = useState(!connected || needsReconnect),
    [key, setKey] = useState(""),
    [secret, setSecret] = useState(""),
    [error, setError] = useState<RequestFeedback>(),
    [disconnectError, setDisconnectError] = useState<RequestFeedback>(),
    [confirm, setConfirm] = useState(false),
    [disconnecting, setDisconnecting] = useState(false);
  const keyInput = useRef<HTMLInputElement>(null);
  const updateButton = useRef<HTMLButtonElement>(null);
  const focus = useRef<"key" | "update">(undefined);
  useLayoutEffect(() => {
    const target = editing ? keyInput.current : updateButton.current;
    if (target && focus.current === (editing ? "key" : "update")) {
      focus.current = undefined;
      target.focus({ preventScroll: true });
    }
  }, [editing]);
  useEffect(() => {
    if (!connected || needsReconnect) setEditing(true);
  }, [connected, needsReconnect]);
  return (
    <>
      {editing ? (
        <form
          onSubmit={async (e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            const form = e.currentTarget;
            setError(undefined);
            const credentials = { key: key.trim(), secret: secret.trim() };
            try {
              await connect(credentials);
              delete form.dataset.dirty;
              setKey("");
              setSecret("");
              setEditing(false);
            } catch (e) {
              const feedback = requestFeedback(e);
              if (feedback.tone !== "cooldown") setError(feedback);
            }
          }}
        >
          <a
            className="help-link"
            href="https://app.schoology.com/api"
            target="_blank"
            rel="noopener noreferrer"
          >
            Get my Schoology keys <ExternalLink size={16} aria-hidden="true" />
          </a>
          <p>
            If asked to sign in, choose your school and use its single sign-on
            (SSO). If Schoology opens to your homepage, reopen the key link in
            the same browser. You can also replace the page path with{" "}
            <code>/api</code>, as in <code>yourschool.schoology.com/api</code>.
          </p>
          <p>
            Generate a key if needed, then paste the key and secret below.
            Your school must allow API access.
          </p>
          <label>
            Schoology API key
            <input
              ref={keyInput}
              autoComplete="one-time-code"
              autoCapitalize="none"
              spellCheck={false}
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              required
            />
          </label>
          <label>
            Schoology API secret
            <input
              autoComplete="one-time-code"
              autoCapitalize="none"
              spellCheck={false}
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              required
            />
          </label>
          {error && <AuthNotice feedback={error} />}
          <button
            className="primary full"
            disabled={busy || !key.trim() || !secret.trim()}
          >
            {busy
              ? "Verifying grades…"
              : needsReconnect
                ? "Reconnect Schoology"
                : "Connect Schoology"}
          </button>
          {connected && (
            <button
              type="button"
              className="text-button"
              onClick={(e) => {
                const form = e.currentTarget.closest("form");
                if (form) delete form.dataset.dirty;
                focus.current = "update";
                setEditing(false);
                setKey("");
                setSecret("");
                setError(undefined);
              }}
            >
              Cancel
            </button>
          )}
        </form>
      ) : connected ? (
        <>
          <button
            ref={updateButton}
            className="settings-action"
            disabled={busy}
            onClick={() => {
              focus.current = "key";
              setEditing(true);
            }}
          >
            {needsReconnect ? "Reconnect Schoology" : "Update connection"}{" "}
            <ChevronRight size={17} aria-hidden="true" />
          </button>
          <button
            className="settings-action danger"
            disabled={busy}
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              setDisconnectError(undefined);
              setConfirm(true);
            }}
          >
            Disconnect
          </button>
          {disconnectError && <AuthNotice feedback={disconnectError} />}
        </>
      ) : null}
      {confirm && (
        <Dialog
          title="Disconnect Schoology?"
          dismissible={!disconnecting}
          close={() => setConfirm(false)}
        >
          <p>
            {retainsCarmen
              ? "This removes Schoology and IC grades, history and local changes. Your Carmen connection and data stay available."
              : "This removes saved grades, history and local changes from this browser and revokes access on your other devices. It does not change Schoology."}
          </p>
          <button
            className="primary full"
            disabled={disconnecting}
            onClick={async () => {
              setDisconnecting(true);
              try {
                await disconnect();
              } catch (e) {
                const feedback = requestFeedback(e);
                setDisconnectError({
                  ...feedback,
                  message: `Couldn’t disconnect Schoology. ${feedback.message}`,
                });
              } finally {
                setDisconnecting(false);
                setConfirm(false);
              }
            }}
          >
            Disconnect and clear data
          </button>
        </Dialog>
      )}
    </>
  );
}
