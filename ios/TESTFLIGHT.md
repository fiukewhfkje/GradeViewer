# TestFlight Release Checklist

Everything in this repo is preconfigured for TestFlight:
- App Icon (`1024x1024` RGB PNG, no alpha)
- `PrivacyInfo.xcprivacy` (`UserDefaults` `CA92.1` Required Reason declaration)
- `ITSAppUsesNonExemptEncryption = false` (skips manual export compliance prompts)
- `NSFaceIDUsageDescription` + automatic signing via `ios/Signing.local.xcconfig`
- Default server pre-pointed at `https://gradeviewer.fiukewhfkje.workers.dev`
- One-command Release archive & upload script (`ios/Scripts/upload-testflight.sh`)

## Right after buying the Apple Developer Program ($99/yr)

1. **Sign into Xcode & grab your Team ID**
   - Open Xcode → **Settings → Accounts** → sign in with your enrolled Apple ID.
   - Open [developer.apple.com/account](https://developer.apple.com/account) → **Membership details** and copy your 10-character **Team ID**.

2. **Fill in local signing config (gitignored)**
   ```bash
   cp ios/Signing.local.xcconfig.example ios/Signing.local.xcconfig
   ```
   Edit `ios/Signing.local.xcconfig`:
   ```xcconfig
   DEVELOPMENT_TEAM = YOUR10CHARID
   GRADEVIEWER_BUNDLE_ID = com.ashtonchang.GradeViewer
   ```
   Register that exact Bundle ID once under [Certificates, Identifiers & Profiles → Identifiers](https://developer.apple.com/account/resources/identifiers/list) (App ID, explicit, no special capabilities required).

3. **Create the App record in App Store Connect**
   - Go to [appstoreconnect.apple.com/apps](https://appstoreconnect.apple.com/apps) → **+ New App**:
     - Platform: **iOS**
     - Name: **GradeViewer** (if taken on the store, e.g. **GradeViewer Companion** — home screen display name stays `GradeViewer`)
     - Bundle ID: pick the one from Step 2
     - SKU: `gradeviewer-ios`

4. **Upload to TestFlight (one command)**
   ```bash
   bash ios/Scripts/upload-testflight.sh
   ```
   *(Or open `ios/GradeViewer.xcodeproj` → **Product → Archive** → **Distribute App → TestFlight & App Store**.)*

5. **Invite friends in TestFlight**
   - Wait ~5 min for Apple to finish processing the build.
   - Under **TestFlight → External Testing**, create a group (e.g. `Friends`) and add the build.
   - **First build only:** Apple runs a quick Beta App Review (~12–24h). In **Test Information → Sign-in required**, provide a temporary approved email + password from your Host Admin panel (you can revoke that demo seat as soon as Beta Review approves).
   - Add friends' Apple ID emails (or enable a **Public Link** with a tester limit of 20). Subsequent builds push to TestFlight without re-entering setup.
