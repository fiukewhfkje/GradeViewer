import { describe, it, expect, vi } from "vitest";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import worker, { type Env } from "../worker/index";
// @ts-expect-error
import { deploy } from "../scripts/deploy.mjs";
const { installationInfo } = vi.hoisted(() => ({
  installationInfo: vi.fn<
    () => Promise<{ repository?: string; branch?: string }>
  >(async () => ({})),
}));
vi.mock("../scripts/installation.mjs", () => ({ installationInfo }));
const password = "synthetic-owner-password-at-least-20";
it("sets matching cache policies for Worker and direct static assets", async () => {
  const expected = {
    "/": "no-cache",
    "/index.html": "no-cache",
    "/sw.js": "no-cache",
    "/installation.json": "no-store",
    "/assets/app-hash.js": "public, max-age=31536000, immutable",
  };
  const headers = await readFile("public/_headers", "utf8");
  const env: Env = {
    APP_PASSWORD: password,
    VAULT: {} as Env["VAULT"],
    ASSETS: { fetch: async () => new Response("synthetic static file") },
  };
  for (const [path, policy] of Object.entries(expected)) {
    expect(headers).toContain(
      `${path.startsWith("/assets/") ? "/assets/*" : path}\n  Cache-Control: ${policy}`,
    );
    const response = await worker.fetch(
      new Request("https://app.test" + path),
      env,
    );
    expect(response.headers.get("Cache-Control")).toBe(policy);
  }
  for (const file of ["wrangler.jsonc", "wrangler.test.jsonc"]) {
    const source = await readFile(file, "utf8");
    expect(
      ts.parseConfigFileTextToJson(file, source).config.assets.run_worker_first,
    ).toContain("/assets/*");
  }
});
it.each([
  { status: 200, type: "Text/HTML; charset=utf-8", result: 404 },
  { status: 200, type: "application/xhtml+xml; charset=utf-8", result: 404 },
  { status: 204, result: 404 },
  { status: 302, result: 404 },
  { status: 304, type: "text/html", result: 404 },
  { status: 304, type: "application/xhtml+xml", result: 404 },
  { status: 304, probe: 200, probeType: "text/html", result: 404 },
  { status: 304, probe: 200, probeType: "application/xhtml+xml", result: 404 },
  { status: 304, probe: 204, result: 404 },
  { status: 304, probe: 404, result: 404 },
  { status: 304, probe: 200, probeType: "text/javascript", result: 304 },
  { status: 304, type: "text/javascript", result: 304 },
  { status: 404, result: 404 },
  { status: 503, result: 404 },
])("handles asset status $status and type $type with probe $probe $probeType", async ({
  status, type, probe, probeType, result,
}) => {
  const request = new Request("https://app.test/assets/stale.js", {
    headers: { "If-None-Match": '"synthetic-etag"' },
  });
  const methods: string[] = [];
  let canceled = false;
  const response = await worker.fetch(request, {
    APP_PASSWORD: password,
    VAULT: {} as Env["VAULT"],
    ASSETS: {
      fetch: async (incoming) => {
        methods.push(incoming.method);
        if (incoming.method === "HEAD") {
          expect(incoming.url).toBe(request.url);
          expect(incoming.headers.has("If-None-Match")).toBe(false);
          return new Response(
            probe === 204
              ? null
              : new ReadableStream({ cancel: () => { canceled = true; } }),
            {
              status: probe,
              headers: probeType ? { "Content-Type": probeType } : {},
            },
          );
        }
        expect(incoming).toBe(request);
        return new Response(status === 200 ? "<html>Synthetic shell</html>" : null, {
          status,
          headers: {
            ...(type && { "Content-Type": type }),
            "Cache-Control": "public, max-age=31536000, immutable",
          },
        });
      },
    },
  });
  expect(methods).toEqual(probe ? ["GET", "HEAD"] : ["GET"]);
  expect(canceled).toBe(!!probe && probe !== 204);
  expect(response.status).toBe(result);
  expect(response.headers.get("Cache-Control")).toBe(
    result === 304 ? "public, max-age=31536000, immutable" : "no-store",
  );
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  if (result === 404 && status !== 404) {
    expect(response.headers.get("Content-Type")).toBe("text/plain");
    expect(await response.text()).toBe("Not found");
  }
});

async function buildServiceWorker(
  cwd: string,
  additional: Record<string, string> = {},
) {
  await mkdir(join(cwd, "dist/assets"), { recursive: true });
  for (const [path, content] of Object.entries({
    "package.json": '{"version":"0.2.9"}',
    "dist/index.html": "<head></head>",
    "dist/manifest.webmanifest": "{}",
    "dist/favicon.svg": "",
    "dist/icon-192.png": "",
    "dist/icon-512.png": "",
    "dist/apple-touch-icon.png": "",
    ...additional,
  }))
    await writeFile(join(cwd, path), content);
  execFileSync(process.execPath, [resolve("scripts/service-worker.mjs")], {
    cwd,
  });
  return readFile(join(cwd, "dist/sw.js"), "utf8");
}

it("keeps a detected private repository and branch out of public installation metadata", async () => {
  const cwd = await mkdtemp(
    join(tmpdir(), "gradeviewer-private-installation-"),
  );
  try {
    execFileSync("git", ["init", "-q", "-b", "private-branch"], { cwd });
    execFileSync(
      "git",
      [
        "remote",
        "add",
        "origin",
        "https://github.com/synthetic-owner/private-copy.git",
      ],
      { cwd },
    );
    await buildServiceWorker(cwd);
    expect(
      JSON.parse(await readFile(join(cwd, "dist/installation.json"), "utf8")),
    ).toEqual({
      version: "0.2.9",
      automation: "missing",
      channel: "stable",
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it("rejects release source files containing the optional GitHub update token", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "gradeviewer-package-private-"));
  const token = "synthetic-package-dispatch-token";
  try {
    for (const dir of [
      "src",
      "worker",
      "public",
      "scripts",
      "tests",
      ".github",
    ])
      await mkdir(join(cwd, dir));
    for (const path of [
      "README.md",
      "package-lock.json",
      "tsconfig.json",
      "vite.config.ts",
      "vitest.config.ts",
      "wrangler.jsonc",
      "wrangler.test.jsonc",
      "index.html",
      ".gitignore",
      ".dev.vars.example",
      "src/App.tsx",
      "worker/index.ts",
      "scripts/update.mjs",
    ])
      await writeFile(join(cwd, path), "");
    await writeFile(join(cwd, "package.json"), '{"version":"0.2.10"}');
    await writeFile(join(cwd, "worker/index.ts"), token);
    execFileSync("git", ["init", "-q"], { cwd });
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Synthetic Fixture",
        "-c",
        "user.email=fixture@example.test",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "--allow-empty",
        "-qm",
        "Packaging fixture",
      ],
      { cwd },
    );
    const result = spawnSync(
      process.execPath,
      [resolve("scripts/package-release.mjs")],
      {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_REF_TYPE: "branch",
          GITHUB_UPDATE_TOKEN: token,
        },
      },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "Sensitive runtime material found in release source.",
    );
    expect(result.stderr + result.stdout).not.toContain(token);
    await expect(stat(join(cwd, "release"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it("validates the shell build and all asset media types before writing the service worker cache", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "gradeviewer-sw-install-"));
  try {
    const script = await buildServiceWorker(cwd, {
      "dist/assets/app.js": "",
      "dist/assets/chunk.mjs": "",
      "dist/assets/style.css": "",
    });
    const types: Record<string, string> = {
      js: "text/javascript; charset=utf-8",
      mjs: "application/javascript",
      css: "text/css",
      svg: "image/svg+xml",
      png: "image/png",
      webmanifest: "application/manifest+json",
    };
    const html = await readFile(join(cwd, "dist/index.html"), "utf8");
    const put = new Map<string, Response>();
    let badPath = "",
      custom: Response | undefined;
    let activations = 0;
    let install: (event: { waitUntil(work: Promise<void>): void }) => void;
    runInNewContext(script, {
      self: {
        skipWaiting: async () => {
          expect(put.size).toBe(9);
          activations++;
        },
        addEventListener: (name: string, listener: typeof install) => {
          if (name === "install") install = listener;
        },
      },
      caches: {
        open: async () => ({
          put: async (path: string, response: Response) => {
            put.set(path, response);
          },
        }),
      },
      fetch: async (path: string, options: RequestInit) => {
        expect(options.cache).toBe("reload");
        if (path === badPath) return custom;
        return path === "/"
          ? new Response(html)
          : new Response("synthetic asset", {
              headers: { "Content-Type": types[path.split(".").pop()!] },
            });
      },
    });
    const run = () =>
      new Promise<void>((resolve, reject) =>
        install({
          waitUntil: (work) => {
            void work.then(resolve, reject);
          },
        }),
      );
    for (const [path, response] of [
      ["/", new Response("<head></head>")],
      [
        "/assets/app.js",
        new Response("<html>stale</html>", {
          headers: { "Content-Type": "text/html" },
        }),
      ],
      [
        "/assets/chunk.mjs",
        new Response(null, {
          status: 404,
          headers: { "Content-Type": "text/javascript" },
        }),
      ],
      [
        "/assets/style.css",
        new Response(null, { headers: { "Content-Type": "text/plain" } }),
      ],
      [
        "/favicon.svg",
        new Response(null, { headers: { "Content-Type": "image/png" } }),
      ],
      [
        "/icon-192.png",
        new Response(null, { headers: { "Content-Type": "image/svg+xml" } }),
      ],
      [
        "/manifest.webmanifest",
        new Response(null, { headers: { "Content-Type": "text/html" } }),
      ],
    ] as const) {
      badPath = path;
      custom = response;
      await expect(run()).rejects.toThrow("Invalid GradeViewer asset: " + path);
      expect(put.size).toBe(0);
    }
    expect(activations).toBe(0);
    badPath = "";
    await run();
    expect(activations).toBe(1);
    expect(put.size).toBe(9);
    expect(await put.get("/")?.text()).toBe(html);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it.each([
  ["the last unidentified tab closes", false],
  ["every open tab reports the current build", true],
] as const)("retains old hashed assets until %s", async (_, coordinated) => {
  const cwd = await mkdtemp(join(tmpdir(), "gradeviewer-sw-test-"));
  try {
    const script = await buildServiceWorker(cwd);
    const scripts = new Map<string, (event: any) => void>();
    const deleted: string[] = [];
    let tabs = ["first", "second"],
      waiting = false,
      installing = false;
    const build = script.match(/const BUILD='([a-f0-9]+)'/)![1];
    runInNewContext(script, {
      URL,
      self: {
        location: { origin: "https://app.test" },
        clients: {
          matchAll: async () => tabs.map((id) => ({ id })),
          claim: async () => {},
        },
        registration: {
          get waiting() {
            return waiting;
          },
          get installing() {
            return installing;
          },
        },
        addEventListener: (name: string, fn: (event: any) => void) =>
          scripts.set(name, fn),
      },
      caches: {
        open: async () => ({
          match: async (request: string) => request === "/" ? "cached shell" : undefined,
        }),
        match: async (request: Request) =>
          new URL(request.url).pathname === "/assets/old.js" ? "old asset" : undefined,
        keys: async () => ["gradeviewer-obsolete", "unrelated"],
        delete: async (key: string) => deleted.push(key),
      },
      fetch: async () => "network",
    });
    for (const [path, mode, result] of [
      ["/manifest.webmanifest", "cors", "network"],
      ["/assets/old.js", "navigate", "old asset"],
      ["/assets/missing.js", "navigate", "network"],
      ["/", "navigate", "cached shell"],
      ["/grades", "navigate", "cached shell"],
    ]) {
      let response: Promise<string> | undefined;
      scripts.get("fetch")!({
        request: { url: "https://app.test" + path, method: "GET", mode },
        respondWith: (value: Promise<string>) => {
          response = value;
        },
      });
      expect(await response).toBe(result);
    }
    const cleanup = async (
      event: "activate" | "message",
      id = "first",
      build?: string,
    ) => {
      let work: Promise<unknown> | undefined;
      scripts.get(event)!({
        data: { type: "CLEANUP_CACHES", build },
        source: { type: "window", id },
        waitUntil: (value: Promise<unknown>) => {
          work = value;
        },
      });
      await work;
    };
    await cleanup("activate");
    expect(deleted).toEqual([]);
    if (coordinated) {
      await cleanup("message", "first", build);
      await cleanup("message", "second", "old-build");
      expect(deleted).toEqual([]);
      installing = true;
      await cleanup("message", "second", build);
      expect(deleted).toEqual([]);
      installing = false;
    } else {
      tabs = ["first"];
    }
    waiting = true;
    await cleanup("message", "first", coordinated ? build : undefined);
    expect(deleted).toEqual([]);
    waiting = false;
    if (!coordinated) {
      await cleanup("activate");
      expect(deleted).toEqual([]);
      tabs = [];
    }
    await cleanup("message", "first", coordinated ? build : undefined);
    expect(deleted).toEqual(["gradeviewer-obsolete"]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
describe("no-terminal password setup", () => {
  it.each(["APP_PASSWROD", "APP_PASSWORD_RESET", "SCHOOLOGY_API_KEY"])(
    "stops a Cloudflare build before upload when %s is placed in Build variables",
    async (variable) => {
      const run = vi.fn();
      const syntheticValue = "synthetic-value-that-must-not-be-logged";
      const result = await deploy(
        { WORKERS_CI: "1", [variable]: syntheticValue },
        run,
      ).catch((error: Error) => error);
      expect(result).toBeInstanceOf(Error);
      expect(result.message).toMatch(/GradeViewer setup stopped before upload\./);
      expect(result.message).toContain("Build variables and secrets");
      expect(result.message).not.toContain(syntheticValue);
      expect(run).not.toHaveBeenCalled();
    },
  );
  it("allows an existing Cloudflare build without forwarding its password variable", async () => {
    const oldDir = process.cwd();
    const cwd = await mkdtemp(join(tmpdir(), "gradeviewer-hosted-deploy-"));
    try {
      for (const name of [".wrangler", "dist"]) await mkdir(join(cwd, name));
      const buildID = "synthetic-build-id";
      await writeFile(join(cwd, ".wrangler/gradeviewer-build-id"), buildID);
      await writeFile(join(cwd, "package.json"), '{"version":"0.2.15"}');
      await writeFile(join(cwd, "dist/installation.json"), '{"version":"0.2.15"}');
      await writeFile(join(cwd, "wrangler.jsonc"), await readFile("wrangler.jsonc", "utf8"));
      process.chdir(cwd);
      installationInfo.mockResolvedValueOnce({ repository: "synthetic/gradeviewer" });
      const run = vi.fn();
      await deploy({
        WORKERS_CI: "1",
        WORKERS_CI_BUILD_UUID: buildID,
        APP_PASSWORD: password,
        CARMEN_DIAGNOSTICS_KEY: "synthetic-diagnostics-value",
        GITHUB_UPDATE_TOKEN: "synthetic-update-token",
      }, run, ["--dry-run"]);
      expect(run).toHaveBeenCalledOnce();
      const [args, environment] = run.mock.calls[0];
      expect(args).not.toContain("--secrets-file");
      expect(environment).not.toHaveProperty("APP_PASSWORD");
      expect(environment).not.toHaveProperty("CARMEN_DIAGNOSTICS_KEY");
      expect(environment).not.toHaveProperty("GITHUB_UPDATE_TOKEN");
    } finally {
      process.chdir(oldDir);
      await rm(cwd, { recursive: true, force: true });
    }
  });
  it("requires the dedicated Cloudflare build and deploy to share a build ID", async () => {
    const oldDir = process.cwd();
    const cwd = await mkdtemp(join(tmpdir(), "gradeviewer-build-command-"));
    try {
      for (const name of [".wrangler", "dist"]) await mkdir(join(cwd, name));
      await writeFile(join(cwd, ".wrangler/gradeviewer-build-id"), "current-build\nbuild:cloudflare");
      await writeFile(join(cwd, "package.json"), '{"version":"0.2.15"}');
      await writeFile(join(cwd, "dist/installation.json"), '{"version":"0.2.15"}');
      await writeFile(join(cwd, "wrangler.jsonc"), await readFile("wrangler.jsonc", "utf8"));
      process.chdir(cwd);
      const run = vi.fn();
      installationInfo.mockResolvedValueOnce({ repository: "synthetic/gradeviewer" });
      await expect(deploy({ WORKERS_CI: "1", WORKERS_CI_BUILD_UUID: "other-build" }, run)).rejects.toThrow("The app files were not built in this Cloudflare build.");
      expect(run).not.toHaveBeenCalled();
      installationInfo.mockResolvedValueOnce({ repository: "synthetic/gradeviewer" });
      await deploy({ WORKERS_CI: "1", WORKERS_CI_BUILD_UUID: "current-build" }, run, ["--dry-run"]);
      expect(run).toHaveBeenCalledOnce();
    } finally {
      process.chdir(oldDir);
      await rm(cwd, { recursive: true, force: true });
    }
  });
  it("defines the detected repository and branch only for the Worker bundle", async () => {
    const environment = {
      WORKERS_CI_BRANCH: "release/stable",
      GITHUB_UPDATE_TOKEN: "synthetic-build-dispatch-token",
    };
    installationInfo.mockResolvedValueOnce({
      repository: "synthetic-owner/private-copy",
      branch: "release/stable",
    });
    const run = vi.fn();
    await deploy(environment, run, ["--dry-run"]);
    expect(run).toHaveBeenCalledExactlyOnceWith(
      [
        "deploy",
        "--dry-run",
        "--define",
        '__GRADEVIEWER_REPO__:"synthetic-owner/private-copy"',
        "--define",
        '__GRADEVIEWER_BRANCH__:"release/stable"',
      ],
      { WORKERS_CI_BRANCH: "release/stable" },
    );
  });
  it("accepts a 12-character password and rejects 11 before changing deployment", async () => {
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
    };
    await expect(deploy({ APP_PASSWORD: "test-only12" }, run)).rejects.toThrow(
      "at least 12 characters",
    );
    expect(calls).toHaveLength(0);
    await deploy({ APP_PASSWORD: "test-only123" }, run);
    expect(calls).toEqual([["deploy", "--secrets-file", expect.any(String)]]);
  });
  it("uploads code and password together after a rollback without a separate secret edit", async () => {
    let secretsFile = "";
    let count = 0;
    await deploy(
      {
        APP_PASSWORD: password,
        CLOUDFLARE_API_TOKEN: "synthetic-build-token",
      },
      async (args: string[], env: Record<string, string>, input?: string) => {
        count++;

        if (args[0] === "secret")
          throw new Error("Latest version is not deployed");
        expect(args.slice(0, 2)).toEqual(["deploy", "--secrets-file"]);
        expect(JSON.stringify([args, env, input])).not.toContain(password);
        expect(env.CLOUDFLARE_API_TOKEN).toBe("synthetic-build-token");
        secretsFile = args[2];
        expect(JSON.parse(await readFile(secretsFile, "utf8"))).toEqual({
          APP_PASSWORD: password,
        });
        expect((await stat(secretsFile)).mode & 0o777).toBe(0o600);
      },
    );
    expect(count).toBe(1);
    await expect(stat(secretsFile)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
  it("targets the explicitly selected Worker with the same code and password upload", async () => {
    const calls: string[][] = [];
    await deploy(
      { APP_PASSWORD: password },
      async (args: string[]) => {
        calls.push(args);
      },
      ["--name", "gradeviewer-preview"],
    );
    expect(calls).toEqual([
      [
        "deploy",
        "--name",
        "gradeviewer-preview",
        "--secrets-file",
        expect.any(String),
      ],
    ]);
  });
  it("preserves runtime secrets without a build password and removes the temporary file after failure", async () => {
    const calls: string[][] = [];
    await deploy({}, async (args: string[]) => {
      calls.push(args);
    });
    expect(calls).toEqual([["deploy"]]);
    let secretsFile = "";
    await expect(
      deploy({ APP_PASSWORD: password }, async (args: string[]) => {
        secretsFile = args[2];
        throw new Error("synthetic deployment failure");
      }),
    ).rejects.toThrow("synthetic deployment failure");
    await expect(stat(secretsFile)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
