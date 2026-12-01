import { describe, it, expect } from "vitest";
// @ts-expect-error
import { sha256, verifyArchive, parseJsonc } from "../scripts/release-lib.mjs";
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
