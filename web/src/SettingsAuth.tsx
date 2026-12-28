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
  type HostedUser,
  requestFeedback,
  type RequestFeedback,
} from "./api";
import { Dialog } from "./Dialogs";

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

export function HostedAccountCard({
  user,
  onSignedOut,
}: {
  user: HostedUser;
  onSignedOut: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RequestFeedback>();
  async function logout(all: boolean) {
    setBusy(true);
    setError(undefined);
    try {
      await api(all ? "auth/logout-all" : "auth/logout", {});
      await onSignedOut();
    } catch (e) {
      setError(requestFeedback(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-group">
      <h2>Account</h2>
      <div className="hosted-card">
        <div className="hosted-row">
          <strong>{user.email}</strong>
          {user.role === "owner" && (
            <span className="hosted-badges">
              <span>Owner</span>
            </span>
          )}
        </div>
        <div className="hosted-row">
          <button
            className="secondary"
            disabled={busy}
            onClick={() => void logout(false)}
          >
            Sign out
          </button>
          <button
            className="text-button"
            disabled={busy}
            onClick={() => void logout(true)}
          >
            Sign out all devices
          </button>
        </div>
        {error && <AuthNotice feedback={error} />}
      </div>
    </section>
  );
}

export function ClearHostedData({
  user,
  close,
  onCleared,
}: {
  user: HostedUser;
  close: () => void;
  onCleared: (resetId?: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RequestFeedback>();
  return (
    <Dialog title="Clear your data?" close={close} dismissible={!busy}>
      <p>
        This disconnects providers and clears course visibility, saved grades,
        history and what-if edits for {user.email}. Your invite stays active.
        Other accounts and grades at school are unaffected.
      </p>
      {error && <AuthNotice feedback={error} />}
      <button
        className="secondary danger full"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            const result = await api<{ resetId?: string }>(
              "account/clear-data",
              {},
            );
            await onCleared(result.resetId);
          } catch (e) {
            setError(requestFeedback(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        Clear my data
      </button>
    </Dialog>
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
            Generate a key if needed, then paste the key and secret below. Your
            school must allow API access.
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
              : "This disconnects Schoology and removes saved grades, history and local changes from this browser. It does not change Schoology."}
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
