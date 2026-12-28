# GradeViewer Hosted

Standalone invite-only multi-user web app hosted on a single Cloudflare account (`gradeviewer-hosted`), completely separate from the personal self-hosted `GradeViewer` repository.

## Core invariants

- **Per-user isolation:** Every approved user gets an isolated `UserVault` SQLite Durable Object (`env.USER_VAULT.idFromName("user:" + userId)`), encrypted with a per-user key derived from `MASTER_VAULT_SECRET` + `userId` + per-user salt, with AAD bound to `userId`. Browser IndexedDB (`gradeviewer-hosted`) scopes all saved snapshots, metadata, and access receipts by hosted `userId`.
- **Server-enforced feature flags:** `Directory` stores per-user allowlist status and feature flags (`schoology`, `campus`, `carmen`, `dublinGpa`, `osuGpa`, `admin`). Disabled providers (`carmen` for non-owners by default) are rejected server-side with `403 featureDisabled` and hidden in the UI.
- **Privacy:** Never log credentials, cookies, OTP codes, session tokens, encryption keys, raw provider responses, or student grades. Admin overview exposes aggregate operational metrics and boolean connection flags only.
- **Canonical grade engine:** `src/core/` is the canonical implementation for parsing, reconciliation, calculations, GPA, and progression. Preserve it unchanged.
- **Shared browser safeguards:** Global concurrent browser cap (default 3) and monthly browser runtime budget are coordinated by `Directory`, alongside per-user daily limits and staggered IC/Carmen maintenance alarms inside `UserVault`.
