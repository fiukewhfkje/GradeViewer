import { execFileSync } from "node:child_process";
import { readPrebuilt, restorePrebuilt } from "./prebuilt.mjs";

const run = (script, ...args) =>
  execFileSync(process.execPath, [script, ...args], { stdio: "inherit" });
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
