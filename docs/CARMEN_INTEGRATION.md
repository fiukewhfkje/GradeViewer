# Experimental Carmen integration

Carmen retains the **Experimental** label. Enrolled OSU course parsing and grade verification remain open acceptance work.

## Connection and refresh

Settings has a CarmenCanvas connection card sharing `PortalService`’s sign-in flow with Infinite Campus. Carmen can be the only provider; Schoology keys are optional. The user completes OSU login/MFA in the bounded Cloudflare Live View window; GradeViewer verifies the connection and closes the window automatically. GradeViewer never enters or stores a university password. The Worker encrypts scoped session cookies and browser state using the existing app password. Only Canvas cookies enter HTTP grade requests; identity-provider cookies stay in encrypted browser state.

The provider origin is fixed to `https://osu.instructure.com`. All provider requests are GETs on a fixed route/query allowlist and never forward cookies across redirects. Same-account self-profile verification precedes discovery. RFC Link pagination uses `http-link-header`, restricted to the original same-origin collection and filters, capped at 20 pages, 45 requests, 4 MB per operation, 20 courses and 3 concurrent detail reads. Invalid or incomplete responses retain local grades.

Canvas courses receive provider/account-scoped identities and share canonical course, assignment, history and calculator models. Schoology, selected IC and Carmen snapshots replace only their own partition.

## Documented normalization

- **Courses & enrollments**: student-only discovery with total scores, enrollment term and teacher metadata. Active courses use `current_score`/`current_grade`; concluded courses use final fields; explicit overrides take priority; unposted totals are ignored.
- **Assignment groups & submissions**: nested assignments/submissions, group weights, points possible and visible numeric scores. Late deductions are already reflected in `score`. Missing is a flag, not an invented zero. Excused, omitted, unpublished and non-graded work is excluded.
- **Calculations**: standard points and weighted-group math uses the existing calculator. Nonzero drops, grading-period rules, overrides, unsupported types and nonstandard weight totals withhold local math while retaining reported totals.

## GPA and switching LMS

A separate Ohio State semester GPA card uses the OSU Registrar's letter points (`A-` = 3.7, `B+` = 3.3, no honors/AP bonus), independent of the Dublin high-school scale. The user enters credits from their schedule; missing letter grades stay incomplete unless a local GPA letter override is entered.

**Use Carmen as main LMS** switches between the OSU course list/GPA and Schoology + IC locally without disconnecting either provider or deleting saved data.

## Background checks and bounded silent recovery

After successful sign-in, a Durable Object alarm runs a small self-profile GET 90 minutes after the latest successful authenticated check (IC runs at 20 minutes). Normal HTTP checks use no Browser Run time.

Only a confirmed authentication rejection (`401` or recognized sign-in redirect) may invoke bounded silent browser recovery, subject to a 25-second deadline, 30-second inactivity lease, five-minute retry spacing, a 120-second rolling-24-hour recovery cap and shared daily browser limits. Known password, Duo and policy screens stop automatic recovery until manual reconnect. Denied access (`403`), throttling (`429`), network/timeout errors and account changes never trigger a browser.

## Settings health, compatibility reports and private diagnostics

Settings shows **Set up**, **Connected** or **Disconnected** (plus **Copy compatibility report** after Carmen responds). The compatibility report contains only fixed endpoint labels, HTTP statuses, allowlisted field paths/JSON types and parser phase/error codes—never field values, IDs, grades, cookies or URLs.

Detailed sanitized diagnostics persist on the Worker under private Durable Object keys until explicit disconnect, with zero grades, cookies, identities or SSO URLs. IC also retains up to 256 sign-ins, failures and recovery outcomes over 30 days.

**Optional for maintainers.** CarmenCanvas and Infinite Campus users connect normally without configuring `CARMEN_DIAGNOSTICS_KEY`. The in-app compatibility report is available through Settings when Carmen responds.

An operator sets this runtime secret on a specific Worker only when they need to retrieve sanitized diagnostics from `GET /api/carmen/diagnostics` or `GET /api/campus/diagnostics`. From `web/`:

```sh
node scripts/read-carmen-diagnostics.mjs https://YOUR-WORKER.workers.dev/ /path/to/diagnostics-key
```

Append `campus` to inspect Infinite Campus diagnostics instead of Carmen.
