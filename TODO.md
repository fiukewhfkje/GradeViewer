# Stable v0.2.9 — November 30

- [x] Validate and merge PR #29. Publish the signed stable release from the verified tag.
- [x] Verify the published provenance and all 123 source files. Apply the real release through the isolated v0.2.8 updater and check retained installation settings.
- [x] Confirm the existing owner Worker serves the release at 100% with matching assets, preserved bindings and diagnostics, and protected anonymous APIs.

# Infinite Campus session recovery — November 28

- [x] Confirm that scheduled outage retries ran and identify where the subsequent sign-in rejection originated.
- [x] Add bounded same-student recovery after an alarm confirms Campus rejected the session. Retain the manual reconnect path for district sign-in requirements.
- [x] Verify the existing owner Worker serves the development build at 100% with its bindings, saved diagnostics and API access controls intact.
- [ ] Observe silent recovery on the owner's district account after a future rejection. Provider and district sign-in behavior varies.

# Stable v0.2.8 — November 22

- [x] Validate and merge PR #28. Publish the signed stable release from the verified tag.
- [x] Check the published provenance and match all 123 files to the tag. Verify the v0.2.7 updater installs the public release and preserves the isolated copy’s settings and secret.
- [x] Verify the existing owner Worker serves the tagged build and confirm its bindings, diagnostics and anonymous access controls.

# Infinite Campus outage recovery — November 21

- [x] Reconstruct both reconnect timelines with sanitized Worker diagnostics and Cloudflare request metrics. District-level incident attribution remains unavailable from the private and public evidence.
- [x] Keep the IC alarm scheduled after consecutive temporary failures and preserve the usual 20-minute cadence, server cooldowns and sign-in checks.
- [x] Keep reconnect feedback in the connection card, handle unavailable or explicitly reported maintenance before launching the browser, and retain a separate private incident history.
- [x] Verify delivery to the existing owner Worker, including the active version, public assets, binding descriptors and saved diagnostics.

# Stable v0.2.7 — November 18

- [x] Version and validate the approved what-if and category changes. Merge PR #27 after Chromium, WebKit and provenance pass.
- [x] Publish through the signed v0.2.7 tag workflow and match the 123 published files to the tagged commit.
- [x] Apply the real stable release using an isolated v0.2.6 updater and verify personal configuration and synthetic secret retention.
- [x] Verify the existing owner Worker serves the release build with its bindings and saved diagnostics preserved.

# What-if label and spacing polish — November 18

- [x] Move the What-if badge beside the period, align the percentage change below the grade and tighten the space between grade cards.
- [x] Verify edits and reset in both browser engines and inspect both themes at phone and desktop widths.
- [x] Deploy to the existing owner Worker and verify served assets, bindings and anonymous API behavior.

# What-if grades in the existing cards — November 18

- [x] Replace the standalone projections with what-if values in the semester and quarter cards.
- [x] Verify both card values and restoration on reset with synthetic grades.
- [x] Deploy to the owner Worker and verify assets, bindings and anonymous API behavior.

# Category weights and hypothetical rows — November 18

- [x] Show each added grade at the top of its saved category and open the category after saving.
- [x] Show provider category weights and cover the unweighted fallback in the Schoology and Infinite Campus fixtures.
- [x] Verify category placement after refresh and reload in synthetic browser checks.
- [x] Deploy to the owner Worker and verify the served assets, bindings and anonymous API behavior.

# What-if grade controls — November 18

- [x] Reproduce simultaneous menus, the semester-only what-if display, the Course options Add Grade item and the fixed total-points field.
- [x] Make menus exclusive, add category + buttons and support editing both earned and total points with quarter and semester projections.
- [x] Verify browser-local persistence, reset and refresh behavior in Chromium and WebKit. Deploy only to the owner Worker and verify the served assets, binding fingerprints and anonymous API behavior.

# Stable v0.2.6 — November 13

- [x] Validate the versioned candidate and pass PR browser and provenance checks.
- [x] Merge PR #26 to main and publish v0.2.6 through the signed tag workflow; main and tag checks passed.
- [x] Verify all 123 published source files against the tag and apply the real signed update to an isolated v0.2.5 copy with personal settings and a synthetic secret file preserved.
- [x] Verify the existing owner Worker serves the release at 100% with ten matching assets, all five binding fingerprints and saved diagnostics preserved.

# Faster Settings slide and Carmen row — November 13

- [x] Shorten phone slides to 100 ms and replace card-wide clipping with separate moving content and background layers.
- [x] Check Carmen visibility at intermediate frames, quick reversal, focus and Reduce Motion in Chromium and WebKit. Compare rendering cost with the deployed 130 ms slide.
- [x] Deploy source `6929f29` to the existing owner Worker and verify ten assets, all five binding fingerprints, saved diagnostics and locked APIs at 100% traffic.
- [ ] Confirm slide smoothness and Carmen row visibility on the owner's physical iPhone, including Low Power Mode.

# Quicker Settings slides and curve selection — November 13

- [x] Shorten the mobile connection slide to 130 ms and match the chevron timing.
- [x] Remove the rectangular shade from the graph fill and keep dimming on the curve after the selected point. Check the stroke alignment in both browser engines.
- [x] Deploy the corrections to the existing owner Worker and verify the live assets, vault and bindings.
- [ ] Confirm the revised graph and slide feel on the owner's iPhone.

# Graph selection shade — November 13

- [x] Restore the graph's dimmed side using a moving overlay. Compare drag rendering with the old shade and the unshaded graph.
- [x] Deploy the graph shade and Settings slides to the existing owner Worker and verify the live build and saved connections.
- [ ] Check graph dragging and Settings slides on the owner's phone in normal and Low Power Mode.

# Compact Settings connection slides — November 13

- [x] Restore the open and close slide for connection panels on phones without animating height. Verify quick reversal, focus and Reduce Motion.
- [x] Compare the current snap, old height slide and new slide with the same local phone trace. Provide a synthetic preview.
- [ ] Check the slide on a physical iPhone, including Low Power Mode.

# Graph dragging and connection feedback — November 13

- [x] Reduce chart redraws during touch selection and compare the same drag with simulated 30 Hz callbacks.
- [x] Distinguish saved Schoology keys from verified grades and route confirmed credential rejection to the reconnect form. Verify that a fresh install can still load the shared IC connection independently.
- [x] Show the computer sign-in tip when mobile users are setting up or reconnecting IC or Carmen.
- [x] Merge the approved changes to main and verify the owner Worker deployment while keeping v0.2.5 as the latest published release.
- [ ] Compare chart dragging on a physical iPhone with Low Power Mode enabled.

# Mobile motion and icons — November 13

- [x] Trace mobile rendering before and after, keep full and reduced motion options, and verify navigation, disclosures and pull-to-refresh locally.
- [x] Remove the baked-in pale border from Home Screen and browser bookmark icons.
- [x] Merge the verified changes to main and confirm deployment to the existing owner Worker.
- [ ] Check motion on a physical phone in regular and Low Power Mode, including the installed app. Confirm how an existing Home Screen icon and saved bookmark refresh after the update.

# Stable v0.2.5 — November 12

- [x] Version the approved development branch and pass local build, 292 unit tests, packaging and isolated template verification.
- [x] Pass Chromium, WebKit and provenance checks on PR #23. Merge to main and publish the signed v0.2.5 tag through the official workflow.
- [x] Verify all 122 archive files against the tag and apply the published update in an isolated v0.2.4 copy.
- [x] Verify the existing owner Worker serves the stable release at 100% with matching assets, unchanged bindings, saved diagnostics and locked APIs.

# UI refinement and synced visibility — November 12

- [x] Align the Restore row, normalize Settings and course spacing, improve grade contrast, and consolidate the update notice and action.
- [x] Sync hide and restore through the existing authenticated Worker. Keep browser cache, account isolation and local grades/history/edits.
- [x] Verify encrypted preference storage, legacy import, stale requests, two independent browser sessions, responsive layouts and safe update activation.
- [x] Open the synthetic localhost app and 12-pair comparison for owner review. Keep this pass on the development branch.

# Further optimization and Schoology visibility — November 12

- [x] Measure a fresh deployed-code baseline, intermediate trials and final refresh/CPU/hosted CI results; preserve all samples and distinguish the WebKit completion-time plateau from the Chromium gain.
- [x] Reuse numeric graph totals and native number formatters; retain exact frozen outputs and category/drop fallbacks.
- [x] Keep locked native Chromium, safe setup overlap and isolated motion/functional checks; retain pinned sequential WebKit platform coverage and all release gates. Reject the measured native WebKit/setup race trials.
- [x] Implement reversible local Schoology section hiding, exclude it from Grades/GPA, preserve saved grades/history/edits, and keep selected IC courses independent. Document the owner-authorized scope change.
- [x] Pass full local browser coverage, 287 units, build/type checks, final hosted jobs, Worker dry-run, 121-file packaging and isolated template preservation/rollback; inspect phone/desktop light/dark restore cards.
- [x] Deploy `84d1123` only to the existing owner Worker as `604b1aac-b8f9-4cda-af0d-1562dfa7fc19` at 100%; verify all six exact assets, five preserved bindings, vault, diagnostics and locked APIs. Keep main/stable unchanged; no provider reads or Browser Run sessions.

# Final visual polish and owner deployment — November 12

- [x] Keep the rounded refresh button and use an open, two-arrow idle symbol with a clear center; preserve the truthful active loader.
- [x] Polish card/navigation edges, timestamp hierarchy, chevrons, row hovers, inputs, menus and dialogs; preserve reduced motion, keyboard focus and existing layouts.
- [x] Pass full browser suites, focused final motion/layout checks, build, source packaging and isolated template preservation/rollback. Inspect synthetic light/dark/phone/detail captures.
- [x] Owner accepted the visual revision and authorized only the existing Worker deployment, with no release.
- [x] Capture private preflight fingerprints, deploy source `9969d2f` to the owner Worker at 100%, and verify six exact assets, all five preserved bindings, retained diagnostics and locked APIs. No release/main merge.

# CI and release flow — November 12

- [x] Benchmark the original, intermediate and final hosted verification runs with step timings; preserve the rejected native-runner trial separately.
- [x] Reduce named unit checks from 336 to 284 by consolidating related input variants, preserving every assertion/input and meaningful regression boundary.
- [x] Keep all 42 flows in both browsers, retain dedicated full-motion contexts and replace synthetic sign-in timer waits with a service-worker-safe Worker barrier.
- [x] Overlap independent checks with failure propagation; eliminate repeated dependency installs/builds from source packaging and retain exact-tag/provenance gates.
- [x] Measure 154 → 124 seconds for verification and 7.003 → 0.206 seconds for identical source preparation; verify Node 24 packaging without dependencies.
- [x] Pass build, unit checks, both local browser suites, final hosted CI, Worker dry-run, 118-file local packaging and formatting. Do not deploy or publish.
- [x] Finish the owner's idle reload-icon redesign and general polish; refresh the synthetic localhost preview and receive visual acceptance.

# Loading and motion polish — November 12

- [x] Add the shared orbit loader, gesture-driven pull arc and truthful real-work busy state without provider changes or idle loops.
- [x] Add restrained sliding navigation, directional course changes, Settings/feedback entrances and backdrop dismissal while preserving forms and reduced motion.
- [x] Pass build/type check, 336 tests, both 42-flow browser suites, Worker dry-run, 118-file packaging, isolated template preservation/rollback and formatting; inspect synthetic day/night/phone captures.
- [x] Start and request the synthetic localhost preview in the browser panel for owner review; keep deployment/merge/tag/release held.
- [x] Benchmark CI/release before/after and consolidate repeated checks while retaining all input variants and safety checks.

# Second optimization pass — November 12

- [x] Compare the original implementation, first-pass commit and second pass using one frozen 16-scenario harness with nine samples per stage and matched normalized output hashes.
- [x] Benchmark the full Schoology + IC path, slower I/O and existing profile-bound IC behavior; retain raw p50/p95, HTTP counts, per-provider/global peaks and decryption counts.
- [x] Consolidate status/start, overlap independent provider reads and keep five complete bodies/44 subrequests with an IC reserve, no extra normal provider reads and unchanged own-provider caps.
- [x] Reuse verified credentials only within an invocation; return saved portal health without another decrypt/status call; preserve full manual verification and existing metadata expiry.
- [x] Verify Lock, prepared-save recovery, coalescing, one-shot retry claims, lost-response no-retry, independent provider failure, queued 429 suppression, longest cooldowns, empty/malformed responses and local-edit preservation.
- [x] Pass build/type check, 336 tests, both 41-flow browser suites, Worker dry-run, 117-file packaging and isolated template preservation/rollback checks.
- [ ] Measure actual owner refresh latency on the newly deployed development build with a separately scoped live check; synthetic results do not establish a device latency guarantee.

# Grade refresh optimizations — November 12

- [x] Preserve v0.2.4 verification notes on `codex/grade-refresh-optimizations`; delete the old motion branch locally and on GitHub.
- [x] Measure an archived before implementation and the real updated Worker/client with the same synthetic harness; record raw samples, p50/p95, provider counts, concurrency and normalized output hashes.
- [x] Eliminate one app round trip without extending metadata expiry or skipping full manual verification; retain pagination, alias, old-Worker, redirect and payload-budget fallback.
- [x] Refill three IC/Carmen slots, stop queued work on failure and keep the longest 429 cooldown; honor optional title-failure backoff without skipping required catalogs.
- [x] Add one persisted Schoology cooldown retry with waiting/running/failure messages; stop after failure, reload or interruption cannot re-arm it, and success restores the normal UI.
- [x] Cover hidden/offline deferral, early status failure, cross-tab atomic allowance, local Lock/account/expiry guards, UI countdowns and honest busy state with synthetic checks.
- [x] Pass final build/type check, 317 unit tests, both full 41-flow browser suites, focused retry checks, Worker dry-run, 114-file packaging and isolated-template preservation/rollback checks.
- [ ] Measure the owner's real refresh times after a separately authorized deployment; synthetic savings do not establish a production/device latency guarantee.

# Stable v0.2.4 — November 11

- [x] Receive explicit stable v0.2.4 authorization and update package metadata and appearance help.
- [x] Pass local build, all 306 unit tests, both 41-flow browser suites, Worker dry-run, 109-file source packaging and isolated-template checks.
- [x] Pass hosted pull-request checks and merge PR #22 to main as `3f035ff`.
- [x] Publish signed stable v0.2.4; verify all 109 published/source hashes, exact workflow/tag/commit provenance and a real v0.2.3 updater application preserving custom configuration and its synthetic secret file.
- [x] Verify the owner's existing Worker serves the release source with six matching public asset hashes, unchanged vault/binding fingerprints and retained diagnostic records.

# Owner Worker dev deployment — November 11

- [x] Receive owner UI acceptance and authorization to deploy only their existing Worker, with no stable release.
- [x] Deploy approved dev source `988e4e9` using the existing Worker, account, vault, secrets and URL; exclude local comparison artifacts.
- [x] Verify the active 100% deployment, six exact public asset hashes, unchanged binding fingerprints, retained private diagnostic records and locked API access without provider requests or Browser Run.
- [x] Owner separately authorized stable v0.2.4, which is now merged, signed and published. Physical-device acceptance remains separate and open.

# Preference text alignment — November 11

- [x] Reproduce the motion subtitle/reset-link 2px offset and unequal vertical gaps with synthetic measurements.
- [x] Share appearance-row columns and content sizing; verify aligned title/subtitle/link edges and matching 13px gaps at 320px and 390px.
- [x] Pass build, focused Chromium/WebKit checks, packaging and formatting; refresh the comparison captures.
- [x] Owner accepted the UI and authorized their existing Worker deployment; keep the source on the dev branch and retain the main/stable release hold.

# Update notice and spacing — November 11

- [x] Shorten the ready-update notice and preserve its activation safeguards and accessible action name.
- [x] Keep update-check feedback inside the App card and remove the overlapping negative-margin placement.
- [x] Tighten the preference reset-link spacing without reducing tap targets; share a redesigned reload icon across the UI.
- [x] Capture matching before/after views and provide a local comparison with working controls and all six images.
- [x] Pass build/type check, 306 unit tests, 41 Chromium flows, 13 focused WebKit flows, additional compact-notice layout checks, 109-file packaging and formatting.
- [x] Owner accepted the UI and authorized their existing Worker deployment. Merge/release authorization and physical-device acceptance remain separate.

# Compact controls and quick slides — November 11

- [x] Match the theme and Reduce motion tracks at 60 × 32 pixels while retaining comfortable tap targets.
- [x] Show the shared device reset action only for a manual preference; slide it away after restoration and keep Device beside Light/Dark without a checkmark.
- [x] Add short, reversible disclosure slides and dialog dismissal; shorten earlier transitions and retain immediate data actions and reduced-motion behavior.
- [x] Pass build/type check, 306 unit tests, 41 Chromium flows, 10 focused WebKit flows, 108-file packaging and formatting; inspect matched day/night screenshots.
- [x] Owner accepted the localhost UI and authorized their existing Worker deployment. Merge/release authorization and physical-device acceptance remain separate.

# Appearance controls — November 11

- [x] Replace the theme dropdown with an animated sun/clouds and moon/stars switch; preserve saved Light/Dark and device-theme behavior.
- [x] Add a saved Reduce motion switch in Settings, defaulting to the device preference, with an action to restore device control. Apply it to CSS and screen animations and stop in-flight motion.
- [x] Validate build/type check, 306 unit tests, 40 Chromium flows, nine focused WebKit flows, 107-file packaging and formatting; inspect day/night control screenshots.
- [x] Update the synthetic localhost preview on `codex/pwa-motion`, retaining local state and avoiding a stale app shell.
- [x] Owner accepted the appearance/motion changes and authorized their existing Worker deployment. Merge/release authorization and physical-device acceptance remain separate.

# PWA motion preview — November 11

- [x] Preserve the remaining v0.2.3 release-verification notes and remove the old investigative branch locally and on GitHub.
- [x] Add restrained navigation, course-card, menu, dialog, disclosure and switch motion on `codex/pwa-motion`, with reduced-motion support and preserved form state.
- [x] Pass production build/type check, 306 unit tests, both 39-flow browser suites, source packaging, Worker dry-run and formatting. Inspect synthetic phone/desktop screenshots.
- [x] Start a loopback-only preview with synthetic courses for owner testing, without a stable release or production deployment.
- [x] Owner accepted the motion and authorized their existing Worker deployment. Main/stable remain held; physical iPhone/Android acceptance remains separate.

# Automatic connector maintenance — November 9

- [x] Base badges on setup state and real check results. Reconcile a missing alarm from the saved deadline and trace the owner’s saved Carmen connection to the weekend experiment.
- [x] Publish signed stable v0.2.3 and verify the owner Worker serves the exact release build. Verify the published hashes, provenance and a v0.2.2 upgrade in an isolated copy.
- [x] Schedule both connectors automatically after successful sign-in and migrate older eligible connections on unlocked status. Remove both maintenance switches and keep the bounded failure behavior.
- [x] Validate and deploy the owner-only build. Verify the live assets, vault binding, saved diagnostics and locked report route.

# Connector setup and reconnect — November 9

- [x] Read the saved post-update records. IC rejected the saved session at 12:10 EST and the owner reconnected successfully. Carmen has no verification after the last experimental check. Both background counters stopped.
- [x] Distinguish first-time setup from an expired connection and return an expired course picker to Reconnect.

# Stable release preparation — November 6

- [x] Remove the sample-grades button and mode on the development branch while keeping synthetic tests.
- [x] Group compact provider rows and add a separate Security section in the local development build.
- [x] Make both keep-alive switches opt-in, including for older connections. Preserve each saved provider connection and its selected courses.
- [x] Add current-password rotation and Cloudflare-owner recovery. Keep the vault encryption binding intact and revoke earlier server sessions.
- [x] Dismiss the change confirmation after five seconds and streamline recovery to one unlock with the desired new password.
- [x] Consolidate IC and Carmen Settings health into one badge per provider and keep detailed uptime in Worker diagnostics.
- [x] Clarify password recovery in the app, use Connected for healthy providers and stage a synthetic IC reconnect in the local preview.
- [x] Use Set up for unconfigured providers and show Carmen’s connection controls while Carmen is the main LMS.
- [x] Add one-tap Carmen compatibility reporting and a persistent Experimental label on the development branch.
- [x] Review the weekend diagnostics and confirm the stable release scope with the owner. Keep Carmen Experimental and turn off inherited maintenance.
- [x] Merge the v0.2.2 release commit and verify the owner Worker’s assets, vault binding, saved diagnostics and locked compatibility report route.
- [x] Publish signed v0.2.2 as latest stable, verify the downloaded artifacts and apply the actual release in an isolated v0.2.1 copy.
- [ ] Use an enrolled account’s compatibility report to guide Carmen normalization, then verify the resulting grades before removing the Experimental label.

# Parallel session diagnostics — November 6

- [x] Read both saved records. IC reached 37h 35m with 140/140 successful HTTP checks. Carmen reached 36h 19m with 29 successful checks since sign-in. Neither recorded an authentication rejection or automatic recovery attempt.
- [ ] Observe the first authentication rejection, if one occurs, and record the last-success/first-rejection interval and any Carmen recovery or human sign-in outcome. The current observations establish lower bounds under active checks. Maximum lifetime and idle behavior remain open.

# Parallel overnight diagnostics — November 5

- [x] Read both saved Worker records without provider requests or Browser Run. IC: 42/42 successful checks, 24 alarms; Carmen: 11 successful checks after the original setup 403, five alarms, successful fresh connection and empty course discovery. Both have about 9h 19m sampled verified uptime and no automatic recovery attempts.
- [x] Separate overnight alarm events from manual/foreground activity. Carmen's five alarms follow 90-minute intervals; retained IC alarms follow about 20 minutes with one successful 24m 27s gap of unknown cause.
- [x] Re-read saved diagnostics at 08:44 EST: unchanged recent successes and zero automatic re-login/recovery attempts. Confirm the Worker uses encrypted cookie jars; operator diagnostics cannot expose cookie values or establish individual rotations. No new provider probe or experiment change.
- [x] Clarify counter semantics from source: 24 scheduled IC alarm checks plus 18 app-driven checks, including automatic app-open/foreground refresh and provider Settings actions. These are not counts of manual refresh presses; `manual` identifies Check connection, while grade refresh uses `foreground`. Preserve no idle grade polling.

# Parallel session checks — November 4

- [x] Read the actual saved Carmen failure: first profile GET returned 403 before course discovery; do not label this an expired session or proven permission denial.
- [x] Correct Canvas request headers and add bounded, sanitized rejection details without launching another cloud browser.
- [x] Add independent IC 20-minute HTTP maintenance, pause/reconnect controls and compact health/uptime; retain Carmen's 90-minute experiment.
- [x] Store separate private IC/Carmen diagnostics readable after provider rejection, with no grade/cookie/identity contents.
- [x] Validate and deploy owner development commit 479149d. Verify both private diagnostic reads and the existing app/vault authorization boundaries.
- [x] Fresh Carmen sign-in and subsequent IC/Carmen automatic successes begin the parallel live lifetime test, verified from saved November 5 diagnostics. Neither idle extension nor a universal 30-minute IC session is established.

# Carmen owner-only experiment — November 4

- [x] Keep main/stable separate and incorporate current shared fixes into Carmen development.
- [x] Add reversible main-LMS selection without disconnecting either provider or deleting saved data.
- [x] Add 90-minute HTTP maintenance with bounded silent recovery and explicit human-action stops.
- [x] Keep Settings minimal; store detailed diagnostics on the Worker with a narrowly scoped private operator retrieval key, honest health indicators and recovery documentation; correct the unconditional 24-hour MFA assumption.
- [x] Pass build/type check and 294 local tests.
- [x] Complete headless Chromium/WebKit (37 flows each), isolated package/update and Worker checks; inspect compact phone Settings and 320/768/1440 containment.
- [x] Deploy development 963efe8 (0.2.2-alpha.0) only to the existing owner Worker; verify six asset hashes, unchanged vault/password/browser bindings, locked APIs and read-only private operator retrieval. Main/stable remain unchanged.
- [x] Pass hosted development CI in both browser engines (run 41964207144), with release jobs skipped.
- [x] Owner completes fresh Carmen sign-in to begin measurements; November 5 saved diagnostics confirm the connection and overnight checks. No old Mac/Muse session was imported.
- [ ] Observe actual recovery outcomes and human-action frequency over time; do not promise two-week uptime.

# IC graph follow-up — November 4

- [x] Read task-level category/score-percent options and backfill fresh IC semester curves through the existing baseline-checked calculator.
- [x] Validate 209 tests, both full 35-flow browser suites, packaging and Worker dry-run locally without Browser Run.
- [x] Complete isolated-template install/build/update-fixture/configuration-secret retention/rollback checks.
- [x] Complete both hosted browser suites, verify the existing owner deployment and publish signed v0.2.1 from aad372b; downloaded hashes/provenance/latest-stable status pass.
- [ ] Confirm the owner graph after a normal IC refresh; new account results were not captured during this fix.
- [x] Trace flat semester graphs with dated assignments to the explicit-weight reconstruction gate; run the 44 existing graph/IC tests.
- [x] Normalize verified, parent-specific IC composite calculation weights so compatible dated assignment prefixes can reconstruct semester history. Preserve observed history, baseline validation and withholding when rules are incomplete; do not infer weights from matching totals.

# Held Carmen branch sync — November 4

- [x] Carry main 0.2.0 refresh/CI changes into the Carmen development branch without merging Carmen into main.
- [x] Validate both provider-specific callbacks, 285 tests, 37 flows per browser, build, packaging and Worker dry-run.
- [x] Keep Carmen outside main/stable publication; the latest owner-only deployment exception supersedes the earlier undeployed hold. Enrolled-account acceptance and any broader release remain pending.

# Stable 0.2.0 follow-up — November 4

- [x] Remove idle polling, repeated visible-event scans, automatic cooldown-expiry retry and inline 429 retry; retain fresh opens/returns and manual refresh.
- [x] Refresh only IC for IC settings actions, preserving Schoology cooldown and provider/account boundaries.
- [x] Replace fixed browser-test delays with controlled fixture responses/alarms and consolidate duplicate CI checks.
- [x] Complete build/type check, 207 tests, all 35 flows in each browser, package/dry-run, isolated-template update/rollback and production dependency audit.
- [x] Complete hosted CI and measure the new workflow: 2:00 overall and 44/46-second browser suites in the first completed run.
- [x] Publish v0.2.0 from main 4f8da78, verify downloaded provenance/hashes/latest status and the existing owner Worker, and carry shared fixes onto the undeployed Carmen branch at 9d542bb.

# Current follow-up — November 4

- [x] Restore omission of blank Schoology enrollments and remove class hide/restore controls at the owner's request.
- [x] Clear the temporary blank placeholders and retired hide flags when reading saved snapshots and interrupted recovery, preserving real grades and edits.
- [x] Validate the restored course filtering, removed hide controls, cached cleanup and retained IC semester/GPA flow.
- [x] Deploy main f6eeb69 to the owner Worker, verify assets and vault/password/auth boundaries, and carry the rollback to the undeployed Carmen branch at 9b29ccc.
- [x] Read the selected IC course's actual period/task metadata and normalize composite Final semester spans using explicit child references and reported totals.
- [x] Complete local semester/GPA normalization and browser validation.
- [x] Deploy the semester correction through bed8049 and verify assets, vault/password bindings, locked APIs and successful main CI.
- [ ] Confirm semester display/GPA with an owner refresh; no numeric student-grade capture was used for this fix.
- [x] Deploy the blank-course/hide follow-up only to the owner's existing Worker; verify assets and vault/password/auth boundaries. Keep Carmen separate and undeployed.
- [x] The owner lifted the main release hold; v0.2.0 is published. Carmen remains held and undeployed.

# Next work

## Automatic Cloudflare builds — November 4

- [x] Diagnose the rollback/version conflict at the separate secret upload and deploy code plus password in one operation.
- [x] Observe a successful automatic Cloudflare build with the corrected deployment helper and verify the live assets and existing vault/password bindings.

## Graphs and IC selection — November 4

- [x] Show generic labels for unnumbered periods and limit displayed graph points to the last 60 days. Keep single-point lines and stored history.
- [x] Remove the requested Settings footnotes and explain separate IC classes and duplicate GPA contributions.
- [x] Open the course picker immediately, reuse its list during a Settings visit, and test with delayed synthetic provider responses.

## Desktop app polish — November 4

- [x] Replace the sidebar lettermark with the app icon, remove duplicate labels and the tagline, and tighten desktop spacing.

## Automatic IC sign-in — November 4

- [x] Fix Workerd’s Illegal invocation in the IC transport and reproduce the correction in the remote runtime without credentials or Browser Run.
- [x] Overlap local import deployment with sign-in and close the captured local Campus window before import verification.
- [x] Confirm the owner’s real session persists on Cloudflare and the restored normal Worker can fetch the IC course list.

- [x] Prepare the temporary browser in Settings before offering the sign-in link. Report startup and daily quota errors without opening a blank tab.

- [x] Recognize the short Student Profile URL, verify and close the temporary browser automatically, and show the result in Settings.
- [x] Validate automatic capture, close and normalization in local Chromium with an HttpOnly fixture. Prepare an opt-in local check for the account holder.
- [x] Confirm automatic capture, local Chrome closure and a normalized snapshot of one real class with the owner’s district sign-in.
- [ ] Verify a real district sign-in reaches the course picker after Browser Run capacity is available. Check local Live View closure on desktop and phone.

## IC browser use and graph hover — November 4

- [x] Use Browser Run only for explicit IC sign-in and reconnect. Overlap Live View setup and the first navigation.
- [x] Show the graph tooltip on mouse hover with the normal cursor. Preserve touch and keyboard input.
- [ ] Confirm sign-in timing and full SSO using the owner’s district and account.


## IC sign-in, Settings and cached startup — November 4

- [x] Recover the historical district-finder flow and modern Student URL handling. Remove the pasted-address setup.
- [x] Rework Settings into bounded, independently flowing columns and remove repeated grade-loading UI. Add account/expiry-bound immediate local cache restoration with an explicit local lock.
- [x] Validate both themes across 12 phone/split/tablet/laptop/monitor sizes, expanded forms, cached-before-status startup, offline reuse and locking.
- [x] Deploy the IC and Settings follow-up to the existing owner Worker. Verify all five public asset hashes and vault binding preservation. Merge the follow-up into the held Carmen branch.
- [ ] Confirm district SSO and grade import with a student account and check physical devices.


## IC owner testing and Carmen development — November 4, 2026

- [x] Implement the optional Settings IC course checklist, shared course/GPA model, independent snapshot/history identities, read-only session transport and reconnect retention. Polish the connection card/actions and replace native checkboxes with styled switches.
- [x] Keep only main and the Carmen investigative branch locally/remotely; retain clean old release worktrees detached.
- [x] Complete cross-browser/source verification: 186 tests, 31 flows in each engine, source packaging, Worker dry-run, zero-vulnerability dependency audit and isolated-template update/rollback pass.
- [x] Verify real synthetic cookie restore/persistent CDP capture/Live View/cleanup and deploy IC through main to the owner’s existing Worker. Five asset hashes, unchanged vault binding, secret-password presence and locked unauthenticated API verify; no stable tag/release was created.
- [ ] Owner/friend acceptance: actual district login, strict IC roster identity shape, assignment/period/rule compatibility, selected-class GPA and physical phone/reconnect behavior. No live IC account was available during implementation.
- [x] Finish Carmen runtime on codex/investigate-gpa-carmen using documented Canvas schemas and synthetic fixtures; no deployment. Implemented bounded 90-minute HTTP session maintenance with opt-out, cookie rotation, identity binding, retries and rejection pause; this does not establish session extension. The owner will arrange enrolled-course testing later.
- [x] Validate Carmen build/type checking, 264 tests, 33 browser flows in each engine, 99-file source package, isolated-template update/rollback and zero-vulnerability dependency audit. Keep the current owner production IC assets unchanged.
- [ ] Carmen acceptance: enrolled-course response/permissions, actual graded/ungraded/override cases, credits/letters against the schedule, cloud human sign-in/reconnect, physical-phone UI and a measured 90-minute keepalive trial. A saved ACTIVE capture currently rejects authentication; no current course contents were verified.


## v0.1.10

- [x] Align GPA switches and add a temporary letter-grade what-if estimate.
- [ ] Confirm signed publication and the owner’s Cloudflare deployment.

## v0.1.9

- [x] Verify local assignment editing, straight-points grades, the teacher override display and the Dublin semester GPA estimate.
- [x] Confirm signed publication and the owner’s Cloudflare deployment.
- [ ] Compare the estimate with a confirmed same-semester roster and check the editor on a physical phone.

## Native retirement — October 23, 2026

- [x] Remove Swift sources, GradeCore package, Xcode project, signing configuration, native assets, tests, fixtures and helper scripts; retain them in Git history.
- [x] Remove native build caches and project-local signing overrides.
- [x] Remove the macOS/Swift CI job and all cross-language calculator comparison machinery. The final 1,200 synthetic comparisons passed; the owner requested removing them rather than maintaining a frozen corpus. Keep focused web calculator regressions.
- [x] Replace native development instructions and architecture with the active PWA model; remove obsolete native setup instructions and links.
- [x] Verify the integrated v0.1.8 web-only production build, 152 tests, 28 flows per browser, Worker dry-run, source packaging and isolated-template update/rollback; record actual local evidence.

## October 20 responsiveness and stable release (completed)

- [x] Add a desktop sidebar/course grid and wider course/Profile layouts; inspect synthetic screenshots.
- [x] Show authenticated account-matched saved grades during background refresh, remove duplicate startup status reads and defer optional returning-open title traversal.
- [x] Keep held graph selection during vertical drift, follow display frames and scale the tracing marker to the desktop plot.
- [x] Replace quarter-to-quarter graph jumps with guarded weighted semester progression and authoritative semester observations.
- [x] Separate update activation/loading state, wait for controller takeover and avoid offering the running shell again.
- [x] Preserve open courses/forms across another tab's refresh and merge local edits saved during a refresh.
- [x] Finish local browser/template checks, remote release gates, signed stable v0.1.8 publication and immediate deployment to the existing owner URL. Final CI passes 152 tests, 28 flows per browser, 119 Swift tests and 1,200 calculation comparisons; live assets and real published provenance verify.
- [x] Verify the retained real production v0.1.7 PWA installs v0.1.8 with identical synthetic local state and second-tab form retention, explicit activation in both tabs, and no repeated update notice.
- [ ] Complete physical iPhone/Android acceptance and measure real account latency; synthetic startup/gesture/browser evidence does not establish those results.

## Remaining PWA follow-ups

- [ ] Observe the brother’s natural midnight Eastern stable-update check. The intended October 18, 2026 run has no recorded acceptance evidence; do not infer success from its date passing.
- [ ] Complete independent-account Cloudflare signup/setup, Schoology connection, automatic update and rollback, including real credential/local-state retention. Prior maintainer-account and synthetic checks do not establish that full chain.
- [ ] Validate physical iPhone Safari/Home Screen and Android installation, scrolling/pull refresh, course/back/graph/keyboard, foreground return, storage and updates. Headless emulation is limited evidence.
- [ ] Improve and measure expired-metadata/late-open refresh toward the requested couple-second target while retaining complete fresh reads and fixed TTL. Last recorded natural-expiry sample: 3.043 seconds / six calls; phone startup/render timing remains unmeasured.

Preserve account-bound read-only complete snapshots, reversible local changes, the existing Worker/vault/password and signed source-update verification. Never invent provider omissions, missing scores/dates or successful validation. Earlier native/migration checklists remain in Git history; current evidence is in [PROJECT_STATUS.md](PROJECT_STATUS.md) and [PWA_VALIDATION.md](docs/PWA_VALIDATION.md).

## Selected Infinite Campus courses and Settings — November 4, 2026

- [x] Reassess IC using Git history, the current PWA core, official documentation and synthetic probes. Record the account-specific removal decision, historical native SSO evidence and unmeasured session lifetime in [the report](docs/INFINITE_CAMPUS_REASSESSMENT.md).
- [x] Rename Profile to Settings with a settings icon and matching navigation/help/docs/browser selectors. Keep the change on the development branch.
- [x] Record the owner's selected-course design: optional IC connection/checklist in Settings; Schoology stays automatic; no linking, mapping screens or cross-provider deduplication. Use the same grade/GPA UI for supported normalized IC data.
- [x] Record the owner's fast reconnect requirement: silent renewal first, one-click normal sign-in when needed, automatic resume with selections/history/local edits retained, and independent usable Schoology data. No 30-day lifetime or renewal-speed guarantee is established.
- [ ] With explicit account-holder consent, prove an IC PWA-compatible sign-in/capture path, verified same-student binding, Worker HTTP reads/rotation and silent/human reconnect. Do not reuse Carmen sessions or assume the retired native WebKit capture works in a PWA.
- [ ] Once access is proven and implementation is requested, add strict IC normalization, saved selected-section configuration, provider-scoped identities/history/snapshot partitions and period visibility. Reuse existing course/GPA controls with valid semester data; retain incomplete states when only quarter grades or unsupported rules are available. Add synthetic failure/empty/reconnect-retention and browser coverage. No IC runtime feature is implemented yet.

## Grade editing and GPA development

- [x] Keep assignment edit and drop available when a what-if course total cannot be calculated; place the edit caret after the current score.
- [x] Show the official grade with a separate what-if projection, including explicitly marked teacher overrides.
- [x] Add the Dublin GPA estimate and move course levels, semester credits and exclusions behind Edit courses.
- [x] Align GPA switches, add a temporary letter-grade what-if estimate, and publish/deploy v0.1.10 with verified provenance and signed update preservation.
- [x] Show a teacher override example in sample mode and use % for the what-if delta.
- [x] Reproduce the straight-points mismatch and use the points calculation when it uniquely matches a reported quarter total.
- [x] Verify the matching course’s metadata read-only and use straight points when weighting is off and category weights are zero or absent.
- [ ] If the original affected snapshot is available with the student’s consent, identify which condition disabled editing in the old build and confirm how the course combines categories.
- [ ] Compare the estimate with an owner-confirmed same-semester roster and check the new score editor on a physical phone.
- [x] Publish and deploy the approved v0.1.9 app changes. Carmen work stays development-only.

## GPA and Carmen investigation — November 1, 2026

- [x] Fix Muse's reported HTTP proxy gap with one measurement-options helper for both standalone request contexts. Respect environment proxy/bypass settings without logging values. Validate regression, 202 tests/build, actual no-session proxied Canvas 401/JSON, and a private replacement ZIP changing only the lab source and README; preserve all original private state and deadlines.
- [ ] Have Muse stage the proxy-fix ZIP separately, replace only the installed lab script, run its no-session environment-proxy smoke and retry the failed init. Wrangler/account authorization already passed there per the owner; no successful VM baseline/coordinator/cron is claimed. Ensure cron inherits its proxy environment privately. Preserve the November 8 authorization end and do not poll Mac copies.
- [x] Investigate Cloudflare 429 with authenticated account/session checks and read-only usage analytics; observe creation returning after UTC reset. Retain the 654,396 ms old-day report and 2,836 ms post-reset blank-browser lease without claiming exact billing or SSO recovery time.
- [x] Capture two independent owner sign-ins in local human-controlled windows, save encrypted cookies/state in persistent private storage outside Git, verify both course paths and a post-close active HTTP read. Leave the idle profile untouched. Update the self-contained handoff and private CURRENT.json.
- [x] Add routine browser-budget measurement/guards, actual Cloudflare versus local runtime separation, one recovery per tick, acquisition spacing and budget/unknown deferrals. Prepare the private two-profile Muse ZIP and exact device-login/init/cron/status/budget instructions; validate with 201 tests/build/source packaging and offline bundle checks.
- [x] Owner sent the original private bundle to Muse and authorized Wrangler there; superseded by the proxy-correction/retry task above. VM baseline and cron remain pending.
- [ ] Observe natural expiry and repeated Cloudflare recovery episodes; measure routine browser use WELL below ten minutes/day (trial target at most two minutes), practical human sign-in frequency and migration effects before implementing/enabling a Canvas option. Enrolled-course parsing/full snapshots/phone acceptance remain unverified.

- [x] Verify the side-chat proposal against current source/primary docs; correct stale claims about the already-tested course endpoint and explicitly extended local authorization.
- [x] Separate scheduled HTTP-only/no-renew measurement from a one-attempt, separately invoked recovery observation. Record safe OSU/Duo/policy/technical stages, first-page counts/score-field presence, actual expiry windows and provenance/quiet-week limitations; validate with build and 189 tests.
- [x] Add a self-contained [fresh-thread handoff](docs/CARMEN_HANDOFF.md), exact persistent Mac storage paths and actual file status, linked from AGENTS/PWA handoff. Original temporary state/archive are missing; the evening status attempt made no provider request. No original multi-hour lifetime can be reported.
- [x] Supersede the earlier fresh-capture blocker: both local owner captures now exist and are verified. The failed 6:14 PM key-only directory is historical; use the current handoff/trial instead.

- [x] Implement the two-profile benchmark: active five-minute checks, sequential 2/4/8/16/24/48h idle gaps, schema-valid course/total-score reads, explicit seven-day lab authorization, real expiry bounds, bounded silent recovery and separately recorded human/unknown outcomes. Keep normal refreshes HTTP-only and preserve unknown Duo cases in sample bounds.
- [x] At the owner’s request, check the existing session now: identity accepted at 2:11 PM EST (288 ms); course-total path accepted at 2:17 PM (409 ms) and 2:21 PM (404 ms, valid empty list). No browser/relogin was needed. Draft an unsent email to carmen@osu.edu using OSU’s official contact listing.
- [x] Supersede the earlier idle-only capture task: the original temporary active state is now missing too; both fresh captures are pending above. Never clone one session to create the second probe.
- [x] Prepare the owner/Muse private export and exact bounded-trial commands. Actual VM initialization/trial remains pending above; no local cron was installed.

- [x] At the owner's explicit request, prepare a private portable session/checker bundle for Muse's VM, without an OSU password, Schoology secrets or Cloudflare credentials. Add local headless renewal mode and fix symlinked CLI entry handling; validate with 172 tests/build/export checks. No provider read or idle reset occurred.
- [x] Supersede the earlier single-profile VM quiet-check plan with the two-profile benchmark above. The old uploaded archive is not two independent sessions and keeps its original 48-hour identity-only scope; no VM install/cron is claimed.

- [x] Clarify the Muse benchmark for the owner's actual question: normal `check --consent` automatically attempts silent renewal on authentication rejection; log normal/auto-renewed/human-attention/error outcomes after quiet gaps. No-renew mode remains available for isolated expiry observations, not the default automatic-recovery benchmark. No cron/model schedule/provider call was started.

- [x] At the owner's request, perform one additional HTTP-only saved-session check: accepted after 24m31.615s idle in 349 ms, no Chrome/renewal/grades. Log actual timing privately and update the Muse handoff baseline; no scheduled AI checks were re-enabled.

- [x] Add HTTP-only/no-renew observations and private timestamped logging; validate with 171 tests/build/package. Prepare a private Muse handoff for deterministic cron with no recurring model use.
- [x] Delete both newly created Codex follow-up schedules at the owner's request before either ran. No Codex session-check automation remains; Muse/system cron has not been installed by this task.
- [x] Supersede the original sparse-only 48-hour plan with the explicit active/idle seven-day protocol above. Keep the distinction between active-use survival and idle expiry and retain branch-only/no-release scope.

- [x] Use the owner's own account for an explicitly permitted identity-only initial sign-in and saved-session check: 254 ms / 269 ms, second check HTTP-only with no Chrome. No grades were requested; retain secrets/state only in the private encrypted lab.
- [x] Fix live-test completion/cookie-header bugs: wait for explicit human Done through first-use screens, preserve multiple Set-Cookie fields, stage encrypted pending state before identity verification and sanitize transport diagnostics. Add regression evidence; no automatic policy/MFA acceptance.
- [ ] After an agreed quiet interval, recheck the owner's saved session and measure actual expired-session renewal/MFA frequency once Cloudflare allows browser launch. Warm-SSO attempts were blocked at launch by 429, so no silent-renewal timing, idle lifetime, Worker portability or grade retrieval is established. Preserve branch-only release hold.

- [x] Prepare the isolated friend-login lab: private direct sign-in/MFA handoff, managed HTTP cookie rotation, same-account checks, encrypted external session state, bounded silent renewal and sanitized timings. Validate with synthetic/headless tests and public-only Cloudflare handoff/cleanup; [friend instructions](docs/CARMEN_FRIEND_TEST.md). No friend account has been accessed.

- [x] Record the owner's release hold in AGENTS.md: retain GPA/Carmen work on the GitHub development branch; no main merge, release tag/publication, stable-installation update or production deploy until explicitly lifted.
- [x] Make silent automatic Carmen reconnect the default intended active-refresh behavior, with usable account-matched cached grades throughout; show manual Reconnect only for verified human sign-in. Separate API grade-retrieval timing from browser/login timing and mark the current totals probe as partial.
- [ ] Implement and validate that automatic reconnect once actual-account session portability/renewal is proven. Keep one coalesced bounded renewal across devices, distinct provider-session/disconnection states, saved-data retention through slow/error/quota paths, and separate warm/cold/expired-session full-snapshot timing. This remains branch-only under the release hold.

- [x] Investigate weighted/unweighted Schoology GPA and OSU Carmen feasibility using current source and official documentation; record [findings, policy gaps and implementation path](docs/GPA_AND_CARMEN_RESEARCH.md). No feature implementation or live student reads were part of this work.
- [x] Use the privately supplied transcript as a comparison and verify the public Dublin table: plus/minus 3.33/3.67-style values, no difficulty bonus for D+ and below, conditional CCP weighting and non-GPA credit exclusions. Retain public rules only, with no personal image/rows/totals in source or fixtures.
- [ ] Implement estimated semester GPA when requested: use the documented Dublin point/bonus table, local level/inclusion/credit overrides including eligible CCP/CTAG, confirmed percentage rounding/provider representation and semester credits, one contribution per physical course-semester, visible partial results and baseline/scenario separation. Distinguish GPA attempted credit from earned/graduation credit. Add focused core/persistence/browser coverage.
- [x] Inspect Git history for Campus cookies and upstream Canvas session authentication. Own-session GETs are technically plausible; the earlier OAuth-only conclusion was too broad. Native WebKit capture/Keychain renewal cannot be copied directly into a PWA.
- [x] Verify the documented Carmen two-hour idle timeout and separate BuckeyePass 24-hour trust option; write [short consent/capture instructions and an honest reconnect design](docs/CARMEN_SESSION_TEST.md). Prepare a private-file opt-in diagnostic with synthetic security/error/output checks; no live cookie test or app connection UI is complete.
- [x] Record the owner's hard requirement: seamless low-maintenance phone/desktop PWA use, either device operating independently, and existing local history/what-if behavior. Routine cookie transfers and a desktop-dependent companion are not product solutions; no separate cloud history/scenario sync is requested.
- [x] Clarify the no-personal-token constraint: OSU's disabled student-generated tokens differ from app-issued OAuth access/refresh tokens; the earlier OAuth proposal used the latter after institutional app approval and normal student authorization. The latest owner requirement excludes that approval-dependent route. The August 11, 2026 notice confirms students still cannot generate personal tokens despite the instructor exception. No exported browser cookies are needed for the OAuth design, but approval remains unavailable and the connection is not implemented/tested.
- [x] Incorporate the owner's additional no-institutional-approval requirement; approved OAuth is no longer the selected product path. Test real cloud-browser primitives with synthetic cookies/local storage and existing vault encryption, plus public-only OSU login reachability. Record the [on-demand browser candidate, quotas and evidence](docs/CARMEN_BROWSER_RESEARCH.md).
- [x] Add public-browser phase timings and opt-in sanitized HTTP-read timings; run three public-only login navigation samples and write the [controlled lifetime/renewal protocol](docs/CARMEN_SESSION_BENCHMARK.md). Specify cached-grade retention with a separate reconnect-required state; no Carmen UI/session-lifetime claim is made.
- [ ] With explicit account-holder permission, test cloud-browser normal sign-in, narrow own-session API access, isolated-Worker cookie portability/rotation, restoration/SSO renewal after idle and overnight, actual browser seconds and repeated physical-phone refresh with desktop off. Do not promise a sufficient ten-minute budget or low maintenance before measurement. Use existing personal Worker/crypto/local history and preserve its current URL/vault/password/session/update boundary; no production binding/provider is added yet. A successful personal test does not establish approved multi-user distribution.
- [ ] Optional diagnostic only: if the account holder explicitly wants the cookie proof, validate narrow own-session GET access without exporting OSU SSO cookies. No capture/live test has been performed; a successful result alone does not meet the required product experience.

## Native retirement — October 23, 2026

- [x] Remove Swift sources, GradeCore package, Xcode project, signing configuration, native assets, tests, fixtures and helper scripts; retain them in Git history.
- [x] Remove native build caches and project-local signing overrides.
- [x] Remove the macOS/Swift CI job and all cross-language calculator comparison machinery. The final 1,200 synthetic comparisons passed; the owner requested removing them rather than maintaining a frozen corpus. Keep focused web calculator regressions.
- [x] Replace native development instructions and architecture with the active PWA model; remove obsolete native setup instructions and links.
- [x] Verify the integrated v0.1.8 web-only production build, 152 tests, 28 flows per browser, Worker dry-run, source packaging and isolated-template update/rollback; record actual local evidence.

## October 20 responsiveness and stable release (completed)

- [x] Add a desktop sidebar/course grid and wider course/Profile layouts; inspect synthetic screenshots.
- [x] Show authenticated account-matched saved grades during background refresh, remove duplicate startup status reads and defer optional returning-open title traversal.
- [x] Keep held graph selection during vertical drift, follow display frames and scale the tracing marker to the desktop plot.
- [x] Replace quarter-to-quarter graph jumps with guarded weighted semester progression and authoritative semester observations.
- [x] Separate update activation/loading state, wait for controller takeover and avoid offering the running shell again.
- [x] Preserve open courses/forms across another tab's refresh and merge local edits saved during a refresh.
- [x] Finish local browser/template checks, remote release gates, signed stable v0.1.8 publication and immediate deployment to the existing owner URL. Final CI passes 152 tests, 28 flows per browser, 119 Swift tests and 1,200 calculation comparisons; live assets and real published provenance verify.
- [x] Verify the retained real production v0.1.7 PWA installs v0.1.8 with identical synthetic local state and second-tab form retention, explicit activation in both tabs, and no repeated update notice.
- [ ] Complete physical iPhone/Android acceptance and measure real account latency; synthetic startup/gesture/browser evidence does not establish those results.

## Remaining PWA follow-ups

- [ ] Observe the brother’s natural midnight Eastern stable-update check. The intended October 18, 2026 run has no recorded acceptance evidence; do not infer success from its date passing.
- [ ] Complete independent-account Cloudflare signup/setup, Schoology connection, automatic update and rollback, including real credential/local-state retention. Prior maintainer-account and synthetic checks do not establish that full chain.
- [ ] Validate physical iPhone Safari/Home Screen and Android installation, scrolling/pull refresh, course/back/graph/keyboard, foreground return, storage and updates. Headless emulation is limited evidence.
- [ ] Improve and measure expired-metadata/late-open refresh toward the requested couple-second target while retaining complete fresh reads and fixed TTL. Last recorded natural-expiry sample: 3.043 seconds / six calls; phone startup/render timing remains unmeasured.

Preserve account-bound read-only complete snapshots, reversible local changes, the existing Worker/vault/password and signed source-update verification. Never invent provider omissions, missing scores/dates or successful validation. Earlier native/migration checklists remain in Git history; current evidence is in [PROJECT_STATUS.md](PROJECT_STATUS.md) and [PWA_VALIDATION.md](docs/PWA_VALIDATION.md).
