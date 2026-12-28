import { useState, type FormEvent } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Download,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import { api, requestFeedback, type RequestFeedback } from "./api";
import { Dialog } from "./Dialogs";
import * as repository from "./repository";
import {
  HOSTED_APP_URL,
  encryptMigrationBackup,
  repositorySettingsUrl,
  type MigrationAppearance,
  type MigrationCredentialsBackup,
  type MigrationPayload,
} from "./core/migration";

function readAppearance(): MigrationAppearance {
  const out: MigrationAppearance = {};
  try {
    for (const key of [
      "theme",
      "motion",
      "gradeOrder",
      "courseDensity",
      "courseLayout",
    ] as const) {
      const val = localStorage.getItem(key);
      if (val) out[key] = val;
    }
  } catch {}
  return out;
}

function downloadFile(contents: string, filename: string) {
  const blob = new Blob([contents], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function MigrationExport({
  workflowUrl,
  blocking = false,
  connected = true,
  onCleanupOldCopy,
  close,
}: {
  workflowUrl?: string;
  blocking?: boolean;
  connected?: boolean;
  onCleanupOldCopy: () => Promise<void>;
  close: () => void;
}) {
  const [doneMode, setDoneMode] = useState<"fresh" | "exported">();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RequestFeedback>();
  const [archive, setArchive] = useState<string>();
  const [summary, setSummary] = useState<string[]>([]);
  const [cleanedUp, setCleanedUp] = useState(!connected);

  async function disconnectOldCopy() {
    if (cleanedUp) return true;
    await onCleanupOldCopy();
    setCleanedUp(true);
    return true;
  }

  async function handleStartFresh() {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await disconnectOldCopy();
      setDoneMode("fresh");
    } catch (failure) {
      setError(requestFeedback(failure));
    } finally {
      setBusy(false);
    }
  }

  async function handleExportAndDisconnect(event: FormEvent) {
    event.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const credentials = await api<MigrationCredentialsBackup>(
        "migration/export",
        { password },
      );
      const saved = await repository.load();
      const appearance = readAppearance();
      const payload: MigrationPayload = {
        schema: 1,
        exportedAt: Date.now(),
        sourceOrigin: location.origin,
        local: {
          saved,
          appearance,
        },
        credentials,
      };
      const encrypted = await encryptMigrationBackup(payload, password);
      const items: string[] = [];
      const courseCount = saved.courses.length;
      const historyCount = saved.courses.reduce(
        (sum, c) => sum + c.history.length,
        0,
      );
      if (courseCount > 0)
        items.push(
          `${courseCount} ${courseCount === 1 ? "course" : "courses"} & ${historyCount} history ${historyCount === 1 ? "point" : "points"}`,
        );
      const scenarioCount = Object.keys(saved.scenarios).length;
      if (scenarioCount > 0)
        items.push(
          `${scenarioCount} What-If ${scenarioCount === 1 ? "scenario" : "scenarios"}`,
        );
      if (credentials.schoology) items.push("Schoology API keys");
      if (credentials.visibility?.hidden.length)
        items.push(
          `${credentials.visibility.hidden.length} hidden ${credentials.visibility.hidden.length === 1 ? "class" : "classes"}`,
        );
      if (credentials.campus) items.push("Infinite Campus session & classes");
      if (credentials.carmen) items.push("CarmenCanvas session");

      downloadFile(encrypted, "gradeviewer-backup.gvpack");
      setArchive(encrypted);
      setSummary(items);
      setPassword("");
      setDoneMode("exported");

      try {
        await disconnectOldCopy();
      } catch (disconnectFailure) {
        setError(requestFeedback(disconnectFailure));
      }
    } catch (failure) {
      setError(requestFeedback(failure));
    } finally {
      setBusy(false);
    }
  }

  async function retryDisconnect() {
    if (busy || cleanedUp) return;
    setBusy(true);
    setError(undefined);
    try {
      await disconnectOldCopy();
    } catch (failure) {
      setError(requestFeedback(failure));
    } finally {
      setBusy(false);
    }
  }

  const title = doneMode
    ? "Ready for the new GradeViewer"
    : "GradeViewer has moved";

  return (
    <Dialog
      title={title}
      close={blocking ? () => {} : close}
      dismissible={!blocking && !busy}
      hideClose={blocking}
    >
      <div className="migration-export">
        {!doneMode ? (
          <>
            <p>
              Personal GradeViewer copies are retired and background Infinite
              Campus checks have stopped. Choose how you want to move — this old
              copy disconnects automatically right here, so you don’t need to
              come back to this tab.
            </p>

            {error && (
              <p className="notice error" role="alert">
                {error.message}
              </p>
            )}

            <button
              type="button"
              className="primary full"
              disabled={busy}
              onClick={() => void handleStartFresh()}
            >
              {busy
                ? "Disconnecting old copy…"
                : connected
                  ? "Disconnect old copy & start fresh"
                  : "Continue to new GradeViewer"}
              <ArrowRight size={16} aria-hidden="true" />
            </button>
            <p className="muted">
              Fastest option — your live grades and assignments load straight
              from Schoology &amp; Infinite Campus on the new app.
            </p>

            <details className="migration-optional-export">
              <summary>
                <span>
                  Keep past grade history graphs &amp; What-If edits (optional)
                </span>
                <ChevronDown size={16} aria-hidden="true" />
              </summary>
              <form
                className="dialog-form"
                onSubmit={(e) => void handleExportAndDisconnect(e)}
              >
                <p className="muted">
                  Downloads an encrypted backup (<code>gradeviewer-backup.gvpack</code>)
                  and immediately disconnects this old copy.
                </p>
                <label>
                  Current app password
                  <input
                    name="migrationPassword"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    disabled={busy}
                  />
                </label>
                <button
                  className="secondary full"
                  disabled={busy || !password}
                >
                  <Download size={17} aria-hidden="true" />
                  {busy
                    ? "Exporting & disconnecting…"
                    : "Download backup & disconnect old copy"}
                </button>
              </form>
            </details>
          </>
        ) : (
          <>
            {doneMode === "exported" && (
              <div className="migration-check" role="status">
                <CheckCircle2 size={18} aria-hidden="true" />
                <span>
                  Downloaded <code>gradeviewer-backup.gvpack</code>
                  {summary.length > 0 ? ` (${summary.join(" · ")})` : ""}.
                </span>
              </div>
            )}

            {cleanedUp ? (
              <div className="migration-check" role="status">
                <CheckCircle2 size={18} aria-hidden="true" />
                <span>
                  Old copy disconnected and background checks stopped. You can
                  close this tab after opening the new app.
                </span>
              </div>
            ) : (
              <>
                {error && (
                  <p className="notice error" role="alert">
                    {error.message}
                  </p>
                )}
                <button
                  type="button"
                  className="secondary full"
                  disabled={busy}
                  onClick={() => void retryDisconnect()}
                >
                  <RefreshCw size={16} aria-hidden="true" />
                  {busy ? "Disconnecting…" : "Retry disconnect old copy"}
                </button>
              </>
            )}

            {doneMode === "exported" && (
              <ol className="migration-steps-list">
                <li>
                  Open the new GradeViewer using your invite link or approved
                  email.
                </li>
                <li>
                  Tap <strong>Import your backup</strong>, select{" "}
                  <code>gradeviewer-backup.gvpack</code>, and enter the same app
                  password.
                </li>
              </ol>
            )}

            <a
              className="primary full migration-link-btn"
              href={HOSTED_APP_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open new GradeViewer <ExternalLink size={16} aria-hidden="true" />
            </a>

            {archive && (
              <button
                type="button"
                className="secondary full"
                onClick={() =>
                  downloadFile(archive, "gradeviewer-backup.gvpack")
                }
              >
                <Download size={16} aria-hidden="true" />
                Download backup again
              </button>
            )}

            <div className="migration-cleanup-links">
              <p className="muted">
                Optional: you can also delete your old free Cloudflare Worker
                and GitHub copy (idle free Workers cost $0 if you leave them).
              </p>
              <a
                className="secondary full migration-link-btn"
                href="https://dash.cloudflare.com/?to=/:account/workers-and-pages"
                target="_blank"
                rel="noopener noreferrer"
              >
                Open Cloudflare Workers{" "}
                <ExternalLink size={15} aria-hidden="true" />
              </a>
              <a
                className="secondary full migration-link-btn"
                href={repositorySettingsUrl(workflowUrl)}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open GitHub repo settings{" "}
                <ExternalLink size={15} aria-hidden="true" />
              </a>
            </div>
            {!blocking && (
              <button type="button" className="text-button" onClick={close}>
                Done
              </button>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
