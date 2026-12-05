<img src="web/public/icon-192.png" alt="" width="64" height="64" align="right">

# GradeViewer

Your Schoology grades, what-if scores, and semester GPA in a personal web app. Install it on your phone or open it in a browser. Your own Cloudflare Worker runs the app, and your grades and edits stay in your browser.

[Set up GradeViewer](#set-up-gradeviewer) · [Use GradeViewer](#use-gradeviewer) · [Updates](#updates) · [Your data](#your-data)

## Set up GradeViewer

To keep this guide open, Command-click a link on Mac or Ctrl-click it on Windows or Linux.

You’ll need free GitHub and Cloudflare accounts and a school that allows personal Schoology API keys. **You’ll choose your app password in GradeViewer after deployment.**

### 1. Create your private copy

Use your personal GitHub account as the **Owner**, name the repository `gradeviewer`, and select **Private**. Then click **Create repository**. [Create your GradeViewer copy](https://github.com/new?template_owner=fiukewhfkje&template_name=GradeViewer&name=gradeviewer&visibility=private).

### 2. Deploy your copy

Open **Workers & Pages → Create application → From Git repository → Connect GitHub**. The setup link may take you directly to the GitHub connection screen. [Open Cloudflare Workers setup](https://dash.cloudflare.com/?to=/:account/workers-and-pages/create).

If GitHub shows an **Authorize** screen, confirm you’re signed into the account that owns your copy. If GitHub then asks you to install the Cloudflare app, select **Only select repositories** and grant access to `gradeviewer`. Back in Cloudflare, select that repository to open its build settings. If your account or repo is missing, use **Add GitHub account**.

#### Fill in the build form

Start at the top of the form. Use the copy icon on each code block to copy the value for that field.

**Project name**

```text
gradeviewer
```

Leave **Build command** blank. The gray `npm run build` is placeholder text. Enter this in **Deploy command**. It builds GradeViewer first and deploys only if the build succeeds.

```bash
npm run build && npm run deploy
```

Leave **Preview command** at its default (`npx wrangler preview`). Turn **Enable Preview builds** off and leave **Protect with Cloudflare Access** off.

Open **Advanced settings → Path**. Select and delete the default `/`, then enter exactly this value.

```text
web
```

Leave **API token** set to **Create new token** and leave **API token name** blank. Cloudflare creates the build token automatically. Leave **Variable name** and **Variable value** blank. Then click **Deploy**. If Cloudflare asks you to choose a `workers.dev` subdomain, choose an available name and continue.

#### Fix a failed build

Open your Worker’s **Deployments → View Build History** and select the failed build. Start with the first **GradeViewer setup** or Wrangler error in the log.

| What the log says | Field to fix under **Settings → Build** |
| --- | --- |
| Missing entry point, Wrangler config, or `package.json` | Replace **Path** with `web`. |
| Wrangler ran directly, or the app build is missing or stale | Clear **Build command** and set **Deploy command** to `npm run build && npm run deploy`. |
| GitHub repository could not be detected | Connect your private GradeViewer GitHub copy and confirm **Path** is `web`. |
| `APP_PASSWORD` is too short | Remove it from **Build variables and secrets** for a fresh install. On an existing copy, restore its original value. |
| Token permission or authorization error | Check the selected Cloudflare account and reconnect the build token to this Worker. |

Save the settings and choose **Retry build** from the build details. If a bad build reached a Worker that had been working, open **Deployments**, find the last working version, and choose **⋯ → Rollback** while you correct the settings. This switches app versions at the same address and keeps stored data. For a first deploy, correct the fields and retry. [Cloudflare build troubleshooting](https://developers.cloudflare.com/workers/ci-cd/builds/troubleshoot/) · [Cloudflare rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)

#### Find your GradeViewer URL

Wait for the deployment to succeed. In Cloudflare, open **Workers & Pages → gradeviewer → Domains** and look for the `workers.dev` address. If your dashboard groups domains under Settings, open **Settings → Domains & Routes**.

Open the address that starts with `https://gradeviewer.` and ends with `.workers.dev`. Set your password right after deployment, then bookmark your address.

If a fresh copy asks for an `APP_PASSWORD` in Cloudflare, check that you opened the Worker’s `workers.dev` address and that its build ran `npm run build && npm run deploy` from `web` in your private GitHub copy. An already-set-up Worker shows **Unlock** in a private browser window and uses the same password.

### 3. Choose your password

Enter an app password of 12 to 256 characters and select **Save password and continue**. Your Worker accepts the first password only once. Finish this step before sharing your website address. [See the first-run screens](docs/SETUP_WALKTHROUGH.md#new-installation).

### 4. Finish setup in GradeViewer

1. In **Connect your grades**, select **Get my Schoology keys**, sign in, and generate a key if needed. Paste the API key and secret into GradeViewer and select **Connect Schoology**.
2. Under **Appearance**, choose your theme and grade order. Select **Continue**. If **App updates** appears, choose **Connect GitHub** to start deployments when new releases are published. **Connect later** keeps the nightly update at midnight Eastern.
3. On **Add to Home Screen**, follow the steps for your device or select **View my grades** to continue in your browser. You can also install later from **Settings → Add to Home Screen**.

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

If Schoology limits requests, GradeViewer keeps saved grades visible and announces one automatic refresh after the server’s cooldown plus a short buffer. It retries only while the app is visible, online and unlocked. A failed automatic attempt stops further retries; the message explains when to try manually. Successful refresh clears the message.

## Updates

GradeViewer checks for updates every night at **midnight Eastern**. No extra setup is needed. When **Update ready** appears, select **Update now**.

### Get updates when they’re released

Connect GitHub during onboarding or in Settings to start deployments automatically when a stable release is published. Installing the GitHub App on your private copy opts it in. Once Cloudflare deploys the update, GradeViewer shows **Update ready** when you open the app or return to it. If you skip this setup, your copy still checks for updates at **midnight Eastern**.

1. On an existing install, unlock GradeViewer and open **Settings → App updates → Connect GitHub**. During onboarding, use **App updates → Connect GitHub** after Appearance.
2. Select **Install on GitHub**. On GitHub, use the account that owns your private copy. Choose **Only select repositories**, select `gradeviewer`, then select **Install**.
3. For manual update requests from Settings, return to GradeViewer and select **Copy code and open GitHub**. Paste the code into GitHub, click **Continue**, then select **Authorize GradeViewer Updates**. GradeViewer checks for updates after approval and starts any available deployment. [See both paths through GitHub](docs/SETUP_WALKTHROUGH.md#connect-github-for-release-time-updates).

If you’ve already installed the GitHub App on your copy, choose **Already installed? Get a code** in step 1.

GitHub uses the short approval code to match your approval to the GradeViewer session that asked for it. GradeViewer copies the code when it opens GitHub. [GitHub’s code and approval steps](https://docs.github.com/en/apps/creating-github-apps/writing-code-for-a-github-app/building-a-cli-with-a-github-app#testing).

**Check** is available if you want to look manually. A connected copy can start a deployment from Settings. If you skipped GitHub setup, you can connect from Settings or let the nightly updater run. Select **Update now** when the new version is ready.

If **Connect GitHub** is missing on an older copy, let the nightly update run or open **Actions → Update GradeViewer → Run workflow** in your private repository. Once it deploys, reload GradeViewer and open Settings. [How automatic updates work](docs/AUTOMATIC_UPDATES.md).

If your Worker already has a manually configured update token, you can still connect GitHub in Settings. GradeViewer uses the new connection first.

Already installed through the old Cloudflare button? The one-time updater repair keeps your Worker, address, and password. [Automatic updates and existing installations](docs/AUTOMATIC_UPDATES.md#existing-installations).

## Your data

Use **Settings → App data → Reset app data** to start over at the same address. Confirm with your current password. GradeViewer clears saved connections, grades, history, what-if edits and preferences, then opens password setup in the same browser. Other devices running this update clear their saved GradeViewer data when they next reach your Worker.

- **In your browser.** Grades, history, settings, and what-if changes. Clearing browser storage can erase local history and edits.
- **In your Cloudflare account.** Encrypted Schoology keys and optional provider connections. Routine updates preserve your Worker, password, and saved connections.

Change your password under **Settings → Security**. Other browsers will need to unlock again. Disconnect before switching students.

<details>
<summary>Forgot your app password?</summary>

1. In your Worker’s **Settings → Variables and Secrets**, add `APP_PASSWORD_RESET` as a secret with your new password, then deploy.
2. Unlock GradeViewer once with the new password.
3. Remove `APP_PASSWORD_RESET` and deploy again. Your new password stays active.

If your installation already has an `APP_PASSWORD` secret from an earlier setup, keep it so your Worker can decrypt its saved connections.

</details>

[Maintainer guide](docs/AUTOMATIC_UPDATES.md#immediate-development-updates) · [Project status](PROJECT_STATUS.md)
