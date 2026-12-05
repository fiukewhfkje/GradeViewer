<img src="web/public/icon-192.png" alt="" width="64" height="64" align="right">

# GradeViewer

Your Schoology grades, what-if scores, and semester GPA in a personal web app. Install it on your phone or open it in a browser. Your own Cloudflare Worker runs the app, and your grades and edits stay in your browser.

[Set up GradeViewer](#set-up-gradeviewer) · [Use GradeViewer](#use-gradeviewer) · [Updates](#updates) · [Your data](#your-data)

## Set up GradeViewer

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

If the build fails, open the failed build’s logs in Cloudflare and start with the first error above the final failure summary. Check **Path** and **Deploy command** against the values above. If the error mentions a short `APP_PASSWORD`, remove that build variable on a new install. Correct the settings and retry the build before continuing.

#### Find your GradeViewer URL

Wait for the deployment to succeed. In Cloudflare, open **Workers & Pages → gradeviewer → Domains** and look for the `workers.dev` address. If your dashboard groups domains under Settings, open **Settings → Domains & Routes**.

Open and bookmark the address that starts with `https://gradeviewer.` and ends with `.workers.dev`. That’s where you’ll verify ownership and choose your password.

### 3. Verify ownership and choose a password

In GradeViewer, select **Verify with GitHub**. Click **Create** on the prefilled GitHub issue, then return to the same GradeViewer tab. Choose your app password (12 to 256 characters) and select **Save password and continue**.

### 4. Connect Schoology

Select **Get my Schoology keys**, sign in, and generate a key if needed. Paste the API key and secret into GradeViewer and select **Connect Schoology**. When your classes appear, use **Settings → Add to Home Screen** to install the app.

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

### Start updates from Settings

Connect GitHub once if you want **Settings → Check for updates** to start an update immediately. You can connect during the optional **App updates** step in onboarding or later from Settings. The GitHub App gives your Worker permission to start the update workflow in the repository you select. GradeViewer saves the connection on your Worker.

1. In onboarding or **Settings → App updates**, select **Connect GitHub → Install on GitHub**.
2. While signed in to GitHub as the owner of your private copy, choose **Only select repositories**, select `gradeviewer`, then select **Install**. [See GitHub’s installation screen](https://docs.github.com/en/apps/using-github-apps/installing-a-github-app-from-a-third-party#difference-between-installation-and-authorization).
3. Return to GradeViewer. The approval code is ready. Select **Copy code and open GitHub**, enter the code there, then approve **GradeViewer Updates**. Return to GradeViewer to see **GitHub connected**.

If you’ve already installed the GitHub App on your copy, choose **Already installed? Get a code** in step 1.

GitHub uses the short approval code to match your approval to the GradeViewer session that asked for it. GradeViewer copies the code when it opens GitHub. [GitHub’s code and approval steps](https://docs.github.com/en/apps/creating-github-apps/writing-code-for-a-github-app/building-a-cli-with-a-github-app#testing).

Select **Check** whenever you want to update. If you connected GitHub during a check, GradeViewer picks up where it left off. It shows **Updating** while GitHub runs and **Deploying** while Cloudflare builds. Select **Update now** when it’s ready. Your app keeps the same address and settings.

If **Connect GitHub** is missing on an older copy, let the nightly update run or open **Actions → Update GradeViewer → Run workflow** in your private repository. Once it deploys, reload GradeViewer and open Settings. [How automatic updates work](docs/AUTOMATIC_UPDATES.md).

If your Worker already has a manually configured update token, you can still connect GitHub in Settings. GradeViewer uses the new connection first.

<details>
<summary>See the setup screens</summary>

**Optional onboarding step**

![The App updates onboarding screen with Connect GitHub and Finish setup](docs/images/updates-onboarding.png)

**Start in Settings**

![App updates in Settings with the Connect GitHub action](docs/images/updates-settings.png)

**Open the installation page**

![GradeViewer asks you to install the GitHub App for your selected repository](docs/images/updates-install.png)

[GitHub’s repository selection screen](https://docs.github.com/assets/cb-118277/images/github-apps/install-app.png)

**Return to GradeViewer and open GitHub to approve**

![GradeViewer shows an example approval code and the Copy code and open GitHub action](docs/images/updates-approve.png)

On GitHub, enter the code and click **Continue**, then select **Authorize GradeViewer Updates**. [GitHub’s example authorization screen](https://docs.github.com/assets/cb-106378/images/github-apps/authorize-app.png)

</details>

Already installed through the old Cloudflare button? The one-time updater repair keeps your Worker, address, and password. [Automatic updates and existing installations](docs/AUTOMATIC_UPDATES.md#existing-installations).

## Your data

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
