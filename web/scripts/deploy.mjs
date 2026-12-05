import { spawn } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installationInfo } from "./installation.mjs";
import { prepareWorker, readPrebuilt } from "./prebuilt.mjs";
const wrangler = fileURLToPath(
  new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url),
);
const buildSettings = "https://github.com/fiukewhfkje/GradeViewer#fill-in-the-build-form";
function setupError(message) {
  return new Error(`GradeViewer setup: ${message}\nBuild settings and recovery: ${buildSettings}`);
}
function buildPassword(environment) {
  const password = environment.APP_PASSWORD;
  if (password && password.length < 12)
    throw setupError(
      "APP_PASSWORD is too short. It must have at least 12 characters. For a fresh Worker, remove it from Settings → Build → Build variables and secrets. For an existing Worker, restore its original value.",
    );
  return password;
}
async function buildConfiguration(environment) {
  const installation = await installationInfo(undefined, environment);
  if (environment.WORKERS_CI === "1" && !installation.repository)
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
        : reject(setupError("Cloudflare deployment failed. Use the first error above and the recovery table to correct the build settings.")),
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
  const password = buildPassword(environment);
  const { repository, branch } = await buildConfiguration(environment);
  const childEnv = { ...environment };
  delete childEnv.APP_PASSWORD;
  delete childEnv.GITHUB_UPDATE_TOKEN;
  if (environment.WORKERS_CI === "1") {
    const { version } = JSON.parse(await readFile("package.json", "utf8"));
    const installation = await readFile("dist/installation.json", "utf8")
      .then(JSON.parse).catch(() => undefined);
    const buildId = environment.WORKERS_CI_BUILD_UUID;
    const builtInThisRun = !buildId ||
      buildId === await readFile(".wrangler/gradeviewer-build-id", "utf8").catch(() => undefined);
    if (installation?.version !== version || !builtInThisRun)
      throw setupError(
        "The app build is missing or stale. In Cloudflare Settings → Build, leave Build command blank and set Deploy command to npm run build && npm run deploy.",
      );
    childEnv.GRADEVIEWER_DEPLOY_CHECKED = "1";
  }
  const prebuilt = !args.length && await readPrebuilt();
  const entry = prebuilt && await prepareWorker(prebuilt, repository, branch);
  const command = entry
    ? ["deploy", entry, "--config", resolve("wrangler.jsonc"), "--no-bundle"]
    : ["deploy", ...args];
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
      buildPassword(process.env);
      if (process.env.WORKERS_CI === "1")
        await buildConfiguration(process.env);
    } else if (process.argv.length === 3 && process.argv[2] === "--check-wrangler") {
      if (process.env.WORKERS_CI === "1" && process.env.GRADEVIEWER_DEPLOY_CHECKED !== "1")
        throw setupError(
          "Cloudflare ran Wrangler directly. In Settings → Build, leave Build command blank and set Deploy command to npm run build && npm run deploy.",
        );
    } else await deploy(process.env, invoke, process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
