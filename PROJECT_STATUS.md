# Project status

## Core, Worker, and UI upgrade on dev — December 1, 2026

The `dev` branch upgrades client modules, Worker reliability, asset routing, updater locking, and the UI while preserving version `0.2.9`, IndexedDB schema `1`, updater protocol `1`, and the Experimental CarmenCanvas boundary:

- **UI and accessibility (`web/src/`):** Extracted [Dialogs.tsx](web/src/Dialogs.tsx), [FinalCalculator.tsx](web/src/FinalCalculator.tsx), [GradePrimitives.tsx](web/src/GradePrimitives.tsx), and [SettingsAuth.tsx](web/src/SettingsAuth.tsx) from `App.tsx`; clamped chart tooltips and halos inside `.chart-plot`; right-aligned menus with scroll/offscreen close and viewport flipping; aligned 320px–1600px Settings, GPA, calculator, and course layouts with keyboard focus restoration across dialogs, menus, GPA editing, and Settings actions.
- **Core engine and client state (`web/src/core/`, `web/src/repository.ts`):** Compacted Schoology assignment parsing and memoized category/curve work (`parseSection` 3.84 ms -> 0.43 ms median on synthetic 120-assignment payloads, 58.8% smaller parsed JSON; `calculatedPoints` 2.18 ms -> 0.06 ms median), migrated legacy alias overrides/removals at snapshot activation, enforced atomic one-shot Schoology cooldown retry across foreground returns and offline expiry checks, and preserved drafts across refreshes.
- **Worker, portals, SW, and updater (`web/worker/`, `web/scripts/`):** Eliminated idle DO status storage writes (1 -> 0 puts per status GET), chunked Vault Base64 encoding to fix stack overflows on large ciphertext, served `/assets/*` through the Worker with strict non-HTML/non-XHTML validation (`immutable` on verified 200/304 assets, `404 no-store` on fallbacks/misses) and pre-navigate SW asset routing, discarded unverified IC roster cookies, retained rotated IC grade-read cookies, tracked late Browser Run acquisitions cleanly, revoked/closed Live Views during password rotation, and guarded `push-update.mjs` and owner files under an exclusive updater checkout lock.

Local synthetic verification after final edits passed strict TypeScript (`tsc --noEmit --noUnusedLocals --noUnusedParameters`), production build, **398 unit tests across 20 files**, **6 standalone Chromium client-regression checks**, **44 CI Chromium checks**, **43 Chromium E2E checks**, **43 WebKit E2E checks**, **62 responsive visual screenshots** (0 overflows/errors), Wrangler dry-run, release packaging (107 files), and AST/CSS comment verification (0 non-directive comments). Enrolled live school accounts and physical-device acceptance remain open.

Deployed `dev` once to the [owner Worker](https://gradeviewer.fiukewhfkje.workers.dev) (`4de0941c-2d0d-48f9-a5b7-b36c4eac0e4b`) with existing secrets (`APP_PASSWORD`, `CARMEN_DIAGNOSTICS_KEY`) and Durable Object vault storage preserved. Read-only HTTP checks verified `/` (`200 no-cache`), `/installation.json` (`200 no-store`), `/assets/index-CWbRExVx.js` (`200 immutable`), missing `/assets/nonexistent-check.js` (`404 no-store`, `text/plain`), `/api/status` (`200 no-store`), and anonymous `POST /api/scan/start` (`401 no-store`). No stable tag, release, or push to `main` was created.

## Codebase and branch cleanup — November 30, 2026

Removed 53 obsolete files (retired pre-integration Carmen lab scripts and their tests, one-off refresh/CPU benchmark scripts and JSON dumps, unused live-probe scripts, legacy schema-1 Ed25519 key, and historical reports/handoff docs), trimmed living docs, stripped dead CSS/imports/code across `web/`, and removed all non-directive comments across source, test, script, CSS and workflow files (preserving the 10 `// @ts-expect-error` directives required for strict TypeScript compilation). Deleted the already-merged `codex/what-if-grade-controls` branch locally and on `origin` and pruned stale detached worktrees so only `main` remains.

Verification after the final edits passed: `tsc --noEmit --noUnusedLocals --noUnusedParameters`, `npm run build`, `npm test` (20 files, 249 tests), Chromium E2E (`npm run test:e2e:ci`, 44 checks), WebKit platform E2E (`npm run test:e2e`, 35 checks), `npx wrangler deploy --dry-run` and `npm run release:package` (102 source files).

All production PWA features, Worker routes/bindings, automatic updates and signed release packaging remain intact. No new stable tag, GitHub release or Cloudflare deployment was triggered by this cleanup.

## Latest published stable release — v0.2.9 (November 30, 2026)

[PR #29](https://github.com/fiukewhfkje/GradeViewer/pull/29) merged Infinite Campus background sign-in recovery into `main` as `b8f2d81`, and the signed tag workflow published [v0.2.9](https://github.com/fiukewhfkje/GradeViewer/releases/tag/v0.2.9) as latest stable. The [owner Worker](https://gradeviewer.fiukewhfkje.workers.dev) serves v0.2.9 at 100% traffic (`af6e2259-2e75-4b82-bc16-8329cd6294c2`) with verified public assets, preserved bindings/diagnostics and locked anonymous APIs.

Earlier release history, benchmark records and the retired native Swift app remain preserved in Git history.
