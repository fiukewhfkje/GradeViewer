# GradeViewer setup walkthrough

Start with [New installation](#new-installation) for your first copy. If you already use GradeViewer, start with [Existing installation](#existing-installation) to update it from Settings.

## New installation

1. **GitHub.** [Create your private copy](https://github.com/new?template_owner=fiukewhfkje&template_name=GradeViewer&name=gradeviewer&visibility=private). Use your personal account as **Owner**, name it `gradeviewer`, choose **Private**, and click **Create repository**. [GitHub’s example template form](https://docs.github.com/en/repositories/creating-and-managing-repositories/creating-a-repository-from-a-template).
2. **Cloudflare.** [Open Workers setup](https://dash.cloudflare.com/?to=/:account/workers-and-pages/create), connect GitHub, and give Cloudflare access to your `gradeviewer` repository. Select that repository. Use the [copyable build settings](../README.md#fill-in-the-build-form) and click **Deploy**. Once the build succeeds, [open your `workers.dev` URL](../README.md#find-your-gradeviewer-url). Cloudflare creates the build token and you choose the app password later. [Cloudflare’s Git setup guide](https://developers.cloudflare.com/workers/ci-cd/builds/#connect-a-new-worker).
3. **GradeViewer.** Open your app right after deployment. On **Choose a password**, enter 12 to 256 characters and select **Save password and continue**. Finish this step before sharing the website address.

   <img src="images/setup-password.png" width="320" alt="Choose a password, the first screen on a new GradeViewer copy">

4. In **Connect your grades**, select **Get my Schoology keys**. If prompted, sign in through your school’s single sign-on (SSO). If you land on the Schoology homepage, reopen the key link in the same browser or add `/api` to your school’s Schoology address. Generate a key if needed, then paste the API key and secret into GradeViewer. Select **Connect Schoology**.

   <img src="images/setup-schoology.png" width="320" alt="Connect your grades with links and fields for Schoology’s API key and secret">

5. In **Classes and GPA**, choose which classes to show. Turn on **Use Dublin GPA scale** to set up GPA now. You can adjust the suggested levels and exclude classes from GPA while keeping them visible in Grades.

6. Choose your theme and grade order in **Appearance**. Select **Continue**. If **App updates** appears, choose **Connect GitHub** to start deployments when updates are released. **Connect later** keeps the nightly check at midnight Eastern.

   <img src="images/setup-appearance.png" width="320" alt="Appearance showing the theme switch and grade display order">
   <img src="images/updates-onboarding.png" width="320" alt="The optional App updates step during first-time setup">

7. On **Add to Home Screen**, follow the steps for your device. On iPhone or iPad, tap **View More** in Safari’s Share sheet if **Add to Home Screen** is hidden. Select **View my grades** to continue in your browser, or install later from **Settings → Add to Home Screen**.

   <img src="images/setup-home-screen.png" width="320" alt="The final onboarding step with phone installation instructions and View my grades">

## Existing installation

1. Open your usual GradeViewer address and unlock with your usual password.
2. Open **Settings → App updates → Connect GitHub**. If the button is missing on an older install, wait for the nightly update or run **Actions → Update GradeViewer → Run workflow** in your private repository. Reload GradeViewer after Cloudflare deploys it.

   <img src="images/updates-settings.png" width="320" alt="App updates on an existing copy with the Connect GitHub button">

3. [Connect GitHub](#connect-github-for-release-time-updates) using the steps below. Once your copy deploys a release, GradeViewer shows **Update ready** when you open the app or return to it. Select **Update now** to reload. You can also check manually in Settings.

<a id="connect-github-for-on-demand-updates"></a>

## Connect GitHub for release-time updates

Use **App updates** in onboarding or **Settings → App updates** on an existing copy. Installing GradeViewer Updates on your repository opts it in to automatic deployments when a stable release is published. If you skip this, you’ll still get updates through the nightly check at midnight Eastern.

1. **GradeViewer.** Select **Connect GitHub → Install on GitHub**. If you already installed GradeViewer Updates for your repository, skip to step 3.

   <img src="images/updates-install.png" width="320" alt="GradeViewer’s installer dialog showing the repository instructions and separate approval code action">

2. **GitHub.** Pick the account that owns your private copy. Choose **Only select repositories**, pick `gradeviewer`, then select **Install**. Return to GradeViewer. [GitHub’s example repository selection screen](https://docs.github.com/assets/cb-118277/images/github-apps/install-app.png).
3. **GradeViewer.** You can stop here and get release-time deployments. To also start updates manually from Settings, select **Get approval code**, then **Copy code and open GitHub**. The one-time code links your approval to your GradeViewer website.

   <img src="images/updates-approve.png" width="320" alt="GradeViewer showing a sample one-time code and the button that copies it and opens GitHub">

4. **GitHub.** Paste the code, select **Continue**, then select **Authorize GradeViewer Updates**. Use the account that owns the `gradeviewer` repo. [GitHub’s code entry steps](https://docs.github.com/en/apps/creating-github-apps/writing-code-for-a-github-app/building-a-cli-with-a-github-app#testing) · [GitHub’s example approval screen](https://docs.github.com/assets/cb-106378/images/github-apps/authorize-app.png).
5. **GradeViewer.** Return to the app. GradeViewer checks for an update and starts deployment if your copy is behind. During onboarding, you can continue to **Add to Home Screen** while it works. In Settings, you’ll see either update progress or confirmation that you’re up to date. To turn off release-time deployments, remove GradeViewer Updates from your repository in GitHub. Settings can disconnect manual dispatch from that Worker.
