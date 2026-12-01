# Project status

## Codebase and branch cleanup — November 30, 2026

Removed 53 obsolete files (retired pre-integration Carmen lab scripts and their tests, one-off refresh/CPU benchmark scripts and JSON dumps, unused live-probe scripts, legacy schema-1 Ed25519 key, and historical reports/handoff docs), trimmed living docs, stripped dead CSS/imports/code across `web/`, and removed all non-directive comments across source, test, script, CSS and workflow files (preserving the 10 `// @ts-expect-error` directives required for strict TypeScript compilation). Deleted the already-merged `codex/what-if-grade-controls` branch locally and on `origin` and pruned stale detached worktrees so only `main` remains.

Verification after the final edits passed: `tsc --noEmit --noUnusedLocals --noUnusedParameters`, `npm run build`, `npm test` (20 files, 249 tests), Chromium E2E (`npm run test:e2e:ci`, 44 checks), WebKit platform E2E (`npm run test:e2e`, 35 checks), `npx wrangler deploy --dry-run` and `npm run release:package` (102 source files).

All production PWA features, Worker routes/bindings, automatic updates and signed release packaging remain intact. No new stable tag, GitHub release or Cloudflare deployment was triggered by this cleanup.

## Latest published stable release — v0.2.9 (November 30, 2026)

[PR #29](https://github.com/fiukewhfkje/GradeViewer/pull/29) merged Infinite Campus background sign-in recovery into `main` as `b8f2d81`, and the signed tag workflow published [v0.2.9](https://github.com/fiukewhfkje/GradeViewer/releases/tag/v0.2.9) as latest stable. The [owner Worker](https://gradeviewer.fiukewhfkje.workers.dev) serves v0.2.9 at 100% traffic (`af6e2259-2e75-4b82-bc16-8329cd6294c2`) with verified public assets, preserved bindings/diagnostics and locked anonymous APIs.

Earlier release history, benchmark records and the retired native Swift app remain preserved in Git history.
