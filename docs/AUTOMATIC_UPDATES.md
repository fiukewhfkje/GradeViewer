# Automatic updates

## Initial setup

Use the [README steps](../README.md) to create a private GitHub template copy and connect that repository to Cloudflare with **Advanced settings → Path** set to `web`. Keep the default branch and turn preview builds off. Set the encrypted `APP_PASSWORD` build variable once. The offline helper can generate a setup code for choosing a password on first open, or check a password you already chose. A short supplied build password fails at the start of `npm run build`. Existing Workers can continue using their runtime secret without supplying a build password.

The setup code authenticates the owner and seeds the vault key. Choosing a password in GradeViewer replaces the login verifier through the existing password-change flow. Keep the original Cloudflare secret for vault encryption after choosing a password.

The repository contains `.github/workflows/gradeviewer-update.yml` at its actual root. GitHub template generation copies it, enables Actions and starts its initial push run. No file editing, token setup or manual workflow trigger is needed for ordinary users. The full PWA verification workflow is restricted to the official source repository, so copied installations do not spend runner time on maintainer CI.

### README in personal copies

A new full GitHub-template copy automatically receives a short root `README.md` linking to the [official current guide](https://github.com/fiukewhfkje/GradeViewer#readme). The updater initializes it on the initial default-branch push after confirming the template relationship, unchanged initial commit and a clean regular file. Existing copies, later runs and owner edits are preserved.

App changes are committed into each copy’s `web/` folder when a new signed release is installed. Root `README.md` and `docs/` are not routinely mirrored from the official repository.

Do not use the old public-repository **Deploy to Cloudflare** import as a promise of automatic updates: its GitHub App lacks the Workflows permission and can omit `.github/workflows`.

## Daily behavior and trust boundary

The workflow schedules `0 0 * * *` with `timezone: America/New_York`. GitHub handles daylight saving time. Runs use the default branch, a concurrency lock and that installation's standard `GITHUB_TOKEN` (`contents: write`, `checks: read`). No maintainer Cloudflare credential, shared proxy or personal quota is involved.

Before changing source, the installed updater verifies GitHub keyless provenance for the exact `fiukewhfkje/GradeViewer/.github/workflows/pwa.yml` identity, release tag, source commit and hosted runner. It then validates archive/file SHA-256 hashes, schema, package version and safe paths. Secrets, local settings and credential namespace/migration history are preserved. Writes are staged, and an interrupted application restores original files before any push.

The installed workflow is a stable permission boundary. Ordinary releases update their verified runtime scripts without editing workflow YAML. A release requiring a different launcher protocol fails closed and needs a reviewed repair. Rolling back preserves the newer verifier/launcher.

An unchanged installation records a check receipt at most every 28 days to avoid idle-repository schedule expiry without rebuilding daily. Actual Cloudflare failed check runs trigger up to three later source-push retries. Missing/unknown checks are never invented as failures.

The app compares its running version with deployed installation metadata and official stable release metadata from its own Worker (cached 15 minutes per isolate via GitHub’s latest-release `manifest.json` asset). Static-only service-worker updates cache before offering activation; reload requires explicit consent in each tab and blocks while forms or pending saves are open. API responses, credentials and grades never enter the app-shell cache.

## Optional immediate updates from Settings

After unlocking GradeViewer, **Settings → Check for updates** can request a run of your copy’s `gradeviewer-update.yml` workflow when a newer official release is available. To enable this, create a fine-grained GitHub personal access token for **only your `gradeviewer` repository** with **Actions: Read and write**. Add it to your Cloudflare Worker’s **Settings → Variables and Secrets** as a secret named `GITHUB_UPDATE_TOKEN`. If the deploy did not detect your repository, set `GITHUB_UPDATE_REPO` to `OWNER/REPOSITORY` there. With no branch detected, GradeViewer uses your repository’s default branch. Set `GITHUB_UPDATE_BRANCH` if you need to specify a branch explicitly. [GitHub workflow dispatch permissions](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event).

With the token configured, Settings shows **Updating…** while GitHub Actions runs and **Deploying…** while Cloudflare Builds deploys. Settings checks progress every 15 seconds for up to four minutes after you request an update, pausing checks when the app is hidden or offline. The update can finish after that window. Settings shows **Update ready** once the new app is cached, then you can choose **Update now**. A personal copy with repository metadata and no dispatch configuration shows a direct link to its GitHub workflow.

The workflow verifies official release provenance and SHA-256 hashes before updating the copy. Your nightly midnight Eastern updates require no extra setup.

## Immediate development updates

The maintainer's main-branch Cloudflare connection deploys a normal source push immediately. Publishing a release does not make ordinary copies check before midnight.

To update a chosen copy immediately, from `web/`:

```sh
npm run update:copy -- OWNER/REPOSITORY
```

For a specific release or rollback:

```sh
npm run update:copy -- OWNER/REPOSITORY --version 0.2.9
```

A rollback changes app source, not the existing URL, vault, secret or browser database. Releases with in-app password changes declare a `passwordSchema`; the updater blocks rollback to builds that ignore the new verifier.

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
