import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installationInfo } from "./installation.mjs";
const wrangler = fileURLToPath(
  new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url),
);
function buildPassword(environment) {
  const password = environment.APP_PASSWORD;
  if (password && password.length < 12)
    throw new Error(
      "APP_PASSWORD must be at least 12 characters. For a new GitHub-verified install, remove APP_PASSWORD from Cloudflare’s build variables and set your password in GradeViewer after deployment.",
    );
  return password;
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
        : reject(new Error("Cloudflare deployment failed. See the Wrangler error above.")),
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
  const childEnv = { ...environment };
  delete childEnv.APP_PASSWORD;
  delete childEnv.GITHUB_UPDATE_TOKEN;
  const { repository, branch } = await installationInfo(undefined, environment);
  const command = ["deploy", ...args];
  if (repository) {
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
  if (!password) return run(command, childEnv);

  const directory = await mkdtemp(join(tmpdir(), "gradeviewer-deploy-"));
  try {
    const secretsFile = join(directory, "secrets.json");
    await writeFile(secretsFile, JSON.stringify({ APP_PASSWORD: password }), {
      mode: 0o600,
      flag: "wx",
    });
    await run([...command, "--secrets-file", secretsFile], childEnv);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length === 3 && process.argv[2] === "--check-config")
      buildPassword(process.env);
    else await deploy(process.env, invoke, process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
