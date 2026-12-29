import { load } from "../web/src/repository";
import { encryptMigrationBackupWithinLimit, type MigrationCredentialsBackup } from "../web/src/core/migration";

const form = document.querySelector("form")!;
const button = form.querySelector("button")!;
const field = form.querySelector("input")!;
const message = document.querySelector("output")!;
const download = document.querySelector<HTMLAnchorElement>("#download")!;
form.onsubmit = async (event) => {
  event.preventDefault();
  if (button.disabled) return;
  button.disabled = true;
  message.textContent = "Checking your old app password…";
  const password = field.value;
  const post = (action: string) =>
    fetch("/api/personal/" + action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
  try {
    const login = await post("login");
    if (!login.ok) {
      message.textContent =
        login.status === 401
          ? "Check your old app password and try again."
          : "Couldn’t unlock your old copy. Try again later.";
      return;
    }
    const saved = await load();
    if (!saved.courses.length && !saved.archivedSchoology?.length) {
      message.textContent =
        "No saved courses here. Open this link in the browser and profile where you used your personal GradeViewer.";
      return;
    }
    const response = await post("export");
    if (!response.ok) throw new Error();
    const credentials = await response.json<MigrationCredentialsBackup>();
    if (credentials.errors?.length) throw new Error();
    const { encrypted } = await encryptMigrationBackupWithinLimit(
      {
        schema: 1,
        sourceOrigin: location.origin,
        exportedAt: Date.now(),
        local: {
          saved,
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
    message.textContent =
      "Your encrypted backup is ready. Import it in Settings → App data with your old password. Your original data stays here.";
    download.click();
  } catch {
    message.textContent =
      "Couldn’t make the backup. Your original data is unchanged. Try again or contact the host.";
  } finally {
    button.disabled = false;
  }
};
