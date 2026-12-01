import {
  readFile,
  writeFile,
  mkdir,
  rename,
  lstat,
  unlink,
  rm,
  chmod,
  open,
  link,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { currentDeployment } from "./deployment-status.mjs";
import {
  verifyArchive,
  parseJsonc,
  encodedArchiveLimit,
  safeReleasePath,
  sha256,
} from "./release-lib.mjs";
import { verifyProvenance } from "./verify-provenance.mjs";
import { configureCopyReadme } from "./configure-copy-readme.mjs";
import {
  upstream,
  officialRelease,
  compareVersions,
  releaseVersion,
} from "../src/release.ts";

export async function download(url, max = encodedArchiveLimit) {
  const parsed = new URL(url);
  if (
    parsed.protocol !== "https:" ||
    !["api.github.com", "github.com"].includes(parsed.hostname)
  )
    throw new Error("Invalid download origin.");
  const response = await fetch(url, {
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok || !response.body)
    throw new Error(
      "Release download failed. Retry later; the deployed app is unchanged.",
    );
  const chunks = [],
    reader = response.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) throw new Error("Release is too large.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks);
}
export function mergeConfiguration(current, next) {
  const merged = { ...next, ...current };
  for (const key of [
    "$schema",
    "main",
    "compatibility_date",
    "compatibility_flags",
  ])
    if (next[key] !== undefined) merged[key] = next[key];
  if (next.assets) {
    merged.assets = { ...next.assets, ...current.assets };
    for (const key of [
      "directory",
      "binding",
      "run_worker_first",
      "not_found_handling",
    ])
      if (next.assets[key] !== undefined) merged.assets[key] = next.assets[key];
  }

  merged.migrations = [...(current.migrations ?? [])];
  for (const migration of next.migrations ?? []) {
    const existing = merged.migrations.find((m) => m.tag === migration.tag);
    if (existing && !isDeepStrictEqual(existing, migration))
      throw new Error(
        "Migration history conflict. Manual review is required; storage is unchanged.",
      );
    if (!existing) merged.migrations.push(migration);
  }
  const bindings = [...(current.durable_objects?.bindings ?? [])];
  for (const binding of next.durable_objects?.bindings ?? []) {
    const existing = bindings.find((b) => b.name === binding.name);
    if (existing && existing.class_name !== binding.class_name)
      throw new Error("Credential namespace change requires manual review.");
    if (!existing) bindings.push(binding);
  }
  merged.durable_objects = {
    ...next.durable_objects,
    ...current.durable_objects,
    bindings,
  };
  return merged;
}
const transactionName = ".gradeviewer-update-txn";
const receiptName = ".gradeviewer-update.json";
const lockName = ".gradeviewer-update.lock";
const kernel = new Set([
  "scripts/update.mjs",
  "scripts/push-update.mjs",
  "scripts/release-lib.mjs",
  "scripts/verify-provenance.mjs",
  "scripts/updater-workflow.mjs",
  "scripts/deployment-status.mjs",
  "scripts/configure-copy-readme.mjs",
  "src/release.ts",
]);
const missing = (error) => {
  if (error.code !== "ENOENT") throw error;
};
const validTarget = (path) =>
  safeReleasePath(path) && !path.startsWith(".github/");
const prunable = (path) =>
  validTarget(path) && path !== "wrangler.jsonc" && !kernel.has(path);

async function checkoutFile(cwd, path, optional = false) {
  const target = join(cwd, path);
  for (let parent = dirname(target); parent !== cwd; parent = dirname(parent)) {
    const entry = await lstat(parent).catch(missing);
    if (entry && !entry.isDirectory()) {
      if (optional) return;
      throw new Error("Unsafe checkout path.");
    }
  }
  const entry = await lstat(target).catch(missing);
  if (!entry) return;
  if (!entry.isFile()) {
    if (optional) return;
    throw new Error("Unsafe checkout file.");
  }
  return { bytes: await readFile(target), mode: entry.mode & 0o7777 };
}

async function writeStaged(path, bytes, mode) {
  await writeFile(path, bytes);
  if (mode !== undefined) await chmod(path, mode);
}

async function staleLock(path) {
  const file = await checkoutFile(dirname(path), basename(path)).catch(missing);
  if (!file) return false;
  const concurrent = new Error(
    "Another GradeViewer update is running in this checkout.",
  );
  let pid;
  try {
    pid = JSON.parse(file.bytes)?.pid;
  } catch {}
  if (!Number.isInteger(pid) || pid <= 0 || pid > 2_147_483_647) return true;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code === "ESRCH") return true;
  }
  throw concurrent;
}

async function withCheckoutLock(path, run) {
  const candidate = path + "." + randomUUID();
  const lock = await open(
    candidate,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    0o600,
  );
  try {
    try {
      await lock.writeFile(
        JSON.stringify({ pid: process.pid, createdAt: Date.now() }),
      );
    } finally {
      await lock.close();
    }
    for (;;) {
      try {
        await link(candidate, path);
        break;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        if (await staleLock(path))
          await withCheckoutLock(path + ".reap", async () => {
            if (await staleLock(path)) await unlink(path);
          });
      }
    }
    try {
      await unlink(candidate);
      return await run();
    } finally {
      await unlink(path);
    }
  } finally {
    await unlink(candidate).catch(missing);
  }
}

export function withUpdateLock(cwd, run) {
  return withCheckoutLock(join(resolve(cwd), lockName), run);
}

export async function recoverTransaction(cwd) {
  const directory = join(cwd, transactionName);
  const entry = await lstat(directory).catch(missing);
  if (!entry) return;
  if (!entry.isDirectory()) throw new Error("Unsafe update transaction path.");
  const journalPath = join(directory, "journal.json");
  const journal = await checkoutFile(directory, "journal.json");
  if (journal) {
    try {
      const { files, receiptHash } = JSON.parse(journal.bytes);
      if (
        !Array.isArray(files) ||
        !files.every(
          (file) =>
            validTarget(file?.path) &&
            typeof file.backup === "boolean" &&
            (file.hash === undefined ||
              (!file.backup && /^[a-f0-9]{64}$/.test(file.hash))),
        ) ||
        !/^[a-f0-9]{64}$/.test(receiptHash)
      )
        throw new Error("Invalid update journal.");
      if (await checkoutFile(directory, "receipt")) {
        for (let i = files.length - 1; i >= 0; i--) {
          const { path, backup, hash } = files[i];
          const target = join(cwd, path);
          const current = await checkoutFile(cwd, path);
          if (backup) {
            const saved = await checkoutFile(directory, "backup-" + i);
            if (!saved) throw new Error("An update backup is missing.");
            if (
              current?.mode === saved.mode &&
              current.bytes.equals(saved.bytes)
            )
              continue;
            const restoration = join(directory, "restore");
            await writeStaged(restoration, saved.bytes, saved.mode);
            await mkdir(dirname(target), { recursive: true });
            await rename(restoration, target);
          } else if (
            current &&
            !(await checkoutFile(directory, "incoming-" + i)) &&
            (!hash || sha256(current.bytes) === hash)
          )
            await unlink(target);
        }
      } else {
        const receipt = await checkoutFile(cwd, receiptName);
        if (!receipt || sha256(receipt.bytes) !== receiptHash)
          throw new Error("An update receipt is missing or damaged.");
      }
      await unlink(journalPath);
    } catch (cause) {
      throw new Error(
        `GradeViewer update recovery failed. Backups are retained in ${directory}.`,
        { cause },
      );
    }
  }
  await rm(directory, { recursive: true });
}

async function readReceipt(cwd) {
  const file = await checkoutFile(cwd, receiptName);
  return file && JSON.parse(file.bytes);
}

export async function applyRelease(
  manifestBytes,
  archiveBytes,
  { cwd = process.cwd(), rollback = false, move = rename } = {},
) {
  cwd = resolve(cwd);
  return withUpdateLock(cwd, async () => {
    await recoverTransaction(cwd);
    const receipt = await readReceipt(cwd);
    const { manifest } = await applyArchive(manifestBytes, archiveBytes, {
      cwd,
      rollback,
      move,
      receipt,
      channel: receipt?.channel ?? "stable",
      now: new Date(),
    });
    return manifest;
  });
}

async function applyArchive(
  manifestBytes,
  archiveBytes,
  { cwd, rollback, move = rename, receipt, channel, now },
) {
  const { archive, manifest } = verifyArchive(manifestBytes, archiveBytes);
  if (manifest.updaterProtocol !== undefined && manifest.updaterProtocol !== 1)
    throw new Error(
      "This release needs a newer updater launcher. Review the installation setup before updating.",
    );
  const pkgFile = archive.files.find((f) => f.path === "package.json");
  const nextPackage = JSON.parse(Buffer.from(pkgFile.content, "base64"));
  if (nextPackage.version !== manifest.version)
    throw new Error("Release package version mismatch.");
  const currentPackage = JSON.parse(
    (await checkoutFile(cwd, "package.json")).bytes,
  );
  if ((nextPackage.passwordSchema ?? 0) < (currentPackage.passwordSchema ?? 0))
    throw new Error("This release cannot honor the current app password.");
  const currentConfig = parseJsonc(
    (await checkoutFile(cwd, "wrangler.jsonc")).bytes.toString(),
  );
  const changes = [];
  const managedFiles = Object.create(null);
  const incoming = new Set(archive.files.map((file) => file.path));
  for (const file of archive.files) {
    if (
      !validTarget(file.path) ||
      ((rollback || !manifest.updaterProtocol) && kernel.has(file.path))
    )
      continue;
    const original = await checkoutFile(cwd, file.path);
    let content = Buffer.from(file.content, "base64");
    if (file.path === "wrangler.jsonc")
      content = Buffer.from(
        JSON.stringify(
          mergeConfiguration(currentConfig, parseJsonc(content.toString())),
          null,
          2,
        ) + "\n",
      );
    if (prunable(file.path)) managedFiles[file.path] = file.sha256;
    changes.push({ path: file.path, content, original });
  }
  for (const [path, hash] of Object.entries(receipt?.managedFiles ?? {})) {
    if (!prunable(path) || incoming.has(path) || !/^[a-f0-9]{64}$/.test(hash))
      continue;
    const original = await checkoutFile(cwd, path, true);
    if (original && sha256(original.bytes) === hash)
      changes.push({ path, original });
  }
  const packageIndex = changes.findIndex(
    (change) => change.path === "package.json",
  );
  const [packageChange] = changes.splice(packageIndex, 1);
  changes.push(packageChange);
  const directory = join(cwd, transactionName);
  const nextReceipt = serializeReceipt({
    schema: 1,
    channel,
    version: manifest.version,
    checkedAt: now.toISOString(),
    deploymentRetries: 0,
    managedFiles,
  });
  const receiptFile = await checkoutFile(cwd, receiptName);
  await mkdir(directory, { mode: 0o700 });
  try {
    for (let i = 0; i < changes.length; i++) {
      const { original, content } = changes[i];
      if (original)
        await writeStaged(
          join(directory, "backup-" + i),
          original.bytes,
          original.mode,
        );
      if (content)
        await writeStaged(
          join(directory, "incoming-" + i),
          content,
          original?.mode,
        );
    }
    await writeStaged(
      join(directory, "receipt"),
      nextReceipt,
      receiptFile?.mode,
    );
    await writeFile(
      join(directory, "journal"),
      JSON.stringify({
        files: changes.map(({ path, original, content }) => ({
          path,
          backup: !!original,
          ...(!original && content ? { hash: sha256(content) } : {}),
        })),
        receiptHash: sha256(nextReceipt),
      }),
    );
    await rename(join(directory, "journal"), join(directory, "journal.json"));
    for (let i = 0; i < changes.length; i++) {
      const { path, content } = changes[i];
      const target = join(cwd, path);
      if (content) {
        await mkdir(dirname(target), { recursive: true });
        await move(join(directory, "incoming-" + i), target);
      } else await unlink(target);
    }
    await rename(join(directory, "receipt"), join(cwd, receiptName));
  } catch (error) {
    await recoverTransaction(cwd);
    throw error;
  }
  await unlink(join(directory, "journal.json"));
  await rm(directory, { recursive: true });
  return { manifest, archive };
}
const serializeReceipt = (receipt) => JSON.stringify(receipt, null, 2) + "\n";

export async function update(requested, options = {}) {
  const cwd = resolve(options.cwd ?? process.cwd());
  return withUpdateLock(cwd, () =>
    updateCheckout(requested, { ...options, cwd }),
  );
}

async function updateCheckout(
  requested,
  {
    get = download,
    verify = verifyProvenance,
    now = new Date(),
    cwd,
    channel: requestedChannel = process.env.REQUESTED_CHANNEL,
    deployment = currentDeployment,
    force = false,
  },
) {
  await recoverTransaction(cwd);
  if (requested) requested = requested.replace(/^v/, "");
  if (requested && !releaseVersion.test(requested))
    throw new Error("Choose an official GradeViewer version.");
  const receipt = await readReceipt(cwd);
  const channel = requestedChannel || receipt?.channel || "stable";
  if (!["stable", "preview"].includes(channel))
    throw new Error("Choose stable or preview.");
  const local = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
  let prefetchedManifest,
    version = requested;
  if (!requested && channel === "preview") {
    const metadata = JSON.parse(
      await get(
        `https://api.github.com/repos/${upstream}/releases?per_page=100`,
        1000000,
      ),
    );
    if (!Array.isArray(metadata))
      throw new Error("Invalid official release response.");
    const release = metadata
      .filter((r) => {
        try {
          officialRelease(r, channel);
          return true;
        } catch {
          return false;
        }
      })
      .sort((a, b) =>
        compareVersions(b.tag_name.slice(1), a.tag_name.slice(1)),
      )[0];
    version = officialRelease(release, channel).version;
  } else if (!requested) {
    prefetchedManifest = await get(
      `https://github.com/${upstream}/releases/latest/download/manifest.json`,
      20000,
    );
    version = JSON.parse(prefetchedManifest).version;
  }
  if (
    !releaseVersion.test(version) ||
    (channel === "stable" && version.includes("-"))
  )
    throw new Error("Expected an official release from the selected channel.");
  const comparison = compareVersions(version, local.version);
  const build = !requested && comparison === 0 ? deployment(cwd) : "unknown";
  const retry = build === "failed" && (receipt?.deploymentRetries ?? 0) < 3;
  let applied = false;
  let launcher;
  if (force || requested || comparison > 0) {
    const asset = (name) => {
      const expected = `https://github.com/${upstream}/releases/download/v${version}/${name}`;
      return expected;
    };
    const manifest =
      prefetchedManifest ?? (await get(asset("manifest.json"), 20000));
    const provenance = await get(asset("provenance.json"), 200000);
    await verify(manifest, provenance, version);
    const archive = await get(asset("gradeviewer-source.json"));
    if (JSON.parse(manifest).version !== version)
      throw new Error("Release version mismatch.");
    const verified = await applyArchive(manifest, archive, {
      cwd,
      rollback: comparison < 0,
      receipt,
      channel,
      now,
    });
    const file = verified.archive.files.find(
      (file) => file.path === ".github/workflows/gradeviewer-update.yml",
    );
    if (file) launcher = Buffer.from(file.content, "base64");
    applied = true;
  }

  if (
    !applied &&
    (retry ||
      receipt?.channel !== channel ||
      !receipt?.checkedAt ||
      now.getTime() - Date.parse(receipt.checkedAt) >= 28 * 86400000)
  ) {
    const directory = join(cwd, transactionName);
    const stagedReceipt = join(directory, "receipt");
    const previous = await checkoutFile(cwd, receiptName);
    await mkdir(directory, { mode: 0o700 });
    try {
      await writeStaged(
        stagedReceipt,
        serializeReceipt({
          schema: 1,
          channel,
          version: local.version,
          checkedAt: now.toISOString(),
          deploymentRetries: (receipt?.deploymentRetries ?? 0) + Number(retry),
          managedFiles: receipt?.managedFiles,
        }),
        previous?.mode,
      );
      await rename(stagedReceipt, join(cwd, receiptName));
    } finally {
      await rm(directory, { recursive: true });
    }
  }
  console.log(
    applied
      ? `Verified GradeViewer ${version}; push this commit for Cloudflare Builds.`
      : `GradeViewer ${local.version} has no newer ${channel} release.`,
  );
  if (retry)
    console.log(
      "The previous Cloudflare build failed; the next push requests a deployment retry.",
    );
  else if (build === "failed")
    throw new Error(
      "Cloudflare deployment failed repeatedly. Review its build error before retrying; the prior deployment and data are retained.",
    );
  return { applied, version, channel, launcher };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await update(process.argv[2]);
  await configureCopyReadme();
}
