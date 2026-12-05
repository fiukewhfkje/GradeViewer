import { useEffect, useEffectEvent, useState } from "react";
import { ExternalLink } from "lucide-react";
import { api, requestFeedback } from "./api";
import { Dialog } from "./Dialogs";
import type { GitHubUpdateAuthorization, UpdateDispatchInfo } from "./updates";

const messages = {
  expired: "That code expired. Get a new code and try again.",
  denied: "GitHub authorization was declined. You can try again.",
  repositoryRequired:
    "Install GradeViewer Updates on your GradeViewer repository before getting a new code.",
  wrongAccount:
    "Sign in to GitHub as the owner of this GradeViewer repository.",
};

export function GitHubUpdateDialog({
  github,
  close,
  connected,
}: {
  github: NonNullable<UpdateDispatchInfo["github"]>;
  close: () => void;
  connected: () => void;
}) {
  const [authorization, setAuthorization] =
    useState<GitHubUpdateAuthorization>();
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const finish = useEffectEvent(connected);
  const pending =
    authorization?.state === "pending" ? authorization : undefined;

  useEffect(() => {
    if (!pending || !opened) return;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    let polling = false;
    async function check() {
      if (!pending || controller.signal.aborted || polling) return;
      clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      polling = true;
      let interval = pending.interval;
      try {
        const next = await api<GitHubUpdateAuthorization>(
          "updates/authorize",
          {},
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (next.state === "connected") return finish();
        if (next.state !== "pending") {
          setAuthorization(next);
          setOpened(false);
          return;
        }
        interval = next.interval;
        setNotice("");
      } catch (error) {
        if (!controller.signal.aborted)
          setNotice(requestFeedback(error).message);
      } finally {
        polling = false;
      }
      if (!controller.signal.aborted) timer = setTimeout(check, interval);
    }
    timer = setTimeout(check, pending.interval);
    document.addEventListener("visibilitychange", check);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [opened, pending]);

  async function begin() {
    if (busy) return;
    setBusy(true);
    setNotice("");
    setOpened(false);
    try {
      const next = await api<GitHubUpdateAuthorization>("updates/connect", {});
      if (next.state === "connected") connected();
      else setAuthorization(next);
    } catch (error) {
      setNotice(requestFeedback(error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title="Connect GitHub" close={close} dismissible={!busy}>
      <div className="dialog-form github-update-dialog">
        {pending ? (
          <>
            <p>
              Paste this one-time code on GitHub, select <strong>Continue</strong>,
              then authorize{" "}
              <strong>GradeViewer Updates</strong>. Return here when you’re
              done.
            </p>
            <code className="github-device-code">{pending.code}</code>
            <a
              className="primary full"
              href="https://github.com/login/device"
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                setOpened(true);
                void navigator.clipboard
                  ?.writeText(pending.code)
                  .catch(() => {});
              }}
            >
              Copy code and open GitHub{" "}
              <ExternalLink size={16} aria-hidden="true" />
            </a>
            <button
              className="secondary full"
              type="button"
              onClick={() => {
                setAuthorization(undefined);
                setOpened(false);
                setNotice("");
              }}
            >
              Back to installation
            </button>
            {opened && (
              <p className="muted" role="status">
                Waiting for GitHub approval…
              </p>
            )}
          </>
        ) : (
          <>
            <p>
              Install GradeViewer Updates to start deploying new releases
              automatically in <strong>{github.repository}</strong>.
            </p>
            <p>
              On GitHub, choose <strong>Only select repositories</strong>,
              select your GradeViewer copy, then click <strong>Install</strong>.
              After installing, return here and select{" "}
              <strong>Get approval code</strong> to also start updates from Settings.
            </p>
            <a
              className="primary full"
              href={github.installUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Install on GitHub <ExternalLink size={16} aria-hidden="true" />
            </a>
            <button
              className="secondary full"
              type="button"
              disabled={busy}
              onClick={() => void begin()}
            >
              {busy ? "Getting a code…" : "Get approval code"}
            </button>
            {authorization &&
              authorization.state !== "connected" &&
              authorization.state !== "pending" && (
                <p className="notice error" role="alert">
                  {messages[authorization.state]}
                </p>
              )}
            <p className="muted">You can skip this and get updates at midnight Eastern.</p>
          </>
        )}
        {notice && (
          <p className="notice error" role="alert">
            {notice}
          </p>
        )}
      </div>
    </Dialog>
  );
}
