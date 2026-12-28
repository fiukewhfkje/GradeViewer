# GradeViewer Hosted

Invite-only multi-user GradeViewer web app hosted on one Cloudflare Workers Paid account, completely separate from the personal self-hosted `GradeViewer` repository.

## Architecture

- **One shared Worker (`gradeviewer-hosted`)** serving the React/TypeScript frontend and API.
- **`Directory` Durable Object (SQLite):** email allowlist (default cap 20 users), 6-digit email sign-in codes, 90-day `HttpOnly` sessions, per-user feature flags (`schoology`, `campus`, `carmen`, `dublinGpa`, `osuGpa`, `admin`), global Cloudflare Browser Run concurrency cap (default 3) & monthly runtime budget (default 570 min / 9.5 hrs), and aggregate operational metrics (zero grades or credentials).
- **Isolated per-user `UserVault` Durable Objects (SQLite):** each approved user gets their own `UserVault` (`user:<userId>`), encrypted with a per-user key derived from `MASTER_VAULT_SECRET` + `userId` + per-user salt and user-bound AES-GCM AAD.
- **Browser-local grades:** grade snapshots, history, and What-If scenarios stay in browser IndexedDB (`gradeviewer-hosted`), strictly namespaced per hosted `userId`.
- **Encrypted `.gvpack` backup import:** users moving from personal GradeViewer can import an AES-256-GCM `.gvpack` backup right on Step 1 of onboarding (or **Settings → App data → Import personal backup**) to restore courses, grade history, What-If edits, GPA settings, appearance, Schoology API keys, hidden courses, and Infinite Campus/Carmen sessions.

## Test locally (free, no Cloudflare billing needed)

1. Create `.dev.vars` from `.dev.vars.example`:

   ```bash
   cp .dev.vars.example .dev.vars
   ```

   With `DEV_AUTH_MODE=1`, sign-in codes appear inside a local-only **Fill code** helper on `localhost` / `127.0.0.1` so you can test multiple accounts without setting up an email provider.

2. Build and start the local Worker:

   ```bash
   npm run build
   npm run dev:worker
   ```

3. Open `http://127.0.0.1:8787`:
   - Sign in with `OWNER_EMAIL` to access **Schoology**, **Infinite Campus**, **CarmenCanvas**, and the **Admin** panel in Settings.
   - Invite a second test email from **Settings → Admin** (Carmen and Admin are off by default for members).
   - Sign out and sign in as the invited email to verify feature gating and account isolation.

## Verification commands

```bash
npm run typecheck
npm test
npm run build
npm run deploy:dry-run
npm run test:e2e
```

## Deploying when ready

Before deploying to your main Cloudflare account (Workers Paid $5/month for shared Infinite Campus / Browser Run):

1. Set production secrets on `gradeviewer-hosted`:
   - `OWNER_EMAIL` — your owner admin email
   - `MASTER_VAULT_SECRET` — random secret (`>= 24` chars; generate with `openssl rand -base64 32`)
   - `ADMIN_ENABLED=1` — set **only** on your primary hosted deployment; leave unset anywhere else to disable `/api/admin/*` completely (`404`)
   - `ALLOWED_ORIGIN` (recommended) — your exact hosted origin (e.g. `https://gradeviewer-hosted.fiukewhfkje.workers.dev`) so preview/other origins are rejected
   - Email delivery: either `RESEND_API_KEY` + `AUTH_FROM_EMAIL`, or `AUTH_EMAIL_WEBHOOK_URL` (+ optional `AUTH_EMAIL_WEBHOOK_SECRET`). Do **not** set `DEV_AUTH_MODE=1` in production.
2. Connect this repo once in Cloudflare Workers Builds (or deploy with `npx wrangler deploy`). Every push to `main` deploys the new build for all users automatically — no GitHub App or per-user updater workflow needed.
