import type {
  CarmenDiagnostics,
  CarmenRecoveryStep,
} from "./core/carmen-diagnostics";
import type { SchoologyVisibility } from "./core/model";
import type { UpdateDispatchInfo } from "./updates";
export class RequestError extends Error {
  constructor(
    public code: string,
    public retryAfter?: number,
    public status?: number,
    public provider?: string,
    public details?: string[],
  ) {
    super(code);
  }
}
export type ApiResult<T> =
  | { ok: true; value: T; generation?: number }
  | { ok: false; error: string; status: number; retryAfter?: number };
export function resultValue<T>(result: ApiResult<T>, provider?: string): T {
  if (!result.ok)
    throw new RequestError(
      result.error,
      result.retryAfter,
      result.status,
      provider,
    );
  return result.value;
}
export interface PortalStatus {
  connected: boolean;
  needsReconnect: boolean;
  selected: string[];
  maintenance?: boolean;
  nextMaintenance?: number;
  lastKeepalive?: number;
  recentOutage?: "maintenance" | "unavailable";
  diagnostics?: CarmenDiagnostics;
  compatibilityReportAvailable?: boolean;
  recoveryBlocked?: CarmenRecoveryStep;
  portal?: string;
  lastVerified?: number;
  cooldown?: number;
}
export interface Status {
  needsPassword?: true;
  resetId?: string;
  updateDispatch?: UpdateDispatchInfo;
  schoologyVisibility?: SchoologyVisibility;
  portals?: { campus?: PortalStatus; carmen?: PortalStatus };
  schoologyConnected?: boolean;
  authenticated: boolean;
  connected: boolean;
  account?: string;
  sessionExpires?: number;
  revision?: string;
  committedScan?: string;
  cooldown?: number;
  refreshAvailableAt?: number;
  sunset?: boolean;
}
export async function api<T>(
  path: string,
  data?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  try {
    const timeout = AbortSignal.timeout(
      /^(campus|carmen)\/start$/.test(path) ? 75_000 : 35_000,
    );
    response = await fetch("/api/" + path, {
      method: data === undefined ? "GET" : "POST",
      credentials: "same-origin",
      headers: data === undefined ? {} : { "Content-Type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    throw new RequestError("networkUnavailable");
  }
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new RequestError("invalidResponse", undefined, response.status);
  }
  if (response.status === 206)
    throw new RequestError("invalidResponse", undefined, response.status);
  if (!response.ok)
    throw new RequestError(
      value &&
        typeof value === "object" &&
        "error" in value &&
        typeof value.error === "string"
        ? value.error
        : "requestFailed",
      value &&
        typeof value === "object" &&
        "retryAfter" in value &&
        typeof value.retryAfter === "number"
        ? value.retryAfter
        : undefined,
      response.status,
      path.startsWith("carmen/") ? "carmen" : undefined,
      value &&
        typeof value === "object" &&
        "errors" in value &&
        Array.isArray(value.errors) &&
        value.errors.every((item): item is string => typeof item === "string")
        ? value.errors
        : undefined,
    );
  return value as T;
}
export const offlineMessage =
  "Can’t reach your site right now — you may be offline or on restricted Wi-Fi.";

const messages: Record<string, string> = {
  compatibilityUnavailable: "Connect Carmen to collect a compatibility report.",
  invalidNewPassword: "Choose a new password between 12 and 256 characters.",
  passwordUnchanged: "Choose a password different from your current password.",
  portalRequestBlocked:
    "Carmen rejected GradeViewer’s connection check. Your browser sign-in may still be active. Details were saved for troubleshooting.",
  portalTimeout:
    "The grade service took too long to respond. Your saved grades are retained.",
  malformedCanvas:
    "Carmen returned an unsupported response. Your saved grades are retained.",
  portalTooLarge:
    "The course data exceeds the supported sync limit. Your saved grades are retained.",
  portalTooManyCourses:
    "This account has more courses than the supported sync limit.",

  portalChooseStudent:
    "Choose your district and open Campus Student in the sign-in window, then finish connecting.",
  invalidCampusURL: "Enter your district’s Campus Student sign-in address.",
  schoologyFirst: "Connect Schoology before adding Infinite Campus classes.",
  portalConnectRequired: "Connect Infinite Campus in Settings first.",
  portalMaintenanceAutomatic:
    "Session checks are automatic. Reload to see the updated Settings.",
  portalSignInRequired:
    "Reconnect Infinite Campus to refresh your grades. Your saved grades are retained.",
  portalSignInExpired: "That sign-in window expired. Start a new sign-in.",
  portalBrowserCaptureFailed:
    "GradeViewer couldn’t read the temporary sign-in browser. Retry the connection check.",
  portalSessionUnverified:
    "Campus Student opened, but GradeViewer couldn’t verify its session. Retry the connection check.",
  portalVerificationUnavailable:
    "Infinite Campus is temporarily unavailable. Your saved grades are still available. Retry the connection check when Campus is back.",
  campusMaintenance:
    "Infinite Campus is undergoing maintenance. Try again after maintenance ends. Your saved grades are still available.",
  portalAccountChanged:
    "This is a different Infinite Campus student. Disconnect Infinite Campus before switching students.",
  portalDisconnectFirst:
    "Disconnect Infinite Campus before changing districts.",
  campusIdentityUnsupported:
    "This district returned an unsupported student identity. The connection was not changed.",
  malformedCampus:
    "Infinite Campus returned an unsupported response. Your saved grades are retained.",
  portalUnavailable:
    "Infinite Campus is temporarily unavailable. Try again when Campus is back. Your saved grades are still available.",
  portalAccessDenied:
    "Infinite Campus denied access. Your saved grades are retained.",
  portalRateLimited:
    "Infinite Campus is limiting requests. Please wait and retry.",
  portalBrowserBudget:
    "GradeViewer’s daily sign-in allowance is used up. It resets at midnight UTC.",
  portalBrowserDailyLimit:
    "Cloudflare’s daily browser time is used up. It resets at midnight UTC.",
  portalBrowserRateLimited:
    "Cloudflare is limiting new sign-in browsers. Wait a moment and try again.",
  browserUnavailable:
    "GradeViewer couldn’t prepare the sign-in browser. Please try again.",
  portalPasswordChanged:
    "Your app password changed. Reconnect Infinite Campus.",
  networkUnavailable: offlineMessage,
  unlockRequired: "Unlock your app in Settings.",
  incorrectAppPassword: "That app password was not accepted.",
  passwordSetupRequired: "Choose an app password to continue.",
  passwordAlreadySet: "An app password is already set. Unlock GradeViewer to continue.",
  resetSetupBrowserRequired: "Finish choosing a password in the browser that reset GradeViewer.",
  resetBusy: "An update or sign-in is finishing. Try resetting again in a moment.",
  disconnectBusy: "An active sign-in is finishing. Try disconnecting again in a moment.",
  backupTooLarge:
    "This backup exceeds the 10 MiB limit even without cached metadata. Your old copy was not disconnected. Use “Disconnect old copy & start fresh” to move with your live grades.",
  migrationExportFailed:
    "GradeViewer couldn’t export one or more saved connections. Your old copy was not disconnected.",
  migrationSunsetActive:
    "Personal GradeViewer copies are retired. Export your backup or disconnect this old copy to move to the new GradeViewer.",
  resetRequiresUpdate: "This Worker hasn’t received the data reset update. Install the latest GradeViewer update, then try again.",
  resetUnconfirmed: "GradeViewer couldn’t confirm the reset. Reopen the app to see whether it returns to password setup before trying again.",
  githubAuthorizationUnavailable: "Couldn’t connect to GitHub. Try again.",
  loginLimited: "Too many attempts. Please wait before trying again.",
  deploymentPasswordRequired:
    "This Worker needs its existing APP_PASSWORD secret. Restore it in Cloudflare, then reopen GradeViewer.",
  setupPasswordTooShort:
    "Remove the short APP_PASSWORD from this new Worker’s Cloudflare settings, then reopen GradeViewer to choose your password.",
  setupWorkerAddressRequired:
    "Open the workers.dev address listed under your gradeviewer Worker’s Domains & Routes to choose your first password.",
  setupGitDeploymentRequired:
    "Finish deploying your personal GitHub copy through Cloudflare Workers & Pages. Then open its workers.dev address to choose your password.",
  schoologyCredentialsRejected:
    "Schoology did not accept the API keys. Verify your key and secret in Schoology and try again.",
  schoologyAccessDenied:
    "Schoology denied API access. Check that your school allows personal API keys.",
  disconnectBeforeSwitchingAccounts:
    "Disconnect before connecting a different Schoology account.",
  reenterSchoologyKeys:
    "GradeViewer couldn’t read the saved Schoology keys. Enter your key and secret again to reconnect.",
  rateLimited: "Schoology is limiting requests. Your saved data is retained.",
  providerUnavailable: "Schoology is unavailable. Your saved data is retained.",
  malformedProvider:
    "Schoology returned an unsupported response. Your saved data is retained.",
  malformed:
    "Schoology returned an unsupported response. Your saved data is retained.",
  storageFailed:
    "Your browser could not save grades. Free some storage and retry.",
  incompleteSnapshot:
    "The snapshot was incomplete. Your saved data is retained.",
};
export const errorMessage = (error: unknown): string => {
  const message =
    error instanceof Error
      ? Object.hasOwn(messages, error.message)
        ? messages[error.message]
        : "Unable to complete this request. Your saved data is retained."
      : "Unable to complete this request.";
  return error instanceof RequestError && error.provider === "carmen"
    ? message
        .replaceAll("Campus Student", "CarmenCanvas")
        .replaceAll("when Campus is back", "when Carmen is back")
        .replaceAll("Infinite Campus", "Carmen")
    : message;
};

export const isOffline = (error: unknown) =>
  error instanceof RequestError
    ? error.code === "networkUnavailable"
    : !navigator.onLine;

export interface RequestFeedback {
  tone: "offline" | "error" | "cooldown";
  message: string;
}

export function requestFeedback(error: unknown): RequestFeedback {
  if (error instanceof RequestError && error.code === "rateLimited")
    return { tone: "cooldown", message: errorMessage(error) };
  return isOffline(error)
    ? { tone: "offline", message: offlineMessage }
    : { tone: "error", message: errorMessage(error) };
}
