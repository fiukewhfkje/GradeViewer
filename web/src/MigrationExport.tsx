import { useState, type FormEvent } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Download,
  ExternalLink,
  Trash2,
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
  onCleanupOldCopy,
  close,
}: {
  workflowUrl?: string;
  onCleanupOldCopy: () => Promise<void>;
  close: () => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RequestFeedback>();
  const [archive, setArchive] = useState<string>();
  const [summary, setSummary] = useState<string[]>([]);
  const [cleanedUp, setCleanedUp] = useState(false);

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
      setStep(2);
    } catch (failure) {
      setError(requestFeedback(failure));
    } finally {
      setBusy(false);
    }
  }

  async function handleCleanup() {
    if (busy || cleanedUp) return;
    setBusy(true);
    setError(undefined);
    try {
      await onCleanupOldCopy();
      setCleanedUp(true);
    } catch (failure) {
      setError(requestFeedback(failure));
    } finally {
      setBusy(false);
    }
  }

  const title =
    step === 1
      ? "Move to the new GradeViewer"
      : step === 2
        ? "Import into the new GradeViewer"
        : "Clean up this old copy";

  return (
    <Dialog title={title} close={close} dismissible={!busy}>
      <div className="migration-export">
        <p className="migration-step">Step {step} of 3</p>

        {step === 1 && (
          <form className="dialog-form" onSubmit={(e) => void handleExport(e)}>
            <p>
              Export one encrypted backup file (<code>gradeviewer-backup.gvpack</code>)
              with your grades, history graphs, What-If edits, GPA settings,
              appearance, Schoology keys, and Infinite Campus session.
            </p>
            <p className="muted">
              This old copy stays untouched as a backup until you’re ready to
              clean it up.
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
            {error && (
              <p className="notice error" role="alert">
                {error.message}
              </p>
            )}
            <button className="primary full" disabled={busy || !password}>
              <Download size={17} aria-hidden="true" />
              {busy ? "Creating encrypted backup…" : "Download encrypted backup"}
            </button>
          </form>
        )}

        {step === 2 && (
          <>
            <div className="migration-check" role="status">
              <CheckCircle2 size={18} aria-hidden="true" />
              <span>
                Downloaded <code>gradeviewer-backup.gvpack</code>
                {summary.length > 0 ? ` (${summary.join(" · ")})` : ""}.
              </span>
            </div>
            <ol className="migration-steps-list">
              <li>
                Open the new GradeViewer and sign in with your approved email.
              </li>
              <li>
                Tap <strong>Import your backup</strong>, select{" "}
                <code>gradeviewer-backup.gvpack</code>, and enter the same app
                password.
              </li>
              <li>
                Check that your classes and grade history look right, then come
                back here.
              </li>
            </ol>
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
            <button
              type="button"
              className="text-button"
              onClick={() => setStep(3)}
            >
              I verified my grades on the new app{" "}
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          </>
        )}

        {step === 3 && (
          <>
            <p>
              Disconnect this old copy so it stops pinging Infinite Campus every
              20 minutes and won’t conflict with your new session. This only
              erases saved copies on this old Worker — it does{" "}
              <strong>not</strong> log you out of Schoology, Infinite Campus, or
              the new GradeViewer.
            </p>
            {error && (
              <p className="notice error" role="alert">
                {error.message}
              </p>
            )}
            {cleanedUp ? (
              <div className="migration-check" role="status">
                <CheckCircle2 size={18} aria-hidden="true" />
                <span>
                  Old copy disconnected and background checks stopped.
                </span>
              </div>
            ) : (
              <button
                type="button"
                className="primary full"
                disabled={busy}
                onClick={() => void handleCleanup()}
              >
                <Trash2 size={16} aria-hidden="true" />
                {busy ? "Disconnecting old copy…" : "Disconnect old Schoology & IC"}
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
            <button type="button" className="text-button" onClick={close}>
              Done
            </button>
          </>
        )}
      </div>
    </Dialog>
  );
}
