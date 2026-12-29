import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decryptMigrationBackup } from "../../web/shared/migration.ts";

const cwd = new URL("../GradeCore/", import.meta.url);
const directory = mkdtempSync(join(tmpdir(), "gradecore-parity-"));
try {
  const live = join(directory, "live.json");
  const output = join(directory, "swift.gvpack");
  execFileSync(process.execPath, [join(import.meta.dirname, "generate-parity-fixtures.mjs"), live], { stdio: "inherit" });
  const golden = new URL("Tests/GradeCoreTests/Fixtures/parity-golden.json", cwd);
  const data = readFileSync(live, "utf8");
  assert.ok(data === readFileSync(golden, "utf8"), "Web results changed. Regenerate and review parity-golden.json.");
  execFileSync("swift", ["test", "--filter", "CrossPlatformParityTests"], {
    cwd, stdio: "inherit", env: { ...process.env, GRADECORE_EXPORT: output },
  });
  const payload = await decryptMigrationBackup(readFileSync(output, "utf8"), "fixture ☀");
  assert.deepStrictEqual(payload, JSON.parse(data).payload);
  console.log("Live web fixtures match. Both gvpack directions passed.");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
