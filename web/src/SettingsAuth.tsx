import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { ChevronRight, ExternalLink } from "lucide-react";
import { api, errorMessage } from "./api";
import { Dialog } from "./Dialogs";

export function PasswordChange({
  close,
  changed,
}: {
  close: () => void;
  changed: (expires: number) => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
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
          const fields =
            form.querySelectorAll<HTMLInputElement>('input[type="password"]');
          setDirty(Array.from(fields).some((field) => field.value !== ""));
        }}
        onReset={() => setDirty(false)}
        onSubmit={async (event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const currentPassword = form.get("currentPassword");
          const newPassword = form.get("newPassword");
          if (newPassword !== form.get("confirmPassword")) {
            setError("The new passwords don’t match.");
            return;
          }
          setBusy(true);
          setError("");
          try {
            const { sessionExpires } = await api<{ sessionExpires: number }>(
              "password",
              { currentPassword, newPassword },
            );
            savedExpiry.current = sessionExpires;
            closeDialog.current?.();
          } catch (error) {
            setError(errorMessage(error));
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
        {error && <p role="alert">{error}</p>}
        <button className="primary full" disabled={busy}>
          {busy ? "Saving…" : "Save password"}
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
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const keyboard = useRef(false);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        setBusy(true);
        setError("");
        try {
          await onUnlock(password, keyboard.current);
          delete form.dataset.dirty;
          setPassword("");
        } catch (e) {
          setError(errorMessage(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <p>Enter your GradeViewer password to see your grades.</p>
      <label>
        App password
        <input
          name="password"
          autoComplete="current-password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button
        className="primary full"
        disabled={busy || !password}
        onClick={(event) => {
          keyboard.current = event.detail === 0;
        }}
      >
        {busy ? "Unlocking…" : "Unlock app"}
      </button>
      <details className="password-help">
        <summary>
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
            <p>
              To reset again, reuse the same <code>APP_PASSWORD_RESET</code>{" "}
              name with a fresh password. Keep <code>APP_PASSWORD</code> in
              place so your connections stay saved.
            </p>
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
    [error, setError] = useState(""),
    [confirm, setConfirm] = useState(false);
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
            setError("");
            const credentials = { key: key.trim(), secret: secret.trim() };
            try {
              await connect(credentials);
              delete form.dataset.dirty;
              setKey("");
              setSecret("");
              setEditing(false);
            } catch (e) {
              setError(errorMessage(e));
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
            Sign in on Schoology’s API page, generate a key if needed, then copy
            the API key and secret below. These are not your school password.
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
          {error && <p role="alert">{error}</p>}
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
                setError("");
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
              setConfirm(true);
            }}
          >
            Disconnect
          </button>
        </>
      ) : null}
      {confirm && (
        <Dialog title="Disconnect Schoology?" close={() => setConfirm(false)}>
          <p>
            {retainsCarmen
              ? "This removes Schoology and IC grades, history and local changes. Your Carmen connection and data stay available."
              : "This removes saved grades, history and local changes from this browser and revokes access on your other devices. It does not change Schoology."}
          </p>
          <button
            className="primary full"
            onClick={async () => {
              await disconnect();
              setConfirm(false);
            }}
          >
            Disconnect and clear data
          </button>
        </Dialog>
      )}
    </>
  );
}
