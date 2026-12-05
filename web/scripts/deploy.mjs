import { spawn } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installationInfo } from "./installation.mjs";
import { prepareWorker, readPrebuilt } from "./prebuilt.mjs";
import { parseJsonc } from "./release-lib.mjs";
const wrangler = fileURLToPath(
  new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url),
);
const buildSettings = "https://github.com/fiukewhfkje/GradeViewer#fix-a-failed-build";
const deployFields = "Settings → Build: leave Build command blank, set Deploy command to npm run build && npm run deploy, and set Path to web.";
const wrongBuildVariables = [
  [
    /^APP[_-]?PAS{1,3}(?:WORD|WROD)(?:[_-]RESET)?$/i,
    "Clear the password variable from Settings → Build → Build variables and secrets. Leave Variable name and Variable value blank. Choose your password in GradeViewer after deployment.",
  ],
  [
    /^SCHOOLOGY[_-]/i,
    "Remove the Schoology variables from Build variables and secrets. Connect Schoology inside GradeViewer after deployment.",
  ],
  [
    /^(?:GITHUB_UPDATE_(?:TOKEN|REPO|BRANCH)|CARMEN_DIAGNOSTICS_KEY)$/i,
    "Remove the optional GitHub update or diagnostics variables from Build variables and secrets. If you use them, configure them in the Worker's runtime Variables and Secrets.",
  ],
];
function setupError(message) {
  return new Error(`GradeViewer setup stopped before upload.\n${message}\nBuild settings and recovery: ${buildSettings}`);
}
async function buildConfiguration(environment) {
  const cloudflareBuild = environment.WORKERS_CI === "1";
  if (cloudflareBuild) {
    const variables = Object.keys(environment).filter((name) => name !== "APP_PASSWORD");
    const corrections = wrongBuildVariables
      .filter(([matches]) => variables.some((name) => matches.test(name)))
      .map(([, correction]) => correction);
    if (corrections.length) throw setupError(corrections.join("\n"));
    if (!environment.WORKERS_CI_BUILD_UUID)
      throw setupError("Cloudflare's build ID is missing. Remove any override for WORKERS_CI_BUILD_UUID from Build variables and secrets and retry the build.");

    const config = await readFile("wrangler.jsonc", "utf8")
      .then(parseJsonc).catch(() => undefined);
    if (!config || config.main !== "worker/index.ts")
      throw setupError(`GradeViewer's Worker entry point is missing. ${deployFields} If you edited web/wrangler.jsonc, restore its main field to worker/index.ts.`);
    const assets = config.assets;
    const workerFirst = assets?.run_worker_first;
    if (assets?.directory !== "./dist" || assets.binding !== "ASSETS" ||
      assets.not_found_handling !== "single-page-application" ||
      (workerFirst !== true &&
        !(Array.isArray(workerFirst) && workerFirst.includes("/api/*") &&
          workerFirst.includes("/assets/*"))))
      throw setupError("The app's static asset settings are invalid. Restore the assets section in web/wrangler.jsonc from your GradeViewer copy and retry.");
    const bindings = config.durable_objects?.bindings;
    if (!Array.isArray(bindings) || !bindings.some((binding) =>
        binding?.name === "VAULT" && binding.class_name === "CredentialVault",
      ))
      throw setupError("The VAULT binding is missing or invalid. Restore the VAULT binding in web/wrangler.jsonc from your GradeViewer copy and retry.");
    if (!/^gradeviewer(?:-[a-z\d]+)*$/.test(environment.WRANGLER_CI_OVERRIDE_NAME ?? config.name ?? ""))
      throw setupError("The Worker name doesn't match a GradeViewer address. Set Project name to gradeviewer when creating the Worker. If you added WRANGLER_CI_OVERRIDE_NAME under Build variables and secrets, remove it.");
  }
  const installation = await installationInfo(undefined, environment);
  if (cloudflareBuild && !installation.repository)
    throw setupError(
      "GitHub repository could not be detected. In Cloudflare Settings → Build, connect your private GradeViewer GitHub repository and set Path to web.",
    );
  return installation;
}
function invoke(args, env, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [wrangler, ...args], {
      env,
      stdio: ["pipe", "inherit", "inherit"],
    });
    child.on("error", () =>
      reject(new Error("Unable to start the Cloudflare deployment tool.")),
    );
    child.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`GradeViewer deployment failed. Read the first Wrangler or Cloudflare error above.\nBuild settings and recovery: ${buildSettings}`)),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}
export async function deploy(
  environment = process.env,
  run = invoke,
  args = [],
) {
  const { repository, branch } = await buildConfiguration(environment);
  // Hosted builds inherit any existing Worker secret. They never set it from build variables.
  const password = environment.WORKERS_CI === "1" ? undefined : environment.APP_PASSWORD;
  if (password && password.length < 12)
    throw setupError("A legacy local APP_PASSWORD must have at least 12 characters. Fresh Cloudflare installations choose their password in GradeViewer.");
  const childEnv = { ...environment };
  delete childEnv.APP_PASSWORD;
  delete childEnv.GITHUB_UPDATE_TOKEN;
  if (environment.WORKERS_CI === "1") {
    if (args.length &&
      !(args[0] === "--dry-run" && (args.length === 1 ||
        (args.length === 3 && args[1] === "--outdir" && !args[2].startsWith("-")))))
      throw setupError(`Extra options can change the Cloudflare Worker being deployed. ${deployFields}`);
    const { version } = JSON.parse(await readFile("package.json", "utf8"));
    const installation = await readFile("dist/installation.json", "utf8")
      .then(JSON.parse).catch(() => undefined);
    const buildId = environment.WORKERS_CI_BUILD_UUID;
    const builtInThisRun = buildId ===
      await readFile(".wrangler/gradeviewer-build-id", "utf8").catch(() => undefined);
    if (installation?.version !== version || !builtInThisRun)
      throw setupError(
        `The app files were not built in this Cloudflare build. ${deployFields}`,
      );
    childEnv.GRADEVIEWER_DEPLOY_CHECKED = "1";
  }
  const prebuilt = !args.length && await readPrebuilt();
  const entry = prebuilt && await prepareWorker(prebuilt, repository, branch);
  const command = entry
    ? ["deploy", entry, "--config", resolve("wrangler.jsonc"), "--no-bundle"]
    : ["deploy", ...args, ...(environment.WORKERS_CI === "1"
      ? ["--config", resolve("wrangler.jsonc")]
      : [])];
  if (entry) console.log("Using the verified prebuilt GradeViewer Worker.");
  if (!entry && repository) {
    command.push(
      "--define",
      `__GRADEVIEWER_REPO__:${JSON.stringify(repository)}`,
    );
    if (branch && /^[\w./-]+$/.test(branch))
      command.push(
        "--define",
        `__GRADEVIEWER_BRANCH__:${JSON.stringify(branch)}`,
      );
  }
  let directory;
  try {
    if (!password) return await run(command, childEnv);
    directory = await mkdtemp(join(tmpdir(), "gradeviewer-deploy-"));
    const secretsFile = join(directory, "secrets.json");
    await writeFile(secretsFile, JSON.stringify({ APP_PASSWORD: password }), {
      mode: 0o600,
      flag: "wx",
    });
    await run([...command, "--secrets-file", secretsFile], childEnv);
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
    if (entry) await rm(dirname(entry), { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length === 3 && process.argv[2] === "--check-config") {
      if (process.env.WORKERS_CI === "1")
        await buildConfiguration(process.env);
    } else if (process.argv.length === 3 && process.argv[2] === "--check-wrangler") {
      if (process.env.WORKERS_CI === "1" && process.env.GRADEVIEWER_DEPLOY_CHECKED !== "1")
        throw setupError(
          `Cloudflare ran Wrangler directly. ${deployFields}`,
        );
    } else await deploy(process.env, invoke, process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
