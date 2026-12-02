import { afterEach, expect, it, vi } from "vitest";
import {
  mkdtemp,
  writeFile,
  readFile,
  mkdir,
  rm,
  symlink,
  rename,
  stat,
  chmod,
  readdir,
} from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
// @ts-expect-error
import * as updater from "../scripts/update.mjs";
const { applyRelease, update, mergeConfiguration, download } = updater;
// @ts-expect-error
import { pushUpdate } from "../scripts/push-update.mjs";
// @ts-expect-error
import { encodedArchiveLimit, sha256 } from "../scripts/release-lib.mjs";
// @ts-expect-error
import { workflow } from "../scripts/updater-workflow.mjs";
// @ts-expect-error
import { installationInfo } from "../scripts/installation.mjs";
// @ts-expect-error
import { cloudflareBuildStatus } from "../scripts/deployment-status.mjs";
// @ts-expect-error
import { releaseArguments } from "../scripts/publish-release.mjs";
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});
const config = {
  name: "independent-worker",
  account_id: "synthetic-account",
  vars: { PERSONAL: "keep" },
  env: { test: { vars: { CUSTOM: "keep" } } },
  durable_objects: {
    bindings: [
      {
        name: "VAULT",
        class_name: "CredentialVault",
        script_name: "existing-vault",
      },
    ],
  },
  migrations: [{ tag: "v1", new_sqlite_classes: ["CredentialVault"] }],
};
async function checkout() {
  const cwd = await mkdtemp(join(tmpdir(), "gradeviewer-updater-test-"));
  directories.push(cwd);
  await mkdir(join(cwd, "scripts"));
  await writeFile(
    join(cwd, "package.json"),
    JSON.stringify({ version: "0.1.3" }),
  );
  await writeFile(join(cwd, "wrangler.jsonc"), JSON.stringify(config));
  await writeFile(
    join(cwd, ".dev.vars"),
    "APP_PASSWORD=synthetic-private-value",
  );
  await writeFile(join(cwd, "scripts/update.mjs"), "existing trusted verifier");
  return cwd;
}
function release(
  extra: Record<string, string> = {},
  version = "0.1.4",
  protocol: number | undefined = 1,
) {
  const values = {
    "package.json": JSON.stringify({ version }),
    "package-lock.json": JSON.stringify({ version }),
    "wrangler.jsonc": JSON.stringify({
      ...config,
      name: "upstream-default",
      vars: {},
      account_id: "upstream-account",
    }),
    "worker/index.ts": "synthetic release code",
    "src/App.tsx": "synthetic app",
    "scripts/update.mjs": "new verified updater",
    ...extra,
  };
  const archive = Buffer.from(
    JSON.stringify({
      version,
      files: Object.entries(values).map(([path, value]) => {
        const bytes = Buffer.from(value);
        return {
          path,
          content: bytes.toString("base64"),
          sha256: sha256(bytes),
        };
      }),
    }),
  );
  const manifest = Buffer.from(
    JSON.stringify({
      schema: 2,
      verification: "github-attestation",
      version,
      sourceCommit: "a".repeat(40),
      localSchema: 1,
      updaterProtocol: protocol,
      archive: "gradeviewer-source.json",
      archiveSha256: sha256(archive),
    }),
  );
  return { archive, manifest };
}
it("rejects a downgrade to a release that ignores changed app passwords", async () => {
  const cwd = await checkout();
  await writeFile(
    join(cwd, "package.json"),
    JSON.stringify({ version: "0.2.2", passwordSchema: 1 }),
  );
  const previous = release({}, "0.2.1");
  await expect(
    applyRelease(previous.manifest, previous.archive, {
      cwd,
      rollback: true,
    }),
  ).rejects.toThrow("This release cannot honor the current app password.");
});
it("places the exact canonical workflow at both full-repository and isolated-template roots", async () => {
  const paths = [".github/workflows/gradeviewer-update.yml"];
  if (
    (await readFile("../AGENTS.md", "utf8").catch(() => "")).includes(
      "GradeViewer development",
    )
  )
    paths.push("../.github/workflows/gradeviewer-update.yml");
  for (const path of paths) expect(await readFile(path, "utf8")).toBe(workflow);
  expect(workflow).toContain(
    "cron: '0 0 * * *'\n      timezone: America/New_York",
  );
  expect(workflow).toContain("workflow_dispatch:");
  expect(workflow).toContain("contents: write");
});
it("detects a Cloudflare-style copy with workflows omitted instead of claiming automatic setup succeeded", async () => {
  const cwd = await checkout();
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "ignore" });
  git("init", "--initial-branch=main");
  git(
    "remote",
    "add",
    "origin",
    "https://github.com/synthetic-owner/personal-copy.git",
  );
  expect(await installationInfo(cwd, {})).toMatchObject({
    repository: "synthetic-owner/personal-copy",
    automation: "missing",
  });
  await mkdir(join(cwd, ".github/workflows"), { recursive: true });
  await writeFile(
    join(cwd, ".github/workflows/gradeviewer-update.yml"),
    workflow,
  );
  expect(await installationInfo(cwd, {})).toMatchObject({
    automation: "installed",
  });
});
it("preserves Worker identity, personal configuration, encrypted-vault binding, secrets and installed workflow", async () => {
  const cwd = await checkout();
  await mkdir(join(cwd, ".github/workflows"), { recursive: true });
  await writeFile(
    join(cwd, ".github/workflows/gradeviewer-update.yml"),
    workflow,
  );
  const r = release({
    ".github/workflows/gradeviewer-update.yml": "changed permissions",
  });
  await applyRelease(r.manifest, r.archive, { cwd });
  expect(
    JSON.parse(await readFile(join(cwd, "wrangler.jsonc"), "utf8")),
  ).toMatchObject(config);
  expect(await readFile(join(cwd, ".dev.vars"), "utf8")).toBe(
    "APP_PASSWORD=synthetic-private-value",
  );
  expect(
    await readFile(
      join(cwd, ".github/workflows/gradeviewer-update.yml"),
      "utf8",
    ),
  ).toBe(workflow);
  expect(await readFile(join(cwd, "scripts/update.mjs"), "utf8")).toBe(
    "new verified updater",
  );
});
it("keeps the installed verifier through rollback and legacy releases", async () => {
  for (const [rollback, protocol] of [
    [true, 1],
    [false, undefined],
  ] as const) {
    const cwd = await checkout(),
      r = release({}, "0.1.2", protocol);

    const manifest = JSON.parse(r.manifest.toString());
    if (protocol === undefined) delete manifest.updaterProtocol;
    await applyRelease(Buffer.from(JSON.stringify(manifest)), r.archive, {
      cwd,
      rollback,
    });
    expect(await readFile(join(cwd, "scripts/update.mjs"), "utf8")).toBe(
      "existing trusted verifier",
    );
  }
});
it("rejects tampering, unsupported launchers, secret paths and symlink parents before changing files", async () => {
  for (const kind of ["tamper", "protocol", "secret", "symlink"]) {
    const cwd = await checkout();
    const r = release(
      kind === "secret" ? { "src/.env.production": "forbidden" } : {},
      "0.1.4",
      kind === "protocol" ? 2 : 1,
    );
    if (kind === "symlink") await symlink(tmpdir(), join(cwd, "worker"));
    await expect(
      applyRelease(
        r.manifest,
        kind === "tamper" ? Buffer.from("tampered") : r.archive,
        { cwd },
      ),
    ).rejects.toThrow();
    expect(
      JSON.parse(await readFile(join(cwd, "package.json"), "utf8")).version,
    ).toBe("0.1.3");
  }
});
it("restores originals when a checkout write fails midway", async () => {
  const cwd = await checkout(),
    r = release();
  let writes = 0;
  await expect(
    applyRelease(r.manifest, r.archive, {
      cwd,
      move: async (from: string, to: string) => {
        if (++writes === 2) throw new Error("synthetic disk failure");
        await rename(from, to);
      },
    }),
  ).rejects.toThrow("disk failure");
  expect(
    JSON.parse(await readFile(join(cwd, "package.json"), "utf8")).version,
  ).toBe("0.1.3");
});
async function interruptRelease(
  cwd: string,
  r: ReturnType<typeof release>,
  stopAt = "package.json",
  beforeMove = false,
) {
  await writeFile(join(cwd, "fixture-manifest.json"), r.manifest);
  await writeFile(join(cwd, "fixture-source.json"), r.archive);
  const updaterURL = pathToFileURL(resolve("scripts/update.mjs")).href;
  const crashed = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { applyRelease } from ${JSON.stringify(updaterURL)};
    import { readFile, rename } from "node:fs/promises";
    import { join } from "node:path";
    await applyRelease(
      await readFile("fixture-manifest.json"), await readFile("fixture-source.json"), {
        move: async (from, to) => {
          if (${beforeMove} && to === join(process.cwd(), ${JSON.stringify(stopAt)})) process.exit(73);
          await rename(from, to);
          if (!${beforeMove} && to === join(process.cwd(), ${JSON.stringify(stopAt)})) process.exit(73);
        },
      },
    );
  `,
    ],
    { cwd, encoding: "utf8" },
  );
  expect(crashed.status, crashed.stderr).toBe(73);
  expect(
    JSON.parse(await readFile(join(cwd, ".gradeviewer-update.lock"), "utf8")),
  ).toEqual({
    pid: crashed.pid,
    createdAt: expect.any(Number),
  });
  expect(
    JSON.parse(await readFile(join(cwd, "package.json"), "utf8")).version,
  ).toBe(stopAt === "package.json" && !beforeMove ? "0.1.4" : "0.1.3");
  await expect(
    readFile(join(cwd, ".gradeviewer-update.json")),
  ).rejects.toMatchObject({ code: "ENOENT" });
}
it("recovers a process interruption before comparing versions even if package.json already moved", async () => {
  const cwd = await checkout();
  const r = release({ "public/new.txt": "synthetic new file" });
  const packagePath = join(cwd, "package.json");
  await chmod(packagePath, 0o640);
  await interruptRelease(cwd, r);
  const result = await update(undefined, {
    cwd,
    get: async (url: string) => {
      if (url.endsWith("manifest.json")) {
        expect(JSON.parse(await readFile(packagePath, "utf8")).version).toBe(
          "0.1.3",
        );
        await expect(
          readFile(join(cwd, "public/new.txt")),
        ).rejects.toMatchObject({ code: "ENOENT" });
        return r.manifest;
      }
      return url.endsWith("provenance.json") ? Buffer.from("{}") : r.archive;
    },
    verify: async () => {},
  });
  expect(result.applied).toBe(true);
  expect((await stat(packagePath)).mode & 0o777).toBe(0o640);
  expect(
    JSON.parse(await readFile(join(cwd, ".gradeviewer-update.json"), "utf8")),
  ).toMatchObject({ version: "0.1.4" });
  await expect(
    stat(join(cwd, ".gradeviewer-update-txn")),
  ).rejects.toMatchObject({ code: "ENOENT" });
  await expect(
    stat(join(cwd, ".gradeviewer-update.lock")),
  ).rejects.toMatchObject({ code: "ENOENT" });
});
it("excludes a second updater before it can recover the active journal", async () => {
  const cwd = await checkout();
  const r = release();
  const directory = join(cwd, ".gradeviewer-update-txn");
  const lockPath = join(cwd, ".gradeviewer-update.lock");
  let pause!: () => void, resume!: () => void;
  const swapping = new Promise<void>((resolve) => {
    pause = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const first = applyRelease(r.manifest, r.archive, {
    cwd,
    move: async (from: string, to: string) => {
      pause();
      await hold;
      await rename(from, to);
    },
  });
  try {
    await swapping;
    const journal = await readFile(join(directory, "journal.json"));
    const lock = await readFile(lockPath, "utf8");
    expect(JSON.parse(lock)).toEqual({
      pid: process.pid,
      createdAt: expect.any(Number),
    });
    const get = vi.fn();
    const git = vi.fn();
    await expect(update(undefined, { cwd, get })).rejects.toThrow(
      "Another GradeViewer update",
    );
    await expect(applyRelease(r.manifest, r.archive, { cwd })).rejects.toThrow(
      "Another GradeViewer update",
    );
    await expect(pushUpdate({ cwd, git })).rejects.toThrow(
      "Another GradeViewer update is running in this checkout.",
    );
    expect(get).not.toHaveBeenCalled();
    expect(git).not.toHaveBeenCalled();
    expect(await readFile(join(directory, "journal.json"))).toEqual(journal);
    expect(await readFile(lockPath, "utf8")).toBe(lock);
  } finally {
    resume();
    await first;
  }
  await expect(stat(lockPath)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
});

it("recovers an interrupted release before staging and pushing the checkout", async () => {
  const cwd = await checkout();
  await interruptRelease(cwd, release());
  const git = vi.fn((command: string, ...args: string[]) => {
    if (command === "add" || command === "push") {
      expect(JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).version)
        .toBe("0.1.3");
      expect(readFileSync(join(cwd, "scripts/update.mjs"), "utf8"))
        .toBe("existing trusted verifier");
    }
    return command === "diff" && !args.includes("--") ? "owner-file.txt" : "";
  });
  await pushUpdate({ cwd, git });
  expect(git).toHaveBeenCalledWith(
    "add",
    "--",
    ".",
    ":(exclude).gradeviewer-update-txn",
    ":(exclude).gradeviewer-stage-*",
    ":(exclude).gradeviewer-update.lock*",
  );
  expect(git).toHaveBeenLastCalledWith("push", "origin", "HEAD");
  await expect(stat(join(cwd, ".gradeviewer-update-txn"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("keeps an owner-created file when recovery interrupts before moving that incoming file", async () => {
  const cwd = await checkout();
  await interruptRelease(
    cwd,
    release({ "public/owner-note.txt": "incoming-release-note" }),
    "public/owner-note.txt",
    true,
  );
  await mkdir(join(cwd, "public"), { recursive: true });
  await writeFile(join(cwd, "public/owner-note.txt"), "owner-custom-note");
  const git = vi.fn(() => "");
  await pushUpdate({ cwd, git });
  expect(await readFile(join(cwd, "public/owner-note.txt"), "utf8")).toBe(
    "owner-custom-note",
  );
  await expect(stat(join(cwd, ".gradeviewer-update-txn"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("retains a lock when its owner cannot be signaled", async () => {
  const cwd = await checkout();
  const r = release();
  const lockPath = join(cwd, ".gradeviewer-update.lock");
  const lock = JSON.stringify({ pid: process.pid, createdAt: 0 });
  await writeFile(lockPath, lock);
  const signal = vi.spyOn(process, "kill").mockImplementationOnce(() => {
    throw Object.assign(new Error("synthetic permission failure"), {
      code: "EPERM",
    });
  });
  try {
    await expect(applyRelease(r.manifest, r.archive, { cwd })).rejects.toThrow(
      "Another GradeViewer update",
    );
    expect(signal).toHaveBeenCalledWith(process.pid, 0);
    expect(await readFile(lockPath, "utf8")).toBe(lock);
  } finally {
    signal.mockRestore();
  }
});

it("reclaims a lock with an invalid owner PID", async () => {
  const cwd = await checkout();
  const r = release();
  const lockPath = join(cwd, ".gradeviewer-update.lock");
  await writeFile(lockPath, JSON.stringify({ pid: 0, createdAt: 0 }));
  await expect(
    applyRelease(r.manifest, r.archive, { cwd }),
  ).resolves.toMatchObject({
    version: "0.1.4",
  });
  expect(
    (await readdir(cwd)).filter((path) =>
      path.startsWith(".gradeviewer-update.lock"),
    ),
  ).toEqual([]);
});

it("retains original bytes and the journal when rollback itself fails", async () => {
  const cwd = await checkout();
  const r = release();
  await expect(
    applyRelease(r.manifest, r.archive, {
      cwd,
      move: async (from: string, to: string) => {
        if (to === join(cwd, "wrangler.jsonc")) {
          await rm(to);
          await mkdir(to);
          throw new Error("synthetic write failure");
        }
        await rename(from, to);
      },
    }),
  ).rejects.toThrow(/recovery failed.*Backups are retained/);
  const transaction = join(cwd, ".gradeviewer-update-txn");
  expect(await readdir(transaction)).toContain("journal.json");
  expect(await readFile(join(transaction, "backup-1"), "utf8")).toBe(
    JSON.stringify(config),
  );
});
it.each([false, true])(
  "prunes an unchanged retired file and preserves owner edits (edited: %s)",
  async (edited) => {
    const cwd = await checkout();
    const path = "scripts/retired.mjs";
    const contents = "previous release contents";
    const previous = release({ [path]: contents });
    await applyRelease(previous.manifest, previous.archive, { cwd });
    expect(
      JSON.parse(await readFile(join(cwd, ".gradeviewer-update.json"), "utf8"))
        .managedFiles[path],
    ).toBe(sha256(contents));
    if (edited) await writeFile(join(cwd, path), "owner revision");
    const next = release({}, "0.1.5");
    await applyRelease(next.manifest, next.archive, { cwd });
    if (edited)
      expect(await readFile(join(cwd, path), "utf8")).toBe("owner revision");
    else
      await expect(stat(join(cwd, path))).rejects.toMatchObject({
        code: "ENOENT",
      });
  },
);
it("keeps files outside the new release when upgrading a legacy receipt", async () => {
  const cwd = await checkout();
  const r = release();
  await writeFile(join(cwd, "scripts/legacy.mjs"), "previous release contents");
  const receiptPath = join(cwd, ".gradeviewer-update.json");
  await writeFile(
    receiptPath,
    '{"schema":1,"channel":"stable","version":"0.1.3"}',
  );
  await applyRelease(r.manifest, r.archive, { cwd });
  expect(await readFile(join(cwd, "scripts/legacy.mjs"), "utf8")).toBe(
    "previous release contents",
  );
  expect(JSON.parse(await readFile(receiptPath, "utf8"))).toMatchObject({
    version: "0.1.4",
    managedFiles: { "package.json": expect.any(String) },
  });
});
it("does not mutate the checkout or fetch source until provenance has been verified", async () => {
  const cwd = await checkout(),
    r = release();
  let sourceReads = 0;
  await expect(
    update(undefined, {
      cwd,
      get: async (url: string) => {
        expect(url.startsWith("https://api.github.com/")).toBe(false);
        if (url.endsWith("manifest.json")) return r.manifest;
        if (url.endsWith("provenance.json")) return Buffer.from("{}");
        sourceReads++;
        return r.archive;
      },
      verify: async () => {
        throw new Error("signature rejected");
      },
    }),
  ).rejects.toThrow("signature rejected");
  expect(sourceReads).toBe(0);
  expect(
    JSON.parse(await readFile(join(cwd, "package.json"), "utf8")).version,
  ).toBe("0.1.3");
});
it("commits a monthly keepalive without rebuilding every unchanged day", async () => {
  const cwd = await checkout();
  const options = {
    cwd,
    get: async () => release({}, "0.1.3").manifest,
  };
  await update(undefined, {
    ...options,
    now: new Date("2026-10-01T04:00:00Z"),
  });
  const first = await readFile(join(cwd, ".gradeviewer-update.json"), "utf8");
  await update(undefined, {
    ...options,
    now: new Date("2026-10-02T04:00:00Z"),
  });
  expect(await readFile(join(cwd, ".gradeviewer-update.json"), "utf8")).toBe(
    first,
  );
  await update(undefined, {
    ...options,
    now: new Date("2026-10-29T04:00:00Z"),
  });
  expect(
    await readFile(join(cwd, ".gradeviewer-update.json"), "utf8"),
  ).not.toBe(first);
});
it("refuses a conflicting credential namespace or migration history", () => {
  expect(() =>
    mergeConfiguration(config, {
      migrations: [{ tag: "v1", deleted_classes: ["CredentialVault"] }],
    }),
  ).toThrow("Migration history conflict");
  expect(() =>
    mergeConfiguration(config, {
      durable_objects: {
        bindings: [{ name: "VAULT", class_name: "OtherVault" }],
      },
    }),
  ).toThrow("namespace");
});
it("preserves compatible asset settings while applying the release routing", () => {
  const assets = {
    directory: "./old",
    binding: "OLD",
    run_worker_first: true,
    not_found_handling: "404-page",
    html_handling: "drop-trailing-slash",
  };
  const routing = {
    directory: "./dist",
    binding: "ASSETS",
    run_worker_first: ["/api/*"],
    not_found_handling: "single-page-application",
  };
  expect(
    mergeConfiguration(
      { ...config, assets },
      { assets: { ...routing, html_handling: "auto-trailing-slash" } },
    ).assets,
  ).toEqual({ ...routing, html_handling: assets.html_handling });
});
it("downloads and applies a verified archive larger than the decoded byte limit", async () => {
  const cwd = await checkout();
  const padding = "x".repeat(5_800_000);
  const r = release({ "public/synthetic.txt": padding });
  expect(r.archive.byteLength).toBeGreaterThan(6_000_000);
  vi.stubGlobal(
    "fetch",
    async (url: string) =>
      new Response(
        Uint8Array.from(
          url.endsWith("manifest.json")
            ? r.manifest
            : url.endsWith("provenance.json")
              ? Buffer.from("{}")
              : r.archive,
        ),
      ),
  );
  try {
    await update(undefined, { cwd, verify: async () => {} });
  } finally {
    vi.unstubAllGlobals();
  }
  expect((await readFile(join(cwd, "public/synthetic.txt"))).byteLength).toBe(
    padding.length,
  );
  vi.stubGlobal(
    "fetch",
    async () => new Response(new Uint8Array(encodedArchiveLimit + 1)),
  );
  try {
    await expect(
      download("https://github.com/fixture/oversized"),
    ).rejects.toThrow("Release is too large");
  } finally {
    vi.unstubAllGlobals();
  }
});
it("can repair a missing launcher even when the app is already on the latest version", async () => {
  const cwd = await checkout(),
    r = release(
      { ".github/workflows/gradeviewer-update.yml": workflow },
      "0.1.3",
    );
  const result = await update(undefined, {
    cwd,
    force: true,
    verify: async () => {},
    get: async (url: string) =>
      url.endsWith("manifest.json")
        ? r.manifest
        : url.endsWith("provenance.json")
          ? Buffer.from("{}")
          : r.archive,
  });
  expect(result.applied).toBe(true);
  expect(result.launcher.toString()).toBe(workflow);
});
it("defaults a repair to latest without treating the caller's repository argument as a version", async () => {
  const cwd = await checkout(),
    r = release();
  const original = process.argv;
  process.argv = ["node", "repair-copy.mjs", "owner/installation"];
  try {
    const result = await update(undefined, {
      cwd,
      force: true,
      verify: async () => {},
      get: async (url: string) => {
        if (url.endsWith("manifest.json")) {
          expect(url).toContain("releases/latest/download/");
          return r.manifest;
        }
        return url.endsWith("provenance.json") ? Buffer.from("{}") : r.archive;
      },
    });
    expect(result.applied).toBe(true);
    expect(result.version).toBe("0.1.4");
  } finally {
    process.argv = original;
  }
});
it("uses only actual Cloudflare checks and bounds deployment retries", async () => {
  expect(
    cloudflareBuildStatus({
      check_runs: [
        {
          app: { slug: "github-actions" },
          status: "completed",
          conclusion: "failure",
        },
      ],
    }),
  ).toBe("unknown");
  expect(
    cloudflareBuildStatus({
      check_runs: [
        {
          app: { slug: "cloudflare-workers-and-pages" },
          status: "completed",
          conclusion: "failure",
        },
      ],
    }),
  ).toBe("failed");
  const cwd = await checkout();
  const options = {
    cwd,
    get: async () => release({}, "0.1.3").manifest,
    deployment: () => "failed",
  };
  for (let i = 1; i <= 3; i++) {
    await update(undefined, options);
    expect(
      JSON.parse(await readFile(join(cwd, ".gradeviewer-update.json"), "utf8"))
        .deploymentRetries,
    ).toBe(i);
  }
  await expect(update(undefined, options)).rejects.toThrow("failed repeatedly");
});
it("publishes previews only as explicit prereleases and protects the stable latest channel", () => {
  const env = {
    GITHUB_REPOSITORY: "fiukewhfkje/GradeViewer",
    GITHUB_REF_TYPE: "tag",
    GITHUB_REF_NAME: "v0.1.4-rc.1",
  };
  expect(releaseArguments("0.1.4-rc.1", env)).toEqual(
    expect.arrayContaining(["--prerelease", "--latest=false"]),
  );
  expect(
    releaseArguments("0.1.4", { ...env, GITHUB_REF_NAME: "v0.1.4" }),
  ).toContain("--latest");
  expect(() => releaseArguments("0.1.4", env)).toThrow();
});
