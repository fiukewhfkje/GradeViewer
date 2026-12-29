import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { encryptMigrationBackup } from "../shared/migration.ts";

function resolveChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const defaultPath = chromium.executablePath();
  if (defaultPath && existsSync(defaultPath)) return defaultPath;
  const cache = path.join(homedir(), "Library", "Caches", "ms-playwright");
  if (existsSync(cache)) {
    const dirs = readdirSync(cache)
      .filter((d) => d.startsWith("chromium_headless_shell-"))
      .sort()
      .reverse();
    for (const d of dirs) {
      for (const arch of ["chrome-headless-shell-mac-arm64", "chrome-headless-shell-mac-x64", "chrome-headless-shell-linux64"]) {
        const candidate = path.join(cache, d, arch, "chrome-headless-shell");
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

const screenshotDir = process.env.HOSTED_SCREENSHOT_DIR || "";

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      server.close(() =>
        resolve(typeof addr === "object" && addr ? addr.port : 8788),
      );
    });
    server.on("error", reject);
  });
}

async function waitForServer(url, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url + "/api/status");
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Timed out waiting for wrangler dev at " + url);
}

async function shot(page, name) {
  if (!screenshotDir) return;
  await page.screenshot({
    path: path.join(screenshotDir, name),
    fullPage: false,
  });
}

async function checkNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  assert.ok(
    overflow <= 1,
    `Horizontal overflow on ${label}: ${overflow}px`,
  );
}

async function checkEmail(page, email) {
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}

async function signInWithCode(page, email) {
  await checkEmail(page,email);
  await page.getByRole("button", {name: "Sign in with a 6-digit email code instead"}).click();
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  await page.getByRole("button", { name: "Fill code" }).waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "Fill code" }).click();
  await Promise.all([
    page.waitForNavigation({ waitUntil: "networkidle" }),
    page.getByRole("button", { name: "Verify and sign in" }).click(),
  ]);
}

async function signInWithPassword(page, email, password) {
  await checkEmail(page,email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "networkidle" }),
    page.getByRole("button", { name: "Sign in", exact: true }).click(),
  ]);
}

async function main() {
  const port = await freePort();
  const persistDir = await mkdtemp(path.join(tmpdir(), "gv-hosted-e2e-"));
  const varsPath = path.join(persistDir, "dev.vars");
  await writeFile(
    varsPath,
    [
      "OWNER_EMAIL=owner@example.test",
      "OWNER_PASSWORD=owner-e2e-password-1234",
      "MASTER_VAULT_SECRET=e2e-test-master-secret-at-least-32-chars",
      "DEV_AUTH_MODE=1",
      "ADMIN_ENABLED=1",
    ].join("\n") + "\n",
  );

  const origin = `http://127.0.0.1:${port}`;
  let wranglerLog = "";
  const worker = spawn(
    "npx",
    [
      "wrangler",
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--persist-to",
      persistDir,
      "--env-file",
      varsPath,
      "--show-interactive-dev-session=false",
    ],
    {
      cwd: process.cwd(),
      env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  worker.stdout.on("data", (d) => (wranglerLog += d.toString()));
  worker.stderr.on("data", (d) => (wranglerLog += d.toString()));

  let browser;
  try {
    await waitForServer(origin);
    browser = await chromium.launch({
      executablePath: resolveChromium(),
    });

    const pageErrors = [];
    const context = await browser.newContext({
      viewport: { width: 1280, height: 820 },
    });
    const page = await context.newPage();
    page.on("pageerror", (err) => pageErrors.push(err.message));

    // 1. Unauthenticated view & invite-only rejection
    await page.goto(origin, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "Sign in to GradeViewer" }).waitFor();
    await checkNoHorizontalOverflow(page, "auth-desktop");
    await shot(page, "01-auth-desktop.png");

    await checkEmail(page,"stranger@example.test");
    await page
      .getByRole("alert")
      .filter({ hasText: "invite-only" })
      .waitFor({ timeout: 10000 });

    // 2. Owner sign-in via OWNER_PASSWORD & simplified 4-step onboarding (with Carmen visible for owner)
    await signInWithPassword(page, "owner@example.test", "owner-e2e-password-1234");
    await page.getByRole("heading", { name: "Connect Schoology" }).waitFor({ timeout: 10000 });
    assert.equal(
      await page.getByRole("button", { name: "Use CarmenCanvas" }).count(),
      1,
      "Owner should see CarmenCanvas option in onboarding",
    );
    await shot(page, "02-owner-onboarding.png");

    // Skip skips straight to Appearance (Step 2 of 3) when no grades connected yet
    await page.getByRole("button", { name: "Skip for now" }).click();
    await page.getByRole("heading", { name: "Appearance" }).waitFor();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("heading", { name: "Finish setup" }).waitFor();
    assert.ok(
      (await page.getByText("Infinite Campus").count()) >= 1,
      "Owner should see Infinite Campus in Finish setup",
    );
    assert.ok(
      (await page.getByText("CarmenCanvas").count()) >= 1,
      "Owner should see CarmenCanvas in Finish setup",
    );
    await page.getByRole("button", { name: "Go to Settings" }).click();

    await page.getByLabel("Schoology API key").waitFor();

    // 3. Owner Settings + dedicated Host Admin view + Invite friend
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("heading", { name: "Host Admin" }).waitFor({ timeout: 10000 });
    assert.ok(
      (await page.getByText("CarmenCanvas").count()) >= 1,
      "Owner Settings should show CarmenCanvas",
    );
    await checkNoHorizontalOverflow(page, "owner-settings-desktop");
    await shot(page, "03-owner-settings-desktop.png");

    // Open dedicated Host Admin view via sidebar
    await page.getByRole("button", { name: "Host Admin" }).click();
    await page.getByRole("heading", { name: "Host Admin" }).waitFor({ timeout: 10000 });
    await page.getByText("1 / 20").waitFor({ timeout: 10000 });
    await page.getByText(/Email codes/i).waitFor();
    await checkNoHorizontalOverflow(page, "owner-admin-desktop");
    await shot(page, "04-owner-admin-desktop.png");

    await page.locator('input[name="invite"]').fill("friend@example.test");
    await page.getByRole("button", { name: "Approve email" }).click();
    await page.getByText("2 / 20").waitFor({ timeout: 10000 });
    await page
      .getByText(/Approved friend@example\.test/i)
      .waitFor({ timeout: 10000 });
    await page.getByText("friend@example.test", { exact: true }).waitFor();
    await shot(page, "05-owner-admin-invited-desktop.png");

    await page.getByText("Waiting for password").waitFor();

    // Verify mobile viewport rendering of Host Admin
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => document.querySelector(".app-scroll")?.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await checkNoHorizontalOverflow(page, "owner-admin-mobile");
    await shot(page, "06-owner-admin-mobile.png");
    await page.setViewportSize({ width: 1280, height: 820 });

    // 4. Friend signs in -> tests .gvpack encrypted backup import right from Step 1 of onboarding!
    const backupFile = path.join(persistDir, "gradeviewer-backup.gvpack");
    const now = Date.now();
    const backupText = await encryptMigrationBackup(
      {
        schema: 1,
        exportedAt: now,
        local: {
          saved: {
            schema: 1,
            account: "student-friend",
            courses: [
              {
                id: "100:S1",
                title: "AP Calculus BC",
                teacher: "Ms. Rivera",
                term: {
                  id: "S1",
                  name: "Semester 1",
                  start: now - 86400000 * 90,
                  end: now + 86400000 * 30,
                },
                grade: { percent: 94.5, letter: "A" },
                categories: [],
                assignments: [],
                method: "points",
                history: [
                  {
                    id: "obs-1",
                    date: now - 86400000 * 5,
                    grade: { percent: 92.0, letter: "A-" },
                    provider: "schoology",
                  },
                  {
                    id: "obs-2",
                    date: now - 86400000,
                    grade: { percent: 94.5, letter: "A" },
                    provider: "schoology",
                  },
                ],
                hidden: false,
                order: 0,
                removed: [],
                fields: {
                  provider: "schoology",
                  user_id: "student-friend",
                  section_id: "100",
                  period_kind: "semester",
                },
                fetched: now,
              },
            ],
            scenarios: {
              "100:S1": { scores: {}, ignored: [], added: [] },
            },
          },
          appearance: {
            theme: "dark",
            gradeOrder: "letter",
          },
        },
      },
      "old-app-password-123",
      100_000,
    );
    await writeFile(backupFile, backupText);

    const friendCtx = await browser.newContext({
      viewport: { width: 1280, height: 820 },
    });
    const friendPage = await friendCtx.newPage();
    const friendLoadedAssets = [];
    friendPage.on("response", (res) => {
      if (res.url().includes("/assets/")) friendLoadedAssets.push(res.url());
    });
    friendPage.on("pageerror", (err) => pageErrors.push(err.message));
    await friendPage.goto(origin, { waitUntil: "networkidle" });
    await checkEmail(friendPage,"friend@example.test");
    await friendPage.getByRole("heading",{name:"Create your password"}).waitFor();
    await friendPage.getByRole("button",{name:"Change",exact:true}).click();
    await checkEmail(friendPage,"friend@example.test");
    await friendPage.getByLabel("New password", { exact: true }).waitFor();
    await checkNoHorizontalOverflow(friendPage, "friend-password");
    await shot(friendPage, "friend-password.png");
    await friendPage.getByLabel("New password", { exact: true }).fill("friend-e2e-password-1234");
    const confirmation = friendPage.getByLabel("Confirm password", { exact: true });
    await confirmation.fill("mismatched-password");
    await friendPage.getByRole("button", { name: "Create account & sign in" }).click();
    await friendPage.getByRole("alert").filter({ hasText: "Passwords don’t match" }).waitFor();
    await confirmation.fill("friend-e2e-password-1234");
    await Promise.all([
      friendPage.waitForNavigation({ waitUntil: "networkidle" }),
      friendPage.getByRole("button", { name: "Create account & sign in" }).click(),
    ]);

    await friendPage.getByRole("heading", { name: "Connect Schoology" }).waitFor({ timeout: 10000 });
    assert.equal(
      await friendPage.getByRole("button", { name: "Use CarmenCanvas" }).count(),
      0,
      "Friend must NOT see CarmenCanvas in onboarding",
    );

    // Import encrypted .gvpack right from onboarding Step 1
    await friendPage
      .getByRole("button", { name: /Import your backup/i })
      .click();
    await friendPage
      .getByRole("heading", { name: "Import from personal GradeViewer" })
      .waitFor();
    await friendPage.locator('.migration-file input[type="file"]').setInputFiles(backupFile);

    // Wrong password rejected clearly
    await friendPage.locator('input[name="backupPassword"]').fill("wrong-password");
    await friendPage.getByRole("button", { name: "Import my grades & settings" }).click();
    await friendPage
      .getByRole("alert")
      .filter({ hasText: "wasn’t accepted" })
      .waitFor({ timeout: 10000 });

    // Correct password restores grades, history, scenario, and dark theme!
    await friendPage.locator('input[name="backupPassword"]').fill("old-app-password-123");
    await friendPage.getByRole("button", { name: "Import my grades & settings" }).click();
    await friendPage
      .getByText(/Restored 1 course, 2 history points, and 1 What-If scenario/)
      .waitFor({ timeout: 10000 });
    await shot(friendPage, "07-migration-import-summary.png");
    await friendPage.getByRole("button", { name: "Open my grades" }).click();

    // Verify imported course, Letter-first order, & dark theme immediately appear on My grades!
    await friendPage
      .getByRole("main")
      .getByRole("button", { name: /AP Calculus BC.*A.*94\.5%/ })
      .waitFor({ timeout: 10000 });
    await shot(friendPage, "08-migration-imported-grades.png");
    await friendPage.reload({ waitUntil: "networkidle" });
    await friendPage.getByRole("main").getByRole("button", { name: /AP Calculus BC/ }).waitFor({ timeout: 3000 });
    assert.equal(
      await friendPage.evaluate(() => document.documentElement.dataset.theme),
      "dark",
      "Imported dark theme preference should apply immediately",
    );

    await friendPage.getByRole("button", { name: "Settings" }).click();
    await friendPage.getByText("friend@example.test").waitFor({ timeout: 10000 });
    assert.equal(
      await friendPage.getByRole("button", { name: "Host Admin" }).count(),
      0,
      "Friend must NOT see Host Admin button",
    );
    assert.equal(
      await friendPage.getByRole("heading", { name: "Host Admin" }).count(),
      0,
      "Friend must NOT see Host Admin section",
    );
    assert.equal(
      await friendPage.getByText("CarmenCanvas").count(),
      0,
      "Friend must NOT see CarmenCanvas in Settings",
    );
    assert.ok(
      (await friendPage.getByText("Infinite Campus").count()) >= 1,
      "Friend SHOULD see Infinite Campus in Settings",
    );
    assert.ok(
      !friendLoadedAssets.some((u) => /AdminPanel/i.test(u)),
      "Friend browser must not fetch lazy-loaded AdminPanel chunk",
    );
    await checkNoHorizontalOverflow(friendPage, "friend-settings-desktop");
    await shot(friendPage, "07-friend-settings-desktop.png");

    // 5. Server-side enforcement checks from Friend's authenticated browser session
    const [adminProbe, carmenProbe] = await friendPage.evaluate(async () => {
      const a = await fetch("/api/admin/overview");
      const c = await fetch("/api/carmen/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      return [
        { status: a.status, body: await a.json() },
        { status: c.status, body: await c.json() },
      ];
    });
    assert.equal(adminProbe.status, 403);
    assert.equal(adminProbe.body.error, "adminRequired");
    assert.equal(carmenProbe.status, 403);
    assert.equal(carmenProbe.body.error, "featureDisabled");

    await page.getByRole("button", { name: /^Refresh/ }).click();
    const friendDetails = page
      .locator("details.admin-member")
      .filter({ hasText: "friend@example.test" });
    await friendDetails.getByText("Account ready").waitFor();
    await friendDetails.locator("summary").click();
    await friendDetails.getByRole("button",{name:"Allow password reset"}).click();
    await friendDetails.getByText("Reset allowed").waitFor();
    await friendPage.reload({waitUntil:"networkidle"});
    await checkEmail(friendPage,"friend@example.test");
    await friendPage.getByRole("heading",{name:"Choose a new password"}).waitFor();
    await friendPage.getByLabel("New password",{exact:true}).fill("reset-e2e-password-1234");
    await friendPage.getByLabel("Confirm password",{exact:true}).fill("reset-e2e-password-1234");
    await Promise.all([
      friendPage.waitForNavigation({waitUntil:"networkidle"}),
      friendPage.getByRole("button",{name:"Save new password & sign in"}).click(),
    ]);
    assert.equal((await (await friendPage.request.get(origin+"/api/status")).json()).authenticated,true);
    await friendDetails.getByRole("button", { name: "Revoke access" }).click();
    await page.getByText("1 / 20").waitFor({ timeout: 10000 });

    await friendPage.reload({ waitUntil: "networkidle" });
    await friendPage.getByRole("heading", { name: "Sign in to GradeViewer" }).waitFor({ timeout: 10000 });
    await checkEmail(friendPage,"friend@example.test");
    await friendPage
      .getByRole("alert")
      .filter({ hasText: "invite-only" })
      .waitFor({ timeout: 10000 });
    await friendCtx.close();

    // 7. Owner returns to Settings, signs out, and verifies 6-digit email code sign-in ALSO still works!
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await page.getByRole("heading", { name: "Sign in to GradeViewer" }).waitFor({ timeout: 10000 });
    await signInWithCode(page, "owner@example.test");
    await page.getByRole("button", { name: "Settings", exact: true }).waitFor({ timeout: 10000 });

    assert.deepEqual(pageErrors, [], "Unexpected browser page errors: " + pageErrors.join("; "));
    console.log("E2E PASSED: invite-only, owner onboarding + admin, password setup + reset, friend isolation + feature flags, server 403s, live revocation, and sign-out all verified.");
  } catch (err) {
    console.error("WRANGLER LOG:\n" + wranglerLog);
    throw err;
  } finally {
    await browser?.close().catch(() => {});
    worker.kill("SIGTERM");
    await rm(persistDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
