# Automatic updates

## Initial setup

Use the [README steps](../README.md) to create a private GitHub template copy and connect it to Cloudflare with **Advanced settings → Path** set to `web`. Keep the default branch and turn preview builds off. Open your `gradeviewer` Worker after it deploys, choose your password in GradeViewer and leave GitHub Actions enabled on your copy.

GitHub template generation copies the root `gradeviewer-update.yml` workflow. It starts on the initial push. Copies already set up with a password can keep using it. The full PWA verification workflow is restricted to the official source repository, so copied installations do not spend runner time on maintainer CI.

### README in personal copies

A new full GitHub-template copy automatically receives a short root `README.md` linking to the [official current guide](https://github.com/fiukewhfkje/GradeViewer#readme). The updater initializes it on the initial default-branch push after confirming the template relationship, unchanged initial commit and a clean regular file. Existing copies, later runs and owner edits are preserved.

App changes are committed into each copy’s `web/` folder when a new signed release is installed. Root `README.md` and `docs/` are not routinely mirrored from the official repository.

Do not use the old public-repository **Deploy to Cloudflare** import as a promise of automatic updates: its GitHub App lacks the Workflows permission and can omit `.github/workflows`.

## Daily behavior and trust boundary

The workflow schedules `0 0 * * *` with `timezone: America/New_York`. GitHub handles daylight saving time. Runs use the default branch, a concurrency lock and that installation's standard `GITHUB_TOKEN` (`contents: write`, `checks: read`). No maintainer Cloudflare credential, shared proxy or personal quota is involved.

Before changing source, the installed updater verifies GitHub keyless provenance for the exact `fiukewhfkje/GradeViewer/.github/workflows/pwa.yml` identity, release tag, source commit and hosted runner. It then validates archive/file SHA-256 hashes, schema, package version and safe paths. Secrets, local settings and credential namespace/migration history are preserved. Writes are staged, and an interrupted application restores original files before any push.

Current signed releases include prebuilt app assets and a Worker bundle. Personal copies can reuse them with their existing Cloudflare Builds settings. Changes to build inputs fall back to compiling the affected code.

The installed workflow is a stable permission boundary. Ordinary releases update their verified runtime scripts without editing workflow YAML. A release requiring a different launcher protocol fails closed and needs a reviewed repair. Rolling back preserves the newer verifier/launcher.

An unchanged installation records a check receipt at most every 28 days to avoid idle-repository schedule expiry without rebuilding daily. Actual Cloudflare failed check runs trigger up to three later source-push retries. Missing/unknown checks are never invented as failures.

The app compares its running version with deployed installation metadata and official stable release metadata from its own Worker. The Worker caches successful checks for 15 minutes per isolate. If GitHub denies or throttles the manifest download, the Worker checks GitHub’s release API for the published stable tag and the expected assets. The signed source is still verified by the update workflow before any writes. Static-only service-worker updates validate and cache all required assets before activating immediately, while retaining older hashed assets until every open tab has moved to the new build. Open windows never auto-reload and keep their forms and local edits intact; new launches load the updated shell automatically. API responses, credentials and grades never enter the app-shell cache.

## Optional updates at release time

Use **Connect GitHub** during the optional **App updates** step in onboarding or under **Settings → App updates**. Select **Install on GitHub**, choose **Only select repositories**, and install the app on your GradeViewer copy. To also start updates manually, return to GradeViewer after installing and select **Get approval code**, then **Copy code and open GitHub**. After approval, GradeViewer checks for a released update and starts deployment if your copy is behind. [Setup screenshots](SETUP_WALKTHROUGH.md#connect-github-for-release-time-updates).

The GitHub App requests Actions access for the repository you select. Your Worker encrypts its expiring GitHub authorization in its own vault and renews it as needed. **Disconnect GitHub** removes the saved authorization for manual requests. Remove GradeViewer Updates from your repository in GitHub to stop release-time deployments. Existing `GITHUB_UPDATE_TOKEN` configurations still work and serve as a fallback after you connect GitHub. [GitHub App device authorization](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app).

**Check** stays disabled during an active check and allows up to twelve seconds for release metadata. Settings shows **Preparing** while GitHub Actions and Cloudflare Builds work. You can keep using GradeViewer during that time. Settings looks for the live deployment every three seconds and checks GitHub progress at most every 15 seconds. This progress check pauses while the app is hidden or offline and stops after four minutes. The deployment can finish after that window.

GradeViewer looks for a deployed app on open, on return to the app, after reconnecting, and once a minute while visible and online. These checks only contact your Worker. Once the new app is validated and cached, it activates silently for the next launch without reloading open tabs or prompting with **Update now**. Older copies can run **Actions → Update GradeViewer → Run workflow** in their own GitHub repository to get the new Settings flow.

The workflow verifies official release provenance and SHA-256 hashes before updating the copy. Your nightly midnight Eastern updates require no extra setup.

### Publisher setup

Generate a private key for the [GradeViewer Updates GitHub App](https://github.com/settings/apps/gradeviewer-updates-by-fiukewhfkje). Save the PEM as the official repository’s `GRADEVIEWER_ROLLOUT_APP_KEY` GitHub Actions secret. App users never need this key. The App has Actions write and metadata read access, and the rollout limits each dispatch token to one opted-in private `gradeviewer` repository.

**Prepare released GradeViewer updates** runs after the official stable release workflow has completed. It checks the latest published stable release and starts the existing signed updater on copies that selected the GitHub App for their repository. Each copy verifies source and deploys through Cloudflare Builds on its owner’s account. The rollout is a separate workflow and does not wait for those builds. The nightly job covers copies without the GitHub App and recovers missed rollouts.

For a targeted replay, run **Prepare released GradeViewer updates → Run workflow** and enter one `OWNER/gradeviewer` repository. It must already have GradeViewer Updates installed. The target keeps its selected release channel.

## Immediate development updates

The maintainer's main-branch Cloudflare connection deploys a normal source push immediately.

To update a chosen copy immediately, from `web/`:

```sh
npm run update:copy -- OWNER/REPOSITORY
```

For a specific release or rollback:

```sh
npm run update:copy -- OWNER/REPOSITORY --version 0.2.9
```

A rollback changes app source while preserving your existing URL, vault, secrets and browser database. Releases declare a `passwordSchema` so the updater can block rollback to a build that cannot read the existing password verifier or encryption key.

### Recover from a bad stable release

Mark the previous good release as **Latest** on GitHub to steer new stable checks back to it. Cancel the publisher rollout if it is still running. Copies that already installed the bad release stay on it until they receive a higher signed version or their owner explicitly selects an earlier compatible release. Check for any downstream runs that already fetched the bad release.

For the maintainer's Worker, choose a compatible deployment under **Workers & Pages → gradeviewer → Deployments** if immediate recovery is needed. Then revert or fix the change on `main` so the next build includes the correction. Publish the corrected source under a new patch version, even when it restores earlier behavior. [Cloudflare Worker rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)

### Optional preview channel

Publish a matching prerelease tag (e.g. `v0.3.0-rc.1`) through the same tag-release workflow, then opt a development copy in:

```sh
npm run update:copy -- OWNER/REPOSITORY --preview
```

Return to stable with:

```sh
npm run update:copy -- OWNER/REPOSITORY --stable --version 0.2.9
```

## Existing installations

Do **not** delete or recreate the Worker, change its password or rotate credentials to install the updater. From an up-to-date checkout of the official GradeViewer repository, a maintainer with GitHub workflow-write access can run:

```sh
cd web
npm run repair:copy -- OWNER/REPOSITORY
```

The helper clones the existing copy, verifies the latest stable release (or an explicit version), preserves personal settings and storage bindings, installs the exact reviewed launcher at the repository root, pushes normally and enables the workflow.

### Recover a forgotten password

Use **Forgot your app password?** on GradeViewer’s unlock screen to find these steps. Recovery keeps your saved connections and grades and signs out other browsers. **Reset app data** is the separate erase-and-start-over action.

1. In Cloudflare, open **Workers & Pages → gradeviewer → Settings → Runtime variables and secrets**. Select **Add variable** and choose **Production**.
2. Set **Key** to `APP_PASSWORD_RESET` and **Value** to your new password (12–256 characters). Check **Secret**, then choose **Add variable and deploy**. Leave any existing `APP_PASSWORD` entry in place.
3. Unlock GradeViewer once with the new password. That sign-in saves it as your regular password.
4. Delete only `APP_PASSWORD_RESET` in Cloudflare and deploy the deletion. Your new password stays active.

[Cloudflare runtime secrets guide](https://developers.cloudflare.com/workers/configuration/secrets/).
