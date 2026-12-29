import { useState, type FormEvent } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Download,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import {
  api,
  RequestError,
  requestFeedback,
  type RequestFeedback,
} from "./api";
import { Dialog } from "./Dialogs";
import * as repository from "./repository";
import {
  HOSTED_APP_URL,
  encryptMigrationBackupWithinLimit,
  repositorySettingsUrl,
  type MigrationAppearance,
  type MigrationCredentialsBackup,
  type MigrationPayload,
} from "./core/migration";

const exportProviderLabels: Record<string, string> = {
  schoology: "Schoology",
  visibility: "hidden class settings",
  campus: "Infinite Campus",
  carmen: "CarmenCanvas",
};

function formatExportErrors(codes: string[]): string {
  const labels = codes.map((code) => exportProviderLabels[code] ?? code);
  return `GradeViewer couldn’t export ${labels.join(", ")}. Your old copy was not disconnected.`;
}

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

function downloadBlob(blob: Blob, filename: string) {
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
  const [archiveBlob, setArchiveBlob] = useState<Blob>();
  const [summary, setSummary] = useState<string[]>([]);
  const [metadataOmitted, setMetadataOmitted] = useState(false);
  const [cleanedUp, setCleanedUp] = useState(false);
  const [capturedWorkflowUrl, setCapturedWorkflowUrl] = useState(workflowUrl);

  async function disconnectOldCopy() {
    if (cleanedUp) return true;
    if (workflowUrl) setCapturedWorkflowUrl(workflowUrl);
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

  async function handleExport(event: FormEvent) {
    event.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const credentials = await api<MigrationCredentialsBackup>(
        "migration/export",
        { password },
      );
      if (credentials.errors?.length) {
        setError({
          tone: "error",
          message: formatExportErrors(credentials.errors),
        });
        return;
      }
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
      const { encrypted, metadataOmitted: omitted } =
        await encryptMigrationBackupWithinLimit(payload, password);
      const blob = new Blob([encrypted], { type: "application/json" });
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

      downloadBlob(blob, "gradeviewer-backup.gvpack");
      setArchiveBlob(blob);
      setSummary(items);
      setMetadataOmitted(omitted);
      setPassword("");
    } catch (failure) {
      if (
        failure instanceof RequestError &&
        failure.code === "migrationExportFailed" &&
        failure.details?.length
      ) {
        setError({
          tone: "error",
          message: formatExportErrors(failure.details),
        });
      } else {
        setError(requestFeedback(failure));
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmDisconnect() {
    if (busy || cleanedUp) return;
    setBusy(true);
    setError(undefined);
    try {
      await disconnectOldCopy();
      setDoneMode("exported");
    } catch (failure) {
      setError(requestFeedback(failure));
    } finally {
      setBusy(false);
    }
  }

  const resolvedWorkflowUrl = workflowUrl ?? capturedWorkflowUrl;
  const awaitingConfirmation = Boolean(archiveBlob) && !doneMode;
  const title = doneMode
    ? "Ready for the new GradeViewer"
    : awaitingConfirmation
      ? "Confirm your backup is saved"
      : "GradeViewer has moved";

  return (
    <Dialog
      title={title}
      close={blocking ? () => {} : close}
      dismissible={!blocking && !busy}
      hideClose={blocking}
    >
      <div className="migration-export">
        {!doneMode && !awaitingConfirmation ? (
          <>
            <p>
              Personal GradeViewer copies are retired and background Infinite
              Campus checks have stopped. Choose how you want to move — this old
              copy disconnects cleanly once you finish.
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
                onSubmit={(e) => void handleExport(e)}
              >
                <p className="muted">
                  Downloads an encrypted backup (<code>gradeviewer-backup.gvpack</code>).
                  This old copy stays connected until you confirm the file saved.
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
                    ? "Preparing backup…"
                    : "Download encrypted backup"}
                </button>
              </form>
            </details>
          </>
        ) : awaitingConfirmation ? (
          <>
            <div className="migration-check" role="status">
              <CheckCircle2 size={18} aria-hidden="true" />
              <span>
                Downloaded <code>gradeviewer-backup.gvpack</code>
                {summary.length > 0 ? ` (${summary.join(" · ")})` : ""}. Your
                old copy is still intact until you confirm below.
              </span>
            </div>

            {metadataOmitted && (
              <p className="muted">
                Cached course metadata was omitted so the backup fits under the
                10 MiB limit. Your grade history, What-If edits, and connections
                are preserved; live metadata refreshes automatically on the new
                app.
              </p>
            )}

            {error && (
              <p className="notice error" role="alert">
                {error.message}
              </p>
            )}

            <button
              type="button"
              className="primary full"
              disabled={busy}
              onClick={() => void handleConfirmDisconnect()}
            >
              {busy
                ? "Disconnecting old copy…"
                : "I saved gradeviewer-backup.gvpack — disconnect this old copy"}
              <ArrowRight size={16} aria-hidden="true" />
            </button>

            {archiveBlob && (
              <button
                type="button"
                className="secondary full"
                disabled={busy}
                onClick={() =>
                  downloadBlob(archiveBlob, "gradeviewer-backup.gvpack")
                }
              >
                <Download size={16} aria-hidden="true" />
                Download backup again
              </button>
            )}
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

            {metadataOmitted && doneMode === "exported" && (
              <p className="muted">
                Cached course metadata was omitted to fit under the 10 MiB
                limit; live metadata refreshes automatically on the new app.
              </p>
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
                  onClick={() => void handleConfirmDisconnect()}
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

            {archiveBlob && (
              <button
                type="button"
                className="secondary full"
                onClick={() =>
                  downloadBlob(archiveBlob, "gradeviewer-backup.gvpack")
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
                href={repositorySettingsUrl(resolvedWorkflowUrl)}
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
