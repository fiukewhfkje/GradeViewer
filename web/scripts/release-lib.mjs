import { createHash } from "node:crypto";
import { releaseVersion } from "../src/release.ts";
export const encodedArchiveLimit = 8_500_000;
const decodedArchiveLimit = 6_000_000;
export const sha256 = (value) =>
  createHash("sha256").update(value).digest("hex");
export function safeReleasePath(path) {
  if (
    typeof path !== "string" ||
    !/^(?:(?:src|worker|public|scripts|tests|\.github)\/|(?:README\.md|package(?:-lock)?\.json|tsconfig\.json|vite\.config\.ts|vitest\.config\.ts|wrangler(?:\.test)?\.jsonc|index\.html|\.gitignore|\.dev\.vars\.example)$)/.test(
      path,
    ) ||
    path.includes("\\") ||
    path.includes("\0")
  )
    return false;
  return path
    .split("/")
    .every(
      (part) =>
        ![
          "",
          ".",
          "..",
          "node_modules",
          ".git",
          ".wrangler",
          ".local-test",
          "dist",
          "release",
          ".gradeviewer-update-txn",
        ].includes(part) &&
        (path === ".dev.vars.example" ||
          !/^(?:\.env|\.dev\.vars)(?:$|\.)/.test(part)),
    );
}
export function parseJsonc(input) {
  let text = "",
    quoted = false,
    escaped = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i],
      next = input[i + 1];
    if (quoted) {
      text += c;
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === '"') {
      quoted = true;
      text += c;
      continue;
    }
    if (c === "/" && next === "/") {
      while (i < input.length && input[i] !== "\n") i++;
      text += "\n";
      continue;
    }
    if (c === "/" && next === "*") {
      const end = input.indexOf("*/", i + 2);
      if (end < 0) throw new Error("Unclosed configuration comment.");
      i = end + 1;
      text += " ";
      continue;
    }
    text += c;
  }
  let cleaned = "";
  quoted = false;
  escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      cleaned += c;
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === '"') quoted = true;
    if (c === ",") {
      const following = text.slice(i + 1).trimStart()[0];
      if (following === "}" || following === "]") continue;
    }
    cleaned += c;
  }
  return JSON.parse(cleaned);
}
export function verifyArchive(manifestBytes, archiveBytes) {
  if (Buffer.byteLength(archiveBytes) > encodedArchiveLimit)
    throw new Error("Release is too large.");
  const manifest = JSON.parse(manifestBytes);
  if (
    ![1, 2].includes(manifest.schema) ||
    (manifest.schema === 2 && manifest.verification !== "github-attestation") ||
    manifest.localSchema !== 1 ||
    !releaseVersion.test(manifest.version) ||
    manifest.archive !== "gradeviewer-source.json" ||
    sha256(archiveBytes) !== manifest.archiveSha256
  )
    throw new Error("Unsupported or damaged release.");
  const archive = JSON.parse(archiveBytes);
  if (
    archive.version !== manifest.version ||
    !Array.isArray(archive.files) ||
    archive.files.length > 500
  )
    throw new Error("Invalid release archive.");
  const paths = new Set();
  let total = 0;
  for (const file of archive.files) {
    if (
      !file ||
      typeof file.content !== "string" ||
      typeof file.sha256 !== "string" ||
      !safeReleasePath(file.path) ||
      paths.has(file.path)
    )
      throw new Error("Unsafe release path.");
    paths.add(file.path);
    const bytes = Buffer.from(file.content, "base64");
    total += bytes.length;
    if (total > decodedArchiveLimit || sha256(bytes) !== file.sha256)
      throw new Error("Invalid release file.");
  }
  for (const required of [
    "package.json",
    "package-lock.json",
    "wrangler.jsonc",
    "worker/index.ts",
    "src/App.tsx",
    "scripts/update.mjs",
  ])
    if (!paths.has(required)) throw new Error("Incomplete release.");
  return { manifest, archive };
}
