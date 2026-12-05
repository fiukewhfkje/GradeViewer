import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import {
  buildReceipt,
  cloudflareBuildReceipt,
  deployFields,
  setupError,
} from "./deploy.mjs";
import { readPrebuilt, restorePrebuilt } from "./prebuilt.mjs";

function run(script, ...args) {
  const result = spawnSync(process.execPath, [script, ...args], {
    stdio: "inherit",
  });
  if (result.error)
    console.error("GradeViewer build could not start " + script);
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const separateBuildCommand = process.argv.includes("--cloudflare");
const buildId =
  process.env.WORKERS_CI === "1" && process.env.WORKERS_CI_BUILD_UUID;
run("scripts/deploy.mjs", "--check-config");
if (buildId) {
  const previousBuild = await readFile(buildReceipt, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  await rm(buildReceipt, { force: true });
  if (
    previousBuild === cloudflareBuildReceipt(buildId) ||
    (separateBuildCommand && previousBuild === buildId)
  ) {
    console.error(
      setupError(`Cloudflare ran the build command twice. ${deployFields}`)
        .message,
    );
    process.exit(1);
  }
}
const bundle = process.argv.includes("--source")
  ? undefined
  : await readPrebuilt();
const restored =
  bundle &&
  (await restorePrebuilt(bundle).then(
    () => true,
    () => false,
  ));
if (restored) {
  console.log(
    "Using prebuilt GradeViewer app assets from the verified release.",
  );
} else {
  run("node_modules/typescript/bin/tsc", "--noEmit");
  run("node_modules/vite/bin/vite.js", "build");
}
run("scripts/service-worker.mjs");
if (buildId) {
  await mkdir(".wrangler", { recursive: true });
  await writeFile(
    buildReceipt,
    separateBuildCommand ? cloudflareBuildReceipt(buildId) : buildId,
  );
  console.log(
    "GradeViewer compiled. Next, Cloudflare must run npm run deploy. If the log ends here, fix Deploy command in Settings → Build.",
  );
}
