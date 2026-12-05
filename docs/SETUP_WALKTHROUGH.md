# GradeViewer setup walkthrough

Start with [New installation](#new-installation) for your first copy. If you already use GradeViewer, start with [Existing installation](#existing-installation) to update it from Settings.

## New installation

1. **GitHub.** [Create your private copy](https://github.com/new?template_owner=fiukewhfkje&template_name=GradeViewer&name=gradeviewer&visibility=private). Use your personal account as **Owner**, name it `gradeviewer`, choose **Private**, and click **Create repository**. [GitHub’s example template form](https://docs.github.com/en/repositories/creating-and-managing-repositories/creating-a-repository-from-a-template).
2. **Cloudflare.** [Open Workers setup](https://dash.cloudflare.com/?to=/:account/workers-and-pages/create), connect GitHub, and give Cloudflare access to your `gradeviewer` repository. Select that repository. Use the [copyable build settings](../README.md#fill-in-the-build-form) and click **Deploy**. Once the build succeeds, [open your `workers.dev` URL](../README.md#find-your-gradeviewer-url). Cloudflare creates the build token and you choose the app password later. [Cloudflare’s Git setup guide](https://developers.cloudflare.com/workers/ci-cd/builds/#connect-a-new-worker).
3. **GradeViewer.** Select **Verify with GitHub**. Leave the GradeViewer tab open.

   <img src="images/setup-verify.png" width="320" alt="GradeViewer explains why it checks ownership and which button to click on GitHub">

4. **GitHub.** On **Verify GradeViewer ownership**, leave the title and link as filled in. Click **Create** (or **Submit new issue**). This starts the ownership check. Return to the GradeViewer tab you started in. [GitHub’s example issue form](https://docs.github.com/assets/cb-33121/images/help/projects-v2/issue-create-form.png).
5. **GradeViewer.** Wait for **App password**. Enter 12 to 256 characters and select **Save password and continue**.

   <img src="images/setup-password.png" width="320" alt="GradeViewer’s first app password form after GitHub verifies ownership">

6. In **Connect your grades**, select **Get my Schoology keys**. Sign in to Schoology, generate a key if needed, and paste the API key and secret into GradeViewer. Select **Connect Schoology**.

   <img src="images/setup-schoology.png" width="320" alt="Connect your grades with links and fields for Schoology’s API key and secret">

7. Choose your theme and grade order in **Appearance**. Select **Continue**. On **App updates**, choose **Connect GitHub** and follow the steps below, or finish setup to open Grades. The nightly updater is already on. You can connect GitHub later.

   <img src="images/setup-appearance.png" width="320" alt="Appearance showing the theme switch and grade display order">
   <img src="images/updates-onboarding.png" width="320" alt="The optional App updates step during first-time setup">

8. To install the app, use **Settings → Add to Home Screen**.

## Existing installation

1. Open your usual GradeViewer address and unlock with your usual password.
2. Open **Settings → App updates → Connect GitHub**. If the button is missing on an older install, wait for the nightly update or run **Actions → Update GradeViewer → Run workflow** in your private repository. Reload GradeViewer after Cloudflare deploys it.

   <img src="images/updates-settings.png" width="320" alt="App updates on an existing copy with the Connect GitHub button">

3. [Connect GitHub](#connect-github-for-on-demand-updates) using the steps below. Once connected, select **Check** in Settings. If an update is available, the row shows **Updating…**, then **Deploying…**, then **Update ready**. Select **Update now**. GradeViewer reloads at the same address with your settings.

## Connect GitHub for on-demand updates

The same connection works from **App updates** during onboarding and from **Settings → App updates** on an existing copy. You can leave it disconnected and still receive nightly updates.

1. **GradeViewer.** Select **Connect GitHub → Install on GitHub**. If you already installed GradeViewer Updates for your repository, select **Already installed? Get a code** and skip to step 3.

   <img src="images/updates-install.png" width="320" alt="GradeViewer’s installer dialog showing both the installation and already-installed actions">

2. **GitHub.** Pick the account that owns your private copy. Choose **Only select repositories**, pick `gradeviewer`, then select **Install**. Return to GradeViewer. [GitHub’s example repository selection screen](https://docs.github.com/assets/cb-118277/images/github-apps/install-app.png).
3. **GradeViewer.** Select **Copy code and open GitHub**. GitHub’s short, one-time code links your approval to this GradeViewer website.

   <img src="images/updates-approve.png" width="320" alt="GradeViewer showing a sample one-time code and the button that copies it and opens GitHub">

4. **GitHub.** Paste the code, select **Continue**, then select **Authorize GradeViewer Updates**. Use the account that owns the `gradeviewer` repo. [GitHub’s code entry steps](https://docs.github.com/en/apps/creating-github-apps/writing-code-for-a-github-app/building-a-cli-with-a-github-app#testing) · [GitHub’s example approval screen](https://docs.github.com/assets/cb-106378/images/github-apps/authorize-app.png).
5. **GradeViewer.** Return to the app. **GitHub connected** confirms the connection. Continue to your grades or use **Check** in Settings. You can disconnect from **Settings → App updates**.
