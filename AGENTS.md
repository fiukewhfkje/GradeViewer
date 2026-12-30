# GradeViewer

Invite-only multi-user web app served directly by the `gradeviewer` Worker at `https://gradeviewer.fiukewhfkje.workers.dev` on the main Cloudflare account. The native Swift iOS client lives on the isolated `ios` branch.

## Core invariants

- **Per-user isolation:** Every approved user gets an isolated `UserVault` SQLite Durable Object (`env.USER_VAULT.idFromName("user:" + userId)`), encrypted with a per-user key derived from `MASTER_VAULT_SECRET` + `userId` + per-user salt, with AAD bound to `userId`. Browser IndexedDB (`gradeviewer-hosted`) scopes all saved snapshots, metadata, and access receipts by hosted `userId`.
- **Server-enforced feature flags:** `Directory` stores per-user allowlist status and feature flags (`schoology`, `campus`, `carmen`, `dublinGpa`, `osuGpa`, `admin`). Disabled providers (`carmen` for non-owners by default) are rejected server-side with `403 featureDisabled` and hidden in the UI.
- **Privacy:** Never log credentials, cookies, OTP codes, session tokens, encryption keys, raw provider responses, or student grades. Admin overview exposes aggregate operational metrics and boolean connection flags only.
- **Canonical grade engine:** `web/src/core/` is the canonical implementation for parsing, reconciliation, calculations, GPA, and progression. Preserve it unchanged.
- **Shared browser safeguards:** Global concurrent browser cap (default 3) and monthly browser runtime budget (570 min soft cap under the 600-min paid allowance) are coordinated by `Directory`, alongside per-user daily limits and staggered IC/Carmen maintenance alarms inside `UserVault`.
- **Live deployment boundary:** Deploy `main` only to `gradeviewer` on the main account (`cd web && npm run build && npx wrangler deploy --keep-vars`). Preserve the existing `Directory` and `UserVault` namespaces and secrets.
- **Web ↔ iOS parity:** Whenever a change on `main` affects user-facing behavior, auth/onboarding flows or copy, provider URLs, API contracts, or canonical grade logic, merge `main` into the isolated `ios` branch (use its existing worktree if checked out) and mirror the change in `ios/GradeCore/` or `ios/GradeViewer/`, then verify the iOS Simulator build (and parity checks when grade logic changes). Skip mirroring for web-only styling, Worker internals, or deployment docs with no iOS equivalent, and note it in the summary.
