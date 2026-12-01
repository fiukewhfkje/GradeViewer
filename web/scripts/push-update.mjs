import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { recoverTransaction, withUpdateLock } from "./update.mjs";

const staging = [
  ".gradeviewer-update-txn",
  ".gradeviewer-stage-*",
  ".gradeviewer-update.lock*",
];
export async function pushUpdate({
  cwd = process.cwd(),
  git: runGit = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim(),
} = {}) {
  return withUpdateLock(cwd, async () => {
    if (runGit("diff", "--cached", "--name-only", "--", ...staging))
      throw new Error(
        "Update staging files must be removed from the Git index.",
      );
    await recoverTransaction(resolve(cwd));
    runGit("add", "--", ".", ...staging.map((path) => ":(exclude)" + path));
    if (!runGit("diff", "--cached", "--name-only")) return;
    runGit("config", "user.name", "GradeViewer updates");
    runGit(
      "config",
      "user.email",
      "41898282+github-actions[bot]@users.noreply.github.com",
    );
    runGit("commit", "-m", "Update GradeViewer from verified release");
    try {
      runGit("push", "origin", "HEAD");
    } catch {
      throw new Error(
        "Could not push the verified update. Check branch protection and repository write permissions. The deployed app is unchanged.",
      );
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await pushUpdate();
}
