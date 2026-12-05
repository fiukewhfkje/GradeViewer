import { describe, it, expect } from "vitest";
import { generateKeyPairSync } from "node:crypto";
// @ts-expect-error
import { sha256, verifyArchive, parseJsonc } from "../scripts/release-lib.mjs";
// @ts-expect-error
import { rolloutRelease, rolloutTarget } from "../scripts/rollout-release.mjs";
describe("release archive verification", () => {
  function release(path?: string) {
    const files = [
        "package.json",
        "package-lock.json",
        "wrangler.jsonc",
        "worker/index.ts",
        "src/App.tsx",
        "scripts/update.mjs",
        ...(path ? [path] : []),
      ].map((path) => ({
        path,
        content: Buffer.from("{}").toString("base64"),
        sha256: sha256(Buffer.from("{}")),
      })),
      archive = Buffer.from(JSON.stringify({ version: "0.2.9", files })),
      manifest = Buffer.from(
        JSON.stringify({
          schema: 2,
          verification: "github-attestation",
          version: "0.2.9",
          localSchema: 1,
          archive: "gradeviewer-source.json",
          archiveSha256: sha256(archive),
        }),
      );
    return { archive, manifest };
  }
  it("accepts a complete attested release archive", () => {
    const r = release();
    expect(verifyArchive(r.manifest, r.archive).manifest.version).toBe("0.2.9");
  });
  it("rejects altered archives", () => {
    const r = release();
    expect(() => verifyArchive(r.manifest, Buffer.from("tampered"))).toThrow();
  });
  it("rejects unsafe archive paths", () => {
    for (const path of [
      "../escape",
      "/absolute",
      "src/../../escape",
      ".dev.vars",
      ".env.production",
      "node_modules/bad",
      "src/.git/config",
    ]) {
      const r = release(path);
      expect(() => verifyArchive(r.manifest, r.archive)).toThrow();
    }
  });
});

describe("generated JSONC configuration", () => {
  it("accepts comments and trailing commas while preserving URL strings", () => {
    expect(
      parseJsonc(
        '{/* generated */"name":"personal", "vars":{"URL":"https://example.test/a//b",},// keep\n}',
      ),
    ).toEqual({ name: "personal", vars: { URL: "https://example.test/a//b" } });
  });
});

it("starts a stable release rollout only from the successful official tag workflow", () => {
  const repo = { full_name: "fiukewhfkje/GradeViewer" };
  const run = {
    path: ".github/workflows/pwa.yml",
    event: "push",
    conclusion: "success",
    head_branch: "v0.2.12",
    head_sha: "a".repeat(40),
    repository: repo,
    head_repository: repo,
  };
  const target = (overrides = {}) =>
    rolloutTarget("workflow_run", { workflow_run: { ...run, ...overrides } });
  expect(target()).toEqual({ tag: run.head_branch, commit: run.head_sha });
  expect(target({ event: "pull_request" })).toBeUndefined();
  expect(target({ head_branch: "v0.2.12-rc.1" })).toBeUndefined();
  expect(target({ conclusion: "failure" })).toBeUndefined();
  expect(() => rolloutTarget("workflow_dispatch", { inputs: {} })).toThrow();
});

it("dispatches only the installed private copy with a repository-scoped token", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const repository = "synthetic-owner/gradeviewer";
  const route = `/repos/${repository}`;
  const dispatches: unknown[] = [];
  const installation = {
    id: 99,
    app_id: 6064435,
    repository_selection: "selected",
    suspended_at: null,
    account: { type: "User", login: "synthetic-owner" },
  };
  let selection = "all";
  const request = async (
    path: string,
    token?: string,
    options?: { body?: unknown },
  ) => {
    if (path.endsWith("/releases/latest"))
      return {
        tag_name: "v0.2.12",
        draft: false,
        prerelease: false,
        assets: [
          "manifest.json",
          "provenance.json",
          "gradeviewer-source.json",
        ].map((name) => ({ name, state: "uploaded" })),
      };
    if (path === route + "/installation")
      return { ...installation, repository_selection: selection };
    if (path === "/app/installations?per_page=100&page=1")
      return [
        installation,
        {
          ...installation,
          repository_selection: "all",
          account: { type: "User", login: "other-owner" },
        },
      ];
    if (path === "/app/installations/99/access_tokens") {
      expect(options?.body).toEqual({
        repositories: ["gradeviewer"],
        permissions: { actions: "write" },
      });
      return { token: "synthetic-scoped-token" };
    }
    expect(token).toBe("synthetic-scoped-token");
    if (path === route)
      return {
        full_name: repository,
        private: true,
        archived: false,
        default_branch: "main",
      };
    if (path === route + "/actions/workflows/gradeviewer-update.yml")
      return {
        path: ".github/workflows/gradeviewer-update.yml",
        state: "active",
      };
    expect(path).toBe(
      route + "/actions/workflows/gradeviewer-update.yml/dispatches",
    );
    dispatches.push(options?.body);
    return {};
  };
  expect(
    await rolloutRelease({ repository }, { key: privateKey, request }),
  ).toMatchObject({ skipped: 1 });
  selection = "selected";
  expect(await rolloutRelease({}, { key: privateKey, request })).toMatchObject({
    dispatched: 1,
  });
  expect(dispatches).toEqual([{ ref: "main" }]);
});
