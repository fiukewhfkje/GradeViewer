import { spawn } from "node:child_process";

const groups = (
  process.env.GRADEVIEWER_E2E_GROUPS ?? "grades,updates,portals,motion,auth"
)
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
const basePort = Number(process.env.GRADEVIEWER_E2E_BASE_PORT ?? 8901);
const tasks = groups.map((group, index) => ({
  name: group,
  args: ["tests/e2e.mjs"],
  env: {
    ...process.env,
    GRADEVIEWER_E2E_GROUP: group,
    GRADEVIEWER_E2E_PORT: String(basePort + index),
  },
}));
if (process.env.GRADEVIEWER_CLIENT_REGRESSIONS === "1") {
  tasks.push({
    name: "client-regressions",
    args: ["tests/client-regressions.mjs"],
    env: { ...process.env },
  });
}

const results = await Promise.all(
  tasks.map(
    (task) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, task.args, {
          stdio: "inherit",
          env: task.env,
        });
        child.once("error", () => resolve(false));
        child.once("exit", (code) => resolve(code === 0));
      }),
  ),
);
if (results.some((success) => !success)) process.exitCode = 1;
