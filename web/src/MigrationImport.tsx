import {
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  Eye,
  EyeOff,
  FileUp,
  Upload,
} from "lucide-react";
import {
  MAX_BACKUP_BYTES,
  MigrationError,
  decryptMigrationBackup,
  type MigrationPayload,
  type MigrationAppearance,
  type MigrationCredentialsBackup,
} from "../shared/migration";
import {
  api,
  errorMessage,
  RequestError,
  type ImportBackupResponse,
  type UserFeatures,
} from "./api";
import type { useAppearance } from "./Appearance";
import { isSchoology, type SavedState } from "./core/model";

interface SummaryRow {
  tone: "ok" | "warn" | "info";
  text: string;
}

function sanitizeSavedState(
  saved: SavedState,
  features: UserFeatures,
  verifiedAccount?: string,
): SavedState {
  const courses = saved.courses.filter((course) => {
    const provider = course.fields.provider ?? "schoology";
    if (provider === "carmen") return features.carmen;
    if (provider === "campus") return features.campus;
    return features.schoology;
  });
  const enabled = ([id]: [string, unknown]) => {
    if (id.startsWith("carmen:")) return features.carmen;
    if (id.startsWith("campus:")) return features.campus;
    return features.schoology;
  };
  const scenarios = Object.fromEntries(
    Object.entries(saved.scenarios).filter(enabled),
  );
  const archivedSchoology = features.schoology
    ? saved.archivedSchoology?.filter((c) => isSchoology(c))
    : undefined;
  return {
    schema: 1,
    account: verifiedAccount,
    courses,
    ...(archivedSchoology ? { archivedSchoology } : {}),
    scenarios,
    ...(features.dublinGpa && saved.gpa
      ? {
          gpa: {
            weighting: saved.gpa.weighting,
            courses: Object.fromEntries(
              Object.entries(saved.gpa.courses ?? {}).filter(enabled),
            ),
          },
        }
      : {}),
    ...(features.carmen && features.osuGpa && saved.carmenGpa
      ? { carmenGpa: saved.carmenGpa }
      : {}),
    ...(features.schoology && saved.hiddenSchoology
      ? { hiddenSchoology: saved.hiddenSchoology }
      : {}),
    ...(features.schoology && saved.schoologyVisibility
      ? { schoologyVisibility: saved.schoologyVisibility }
      : {}),
    ...(features.schoology && saved.metadata
      ? { metadata: saved.metadata }
      : {}),
    ...(features.campus && saved.campusSelected
      ? { campusSelected: saved.campusSelected }
      : {}),
    primaryLms:
      features.carmen && saved.primaryLms === "carmen" ? "carmen" : "schoology",
  };
}

function applyAppearance(
  raw: MigrationAppearance | undefined,
  appearance: ReturnType<typeof useAppearance>,
): boolean {
  if (!raw) return false;
  let changed = false;
  if (raw.theme === "system" || raw.theme === "light" || raw.theme === "dark") {
    appearance.setTheme(raw.theme);
    changed = true;
  }
  if (
    raw.motion === "system" ||
    raw.motion === "reduce" ||
    raw.motion === "full"
  ) {
    appearance.setMotion(raw.motion);
    changed = true;
  }
  if (raw.gradeOrder === "percent" || raw.gradeOrder === "letter") {
    appearance.setGradeOrder(raw.gradeOrder);
    changed = true;
  }
  if (raw.courseDensity === "comfortable" || raw.courseDensity === "compact") {
    appearance.setCourseDensity(raw.courseDensity);
    changed = true;
  }
  if (raw.courseLayout === "grid" || raw.courseLayout === "list") {
    appearance.setCourseLayout(raw.courseLayout);
    changed = true;
  }
  return changed;
}

interface RestoreOptions {
  features: UserFeatures;
  appearance: ReturnType<typeof useAppearance>;
  currentAccount?: string;
  captureGeneration?: () => Promise<number>;
  expectedGeneration?: number;
  onImported: (
    saved: SavedState | undefined,
    response: ImportBackupResponse | undefined,
    importedAccount?: string,
    expectedGeneration?: number,
  ) => Promise<void>;
}

export function checkImportAccount(response?: ImportBackupResponse) {
  if (
    response?.schoology.error === "disconnectBeforeSwitchingAccounts" ||
    response?.campus.error === "disconnectBeforeSwitchingAccounts" ||
    response?.carmen.error === "disconnectBeforeSwitchingAccounts"
  )
    throw new RequestError("disconnectBeforeSwitchingAccounts", undefined, 409);
}

export async function restoreBackup(
  payload: MigrationPayload,
  {
    features,
    appearance,
    currentAccount,
    captureGeneration,
    expectedGeneration,
    onImported,
  }: RestoreOptions,
) {
  const rows: SummaryRow[] = [];
  const backupAccount =
    payload.credentials?.schoology?.account ?? payload.local?.saved?.account;
  if (currentAccount && payload.local?.saved) {
    if (!backupAccount || backupAccount !== currentAccount)
      throw new RequestError(
        "disconnectBeforeSwitchingAccounts",
        undefined,
        409,
      );
  }
  if (
    expectedGeneration !== undefined &&
    captureGeneration &&
    (await captureGeneration()) !== expectedGeneration
  )
    throw new Error("accountChanged");

  let response: ImportBackupResponse | undefined;
  const creds = payload.credentials;
  if (creds) {
    const filtered: MigrationCredentialsBackup = {
      ...(features.schoology && creds.schoology
        ? { schoology: creds.schoology }
        : {}),
      ...(features.schoology && creds.visibility
        ? { visibility: creds.visibility }
        : {}),
      ...(features.campus && creds.campus ? { campus: creds.campus } : {}),
      ...(features.carmen && creds.carmen ? { carmen: creds.carmen } : {}),
    };
    if (Object.keys(filtered).length > 0) {
      try {
        response = await api<ImportBackupResponse>(
          "account/import-backup",
          filtered,
        );
      } catch (error) {
        if (
          error instanceof RequestError &&
          (error.status === 401 ||
            error.code === "signInRequired" ||
            error.status === 409 ||
            error.code === "disconnectBeforeSwitchingAccounts")
        )
          throw error;
        rows.push({
          tone: "warn",
          text: "Provider credentials couldn’t be uploaded. Reconnect your providers manually in Settings.",
        });
      }
    }
    if (response) {
      checkImportAccount(response);
      if (response.schoology.keptExisting) {
        rows.push(
          response.schoology.status === "failed"
            ? {
                tone: "warn",
                text: "Backup Schoology keys weren’t accepted, so your existing active Schoology connection was kept.",
              }
            : {
                tone: "ok",
                text: "Kept your existing active Schoology connection.",
              },
        );
      } else if (response.schoology.status === "connected") {
        rows.push({
          tone: "ok",
          text: "Schoology API keys verified and saved to your private vault.",
        });
      } else if (response.schoology.status === "failed") {
        rows.push({
          tone: "warn",
          text:
            "Schoology keys couldn’t be verified (" +
            errorMessage(new Error(response.schoology.error ?? "")) +
            "). Re-enter them in Settings.",
        });
      }
      if (
        response.visibility.status === "imported" &&
        response.visibility.count > 0
      ) {
        rows.push({
          tone: "ok",
          text: `Restored ${response.visibility.count} hidden ${response.visibility.count === 1 ? "class" : "classes"}.`,
        });
      }
      if (response.campus.keptExisting) {
        rows.push({
          tone: "ok",
          text: "Kept your existing active Infinite Campus connection.",
        });
      } else if (response.campus.status === "connected") {
        rows.push({
          tone: "ok",
          text: "Infinite Campus session verified and active.",
        });
      } else if (response.campus.status === "needsReconnect") {
        rows.push({
          tone: "warn",
          text: "The backup’s Infinite Campus session couldn’t be verified. Check your connection in Settings.",
        });
      } else if (response.campus.status === "failed") {
        rows.push({
          tone: "warn",
          text: "Infinite Campus couldn’t be imported. Reconnect it in Settings.",
        });
      }
      if (response.carmen.keptExisting) {
        rows.push({
          tone: "ok",
          text: "Kept your existing active CarmenCanvas connection.",
        });
      } else if (response.carmen.status === "connected") {
        rows.push({
          tone: "ok",
          text: "CarmenCanvas session verified and active.",
        });
      } else if (
        response.carmen.status === "needsReconnect" ||
        response.carmen.status === "failed"
      ) {
        rows.push({
          tone: "warn",
          text: "The backup’s CarmenCanvas session couldn’t be verified. Check your connection in Settings.",
        });
      }
    }
  }

  let sanitized: SavedState | undefined;
  const resolvedAccount = response?.account ?? currentAccount;
  if (payload.local?.saved) {
    sanitized = sanitizeSavedState(
      payload.local.saved,
      features,
      resolvedAccount,
    );
    const courseCount = sanitized.courses.length;
    const scenarioCount = Object.keys(sanitized.scenarios).length;
    const obsCount = sanitized.courses.reduce(
      (sum, c) => sum + (Array.isArray(c.history) ? c.history.length : 0),
      0,
    );
    rows.unshift({
      tone: "ok",
      text: `Restored ${courseCount} ${courseCount === 1 ? "course" : "courses"}, ${obsCount} history ${obsCount === 1 ? "point" : "points"}${scenarioCount > 0 ? `, and ${scenarioCount} What-If ${scenarioCount === 1 ? "scenario" : "scenarios"}` : ""}.`,
    });
  }

  await onImported(
    sanitized,
    response,
    resolvedAccount ? undefined : backupAccount,
    expectedGeneration,
  );

  const appearanceRestored = applyAppearance(
    payload.local?.appearance,
    appearance,
  );
  if (appearanceRestored) {
    rows.push({
      tone: "ok",
      text: "Theme, grade order, and layout preferences restored.",
    });
  }

  if (rows.length === 0) {
    rows.push({
      tone: "info",
      text: "Backup verified, with no additional data to import.",
    });
  }

  return rows;
}

export function MigrationImport({
  features,
  appearance,
  currentAccount,
  captureGeneration,
  onImported,
  onBusyChange,
  onDone,
  onBack,
  backLabel = "Back to setup",
}: RestoreOptions & {
  onBusyChange?: (busy: boolean) => void;
  onDone: () => void;
  onBack?: () => void;
  backLabel?: string;
}) {
  const fileInputId = useId();
  const [file, setFile] = useState<File>();
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [summary, setSummary] = useState<SummaryRow[]>();
  const fileInput = useRef<HTMLInputElement>(null);

  function pickFile(event: ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files?.[0];
    setError("");
    if (!picked) {
      setFile(undefined);
      return;
    }
    if (picked.size > MAX_BACKUP_BYTES) {
      setFile(undefined);
      setError(errorMessage(new MigrationError("backupTooLarge")));
      return;
    }
    setFile(picked);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file || !password.trim() || busy) return;
    setBusy(true);
    onBusyChange?.(true);
    setError("");
    try {
      const expectedGeneration = captureGeneration
        ? await captureGeneration()
        : undefined;
      const rawText = await file.text();
      const payload = await decryptMigrationBackup(rawText, password);
      const rows = await restoreBackup(payload, {
        features,
        appearance,
        currentAccount,
        captureGeneration,
        expectedGeneration,
        onImported,
      });
      setPassword("");
      setShowPassword(false);
      setSummary(rows);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  if (summary) {
    return (
      <div className="migration-import">
        <ul className="migration-summary" aria-label="Import summary">
          {summary.map((row, index) => (
            <li key={index} className={`migration-row ${row.tone}`}>
              {row.tone === "warn" ? (
                <AlertCircle size={17} aria-hidden="true" />
              ) : (
                <CheckCircle2 size={17} aria-hidden="true" />
              )}
              <span>{row.text}</span>
            </li>
          ))}
        </ul>
        <p className="muted">
          Once everything looks right, delete the downloaded{" "}
          <code>.gvpack</code> file so your backup keys aren’t left in
          Downloads.
        </p>
        <button type="button" className="primary full" onClick={onDone}>
          Open my grades
        </button>
      </div>
    );
  }

  return (
    <form className="migration-import" onSubmit={(e) => void submit(e)}>
      {onBack && (
        <button
          type="button"
          className="text-button migration-back"
          disabled={busy}
          onClick={onBack}
        >
          <ChevronLeft size={16} aria-hidden="true" />
          {backLabel}
        </button>
      )}
      <p>
        Import the encrypted <code>.gvpack</code> backup exported from your
        personal GradeViewer. Grades, history, and What-If edits stay in this
        browser; only your provider connections sync to your private vault.
      </p>

      <div className="migration-file">
        <input
          ref={fileInput}
          id={fileInputId}
          type="file"
          tabIndex={-1}
          aria-hidden="true"
          disabled={busy}
          onChange={pickFile}
        />
        <button
          type="button"
          className="secondary full migration-pick"
          disabled={busy}
          onClick={() => fileInput.current?.click()}
        >
          <FileUp size={17} aria-hidden="true" />
          {file ? file.name : "Choose gradeviewer-backup.gvpack"}
        </button>
        {file && (
          <span className="muted">
            {(file.size / 1024).toLocaleString(undefined, {
              maximumFractionDigits: 1,
            })}{" "}
            KB selected
          </span>
        )}
      </div>

      <label>
        Backup password
        <span className="password-field">
          <input
            name="backupPassword"
            type={showPassword ? "text" : "password"}
            autoComplete="off"
            spellCheck={false}
            placeholder="Your old GradeViewer password…"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={busy}
            required
          />
          <button
            type="button"
            className="password-toggle"
            aria-label={
              showPassword ? "Hide backup password" : "Show backup password"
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

      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}

      <button
        className="primary full"
        disabled={busy || !file || !password.trim()}
      >
        <Upload size={17} aria-hidden="true" />
        {busy ? "Decrypting & importing…" : "Import my grades & settings"}
      </button>
    </form>
  );
}
