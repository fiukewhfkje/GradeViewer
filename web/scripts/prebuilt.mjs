import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { parseJsonc, sha256 } from "./release-lib.mjs";

export const prebuiltPath = "scripts/gradeviewer-prebuilt.json.gz";
export const repositoryMarker = "GRADEVIEWER_PREBUILT_REPOSITORY";
export const branchMarker = "GRADEVIEWER_PREBUILT_BRANCH";

function run(script, args = []) {
  execFileSync(process.execPath, [resolve(script), ...args], {
    stdio: "inherit",
  });
}

async function filesIn(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) files.push(...(await filesIn(path)));
    else if (entry.isFile()) files.push(path);
    else throw new Error("Build input must be a regular file.");
  }
  return files;
}

async function sourceDigest() {
  const paths = (
    await Promise.all(["src", "worker", "public"].map(filesIn))
  ).flat();
  paths.push(
    "index.html",
    "package.json",
    "package-lock.json",
    "vite.config.ts",
    "tsconfig.json",
    "scripts/build.mjs",
    "scripts/service-worker.mjs",
    "scripts/prebuilt.mjs",
  );
  return sha256(
    JSON.stringify(
      await Promise.all(
        paths.sort().map(async (path) => [path, sha256(await readFile(path))]),
      ),
    ),
  );
}

const readConfig = async () =>
  parseJsonc(await readFile("wrangler.jsonc", "utf8"));
function workerBuildConfig(config) {
  const {
    name,
    routes,
    route,
    workers_dev,
    preview_urls,
    vars,
    secrets,
    durable_objects,
    migrations,
    browser,
    observability,
    send_metrics,
    ...build
  } = config;
  const {
    directory,
    binding,
    run_worker_first,
    not_found_handling,
    ...assetRules
  } = build.assets ?? {};
  return Object.fromEntries(
    Object.entries({ ...build, assets: assetRules }).sort(([a], [b]) =>
      a.localeCompare(b),
    ),
  );
}

export async function createPrebuilt() {
  run("scripts/build.mjs", ["--source"]);
  const directory = await mkdtemp(join(tmpdir(), "gradeviewer-prebuild-"));
  try {
    run("node_modules/wrangler/bin/wrangler.js", [
      "deploy",
      "--dry-run",
      "--outdir",
      directory,
      "--define",
      `__GRADEVIEWER_REPO__:${JSON.stringify(repositoryMarker)}`,
      "--define",
      `__GRADEVIEWER_BRANCH__:${JSON.stringify(branchMarker)}`,
    ]);
    const worker = (
      await readFile(join(directory, "index.js"), "utf8")
    ).replace(/\n\/\/# sourceMappingURL=.*\n?$/, "\n");
    if (!worker.includes(repositoryMarker) || !worker.includes(branchMarker))
      throw new Error("Missing repository bindings in the prebuilt Worker.");
    const entries = (await filesIn("dist")).filter(
      (path) => !["dist/installation.json", "dist/sw.js"].includes(path),
    );
    const assets = Object.fromEntries(
      await Promise.all(
        entries.map(async (path) => [
          path.slice(5),
          (await readFile(path)).toString("base64"),
        ]),
      ),
    );
    const data = JSON.stringify({
      source: await sourceDigest(),
      config: workerBuildConfig(await readConfig()),
      worker,
      assets,
    });
    for (const name of [
      "APP_PASSWORD",
      "APP_PASSWORD_RESET",
      "CLOUDFLARE_API_TOKEN",
      "GITHUB_UPDATE_TOKEN",
      "GRADEVIEWER_ROLLOUT_APP_KEY",
      "SCHOOLOGY_API_KEY",
      "SCHOOLOGY_API_SECRET",
      "CARMEN_DIAGNOSTICS_KEY",
    ]) {
      const value = process.env[name];
      if (
        value?.length >= 8 &&
        (data.includes(value) ||
          Object.values(assets).some((asset) =>
            Buffer.from(asset, "base64").includes(value),
          ))
      )
        throw new Error(
          "Sensitive runtime material found in the prebuilt release.",
        );
    }
    return gzipSync(data);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function readPrebuilt() {
  try {
    const receipt = JSON.parse(
      await readFile(".gradeviewer-update.json", "utf8"),
    );
    const bytes = await readFile(prebuiltPath);
    if (receipt.managedFiles?.[prebuiltPath] !== sha256(bytes)) return;
    const bundle = JSON.parse(
      gunzipSync(bytes, { maxOutputLength: 6_000_000 }),
    );
    if (bundle.source !== (await sourceDigest())) return;
    return bundle;
  } catch {
    return undefined;
  }
}

export async function restorePrebuilt(bundle) {
  const paths = Object.keys(bundle.assets);
  if (
    !paths.includes("index.html") ||
    paths.some(
      (path) =>
        !/^(?:_headers|index\.html|manifest\.webmanifest|favicon\.svg|icon-(?:192|512)\.png|apple-touch-icon\.png|assets\/[\w.-]+\.(?:js|css))$/.test(
          path,
        ),
    )
  )
    throw new Error("Invalid prebuilt app assets.");
  await rm("dist", { recursive: true, force: true });
  await mkdir("dist/assets", { recursive: true });
  for (const path of paths)
    await writeFile(
      join("dist", path),
      Buffer.from(bundle.assets[path], "base64"),
    );
}

export async function prepareWorker(bundle, repository, branch) {
  if (
    JSON.stringify(bundle.config) !==
    JSON.stringify(workerBuildConfig(await readConfig()))
  )
    return;
  if (
    typeof bundle.worker !== "string" ||
    !bundle.worker.includes(JSON.stringify(repositoryMarker)) ||
    !bundle.worker.includes(JSON.stringify(branchMarker))
  )
    return;
  const source = bundle.worker
    .replaceAll(
      JSON.stringify(repositoryMarker),
      repository ? JSON.stringify(repository) : "void 0",
    )
    .replaceAll(
      JSON.stringify(branchMarker),
      branch && /^[\w./-]+$/.test(branch) ? JSON.stringify(branch) : "void 0",
    );
  const directory = await mkdtemp(join(tmpdir(), "gradeviewer-worker-"));
  const entry = join(directory, "index.mjs");
  try {
    await writeFile(entry, source, { mode: 0o600 });
    return entry;
  } catch (error) {
    await rm(dirname(entry), { recursive: true, force: true });
    throw error;
  }
}
