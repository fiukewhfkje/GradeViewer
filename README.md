# GradeViewer

Your personal Schoology grade viewer, in a browser or on your phone. Your own Cloudflare account runs the app; grades and local changes stay in your browser. You need free GitHub and Cloudflare accounts.

## Set up GradeViewer

1. **[Create your private copy on GitHub](https://github.com/new?template_owner=fiukewhfkje&template_name=GradeViewer&name=gradeviewer&visibility=private).** Keep the name `gradeviewer` and visibility **Private**. Your copy includes automatic updates. [Create a free GitHub account](https://github.com/signup) if needed.
2. **[Connect it to Cloudflare](https://dash.cloudflare.com/?to=/:account/workers-and-pages/create).** Choose **Continue with GitHub**, allow access to your own `gradeviewer` repository, then select it and click **Next**. [Create a free Cloudflare account](https://dash.cloudflare.com/sign-up) if needed.

   If your repository is missing, select **Add GitHub account** and give Cloudflare access to `gradeviewer`.

   | On the setup form | Enter or confirm |
   | --- | --- |
   | Project name | `gradeviewer` |
   | Deploy command | `npm run build && npm run deploy` |
   | Enable Preview builds | Off |
   | Advanced settings → Path | `web` |
   | Advanced settings → Variable | Name it `APP_PASSWORD`. Choose a password of at least 12 characters, save it in your password manager, and keep **Encrypt** checked. |

   Leave **Build command** blank and **Protect with Cloudflare Access** off. Click **Deploy**. If prompted, choose an available `workers.dev` subdomain.

3. **Open the address Cloudflare gives you.** Unlock with the same app password, follow the guide to connect Schoology, then bookmark or install GradeViewer. Your school must allow personal API access.

For copy buttons and an offline password-length check, [open the setup helper](docs/setup.html), select **Download raw file**, and open the downloaded file. [Setup and automatic update details](docs/AUTOMATIC_UPDATES.md).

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

In **Settings → Preferences**, choose **Percentage first** or **Letter first** for course cards and summaries. Choose comfortable or compact cards, or switch the desktop grid to a list. Theme and motion can follow your device or use your own settings. These choices stay in your browser.

## Estimated semester GPA

In **Grades → Estimated semester GPA**, choose **Use Dublin GPA scale** to see a weighted and unweighted estimate from your Schoology semester grades. Check the suggested course levels, exclude classes that don’t count, and enter semester credits if courses carry different weights. The estimate and its settings stay in your browser and may differ from your official transcript.

If Schoology limits requests, GradeViewer keeps saved grades visible and announces one automatic refresh after the server’s cooldown plus a short buffer. It retries only while the app is visible, online and unlocked. A failed automatic attempt stops further retries; the message explains when to try manually. Successful refresh clears the message.

## Your data

Schoology keys are encrypted in your own Cloudflare account. Grades, history and hypothetical changes stay in each browser. Ordinary updates preserve the Worker, password, connection and browser storage. Clearing browser storage can lose local-only history and edits. Change the unlock password under **Settings → Security**. This keeps the encrypted connections and asks other browsers to unlock again. If you forget it, deploy your new password as a secret named `APP_PASSWORD_RESET` in your Worker’s Cloudflare **Settings → Variables and Secrets**. Unlock once with the new password. It becomes your regular app password. Remove the reset secret and deploy again to apply the deletion. Your new password still works. For another reset, reuse the same secret name with a fresh password. Leave the original `APP_PASSWORD` binding in place so the Worker can still decrypt your connections. Disconnect before switching students.

There are no subscriptions, ads, analytics, provider grade writes or shared maintainer grade servers. The PWA does not import the native app's local history or edits.

For maintainers: [immediate development updates, preview releases and rollback](docs/AUTOMATIC_UPDATES.md#immediate-development-updates) · [current status](PROJECT_STATUS.md). The retired native app and its setup are preserved in Git history.
