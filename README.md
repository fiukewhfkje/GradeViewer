<img src="web/public/icon-192.png" alt="" width="64" height="64" align="right">

# GradeViewer

Your Schoology grades, what-if scores, and semester GPA in a personal web app. Install it on your phone or open it in a browser. Your own Cloudflare Worker runs the app, and your grades and edits stay in your browser.

[Set up GradeViewer](#set-up-gradeviewer) · [Use GradeViewer](#use-gradeviewer) · [Updates](#updates) · [Your data](#your-data)

## Set up GradeViewer

To keep this guide open, Command-click a link on Mac or Ctrl-click it on Windows or Linux.

You’ll need free GitHub and Cloudflare accounts and a school that allows personal Schoology API keys. If you’re signing up, create your [GitHub account](https://github.com/signup) and [Cloudflare account](https://dash.cloudflare.com/sign-up) and verify your email with each service.

**You’ll choose your password in GradeViewer after deployment.**

### 1. Create your private copy

Use your personal GitHub account as the **Owner**, name the repository `gradeviewer`, and select **Private**. Then click **Create repository**. [Create your GradeViewer copy](https://github.com/new?template_owner=fiukewhfkje&template_name=GradeViewer&name=gradeviewer&visibility=private).

### 2. Deploy your copy

1. In Cloudflare, go to **Workers & Pages → Create application → From Git repository → Connect GitHub**. The link opens the creation flow directly. Build settings appear after you select your repository. [Open Cloudflare Workers setup](https://dash.cloudflare.com/?to=/:account/workers-and-pages/create).
2. If GitHub asks you to authorize **Cloudflare Workers & Pages**, use the account that owns your copy. If GitHub asks which repositories Cloudflare can access, choose **Only select repositories**, select `gradeviewer`, and confirm the installation.
3. Back in Cloudflare, select your private `gradeviewer` repository. If the account or repository is missing, choose **Add GitHub account**.

#### Fill in the build form

1. **Project name** — enter the value below. Use the copy button on each code block.

   ```text
   gradeviewer
   ```

2. **Build command**

   ```bash
   npm run build:cloudflare
   ```

   **Deploy command**

   ```bash
   npm run deploy
   ```

3. **Preview command** — leave the default `npx wrangler preview`. Turn **Enable Preview builds** and **Protect with Cloudflare Access** off.
4. **Advanced settings → Path** — delete the default `/` and enter the value below.

   ```text
   web
   ```

5. **API token** — keep **Create new token**. Leave **API token name**, **Variable name**, and **Variable value** blank. Click **Deploy**. If Cloudflare asks for a `workers.dev` subdomain, choose an available name.

[Fix a failed build](#fix-a-failed-build).

#### Find your GradeViewer URL

Wait for the deployment to succeed. The build log should show **Deployed** and a **Current Version ID**. In Cloudflare, open **Workers & Pages → gradeviewer → Domains** and look for the `workers.dev` address. If your dashboard groups domains under Settings, open **Settings → Domains & Routes**.

Open the address that starts with `https://gradeviewer.` and ends with `.workers.dev`. Set your password right after deployment, then bookmark your address.

### 3. Choose your password

In GradeViewer, enter a password of 12 to 256 characters and select **Save password and continue**. Your Worker accepts the first password only once. Finish this step before sharing your website address. [See the first-run screens](docs/SETUP_WALKTHROUGH.md#new-installation).

### 4. Finish setup in GradeViewer

1. In **Connect your grades**, select **Get my Schoology keys** and sign in through your school’s single sign-on (SSO) if prompted. If you land on the Schoology homepage, reopen the key link in the same browser or add `/api` to your school’s Schoology address. Generate a key if needed. Paste the API key and secret into GradeViewer and select **Connect Schoology**.
2. In **Classes and GPA**, choose which classes to show. To set up GPA, turn on **Use Dublin GPA scale**, review the suggested levels, and exclude any classes that should be left out of the estimate.
3. Under **Appearance**, choose your theme and grade order. Select **Continue**. If **App updates** appears, choose **Connect GitHub** to start deployments when new releases are published. **Connect later** keeps the nightly update at midnight Eastern.
4. On **Add to Home Screen**, follow the steps for your device or select **View my grades** to continue in your browser. You can also install later from **Settings → Add to Home Screen**.

### Fix a failed build

Open your Worker’s **Deployments → View Build History** and select the failed build. Start with **GradeViewer setup stopped before upload** or the first npm, Wrangler, or Cloudflare error in the log.

| What the log says | Field to fix under **Settings → Build** |
| --- | --- |
| Missing entry point, Wrangler config, `package.json`, or an invalid working directory | Set **Path** to `web`. |
| Wrangler ran directly, the build ran twice, or the app compiled without deploying | Set **Build command** to `npm run build:cloudflare` and **Deploy command** to `npm run deploy`. Both fields need their own command. |
| `Missing script`, `command not found`, or a shell syntax error | Compare both commands with [the build form](#fill-in-the-build-form). If the error mentions a preview build, turn **Enable Preview builds** off and retry production. |
| GitHub repository could not be detected | Connect your private GradeViewer GitHub copy and confirm **Path** is `web`. |
| The Worker name doesn’t match | Use `gradeviewer` for **Project name**. Remove any Worker-name override you added to **Build variables and secrets**. |
| A misplaced credential is in the build | Remove it from **Build variables and secrets**. Choose your password and connect Schoology in GradeViewer. |
| The app assets or VAULT binding are invalid | Restore the corresponding `assets` or `durable_objects` section in `web/wrangler.jsonc` from your GradeViewer copy. |
| Token permission or authorization error | Check the selected Cloudflare account and reconnect the build token to this Worker. |

After saving your changes, open the build details and choose **Retry build**. If a bad deployment replaced a working one, go to **Deployments** and choose **⋯ → Rollback** beside the last working version. Your address and stored data stay in place. [Cloudflare build troubleshooting](https://developers.cloudflare.com/workers/ci-cd/builds/troubleshoot/) · [Cloudflare rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)

## Use GradeViewer

| To | Open |
| --- | --- |
| Try a hypothetical score | A course’s **What-if** tools |
| Estimate your semester GPA | **Grades → Estimated semester GPA** |
| Change grade order, spacing, theme, or motion | **Settings → Preferences** |

In **Grades → Estimated semester GPA**, choose **Use Dublin GPA scale** to see a weighted and unweighted estimate from your Schoology semester grades. Check the suggested course levels, exclude classes that don’t count, and enter semester credits if courses carry different weights. The estimate and its settings stay in your browser and may differ from your official transcript.

### Optional grade sources

- **Infinite Campus.** Go to **Settings → Connections → Infinite Campus**, sign in to your district’s student portal, and select the classes to show. You can hide a matching Schoology course from its **Course options** menu. Restore it under **Settings → Hidden Schoology courses**. District support varies.
- **CarmenCanvas (experimental).** Go to **Settings → Connections → CarmenCanvas**, turn on **Use Carmen as main LMS**, and sign in with your Ohio State account. You can switch back to your other grade sources from Settings. [Carmen integration details](docs/CARMEN_INTEGRATION.md).

If Schoology limits requests or a refresh would exceed Schoology’s 50-requests-per-5-seconds budget, GradeViewer keeps saved grades visible and grays out refresh controls until enough credits refill. After a real Schoology rate limit, GradeViewer also runs one silent automatic refresh after the server’s cooldown plus a short buffer while the app is visible, online, and unlocked. Year-long Schoology classes roll over automatically to the active semester while keeping earlier grading periods accessible in that class’s normal Assignments period switcher—even if Schoology stops returning them. Finished current-year semester classes and courses temporarily omitted by a Schoology API glitch remain visible from local cache (without receiving new updates) until you hide them from **Course options** and can be restored anytime in Settings, while automatic history recovery resumes if Schoology returns them again.

## Updates

GradeViewer checks for updates every night at **midnight Eastern**. No extra setup is needed. Once an update is cached, GradeViewer installs it silently in the background without interrupting open tabs; the next time you open GradeViewer, it loads the new version automatically.

### Get updates when they’re released

Connect GitHub during onboarding or in Settings to start deployments automatically when a stable release is published. Installing the GitHub App on your private copy opts it in. Once Cloudflare deploys the update, GradeViewer caches it in the background and switches automatically on your next launch without reloading open windows. If you skip this setup, your copy still checks for updates at **midnight Eastern**.

1. On an existing install, unlock GradeViewer and open **Settings → App updates → Connect GitHub**. During onboarding, use **App updates → Connect GitHub** after Appearance.
2. Select **Install on GitHub**. On GitHub, use the account that owns your private copy. Choose **Only select repositories**, select `gradeviewer`, then select **Install**.
3. For manual update requests from Settings, return to GradeViewer, select **Get approval code**, then select **Copy code and open GitHub**. Paste the code into GitHub, click **Continue**, then select **Authorize GradeViewer Updates**. GradeViewer checks for updates after approval and starts any available deployment. [See both paths through GitHub](docs/SETUP_WALKTHROUGH.md#connect-github-for-release-time-updates).

If you’ve already installed the GitHub App on your copy, start with **Get approval code**.

GitHub uses the short approval code to match your approval to the GradeViewer session that asked for it. GradeViewer copies the code when it opens GitHub. [GitHub’s code and approval steps](https://docs.github.com/en/apps/creating-github-apps/writing-code-for-a-github-app/building-a-cli-with-a-github-app#testing).

**Check** is available if you want to look manually. A connected copy can start a deployment from Settings. If you skipped GitHub setup, you can connect from Settings or let the nightly updater run. Downloaded updates apply automatically the next time you open GradeViewer.

If **Connect GitHub** is missing on an older copy, let the nightly update run or open **Actions → Update GradeViewer → Run workflow** in your private repository. Once it deploys, reload GradeViewer and open Settings. [How automatic updates work](docs/AUTOMATIC_UPDATES.md).

For older installations, see the [update repair guide](docs/AUTOMATIC_UPDATES.md#existing-installations).

## Your data

Use **Settings → App data → Reset app data** to start over at the same address. Confirm with your current password. GradeViewer then clears it, revokes existing sessions, and clears saved connections, grades, history, what-if edits and preferences. In the same browser, choose a new password and finish onboarding. Other devices running this update clear their saved GradeViewer data when they next reach your Worker.

- **In your browser.** Grades, history, settings, and what-if changes. Clearing browser storage can erase local history and edits.
- **In your Cloudflare account.** Encrypted Schoology keys and optional provider connections. Routine updates preserve your Worker, password, and saved connections.

Change your password under **Settings → Security**. Other browsers will need to unlock again. Disconnect before switching students.

[Recover a forgotten password](docs/AUTOMATIC_UPDATES.md#recover-a-forgotten-password).

[Maintainer guide](docs/AUTOMATIC_UPDATES.md#immediate-development-updates) · [Project status](PROJECT_STATUS.md)
