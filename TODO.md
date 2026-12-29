# Open acceptance and follow-up work

- [ ] **Cloudflare Builds cleanup:** Disconnect the retired `Workers Builds: gradeviewer` Git trigger on `main` (and optionally attach `gradeviewer-hosted` to `main`). Keep `gradeviewer` on the `primary/` proxy from tag `v0.3.7` until legacy `CredentialVault` retention is no longer needed.
- [ ] **Physical-phone PWA acceptance:** Verify Home Screen scroll/gesture responsiveness, pull-to-refresh, bottom sheets, dark/light contrast, and silent service-worker updates on a real iPhone at `https://gradeviewer.fiukewhfkje.workers.dev`.
- [ ] **Live multi-user & friend migration acceptance:** Confirm friends' `v0.3.7` copies prompt smoothly and verify live first-time single-URL sign-in, password reset/cancel, and `.gvpack` import on real accounts.
- [ ] **Infinite Campus background recovery:** Observe silent same-student recovery on a live district account after a future session rejection and verify compatibility across additional districts.
- [ ] **Experimental CarmenCanvas:** Collect an enrolled OSU account's compatibility report, verify grade normalization/credits/letters against real courses, and observe long-term session lifetime before removing the Experimental label.
- [ ] **Dublin grade & semester rollover acceptance:** Compare calculated letters/GPA near half-point cutoffs with posted Infinite Campus letters and verify real Semester 1 → Semester 2 rollover once published.
- [ ] **Native iOS TestFlight (on branch `ios`):** Purchase the Apple Developer membership, fill `ios/Signing.local.xcconfig`, run `bash ios/Scripts/upload-testflight.sh`, and verify Face ID cold launch, App Switcher privacy curtain, chart scrubbing, and portal SSO on a physical iPhone.
