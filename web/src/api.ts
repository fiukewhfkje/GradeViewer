import type { HostedStatus } from "../shared/contracts";

export function signedOutStatus(auth?: HostedStatus["auth"]): HostedStatus {
  return { authenticated: false, connected: false, auth };
}

export type {
  HostedStatus as Status,
  HostedUser,
  UserFeatures,
  EditableUserFeatures,
  AdminOverview,
  AdminUserSummary,
  AdminUserResponse,
  AuthCapabilities,
  CheckEmailResponse,
  BrowserUsageOverview,
  RequestCodeResponse,
  VerifyCodeResponse,
  ImportBackupResponse,
  SyncedAppearance,
  SyncedWorkspaceResponse,
  SaveWorkspaceRequest,
  SaveWorkspaceResponse,
  PortalStatus,
} from "../shared/contracts";
export class RequestError extends Error {
  constructor(
    public code: string,
    public retryAfter?: number,
    public status?: number,
    public provider?: string,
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
export async function api<T>(
  path: string,
  data?: unknown,
  signal?: AbortSignal,
  workspaceUser?: string,
): Promise<T> {
  let response: Response;
  try {
    const timeout = AbortSignal.timeout(
      path === "admin/overview"
        ? 10_000
        : /^(campus|carmen)\/start$/.test(path)
          ? 75_000
          : 35_000,
    );
    response = await fetch("/api/" + path, {
      method: data === undefined ? "GET" : "POST",
      credentials: "same-origin",
      headers: {
        ...(data !== undefined && { "Content-Type": "application/json" }),
        ...(workspaceUser && { "X-Workspace-User": workspaceUser }),
      },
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
    );
  return value as T;
}
export const offlineMessage =
  "Can’t reach your site right now — you may be offline or on restricted Wi-Fi.";

const messages: Record<string, string> = {
  workspaceConflict:
    "Your grades changed on another device. Refresh to sync again.",
  workspaceAccountMismatch:
    "Check your connected account before syncing grades.",
  compatibilityUnavailable: "Connect Carmen to collect a compatibility report.",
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
  portalPasswordChanged: "Your session changed. Reconnect Infinite Campus.",
  portalMultipleStudents:
    "Multiple students were found in Infinite Campus. Single-student accounts are supported right now.",
  portalSignInInProgress:
    "Finish or cancel your active sign-in before importing a backup.",
  purgePending: "That account is currently being removed. Try again in a moment.",
  purgeFailed:
    "Couldn’t finish deleting that account’s vault because a sign-in browser is still closing. Try again in a moment.",
  requestTooLarge:
    "That request is too large. Try importing a smaller backup file.",
  userNotFound: "That account was not found.",
  visibilityAccountChanged:
    "Your Schoology account changed. Refresh before hiding or restoring classes.",
  networkUnavailable: offlineMessage,
  signInRequired: "Sign in with your email to continue.",
  inviteRequired:
    "GradeViewer is invite-only. Ask the host to approve your email.",
  invalidEmail: "Enter a valid email address.",
  invalidPassword: "That email or password wasn’t accepted.",
  passwordTooShort: "Choose a password with at least 12 characters.",
  invalidPasswordFormat: "Choose a password with 12 to 256 characters.",
  passwordSetupRequired: "Select Change and enter your email again to choose a password.",
  passwordAlreadySet: "A password is already set. Select Change and enter your email again to sign in.",
  ownerCannotReset: "Use the OWNER_PASSWORD_RESET Worker secret to reset the owner password.",
  userNotApproved: "Restore access before allowing a password reset.",
  ownerPasswordNotConfigured:
    "Set the OWNER_PASSWORD secret on your Cloudflare Worker to sign in with a password.",
  invalidCode:
    "That verification code wasn’t accepted. Check the code and try again.",
  codeExpired: "That verification code expired. Request a new code.",
  codeRateLimited: "Wait a moment before requesting another code.",
  featureDisabled: "This feature isn’t enabled for your account.",
  adminRequired: "Admin access is required.",
  userLimitReached: "The invite list has reached its user limit.",
  userAlreadyExists: "That email is already on the invite list.",
  cannotModifySelf: "You can’t revoke or remove your own owner account.",
  portalBrowserBusy:
    "Another sign-in browser is active right now. Try again in a moment.",
  portalBrowserMonthlyLimit:
    "The shared monthly sign-in browser limit was reached. It resets on the 1st of the month.",
  emailDeliveryUnavailable:
    "Email sign-in delivery isn’t configured on this server yet.",
  serverConfigRequired:
    "This hosted deployment is missing required server configuration.",
  invalidBackupFile:
    "That file isn’t a valid GradeViewer backup (.gvpack).",
  invalidBackupPassword:
    "That backup password wasn’t accepted. Use the app password you entered when exporting.",
  backupTooLarge: "That backup file is too large to import (max 10 MB).",
  loginLimited: "Too many attempts. Please wait before trying again.",
  resetBusy:
    "A sign-in is finishing. Try clearing your data again in a moment.",
  schoologyCredentialsRejected:
    "Schoology did not accept the API keys. Verify your key and secret in Schoology and try again.",
  schoologyAccessDenied:
    "Schoology denied API access. Check that your school allows personal API keys.",
  disconnectBeforeSwitchingAccounts:
    "Disconnect your existing provider connection before switching to a different account.",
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
