import { load } from "../web/src/repository";
import {
  encryptMigrationBackupWithinLimit,
  type MigrationCredentialsBackup,
} from "../web/src/core/migration";

const form = document.querySelector("form")!;
const button = form.querySelector("button")!;
const field = form.querySelector("input")!;
const message = document.querySelector("output")!;
const download = document.querySelector<HTMLAnchorElement>("#download")!;

const providerLabels: Record<string, string> = {
  schoology: "Schoology",
  visibility: "hidden classes",
  campus: "Infinite Campus",
  carmen: "CarmenCanvas",
};

function setMessage(text: string, tone?: "ok" | "error") {
  message.textContent = text;
  if (tone) message.dataset.tone = tone;
  else delete message.dataset.tone;
  if (tone === "error") message.setAttribute("role", "alert");
  else message.setAttribute("role", "status");
}

function formatProviders(errors: unknown): string {
  if (!Array.isArray(errors) || !errors.length) return "";
  return errors
    .filter((x): x is string => typeof x === "string")
    .map((key) => providerLabels[key] ?? key)
    .join(", ");
}

form.onsubmit = async (event) => {
  event.preventDefault();
  if (button.disabled) return;
  button.disabled = true;
  setMessage("Checking your old app password…");
  const password = field.value;
  const post = (action: string) =>
    fetch("/api/personal/" + action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
      signal: AbortSignal.timeout(35_000),
    });
  try {
    const login = await post("login");
    if (!login.ok) {
      setMessage(
        login.status === 401
          ? "Check your old app password and try again."
          : "Couldn’t unlock your old copy. Try again later.",
        "error",
      );
      return;
    }
    const saved = await load();
    const hasLocalCourses =
      saved.courses.length > 0 || Boolean(saved.archivedSchoology?.length);
    const response = await post("export");
    const body = (await response.json().catch(() => undefined)) as
      | (MigrationCredentialsBackup & { error?: string; errors?: string[] })
      | undefined;
    if (!response.ok || body?.errors?.length) {
      const failed = formatProviders(body?.errors);
      setMessage(
        failed
          ? `Couldn’t export saved connections (${failed}). Your original data is unchanged. Try again or contact the host.`
          : "Couldn’t export saved connections. Your original data is unchanged. Try again or contact the host.",
        "error",
      );
      return;
    }
    const credentials: MigrationCredentialsBackup = body ?? {};
    const hasCredentials = Boolean(
      credentials.schoology ||
        credentials.visibility ||
        credentials.campus ||
        credentials.carmen,
    );
    if (!hasLocalCourses && !hasCredentials) {
      setMessage(
        "No saved courses or provider connections were found in this browser. Open this link in the browser and profile where you used your personal GradeViewer.",
        "error",
      );
      return;
    }
    const { encrypted, metadataOmitted } =
      await encryptMigrationBackupWithinLimit(
        {
          schema: 1,
          sourceOrigin: location.origin,
          exportedAt: Date.now(),
          local: {
            ...(hasLocalCourses ? { saved } : {}),
            appearance: {
              theme: localStorage.theme,
              gradeOrder: localStorage.gradeOrder,
              courseDensity: localStorage.courseDensity,
              courseLayout: localStorage.courseLayout,
              motion: localStorage.motion,
            },
          },
          credentials,
        },
        password,
      );
    if (download.href) URL.revokeObjectURL(download.href);
    download.href = URL.createObjectURL(
      new Blob([encrypted], { type: "application/json" }),
    );
    download.hidden = false;
    field.value = "";
    const parts = [
      hasLocalCourses
        ? "Your encrypted backup is ready."
        : "Your encrypted connections-only backup is ready (no local grade history was found in this browser — open this link in your original browser if you also want past grade graphs).",
      "Import it during first-time setup or in Settings → App data with your old password.",
      "If the download didn’t start automatically, tap Download backup again.",
    ];
    if (metadataOmitted)
      parts.push(
        "Cached Schoology sync metadata was omitted to stay under the 10 MB limit; grades, history, and What-If edits are all included.",
      );
    parts.push("Your original data stays here.");
    setMessage(parts.join(" "), "ok");
    download.click();
  } catch (error) {
    if (error instanceof Error && error.message === "backupTooLarge") {
      setMessage(
        "This backup exceeds the 10 MB limit even after trimming cached metadata. Your original data is unchanged.",
        "error",
      );
      return;
    }
    setMessage(
      "Couldn’t make the backup. Your original data is unchanged. Try again or contact the host.",
      "error",
    );
  } finally {
    button.disabled = false;
  }
};
