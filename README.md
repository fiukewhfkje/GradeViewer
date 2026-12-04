# GradeViewer

Your personal Schoology grade viewer, in a browser or on your phone. Your own Cloudflare account runs the app; grades and local changes stay in your browser. You need free GitHub and Cloudflare accounts.

## Set up your copy

Follow these steps in order. To choose your app password when GradeViewer first opens, download the [offline setup helper](docs/setup.html) using GitHub’s **Download raw file** button and open the saved HTML file. It generates a setup code, checks password length before you deploy, and has copy buttons for the Cloudflare settings.

1. **Create your free accounts.** If you do not have GitHub, [sign up for GitHub](https://github.com/signup) and finish its email verification. Then [sign up for Cloudflare](https://dash.cloudflare.com/sign-up): enter your email and a password, click **Create Account**, and open Cloudflare's verification email. Stay signed in to both accounts. Use the **Free** plan if asked. You do not need to buy or add a domain.

2. **Create your GradeViewer copy.** Open **[Create your GradeViewer copy](https://github.com/new?template_owner=fiukewhfkje&template_name=GradeViewer&name=gradeviewer&visibility=private)**. Keep the name `gradeviewer`, choose **Private**, leave **Include all branches** off, and create the repository. Your copy includes the automatic updater. After its first automatic run, your copy’s README will link back to this current guide.

3. **Connect your copy to Cloudflare.** Open **[Cloudflare setup](https://dash.cloudflare.com/?to=/:account/workers-and-pages/create)**. If Cloudflare shows a welcome or domain-setup page after signup, use this link to go to app setup. Select your Cloudflare account if asked, then click **Continue with GitHub**.

   If asked to connect GitHub, sign in to the same GitHub account you used above and allow Cloudflare to access your new `gradeviewer` repository. Back in Cloudflare, on **Select a repository**, choose your GitHub account, select `gradeviewer`, then click **Next**.

4. **Fill in the deployment form.** On **Set up your application**, check that the repository at the top is **your account / gradeviewer**. Enter these values:

   | Field | What to enter |
   | --- | --- |
   | Project name | `gradeviewer` |
   | Build command | `npm run build` |
   | Deploy command | `npm run deploy` |
   | Preview command | Leave `npx wrangler preview` unchanged. |
   | Enable Preview builds | Turn **Off**. The Preview command will not run. |
   | Protect with Cloudflare Access | Leave **Off**. GradeViewer has its own app password. |

   Copy the commands exactly. Replace Cloudflare's default Deploy command with `npm run deploy`.

   Open **Advanced settings**, then fill in these fields:

   | Field | What to enter |
   | --- | --- |
   | Path | Replace `/` with `web`. |
   | API token | Keep Cloudflare's default selection. |
   | Variable name | `APP_PASSWORD` |
   | Variable value | Paste the setup code from the helper or choose a new app password of at least 12 characters and save it in your password manager. |
   | Encrypt | Leave checked. |

   Keep your setup code handy until you create your password in step 6.

5. **Deploy and save your website.** Click **Deploy** and wait for a successful deployment. If Cloudflare asks you to choose a `workers.dev` subdomain, choose an available name. Open the website address Cloudflare gives you and bookmark it. It will look like `https://gradeviewer.your-name.workers.dev`.

6. **Set up GradeViewer.** On your new website, choose **I have a setup code** and set your app password, or unlock with the password you already chose. Follow the guide to connect Schoology and pick how your grades look. Your school must allow personal API access.

You can now use GradeViewer at your bookmarked address. To install it on your phone, open **Settings → Add to Home Screen** and follow the instructions there. Future updates are automatic; you do not repeat setup.

**Why create the GitHub copy first?** It includes automatic updates. The old **Deploy to Cloudflare** import can omit the updater. [Setup details and verification](docs/AUTOMATIC_UPDATES.md).

## Updates

Your copy checks verified official stable releases daily at **12:00 AM Eastern**, following EST/EDT. Cloudflare deploys a verified source update to your existing address. GitHub scheduling and deployment can run late.

To check for a release immediately on your own copy, open that repository on GitHub and choose **Actions → Update GradeViewer → Run workflow**. Leave the version blank for the current stable release, or enter a specific stable version. When the Cloudflare build finishes, open **Settings → Check for updates → Update now** in the app.

In **Settings → Check for updates**:

- **Up to date:** no newer official stable release exists.
- **Update available:** a newer release is waiting for your copy's scheduled update/deployment.
- **Update ready:** choose **Update now** after saving or closing open changes.
- **Stalled / unavailable:** the app explains the detected delay or failed check; saved data is retained.

Newly deployed app versions also show a discreet update notice when the app opens or returns to the foreground. Other tabs keep their open forms until you accept an update in each tab.

Already installed through the old Cloudflare button? A copy without the updater needs a **one-time repair**. Keep its Worker, address and password; see [existing installations](docs/AUTOMATIC_UPDATES.md#existing-installations). Recreating the Worker is unnecessary.

## Experimental CarmenCanvas

In **Settings → Connections → CarmenCanvas**, turn on **Use Carmen as main LMS** and connect with your Ohio State account. You can switch back to Schoology and Infinite Campus without losing your saved connections. After sign-in succeeds, your Worker checks the session automatically every 90 minutes. Disconnect Carmen to stop its checks. After connecting, **Copy compatibility report** gives you shareable field types and parser results. OSU enrolled-course compatibility is still being tested. [Carmen integration details](docs/CARMEN_INTEGRATION.md).

## Optional Infinite Campus classes

In **Settings → Connections → Infinite Campus**, choose **Connect Infinite Campus**. When the browser is ready, choose **Open Campus Student**, find your district, select the student portal, and complete your normal school sign-in. GradeViewer verifies the connection automatically, closes the temporary browser and shows the course picker in Settings. Select the classes you want to use from IC. To replace a Schoology class, open that class’s **Course options → Hide Schoology course**, then select its IC version here. Hidden Schoology classes are excluded from Grades and GPA on devices using your GradeViewer address. Hide and restore while connected. Devices pick up the choice when they open, return to the foreground or refresh. Grades, history and local edits stay on each device. Restore them under **Settings → Hidden Schoology courses**. Each visible provider copy counts separately toward GPA. IC classes use the same grade screens and GPA course controls when a usable semester grade is available. No course linking is needed. Your district is remembered for reconnects, along with selected classes and local data. District compatibility still needs testing across additional schools. After sign-in succeeds, your Worker checks the session automatically every 20 minutes. Disconnect Infinite Campus to stop its checks.

## Appearance and motion

In **Settings → Preferences**, use the sun/moon switch to choose Light or Dark, or choose **Use device theme** to follow your device. **Reduce motion** limits animations; its device-setting action restores automatic behavior. These preferences stay in your browser.

## Estimated semester GPA

In **Grades → Estimated semester GPA**, choose **Use Dublin GPA scale** to see a weighted and unweighted estimate from your Schoology semester grades. Check the suggested course levels, exclude classes that don’t count, and enter semester credits if courses carry different weights. The estimate and its settings stay in your browser and may differ from your official transcript.

If Schoology limits requests, GradeViewer keeps saved grades visible and announces one automatic refresh after the server’s cooldown plus a short buffer. It retries only while the app is visible, online and unlocked. A failed automatic attempt stops further retries; the message explains when to try manually. Successful refresh clears the message.

## Your data

Schoology keys are encrypted in your own Cloudflare account. Grades, history and hypothetical changes stay in each browser. Ordinary updates preserve the Worker, password, connection and browser storage. Clearing browser storage can lose local-only history and edits. Change the unlock password under **Settings → Security**. This keeps the encrypted connections and asks other browsers to unlock again. If you forget it, deploy your new password as a secret named `APP_PASSWORD_RESET` in your Worker’s Cloudflare **Settings → Variables and Secrets**. Unlock once with the new password. It becomes your regular app password. Remove the reset secret and deploy again to apply the deletion. Your new password still works. For another reset, reuse the same secret name with a fresh password. Leave the original `APP_PASSWORD` binding in place so the Worker can still decrypt your connections. Disconnect before switching students.

There are no subscriptions, ads, analytics, provider grade writes or shared maintainer grade servers. The PWA does not import the native app's local history or edits.

For maintainers: [immediate development updates, preview releases and rollback](docs/AUTOMATIC_UPDATES.md#immediate-development-updates) · [current status](PROJECT_STATUS.md). The retired native app and its setup are preserved in Git history.
