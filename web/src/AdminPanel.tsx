import { useEffect, useState } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  Globe,
  KeyRound,
  Link2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  UserPlus,
  UserX,
} from "lucide-react";
import { MEMBER_DEFAULT_FEATURES } from "../shared/contracts";
import {
  api,
  errorMessage,
  type AdminInviteResponse,
  type AdminOverview,
  type AdminUserSummary,
  type EditableUserFeatures,
} from "./api";
import { Dialog } from "./Dialogs";
import { GpaToggle } from "./GpaSummary";

const { admin: _admin, ...defaults } = MEMBER_DEFAULT_FEATURES;

const featureItems = [
  {
    key: "campus",
    label: "Infinite Campus",
    description: "Import selected district courses and keep sessions active",
  },
  {
    key: "dublinGpa",
    label: "Dublin GPA",
    description: "Weighted & unweighted Dublin semester GPA estimate",
  },
  {
    key: "carmen",
    label: "CarmenCanvas",
    description: "Experimental OSU Canvas LMS (off by default for friends)",
  },
  {
    key: "osuGpa",
    label: "OSU GPA",
    description: "Ohio State 4.0 registrar GPA scale",
  },
] as const;

type FeatureKey = (typeof featureItems)[number]["key"];
type UserFilter = "all" | "approved" | "revoked";

const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function formatLastSeen(timestamp?: number) {
  if (!timestamp) return "Never signed in";
  return "Active " + dateFormat.format(timestamp);
}

function formatMinutes(ms: number) {
  return (ms / 60000).toLocaleString(undefined, {
    minimumFractionDigits: ms > 0 && ms < 60000 ? 1 : 0,
    maximumFractionDigits: 1,
  });
}

function deliveryLabel(
  mode: AdminOverview["deployment"]["emailDelivery"],
): string {
  return {
    resend: "Invite links + Resend",
    webhook: "Invite links + Webhook",
    dev: "Invite links + Local codes",
    unconfigured: "Invite links & passwords",
  }[mode];
}

function connectedSummary(user: AdminUserSummary): string {
  const active: string[] = [];
  if (user.providers.schoology) active.push("Schoology");
  if (user.providers.campus) active.push("Infinite Campus");
  if (user.providers.carmen) active.push("CarmenCanvas");
  return active.length ? active.join(" · ") : "No grade sources connected yet";
}

function FeatureList({
  value,
  change,
  disabled,
}: {
  value: EditableUserFeatures;
  change: (key: FeatureKey, checked: boolean) => void;
  disabled: boolean;
}) {
  return (
    <div className="admin-feature-list">
      {featureItems.map((item) => (
        <div key={item.key} className="admin-feature-row">
          <GpaToggle
            disabled={disabled}
            checked={value[item.key]}
            onChange={(e) => change(item.key, e.target.checked)}
          >
            <span className="admin-feature-copy">
              <strong>{item.label}</strong>
              <small>{item.description}</small>
            </span>
          </GpaToggle>
        </div>
      ))}
    </div>
  );
}

export function AdminPanel({
  onSelfChange,
}: {
  onSelfChange: () => Promise<void>;
}) {
  const [overview, setOverview] = useState<AdminOverview>();
  const [loading, setLoading] = useState(true);
  const [mutatingId, setMutatingId] = useState<string>();
  const [inviting, setInviting] = useState(false);
  const [email, setEmail] = useState("");
  const [features, setFeatures] = useState<EditableUserFeatures>(defaults);
  const [filter, setFilter] = useState<UserFilter>("all");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [generatedInvite, setGeneratedInvite] = useState<{
    email: string;
    url: string;
    mode: "activate" | "reset";
  }>();
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [remove, setRemove] = useState<AdminUserSummary>();

  async function refresh(signal?: AbortSignal) {
    setLoading(true);
    setError("");
    try {
      const data = await api<AdminOverview>(
        "admin/overview",
        undefined,
        signal,
      );
      if (!signal?.aborted) setOverview(data);
    } catch (e) {
      if (!signal?.aborted)
        setError("Couldn’t load host admin overview. " + errorMessage(e));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, []);

  async function copyAppLink() {
    try {
      await navigator.clipboard.writeText(location.origin);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      setNotice("Copy this address to share: " + location.origin);
    }
  }

  async function copyInviteUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    } catch {
      setNotice("Copy this one-time link: " + url);
    }
  }

  async function inviteUser() {
    const trimmed = email.trim();
    if (!trimmed || inviting) return;
    setInviting(true);
    setError("");
    setNotice("");
    try {
      const response = await api<AdminInviteResponse>(
        "admin/users/invite",
        { email: trimmed, features },
      );
      const url = `${location.origin}/#invite=${response.inviteToken}`;
      setEmail("");
      setFeatures(defaults);
      setCopiedInvite(false);
      setGeneratedInvite({ email: response.user.email, url, mode: "activate" });
      await refresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setInviting(false);
    }
  }

  async function createInviteLink(user: AdminUserSummary) {
    if (mutatingId) return;
    setMutatingId(user.id);
    setError("");
    setNotice("");
    try {
      const response = await api<AdminInviteResponse>(
        "admin/users/invite-link",
        { userId: user.id },
      );
      const url = `${location.origin}/#invite=${response.inviteToken}`;
      setCopiedInvite(false);
      setGeneratedInvite({
        email: response.user.email,
        url,
        mode: user.hasPassword ? "reset" : "activate",
      });
      await refresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setMutatingId(undefined);
    }
  }

  async function updateUser(
    user: AdminUserSummary,
    patch: { approved?: boolean; features?: Partial<EditableUserFeatures> },
  ) {
    if (mutatingId) return;
    setMutatingId(user.id);
    setError("");
    setNotice("");
    try {
      await api("admin/users/update", { userId: user.id, ...patch });
      setNotice(
        patch.approved === false
          ? `Revoked access for ${user.email} and signed out their active sessions.`
          : patch.approved === true
            ? `Restored sign-in access for ${user.email}.`
            : `Updated permissions for ${user.email}.`,
      );
      await refresh();
      if (user.role === "owner") await onSelfChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setMutatingId(undefined);
    }
  }

  async function deleteUser(user: AdminUserSummary) {
    if (mutatingId) return;
    setMutatingId(user.id);
    setError("");
    setNotice("");
    try {
      await api("admin/users/delete", { userId: user.id });
      setRemove(undefined);
      setNotice(
        `Removed ${user.email} and permanently purged their encrypted vault.`,
      );
      await refresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setMutatingId(undefined);
    }
  }

  const browser = overview?.browser;
  const connections = overview?.activeConnections;
  const deployment = overview?.deployment;
  const seatsLeft = overview
    ? Math.max(0, overview.maxUsers - overview.approvedCount)
    : 0;
  const browserPercent = browser
    ? Math.min(100, Math.round((browser.usedMs / Math.max(1, browser.limitMs)) * 100))
    : 0;
  const browserTone =
    browserPercent >= 95 ? "danger" : browserPercent >= 75 ? "warn" : "ok";
  const revokedCount = overview
    ? overview.users.filter((u) => !u.approved).length
    : 0;
  const filteredUsers = (overview?.users ?? []).filter((u) =>
    filter === "approved"
      ? u.approved
      : filter === "revoked"
        ? !u.approved
        : true,
  );

  const alert = error && (
    <p className="notice error" role="alert">
      {error}
    </p>
  );

  return (
    <div className="admin-page" aria-busy={loading || inviting || !!mutatingId}>
      <div className="admin-toolbar">
        <div className="admin-host-meta">
          {deployment && (
            <>
              <span className="admin-chip" translate="no">
                <Globe size={14} aria-hidden="true" />
                {deployment.host}
              </span>
              <span
                className={
                  "admin-chip" +
                  (deployment.emailDelivery === "dev" ? " subtle" : " ok")
                }
              >
                {deliveryLabel(deployment.emailDelivery)}
              </span>
              {deployment.originLocked && (
                <span className="admin-chip ok">
                  <ShieldCheck size={14} aria-hidden="true" />
                  Host locked
                </span>
              )}
            </>
          )}
        </div>
        <div className="admin-toolbar-actions">
          <button
            type="button"
            className="secondary"
            onClick={() => void copyAppLink()}
          >
            {copiedLink ? (
              <Check size={16} aria-hidden="true" />
            ) : (
              <Copy size={16} aria-hidden="true" />
            )}
            {copiedLink ? "Copied link" : "Copy app link"}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={loading}
            aria-label="Refresh admin overview"
            onClick={() => void refresh()}
          >
            <RefreshCw size={16} aria-hidden="true" />
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      {!remove && alert}
      {generatedInvite && (
        <div className="admin-banner admin-invite-banner" role="status" aria-live="polite">
          <div className="admin-invite-banner-copy">
            <strong>
              {generatedInvite.mode === "reset"
                ? `Password reset link ready for ${generatedInvite.email}`
                : `One-time invite link ready for ${generatedInvite.email}`}
            </strong>
            <span>
              Single-use link (expires in 7 days). Send it over iMessage or
              email — once used, nobody else can reuse it.
            </span>
          </div>
          <div className="admin-invite-banner-actions">
            <button
              type="button"
              className="primary"
              onClick={() => void copyInviteUrl(generatedInvite.url)}
            >
              {copiedInvite ? (
                <Check size={16} aria-hidden="true" />
              ) : (
                <Copy size={16} aria-hidden="true" />
              )}
              {copiedInvite ? "Copied invite link" : "Copy invite link"}
            </button>
          </div>
        </div>
      )}
      {notice && (
        <div className="admin-banner" role="status" aria-live="polite">
          <span>{notice}</span>
          <button
            type="button"
            className="text-button"
            onClick={() => void copyAppLink()}
          >
            {copiedLink ? "Copied" : "Copy app link"}
          </button>
        </div>
      )}

      {loading && !overview && (
        <div className="hosted-card admin-skeleton" aria-live="polite">
          <p className="muted">Loading host metrics and invite list…</p>
        </div>
      )}

      {overview && browser && connections && (
        <>
          <section
            className="hosted-card admin-overview"
            aria-label="Deployment usage summary"
          >
            <div className="admin-metrics-grid">
              <div className="admin-metric">
                <span className="admin-metric-label">Invited seats</span>
                <strong className="admin-metric-value">
                  {overview.approvedCount} / {overview.maxUsers}
                </strong>
                <p className="admin-metric-sub">
                  {seatsLeft > 0
                    ? `${seatsLeft} ${seatsLeft === 1 ? "spot" : "spots"} open`
                    : "Limit reached"}
                  {revokedCount > 0 ? ` · ${revokedCount} revoked` : ""}
                </p>
              </div>

              <div className="admin-metric">
                <span className="admin-metric-label">Active connections</span>
                <strong className="admin-metric-value">
                  {connections.schoology + connections.campus + connections.carmen}
                </strong>
                <p className="admin-metric-sub">
                  Schoology {connections.schoology} · IC {connections.campus} ·
                  Carmen {connections.carmen}
                </p>
              </div>

              <div className="admin-metric">
                <span className="admin-metric-label">
                  Cloud Browser ({browser.month})
                </span>
                <strong className="admin-metric-value">
                  {formatMinutes(browser.usedMs)} / {Math.round(browser.limitMs / 60000)}&nbsp;min
                </strong>
                <div
                  className="admin-meter"
                  role="progressbar"
                  aria-label="Monthly Cloud Browser budget used"
                  aria-valuenow={browserPercent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div
                    className={`admin-meter-fill ${browserTone}`}
                    style={{ width: `${browserPercent}%` }}
                  />
                </div>
                <p className="admin-metric-sub">
                  {browser.activeSessions} / {browser.maxConcurrent} live ·{" "}
                  {browser.interactiveLogins} logins · {browser.recoveries}{" "}
                  recoveries
                </p>
              </div>
            </div>
            <p className="admin-privacy-note">
              Operational totals only — student grades, API keys, and portal
              cookies are never visible here. Soft cap protects the $5 plan’s
              600-minute monthly Browser Run allowance.
            </p>
          </section>

          <div className="admin-columns">
            <form
              className="hosted-card admin-invite-card"
              onSubmit={(e) => {
                e.preventDefault();
                void inviteUser();
              }}
            >
              <div className="admin-section-head">
                <h2>Approve an email</h2>
                <p>
                  Generates a single-use invite link bound to that email so they
                  can set their password. Friends get Schoology, Infinite
                  Campus, and Dublin GPA by default.
                </p>
              </div>
              <label>
                Email address
                <input
                  type="email"
                  name="invite"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="friend@gmail.com…"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={inviting}
                />
              </label>

              <details className="admin-disclosure">
                <summary>
                  <span>Customize permissions</span>
                  <ChevronDown size={16} aria-hidden="true" />
                </summary>
                <FeatureList
                  value={features}
                  disabled={inviting}
                  change={(key, value) =>
                    setFeatures((previous) => ({ ...previous, [key]: value }))
                  }
                />
              </details>

              <button
                className="primary full"
                disabled={
                  inviting ||
                  !email.trim() ||
                  overview.approvedCount >= overview.maxUsers
                }
              >
                <UserPlus size={17} aria-hidden="true" />
                {inviting ? "Creating invite…" : "Approve & create invite link"}
              </button>
              {overview.approvedCount >= overview.maxUsers && (
                <p className="muted">
                  All {overview.maxUsers} seats are full. Revoke or remove a
                  member to approve someone new.
                </p>
              )}
            </form>

            <section className="hosted-card admin-people-card">
              <div className="hosted-row">
                <h2>People ({overview.users.length})</h2>
                {revokedCount > 0 && (
                  <div
                    className="admin-filters"
                    role="group"
                    aria-label="Filter users"
                  >
                    {(
                      [
                        ["all", "All"],
                        ["approved", "Approved"],
                        ["revoked", "Revoked"],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className={filter === id ? "active" : ""}
                        aria-pressed={filter === id}
                        onClick={() => setFilter(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {filteredUsers.length === 0 ? (
                <p className="muted">No users match this filter.</p>
              ) : (
                <div className="admin-user-list">
                  {filteredUsers.map((user) => {
                    const userBusy = mutatingId === user.id;
                    const anyBusy = !!mutatingId || inviting;
                    return (
                      <details key={user.id} className="admin-member">
                        <summary>
                          <div className="admin-member-main">
                            <div className="admin-member-top">
                              <strong translate="no">{user.email}</strong>
                              <span className="hosted-badges">
                                {user.role === "owner" && (
                                  <span className="owner">Owner</span>
                                )}
                                <span
                                  className={
                                    user.approved ? "approved" : "revoked"
                                  }
                                >
                                  {user.approved ? "Approved" : "Revoked"}
                                </span>
                                {user.approved && user.role !== "owner" && (
                                  <span>
                                    {user.hasPassword
                                      ? "Account ready"
                                      : "Invite pending"}
                                  </span>
                                )}
                                {user.role !== "owner" &&
                                  user.features.carmen && (
                                    <span>Carmen enabled</span>
                                  )}
                              </span>
                            </div>
                            <div className="admin-member-meta">
                              <span>{connectedSummary(user)}</span>
                              <span className="admin-last-seen">
                                {userBusy
                                  ? "Saving…"
                                  : formatLastSeen(user.lastSeenAt)}
                              </span>
                            </div>
                          </div>
                          <ChevronDown
                            size={17}
                            className="admin-chevron"
                            aria-hidden="true"
                          />
                        </summary>

                        <div className="admin-member-body">
                          <FeatureList
                            disabled={anyBusy}
                            value={user.features}
                            change={(key, value) =>
                              void updateUser(user, {
                                features: { [key]: value },
                              })
                            }
                          />

                          {user.role === "owner" ? (
                            <p className="admin-owner-note">
                              Owner access is locked to this Cloudflare
                              deployment’s <code>OWNER_EMAIL</code> and{" "}
                              <code>ADMIN_ENABLED</code> secrets.
                            </p>
                          ) : (
                            <div className="admin-member-actions">
                              <p className="muted">
                                {user.approved
                                  ? "Revoking signs them out immediately and cancels any unused invite link. Their vault stays intact if you restore them."
                                  : "Restoring lets this email sign in again."}
                              </p>
                              <div className="hosted-row">
                                {user.approved && (
                                  <button
                                    type="button"
                                    className="secondary"
                                    disabled={anyBusy}
                                    onClick={() => void createInviteLink(user)}
                                  >
                                    {user.hasPassword ? (
                                      <>
                                        <KeyRound size={16} aria-hidden="true" />
                                        Password reset link
                                      </>
                                    ) : (
                                      <>
                                        <Link2 size={16} aria-hidden="true" />
                                        New invite link
                                      </>
                                    )}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="secondary"
                                  disabled={anyBusy}
                                  onClick={() =>
                                    void updateUser(user, {
                                      approved: !user.approved,
                                    })
                                  }
                                >
                                  {user.approved ? (
                                    <>
                                      <UserX size={16} aria-hidden="true" />
                                      Revoke access
                                    </>
                                  ) : (
                                    <>
                                      <RotateCcw size={16} aria-hidden="true" />
                                      Restore access
                                    </>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  className="secondary danger"
                                  disabled={anyBusy}
                                  onClick={() => {
                                    setError("");
                                    setRemove(user);
                                  }}
                                >
                                  <Trash2 size={16} aria-hidden="true" />
                                  Remove user
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      </details>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </>
      )}

      {remove && (
        <Dialog
          title="Remove user permanently?"
          dismissible={!mutatingId}
          close={() => {
            setRemove(undefined);
            setError("");
          }}
        >
          <p>
            Remove <strong translate="no">{remove.email}</strong> from the
            invite list and permanently delete their encrypted vault and saved
            connections? Their Schoology and school accounts aren’t affected.
          </p>
          {alert}
          <button
            className="secondary danger full"
            disabled={!!mutatingId}
            onClick={() => void deleteUser(remove)}
          >
            {mutatingId ? "Removing…" : "Remove user and delete vault"}
          </button>
        </Dialog>
      )}
    </div>
  );
}

export default AdminPanel;
