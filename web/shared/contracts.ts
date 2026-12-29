import type {
  CarmenDiagnostics,
  CarmenRecoveryStep,
} from "../src/core/carmen-diagnostics";
import type { SavedState, SchoologyVisibility } from "../src/core/model";

export type UserRole = "owner" | "member";

export interface UserFeatures {
  schoology: boolean;
  campus: boolean;
  carmen: boolean;
  dublinGpa: boolean;
  osuGpa: boolean;
  admin: boolean;
}

export type EditableUserFeatures = Omit<UserFeatures, "admin">;

export const OWNER_DEFAULT_FEATURES: UserFeatures = {
  schoology: true,
  campus: true,
  carmen: true,
  dublinGpa: true,
  osuGpa: true,
  admin: true,
};

export const MEMBER_DEFAULT_FEATURES: UserFeatures = {
  schoology: true,
  campus: true,
  carmen: false,
  dublinGpa: true,
  osuGpa: false,
  admin: false,
};

export interface HostedUser {
  id: string;
  email: string;
  role: UserRole;
  features: UserFeatures;
}

export interface ProviderFlags {
  schoology: boolean;
  campus: boolean;
  carmen: boolean;
}

export interface AdminUserSummary {
  id: string;
  email: string;
  role: UserRole;
  approved: boolean;
  features: UserFeatures;
  createdAt: number;
  lastSeenAt?: number;
  hasPassword?: boolean;
  passwordResetAllowed?: boolean;
  passwordResetExpiresAt?: number;
  providers: ProviderFlags;
}

export interface AuthCapabilities {
  password: boolean;
  emailCode: boolean;
}

export interface CheckEmailResponse {
  ok: true;
  email: string;
  step: "password" | "setPassword" | "emailCode";
  mode?: "setup" | "reset";
}

export interface AdminUserResponse {
  ok: true;
  user: AdminUserSummary;
}

export interface BrowserUsageOverview {
  month: string;
  usedMs: number;
  limitMs: number;
  activeSessions: number;
  maxConcurrent: number;
  recoveries: number;
  interactiveLogins: number;
}

export interface DeploymentOverview {
  host: string;
  emailDelivery: "resend" | "webhook" | "dev" | "unconfigured";
  originLocked: boolean;
}

export interface AdminOverview {
  deployment: DeploymentOverview;
  maxUsers: number;
  approvedCount: number;
  activeConnections: Record<keyof ProviderFlags, number>;
  browser: BrowserUsageOverview;
  users: AdminUserSummary[];
}

export interface RequestCodeResponse {
  ok: true;
  email: string;
  expiresAt: number;
  resendAfterMs: number;
  delivery: "email" | "webhook" | "dev";
  devCode?: string;
}

export interface VerifyCodeResponse {
  ok: true;
  user: HostedUser;
  sessionExpires: number;
}

export interface ImportBackupResponse {
  ok: true;
  account?: string;
  revision: string;
  schoology: {
    status: "connected" | "skipped" | "disabled" | "failed";
    account?: string;
    keptExisting?: boolean;
    error?: string;
  };
  visibility: {
    status: "imported" | "skipped";
    count: number;
  };
  campus: {
    status: "connected" | "needsReconnect" | "skipped" | "disabled" | "failed";
    selectedCount?: number;
    keptExisting?: boolean;
    error?: string;
  };
  carmen: {
    status: "connected" | "needsReconnect" | "skipped" | "disabled" | "failed";
    keptExisting?: boolean;
    error?: string;
  };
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

export interface SyncedAppearance {
  theme?: "system" | "light" | "dark";
  motion?: "system" | "reduce" | "full";
  gradeOrder?: "percent" | "letter";
  courseDensity?: "comfortable" | "compact";
  courseLayout?: "grid" | "list";
}

export interface SyncedWorkspaceResponse {
  revision: number;
  updatedAt?: number;
  saved?: SavedState;
  appearance?: SyncedAppearance;
  status?: HostedStatus;
}

export interface SaveWorkspaceRequest {
  baseRevision?: number;
  saved: SavedState;
  appearance?: SyncedAppearance;
}

export interface SaveWorkspaceResponse {
  ok: true;
  revision: number;
  updatedAt: number;
}

export interface HostedStatus {
  authenticated: boolean;
  connected: boolean;
  schoologyConnected?: boolean;
  auth?: AuthCapabilities;
  user?: HostedUser;
  account?: string;
  sessionExpires?: number;
  revision?: string;
  committedScan?: string;
  cooldown?: number;
  refreshAvailableAt?: number;
  schoologyVisibility?: SchoologyVisibility;
  portals?: { campus?: PortalStatus; carmen?: PortalStatus };
  resetId?: string;
  workspaceRevision?: number;
}

export function normalizeEmail(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (
    normalized.length < 3 ||
    normalized.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)
  )
    return undefined;
  return normalized;
}
