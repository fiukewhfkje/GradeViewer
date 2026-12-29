# GradeViewer

Invite-only multi-user GradeViewer web app hosted on a single Cloudflare Workers Paid account (`https://gradeviewer.fiukewhfkje.workers.dev`).

## Architecture

- **Primary URL proxy (`gradeviewer`, source on tag `v0.3.7`):** Keeps the legacy `CredentialVault` `v1` alive for `/api/personal-backup` and forwards all app traffic to `gradeviewer-hosted` via a Cloudflare Service Binding.
- **Shared hosted Worker (`gradeviewer-hosted`, deployed from `main`):** Serves the React/TypeScript PWA and API from `web/`.
- **`Directory` Durable Object (SQLite):** Email allowlist (default cap 20 users), single-URL email + password sign-in (with admin-authorized 24-hour password resets and optional email-code delivery when a custom domain + Resend is configured), 90-day `HttpOnly` sessions, per-user feature flags (`schoology`, `campus`, `carmen`, `dublinGpa`, `osuGpa`, `admin`), global Cloudflare Browser Run concurrency cap (3) & monthly runtime budget (570 min), and aggregate operational metrics (zero grades or credentials).
- **Isolated per-user `UserVault` Durable Objects (SQLite):** Each approved user gets their own `UserVault` (`user:<userId>`), encrypted with a per-user key derived from `MASTER_VAULT_SECRET` + `userId` + per-user salt and user-bound AES-GCM AAD.
- **Browser-local grades:** Grade snapshots, history, and What-If scenarios stay in browser IndexedDB (`gradeviewer-hosted`), strictly namespaced per hosted `userId`.
- **Encrypted `.gvpack` backup import:** Users moving from personal GradeViewer (`v0.3.7`) can import an AES-256-GCM `.gvpack` backup during first-time setup or in **Settings → App data** to restore courses, grade history, What-If edits, GPA settings, appearance, Schoology API keys, hidden courses, and Infinite Campus/Carmen sessions.
- **Native iOS client:** Maintained on the isolated `ios` branch (TestFlight setup in `ios/TESTFLIGHT.md`).

## Test locally (free, no Cloudflare billing needed)

1. Create `web/.dev.vars` from `web/.dev.vars.example`:

   ```bash
   cd web
   cp .dev.vars.example .dev.vars
   ```

2. Build and start the local Worker:

   ```bash
   npm run build
   npm run dev:worker
   ```

3. Open `http://127.0.0.1:8787`:
   - Sign in with `OWNER_EMAIL` + `OWNER_PASSWORD` to access **Schoology**, **Infinite Campus**, **CarmenCanvas**, and **Host Admin** in Settings.
   - Approve a test email in **Settings → Host Admin**, sign out, and sign in with that email to set its password on first visit.

## Verification commands

```bash
cd web
npm run typecheck
npm test
npm run build
npm run deploy:dry-run
npm run test:e2e
node tests/onboarding.mjs
```

## Deploying updates

Deploy `main` to `gradeviewer-hosted` (preserving existing secrets and variables):

```bash
cd web
npm run build
npx wrangler deploy --keep-vars
```

Required production secrets on `gradeviewer-hosted`:
- `OWNER_EMAIL` — owner admin email
- `OWNER_PASSWORD` — owner sign-in password (optional `OWNER_PASSWORD_RESET` for single-use owner recovery)
- `MASTER_VAULT_SECRET` — random secret (`>= 24` chars)
- `ADMIN_ENABLED=1` — set only on your primary hosted deployment
- `ALLOWED_ORIGIN` — exact hosted origin lock
- Optional later (custom domain): `RESEND_API_KEY` + `AUTH_FROM_EMAIL` (or `AUTH_EMAIL_WEBHOOK_URL`) to enable automatic emailed login/reset codes.
