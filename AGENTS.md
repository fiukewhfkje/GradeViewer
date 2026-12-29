# GradeViewer

Invite-only multi-user web app hosted on a single Cloudflare Workers Paid account (`gradeviewer-hosted`, fronted at `https://gradeviewer.fiukewhfkje.workers.dev` by the `primary/` proxy Worker preserved on tag `v0.3.7`). The native Swift iOS client lives on the isolated `ios` branch.

## Core invariants

- **Per-user isolation:** Every approved user gets an isolated `UserVault` SQLite Durable Object (`env.USER_VAULT.idFromName("user:" + userId)`), encrypted with a per-user key derived from `MASTER_VAULT_SECRET` + `userId` + per-user salt, with AAD bound to `userId`. Browser IndexedDB (`gradeviewer-hosted`) scopes all saved snapshots, metadata, and access receipts by hosted `userId`.
- **Server-enforced feature flags:** `Directory` stores per-user allowlist status and feature flags (`schoology`, `campus`, `carmen`, `dublinGpa`, `osuGpa`, `admin`). Disabled providers (`carmen` for non-owners by default) are rejected server-side with `403 featureDisabled` and hidden in the UI.
- **Privacy:** Never log credentials, cookies, OTP codes, session tokens, encryption keys, raw provider responses, or student grades. Admin overview exposes aggregate operational metrics and boolean connection flags only.
- **Canonical grade engine:** `web/src/core/` is the canonical implementation for parsing, reconciliation, calculations, GPA, and progression. Preserve it unchanged.
- **Shared browser safeguards:** Global concurrent browser cap (default 3) and monthly browser runtime budget (570 min soft cap under the 600-min paid allowance) are coordinated by `Directory`, alongside per-user daily limits and staggered IC/Carmen maintenance alarms inside `UserVault`.
- **Live deployment boundary:** Deploy `main` only to `gradeviewer-hosted` (`cd web && npm run build && npx wrangler deploy --keep-vars`). Never apply the destructive `v2` Durable Object migration (`web/wrangler.gradeviewer.jsonc`) to `gradeviewer` without explicit user confirmation—`gradeviewer` runs the `primary/` proxy from tag `v0.3.7` to preserve `CredentialVault` `v1` and forward traffic to `gradeviewer-hosted`.
