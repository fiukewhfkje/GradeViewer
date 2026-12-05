import { spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { readPrebuilt, restorePrebuilt } from "./prebuilt.mjs";

function run(script, ...args) {
  const result = spawnSync(process.execPath, [script, ...args], { stdio: "inherit" });
  if (result.error) console.error("GradeViewer build could not start " + script);
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const buildId = process.env.WORKERS_CI === "1" && process.env.WORKERS_CI_BUILD_UUID;
if (buildId) await rm(".wrangler/gradeviewer-build-id", { force: true });
run("scripts/deploy.mjs", "--check-config");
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
  await writeFile(".wrangler/gradeviewer-build-id", buildId);
  console.log("GradeViewer compiled. If the log ends here, set Deploy command to npm run build && npm run deploy.");
}
