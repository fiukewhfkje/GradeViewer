import { chromium, webkit } from "playwright-core";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, rm, readFile, writeFile, cp } from "node:fs/promises";
const group = process.env.GRADEVIEWER_E2E_GROUP ?? "full";
assert.ok(
  [
    "full",
    "functional",
    "motion",
    "grades",
    "updates",
    "portals",
    "auth",
  ].includes(group),
);
const port = Number(process.env.GRADEVIEWER_E2E_PORT ?? 8901),
  base = `https://localhost:${port}`,
  engine = process.env.GRADEVIEWER_BROWSER ?? "chromium",
  runPrefix =
    (engine === "webkit" ? ".local-test/e2e-webkit" : ".local-test/e2e") +
    (group === "full" ? "" : "-" + group);
assert.ok(Number.isInteger(port) && port >= 1024 && port <= 64535);
assert.ok(["chromium", "webkit"].includes(engine));
const profile = process.env.GRADEVIEWER_E2E_PROFILE ?? "full";
assert.ok(["full", "platform"].includes(profile));

const sharedChecks = new Set([
  "private API and security headers",
  "direct Add Grade, extra credit and removal",
  "period scopes and named ungraded rows",
  "Settings update check reports current version and offline state",
  "official release pending, stalled and unavailable states",
  "failed credential replacement retains current connection and local data",
  "Carmen experiment switches LMS views without losing sessions, grades or diagnostics",
  "Carmen standalone connection, GPA, expiry, reconnect, and independent Schoology removal",
]);
let omitted = 0;
const bootstrap = "owner unlock and complete Schoology connection";

const motionChecks = new Set([
  "appearance controls follow the device, persist overrides, and reduce motion",
  "connection disclosures slide and reverse without animating phone layout",
  "Settings disclosure corners and intent survive full motion and tab switches",
  "Settings and course controls keep rounded keyboard focus through pointer use",
  "navigation motion preserves open edits and honors reduced motion",
  "loading orbit follows real work and navigation surfaces honor reduced motion",
]);
const updateChecks = new Set([
  "Settings update check reports current version and offline state",
  "official release pending, stalled and unavailable states",
  "Settings update check dispatches configured workflows and links personal copies",
  "Worker process restart preserves encrypted vault and sessions",
  "previously unlocked browser shows one offline Grades strip and keeps saved Schoology Settings",
  "uncached Grades shows a single calm connectivity gate",
  "service worker caches shell only",
  "controlled service-worker update retains local changes",
]);
const portalChecks = new Set([
  "IC sign-in finishes automatically and selected courses survive expiry and reconnect",
  "Carmen experiment switches LMS views without losing sessions, grades or diagnostics",
  "disconnect clears data and revokes sessions",
  "Carmen standalone connection, GPA, expiry, reconnect, and independent Schoology removal",
  "desktop grades and Settings use the normal Schoology connection",
  "blank enrollments and legacy hidden flags do not override current visibility preferences",
  "fresh opens coalesce and Schoology disables refresh through one silent retry",
]);
const authChecks = new Set([
  "password change and dashboard reset preserve the Schoology connection",
]);
const nonGradeChecks = new Set([
  ...motionChecks,
  ...updateChecks,
  ...portalChecks,
  ...authChecks,
]);
const groupChecks = {
  motion: motionChecks,
  updates: updateChecks,
  portals: portalChecks,
  auth: authChecks,
};
let omittedMotion = 0;

await mkdir(".local-test", { recursive: true });
if (!process.env.GRADEVIEWER_TEST_TLS_CERT) {
  const tls = await mkdtemp(resolve(".local-test/e2e-tls-" + group + "-"));
  let status = 1;
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=DNS:localhost,IP:127.0.0.1",
        "-keyout",
        tls + "/localhost.key",
        "-out",
        tls + "/localhost.crt",
      ],
      { stdio: "ignore" },
    );
    const originalCA = process.env.NODE_EXTRA_CA_CERTS
      ? await readFile(process.env.NODE_EXTRA_CA_CERTS, "utf8")
      : "";
    await writeFile(
      tls + "/trusted-ca.pem",
      originalCA + "\n" + (await readFile(tls + "/localhost.crt", "utf8")),
    );
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      stdio: "inherit",
      env: {
        ...process.env,
        NODE_EXTRA_CA_CERTS: tls + "/trusted-ca.pem",
        GRADEVIEWER_TEST_TLS_CERT: tls + "/localhost.crt",
        GRADEVIEWER_TEST_TLS_KEY: tls + "/localhost.key",
      },
    });
    status = child.status ?? 1;
  } finally {
    await rm(tls, { recursive: true, force: true });
  }
  process.exit(status);
}
const directory = await mkdtemp(runPrefix + "-");
const assets = resolve(directory, "dist");
await cp("dist", assets, { recursive: true });
await cp("package.json", resolve(directory, "package.json"));
let server,
  serverClosed,
  browser,
  log = "",
  completed = 0;
async function start() {
  log = "";
  server = spawn(
    "node",
    [
      "node_modules/wrangler/bin/wrangler.js",
      "dev",
      "--config",
      "wrangler.test.jsonc",
      "--port",
      String(port),
      "--inspector-port",
      String(port + 1000),
      "--assets",
      assets,
      "--ip",
      "127.0.0.1",
      "--local-protocol",
      "https",
      "--https-cert-path",
      process.env.GRADEVIEWER_TEST_TLS_CERT,
      "--https-key-path",
      process.env.GRADEVIEWER_TEST_TLS_KEY,
      "--persist-to",
      directory + "/state",
    ],
    {
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    },
  );
  serverClosed = new Promise((resolve) => server.once("close", resolve));
  server.on("error", (error) => {
    log += error.message;
  });
  for (const stream of [server.stdout, server.stderr])
    stream.on("data", (b) => {
      log += b;
    });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(base + "/api/status")).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Worker emulator did not start: " + log.slice(-1000));
}
async function stop() {
  if (!server) return;
  const child = server;
  const waitForExit = async () => {
    let timer;
    try {
      return await Promise.race([
        serverClosed.then(() => true),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(false), 4000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  child.kill("SIGTERM");
  if (!(await waitForExit())) {
    try {
      if (process.platform === "win32") child.kill("SIGKILL");
      else process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
    assert.ok(await waitForExit(), "Worker emulator did not exit");
  }
  server = undefined;
}
async function openConnection(page, title) {
  const summary = page
    .locator(".settings-provider > summary")
    .filter({ hasText: title });
  if (!(await summary.evaluate((node) => node.parentElement.open)))
    await summary.click();
}
async function openAddGrade(page, category = "Practice") {
  const add = page.getByRole("button", {
    name: "Add Grade to " + category,
    exact: true,
  });
  if (!(await add.isVisible()))
    await page
      .getByRole("button", { name: "View All Assignments", exact: true })
      .last()
      .click();
  await add.click();
}
async function settleMotion(page) {
  await page.waitForFunction(() =>
    document
      .querySelector("main")
      .getAnimations({ subtree: true })
      .every((animation) => {
        const target = animation.effect?.target;
        return (
          animation.effect?.getTiming().iterations === Infinity ||
          !(target instanceof Element) ||
          !target.getClientRects().length ||
          ["finished", "idle"].includes(animation.playState)
        );
      }),
  );
}
async function setTheme(page, theme) {
  const toggle = page.getByRole("switch", { name: "Dark mode", exact: true });
  if ((await toggle.isChecked()) !== (theme === "dark")) await toggle.click();
}
async function failNextFetch(page, path, status) {
  await page.evaluate(
    ({ path, status }) => {
      const fetch = window.fetch;
      window.fetch = (input, options) => {
        if (input !== path) return fetch(input, options);
        window.fetch = fetch;
        return status
          ? Promise.resolve(
              Response.json({ error: "requestFailed" }, { status }),
            )
          : Promise.reject(new TypeError("Synthetic connection failure"));
      };
    },
    { path, status },
  );
}
async function completeCarmenSignIn(page, client, reconnect = false) {
  const progress = await holdFixture(client, "portal-progress");
  try {
    await page
      .getByRole("button", {
        name: reconnect ? "Reconnect CarmenCanvas" : "Connect CarmenCanvas",
        exact: true,
      })
      .click();
    await progress.received();
    await page
      .getByRole("link", { name: "Open CarmenCanvas", exact: true })
      .click();
    await client.post(base + "/api/fixture/carmen", {
      data: { signedIn: true },
    });
    await progress.release();
    await page
      .getByRole("button", { name: "Reconnect CarmenCanvas", exact: true })
      .waitFor();
    await page.waitForFunction(
      () => !document.querySelector(".portal-progress"),
    );
  } finally {
    await progress.close();
  }
}
async function check(name, run) {
  const filter = process.env.GRADEVIEWER_E2E_CHECK;
  if (filter && !filter.split(",").some((part) => name.includes(part.trim())))
    return;
  if (group === "functional" && motionChecks.has(name)) {
    omittedMotion++;
    return;
  }
  if (group in groupChecks && name !== bootstrap && !groupChecks[group].has(name))
    return;
  if (group === "grades" && nonGradeChecks.has(name)) return;
  if (engine === "webkit" && profile === "platform" && sharedChecks.has(name)) {
    omitted++;
    console.log(`COVERED IN CHROMIUM + UNIT: ${name}`);
    return;
  }
  let timer;
  const started = performance.now();
  try {
    await Promise.race([
      run(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Timed out: " + name)),
          60000,
        );
      }),
    ]);
    completed++;
    console.log(
      `PASS [${group}] ${name} (${Math.round(performance.now() - started)} ms)`,
    );
  } finally {
    clearTimeout(timer);
  }
}

async function checkInstallButton(page, dialog, screenshot) {
  const button = dialog.getByRole("button", { name: "Install GradeViewer", exact: true });
  if (engine === "webkit") assert.equal(await button.count(), 0);
  await page.evaluate(() => {
    const event = Object.assign(
      new Event("beforeinstallprompt", { cancelable: true }),
      {
        prompt: async () => {
          document.documentElement.dataset.installPromptTest = "opened";
        },
        userChoice: Promise.resolve({ outcome: "accepted" }),
      },
    );
    window.dispatchEvent(event);
  });
  await button.waitFor();
  await dialog.screenshot({ path: directory + "/" + screenshot });
  await button.click();
  await button.waitFor({ state: "detached" });
  assert.equal(await page.locator("html").getAttribute("data-install-prompt-test"), "opened");
}
function startsProvider(request, provider = "schoology") {
  return (
    request
      .url()
      .endsWith(
        provider === "schoology"
          ? "/api/scan/start"
          : "/api/" + provider + "/snapshot",
      ) ||
    (request.url().endsWith("/api/refresh/start") &&
      request.postDataJSON()?.provider === provider)
  );
}
async function captureLoadingPreview(page) {
  const frames = directory + "/loading-preview";
  await mkdir(frames, { recursive: true });
  await page.evaluate(() => {
    const icon = document.querySelector(".desktop-refresh .loading-indicator");
    const panel = document.createElement("div");
    panel.id = "loading-preview";
    panel.style.cssText =
      "position:fixed;left:0;top:0;z-index:9999;width:400px;height:180px;display:grid;grid-template-columns:1fr 1fr";
    for (const dark of [false, true]) {
      const cell = document.createElement("div");
      cell.style.cssText = `display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;background:${dark ? "#121211" : "#f6f4ef"};color:${dark ? "#9f9c94" : "#67645c"};font:13px system-ui`;
      cell.style.setProperty("--grade", dark ? "#49d15e" : "#22a849");
      const clone = icon.cloneNode(true);
      clone.style.color = "var(--grade)";
      clone.setAttribute("width", "52");
      clone.setAttribute("height", "52");
      const label = document.createElement("span");
      label.textContent = "Refreshing grades";
      cell.append(clone, label);
      panel.append(cell);
    }
    document.body.append(panel);
    for (const animation of panel.getAnimations({ subtree: true })) {
      if (animation.effect.getTiming().iterations === Infinity)
        animation.pause();
      else animation.finish();
    }
  });
  for (let frame = 0; frame < 72; frame++) {
    await page.evaluate((time) => {
      for (const animation of document
        .querySelector("#loading-preview")
        .getAnimations({ subtree: true }))
        if (animation.effect.getTiming().iterations === Infinity)
          animation.currentTime = time;
    }, frame * 50);
    await page.locator("#loading-preview").screenshot({
      path: frames + `/frame-${String(frame).padStart(3, "0")}.png`,
    });
  }
  await page.evaluate(() =>
    document.querySelector("#loading-preview").remove(),
  );
}

async function holdFixture(client, kind) {
  const url = base + "/api/fixture/gate?kind=" + kind;
  await client.post(url, { data: { held: true } });
  return {
    received: async () => {
      const until = Date.now() + 10_000;
      while (Date.now() < until) {
        if ((await (await client.get(url)).json()).waiting) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error("Fixture did not receive " + kind + " request");
    },
    release: () => client.post(url, { data: { held: false } }),
    close: () => client.post(url, { data: { held: false } }),
  };
}
try {
  await start();
  const publicKey = execFileSync("openssl", [
    "x509",
    "-in",
    process.env.GRADEVIEWER_TEST_TLS_CERT,
    "-pubkey",
    "-noout",
  ]);
  const spki = execFileSync("openssl", ["pkey", "-pubin", "-outform", "DER"], {
    input: publicKey,
  });
  const certificatePin = createHash("sha256").update(spki).digest("base64");
  browser =
    engine === "webkit"
      ? await webkit.launch()
      : await chromium.launch({
          executablePath: process.env.CHROMIUM_PATH || undefined,
          args: [
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--ignore-certificate-errors-spki-list=" + certificatePin,
          ],
        });
  const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      ignoreHTTPSErrors: true,
      isMobile: true,
      hasTouch: true,

      reducedMotion: "reduce",
    }),
    page = await context.newPage(),
    errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error("Synthetic page error:", e.message);
  });
  await check("private API and security headers", async () => {
    const diagnosticsURL = base + "/api/carmen/diagnostics";
    assert.equal((await fetch(diagnosticsURL)).status, 401);
    const operatorHeaders = {
      Authorization:
        "Bearer 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    };
    const diagnostic = await fetch(diagnosticsURL, {
      headers: operatorHeaders,
    });
    assert.equal(diagnostic.status, 200);
    assert.deepEqual(await diagnostic.json(), { diagnostics: null });
    const forbiddenWrite = await fetch(base + "/api/carmen/disconnect", {
      method: "POST",
      headers: {
        ...operatorHeaders,
        Origin: base,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assert.equal(forbiddenWrite.status, 401);
    assert.equal(
      (
        await fetch(base + "/api/carmen/compatibility", {
          headers: operatorHeaders,
        })
      ).status,
      401,
    );
    const icDiagnosticURL = base + "/api/campus/diagnostics";
    assert.equal((await fetch(icDiagnosticURL)).status, 401);
    const icDiagnostic = await fetch(icDiagnosticURL, {
      headers: operatorHeaders,
    });
    assert.equal(icDiagnostic.status, 200);
    assert.deepEqual(await icDiagnostic.json(), { diagnostics: null });
    const shell = await fetch(base);
    assert.match(
      shell.headers.get("Content-Security-Policy"),
      /default-src 'self'/,
    );
    assert.equal(shell.headers.get("Referrer-Policy"), "no-referrer");
    assert.equal(shell.headers.get("Cache-Control"), "no-cache");
    const missing = await context.request.get(base + "/assets/missing.js", {
      headers: { "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "script" },
    });
    assert.ok([200, 404].includes(missing.status()));
    assert.equal(missing.headers()["x-content-type-options"], "nosniff");
    if (missing.ok())
      assert.match(missing.headers()["content-type"], /^text\/html\b/);
    const navigation = await context.request.get(base + "/gradeviewer-e2e-fallback", {
      headers: { "Sec-Fetch-Mode": "navigate", Accept: "text/html" },
    });
    assert.equal(navigation.status(), 200);
    assert.match(navigation.headers()["content-type"], /^text\/html\b/);
    assert.match(navigation.headers()["cache-control"], /no-cache|max-age=0\b/);
    assert.equal(navigation.headers()["x-content-type-options"], "nosniff");
    assert.equal(
      navigation.headers()["content-security-policy"],
      shell.headers.get("Content-Security-Policy"),
    );
    assert.equal(await navigation.text(), await shell.text());
    const installation = await (
      await fetch(base + "/installation.json")
    ).json();
    assert.equal("repository" in installation, false);
    assert.equal("branch" in installation, false);
    const r = await fetch(base + "/api/scan/start", {
      method: "POST",
      headers: { Origin: base, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(r.status, 401);
    assert.match(
      r.headers.get("Content-Security-Policy"),
      /frame-ancestors 'none'/,
    );
    assert.equal(r.headers.get("Cache-Control"), "no-store");
  });
  await check("owner unlock and complete Schoology connection", async () => {
    const password = "synthetic-owner-password-for-tests-only";
    const skipped = await browser.newContext({
      ignoreHTTPSErrors: true,
      reducedMotion: "reduce",
    });
    try {
      const view = await skipped.newPage();
      await view.addInitScript(() => {
        const fetch = window.fetch;
        window.fetch = async (path, options) => {
          const response = await fetch(path, options);
          if (!response.ok || !["/api/status", "/api/refresh/start"].includes(path))
            return response;
          const json = await response.json();
          const status = json.status ?? json;
          if (status.authenticated)
            status.updateDispatch = {
              configured: false,
              github: {
                repository: "example/gradeviewer",
                installUrl: "https://github.com/apps/gradeviewer-test/installations/new",
                connected: false,
              },
            };
          return Response.json(json);
        };
      });
      let resumeScripts;
      const scriptsHeld = new Promise((resolve) => { resumeScripts = resolve; });
      await view.route(/\/assets\/[^/]+\.js$/, async (route) => {
        await scriptsHeld;
        await route.continue();
      });
      await view.goto(base, { waitUntil: "commit" });
      const loading = view.getByRole("status").filter({ hasText: "Loading GradeViewer" });
      try {
        await loading.waitFor();
        await view.waitForFunction(
          () => getComputedStyle(document.querySelector(".startup-cards")).display === "grid",
        );
        for (const [width, height, columns] of [[390, 844, 1], [1280, 800, 2]]) {
          await view.setViewportSize({ width, height });
          await loading.waitFor();
          assert.equal(await view.locator("#root").evaluate((node) => node.childElementCount), 0);
          assert.equal(await loading.locator(".startup-cards").evaluate((node) =>
            getComputedStyle(node).gridTemplateColumns.split(" ").length), columns);
        }
      } finally {
        resumeScripts();
      }
      await view
        .getByLabel("App password", { exact: true })
        .fill(password);
      await view.getByRole("button", { name: "Unlock app", exact: true }).click();
      await view.getByRole("button", { name: "Use CarmenCanvas", exact: true }).click();
      const carmenSetup = view.getByRole("dialog", { name: "Connect CarmenCanvas", exact: true });
      await carmenSetup.getByRole("button", { name: "Connect CarmenCanvas", exact: true }).waitFor();
      await view.keyboard.press("Escape");
      assert.equal(await carmenSetup.isVisible(), true);
      await carmenSetup.getByRole("button", { name: "Use Schoology", exact: true }).click();
      await view.getByRole("button", { name: "Skip grades", exact: true }).click();
      const updates = view.getByRole("dialog", { name: "App updates", exact: true });
      assert.equal(await updates.getByRole("button", { name: "Add to Home Screen" }).count(), 0);
      await updates.screenshot({ path: directory + "/setup-app-updates.png" });
      await updates.getByRole("button", { name: "Connect GitHub", exact: true }).click();
      await view.getByRole("dialog", { name: "Connect GitHub", exact: true }).waitFor();
      await view.keyboard.press("Escape");
      await updates.getByRole("button", { name: "Connect later", exact: true }).click();
      const installLater = view.getByRole("dialog", { name: "Add to Home Screen" });
      await view.reload();
      await installLater.waitFor();
      await installLater.getByText("Bookmark this page", { exact: true }).waitFor();
      await view.keyboard.press("Escape");
      assert.equal(await installLater.isVisible(), true);
      assert.equal(await installLater.getByRole("button", { name: "Close dialog" }).count(), 0);
      await installLater.getByRole("button", { name: "Finish setup", exact: true }).click();
      await installLater.waitFor({ state: "hidden" });
      assert.equal(
        await view.evaluate(() => document.activeElement?.id),
        "connections-heading",
      );
      await view.getByLabel("Schoology API key", { exact: true }).waitFor();
      await view.locator(".app-update-row").getByRole("button", { name: "Connect GitHub", exact: true }).waitFor();
      assert.equal(await view.getByText("Set up", { exact: true }).count(), 3);
      await openConnection(view, "Infinite Campus");
      assert.equal(
        await view
          .getByRole("button", { name: "Connect Infinite Campus", exact: true })
          .isDisabled(),
        true,
      );
      await view
        .getByText("Connect Schoology first to add Infinite Campus classes.")
        .waitFor();
      assert.equal(
        await view
          .getByRole("button", { name: "Reconnect Infinite Campus", exact: true })
          .count(),
        0,
      );
    } finally {
      await skipped.close();
    }
    await page.goto(base);
    await page.getByLabel("App password", { exact: true }).waitFor();
    await page.screenshot({ path: directory + "/setup-unlock.png" });
    await page.getByLabel("App password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Unlock app", exact: true }).click();
    const connection = page.getByRole("dialog", { name: "Connect your grades" });
    await connection.waitFor();
    await connection.getByText(/single sign-on \(SSO\)/).waitFor();
    await connection.getByText("/api", { exact: true }).waitFor();
    await page.screenshot({ path: directory + "/setup-connect.png" });
    await connection.getByLabel("Schoology API key", { exact: true }).fill("fixture");
    await connection
      .getByLabel("Schoology API secret", { exact: true })
      .fill("fixture-secret");
    await connection
      .getByRole("button", { name: "Connect Schoology", exact: true })
      .click();
    const courses = page.getByRole("dialog", { name: "Classes and GPA", exact: true });
    const useDublin = courses.getByRole("switch", { name: "Use Dublin GPA scale" });
    await useDublin.waitFor();
    assert.equal(await useDublin.isChecked(), false);
    await useDublin.check();
    const biologySetup = courses.getByRole("group", { name: "AP Biology", exact: true });
    const level = biologySetup.getByLabel("Course level");
    assert.equal(await level.locator("option:checked").textContent(), "Auto · AP / IB / CCP");
    await level.selectOption("honors");
    await biologySetup.getByRole("switch", { name: "Exclude from GPA" }).check();
    await page.screenshot({ path: directory + "/setup-classes-gpa.png" });
    const showBiology = biologySetup.getByRole("switch", { name: "Show in Grades" });
    await showBiology.click();
    await courses.waitFor();
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".setup-course")].some((node) =>
        node.getAttribute("aria-label") === "AP Biology" &&
        !node.querySelector("input").checked && !node.querySelector("input").disabled,
      ),
    );
    assert.equal(await level.isVisible(), false);
    await showBiology.click();
    await level.waitFor();
    assert.equal(await level.inputValue(), "honors");
    await useDublin.uncheck();
    await courses.getByRole("button", { name: "Continue", exact: true }).click();
    const setup = page.getByRole("dialog", { name: "Appearance", exact: true });
    await setup.waitFor();
    const gradeDisplay = setup.getByRole("combobox", { name: "Grade display" });
    const viewport = page.viewportSize();
    await page.setViewportSize({ width: 320, height: 620 });
    const display = await gradeDisplay.evaluate((select) => {
      const control = select.getBoundingClientRect();
      const label = document.createRange();
      label.selectNodeContents(
        select.labels[0].querySelector(".settings-label"),
      );
      const intersects = [...label.getClientRects()].some(
        (text) =>
          Math.min(text.right, control.right) >
            Math.max(text.left, control.left) &&
          Math.min(text.bottom, control.bottom) >
            Math.max(text.top, control.top),
      );
      return { height: control.height, intersects };
    });
    assert.equal(
      display.intersects,
      false,
      "Grade display label overlaps the selector",
    );
    assert.ok(
      display.height >= 44,
      "Grade display selector is too small to tap",
    );
    await page.screenshot({ path: directory + "/setup-appearance-320.png" });
    await page.setViewportSize(viewport);
    await gradeDisplay.selectOption("letter");
    assert.equal(
      await setup.locator(".grade-display-preview .grade > :first-child").textContent(),
      "A",
    );
    await gradeDisplay.selectOption("percent");
    await page.screenshot({ path: directory + "/setup-appearance.png" });
    await setup.getByRole("button", { name: "Continue", exact: true }).click();
    const install = page.getByRole("dialog", { name: "Add to Home Screen" });
    await install.waitFor();
    for (const name of ["iPhone / iPad", "Android"]) {
      await install.getByRole("heading", { name, exact: true }).waitFor();
    }
    await page.screenshot({ path: directory + "/setup-install.png" });
    await checkInstallButton(page, install, "setup-install-phone-prompt.png");
    await install.getByRole("button", { name: "View my grades", exact: true }).click();
    await install.waitFor({ state: "hidden" });
    assert.ok(
      await page.evaluate(
        () => document.activeElement === document.querySelector("main h1"),
      ),
      "Focus should return to the Grades heading after onboarding",
    );
    await page
      .locator(".courses")
      .getByRole("button", { name: /AP Biology/ })
      .waitFor();
    assert.equal(await page.locator(".course").count(), 5);
    await page.screenshot({ path: directory + "/home-light.png" });
    const courseCard = page
      .locator(".courses")
      .getByRole("button", { name: /Computer Science A/ });
    const cardGrade = courseCard.locator(".grade > span");
    const percentFirst = await cardGrade.allTextContents();
    assert.match(percentFirst[0], /%$/);
    assert.match(percentFirst[1], /^[A-F][+-]?$/);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const preference = page.getByRole("combobox", { name: "Grade display" });
    await preference.selectOption("letter");
    await page.getByRole("button", { name: "Grades", exact: true }).click();
    const letterFirst = await cardGrade.allTextContents();
    assert.deepEqual(letterFirst, [percentFirst[1], percentFirst[0]]);
    await page.setViewportSize({ width: 1280, height: 800 });
    const sidebarCourse = page
      .locator(".sidebar-courses")
      .getByRole("button", { name: /Computer Science A/ });
    await sidebarCourse.waitFor();
    const sidebarGrade = sidebarCourse.locator(".grade > span");
    assert.deepEqual(await sidebarGrade.allTextContents(), letterFirst);
    await page.screenshot({ path: directory + "/home-letter-first.png" });
    await page.setViewportSize(viewport);
    await courseCard.click();
    assert.deepEqual(
      await page.locator(".summary .grade > span").allTextContents(),
      letterFirst,
    );
    await page.getByLabel("Close course", { exact: true }).click();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await preference.selectOption("percent");
    await page.getByRole("button", { name: "Grades", exact: true }).click();
    assert.deepEqual(await cardGrade.allTextContents(), percentFirst);
  });
  await check(
    "Settings stays contained across phone, split view, laptop and monitor sizes",
    async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      assert.doesNotMatch(
        await page.locator(".profile").innerText(),
        /Grades stay on this device|Your private app/,
      );
      const sizes = [
        [320, 568],
        [360, 780],
        [390, 844],
        [600, 800],
        [768, 1024],
        [900, 700],
        [1024, 768],
        [1280, 800],
        [1440, 900],
        [1920, 1080],
        [2560, 1440],
        [3840, 2160],
      ];
      for (const theme of ["light", "dark"]) {
        await setTheme(page, theme);
        for (const [width, height] of sizes) {
          await page.setViewportSize({ width, height });
          await page.locator(".app-scroll").evaluate((e) => e.scrollTo(0, 0));
          const result = await page.evaluate(() => {
            const profile = document.querySelector(".profile"),
              p = profile.getBoundingClientRect();
            const cards = [...document.querySelectorAll(".settings-card")].map(
              (e) => e.getBoundingClientRect(),
            );
            const headings = [
              ...document.querySelectorAll(".connection-heading"),
            ];
            const overlaps = headings.some((h) => {
              const nodes = [...h.children].map((e) =>
                e.getBoundingClientRect(),
              );
              return nodes.some((a, i) =>
                nodes
                  .slice(i + 1)
                  .some(
                    (b) =>
                      Math.min(a.right, b.right) >
                        Math.max(a.left, b.left) + 1 &&
                      Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 1,
                  ),
              );
            });
            const controls = [
              ...profile.querySelectorAll("button,input,select,a"),
            ].filter((e) => e.getBoundingClientRect().width > 0);
            return {
              overflow:
                profile.scrollWidth > profile.clientWidth + 1 ||
                cards.some(
                  (r) =>
                    r.left < p.left - 1 ||
                    r.right > p.right + 1 ||
                    r.left < 0 ||
                    r.right > innerWidth + 1,
                ),
              overlaps,
              wide: p.width > 1041,
              smallControls: controls
                .filter((e) => e.getBoundingClientRect().height < 32)
                .map((e) => [
                  e.textContent.trim(),
                  e.getBoundingClientRect().height,
                ]),
            };
          });
          assert.equal(result.overflow, false, `${theme} ${width}: overflow`);
          assert.equal(
            result.overlaps,
            false,
            `${theme} ${width}: heading overlap`,
          );
          assert.equal(result.wide, false);
          assert.deepEqual(
            result.smallControls,
            [],
            `${theme} ${width}: small controls`,
          );
          await page.evaluate(
            () =>
              new Promise((r) =>
                requestAnimationFrame(() => requestAnimationFrame(r)),
              ),
          );

          if ([320, 768, 1440, 3840].includes(width))
            await page.screenshot({
              path: `${directory}/settings-${width}-${theme}.png`,
            });
        }
      }
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await openConnection(page, "Schoology");
      await page
        .getByRole("button", { name: "Update connection", exact: true })
        .click();
      for (const width of [320, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        assert.equal(
          await page.evaluate(
            () =>
              document.querySelector(".profile").scrollWidth <=
              document.querySelector(".profile").clientWidth + 1,
          ),
          true,
        );
        await page.evaluate(
          () =>
            new Promise((r) =>
              requestAnimationFrame(() => requestAnimationFrame(r)),
            ),
        );
        if ([320, 1440].includes(width))
          await page.screenshot({
            path: `${directory}/settings-form-${width}.png`,
          });
      }
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.setViewportSize({ width: 390, height: 844 });
      await setTheme(page, "dark");
    },
  );
  await check(
    "appearance controls follow the device, persist overrides, and reduce motion",
    async () => {
      const isolated = await browser.newContext({
        viewport: { width: 390, height: 844 },
        ignoreHTTPSErrors: true,
        colorScheme: "light",
        reducedMotion: "no-preference",
      });
      try {
        const settings = await isolated.newPage();
        settings.on("pageerror", (error) => errors.push(error.message));
        await isolated.request.post(base + "/api/login", {
          headers: { Origin: base },
          data: { password: "synthetic-owner-password-for-tests-only" },
        });
        await settings.goto(base);
        await settings.locator(".courses").waitFor();
        await settings.waitForLoadState("networkidle");
        const openSettings = () =>
          settings
            .getByRole("button", { name: "Settings", exact: true })
            .click();
        const dark = settings.getByRole("switch", {
          name: "Dark mode",
          exact: true,
        });
        const motion = settings.getByRole("switch", {
          name: "Reduce motion",
          exact: true,
        });
        const device = settings.getByRole("button", {
          name: "Use device theme",
          exact: true,
        });
        const waitMotion = (mode) =>
          settings.waitForFunction(
            (mode) => document.documentElement.dataset.motion === mode,
            mode,
          );
        await openSettings();
        assert.equal(await device.count(), 0);
        assert.equal(
          await settings
            .locator(".appearance-card .settings-label small")
            .first()
            .innerText(),
          "Light · Device",
        );
        assert.equal(await dark.isChecked(), false);
        assert.equal(await motion.isChecked(), false);
        await settings.emulateMedia({ colorScheme: "dark" });
        await settings.waitForFunction(
          () =>
            document
              .querySelector('[aria-label="Dark mode"]')
              .getAttribute("aria-checked") === "true",
        );
        await dark.focus();
        await dark.press("Space");
        assert.equal(await dark.isChecked(), false);
        assert.equal(await device.isVisible(), true);
        assert.equal(
          await settings.evaluate(() => localStorage.getItem("theme")),
          "light",
        );
        await settings.emulateMedia({ colorScheme: "light" });
        await settings.emulateMedia({ colorScheme: "dark" });
        assert.equal(await dark.isChecked(), false);
        await settings.reload();
        await settings.locator(".courses").waitFor();
        await settings.waitForLoadState("networkidle");
        await openSettings();
        assert.equal(await dark.isChecked(), false);
        assert.equal(
          await settings.evaluate(() => document.documentElement.dataset.theme),
          "light",
        );
        await device.click();
        assert.equal(await dark.isChecked(), true);
        assert.equal(await device.count(), 0);
        assert.equal(
          await settings
            .locator(".appearance-card .settings-label small")
            .first()
            .innerText(),
          "Dark · Device",
        );
        await settleMotion(settings);
        await settings.screenshot({
          path: directory + "/appearance-night.png",
        });
        await motion.focus();
        await motion.press("Space");
        await waitMotion("reduce");
        assert.equal(
          await settings.evaluate(() => document.getAnimations().length),
          0,
        );
        await settings.reload();
        await settings.locator(".courses").waitFor();
        await settings.waitForLoadState("networkidle");
        assert.equal(
          await settings.evaluate(
            () => document.documentElement.dataset.motion,
          ),
          "reduce",
        );
        await openSettings();
        assert.equal(await motion.isChecked(), true);
        await settings
          .getByRole("button", {
            name: "Use device motion setting",
            exact: true,
          })
          .click();
        await waitMotion("full");
        await settings.emulateMedia({ reducedMotion: "reduce" });
        await waitMotion("reduce");
        assert.equal(await motion.isChecked(), true);
        await motion.uncheck();
        await waitMotion("full");
        assert.notEqual(
          await settings
            .locator(".theme-orb")
            .evaluate((node) => getComputedStyle(node).transitionDuration),
          "0s",
        );
        await settings.reload();
        await settings.locator(".courses").waitFor();
        await settings.waitForLoadState("networkidle");
        await openSettings();
        assert.equal(await motion.isChecked(), false);
        await motion.check();
        await waitMotion("reduce");
        await dark.click();
        assert.equal(await dark.isChecked(), false);
        assert.equal(
          await settings.evaluate(() => document.getAnimations().length),
          0,
        );
        await settings.setViewportSize({ width: 320, height: 693 });
        assert.equal(
          await settings
            .locator(".appearance-card")
            .evaluate((node) => node.scrollWidth <= node.clientWidth),
          true,
        );
        await motion.uncheck();
        await settleMotion(settings);
        const alignment = await settings
          .locator(".appearance-card")
          .evaluate((card) =>
            [...card.querySelectorAll(
              ".settings-row:has(+ .preference-reset) .settings-label",
            )].map(
              (label, index) => {
                const subtitle = label
                  .querySelector("small")
                  .getBoundingClientRect();
                const range = document.createRange();
                range.selectNodeContents(
                  card.querySelectorAll(".device-preference")[index],
                );
                const link = range.getBoundingClientRect();
                return {
                  label: label.getBoundingClientRect().x,
                  subtitle: subtitle.x,
                  link: link.x,
                  gap: link.top - subtitle.bottom,
                };
              },
            ),
          );
        for (const row of alignment) {
          assert.equal(row.label, row.subtitle);
          assert.equal(row.link, row.subtitle);
        }
        assert.equal(alignment[0].gap, alignment[1].gap);
        await motion.check();
        await waitMotion("reduce");
        await settings.screenshot({
          path: directory + "/appearance-day-reduced.png",
        });
      } finally {
        await isolated.close();
      }
    },
  );
  await check(
    "connection disclosures slide and reverse without animating phone layout",
    async () => {
      const isolated = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        ignoreHTTPSErrors: true,
        reducedMotion: "no-preference",
      });
      try {
        const preview = await isolated.newPage();
        preview.on("pageerror", (error) => errors.push(error.message));
        await isolated.request.post(base + "/api/login", {
          headers: { Origin: base },
          data: { password: "synthetic-owner-password-for-tests-only" },
        });
        await preview.goto(base);
        await preview.locator(".courses").waitFor();
        await preview
          .getByRole("button", { name: "Settings", exact: true })
          .click();
        await settleMotion(preview);
        const summary = preview
          .locator(".settings-provider > summary")
          .filter({ hasText: "Infinite Campus" });
        await summary.focus();
        await summary.press("Space");
        await settleMotion(preview);
        assert.equal(
          await summary.evaluate((node) => node.parentElement.open),
          true,
        );
        await preview
          .getByRole("button", { name: "Connect Infinite Campus", exact: true })
          .focus();
        const reversed = await summary.evaluate((node) => {
          const details = node.parentElement;
          node.click();
          const closing = details.getAnimations()[0];
          if (closing) closing.currentTime = 70;
          const closingHeight = details.getBoundingClientRect().height;
          node.click();
          return {
            target: details.dataset.disclosureOpen,
            focused: document.activeElement === node,
            closingHeight,
          };
        });
        assert.equal(reversed.target, "true");
        assert.equal(reversed.focused, true);
        await settleMotion(preview);
        assert.equal(
          await summary.evaluate(
            (node) =>
              node.parentElement.open &&
              node.parentElement.style.overflow === "",
          ),
          true,
        );
        await preview
          .getByRole("button", { name: "Connect Infinite Campus", exact: true })
          .waitFor();
        await summary.evaluate((node) => {
          node.click();
          document.querySelector('[aria-label="Reduce motion"]').click();
        });
        await preview.waitForFunction(
          () => document.documentElement.dataset.motion === "reduce",
        );
        await preview.waitForFunction(
          () => !document.querySelector("[data-disclosure-open]"),
        );
        assert.equal(
          await summary.evaluate((node) => node.parentElement.open),
          false,
        );
        await summary.press("Space");
        assert.equal(
          await summary.evaluate((node) => node.parentElement.open),
          true,
        );
        assert.equal(
          await preview.evaluate(() => document.getAnimations().length),
          0,
        );
        await preview.setViewportSize({ width: 390, height: 844 });
        await preview
          .getByRole("button", {
            name: "Use device motion setting",
          })
          .click();
        await preview.waitForFunction(
          () => document.documentElement.dataset.motion === "full",
        );
        await summary.press("Space");
        await settleMotion(preview);
        const phone = await summary.evaluate((node) => {
          const details = node.parentElement;
          const following = details.nextElementSibling;
          const start = following.getBoundingClientRect().top;
          node.click();
          const slide = following
            .getAnimations()
            .find(
              (animation) => "transform" in animation.effect.getKeyframes()[0],
            );
          const animations = details
            .closest(".settings-layout")
            .getAnimations({ subtree: true });
          const layoutMotion = animations.some((animation) =>
            animation.effect
              .getKeyframes()
              .some(
                (frame) =>
                  "height" in frame ||
                  "maxHeight" in frame ||
                  "clipPath" in frame,
              ),
          );
          const positions = [];
          let rowVisible = true;
          for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
            for (const animation of animations) {
              animation.pause();
              animation.currentTime =
                Number(animation.effect.getTiming().duration) * progress;
            }
            positions.push(following.getBoundingClientRect().top);
            const summary = following.querySelector("summary");
            const rect = summary.getBoundingClientRect();

            const points = [
              [rect.left + rect.width / 2, rect.top + 2],
              [rect.left + rect.width / 2, rect.bottom - 2],
              ...Array.from(summary.children, (child) => {
                const bounds = child.getBoundingClientRect();
                return [
                  bounds.left + bounds.width / 2,
                  bounds.top + bounds.height / 2,
                ];
              }),
            ];
            rowVisible &&= points.every(([x, y]) =>
              summary.contains(document.elementFromPoint(x, y)),
            );
          }
          for (const animation of animations) animation.finish();
          return {
            open: details.open,
            layoutMotion,
            rowVisible,
            slidDown:
              Math.abs(start - positions[0]) < 1 &&
              positions.every((top, i) => !i || top > positions[i - 1]),
            duration: slide.effect.getTiming().duration,
          };
        });
        assert.deepEqual(phone, {
          open: true,
          layoutMotion: false,
          rowVisible: true,
          slidDown: true,
          duration: 210,
        });
        await settleMotion(preview);
        const connect = preview.getByRole("button", {
          name: "Connect Infinite Campus",
          exact: true,
        });
        await connect.focus();
        const reversedPhone = await summary.evaluate((node) => {
          const details = node.parentElement;
          const body = details.querySelector(".connection-content");
          node.click();
          const closing =
            details.dataset.disclosureOpen === "false" &&
            body.inert &&
            document.activeElement === node;
          node.click();
          return (
            closing && details.dataset.disclosureOpen === "true" && !body.inert
          );
        });
        assert.equal(reversedPhone, true);
        await settleMotion(preview);
        await connect.waitFor();
        await summary.evaluate((node) => {
          node.click();
          document.querySelector('[aria-label="Reduce motion"]').click();
        });
        await preview.waitForFunction(
          () => document.documentElement.dataset.motion === "reduce",
        );
        await settleMotion(preview);
        assert.equal(
          await summary.evaluate((node) => {
            const details = node.parentElement;
            return (
              !details.open &&
              !details.querySelector(".connection-content").inert &&
              !details.hasAttribute("data-disclosure-open") &&
              !details.parentElement.hasAttribute("data-disclosure-slide")
            );
          }),
          true,
        );
      } finally {
        await isolated.close();
      }
    },
  );
  await check(
    "Settings disclosure corners and intent survive full motion and tab switches",
    async () => {
      const options = {
        viewport: { width: 1280, height: 900 },
        ignoreHTTPSErrors: true,
        reducedMotion: "no-preference",
      };
      const connected = await browser.newContext(options);
      const locked = await browser.newContext(options);
      try {
        await connected.request.post(base + "/api/login", {
          headers: { Origin: base },
          data: { password: "synthetic-owner-password-for-tests-only" },
        });
        const settings = await connected.newPage();
        const unlock = await locked.newPage();
        for (const [view, title] of [
          [settings, "Schoology"],
          [unlock, "Forgot your app password?"],
        ]) {
          await view.goto(base);
          if (view === settings) await view.locator(".courses").waitFor();
          await view
            .getByRole("button", { name: "Settings", exact: true })
            .click();
          await view.waitForFunction(
            () => document.documentElement.dataset.motion === "full",
          );
          await settleMotion(view);
          const summary = view.locator("summary").filter({ hasText: title });
          for (const opening of [true, false]) {
            const samples = await summary.evaluate((node) => {
              const card = node.closest(".settings-card");
              const surface = card.querySelector(".connection-card-surface");
              const fill = surface.querySelector(
                ".connection-card-surface-fill",
              );
              node.click();
              const slide = fill.getAnimations()[0];
              const chevron = node.querySelector(".provider-chevron");
              const seam = node.nextElementSibling;
              const animations = card
                .closest("main")
                .getAnimations({ subtree: true });
              const frames = [];
              for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
                for (const animation of animations) {
                  animation.pause();
                  animation.currentTime =
                    Number(animation.effect.getTiming().duration) * progress;
                }
                const transform = new DOMMatrixReadOnly(
                  getComputedStyle(fill).transform,
                );
                const glyph =
                  chevron &&
                  new DOMMatrixReadOnly(getComputedStyle(chevron).transform);
                frames.push({
                  top: surface.getBoundingClientRect().top,
                  bottom: fill.getBoundingClientRect().bottom,
                  size: [transform.a, transform.d],
                  cap: getComputedStyle(surface, "::before")
                    .borderTopLeftRadius,
                  foot: getComputedStyle(fill).borderBottomLeftRadius,
                  glyph: glyph && [glyph.a, glyph.b, glyph.c, glyph.d],
                  seam: chevron && [
                    seam.getBoundingClientRect().top -
                      node.getBoundingClientRect().bottom,
                    getComputedStyle(seam, "::before").borderTopWidth,
                  ],
                });
              }
              const keyframes = slide.effect
                .getKeyframes()
                .map((frame) => frame.transform);
              const clip = getComputedStyle(fill.parentElement).clipPath;
              for (const animation of animations) animation.finish();
              return { frames, keyframes, clip };
            });
            assert.match(samples.clip, /^inset\(18px /);
            assert.ok(
              samples.keyframes.every((frame) =>
                frame.startsWith("translate3d("),
              ),
            );
            for (const [index, frame] of samples.frames.entries()) {
              assert.equal(frame.top, samples.frames[0].top);
              assert.deepEqual(frame.size, [1, 1]);
              assert.equal(frame.cap, "18px");
              assert.equal(frame.foot, "18px");
              if (view === settings) {
                assert.deepEqual(frame.glyph.slice(0, 3), [1, 0, 0]);
                assert.deepEqual(frame.seam, [0, "1px"]);
              }
              if (index)
                assert.ok(
                  opening
                    ? frame.bottom > samples.frames[index - 1].bottom
                    : frame.bottom < samples.frames[index - 1].bottom,
                );
            }
            if (view === settings) {
              const scales = samples.frames.map((frame) => frame.glyph[3]);
              assert.equal(scales[0], opening ? 1 : -1);
              assert.equal(scales.at(-1), opening ? -1 : 1);
              assert.ok(
                scales.slice(1, -1).some((scale) => Math.abs(scale) < 1),
              );
            }
            await settleMotion(view);
          }
        }
        const schoology = settings.locator(".settings-provider > summary", {
          hasText: "Schoology",
        });
        const carmen = settings.locator(".settings-provider > summary", {
          hasText: "CarmenCanvas",
        });
        for (const width of [320, 390, 768, 1280]) {
          await settings.setViewportSize({ width, height: 900 });
          const headings = await settings
            .locator(".connection-heading")
            .evaluateAll((nodes) =>
              nodes.map((node) => {
                const title = node.querySelector("strong");
                const badge = node.querySelector(".connection");
                const row = node.getBoundingClientRect();
                const titleBox = title.getBoundingClientRect();
                const badgeBox = badge.getBoundingClientRect();
                return {
                  height: row.height,
                  inline:
                    badgeBox.left >= titleBox.right &&
                    Math.abs(
                      badgeBox.top +
                        badgeBox.height / 2 -
                        (titleBox.top + titleBox.height / 2),
                    ) < 1,
                  fits:
                    node.scrollWidth === node.clientWidth &&
                    row.right <= innerWidth,
                };
              }),
            );
          assert.equal(headings.length, 3);
          for (const row of headings) {
            assert.ok(
              Math.abs(row.height - 72) <= 1,
              `${width}px: ${JSON.stringify(row)}`,
            );
            assert.equal(row.inline, true);
            assert.equal(row.fits, true);
          }
        }
        await schoology.hover();
        for (const color of ["light", "dark"]) {
          await settings.emulateMedia({ colorScheme: color });
          assert.equal(
            await schoology.evaluate(
              (node) => getComputedStyle(node).borderTopLeftRadius,
            ),
            "17px",
          );
          await carmen.hover();
          assert.equal(
            await carmen.evaluate(
              (node) => getComputedStyle(node).borderBottomRightRadius,
            ),
            "17px",
          );
          const opening = await carmen.evaluate((node) => {
            node.click();
            const style = getComputedStyle(node);
            return [
              node.parentElement.dataset.disclosureOpen,
              style.borderEndStartRadius,
              style.borderEndEndRadius,
            ];
          });
          assert.deepEqual(opening, ["true", "0px", "0px"]);
          await settleMotion(settings);
          assert.equal(
            await carmen.evaluate(
              (node) => getComputedStyle(node).borderBottomRightRadius,
            ),
            "0px",
          );
          await carmen.click();
          await settleMotion(settings);
          await schoology.hover();
        }
        for (const title of ["Schoology", "Infinite Campus", "CarmenCanvas"]) {
          const summary = settings.locator(".settings-provider > summary", {
            hasText: title,
          });
          await summary.click();
          await settleMotion(settings);
          await summary.evaluate((node) => {
            node.click();
            if (node.parentElement.dataset.disclosureOpen !== "false")
              throw new Error("Expected an in-flight collapse");
            document.querySelector('button[aria-label="Grades"]').click();
          });
          await settings
            .getByRole("heading", { name: "My grades", exact: true })
            .waitFor();
          await settings
            .getByRole("button", { name: "Settings", exact: true })
            .click();
          assert.equal(
            await summary.evaluate((node) => node.parentElement.open),
            false,
          );
        }
        await carmen.click();
        await settleMotion(settings);
        await settings
          .getByRole("switch", { name: "Use Carmen as main LMS" })
          .check();
        await schoology.waitFor({ state: "detached" });
        await carmen.click();
        await settleMotion(settings);
        await carmen.hover();
        assert.deepEqual(
          await carmen.evaluate((node) => {
            const style = getComputedStyle(node);
            return [style.borderTopLeftRadius, style.borderBottomLeftRadius];
          }),
          ["17px", "17px"],
        );

        await unlock.setViewportSize({ width: 390, height: 568 });
        const help = unlock.locator(".password-help > summary");
        await help.click();
        await settleMotion(unlock);
        const scroll = await help.evaluate((node) => {
          const main = node.closest("main");
          const scroller = main.closest(".app-scroll");
          scroller.scrollTop = scroller.scrollHeight;
          const before = scroller.scrollTop;
          node.click();
          const slide = main
            .getAnimations()
            .find((animation) =>
              animation.effect.getKeyframes().some((frame) => frame.transform),
            );
          const end = slide?.effect.getKeyframes().at(-1).transform;
          return { before, clamp: end ? new DOMMatrixReadOnly(end).m42 : 0 };
        });
        assert.ok(scroll.clamp > 0);
        await settleMotion(unlock);
        assert.ok(
          await unlock
            .locator(".app-scroll")
            .evaluate(
              (node, scroll) =>
                Math.abs(node.scrollTop - (scroll.before - scroll.clamp)) <= 1,
              scroll,
            ),
        );
      } finally {
        await connected.close();
        await locked.close();
      }
    },
  );
  await check(
    "Settings and course controls keep rounded keyboard focus through pointer use",
    async () => {
      for (const hasTouch of [false, true]) {
        const preview = await browser.newContext({
          viewport: { width: 390, height: 844 },
          ignoreHTTPSErrors: true,
          hasTouch,
          reducedMotion: "reduce",
        });
        try {
          await preview.request.post(base + "/api/login", {
            headers: { Origin: base },
            data: { password: "synthetic-owner-password-for-tests-only" },
          });
          const view = await preview.newPage();
          await view.goto(base);
          await view.locator(".courses").waitFor();
          await view.evaluate(() => {
            const ring = (node) => {
              const outline = getComputedStyle(node);
              const inset = getComputedStyle(node, "::after");
              const custom =
                inset.content !== "none" && inset.borderTopStyle === "solid";
              const paint = custom ? inset : outline;
              return {
                visible: custom || outline.outlineStyle !== "none",
                radius: [
                  paint.borderTopLeftRadius,
                  paint.borderTopRightRadius,
                  paint.borderBottomLeftRadius,
                  paint.borderBottomRightRadius,
                ].map(parseFloat),
              };
            };
            window.focusRing = ring;
            document.addEventListener(
              "pointerdown",
              () => {
                window.ringOnPress = ring(document.activeElement).visible;
              },
              true,
            );
          });
          const keyboard = async (control) => {
            await view.keyboard.press("Tab");
            await control.focus();
            const { visible, radius } = await control.evaluate((node) =>
              window.focusRing(node),
            );
            assert.ok(
              visible && radius.every((value) => value > 0),
              JSON.stringify({ visible, radius }),
            );
          };
          const activate = async (control) => {
            if (hasTouch) await control.tap();
            else await control.click();
          };
          const pointer = async (control) => {
            await keyboard(control);
            await activate(control);
            assert.equal(await view.evaluate(() => window.ringOnPress), false);
            assert.equal(
              await view.evaluate(
                () =>
                  document.activeElement.matches("button, a, summary") &&
                  window.focusRing(document.activeElement).visible,
              ),
              false,
            );
          };
          const settings = view.getByRole("button", {
            name: "Settings",
            exact: true,
          });
          await settings.click();
          const schoology = view.locator(".settings-provider > summary", {
            hasText: "Schoology",
          });
          await pointer(schoology);
          const updateConnection = view.getByRole("button", {
            name: "Update connection",
            exact: true,
          });
          const disconnect = view.getByRole("button", {
            name: "Disconnect",
            exact: true,
          });
          await keyboard(disconnect);
          await pointer(updateConnection);
          const keysLink = view.getByRole("link", {
            name: "Get my Schoology keys",
          });
          await keysLink.evaluate((node) =>
            node.addEventListener("click", (event) => event.preventDefault(), {
              once: true,
            }),
          );
          await pointer(keysLink);
          await pointer(
            view.getByRole("button", { name: "Cancel", exact: true }),
          );
          assert.equal(
            await updateConnection.evaluate(
              (node) => window.focusRing(node).visible,
            ),
            false,
          );

          const changePassword = view.getByRole("button", {
            name: "Change app password",
            exact: true,
          });
          const lock = view.getByRole("button", {
            name: "Lock app",
            exact: true,
          });
          const install = view.getByRole("button", {
            name: "Add to Home Screen",
            exact: true,
          });
          const refresh = view
            .locator(".app-actions")
            .getByRole("button", { name: "Refresh grades", exact: true });
          await view
            .locator(".app-actions button:not([disabled])", {
              hasText: "Refresh grades",
            })
            .waitFor();
          for (const [control, radii] of [
            [changePassword, ["17px", "0px"]],
            [lock, ["0px", "17px"]],
            [install, ["0px", "17px"]],
            [refresh, ["0px", "17px"]],
          ]) {
            await keyboard(control);
            assert.deepEqual(
              await control.evaluate((node) => {
                const style = getComputedStyle(node);
                return [
                  style.borderTopLeftRadius,
                  style.borderBottomLeftRadius,
                ];
              }),
              radii,
            );
          }
          await pointer(install);
          await activate(
            view.getByRole("button", { name: "Close dialog", exact: true }),
          );
          await view.getByRole("dialog").waitFor({ state: "hidden" });
          assert.deepEqual(
            await install.evaluate((node) => [
              document.activeElement === node,
              window.focusRing(node).visible,
            ]),
            [true, false],
          );

          await activate(
            view.getByRole("switch", { name: "Dark mode", exact: true }),
          );
          const theme = view.getByRole("button", {
            name: "Use device theme",
            exact: true,
          });
          await keyboard(theme);
          const size = await theme.boundingBox();
          assert.ok(size.height >= 44);
          await pointer(theme);
          await activate(
            view.getByRole("switch", { name: "Reduce motion", exact: true }),
          );
          await pointer(
            view.getByRole("button", {
              name: "Use device motion setting",
              exact: true,
            }),
          );

          await activate(
            view.getByRole("button", { name: "Grades", exact: true }),
          );
          const course = view
            .locator(".courses")
            .getByRole("button", { name: /AP Biology/ });
          await activate(course);
          const back = view.locator("button.back");
          await pointer(back);
          await activate(course);
          await activate(view.locator(".view-all"));
          const category = view.getByRole("button", {
            name: "Practice",
            exact: true,
          });
          if ((await category.getAttribute("aria-expanded")) === "false")
            await activate(category);
          await keyboard(category);
          await view.keyboard.press("Tab");
          assert.ok(
            await view
              .getByRole("button", { name: "Add Grade to Practice" })
              .evaluate((node) => node === document.activeElement),
          );
          await view.keyboard.press("Tab");
          assert.deepEqual(
            await view.locator(".assignment-main:focus").evaluate((node) => {
              const ring = getComputedStyle(node, "::after");
              return [ring.borderTopWidth, ring.borderRadius];
            }),
            ["3px", "12px"],
          );
          await view.keyboard.press("Tab");
          const menu = view
            .locator(".assignment-group")
            .filter({ has: category })
            .locator(".assignment .menu summary")
            .first();
          assert.deepEqual(
            await menu.evaluate((node) => [
              document.activeElement === node,
              window.focusRing(node).radius,
              node.clientWidth,
              node.clientHeight,
            ]),
            [true, [12, 12, 12, 12], 44, 44],
          );
          await pointer(menu);
          await view.keyboard.press("Escape");
          await pointer(category);
        } finally {
          await preview.close();
        }
      }
    },
  );
  await check(
    "navigation motion preserves open edits and honors reduced motion",
    async () => {
      for (const reducedMotion of ["no-preference", "reduce"]) {
        const isolated = await browser.newContext({
          viewport: { width: 1280, height: 900 },
          ignoreHTTPSErrors: true,
          reducedMotion,
        });
        try {
          const preview = await isolated.newPage();
          await preview.addInitScript(() => {
            window.screenMotions = 0;
            const animate = Element.prototype.animate;
            Element.prototype.animate = function (...args) {
              if (this.tagName === "MAIN") window.screenMotions++;
              return animate.apply(this, args);
            };
          });
          await isolated.request.post(base + "/api/login", {
            headers: { Origin: base },
            data: { password: "synthetic-owner-password-for-tests-only" },
          });
          await preview.goto(base);
          await preview.locator(".courses .course").first().waitFor();
          await settleMotion(preview);
          const card = preview.locator(".courses .course").first();
          await card.hover();
          if (reducedMotion === "reduce") {
            assert.equal(
              await card.evaluate((node) => getComputedStyle(node).transform),
              "none",
            );
          }
          await card.click();
          await settleMotion(preview);
          assert.equal(
            (await preview.evaluate(() => window.screenMotions)) > 0,
            reducedMotion === "no-preference",
          );
          await preview.getByRole("slider").press("Home");
          await preview.getByRole("slider").press("End");
          await openAddGrade(preview);
          const motions = await preview.evaluate(() => window.screenMotions);
          const name = preview.getByLabel("Name", { exact: true });
          await name.fill("Unsubmitted motion check");
          await name.evaluate((node) => {
            window.motionInput = node;
          });
          const committed = preview.waitForResponse(
            (response) =>
              response.url().endsWith("/api/scan/commit") && response.ok(),
          );
          await preview.evaluate(() => {
            for (const value of ["hidden", "visible"]) {
              Object.defineProperty(document, "visibilityState", {
                configurable: true,
                value,
              });
              document.dispatchEvent(new Event("visibilitychange"));
            }
          });
          await committed;
          assert.equal(await name.inputValue(), "Unsubmitted motion check");
          assert.equal(
            await name.evaluate(
              (node) =>
                node === window.motionInput && node === document.activeElement,
            ),
            true,
          );
          assert.equal(
            await preview.evaluate(() => window.screenMotions),
            motions,
          );
          if (reducedMotion === "reduce") {
            assert.equal(
              await preview.evaluate(() => document.getAnimations().length),
              0,
            );
          }
          await name.press("Escape");
          await preview.getByRole("dialog").waitFor({ state: "detached" });
          await preview
            .getByRole("button", { name: "Settings", exact: true })
            .click();
          await openConnection(preview, "CarmenCanvas");
          const toggle = preview.getByRole("switch", {
            name: "Use Carmen as main LMS",
            exact: true,
          });
          await toggle.check();
          await settleMotion(preview);
          assert.equal(await toggle.isChecked(), true);
          assert.equal(
            await preview
              .locator(".settings-provider .gpa-toggle-track")
              .evaluate((node) => getComputedStyle(node, "::before").transform),
            "matrix(1, 0, 0, 1, 16, 0)",
          );
          await preview.screenshot({
            path: `${directory}/motion-settings-${reducedMotion}.png`,
          });
        } finally {
          await isolated.close();
        }
      }
    },
  );
  await check(
    "loading orbit follows real work and navigation surfaces honor reduced motion",
    async () => {
      const isolated = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 1280, height: 900 },
        reducedMotion: "no-preference",
      });
      try {
        await isolated.request.post(base + "/api/login", {
          headers: { Origin: base },
          data: { password: "synthetic-owner-password-for-tests-only" },
        });
        const preview = await isolated.newPage();
        await preview.addInitScript(() => {
          window.screenMotions = 0;
          const animate = Element.prototype.animate;
          Element.prototype.animate = function (...args) {
            if (this.tagName === "MAIN") window.screenMotions++;
            return animate.apply(this, args);
          };
        });
        await preview.goto(base);
        const refresh = preview.locator(".desktop-refresh");
        await refresh.waitFor({ state: "visible" });
        await preview.waitForFunction(
          () => !document.querySelector(".desktop-refresh").disabled,
        );
        await settleMotion(preview);
        assert.equal(await refresh.locator(".reload-icon").count(), 1);
        const motions = await preview.evaluate(() => window.screenMotions);
        const held = await holdFixture(isolated.request, "provider");
        try {
          await refresh.click();
          await held.received();
          const loader = refresh.locator(
            '.loading-indicator[data-active="true"]',
          );
          await loader.waitFor();
          assert.equal(await refresh.getAttribute("aria-busy"), "true");
          assert.equal(await refresh.isDisabled(), true);
          assert.equal(
            await loader.evaluate(
              (node) =>
                node
                  .getAnimations({ subtree: true })
                  .filter((a) => a.effect.getTiming().iterations === Infinity)
                  .length,
            ),
            2,
          );
          const position = await loader
            .locator(".loading-orbit")
            .evaluate((node) => getComputedStyle(node).transform);
          await preview.waitForFunction(
            (before) =>
              getComputedStyle(
                document.querySelector(".desktop-refresh .loading-orbit"),
              ).transform !== before,
            position,
          );
          await preview.screenshot({
            path: directory + "/loading-orbit-light.png",
          });
          await preview.emulateMedia({ colorScheme: "dark" });
          await preview.screenshot({
            path: directory + "/loading-orbit-dark.png",
          });
          if (process.env.GRADEVIEWER_CAPTURE_MOTION === "true")
            await captureLoadingPreview(preview);
          await preview.emulateMedia({ reducedMotion: "reduce" });
          await preview.waitForFunction(
            () => document.documentElement.dataset.motion === "reduce",
          );
          assert.equal(
            await loader.evaluate(
              (node) => node.getAnimations({ subtree: true }).length,
            ),
            0,
          );
          assert.equal(await refresh.getAttribute("aria-busy"), "true");
          await preview.emulateMedia({ reducedMotion: "no-preference" });
          await preview.waitForFunction(
            () => document.documentElement.dataset.motion === "full",
          );
          assert.equal(
            await preview.evaluate(() => window.screenMotions),
            motions,
          );
        } finally {
          await held.close();
        }
        await preview.waitForFunction(
          () => !document.querySelector(".desktop-refresh").disabled,
        );
        assert.equal(await refresh.locator(".reload-icon").count(), 1);
        assert.equal(await refresh.getAttribute("aria-busy"), "false");
        assert.equal(
          await preview.evaluate(
            () =>
              document
                .getAnimations()
                .filter((a) => a.effect.getTiming().iterations === Infinity)
                .length,
          ),
          0,
        );
        for (const width of [1280, 390, 320]) {
          await preview.setViewportSize({ width, height: 900 });
          const nav = preview.getByRole("navigation", {
            name: "Main navigation",
          });
          for (const label of ["Settings", "Grades"]) {
            await nav.getByRole("button", { name: label, exact: true }).click();
            await preview.waitForFunction(() => {
              const nav = document.querySelector(".primary-nav"),
                button = nav.querySelector('[aria-pressed="true"]');
              const style = getComputedStyle(nav, "::before"),
                transform = new DOMMatrixReadOnly(
                  style.transform === "none" ? undefined : style.transform,
                );
              const box = nav.getBoundingClientRect(),
                target = button.getBoundingClientRect();
              return (
                Math.abs(
                  box.x +
                    parseFloat(style.left) +
                    transform.e +
                    parseFloat(style.width) / 2 -
                    (target.x + target.width / 2),
                ) < 0.6 &&
                Math.abs(
                  box.y +
                    parseFloat(style.top) +
                    transform.f +
                    parseFloat(style.height) / 2 -
                    (target.y + target.height / 2),
                ) < 0.6
              );
            });
            assert.equal(
              await preview.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
              true,
            );
            await settleMotion(preview);
          }
          if (width === 390) {
            const phoneMotion = await nav.evaluate((node) => {
              node.querySelector('[aria-label="Settings"]').click();
              return new Promise((resolve) =>
                requestAnimationFrame(() => {
                  const animations = document
                    .querySelector("main")
                    .getAnimations({ subtree: true });
                  resolve({
                    screen: animations.some(
                      (a) =>
                        a.effect.target.tagName === "MAIN" &&
                        a.effect
                          .getKeyframes()
                          .every(
                            (frame) =>
                              "transform" in frame && !("opacity" in frame),
                          ),
                    ),
                    staggered: animations.some(
                      (a) => a.animationName === "settings-enter",
                    ),
                  });
                }),
              );
            });
            assert.deepEqual(phoneMotion, { screen: true, staggered: false });
            await settleMotion(preview);
            await preview.screenshot({
              path: directory + "/motion-phone-nav.png",
            });
          }
        }
        await preview.emulateMedia({ reducedMotion: "reduce" });
        await preview
          .getByRole("navigation", { name: "Main navigation" })
          .getByRole("button", { name: "Settings", exact: true })
          .click();
        assert.equal(
          await preview.evaluate(() => document.getAnimations().length),
          0,
        );
      } finally {
        await isolated.close();
      }
    },
  );
  await check(
    "returning startup shows saved grades during a slow refresh with one status check",
    async () => {
      await page.waitForFunction(
        () => !document.querySelector(".desktop-refresh")?.disabled,
      );
      const held = await holdFixture(context.request, "provider");
      let statuses = 0,
        scans = 0;
      const count = (request) => {
        if (
          request.url().endsWith("/api/status") ||
          request.url().endsWith("/api/refresh/start")
        )
          statuses++;
        if (startsProvider(request)) scans++;
      };
      page.on("request", count);
      try {
        const started = performance.now();
        await page.reload();
        await page
          .locator(".courses")
          .getByRole("button", { name: /AP Biology/ })
          .waitFor({ timeout: 1800 });
        const visibleMs = Math.round(performance.now() - started);
        await held.received();
        assert.equal(await page.locator(".gate").count(), 0);
        assert.equal(await page.locator(".refresh-status").count(), 0);
        await page
          .locator(".courses")
          .getByRole("button", { name: /AP Biology/ })
          .click();
        await page.getByRole("slider").press("End");
        await held.release();
        await page.waitForFunction(
          () => !document.querySelector(".desktop-refresh")?.disabled,
        );
        assert.equal(await page.locator(".chart-tooltip").count(), 1);
        assert.equal(statuses, 1);
        assert.equal(scans, 1);
        console.log(
          `Synthetic returning startup: saved grades visible in ${visibleMs} ms while the fresh scan was held.`,
        );
        await page.getByRole("slider").press("Escape");
        await page.getByLabel("Close course", { exact: true }).click();
      } finally {
        page.off("request", count);
        await held.close();
      }
    },
  );
  await check(
    "cached grades appear before delayed authentication and explicit lock prevents a cached flash",
    async () => {
      let held = await holdFixture(context.request, "status");
      try {
        await page.reload();
        await page
          .locator(".courses")
          .getByRole("button", { name: /AP Biology/ })
          .waitFor({ timeout: 1500 });
        await held.received();
        assert.equal(await page.locator(".gate").count(), 0);
        assert.equal(await page.locator(".refresh-status").count(), 0);
        await held.release();
        await page.waitForFunction(
          () => !document.querySelector(".desktop-refresh")?.disabled,
        );
      } finally {
        await held.close();
      }
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("button", { name: "Lock app", exact: true }).click();
      await page.getByLabel("App password", { exact: true }).waitFor();
      await page.unroute("**/api/logout");
      held = await holdFixture(context.request, "status");
      try {
        await page.reload();
        await held.received();
        await page.waitForTimeout(300);
        assert.equal(await page.locator(".course").count(), 0);
        await page.getByLabel("App password", { exact: true }).waitFor();
      } finally {
        await held.close();
      }
      await page
        .getByLabel("App password", { exact: true })
        .fill("synthetic-owner-password-for-tests-only");
      await page
        .getByRole("button", { name: "Unlock app", exact: true })
        .click();
      await page.getByRole("button", { name: "Grades", exact: true }).click();
      await page
        .locator(".courses")
        .getByRole("button", { name: /AP Biology/ })
        .waitFor();
    },
  );
  await check(
    "phone pull-to-refresh respects thresholds, cancellation, scrolling and manual refresh rules",
    async () => {
      assert.equal(await page.locator(".desktop-refresh").isVisible(), false);
      const touch =
        engine === "chromium" ? await context.newCDPSession(page) : undefined;
      let scans = 0,
        manual = false;
      const request = (r) => {
        if (startsProvider(r)) {
          scans++;
          manual = r.postDataJSON().refreshMetadata === true;
        }
      };
      page.on("request", request);
      let pullY = 170;
      const send = (type, x = 30, offset = 0) => {
        const y = pullY + offset;
        return touch
          ? touch.send("Input.dispatchTouchEvent", {
              type,
              touchPoints:
                type === "touchEnd" || type === "touchCancel" ? [] : [{ x, y }],
            })
          : page.evaluate(
              ({ type, x, y }) => {
                const kind = {
                  touchStart: "touchstart",
                  touchMove: "touchmove",
                  touchEnd: "touchend",
                  touchCancel: "touchcancel",
                }[type];
                const target = document.querySelector(".app-scroll"),
                  point = { identifier: 1, clientX: x, clientY: y };
                const event = new Event(kind, {
                  bubbles: true,
                  cancelable: true,
                });
                Object.defineProperty(event, "touches", {
                  value:
                    type === "touchEnd" || type === "touchCancel"
                      ? []
                      : [point],
                });
                target.dispatchEvent(event);
              },
              { type, x, y },
            );
      };
      try {
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await settleMotion(page);
        await page.evaluate(() =>
          document.querySelector(".app-scroll").scrollTo(0, 0),
        );

        pullY = Math.ceil(
          (await page.locator(".courses .course").first().boundingBox()).y + 20,
        );
        await send("touchStart");
        await send("touchMove", 30, 25);
        await send("touchEnd");

        await page.evaluate(() => {
          const target = document.querySelector("main");
          for (const [type, x, y] of [
            ["touchstart", 160, 170],
            ["touchmove", 300, 185],
            ["touchend", 300, 185],
          ]) {
            const event = new Event(type, { bubbles: true, cancelable: true });
            Object.defineProperty(event, "touches", {
              value:
                type === "touchend"
                  ? []
                  : [{ identifier: 1, clientX: x, clientY: y }],
            });
            target.dispatchEvent(event);
          }
        });
        await send("touchStart");
        await send("touchMove", 30, 160);
        await send("touchCancel");
        await page.waitForTimeout(100);
        assert.equal(scans, 0);

        await page.evaluate(() => {
          const target = document.querySelector(".app-scroll");
          for (const [type, y, count] of [
            ["touchstart", 170, 1],
            ["touchmove", 330, 1],
            ["touchstart", 330, 2],
            ["touchend", 330, 0],
          ]) {
            const event = new Event(type, { bubbles: true, cancelable: true });
            Object.defineProperty(event, "touches", {
              value: Array.from({ length: count }, (_, i) => ({
                identifier: i + 1,
                clientX: 30 + i * 30,
                clientY: y,
              })),
            });
            target.dispatchEvent(event);
          }
        });
        await page.locator('.pull-refresh[data-phase="idle"]').waitFor();
        assert.equal(scans, 0);
        assert.equal(
          await page.locator(".pull-refresh").getAttribute("data-visible"),
          "false",
        );
        await page.setViewportSize({ width: 390, height: 500 });
        await page.evaluate(() =>
          document.querySelector(".app-scroll").scrollTo(0, 100),
        );
        assert.ok(
          await page.evaluate(
            () => document.querySelector(".app-scroll").scrollTop > 0,
          ),
        );
        await send("touchStart");
        await send("touchMove", 30, 160);
        await send("touchEnd");
        assert.equal(scans, 0);
        await page.setViewportSize({ width: 390, height: 844 });

        await page.waitForTimeout(300);
        await page.evaluate(() =>
          document.querySelector(".app-scroll").scrollTo(0, 0),
        );
        await page.waitForTimeout(100);
        await send("touchStart");
        await send("touchMove", 30, 80);
        await send("touchMove", 30, 160);
        await page
          .locator('.pull-refresh[data-phase="pulling"][data-visible="true"]')
          .waitFor();
        assert.equal(await page.locator(".pull-refresh").innerText(), "");
        assert.equal(await page.evaluate(() => scrollY), 0);
        await page.route("**/api/scan/roots", async (route) => {
          await new Promise((resolve) => setTimeout(resolve, 350));
          await route.continue();
        });
        const committed = page.waitForResponse(
          (r) => r.url().endsWith("/api/scan/commit") && r.ok(),
        );
        await send("touchEnd");
        await page.locator('.pull-refresh[data-phase="refreshing"]').waitFor();
        await send("touchStart");
        await send("touchMove", 30, 160);
        await send("touchEnd");
        await committed;
        await page.unroute("**/api/scan/roots");
        await page.waitForFunction(
          () => !document.querySelector(".desktop-refresh")?.disabled,
        );
        await page.locator('.pull-refresh[data-phase="idle"]').waitFor();

        await page.waitForFunction(
          () =>
            getComputedStyle(document.querySelector(".refresh-content"))
              .transform === "none",
        );
        assert.equal(
          await page
            .locator(".refresh-content")
            .evaluate((el) => getComputedStyle(el).transform),
          "none",
        );
        assert.equal(scans, 1);
        assert.equal(manual, true);
        assert.equal(await page.locator(".course").count(), 5);
        await page
          .getByRole("button", { name: "Settings", exact: true })
          .click();
        assert.equal(
          await page
            .getByRole("button", { name: "Refresh grades", exact: true })
            .isVisible(),
          true,
        );
        await page.getByRole("button", { name: "Grades", exact: true }).click();
      } finally {
        page.off("request", request);
        await touch?.detach();
        await page.emulateMedia({ reducedMotion: "reduce" });
      }
    },
  );
  async function expandAssignmentGroups() {
    for (const trigger of await page.locator(".assignment-group-trigger").all()) {
      if ((await trigger.getAttribute("aria-expanded")) !== "true")
        await trigger.click();
    }
  }
  let cId, assignmentTitle;
  await check("course and assignment menus open one at a time", async () => {
    await page
      .locator(".courses")
      .getByRole("button", { name: /AP Biology/ })
      .click();
    const courseOptions = page.getByLabel("Course options", { exact: true });
    const assignmentOptions = page.locator(".assignment .menu summary");
    const first = assignmentOptions.first();
    const second = assignmentOptions.nth(1);
    await courseOptions.click();
    await first.press("Enter");
    const courseAndAssignment = await page.locator(".menu[open]").count();
    assert.equal(await first.evaluate((node) => node.parentElement.open), true);
    await second.press("Enter");
    const adjacentAssignments = await page.locator(".menu[open]").count();
    assert.equal(await second.evaluate((node) => node.parentElement.open), true);
    assert.deepEqual([courseAndAssignment, adjacentAssignments], [1, 1]);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".menu[open]").count(), 0);
    assert.equal(
      await second.evaluate((button) => document.activeElement === button),
      true,
    );
    await courseOptions.click();
    assert.equal(
      await page
        .getByRole("button", { name: "Add Grade", exact: true })
        .count(),
      0,
    );
    const menuBox = await page.locator(".menu[open] .menu-items").boundingBox();
    assert.ok(menuBox && menuBox.x >= 0);
    await page
      .getByRole("heading", { name: "Recently graded" })
      .click({ position: { x: 4, y: 8 } });
    assert.equal(await page.locator(".menu[open]").count(), 0);
    await page.getByLabel("Close course", { exact: true }).click();
  });
  await check(
    "straight-points edits replace the semester and quarter values in their cards",
    async () => {
      await page
        .locator(".courses")
        .getByRole("button", { name: /Computer Science A/ })
        .click();
      const summaryGrade = page.locator(".summary .grade");
      const primaryGrade = summaryGrade.locator(":scope > span").first();
      const baseline = await summaryGrade.innerText();
      const baselinePercent = await primaryGrade.innerText();
      const assignment = page.locator(".assignment").first();
      const menu = assignment.locator(".menu summary");
      const score = assignment.locator(".score");
      const original = await score.innerText();
      await menu.click();
      const reset = assignment.getByRole("button", {
        name: "Reset Assignment",
        exact: true,
      });
      assert.equal(await reset.isDisabled(), true);
      await page
        .getByRole("button", { name: "Edit Grade", exact: true })
        .click();
      const input = page.getByLabel("Score", { exact: true });
      const initial = await input.inputValue();
      assert.ok(initial.length >= 2);
      assert.deepEqual(
        await input.evaluate((el) => [
          el === document.activeElement,
          el.selectionStart,
          el.selectionEnd,
        ]),
        [true, initial.length, initial.length],
      );
      await page.keyboard.press("Backspace");
      assert.equal(await input.inputValue(), initial.slice(0, -1));
      await page.getByRole("button", { name: "Save", exact: true }).click();
      const whatIf = page
        .locator(".summary")
        .getByLabel("What-If grade", { exact: true });
      await whatIf.waitFor();
      assert.match(await page.locator(".summary").innerText(), /S1 overall/);
      const pointsChange = Number(initial.slice(0, -1)) - Number(initial);
      assert.equal(
        await whatIf.locator(".scenario-delta").innerText(),
        ((pointsChange / 320) * 100 * 0.5).toFixed(2) + "%",
      );
      const quarterCard = page.locator(".quarter-summary");
      const quarter = quarterCard.getByLabel("What-If quarter grade", {
        exact: true,
      });
      await quarterCard
        .getByRole("heading", { name: "Q2 Grade", exact: true })
        .waitFor();
      assert.equal(
        await quarter.locator(".scenario-delta").innerText(),
        ((pointsChange / 320) * 100).toFixed(2) + "%",
      );
      assert.equal(
        await page.getByText("Teacher override", { exact: true }).count(),
        1,
      );
      assert.match(
        await score.innerText(),
        new RegExp("^" + initial.slice(0, -1) + "/"),
      );
      assert.equal(await page.locator(".what-if").count(), 2);
      assert.equal(await page.locator(".summary .grade").count(), 1);
      assert.equal(await quarterCard.locator(".grade").count(), 1);
      const q2Projection = await primaryGrade.innerText();
      assert.notEqual(q2Projection, baselinePercent);
      await page.getByRole("button", { name: "View All Assignments" }).click();
      await page.getByRole("button", { name: "Q1", exact: true }).click();
      await quarterCard.getByRole("heading", { name: "Q1 Grade" }).waitFor();
      const q1Projection = await primaryGrade.innerText();
      assert.equal(await quarter.count(), 0);
      await page.getByRole("button", { name: "Add Grade to Practice" }).click();
      await page.getByLabel("Name", { exact: true }).fill("Synthetic Q1 grade");
      await page.getByLabel("Score", { exact: true }).fill("50");
      await page.getByLabel("Total points", { exact: true }).fill("100");
      await page.getByRole("button", { name: "Add", exact: true }).click();
      await quarter.waitFor();
      const q1Delta = Number.parseFloat(
        await quarter.locator(".scenario-delta").innerText(),
      );
      const combined = await primaryGrade.innerText();
      assert.ok(
        Math.abs(
          Number.parseFloat(combined) -
            Number.parseFloat(baselinePercent) -
            ((pointsChange / 320) * 100 + q1Delta) * 0.5,
        ) < 0.02,
        "the semester projection includes both weighted quarter edits",
      );
      await page.getByRole("button", { name: "Q2", exact: true }).click();
      await quarterCard.getByRole("heading", { name: "Q2 Grade" }).waitFor();
      assert.equal(await primaryGrade.innerText(), combined);
      await page.getByLabel("Back", { exact: true }).click();
      assert.equal(await primaryGrade.innerText(), combined);
      assert.equal(q1Projection, q2Projection);
      await menu.click();
      await page
        .getByRole("button", { name: "Drop Assignment", exact: true })
        .click();
      await page.locator(".assignment.dropped").waitFor();
      await menu.click();
      assert.equal(await reset.isEnabled(), true);
      await reset.click();
      await page.locator(".assignment.dropped").waitFor({ state: "detached" });
      assert.equal(await score.innerText(), original);
      await whatIf.waitFor();
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.waitForFunction(
        () => document.documentElement.dataset.motion === "full",
      );
      await page.locator(".app-scroll").evaluate((node) => (node.scrollTop = 0));
      await settleMotion(page);
      const resetMotion = await page.evaluate(async () => {
        const summary = document.querySelector(".summary");
        const top = () =>
          summary.querySelector(".grade > span").getBoundingClientRect().top;
        const start = top();
        summary.querySelector(".summary-reset").click();
        const deadline = performance.now() + 2000;
        while (summary.querySelector(".what-if") && performance.now() < deadline)
          await new Promise(requestAnimationFrame);
        const frames = [];
        const end = performance.now() + 270;
        do {
          frames.push(top());
          await new Promise(requestAnimationFrame);
        } while (performance.now() < end);
        return { start, frames };
      });
      await page.emulateMedia({ reducedMotion: "reduce" });
      assert.equal(await summaryGrade.innerText(), baseline);
      const { start, frames } = resetMotion;
      const end = frames.at(-1);
      const distance = Math.abs(end - start);
      assert.ok(distance > 2, "reset changes the number's resting position");
      assert.ok(
        frames.slice(0, 5).some(
          (y) =>
            Math.abs(y - start) < distance - 0.5 &&
            Math.abs(y - end) < distance - 0.5,
        ),
        "the actual grade starts gliding as soon as the projection is cleared",
      );
      assert.equal(await page.locator(".what-if").count(), 0);
      await page.getByRole("button", { name: "View All Assignments" }).click();
      await page.getByRole("button", { name: "Q1", exact: true }).click();
      await quarterCard.getByRole("heading", { name: "Q1 Grade" }).waitFor();
      assert.equal(await quarter.count(), 0);
      await page.getByLabel("Close course", { exact: true }).click();
    },
  );
  await check(
    "semester GPA settings survive a refresh and reload",
    async () => {
      const trigger = page.locator(".gpa-trigger");
      const dialog = page.getByRole("dialog", { name: "Semester GPA" });
      const edit = dialog.getByRole("button", { name: "Edit courses" });
      const actual = dialog.getByRole("status", {
        name: "Semester GPA estimate",
      });
      const projected = dialog.getByRole("status", {
        name: "What-if GPA estimate",
      });
      const waitForActual = async (surface) => {
        await surface.getByText("4.50", { exact: true }).waitFor();
        await surface.getByText("4.00", { exact: true }).waitFor();
      };
      const checkContainment = async (view) => {
        for (const [width, height] of [
          [320, 568],
          [390, 844],
          [768, 1024],
          [1440, 900],
        ]) {
          await page.setViewportSize({ width, height });
          const { scrollWidth, clientWidth } = await dialog.evaluate(
            (node) => ({
              scrollWidth: node.scrollWidth,
              clientWidth: node.clientWidth,
            }),
          );
          const box = await dialog.boundingBox();
          const size = `${view} at ${width}×${height}`;
          assert.ok(
            scrollWidth <= clientWidth + 1,
            `${size} overflows horizontally`,
          );
          assert.ok(
            box &&
              box.x >= 0 &&
              box.y >= 0 &&
              box.x + box.width <= width &&
              box.y + box.height <= height,
            `${size} extends outside the viewport`,
          );
        }
        await page.setViewportSize({ width: 390, height: 844 });
      };

      await trigger.click();
      await dialog.getByRole("button", { name: "Use Dublin GPA scale" }).click();
      await edit.click();
      const biology = dialog.getByRole("group", { name: "AP Biology" });
      const creditToggle = dialog.getByRole("switch", {
        name: "Weight by semester credits",
      });
      await creditToggle.focus();
      await page.keyboard.press("Space");
      assert.equal(await creditToggle.isChecked(), true);
      await biology.getByLabel("Level").selectOption("honors");
      await biology.getByLabel("Semester credits").fill("0.5");
      const excludePhysics = dialog
        .getByRole("group", { name: "AP Physics 1" })
        .getByRole("switch", { name: "Exclude from GPA" });
      await excludePhysics.check();
      await dialog.getByRole("button", { name: "Save GPA settings" }).click();
      await dialog.getByText("Credits needed").first().waitFor();
      await waitForActual(actual);
      await waitForActual(trigger);
      await checkContainment("Semester GPA");

      await dialog
        .getByLabel("What-if grade for AP Biology", { exact: true })
        .selectOption("B+");
      await projected.getByText("3.83", { exact: true }).waitFor();
      await projected.getByText("3.33", { exact: true }).waitFor();
      await waitForActual(trigger);
      assert.equal(
        await dialog.getByLabel("What-if grade for AP Physics 1").count(),
        0,
      );
      await page.screenshot({ path: directory + "/semester-gpa-what-if.png" });
      await checkContainment("What-if GPA");
      await dialog.getByRole("button", { name: "Reset", exact: true }).click();
      await waitForActual(actual);

      const refreshed = page.waitForResponse(
        (r) => r.url().endsWith("/api/scan/commit") && r.ok(),
      );
      await page.reload();
      await waitForActual(trigger);
      await refreshed;
      await trigger.click();
      await dialog.waitFor();
      await page.screenshot({ path: directory + "/semester-gpa.png" });
      assert.equal(await projected.count(), 0);
      await edit.click();
      assert.equal(await excludePhysics.isChecked(), true);
      assert.equal(await biology.getByLabel("Level").inputValue(), "honors");
      assert.equal(
        await biology.getByLabel("Semester credits").inputValue(),
        "0.5",
      );
      await checkContainment("Edit courses");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await dialog.getByLabel("Close dialog", { exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      const triggerFocus = () => trigger.evaluate((node) => ({
        focused: document.activeElement === node,
        outline: getComputedStyle(node).outlineStyle,
      }));
      assert.deepEqual(await triggerFocus(), {
        focused: true,
        outline: "none",
      });
      await trigger.press("Enter");
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.deepEqual(await triggerFocus(), {
        focused: true,
        outline: "solid",
      });
      await page
        .locator(".desktop-refresh:not([disabled])")
        .waitFor({ state: "attached" });
    },
  );
  await check("same home/detail overall and graph", async () => {
    const homeGrade = await page
      .locator(".courses")
      .getByRole("button", { name: /AP Biology/ })
      .locator(".grade > span")
      .allTextContents();
    assert.equal(homeGrade[1], "A");
    await page
      .locator(".courses")
      .getByRole("button", { name: /AP Biology/ })
      .click();
    assert.deepEqual(
      await page.locator(".summary .grade > span").allTextContents(),
      homeGrade,
    );
    assert.ok(await page.locator(".chart-line").first().getAttribute("d"));
    assert.equal(
      await page
        .locator(".chart-plot > svg")
        .getAttribute("preserveAspectRatio"),
      "none",
    );
    assert.equal((await page.locator(".chart").boundingBox()).height, 154);
    assignmentTitle = await page
      .locator(".assignment strong")
      .first()
      .innerText();
    await page.screenshot({ path: directory + "/detail-light.png" });
  });
  await check(
    "native graph selection shows grade/date and clears on release",
    async () => {
      const chart = page.getByRole("slider", { name: "Explore grade history" });
      const highlight = chart.locator(".chart-highlight");
      const assertTooltipPlacement = async () => {
        const { gap, contained } = await chart.evaluate((node) => {
          const marker = node
            .querySelector(".chart-marker")
            .getBoundingClientRect();
          const tip = node.querySelector(".chart-tooltip").getBoundingClientRect();
          const plot = node.getBoundingClientRect();
          const markerY = (marker.top + marker.bottom) / 2;
          return {
            gap: Math.max(tip.top - markerY, markerY - tip.bottom),
            contained:
              tip.left >= plot.left &&
              tip.right <= plot.right &&
              tip.top >= plot.top &&
              tip.bottom <= plot.bottom,
          };
        });
        assert.ok(
          gap >= 15 && gap <= 24,
          `Unexpected tooltip distance from the marker center: ${gap}px`,
        );
        assert.ok(contained, "Tooltip stays inside the plot at the chart edge");
      };
      await chart.focus();
      await chart.press("Home");
      assert.equal(await chart.getAttribute("aria-valuenow"), "0");
      const highlightEdge = () =>
        highlight.evaluate(
          (node) =>
            node.getBoundingClientRect().right -
            node.closest(".chart").getBoundingClientRect().left,
        );
      assert.ok(Math.abs(await highlightEdge()) < 1);
      assert.equal(await highlight.locator(".chart-area").count(), 0);
      assert.match(
        await page.locator(".chart-tooltip strong").innerText(),
        /^-?\d+\.\d{2}$/,
      );
      await assertTooltipPlacement();
      await chart.press("ArrowRight");
      assert.equal(await chart.getAttribute("aria-valuenow"), "1");
      assert.ok((await highlightEdge()) > 0);
      await page.screenshot({ path: directory + "/chart-selection-light.png" });
      await chart.press("End");
      const width = (await chart.boundingBox()).width;
      assert.ok(Math.abs((await highlightEdge()) - width) < 1);
      await assertTooltipPlacement();
      await chart.press("Escape");
      assert.equal(await page.locator(".chart-tooltip").count(), 0);
      assert.equal(await highlight.count(), 0);
      if (engine === "chromium") {
        const touch = await context.newCDPSession(page),
          box = await chart.boundingBox();
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: box.x + 30, y: box.y + 70 }],
        });
        await page.locator(".chart-marker").waitFor();
        const scrollTop = await page
          .locator(".app-scroll")
          .evaluate((node) => node.scrollTop);
        for (const dy of [7, 10, 12]) {
          await touch.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x: box.x + 34, y: box.y + 70 - dy }],
          });
          assert.equal(
            await page.locator(".chart-tooltip").count(),
            1,
            `A ${dy}px drift before a scrub should retain the tooltip`,
          );
        }
        for (const [dx, dy] of [
          [14, 24],
          [22, 39],
          [30, 50],
        ]) {
          await touch.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x: box.x + 30 + dx, y: box.y + 70 - dy }],
          });
          assert.equal(
            await page.locator(".chart-tooltip").count(),
            1,
            "A diagonal drag should stay on the graph",
          );
        }
        await page.waitForFunction(() => {
          const chart = document.querySelector(".chart");
          const edge = chart
            .querySelector(".chart-highlight")
            .getBoundingClientRect().right;
          return edge - chart.getBoundingClientRect().left > 55;
        });
        for (const dy of [18, -24, 32, -15]) {
          await touch.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x: box.x + 80, y: box.y + 70 + dy }],
          });
          assert.equal(await page.locator(".chart-tooltip").count(), 1);
        }
        await page.waitForFunction(
          () =>
            Number(
              document.querySelector(".chart").getAttribute("aria-valuenow"),
            ) > 0,
        );
        const markerCenter = await chart
          .locator(".chart-marker")
          .evaluate((node) => {
            const marker = node.getBoundingClientRect();
            return (
              marker.x +
              marker.width / 2 -
              node.closest(".chart").getBoundingClientRect().x
            );
          });
        assert.ok(Math.abs((await highlightEdge()) - markerCenter) < 1);
        await assertTooltipPlacement();
        assert.equal(
          await page.locator(".app-scroll").evaluate((node) => node.scrollTop),
          scrollTop,
        );
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: box.x + box.width - 30, y: box.y + 70 }],
        });
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchCancel",
          touchPoints: [],
        });
        await page.locator(".chart-tooltip").waitFor({ state: "detached" });
        assert.equal(await highlight.count(), 0);
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: box.x + 30, y: box.y + 70 }],
        });
        await page.locator(".chart-tooltip").waitFor();
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        assert.equal(await page.locator(".chart-tooltip").count(), 0);
        assert.equal(await highlight.count(), 0);
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: box.x + 60, y: box.y + 100 }],
        });
        await page.locator(".chart-tooltip").waitFor();
        for (const dy of [9, 24, 55, 85]) {
          await touch.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x: box.x + 62, y: box.y + 100 - dy }],
          });
        }
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        await page.waitForFunction(
          (before) => document.querySelector(".app-scroll").scrollTop > before,
          scrollTop,
        );
        assert.equal(await page.locator(".chart-tooltip").count(), 0);
        await touch.detach();
      }
    },
  );
  await check(
    "a grade saved during foreground refresh retains both the edit and new snapshot",
    async () => {
      await openAddGrade(page);
      await page
        .getByLabel("Name", { exact: true })
        .fill("Saved while refreshing");
      await page.getByLabel("Score", { exact: true }).fill("12");
      await page.getByLabel("Total points", { exact: true }).fill("10");
      const held = await holdFixture(context.request, "provider");
      const started = Date.now();
      try {
        const refreshing = page.waitForRequest((r) => startsProvider(r));
        await page.evaluate(() => {
          for (const value of ["hidden", "visible"]) {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              value,
            });
            document.dispatchEvent(new Event("visibilitychange"));
          }
        });
        await refreshing;
        await held.received();
        assert.equal(
          await page.getByLabel("Name", { exact: true }).inputValue(),
          "Saved while refreshing",
        );
        await page.getByRole("button", { name: "Add", exact: true }).click();
        await held.release();
        const practice = page.locator(".assignment-group").filter({
          has: page.getByLabel("Practice", { exact: true }),
        });
        await practice
          .getByText("Saved while refreshing", { exact: true })
          .waitFor();
        assert.match(
          await practice.locator(".assignment").first().innerText(),
          /Saved while refreshing/,
        );
        await page.getByLabel("Back", { exact: true }).click();
        await page
          .getByText("Saved while refreshing", { exact: true })
          .waitFor();
        const fetched = await page.evaluate(
          () =>
            new Promise((resolve) => {
              const request = indexedDB.open("gradeviewer");
              request.onsuccess = () => {
                const read = request.result
                  .transaction("state")
                  .objectStore("state")
                  .get("active");
                read.onsuccess = () => {
                  resolve(
                    Math.max(...read.result.courses.map((c) => c.fetched)),
                  );
                  request.result.close();
                };
              };
            }),
        );
        assert.ok(fetched >= started);
        await page
          .getByLabel("Options for Saved while refreshing", { exact: true })
          .click();
        await page
          .getByRole("button", { name: "Remove Grade", exact: true })
          .click();
        await page
          .getByText("Saved while refreshing", { exact: true })
          .waitFor({ state: "hidden" });
      } finally {
        await held.close();
      }
    },
  );
  await check(
    "earned and total points edits are shared by assignment views",
    async () => {
      await page
        .getByLabel("Options for " + assignmentTitle, { exact: true })
        .click();
      await page
        .getByRole("button", { name: "Edit Grade", exact: true })
        .click();
      await page.getByLabel("Score", { exact: true }).fill("-1.25");
      const total = page.getByLabel("Total points", { exact: true });
      assert.ok(Number(await total.inputValue()) > 0);
      await total.fill("-1");
      assert.equal(
        await page
          .getByRole("button", { name: "Save", exact: true })
          .isDisabled(),
        true,
      );
      await total.fill("25.5");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.getByLabel("What-If grade", { exact: true }).waitFor();
      assert.match(
        await page
          .getByLabel("What-If grade", { exact: true })
          .locator(".scenario-delta")
          .innerText(),
        /^-\d+\.\d{2}%$/,
      );
      await page
        .getByRole("button", { name: "View All Assignments", exact: true })
        .last()
        .click();
      assert.equal(
        await page.locator('.assignment-group[data-open="true"]').count(),
        0,
      );
      assert.match(await page.locator(".summary").innerText(), /S1 overall/);
      await page
        .getByRole("heading", { name: "Q2 Grade", exact: true })
        .waitFor();
      await expandAssignmentGroups();
      assert.match(
        (await page.locator(".rows").allInnerTexts()).join("\n"),
        /-1\.25\/25\.5/,
      );
      assert.equal(
        await page.getByRole("button", { name: "Q1", exact: true }).count(),
        1,
      );
      assert.equal(
        await page.getByRole("button", { name: "Q2", exact: true }).count(),
        1,
      );
    },
  );
  await check("drop, undrop and reset", async () => {
    await page
      .getByLabel("Options for " + assignmentTitle, { exact: true })
      .click();
    await page
      .getByRole("button", { name: "Drop Assignment", exact: true })
      .click();
    await page.locator(".dropped").waitFor();
    assert.equal(await page.locator(".dropped").count(), 1);
    assert.equal(
      await page
        .locator(".dropped .row-text")
        .evaluate((el) => getComputedStyle(el).textDecorationLine),
      "none",
    );
    assert.equal(
      await page
        .locator(".dropped .score")
        .evaluate((el) => getComputedStyle(el).textDecorationLine),
      "line-through",
    );
    await page
      .getByLabel("Options for " + assignmentTitle, { exact: true })
      .click();
    await page
      .getByRole("button", { name: "Undrop Assignment", exact: true })
      .click();
    await page.locator(".dropped").waitFor({ state: "detached" });
    assert.equal(await page.locator(".dropped").count(), 0);
    await page
      .getByLabel("Options for " + assignmentTitle, { exact: true })
      .click();
    const reset = page.getByRole("button", {
      name: "Reset Assignment",
      exact: true,
    });
    assert.equal(await reset.isEnabled(), true);
    await reset.click();
    await page.waitForFunction(
      () =>
        ![...document.querySelectorAll(".rows")].some((el) =>
          el.textContent.includes("-1.25"),
        ),
    );
    assert.doesNotMatch(
      await page.locator(".rows").first().innerText(),
      /-1\.25|\/25\.5/,
    );
    assert.equal(await page.locator(".what-if").count(), 0);
    await page
      .getByLabel("Options for " + assignmentTitle, { exact: true })
      .click();
    assert.equal(await reset.isDisabled(), true);
    await page.keyboard.press("Escape");
  });
  await check("direct Add Grade, extra credit and removal", async () => {
    const assessments = page.locator(".assignment-group").filter({
      has: page.getByLabel("Assessments", { exact: true }),
    });
    const summary = assessments.getByLabel("Assessments", { exact: true });
    if ((await assessments.getAttribute("data-open")) === "true")
      await summary.click();
    await openAddGrade(page, "Assessments");
    await page
      .getByRole("dialog", { name: "Add Grade · Assessments" })
      .waitFor();
    assert.equal(await page.getByLabel("Category", { exact: true }).count(), 0);
    await page
      .getByLabel("Name", { exact: true })
      .fill("Synthetic extra credit");
    await page.getByLabel("Score", { exact: true }).fill("110.5");
    await page.getByLabel("Total points", { exact: true }).fill("100");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await assessments
      .getByText("Synthetic extra credit", { exact: true })
      .waitFor();
    assert.match(
      await assessments.locator(".assignment").first().innerText(),
      /Synthetic extra credit/,
    );
    assert.equal(
      await page.getByLabel("Added Grades", { exact: true }).count(),
      0,
    );
    const quarter = page.getByLabel("What-If quarter grade", { exact: true });
    assert.equal(
      await quarter.locator(".scenario-delta").innerText(),
      "+2.68%",
    );
    await expandAssignmentGroups();
    await page
      .getByLabel("Options for Synthetic extra credit", { exact: true })
      .click();
    await page
      .getByRole("button", { name: "Remove Grade", exact: true })
      .click();
    await page
      .getByText("Synthetic extra credit", { exact: true })
      .waitFor({ state: "detached" });
    assert.equal(
      await page.getByText("Synthetic extra credit", { exact: true }).count(),
      0,
    );
    await openAddGrade(page, "Assessments");
    const name = page.getByLabel("Name", { exact: true });
    assert.equal(await name.getAttribute("placeholder"), "What-if assignment");
    assert.equal(await name.inputValue(), "");
    const score = page.getByLabel("Score", { exact: true });
    assert.equal(await score.evaluate((input) => document.activeElement === input), true);
    await score.fill("5");
    const total = page.getByLabel("Total points", { exact: true });
    const add = page.getByRole("button", { name: "Add", exact: true });
    await total.fill("-1");
    assert.equal(await add.isDisabled(), true);
    await total.fill("0");
    await page.screenshot({ path: directory + "/what-if-extra-credit.png" });
    await add.click();
    const extraCredit = assessments.locator(".assignment").filter({
      hasText: "What-if assignment",
    });
    await extraCredit.waitFor();
    assert.match(await extraCredit.locator(".score").innerText(), /5\s*\/\s*0/);
    assert.equal(await quarter.locator(".scenario-delta").innerText(), "+1.75%");
    await extraCredit.getByLabel("Options for What-if assignment").click();
    await page.getByRole("button", { name: "Remove Grade", exact: true }).click();
    await extraCredit.waitFor({ state: "detached" });
  });
  await check("period scopes and named ungraded rows", async () => {
    await page.getByRole("button", { name: "Q1", exact: true }).click();
    await expandAssignmentGroups();
    await page.getByText("Upcoming assignment", { exact: true }).waitFor();
    assert.equal(
      await page
        .locator(".assignment")
        .filter({ has: page.getByText("Upcoming assignment", { exact: true }) })
        .locator(".score")
        .innerText(),
      "—",
    );
    assert.ok(
      (await page.locator(".rows").allInnerTexts())
        .join("\n")
        .includes("Not graded"),
    );
    await page.getByRole("button", { name: "Q2", exact: true }).click();
  });
  await check("final calculator and categories navigation", async () => {
    const courseOptions = page.getByLabel("Course options", { exact: true });
    const dialog = page.getByRole("dialog", {
      name: "Final grade",
      exact: true,
    });
    const current = dialog.getByLabel("Current grade (%)", { exact: true });
    const scroller = page.locator(".app-scroll");
    await expandAssignmentGroups();
    for (const [width, height] of [
      [320, 568],
      [1440, 900],
    ]) {
      await page.setViewportSize({ width, height });
      await scroller.evaluate((node) => (node.scrollTop = 40));
      await courseOptions.click();
      const scrollTop = await scroller.evaluate((node) => node.scrollTop);
      if (width === 320) assert.ok(scrollTop > 0);
      await page
        .locator(".menu[open]")
        .getByRole("button", { name: "Final Grade Calculator", exact: true })
        .click();
      await dialog.waitFor();
      assert.equal(
        await dialog.evaluate(
          (node) => node instanceof HTMLDialogElement && node.matches(":modal"),
        ),
        true,
      );
      assert.equal(
        await page.locator(".course-header h1").innerText(),
        "Assignments",
      );
      assert.equal(
        await page.locator('.pills button[aria-pressed="true"]').innerText(),
        "Q2",
      );
      await current.fill("80");
      await dialog.getByLabel("Target grade (%)", { exact: true }).fill("90");
      await dialog.getByLabel("Final weight (%)", { exact: true }).fill("20");
      await dialog.getByText("130%", { exact: true }).waitFor();
      const contained = await dialog.evaluate((node) => {
        const { left, right } = node.getBoundingClientRect();
        const background = document.querySelector(".app-scroll");
        return (
          document.documentElement.scrollWidth <= window.innerWidth &&
          background.scrollWidth <= background.clientWidth &&
          node.scrollWidth <= node.clientWidth &&
          left >= 0 &&
          right <= window.innerWidth
        );
      });
      assert.equal(contained, true, `horizontal overflow at ${width}px`);
      assert.equal(
        await scroller.evaluate((node) => node.scrollTop),
        scrollTop,
      );
      await dialog.getByLabel("Close dialog", { exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      await page
        .getByRole("heading", { name: "Assignments", exact: true })
        .waitFor();
      assert.equal(
        await scroller.evaluate((node) => node.scrollTop),
        scrollTop,
      );
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByLabel("Back", { exact: true }).click();
    const courseHeading = page.getByRole("heading", {
      name: "AP Biology",
      exact: true,
    });
    await courseHeading.waitFor();
    const resetCourse = page.locator(".summary").getByRole("button", {
      name: "Reset",
      exact: true,
    });
    assert.equal(await resetCourse.count(), 0);
    const assignment = page.locator(".recent-card .assignment").first();
    const score = assignment.locator(".score");
    const originalScore = await score.innerText();
    await assignment.locator(".menu summary").click();
    await page.getByRole("button", { name: "Edit Grade", exact: true }).click();
    await page.getByLabel("Score", { exact: true }).fill("4");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const whatIf = page.getByLabel("What-If grade", { exact: true });
    await whatIf.waitFor();
    const projected = await whatIf.locator(":scope > span").first().innerText();
    const projectedPercent = Number(projected.replace("%", ""));
    await page
      .locator(".detail-actions")
      .getByRole("button", { name: "Final Grade Calculator", exact: true })
      .click();
    assert.notEqual(Number(await current.inputValue()), projectedPercent);
    await dialog
      .getByRole("button", { name: `Use what-if (${projected})`, exact: true })
      .click();
    assert.equal(Number(await current.inputValue()), projectedPercent);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await courseHeading.waitFor();
    assert.equal(await resetCourse.isEnabled(), true);
    await resetCourse.click();
    await resetCourse.waitFor({ state: "detached" });
    assert.equal(await whatIf.count(), 0);
    assert.equal(await score.innerText(), originalScore);

    await courseOptions.click();
    await page.getByRole("button", { name: "Categories", exact: true }).click();
    await page.getByText("30% weight", { exact: true }).waitFor();
    await page.getByText("70% weight", { exact: true }).waitFor();
    await page.getByLabel("Close course", { exact: true }).click();
    await page
      .locator(".courses")
      .getByRole("button", { name: /AP Biology/ })
      .waitFor();
  });

  await check(
    "phone layout, dark mode, personal URL and installation help",
    async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      assert.equal(
        await page.getByLabel("Website address", { exact: true }).inputValue(),
        base,
      );
      await setTheme(page, "dark");
      await page.screenshot({ path: directory + "/profile-dark.png" });
      await page
        .getByRole("button", { name: "Add to Home Screen", exact: true })
        .click();
      await page
        .getByRole("heading", { name: "iPhone / iPad", exact: true })
        .waitFor();
      await page
        .getByRole("heading", { name: "Android", exact: true })
        .waitFor();
      await page.getByLabel("Close dialog", { exact: true }).click();
      await page.setViewportSize({ width: 320, height: 693 });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      await page.screenshot({ path: directory + "/profile-small-dark.png" });
      await page.setViewportSize({ width: 390, height: 844 });
    },
  );
  await check(
    "Settings update check reports current version and offline state",
    async () => {
      await context.setOffline(false);
      await page.waitForFunction(() => navigator.onLine);
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.evaluate(() => {
        const prototype = ServiceWorkerRegistration.prototype;
        const update = prototype.update;
        prototype.update = () => new Promise((resolve) => {
          window.finishHeldShellCheck = () => {
            prototype.update = update;
            resolve(undefined);
          };
        });
      });
      const started = performance.now();
      await page
        .getByRole("button", { name: "Check for updates", exact: true })
        .click();
      await page.getByText("You’re up to date.", { exact: true }).waitFor({ timeout: 2000 });
      console.log(`Synthetic update check with the shell check held: ${Math.round(performance.now() - started)} ms.`);
      await page.waitForFunction(() => typeof window.finishHeldShellCheck === "function");
      await page.evaluate(() => window.finishHeldShellCheck());
      const feedback = await page.locator(".update-result").evaluate((node) => {
        const card = node.closest(".settings-card");
        const bounds = card.getBoundingClientRect();
        const title = card
          .querySelector(".app-update-copy > strong")
          .getBoundingClientRect();
        const action = card
          .querySelector(".update-action")
          .getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(node);
        const lines = Array.from(range.getClientRects());
        return {
          contained: lines.every(
            (line) =>
              line.top >= bounds.top &&
              line.bottom <= bounds.bottom &&
              line.left >= bounds.left &&
              line.right <= bounds.right,
          ),
          tight: lines[0].top - title.bottom < 7,
          clearOfButton: lines.every(
            (line) => line.right <= action.left || line.top >= action.bottom,
          ),
          targetHeight: action.height,
        };
      });
      assert.deepEqual(feedback, {
        contained: true,
        tight: true,
        clearOfButton: true,
        targetHeight: 44,
      });
      const timedContext = await browser.newContext({
        viewport: { width: 390, height: 844 },
        ignoreHTTPSErrors: true,
        isMobile: true,
        hasTouch: true,
        reducedMotion: "reduce",
        storageState: await context.storageState(),
      });
      try {
        const timedPage = await timedContext.newPage();
        await timedPage.clock.install();
        await timedPage.goto(base);
        await timedPage.locator(".courses").waitFor();
        await timedPage
          .getByRole("button", { name: "Settings", exact: true })
          .click();
        await timedPage.evaluate(() => {
          const fetch = window.fetch;
          window.fetch = async (url, options) => {
            if (url === "/api/releases/latest") {
              window.fetch = fetch;
              await new Promise((resolve) => setTimeout(resolve, 3500));
            }
            return fetch(url, options);
          };
        });
        const checkButton = timedPage.getByRole("button", {
          name: "Check for updates",
          exact: true,
        });
        let releaseRequests = 0;
        const countReleaseRequest = (request) => {
          if (new URL(request.url()).pathname === "/api/releases/latest")
            releaseRequests++;
        };
        timedPage.on("request", countReleaseRequest);
        try {
          await checkButton.click();
          await timedPage
            .getByText("Checking for updates…", { exact: true })
            .waitFor();
          assert.equal(await checkButton.getAttribute("aria-disabled"), "true");
          await checkButton.dispatchEvent("click");
          await checkButton.dispatchEvent("click");
          await timedPage.clock.runFor(3_600);
          await timedPage
            .getByText("You’re up to date.", { exact: true })
            .waitFor();
          assert.equal(releaseRequests, 1);
        } finally {
          timedPage.off("request", countReleaseRequest);
        }
        await timedPage.evaluate(() => {
          const fetch = window.fetch;
          window.fetch = (url, options) => {
            if (url !== "/api/releases/latest") return fetch(url, options);
            window.fetch = fetch;
            return new Promise((_, reject) => {
              const signal = options.signal;
              signal.addEventListener("abort", () => reject(signal.reason), {
                once: true,
              });
            });
          };
        });
        await checkButton.click();
        await timedPage
          .getByText("Checking for updates…", { exact: true })
          .waitFor();
        await timedPage.clock.runFor(12_200);
        await timedPage
          .getByText("The update check timed out. Try again.", { exact: true })
          .waitFor();
        await timedContext.setOffline(true);
        await checkButton.click();
        await timedPage
          .getByText("Checking for updates…", { exact: true })
          .waitFor();
        const offlineResult = timedPage.getByText(
          "Couldn’t check for updates. Try again later.",
          { exact: true },
        );
        for (const step of [500, 1000, 2000, 3200]) {
          await new Promise((resolve) => setTimeout(resolve, 25));
          await timedPage.clock.runFor(step);
          if (await offlineResult.isVisible()) break;
        }
        await offlineResult.waitFor();
      } finally {
        await timedContext.close();
      }
    },
  );
  await check(
    "official release pending, stalled and unavailable states",
    async () => {
      const release = async (value) =>
        fetch(base + "/api/fixture/release", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(value),
        });
      const stateContext = await browser.newContext({
        viewport: { width: 390, height: 844 },
        ignoreHTTPSErrors: true,
        reducedMotion: "reduce",
        storageState: await context.storageState(),
      });
      try {
        const statePage = await stateContext.newPage();
        await statePage.clock.install();
        await statePage.goto(base);
        await statePage.locator(".courses").waitFor();
        await statePage
          .getByRole("button", { name: "Settings", exact: true })
          .click();
        for (const [value, message] of [
          [
            { version: "0.99.0", publishedAt: new Date().toISOString() },
            "Update available:",
          ],
          [
            {
              version: "0.99.0",
              publishedAt: new Date(Date.now() - 72 * 3600000).toISOString(),
            },
            "Update stalled:",
          ],
          [
            { version: "0.1.3", failure: true },
            "Couldn’t check official releases",
          ],
        ]) {
          await release(value);
          await statePage
            .getByRole("button", { name: "Check for updates", exact: true })
            .click();
          if (value.failure) {
            await statePage
              .getByText("Checking for updates…", { exact: true })
              .waitFor();
            const failed = statePage
              .getByRole("status")
              .filter({ hasText: message });
            for (const step of [500, 1000, 2000, 3200]) {
              await new Promise((resolve) => setTimeout(resolve, 25));
              await statePage.clock.runFor(step);
              if (await failed.isVisible()) break;
            }
          }
          await statePage
            .getByRole("status")
            .filter({ hasText: message })
            .waitFor();
        }
      } finally {
        await stateContext.close();
        await release({ version: "0.1.3" });
      }
    },
  );
  await check(
    "Settings update check dispatches configured workflows and links personal copies",
    async () => {
      const updatesContext = await browser.newContext({
        viewport: { width: 390, height: 844 },
        ignoreHTTPSErrors: true,
        isMobile: true,
        hasTouch: true,
        reducedMotion: "reduce",
      });
      const page = await updatesContext.newPage();
      page.setDefaultTimeout(8_000);
      await page.clock.install();
      const workflowUrl =
        "https://github.com/example/gradeviewer/actions/workflows/gradeviewer-update.yml";
      const resultUrl = workflowUrl + "?query=event%3Aworkflow_dispatch";
      const release = base + "/api/fixture/release";
      let configured = true;
      let githubFlow = false;
      let githubApproved = false;
      let githubCodeRequests = 0;
      let failing = false;
      let dispatchGate;
      let dispatchStatus = "dispatched";
      let workflow = { state: "running" };
      let statusReads = 0;
      let onStatusRead;
      const paths = ["index.html", "sw.js", "installation.json"].map((file) =>
        resolve(assets, file),
      );
      const originals = await Promise.all(paths.map((path) => readFile(path)));
      const dispatches = [];
      await page.exposeFunction("updateFixture", (path, method, body) => {
        if (path === "/api/status") return {
          configured: configured || githubApproved,
          workflowUrl,
          ...(githubFlow && { github: {
            repository: "example/gradeviewer",
            installUrl: "https://github.com/apps/gradeviewer-test/introduce",
            connected: githubApproved,
          }}),
        };
        if (path === "/api/updates/connect" || path === "/api/updates/authorize") {
          assert.equal(method, "POST");
          if (path === "/api/updates/connect") githubCodeRequests++;
          return { status: 200, json: githubApproved ? { state: "connected" } : {
            state: "pending", code: "TEST-CODE", interval: 5000, expires: Date.now() + 900_000,
          }};
        }
        if (path === "/api/updates/dispatch") {
          dispatches.push({ method, body: JSON.parse(body) });
          const response = failing
            ? { status: 500, json: { error: "requestFailed" } }
            : {
                status: 200,
                json: { status: dispatchStatus, workflowUrl: resultUrl },
              };
          return dispatchGate ? dispatchGate.then(() => response) : response;
        }
        assert.equal(method, "GET");
        statusReads++;
        onStatusRead?.();
        return { status: 200, json: workflow };
      });
      await page.addInitScript(() => {
        const original = window.fetch;
        window.fetch = async (path, options) => {
          if (path === "/api/status" || path === "/api/refresh/start") {
            const response = await original(path, options);
            if (!response.ok) return response;
            const body = await response.json();
            const status = path === "/api/status" ? body : body.status;
            if (status?.authenticated)
              status.updateDispatch = await window.updateFixture("/api/status");
            return Response.json(body);
          }
          if (
            path === "/api/updates/status" ||
            path === "/api/updates/dispatch" ||
            path === "/api/updates/connect" ||
            path === "/api/updates/authorize"
          ) {
            options.signal?.throwIfAborted();
            const reply = await window.updateFixture(
              path,
              options.method,
              options.body,
            );
            options.signal?.throwIfAborted();
            return Response.json(reply.json, { status: reply.status });
          }
          return original(path, options);
        };
      });
      const statusRead = () =>
        new Promise((resolve) => {
          onStatusRead = resolve;
        });
      const nextTick = async () => {
        await Promise.all([statusRead(), page.clock.fastForward(15_000)]);
      };
      const settings = async () => {
        await page.locator(".courses").waitFor();
        await page
          .getByRole("button", { name: "Settings", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Lock app", exact: true })
          .waitFor();
      };
      try {
        const login = await updatesContext.request.post(base + "/api/login", {
          headers: { Origin: base },
          data: { password: "synthetic-owner-password-for-tests-only" },
        });
        assert.ok(login.ok());
        await page.goto(base);
        await settings();
        await page.waitForFunction(
          () => navigator.serviceWorker.controller !== null,
        );
        await context.request.post(release, { data: { version: "0.99.0" } });
        const copy = page.locator(".app-update-copy");
        const action = copy.locator(".update-action");
        const version = (
          await (await context.request.get(base + "/installation.json")).json()
        ).version;
        await page.clock.fastForward(240_000);
        assert.equal(statusReads, 0);
        await page.locator(".app-update-row").screenshot({ path: directory + "/settings-before-update.png" });
        let releaseDispatch;
        dispatchGate = new Promise((resolve) => { releaseDispatch = resolve; });
        const clicked = performance.now();
        await action.click();
        await copy.getByText("Starting update to 0.99.0…", { exact: true }).waitFor({ timeout: 2000 });
        console.log(`Synthetic update found with GitHub dispatch held: ${Math.round(performance.now() - clicked)} ms.`);
        releaseDispatch();
        dispatchGate = undefined;
        await copy.getByText("Updating to 0.99.0…", { exact: true }).waitFor();
        assert.equal(await action.getAttribute("aria-busy"), "true");
        assert.equal(await action.getAttribute("aria-disabled"), "true");
        assert.equal(
          await page.locator(".app-update-icon .loading-indicator").count(),
          1,
        );
        assert.deepEqual(dispatches, [
          {
            method: "POST",
            body: { channel: "stable", currentVersion: version },
          },
        ]);
        assert.equal(await copy.getByRole("link").count(), 0);
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "hidden",
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await page.clock.fastForward(30_000);
        assert.equal(statusReads, 0);
        await updatesContext.setOffline(true);
        await page.waitForFunction(() => !navigator.onLine);
        await page.evaluate(() => {
          Reflect.deleteProperty(document, "visibilityState");
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await page.clock.fastForward(30_000);
        assert.equal(statusReads, 0);
        workflow = { state: "failed", updatedAt: new Date(0).toISOString() };
        await Promise.all([statusRead(), updatesContext.setOffline(false)]);
        assert.equal(await action.getAttribute("aria-busy"), "true");
        workflow = { state: "running" };
        await nextTick();
        assert.equal(statusReads, 2);
        workflow = { state: "failed" };
        await nextTick();
        await copy.getByText(/Update couldn’t finish/).waitFor();
        assert.equal(await action.getAttribute("aria-busy"), "false");
        await page.clock.fastForward(30_000);
        assert.equal(statusReads, 3);

        failing = true;
        await action.click();
        await copy.getByText(/The update workflow is unavailable/).waitFor();
        const manual = copy.getByRole("link", { name: "Run update on GitHub" });
        assert.equal(await manual.getAttribute("href"), workflowUrl);
        assert.equal(dispatches.length, 2);

        failing = false;
        dispatchStatus = "alreadyRunning";
        await action.click();
        await copy.getByText("Updating to 0.99.0…", { exact: true }).waitFor();
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "hidden",
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await page.clock.fastForward(240_000);
        await copy
          .getByText(
            "Update 0.99.0 is taking longer than expected. Check again in a minute.",
            { exact: true },
          )
          .waitFor();
        assert.equal(statusReads, 3);

        configured = false;
        await page.reload();
        await settings();
        await page
          .locator(".settings-provider summary .connection", {
            hasText: "Connected",
          })
          .waitFor();
        await page.evaluate(() => {
          const original = ServiceWorkerRegistration.prototype.update;
          ServiceWorkerRegistration.prototype.update = async function () {
            ServiceWorkerRegistration.prototype.update = original;
            throw new DOMException(
              "Synthetic shell refresh failure",
              "NetworkError",
            );
          };
        });
        await action.click();
        await manual.waitFor();
        for (const width of [320, 390, 1280]) {
          await page.setViewportSize({ width, height: 844 });
          for (const theme of ["light", "dark"]) {
            await setTheme(page, theme);
            await action.click();
            await manual.waitFor();
            const bounds = await manual.evaluate((node) => {
              const link = node.getBoundingClientRect();
              const row = node
                .closest(".app-update-row")
                .getBoundingClientRect();
              const result =
                node.previousElementSibling.getBoundingClientRect();
              return {
                contained:
                  link.left >= row.left &&
                  link.right <= row.right &&
                  link.top >= result.bottom &&
                  link.bottom <= row.bottom,
                height: link.height,
              };
            });
            assert.equal(bounds.contained, true);
            assert.ok(bounds.height >= 44);
            assert.equal(await manual.getAttribute("href"), workflowUrl);
            assert.equal(
              await manual.getAttribute("rel"),
              "noopener noreferrer",
            );
          }
        }
        assert.equal(dispatches.length, 3);
        assert.equal(statusReads, 3);

        githubFlow = true;
        await page.reload();
        await settings();
        await copy.getByRole("button", { name: "Connect GitHub", exact: true }).waitFor();
        await page.locator(".app-update-row").screenshot({ path: directory + "/github-update-settings.png" });
        await action.click();
        const connect = page.getByRole("dialog", { name: "Connect GitHub", exact: true });
        await connect.waitFor();
        const installUrl = "https://github.com/apps/gradeviewer-test/introduce";
        assert.equal(
          await connect.getByRole("link", { name: "Install on GitHub" }).getAttribute("href"),
          installUrl,
        );
        await connect.screenshot({ path: directory + "/github-update-connect.png" });
        await updatesContext.route(installUrl, (route) =>
          route.fulfill({ contentType: "text/html", body: "<h1>Installation fixture</h1>" }),
        );
        const [installPage] = await Promise.all([
          updatesContext.waitForEvent("page"),
          connect.getByRole("link", { name: "Install on GitHub", exact: true }).click(),
        ]);
        await installPage.getByRole("heading", { name: "Installation fixture" }).waitFor();
        await page.bringToFront();
        await connect.getByText("Only select repositories", { exact: true }).waitFor();
        assert.equal(await connect.getByText("TEST-CODE", { exact: true }).count(), 0);
        assert.equal(githubCodeRequests, 0);
        await connect.screenshot({ path: directory + "/github-update-install-in-progress.png" });
        await installPage.close();
        await connect.getByRole("button", { name: "Get approval code", exact: true }).click();
        await connect.getByText("TEST-CODE", { exact: true }).waitFor();
        assert.equal(githubCodeRequests, 1);
        await connect.screenshot({ path: directory + "/github-update-code.png" });
        await updatesContext.route("https://github.com/login/device", (route) =>
          route.fulfill({ contentType: "text/html", body: "<button>Authorize</button>" }),
        );
        const [devicePage] = await Promise.all([
          updatesContext.waitForEvent("page"),
          connect.getByRole("link", { name: "Copy code and open GitHub" }).click(),
        ]);
        await devicePage.getByRole("button", {name: "Authorize"}).click();
        githubApproved = true;
        await devicePage.close();
        await page.clock.fastForward(5000);
        await connect.waitFor({ state: "hidden" });
        await copy.getByText("Updating to 0.99.0…", { exact: true }).waitFor();
        await page.locator(".app-update-row").screenshot({ path: directory + "/settings-updating.png" });
        assert.equal(dispatches.length, 4);
        githubApproved = false;
        await page.reload();
        await settings();
        await copy.getByRole("button", { name: "Connect GitHub", exact: true }).click();
        githubApproved = true;
        await connect.getByRole("button", { name: "Get approval code", exact: true }).click();
        await copy.getByText("Updating to 0.99.0…", { exact: true }).waitFor();
        assert.equal(dispatches.length, 5);
        await page
          .getByRole("button", { name: "Lock app", exact: true })
          .click();
        await page.getByLabel("App password", { exact: true }).waitFor();
        await page.clock.fastForward(30_000);
        assert.equal(statusReads, 3);
        await page
          .getByLabel("App password", { exact: true })
          .fill("synthetic-owner-password-for-tests-only");
        await page
          .getByRole("button", { name: "Unlock app", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Lock app", exact: true })
          .waitFor();
        await action.click();
        await copy.getByText("Updating to 0.99.0…", { exact: true }).waitFor();
        workflow = { state: "succeeded" };
        await nextTick();
        await copy.getByText("Deploying 0.99.0…", { exact: true }).waitFor();
        await page.locator(".app-update-row").screenshot({ path: directory + "/settings-deploying.png" });
        assert.equal(await action.getAttribute("aria-busy"), "true");
        assert.equal(await copy.getByRole("link").count(), 0);

        await writeFile(
          paths[0],
          originals[0]
            .toString()
            .replace(
              "</head>",
              '<meta name="synthetic-progress" content="ready"></head>',
            ),
        );
        execFileSync(
          process.execPath,
          [resolve("scripts/service-worker.mjs")],
          { cwd: directory },
        );
        await writeFile(
          paths[2],
          JSON.stringify({ version: "0.99.0", automation: "installed" }),
        );
        const expectedWorker = await readFile(paths[1], "utf8");
        const servedBy = Date.now() + 8_000;
        for (;;) {
          const [script, index] = await Promise.all([
            context.request.get(base + "/sw.js"),
            context.request.get(base + "/"),
          ]);
          if (
            (await script.text()) === expectedWorker &&
            (await index.text()).includes('name="synthetic-progress"')
          )
            break;
          assert.ok(Date.now() < servedBy, "Wrangler did not serve the new app shell");
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        await page.clock.fastForward(3000);
        await copy.getByText(/Updated automatically/).waitFor();
        assert.equal(await copy.getByRole("button", { name: "Update now" }).count(), 0);
        assert.equal(await copy.getByRole("link").count(), 0);
        await page.clock.fastForward(240_000);
        assert.equal(statusReads, 4);
      } finally {
        await Promise.all(
          paths.map((path, index) => writeFile(path, originals[index])),
        );
        await updatesContext.close();
        await context.request.post(release, { data: { version: "0.1.3" } });
      }
    },
  );
  await check(
    "failed credential replacement retains current connection and local data",
    async () => {
      const before = await page.evaluate(async () => {
        const r = indexedDB.open("gradeviewer");
        return new Promise((resolve) => {
          r.onsuccess = () => {
            const q = r.result
              .transaction("state")
              .objectStore("state")
              .get("active");
            q.onsuccess = () => resolve(JSON.stringify(q.result));
          };
        });
      });
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await openConnection(page, "Schoology");
      await page
        .getByRole("button", { name: "Update connection", exact: true })
        .click();
      await page
        .getByLabel("Schoology API key", { exact: true })
        .fill("fixture-other");
      await page
        .getByLabel("Schoology API secret", { exact: true })
        .fill("fixture-secret");
      await page
        .getByRole("button", { name: "Connect Schoology", exact: true })
        .click();
      await page
        .getByText(
          "Disconnect before connecting a different Schoology account.",
          { exact: true },
        )
        .first()
        .waitFor();
      const status = await (
        await context.request.get(base + "/api/status")
      ).json();
      assert.equal(status.connected, true);
      assert.equal(status.account, "sample-student");
      const after = await page.evaluate(async () => {
        const r = indexedDB.open("gradeviewer");
        return new Promise((resolve) => {
          r.onsuccess = () => {
            const q = r.result
              .transaction("state")
              .objectStore("state")
              .get("active");
            q.onsuccess = () => resolve(JSON.stringify(q.result));
          };
        });
      });
      assert.equal(after, before);
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
    },
  );
  await check(
    "reload keeps session, connection and local scenarios",
    async () => {
      await page.reload();
      await page
        .locator(".courses")
        .getByRole("button", { name: /AP Biology/ })
        .waitFor();
      await page
        .locator(".courses")
        .getByRole("button", { name: /AP Biology/ })
        .click();
      await page
        .getByLabel("Options for " + assignmentTitle, { exact: true })
        .click();
      await page
        .getByRole("button", { name: "Edit Grade", exact: true })
        .click();
      await page.getByLabel("Score", { exact: true }).fill("102.25");
      await page.getByLabel("Total points", { exact: true }).fill("110.5");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.getByLabel("What-If grade", { exact: true }).waitFor();
      await page.reload();
      await page
        .locator(".courses")
        .getByRole("button", { name: /AP Biology/ })
        .waitFor();
      await page
        .locator(".courses")
        .getByRole("button", { name: /AP Biology/ })
        .click();
      assert.match(
        await page.locator(".rows").first().innerText(),
        /102\.25\/110\.5/,
      );
      await page.getByLabel("Close course", { exact: true }).click();
    },
  );
  await check(
    "interrupted local activation recovers the prepared snapshot on reload",
    async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await openConnection(page, "Schoology");
      await page
        .getByRole("button", { name: "Update connection", exact: true })
        .click();
      await page
        .getByLabel("Schoology API key", { exact: true })
        .fill("fixture");
      await page
        .getByLabel("Schoology API secret", { exact: true })
        .fill("fixture-secret");
      await page.evaluate(() => {
        const original = IDBObjectStore.prototype.put;
        let failed = false;
        IDBObjectStore.prototype.put = function (value, key) {
          if (key === "active" && !failed) {
            failed = true;
            throw new DOMException(
              "Synthetic storage interruption",
              "QuotaExceededError",
            );
          }
          return original.call(this, value, key);
        };
      });
      await page
        .getByRole("button", { name: "Connect Schoology", exact: true })
        .click();
      await page
        .getByText(
          "Your browser could not save grades. Free some storage and retry.",
          { exact: true },
        )
        .first()
        .waitFor();
      const pending = await page.evaluate(async () => {
        const request = indexedDB.open("gradeviewer");
        return new Promise((resolve) => {
          request.onsuccess = () => {
            const get = request.result
              .transaction("state")
              .objectStore("state")
              .get("pending");
            get.onsuccess = () => resolve(!!get.result);
          };
        });
      });
      assert.equal(pending, true);
      await page.reload();
      await page
        .locator(".courses")
        .getByRole("button", { name: /AP Biology/ })
        .waitFor();
      await page
        .locator(".courses")
        .getByRole("button", { name: /AP Biology/ })
        .click();
      assert.match(await page.locator(".rows").first().innerText(), /102.25/);
      await page.getByLabel("Close course", { exact: true }).click();
    },
  );
  await check(
    "Worker process restart preserves encrypted vault and sessions",
    async () => {
      await stop();
      await start();
      await page.reload();
      await page
        .locator(".courses")
        .getByRole("button", { name: /AP Biology/ })
        .waitFor();
      assert.equal(
        (await (await context.request.get(base + "/api/status")).json())
          .connected,
        true,
      );
    },
  );
  await check(
    "previously unlocked browser shows one offline Grades strip and keeps saved Schoology Settings",
    async () => {
      await page.evaluate(async () => {
        await navigator.serviceWorker.register("/sw.js");
        await navigator.serviceWorker.ready;
      });

      await page.waitForFunction(
        () => !document.querySelector(".desktop-refresh")?.disabled,
      );
      const schoology = page.locator(".settings-provider > summary", {
        hasText: "Schoology",
      });
      const strip = page.locator('.refresh-status.offline[role="status"]');
      const retry = strip.getByRole("button", { name: "Retry", exact: true });
      const grades = page.getByRole("button", { name: "Grades", exact: true });
      const settings = page.getByRole("button", {
        name: "Settings",
        exact: true,
      });
      await context.setOffline(true);
      await page.reload();
      await page
        .locator(".courses")
        .getByRole("button", { name: /AP Biology/ })
        .waitFor();
      assert.equal(await page.locator(".course").count(), 5);
      assert.equal(await page.locator(".gate").count(), 0);
      await strip
        .getByText("Showing saved grades.", { exact: true })
        .waitFor();
      assert.equal(await page.locator(".refresh-status").count(), 1);
      assert.equal(await page.locator(".notice").count(), 0);
      assert.equal(await page.getByRole("alert").count(), 0);
      const hit = await retry.boundingBox();
      assert.ok(hit.width >= 44 && hit.height >= 44);
      await page.keyboard.press("Tab");
      await retry.focus();
      assert.deepEqual(
        await retry.evaluate((node) => {
          const style = getComputedStyle(node);
          return [style.outlineStyle, style.borderRadius];
        }),
        ["solid", "8px"],
      );
      await retry.tap();
      assert.equal(
        await retry.evaluate((node) => getComputedStyle(node).outlineStyle),
        "none",
      );
      await settings.click();
      await schoology
        .locator('[data-health="neutral"]')
        .getByText("Offline", { exact: true })
        .waitFor();
      assert.equal(await page.locator(".notice.offline").count(), 0);
      await schoology.click();
      await page.getByText(/Your Schoology connection is saved/).waitFor();
      assert.equal(
        await page.getByLabel("Schoology API key", { exact: true }).count(),
        0,
      );
      await grades.click();
      await context.setOffline(false);
      await page.waitForFunction(() => navigator.onLine);
      await retry.focus();
      await retry.press("Enter");
      await strip.waitFor({ state: "hidden" });
      assert.ok(
        await page.evaluate(() =>
          document.activeElement.matches("h1, .desktop-refresh"),
        ),
      );
      await settings.click();
      await schoology
        .locator('[data-health="connected"]')
        .getByText("Connected", { exact: true })
        .waitFor();

      await failNextFetch(page, "/api/refresh/start");
      await page
        .locator(".app-actions")
        .getByRole("button", { name: "Refresh grades", exact: true })
        .click();
      await schoology
        .locator('[data-health="neutral"]')
        .getByText("Offline", { exact: true })
        .waitFor();
      assert.equal(await page.evaluate(() => navigator.onLine), true);
      assert.equal(await page.locator(".notice.offline").count(), 0);
      await grades.click();
      await strip.waitFor();
      assert.equal(await page.getByRole("alert").count(), 0);
      await retry.click();
      await strip.waitFor({ state: "hidden" });

      await settings.click();
      await failNextFetch(page, "/api/refresh/start", 503);
      await page.locator(".app-actions")
        .getByRole("button", { name: "Refresh grades", exact: true }).click();
      await schoology.locator('[data-health="neutral"]')
        .getByText("Unavailable", { exact: true }).waitFor();
      assert.equal(await page.locator(".notice.error").count(), 0);
      await grades.click();
      await page.locator(".refresh-status").getByText("Showing saved grades.").waitFor();
      await page.locator(".refresh-status").getByRole("button", { name: "Retry" }).click();
      await page.locator(".refresh-status").waitFor({ state: "hidden" });
    },
  );
  await check(
    "uncached Grades shows a single calm connectivity gate",
    async () => {
      const blank = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 320, height: 568 },
        serviceWorkers: "block",
      });
      try {
        const offline = await blank.newPage();
        const start = /\/api\/(?:status|refresh\/start)$/;
        await offline.route(start, (route) => route.abort("failed"));
        await offline.goto(base);
        const gate = offline.locator('.gate.offline[role="status"]');
        await gate
          .getByRole("heading", { name: "Can’t connect right now" })
          .waitFor();
        assert.equal(
          await offline
            .locator(".notice, .refresh-status, [role=alert]")
            .count(),
          0,
        );
        await offline.unroute(start);
        await gate.getByRole("button", { name: "Retry", exact: true }).click();
        await offline.getByLabel("App password", { exact: true }).waitFor();
      } finally {
        await blank.close();
      }
    },
  );
  await check("service worker caches shell only", async () => {
    const urls = await page.evaluate(async () => {
      const values = [];
      for (const key of await caches.keys())
        for (const req of await (await caches.open(key)).keys())
          values.push(req.url);
      return values;
    });
    assert.ok(urls.length > 3);
    assert.equal(
      urls.some((u) => u.includes("/api/")),
      false,
    );
    assert.equal(
      await page.evaluate(() => document.cookie.includes("gradeviewer")),
      false,
    );
  });
  await check(
    "controlled service-worker update retains local changes",
    async () => {
      const indexPath = resolve(assets, "index.html");
      const originalIndex = await readFile(indexPath, "utf8");
      const installationPath = resolve(assets, "installation.json");
      const originalInstallation = await readFile(installationPath, "utf8");
      if (group === "updates") {
        await page.getByRole("button", { name: "Grades", exact: true }).click();
        await page
          .locator(".courses")
          .getByRole("button", { name: /AP Biology/ })
          .click();
        await page.locator(".assignment-main").first().click();
        await page.getByLabel("Score", { exact: true }).fill("102.25");
        await page.getByLabel("Total points", { exact: true }).fill("110.5");
        await page.getByRole("button", { name: "Save", exact: true }).click();
        await page.getByLabel("What-If grade", { exact: true }).waitFor();
        await page.getByLabel("Close course", { exact: true }).click();
      }
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await openConnection(page, "Schoology");
      await page
        .getByRole("button", { name: "Update connection", exact: true })
        .click();
      await page
        .getByLabel("Schoology API key", { exact: true })
        .fill("fixture-unsaved");
      const otherTab = await context.newPage();
      await otherTab.goto(base);
      await otherTab
        .locator(".courses")
        .getByRole("button", { name: /AP Biology/ })
        .waitFor();
      const firstVisit = await browser.newContext({
        ignoreHTTPSErrors: true,
        storageState: await context.storageState(),
      });
      let freshPage = await firstVisit.newPage();
      await freshPage.clock.install();
      const homeScreenURL = base + "/?from=home-screen";
      const staleEndpoint = base + "/api/fixture/stale-navigation";
      try {
        assert.ok((await context.request.post(staleEndpoint, { data: { html: originalIndex } })).ok());
        await freshPage.goto(homeScreenURL);
        await freshPage
          .locator(".courses")
          .getByRole("button", { name: /AP Biology/ })
          .waitFor();
        await freshPage.waitForFunction(
          () => !!navigator.serviceWorker.controller,
        );
        const oldClient = await firstVisit.newPage();
        await oldClient.goto(homeScreenURL);
        await oldClient.waitForFunction(() => !!navigator.serviceWorker.controller);
        await oldClient.evaluate(async () => (await navigator.serviceWorker.ready).update());
        await freshPage.evaluate(async () => (await navigator.serviceWorker.ready).update());
        await writeFile(
          indexPath,
          originalIndex
            .replace(
              "</head>",
              '<meta name="synthetic-update" content="verified"/></head>',
            ),
        );
        execFileSync(process.execPath, [resolve("scripts/service-worker.mjs")], {
          cwd: directory,
        });
        await writeFile(
          installationPath,
          JSON.stringify({ ...JSON.parse(originalInstallation), automation: "installed" }),
        );
        await freshPage.bringToFront();
        await freshPage.evaluate(() => {
          window.originalController = navigator.serviceWorker.controller;
        });
        await freshPage.clock.fastForward(60_000);
        await freshPage.waitForFunction(() =>
          navigator.serviceWorker.controller !== window.originalController,
          undefined, { timeout: 8000 });
        assert.equal(await freshPage.locator(".update, [aria-label='App update']").count(), 0);
        assert.equal(await freshPage.locator('meta[name="synthetic-update"]').count(), 0);
        await firstVisit.setOffline(true);
        await freshPage.close();
        assert.equal(await oldClient.locator('meta[name="synthetic-update"]').count(), 0);
        freshPage = await firstVisit.newPage();
        await freshPage.goto(homeScreenURL);
        assert.equal(
          await freshPage.locator('meta[name="synthetic-update"]').evaluateAll(
            ([marker]) => marker?.getAttribute("content"),
          ),
          "verified",
        );
        await freshPage
          .locator(".courses")
          .getByRole("button", { name: /AP Biology/ })
          .waitFor();
        assert.equal(freshPage.url(), homeScreenURL);
        await firstVisit.setOffline(false);
        assert.equal(
          await freshPage
            .getByRole("complementary", { name: "App update" })
            .count(),
          0,
        );
        await freshPage.getByRole("button", { name: "Settings", exact: true }).click();
        await freshPage
          .getByRole("button", { name: "Check for updates", exact: true })
          .click();
        await freshPage.getByText("You’re up to date.", { exact: true }).waitFor();
        await freshPage.locator(".app-update-row").screenshot({ path: directory + "/settings-after-update.png" });

        await otherTab
          .getByRole("button", { name: "Settings", exact: true })
          .click();
        await otherTab.evaluate(async () => (await navigator.serviceWorker.ready).update());
        await otherTab.getByText(/Updated automatically/).waitFor();
        await otherTab.reload();
        assert.equal(
          await otherTab
            .locator('meta[name="synthetic-update"]')
            .getAttribute("content"),
          "verified",
        );
        assert.equal(
          await page.locator('meta[name="synthetic-update"]').count(),
          0,
        );

        assert.equal(
          await page
            .getByLabel("Schoology API key", { exact: true })
            .inputValue(),
          "fixture-unsaved",
        );
        await page.getByText(/Updated automatically/).waitFor();
        assert.equal(await page.getByRole("button", { name: "Update now" }).count(), 0);
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        await page.getByRole("button", { name: "Grades", exact: true }).click();
        assert.equal(await page.getByRole("complementary", { name: "App update" }).count(), 0);
        await page.reload();
        assert.equal(
          await page
            .locator('meta[name="synthetic-update"]')
            .getAttribute("content"),
          "verified",
        );
        await page
          .locator(".courses")
          .getByRole("button", { name: /AP Biology/ })
          .waitFor();
        await page
          .locator(".courses")
          .getByRole("button", { name: /AP Biology/ })
          .click();
        assert.match(await page.locator(".rows").first().innerText(), /102.25/);
        await page.getByLabel("Close course", { exact: true }).click();
      } finally {
        await writeFile(installationPath, originalInstallation);
        await context.request.post(staleEndpoint, { data: {} });
        await otherTab.close();
        await firstVisit.close();
      }
    },
  );
  await check(
    "failure retains records and Settings/Retry remain usable",
    async () => {
      await context.request.post(base + "/api/fixture/failure", {
        data: { enabled: true },
      });
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page
        .locator(".app-actions button:not([disabled])", {
          hasText: "Refresh grades",
        })
        .waitFor();
      await page
        .getByRole("button", { name: "Refresh grades", exact: true })
        .click();
      await page
        .getByText("Schoology is unavailable. Your saved data is retained.", {
          exact: true,
        })
        .waitFor();
      const schoology = page.locator(".settings-provider").filter({
        has: page.locator("summary").filter({ hasText: "Schoology" }),
      });
      assert.equal(
        await schoology.locator("summary .connection").innerText(),
        "Check failed",
      );
      assert.equal(
        await page.getByLabel("Schoology API key", { exact: true }).count(),
        0,
      );
      await page.getByRole("button", { name: "Grades", exact: true }).click();
      assert.equal(await page.locator(".course").count(), 5);
      await page.reload();
      await page.getByRole("button", { name: "Grades", exact: true }).click();
      await page.getByText("Showing saved grades.", { exact: false }).waitFor();
      assert.equal(await page.locator(".course").count(), 5);
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page
        .getByRole("heading", { name: "Your personal website", exact: true })
        .waitFor();
      await context.request.post(base + "/api/fixture/failure", {
        data: { enabled: false },
      });
      await page.getByRole("button", { name: "Grades", exact: true }).click();
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await page
        .getByText("Showing saved grades.", { exact: false })
        .waitFor({ state: "detached" });
      await page
        .locator(".courses")
        .getByRole("button", { name: /AP Biology/ })
        .waitFor();
    },
  );
  await check(
    "a second tab refresh preserves the open course and unsaved grade form",
    async () => {
      await page.locator(".courses .course").first().click();
      await openAddGrade(page);
      await page
        .getByLabel("Name", { exact: true })
        .fill("Keep this unsaved form");
      const other = await context.newPage();
      await other.goto(base);
      await other
        .locator(".courses")
        .getByRole("button", { name: /AP Biology/ })
        .waitFor();
      await other.waitForFunction(
        () => !document.querySelector(".desktop-refresh")?.disabled,
      );
      await page.waitForTimeout(100);
      assert.equal(
        await page.getByLabel("Name", { exact: true }).inputValue(),
        "Keep this unsaved form",
      );
      await page.getByLabel("Close dialog", { exact: true }).click();
      await page.getByLabel("Close course", { exact: true }).click();
      await other.close();
    },
  );
  await check(
    "a new browser unlocks without pasting Schoology keys again",
    async () => {
      const second = await browser.newContext({
          viewport: { width: 390, height: 844 },
          ignoreHTTPSErrors: true,
        }),
        secondPage = await second.newPage();
      try {
        await secondPage.goto(base);
        await secondPage
          .getByLabel("App password", { exact: true })
          .fill("synthetic-owner-password-for-tests-only");
        await secondPage
          .getByRole("button", { name: "Unlock app", exact: true })
          .click();
        await secondPage
          .getByRole("button", { name: "Grades", exact: true })
          .click();
        await secondPage
          .locator(".courses")
          .getByRole("button", { name: /AP Biology/ })
          .waitFor();
        assert.equal(await secondPage.locator(".course").count(), 5);
        assert.equal(
          await secondPage.locator(".desktop-refresh").isVisible(),
          true,
        );
        assert.equal(
          await secondPage
            .getByLabel("Schoology API secret", { exact: true })
            .count(),
          0,
        );
      } finally {
        await second.close();
      }
    },
  );
  await check(
    "emulated Home Screen refresh settles after success, cancellation and failure",
    async () => {
      const installed = await browser.newContext({
        viewport: { width: 390, height: 700 },
        isMobile: true,
        hasTouch: true,
        ignoreHTTPSErrors: true,
        storageState: await context.storageState(),
      });
      await installed.addInitScript(() => {
        Object.defineProperty(navigator, "standalone", { value: true });
        const original = window.matchMedia.bind(window);
        window.matchMedia = (query) =>
          query === "(display-mode: standalone)"
            ? new Proxy(original(query), {
                get: (target, property) =>
                  property === "matches"
                    ? true
                    : Reflect.get(target, property, target),
              })
            : original(query);
      });
      const appPage = await installed.newPage();
      let touch;
      try {
        await appPage.goto(base);
        await appPage
          .locator(".courses")
          .getByRole("button", { name: /AP Biology/ })
          .waitFor();
        await appPage
          .locator("header .desktop-refresh:not([disabled])")
          .waitFor({ state: "attached" });
        assert.equal(await appPage.evaluate(() => navigator.standalone), true);
        touch =
          engine === "chromium"
            ? await installed.newCDPSession(appPage)
            : undefined;
        let pullY = 0;
        const send = async (type, offset = 0) => {
          const y = pullY + offset;
          if (touch)
            return touch.send("Input.dispatchTouchEvent", {
              type,
              touchPoints:
                type === "touchEnd" || type === "touchCancel"
                  ? []
                  : [{ x: 100, y }],
            });
          await appPage.evaluate(
            ({ type, y }) => {
              const event = new Event(
                {
                  touchStart: "touchstart",
                  touchMove: "touchmove",
                  touchEnd: "touchend",
                  touchCancel: "touchcancel",
                }[type],
                { bubbles: true, cancelable: true },
              );
              Object.defineProperty(event, "touches", {
                value:
                  type === "touchEnd" || type === "touchCancel"
                    ? []
                    : [{ identifier: 1, clientX: 100, clientY: y }],
              });
              document.querySelector(".app-scroll").dispatchEvent(event);
            },
            { type, y },
          );
        };
        let scans = 0;
        appPage.on("request", (r) => {
          if (startsProvider(r)) scans++;
        });
        const pull = async () => {
          await appPage
            .locator(".app-scroll")
            .evaluate((el) => el.scrollTo(0, 0));
          pullY = Math.ceil(
            (await appPage.locator(".courses .course").first().boundingBox())
              .y + 20,
          );
          await send("touchStart");
          await send("touchMove", 80);
          await send("touchMove", 170);
        };
        await pull();
        await send("touchMove", 10);
        await send("touchEnd");
        await appPage.locator('.pull-refresh[data-phase="idle"]').waitFor();
        assert.equal(scans, 0);
        await pull();
        await send("touchCancel");
        await appPage.locator('.pull-refresh[data-phase="idle"]').waitFor();
        assert.equal(scans, 0);
        await pull();
        await appPage.screenshot({
          path: directory + "/standalone-spinner.png",
        });
        const committed = appPage.waitForResponse(
          (r) => r.url().endsWith("/api/scan/commit") && r.ok(),
        );
        await send("touchEnd");
        await committed;
        await appPage.locator('.pull-refresh[data-phase="idle"]').waitFor();
        assert.equal(scans, 1);
        assert.equal(await appPage.evaluate(() => scrollY), 0);
        assert.equal(await appPage.locator(".course").count(), 5);
        await installed.request.post(base + "/api/fixture/failure", {
          data: { enabled: true },
        });
        await appPage
          .locator("header .desktop-refresh:not([disabled])")
          .waitFor({ state: "attached" });
        await pull();
        await send("touchEnd");
        await appPage.getByRole("alert").waitFor();
        await appPage.locator('.pull-refresh[data-phase="idle"]').waitFor();
        assert.equal(scans, 2);
        assert.equal(await appPage.locator(".course").count(), 5);

        await appPage.waitForFunction(
          () =>
            getComputedStyle(document.querySelector(".refresh-content"))
              .transform === "none",
        );
      } finally {
        await context.request.post(base + "/api/fixture/failure", {
          data: { enabled: false },
        });
        await touch?.detach();
        await installed.close();
      }
    },
  );
  await check(
    "IC sign-in finishes automatically and selected courses survive expiry and reconnect",
    async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();

      await page.evaluate(() => {
        window.open = () => {
          document.body.dataset.campusPopup = "open";
          return {
            document: { body: {} },
            location: {
              replace(url) {
                document.body.dataset.campusDestination = url;
              },
            },
            close() {
              document.body.dataset.campusPopup = "closed";
            },
          };
        };
      });
      await openConnection(page, "Infinite Campus");
      const connect = page.getByRole("button", {
        name: "Connect Infinite Campus",
        exact: true,
      });
      assert.equal(await connect.isEnabled(), true);
      const openSignIn = page.getByRole("link", {
        name: "Open Campus Student",
      });
      await context.request.post(base + "/api/fixture/campus", {
        data: { startLimited: true },
      });
      await connect.click();
      await page
        .getByRole("alert")
        .filter({ hasText: "Cloudflare’s daily browser time is used up" })
        .waitFor();
      assert.equal(
        await page.locator("body").getAttribute("data-campus-popup"),
        null,
      );
      assert.equal(await openSignIn.count(), 0);
      await context.request.post(base + "/api/fixture/campus", {
        data: { startLimited: false },
      });
      let progress = await holdFixture(context.request, "portal-progress");
      try {
        await connect.click();
        await progress.received();
        await openSignIn.waitFor();
        assert.equal(
          await page.locator("body").getAttribute("data-campus-popup"),
          null,
        );
        await openSignIn.click();
        assert.equal(
          await page.locator("body").getAttribute("data-campus-destination"),
          "/api/fixture/portal-window?provider=campus",
        );
        assert.equal(
          await page.locator("body").getAttribute("data-campus-popup"),
          "open",
        );
        assert.equal(
          await page.getByRole("button", { name: "Finish connecting" }).count(),
          0,
        );
        await context.request.post(base + "/api/fixture/campus", {
          data: { signedIn: true },
        });
        await progress.release();
        await page
          .getByRole("heading", { name: "Choose your classes", exact: true })
          .waitFor();
      } finally {
        await progress.close();
      }
      assert.equal(
        await page.locator("body").getAttribute("data-campus-popup"),
        "closed",
      );
      await page
        .getByRole("switch", { name: /Synthetic IC-only course/ })
        .check();
      let schoologyScans = 0;
      const countSchoology = (request) => {
        if (startsProvider(request)) schoologyScans++;
      };
      page.on("request", countSchoology);
      await page
        .getByRole("button", { name: "Save IC courses", exact: true })
        .click();
      await page.getByRole("button", { name: "Grades", exact: true }).click();
      const ic = page
        .locator(".courses")
        .getByRole("button", { name: /Synthetic IC-only course/ });
      await ic.waitFor();
      page.off("request", countSchoology);
      assert.equal(
        schoologyScans,
        0,
        "IC selection must not refresh Schoology",
      );
      assert.match(await ic.innerText(), /90/);
      await failNextFetch(page, "/api/campus/snapshot");
      await failNextFetch(page, "/api/refresh/start", 404);
      await page.setViewportSize({ width: 1280, height: 900 });
      await Promise.all([
        page.waitForResponse(
          (r) => r.url().endsWith("/api/scan/commit") && r.ok(),
        ),
        page
          .getByRole("button", { name: "Refresh grades", exact: true })
          .click(),
      ]);
      await page.setViewportSize({ width: 390, height: 844 });
      const feedback = page.locator(".refresh-status");
      await feedback.waitFor();
      assert.equal(await page.evaluate(() => navigator.onLine), true);
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      const schoologyStatus = page
        .locator(".settings-provider > summary", { hasText: "Schoology" })
        .locator(".connection");
      assert.equal(await schoologyStatus.innerText(), "Connected");
      assert.equal(
        await schoologyStatus.getAttribute("data-health"),
        "connected",
      );
      await page.getByRole("button", { name: "Grades", exact: true }).click();
      await feedback.getByText(/Saved Infinite Campus grades/).waitFor();
      assert.equal(await page.locator(".refresh-status.offline").count(), 0);
      assert.match(await ic.innerText(), /90/);
      await feedback.getByRole("button", { name: "Retry", exact: true }).click();
      await feedback.waitFor({ state: "hidden" });
      await ic.click();
      await page
        .getByRole("button", { name: "View All Assignments", exact: true })
        .last()
        .click();
      await page.getByText("40% weight", { exact: true }).waitFor();
      await page.getByText("60% weight", { exact: true }).waitFor();
      await page.getByLabel("Close course", { exact: true }).click();
      const phone = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        ignoreHTTPSErrors: true,
        reducedMotion: "reduce",
      });
      try {
        await phone.request.post(base + "/api/login", {
          headers: { Origin: base },
          data: { password: "synthetic-owner-password-for-tests-only" },
        });
        await context.request.post(base + "/api/fixture/failure", {
          data: { enabled: true, rejectKeys: true },
        });
        const freshInstall = await phone.newPage();
        await freshInstall.goto(base);
        await freshInstall
          .getByRole("heading", { name: "Settings", exact: true })
          .waitFor();
        const schoology = freshInstall.locator(".settings-provider").filter({
          has: freshInstall.locator("summary").filter({ hasText: "Schoology" }),
        });
        assert.equal(
          await schoology.locator("summary .connection").innerText(),
          "Reconnect",
        );
        await freshInstall
          .getByLabel("Schoology API key", { exact: true })
          .waitFor();
        await openConnection(freshInstall, "Infinite Campus");
        await freshInstall
          .getByRole("button", { name: "Grades", exact: true })
          .click();
        await freshInstall
          .locator(".courses .course")
          .filter({ hasText: "Synthetic IC-only course" })
          .waitFor();
        assert.equal(await freshInstall.locator(".courses .course").count(), 1);
        await context.request.post(base + "/api/fixture/failure", {
          data: { enabled: false },
        });
        await freshInstall
          .getByRole("button", { name: "Settings", exact: true })
          .click();
        await freshInstall
          .getByLabel("Schoology API key", { exact: true })
          .fill("fixture");
        await freshInstall
          .getByLabel("Schoology API secret", { exact: true })
          .fill("fixture-secret");
        await freshInstall
          .getByRole("button", { name: "Reconnect Schoology", exact: true })
          .click();
        await freshInstall
          .locator(".courses .course")
          .filter({ hasText: "AP Biology" })
          .waitFor();
        await freshInstall
          .locator(".courses .course")
          .filter({ hasText: "Synthetic IC-only course" })
          .waitFor();
      } finally {
        await phone.close();
        await context.request.post(base + "/api/fixture/failure", {
          data: { enabled: false },
        });
      }
      await page.locator(".gpa-trigger").click();
      const dialog = page.getByRole("dialog", { name: "Semester GPA" });
      await dialog.waitFor();
      const enableDublin = dialog.getByRole("button", {
        name: "Use Dublin GPA scale",
      });
      if (await enableDublin.isVisible()) await enableDublin.click();
      const icGpa = dialog
        .locator(".gpa-course-list li")
        .filter({ hasText: "Synthetic IC-only course" });
      assert.equal(
        await icGpa
          .locator(".gpa-grade-pill-label, .gpa-grade-static")
          .innerText(),
        "A-",
      );
      assert.doesNotMatch(await icGpa.innerText(), /No semester grade/);
      await dialog.getByLabel("Close dialog", { exact: true }).click();
      await ic.click();
      assert.match(await page.locator(".summary").innerText(), /S1 overall/);
      assert.match(await page.locator(".summary .grade").innerText(), /90/);

      const icChart = page.getByRole("slider", {
        name: "Explore grade history",
      });
      assert.ok(Number(await icChart.getAttribute("aria-valuemax")) >= 5);
      await icChart.focus();
      await icChart.press("Home");
      assert.match(await page.locator(".chart-tooltip").innerText(), /50\.00/);
      await icChart.press("End");
      assert.match(await page.locator(".chart-tooltip").innerText(), /90\.00/);
      await icChart.press("Escape");
      await page.getByText("Synthetic work", { exact: true }).first().waitFor();
      await page
        .getByRole("button", { name: "View All Assignments", exact: true })
        .click();
      await page
        .locator(".pills")
        .getByRole("button", { name: "Q1", exact: true })
        .click();
      assert.match(await page.locator(".summary").innerText(), /S1 overall/);
      await page.getByLabel("Practice", { exact: true }).click();
      await page.getByText("Earlier synthetic work", { exact: true }).waitFor();
      await page
        .locator(".pills")
        .getByRole("button", { name: "Q2", exact: true })
        .click();
      assert.match(await page.locator(".summary .grade").innerText(), /90/);
      await page.getByLabel("Close course", { exact: true }).click();
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      assert.equal(
        await page.getByRole("switch", { name: "Keep connected" }).count(),
        0,
      );
      const campusStatus = (
        await (await context.request.get(base + "/api/status")).json()
      ).portals.campus;
      assert.equal(campusStatus.maintenance, true);
      assert(campusStatus.nextMaintenance > Date.now());
      await context.request.post(base + "/api/fixture/campus", {
        data: { courseDelayMs: 1200 },
      });
      const chooseIC = page.getByRole("button", {
        name: "Choose IC courses",
        exact: true,
      });
      await chooseIC.click();
      await page
        .getByRole("heading", { name: "Choose your classes", exact: true })
        .waitFor({ timeout: 500 });
      await page.getByText("Loading IC courses…", { exact: true }).waitFor();
      await page
        .getByText(/hide its Schoology copy from Course options/)
        .waitFor();
      await page
        .getByRole("switch", { name: /Synthetic IC-only course/ })
        .waitFor();
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await chooseIC.click();
      assert.equal(
        await page
          .getByRole("switch", { name: /Synthetic IC-only course/ })
          .isVisible(),
        true,
      );
      assert.equal(
        await page.getByText("Loading IC courses…", { exact: true }).count(),
        0,
      );
      const expired = await context.request.post(base + "/api/fixture/campus", {
        data: { expireSession: true },
      });
      assert.deepEqual(await expired.json(), { expired: true });
      await page
        .getByRole("button", { name: "Save IC courses", exact: true })
        .click();
      await page
        .locator(".portal-connection")
        .getByRole("alert")
        .filter({ hasText: "Sign in again to refresh grades." })
        .waitFor();
      await page
        .getByRole("heading", { name: "Choose your classes" })
        .waitFor({ state: "hidden" });
      await page
        .getByRole("button", { name: "Reconnect Infinite Campus", exact: true })
        .waitFor();
      assert.equal(await page.locator(".notice.error").count(), 0);
      const reconnectCampus = page.getByRole("button", {
        name: "Reconnect Infinite Campus",
        exact: true,
      });
      assert(
        (
          await context.request.post(base + "/api/fixture/campus", {
            data: { maintenance: true },
          })
        ).ok(),
      );
      try {
        await reconnectCampus.click();
        await page
          .locator(".portal-connection")
          .getByRole("alert")
          .filter({ hasText: "Try again after maintenance ends." })
          .waitFor();
        assert.equal(await openSignIn.count(), 0);
      } finally {
        await context.request.post(base + "/api/fixture/campus", {
          data: {},
        });
      }
      await page
        .locator(".portal-connection[open] .portal-phone-sign-in")
        .filter({ hasText: "Use a computer to sign in if the phone keyboard" })
        .waitFor();
      await page.getByRole("button", { name: "Grades", exact: true }).click();
      await ic.waitFor();
      progress = await holdFixture(context.request, "portal-progress");
      try {
        await page
          .getByRole("button", { name: "Connection settings", exact: true })
          .click();
        await page
          .locator("summary", { hasText: "Infinite Campus" })
          .getByText("Sign-in needed", { exact: true })
          .waitFor();
        await reconnectCampus.click();
        await progress.received();
        await openSignIn.click();
        const signedIn = await context.request.post(
          base + "/api/fixture/portal-window?provider=campus",
          { headers: { Origin: base } },
        );
        assert.equal(signedIn.ok(), true);
        await progress.release();
        await page
          .locator("summary", { hasText: "Infinite Campus" })
          .locator('[data-health="connected"]')
          .waitFor();
      } finally {
        await progress.close();
      }
      await page
        .getByRole("button", { name: "Choose IC courses", exact: true })
        .click();
      assert.equal(
        await page
          .getByRole("switch", { name: /Synthetic IC-only course/ })
          .isChecked(),
        true,
      );
      await page.screenshot({ path: directory + "/settings-campus.png" });
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await page
        .getByRole("button", {
          name: "Disconnect Infinite Campus",
          exact: true,
        })
        .click();
      await page.getByRole("button", { name: "Grades", exact: true }).click();
      await page.waitForFunction(
        () => document.querySelectorAll(".courses .course").length === 5,
      );
    },
  );
  await check(
    "Carmen experiment switches LMS views without losing sessions, grades or diagnostics",
    async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      const before = await (
        await context.request.get(base + "/api/status")
      ).json();
      let schoologyScans = 0;
      const countSchoology = (request) => {
        if (startsProvider(request)) schoologyScans++;
      };
      page.on("request", countSchoology);
      await page
        .locator("summary", { hasText: "CarmenCanvas" })
        .getByText("Experimental", { exact: true })
        .waitFor();
      await openConnection(page, "CarmenCanvas");
      const copyReport = page.getByRole("button", {
        name: "Copy compatibility report",
      });
      assert.equal(await copyReport.isEnabled(), false);
      await completeCarmenSignIn(page, context.request);
      const otherConnections = page.locator(".connection-labels > strong", {
        hasText: /^(Schoology|Infinite Campus)$/,
      });
      await page
        .getByRole("switch", { name: /Use Carmen as main LMS/ })
        .check();
      assert.equal(await otherConnections.count(), 0);
      await page.getByRole("button", { name: "Grades", exact: true }).click();
      await page.waitForFunction(
        () => document.querySelectorAll(".courses .course").length === 1,
      );
      page.off("request", countSchoology);
      assert.equal(
        schoologyScans,
        0,
        "Connecting/switching to Carmen must not scan Schoology",
      );
      await page
        .locator(".courses")
        .getByRole("button", { name: /Synthetic Carmen Calculus/ })
        .waitFor();
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            async write(items) {
              const blob = await items[0].getType("text/plain");
              document.body.dataset.copiedCarmenReport = await blob.text();
            },
          },
        });
      });
      await copyReport.click();
      await page
        .getByRole("status")
        .filter({ hasText: "Report copied." })
        .waitFor();
      const copied = await page
        .locator("body")
        .getAttribute("data-copied-carmen-report");
      const report = JSON.parse(copied);
      assert.equal(report.signIn.result, "ok");
      assert.equal(report.sync.result, "ok");
      assert.deepEqual(
        report.sync.responses.enrollments.fields["$[].grades.current_score"],
        ["number"],
      );
      assert.doesNotMatch(
        copied,
        /Synthetic Carmen Calculus|synthetic-canvas-session|https:\/\//,
      );
      await page.evaluate(() => {
        navigator.clipboard.write = async () => {
          throw new Error("Clipboard denied");
        };
      });
      await copyReport.click();
      const fallback = page.getByRole("textbox", {
        name: "Carmen compatibility report",
      });
      await fallback.waitFor();
      assert.deepEqual(JSON.parse(await fallback.inputValue()), report);
      assert.equal(
        await page.getByRole("switch", { name: "Keep connected" }).count(),
        0,
      );
      const carmenStatus = (
        await (await context.request.get(base + "/api/status")).json()
      ).portals.carmen;
      assert.equal(carmenStatus.maintenance, true);
      assert(carmenStatus.nextMaintenance > Date.now());
      await page
        .locator("summary", { hasText: "CarmenCanvas" })
        .getByText("Connected", { exact: true })
        .waitFor();
      assert.equal(await page.getByText(/Total verified uptime/).count(), 0);
      assert.equal(
        await page
          .getByRole("button", { name: "Check connection", exact: true })
          .count(),
        0,
      );
      for (const width of [320, 768, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        assert.equal(
          await page
            .locator(".profile")
            .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          true,
        );
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page
        .locator(".portal-connection")
        .filter({ hasText: "CarmenCanvas" })
        .screenshot({ path: directory + "/settings-carmen-experiment.png" });
      await context.request.post(base + "/api/fixture/carmen", {
        data: { empty: true },
      });
      const refreshed = page.waitForResponse(
        (response) =>
          startsProvider(response.request(), "carmen") && response.ok(),
      );
      await page
        .getByRole("button", { name: "Refresh grades", exact: true })
        .click();
      await refreshed;
      await page
        .locator("summary", { hasText: "CarmenCanvas" })
        .getByText("Connected", { exact: true })
        .waitFor();
      assert.equal(
        (await (await context.request.get(base + "/api/status")).json()).portals
          .carmen.diagnostics.courseCount,
        0,
      );
      const operatorResult = await (
        await fetch(base + "/api/carmen/diagnostics", {
          headers: {
            Authorization:
              "Bearer 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
          },
        })
      ).json();
      assert.equal(operatorResult.diagnostics.courseCount, 0);
      assert.doesNotMatch(
        JSON.stringify(operatorResult),
        /synthetic-canvas-session|_normandy_session|Synthetic Carmen Calculus|"subject"|"cookies"/,
      );
      await page.getByRole("button", { name: "Grades", exact: true }).click();
      await page
        .getByRole("heading", { name: "No Carmen grades yet", exact: true })
        .waitFor();
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page
        .getByRole("switch", { name: /Use Carmen as main LMS/ })
        .uncheck();
      assert.equal(await otherConnections.count(), 2);
      await page.getByRole("button", { name: "Grades", exact: true }).click();
      await page.waitForFunction(
        () => document.querySelectorAll(".courses .course").length === 5,
      );
      const after = await (
        await context.request.get(base + "/api/status")
      ).json();
      assert.equal(after.account, before.account);
      assert.equal(after.schoologyConnected, true);
      assert.equal(after.portals.carmen.connected, true);
      assert.equal(after.portals.carmen.maintenance, true);
      await page.reload();
      await page
        .locator(".courses")
        .getByRole("button", { name: /AP Biology/ })
        .waitFor();
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await openConnection(page, "CarmenCanvas");
      await page
        .getByRole("button", { name: "Disconnect CarmenCanvas", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Connect CarmenCanvas", exact: true })
        .waitFor();
      await page
        .locator("summary", { hasText: "CarmenCanvas" })
        .getByText("Set up", { exact: true })
        .waitFor();
      await page.getByRole("button", { name: "Grades", exact: true }).click();
      await page.waitForFunction(
        () => document.querySelectorAll(".courses .course").length === 5,
      );
    },
  );
  await check("disconnect clears data and revokes sessions", async () => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await openConnection(page, "Schoology");
    await failNextFetch(page, "/api/disconnect", 500);
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await page
      .getByRole("button", { name: "Disconnect and clear data", exact: true })
      .click();
    await page
      .locator(".settings-provider", { hasText: "Schoology" })
      .getByRole("alert")
      .filter({ hasText: "Couldn’t disconnect Schoology." })
      .waitFor();
    await page.getByRole("button", { name: "Grades", exact: true }).click();
    await page.locator(".courses .course").first().waitFor();
    assert.equal(
      await page.locator(".refresh-status, .notice.error").count(),
      0,
    );
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await openConnection(page, "Schoology");
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await page
      .getByRole("button", { name: "Disconnect and clear data", exact: true })
      .click();
    await page.getByLabel("App password", { exact: true }).waitFor();
    assert.equal(
      (await (await context.request.get(base + "/api/status")).json())
        .connected,
      false,
    );
    const { keys, generation } = await page.evaluate(async () => {
      const result = (request) => new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const db = await result(indexedDB.open("gradeviewer"));
      try {
        const state = db.transaction("state").objectStore("state");
        const [keys, generation] = await Promise.all([
          result(state.getAllKeys()),
          result(state.get("generation")),
        ]);
        return { keys, generation };
      } finally {
        db.close();
      }
    });
    assert.equal(keys.filter((key) => key !== "generation").length, 0);
    if (keys.includes("generation")) {
      assert.ok(Number.isSafeInteger(generation?.value) && generation.value >= 0);
      assert.deepEqual(generation, { value: generation.value });
    }
  });
  await check(
    "Carmen standalone connection, GPA, expiry, reconnect, and independent Schoology removal",
    async () => {
      await page.goto(base);
      await page
        .getByLabel("App password", { exact: true })
        .fill("synthetic-owner-password-for-tests-only");
      await page
        .getByRole("button", { name: "Unlock app", exact: true })
        .click();
      await openConnection(page, "CarmenCanvas");
      const carmenMode = page.getByRole("switch", {
        name: /Use Carmen as main LMS/,
      });
      await carmenMode.check();
      await carmenMode.and(page.locator(":enabled")).waitFor();
      await page.reload();
      await openConnection(page, "CarmenCanvas");
      assert.equal(await carmenMode.isChecked(), true);
      assert.equal(
        await page.getByLabel("Schoology API key", { exact: true }).count(),
        0,
      );
      await completeCarmenSignIn(page, context.request);
      await page.screenshot({ path: directory + "/settings-carmen.png" });
      const status = await (
        await context.request.get(base + "/api/status")
      ).json();
      assert.equal(status.schoologyConnected, false);
      assert.equal(status.portals.carmen.maintenance, true);
      assert(status.portals.carmen.nextMaintenance > Date.now());
      assert.match(status.account, /^workspace:/);
      await page.getByRole("button", { name: "Grades", exact: true }).click();
      const card = page
        .locator(".courses")
        .getByRole("button", { name: /Synthetic Carmen Calculus/ });
      await card.waitFor();
      assert.match(await card.innerText(), /86/);
      await card.click();
      await page
        .getByText("Synthetic Carmen homework", { exact: true })
        .first()
        .waitFor();
      await page.getByLabel("Close course", { exact: true }).click();
      const gpaTrigger = page
        .locator(".gpa-trigger")
        .filter({ hasText: "Ohio State semester GPA" });
      await gpaTrigger.click();
      const dialog = page.getByRole("dialog", {
        name: "Ohio State semester GPA",
      });
      await dialog
        .getByRole("button", { name: "Use Ohio State GPA scale", exact: true })
        .click();
      await dialog
        .getByRole("button", { name: "Edit courses", exact: true })
        .click();
      await dialog.getByLabel("Semester credits", { exact: true }).fill("3");
      await dialog
        .getByRole("button", { name: "Save GPA settings", exact: true })
        .click();
      await gpaTrigger.getByText("3.00", { exact: true }).waitFor();
      await dialog.getByLabel("Close dialog", { exact: true }).click();
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await context.request.post(base + "/api/fixture/carmen", {
        data: { failure: true },
      });
      await page
        .getByRole("button", { name: "Refresh grades", exact: true })
        .click();
      await page
        .getByRole("alert")
        .filter({ hasText: /Carmen/ })
        .waitFor();
      await page.getByRole("button", { name: "Grades", exact: true }).click();
      await card.waitFor();
      await context.request.post(base + "/api/fixture/carmen", {
        data: { failure: false },
      });
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await completeCarmenSignIn(page, context.request, true);
      assert.equal(
        (await (await context.request.get(base + "/api/status")).json())
          .account,
        status.account,
      );
      await page
        .getByRole("switch", { name: /Use Carmen as main LMS/ })
        .uncheck();
      await page
        .getByLabel("Schoology API key", { exact: true })
        .fill("fixture");
      await page
        .getByLabel("Schoology API secret", { exact: true })
        .fill("fixture-secret");
      await page
        .getByRole("button", { name: "Connect Schoology", exact: true })
        .click();
      await page
        .locator(".courses .course")
        .filter({ hasText: "AP Biology" })
        .waitFor();
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await openConnection(page, "Schoology");
      await page
        .getByRole("button", { name: "Disconnect", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Disconnect and clear data", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Connect Schoology", exact: true })
        .waitFor();
      await page
        .getByRole("switch", { name: /Use Carmen as main LMS/ })
        .check();
      await page.getByRole("button", { name: "Grades", exact: true }).click();
      await card.waitFor();
      assert.equal(await page.locator(".courses .course").count(), 1);
      assert.equal(
        (await (await context.request.get(base + "/api/status")).json())
          .account,
        status.account,
      );
      assert.match(await gpaTrigger.innerText(), /3\.00/);
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page
        .getByRole("button", { name: "Disconnect CarmenCanvas", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Connect CarmenCanvas", exact: true })
        .waitFor();

      assert.equal(
        (
          await context.request.post(base + "/api/disconnect", {
            data: {},
            headers: { Origin: base },
          })
        ).status(),
        200,
      );
      await page.reload();
      await page.getByLabel("App password", { exact: true }).waitFor();
    },
  );
  await check(
    "desktop grades and Settings use the normal Schoology connection",
    async () => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.getByLabel("App password", { exact: true }).waitFor();
      await page
        .getByRole("button", { name: "Try sample grades", exact: true })
        .waitFor({ state: "detached" });
      assert.equal(await page.locator(".courses .course").count(), 0);
      await page
        .getByLabel("App password", { exact: true })
        .fill("synthetic-owner-password-for-tests-only");
      await page
        .getByRole("button", { name: "Unlock app", exact: true })
        .click();
      await page
        .getByLabel("Schoology API key", { exact: true })
        .fill("fixture");
      await page
        .getByLabel("Schoology API secret", { exact: true })
        .fill("fixture-secret");
      await page
        .getByRole("button", { name: "Connect Schoology", exact: true })
        .click();
      await page
        .locator(".courses .course")
        .filter({ hasText: "AP Biology" })
        .waitFor();
      await settleMotion(page);
      await page.screenshot({ path: directory + "/desktop-grades.png" });
      const cards = await page.locator(".courses .course").all();
      const first = await cards[0].boundingBox(),
        second = await cards[1].boundingBox();
      assert.equal(first.y, second.y);
      assert.ok(second.x > first.x);
      assert.ok((await page.locator(".app").boundingBox()).width > 900);
      assert.equal(await page.locator(".sidebar-courses").isVisible(), true);
      assert.equal(await page.locator("header h1").innerText(), "My grades");
      const gpaTrigger = page.locator(".gpa-trigger");
      assert.equal(await gpaTrigger.isVisible(), true);
      const gpaBox = await gpaTrigger.boundingBox();
      assert.ok(gpaBox && gpaBox.width < 420);
      assert.doesNotMatch(
        await page.locator("footer").innerText(),
        /GradeViewer|at a glance/,
      );
      assert.equal(
        await page.locator("footer img").evaluate((icon) => icon.naturalWidth),
        192,
      );
      await cards[0].click();
      assert.equal(
        await page
          .getByRole("button", { name: "Settings", exact: true })
          .isVisible(),
        true,
      );
      const graphBox = await page.locator(".graph-section").boundingBox(),
        recentBox = await page.locator(".recent-assignments").boundingBox();
      assert.ok(recentBox.x > graphBox.x + graphBox.width);
      const chart = page.getByRole("slider");
      assert.equal(
        await chart.evaluate((el) => getComputedStyle(el).cursor),
        "default",
      );
      await chart.hover({ position: { x: 10, y: 20 } });
      await page.locator(".chart-tooltip").waitFor();
      const left = Number(await chart.getAttribute("aria-valuenow"));
      const bounds = await chart.boundingBox();
      await chart.hover({ position: { x: bounds.width - 10, y: 20 } });
      await page.waitForFunction(
        (left) =>
          Number(
            document.querySelector(".chart").getAttribute("aria-valuenow"),
          ) > left,
        left,
      );
      await page.locator(".graph-section h2").hover();
      await page.locator(".chart-tooltip").waitFor({ state: "hidden" });
      await chart.press("End");
      const expected = (
        await page.locator(".summary .grade > span").first().innerText()
      ).replace(/[%()\s]/g, "");
      assert.equal(
        Number(await page.locator(".chart-tooltip strong").innerText()),
        Number(expected),
      );
      const marker = await page.locator(".chart-marker").boundingBox(),
        plot = await chart.boundingBox();
      assert.ok(marker.y >= plot.y && marker.y < plot.y + plot.height);
      await page.screenshot({ path: directory + "/desktop-detail.png" });
      await page
        .locator(".sidebar-courses button")
        .filter({ hasText: "AP Physics 1" })
        .click();
      assert.match(await page.locator("header h1").innerText(), /AP Physics 1/);
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.screenshot({ path: directory + "/desktop-profile.png" });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      assert.equal(
        (await (await context.request.get(base + "/api/status")).json())
          .connected,
        true,
      );
      assert.equal(
        (
          await context.request.post(base + "/api/disconnect", {
            data: {},
            headers: { Origin: base },
          })
        ).status(),
        200,
      );
    },
  );
  await check(
    "blank enrollments and legacy hidden flags do not override current visibility preferences",
    async () => {
      const fresh = await browser.newContext({ ignoreHTTPSErrors: true });
      const otherDevice = await browser.newContext({ ignoreHTTPSErrors: true });
      try {
        const blank = await fresh.newPage();
        await blank.goto(base);
        await blank
          .getByLabel("App password", { exact: true })
          .fill("synthetic-owner-password-for-tests-only");
        await blank
          .getByRole("button", { name: "Unlock app", exact: true })
          .click();
        await blank
          .getByLabel("Schoology API key", { exact: true })
          .fill("fixture-blank");
        await blank
          .getByLabel("Schoology API secret", { exact: true })
          .fill("fixture-secret");
        await blank
          .getByRole("button", { name: "Connect Schoology", exact: true })
          .click();
        for (const name of ["Classes and GPA", "Appearance"]) {
          await blank.getByRole("dialog", { name, exact: true })
            .getByRole("button", { name: "Continue", exact: true }).click();
        }
        await blank.getByRole("button", { name: "View my grades", exact: true }).click();
        await blank.locator(".courses").waitFor();
        assert.equal(await blank.locator(".courses .course").count(), 5);
        assert.doesNotMatch(
          await blank.locator(".courses").innerText(),
          /Ungraded synthetic class|New synthetic class/,
        );
        await blank
          .locator(".courses .course")
          .filter({ hasText: "AP Biology" })
          .click();
        await blank.locator(".assignment .menu summary").first().click();
        await blank
          .getByRole("button", { name: "Edit Grade", exact: true })
          .click();
        await blank.getByLabel("Score", { exact: true }).fill("17.25");
        await blank.getByRole("button", { name: "Save", exact: true }).click();
        await blank.getByLabel("What-If grade", { exact: true }).waitFor();
        await blank.locator(".menu[open]").waitFor({ state: "detached" });
        const savedRows = await blank.locator(".rows").first().innerText();
        await blank.getByLabel("Course options", { exact: true }).click();
        assert.equal(
          await blank
            .getByRole("button", { name: "Hide class", exact: true })
            .count(),
          0,
        );
        await blank.getByLabel("Close course", { exact: true }).click();
        await blank
          .locator('header button[aria-label="Refresh grades"]:not([disabled])')
          .waitFor();
        await blank.evaluate(
          () =>
            new Promise((resolve, reject) => {
              const request = indexedDB.open("gradeviewer", 1);
              request.onerror = () => reject(request.error);
              request.onsuccess = () => {
                const db = request.result,
                  tx = db.transaction("state", "readwrite"),
                  store = tx.objectStore("state");
                const active = store.get("active");
                active.onsuccess = () => {
                  const value = active.result;
                  value.courses[0].hidden = true;
                  value.courses.push({
                    ...structuredClone(value.courses[0]),
                    id: "legacy-blank",
                    title: "Legacy blank placeholder",
                    grade: {},
                    history: [],
                    fields: { metadata_only: "true" },
                  });
                  store.put(value, "active");
                };
                tx.oncomplete = () => {
                  db.close();
                  resolve();
                };
                tx.onerror = () => reject(tx.error);
              };
            }),
        );
        await blank.route(/\/api\/(?:status|refresh\/start)$/, (route) =>
          route.abort("failed"),
        );
        await blank.reload();
        await blank.locator(".courses").waitFor();
        assert.equal(await blank.locator(".courses .course").count(), 5);
        assert.equal(
          await blank
            .locator(".courses .course")
            .filter({ hasText: "AP Biology" })
            .count(),
          1,
        );
        assert.doesNotMatch(
          await blank.locator(".courses").innerText(),
          /Legacy blank placeholder/,
        );
        await blank
          .getByRole("button", { name: "Settings", exact: true })
          .click();
        assert.equal(
          await blank
            .getByRole("heading", { name: "Hidden classes", exact: true })
            .count(),
          0,
        );
        await blank.unroute(/\/api\/(?:status|refresh\/start)$/);
        await blank
          .getByRole("button", { name: "Grades", exact: true })
          .click();
        await blank
          .locator(".courses .course")
          .filter({ hasText: "AP Biology" })
          .click();
        await blank.getByLabel("Course options", { exact: true }).click();
        await blank
          .getByRole("button", { name: "Hide Schoology course", exact: true })
          .click();
        await blank.locator(".courses").waitFor();
        assert.equal(await blank.locator(".courses .course").count(), 4);
        const unlocked = await otherDevice.request.post(base + "/api/login", {
          headers: { Origin: base },
          data: { password: "synthetic-owner-password-for-tests-only" },
        });
        assert.ok(unlocked.ok());
        const second = await otherDevice.newPage();
        await second.goto(base);
        await second.locator(".courses .course").first().waitFor();
        await second
          .locator('header button[aria-label="Refresh grades"]:not([disabled])')
          .waitFor();
        assert.equal(await second.locator(".courses .course").count(), 4);
        assert.doesNotMatch(
          await second.locator(".courses").innerText(),
          /AP Biology/,
        );
        assert.doesNotMatch(
          await blank.locator(".courses").innerText(),
          /AP Biology/,
        );
        const reopened = blank.waitForResponse(
          (r) => r.url().endsWith("/api/scan/commit") && r.ok(),
        );
        await blank.reload();
        await blank.locator(".courses").waitFor();
        await reopened;
        await blank
          .locator('header button[aria-label="Refresh grades"]:not([disabled])')
          .waitFor();
        assert.equal(await blank.locator(".courses .course").count(), 4);
        const refreshed = blank.waitForResponse(
          (r) => r.url().endsWith("/api/scan/commit") && r.ok(),
        );
        await blank
          .getByRole("button", { name: "Refresh grades", exact: true })
          .click();
        await refreshed;
        await blank
          .locator('header button[aria-label="Refresh grades"]:not([disabled])')
          .waitFor();
        assert.equal(await blank.locator(".courses .course").count(), 4);
        await blank
          .getByRole("button", { name: "Settings", exact: true })
          .click();
        const hidden = blank.locator(".hidden-courses");
        await hidden
          .getByRole("heading", {
            name: "Hidden Schoology courses",
            exact: true,
          })
          .waitFor();
        assert.equal(
          await hidden
            .getByRole("button", { name: "Restore AP Biology", exact: true })
            .count(),
          1,
        );
        for (const width of [320, 1280]) {
          await blank.setViewportSize({ width, height: 900 });
          for (const theme of ["light", "dark"]) {
            await setTheme(blank, theme);
            await settleMotion(blank);
            assert.equal(
              await hidden.evaluate((el) => el.scrollWidth <= el.clientWidth),
              true,
            );
            assert.ok(
              await hidden.locator(".hidden-course").evaluate((row) => {
                const name = row
                  .querySelector(".hidden-course-name")
                  .getBoundingClientRect();
                const button = row
                  .querySelector("button")
                  .getBoundingClientRect();
                return (
                  Math.abs(
                    name.y + name.height / 2 - button.y - button.height / 2,
                  ) < 1 && button.height >= 44
                );
              }),
            );
            await hidden.screenshot({
              path: `${directory}/hidden-schoology-${width}-${theme}.png`,
            });
          }
        }
        await hidden
          .getByRole("button", { name: "Restore AP Biology", exact: true })
          .click();
        await hidden.waitFor({ state: "detached" });
        await second
          .getByRole("button", { name: "Refresh grades", exact: true })
          .click();
        await second
          .locator(".courses .course")
          .filter({ hasText: "AP Biology" })
          .waitFor();
        await second
          .locator('header button[aria-label="Refresh grades"]:not([disabled])')
          .waitFor();
        assert.equal(await second.locator(".courses .course").count(), 5);
        await blank
          .getByRole("button", { name: "Grades", exact: true })
          .click();
        assert.equal(await blank.locator(".courses .course").count(), 5);
        await blank
          .locator(".courses .course")
          .filter({ hasText: "AP Biology" })
          .click();
        assert.equal(
          await blank.locator(".rows").first().innerText(),
          savedRows,
        );
        await blank.getByLabel("Close course", { exact: true }).click();
      } finally {
        await otherDevice.close();
        await fresh.close();
      }
    },
  );
  await check(
    "fresh opens coalesce and Schoology disables refresh through one silent retry",
    async () => {
      const isolated = await browser.newContext({ ignoreHTTPSErrors: true });
      try {
        const quiet = await isolated.newPage();
        await quiet.emulateMedia({ reducedMotion: "reduce" });
        await quiet.clock.install();
        await quiet.clock.pauseAt(new Date());
        let scans = 0;
        quiet.on("request", (request) => {
          if (startsProvider(request)) scans++;
        });
        const unlocked = await isolated.request.post(base + "/api/login", {
          headers: { Origin: base },
          data: { password: "synthetic-owner-password-for-tests-only" },
        });
        assert.equal(unlocked.ok(), true);
        const status = await (
          await isolated.request.get(base + "/api/status")
        ).json();
        await quiet.goto(base);
        if (!status.connected) {
          await quiet
            .getByLabel("Schoology API key", { exact: true })
            .fill("fixture");
          await quiet
            .getByLabel("Schoology API secret", { exact: true })
            .fill("fixture-secret");
          await quiet
            .getByRole("button", { name: "Connect Schoology", exact: true })
            .click();
          if (!status.account) {
            for (const name of ["Classes and GPA", "Appearance"]) {
              await quiet.getByRole("dialog", { name, exact: true })
                .getByRole("button", { name: "Continue", exact: true }).click();
            }
            await quiet.getByRole("button", { name: "View my grades", exact: true }).click();
          }
        }
        await quiet.locator(".courses").waitFor();
        const ready = async () => {
          await quiet
            .locator('header button[aria-label="Refresh grades"][aria-busy="false"]')
            .waitFor();
          await quiet.clock.fastForward(5_100);
          await quiet
            .locator(
              'header button[aria-label="Refresh grades"]:not([disabled])',
            )
            .waitFor();
        };
        const waitForRetry = async (phase) => {
          const until = Date.now() + 15_000;
          while (Date.now() < until) {
            const current = await quiet.evaluate(async () => {
              const db = await new Promise((resolve) => {
                const request = indexedDB.open("gradeviewer");
                request.onsuccess = () => resolve(request.result);
              });
              const read = db.transaction("state").objectStore("state").get("refresh-retry");
              const value = await new Promise((resolve) => {
                read.onsuccess = () => resolve(read.result);
              });
              db.close();
              return value?.phase;
            });
            if (current === phase) {
              if (phase !== "attempted")
                await quiet
                  .locator('header button[aria-label="Refresh grades"][aria-busy="false"]')
                  .waitFor();
              return;
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          throw new Error("Timed out waiting for retry phase " + phase);
        };
        await ready();
        assert.equal(scans, 1);
        await quiet.clock.fastForward("30:00");
        await quiet.evaluate(() =>
          document.dispatchEvent(new Event("visibilitychange")),
        );
        assert.equal(scans, 1);
        const resumed = quiet.waitForResponse(
          (r) => r.url().endsWith("/api/scan/commit") && r.ok(),
        );
        await quiet.evaluate(() => {
          for (const value of ["hidden", "visible", "visible"]) {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              value,
            });
            document.dispatchEvent(new Event("visibilitychange"));
          }
        });
        await resumed;
        await ready();
        assert.equal(scans, 2);
        await isolated.request.post(base + "/api/fixture/rate-limit", {
          data: { enabled: true },
        });
        await Promise.all([
          quiet.waitForRequest((request) => startsProvider(request)),
          quiet.getByLabel("Refresh grades", { exact: true }).click(),
        ]);
        await waitForRetry("waiting");
        assert.equal(scans, 3);
        assert.equal(await quiet.getByRole("alert").count(), 0);
        assert.equal(await quiet.locator(".refresh-status").count(), 0);
        await quiet.screenshot({ path: directory + "/retry-waiting.png" });
        await quiet.setViewportSize({ width: 390, height: 844 });
        assert.equal(
          await quiet.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        await quiet.screenshot({ path: directory + "/retry-phone.png" });
        await quiet.setViewportSize({ width: 1280, height: 720 });
        await quiet.clock.fastForward(2000);
        assert.equal(await quiet.getByLabel("Refresh grades", { exact: true }).isDisabled(), true);
        assert.equal(scans, 3);
        const retryGate = await holdFixture(isolated.request, "scan");
        try {
          await quiet.clock.fastForward(5000);
          await retryGate.received();
          await waitForRetry("attempted");
          assert.equal(
            await quiet
              .locator(
                '.desktop-refresh[aria-busy="true"] .loading-indicator[data-active="true"]',
              )
              .count(),
            1,
          );
          await quiet.screenshot({ path: directory + "/retry-running.png" });
        } finally {
          await retryGate.close();
        }
        await waitForRetry("failed");
        assert.equal(scans, 4);
        await quiet.screenshot({ path: directory + "/retry-failed.png" });
        await quiet.clock.fastForward("30:00");
        assert.equal(scans, 4);
        await quiet.reload();
        await waitForRetry("failed");
        await quiet.clock.fastForward("30:00");
        assert.equal(scans, 5);
        assert.equal(await quiet.locator(".courses .course").count(), 5);
        await isolated.request.post(base + "/api/fixture/rate-limit", {
          data: { enabled: false },
        });
        const retried = quiet.waitForResponse(
          (r) => r.url().endsWith("/api/scan/commit") && r.ok(),
        );
        await quiet.getByLabel("Refresh grades", { exact: true }).click();
        await retried;
        await ready();
        assert.equal(scans, 6);
        assert.equal(await quiet.locator(".refresh-status").count(), 0);
        await quiet.clock.fastForward(10);
        const reopened = quiet.waitForResponse(
          (r) => r.url().endsWith("/api/scan/commit") && r.ok(),
        );
        await quiet.reload();
        await reopened;
        await ready();
        assert.equal(scans, 7);

        await isolated.request.post(base + "/api/fixture/rate-limit", {
          data: { enabled: true },
        });
        await Promise.all([
          quiet.waitForRequest((request) => startsProvider(request)),
          quiet.getByLabel("Refresh grades", { exact: true }).click(),
        ]);
        await waitForRetry("waiting");
        await isolated.request.post(base + "/api/fixture/rate-limit", {
          data: { enabled: false },
        });
        const autoRecovered = quiet.waitForResponse(
          (r) => r.url().endsWith("/api/scan/commit") && r.ok(),
        );
        await quiet.evaluate(() =>
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "hidden",
          }),
        );
        await quiet.clock.fastForward(7000);
        assert.equal(scans, 8);
        await quiet.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "visible",
          });
          Object.defineProperty(navigator, "onLine", {
            configurable: true,
            value: false,
          });
          window.dispatchEvent(new Event("online"));
        });
        assert.equal(scans, 8);
        await quiet.evaluate(() => {
          Object.defineProperty(navigator, "onLine", {
            configurable: true,
            value: true,
          });
          window.dispatchEvent(new Event("online"));
        });
        await autoRecovered;
        await ready();
        assert.equal(scans, 9);
        assert.equal(await quiet.locator(".refresh-status").count(), 0);

        await isolated.request.post(base + "/api/fixture/rate-limit", {
          data: { enabled: true },
        });
        await Promise.all([
          quiet.waitForRequest((request) => startsProvider(request)),
          quiet.getByLabel("Refresh grades", { exact: true }).click(),
        ]);
        await waitForRetry("waiting");
        await isolated.request.post(base + "/api/fixture/status-failure", {
          data: { enabled: true },
        });
        await quiet.clock.fastForward(7000);
        await waitForRetry("failed");
        assert.equal(scans, 10);
        await quiet.clock.fastForward("30:00");
        assert.equal(scans, 10);
      } finally {
        await isolated.request.post(base + "/api/fixture/status-failure", {
          data: { enabled: false },
        });
        await isolated.request.post(base + "/api/fixture/rate-limit", {
          data: { enabled: false },
        });
        await isolated.close();
      }
    },
  );
  await check(
    "password change and dashboard reset preserve the Schoology connection",
    async () => {
      const original = "synthetic-owner-password-for-tests-only";
      const next = "synthetic-new-password-for-tests-only";
      const reset = "synthetic-dashboard-reset-for-tests-only";
      const login = (client, password) =>
        client.post(base + "/api/login", {
          data: { password },
          headers: { Origin: base },
        });
      const current = await browser.newContext({ ignoreHTTPSErrors: true });
      const other = await browser.newContext({ ignoreHTTPSErrors: true });
      const settings = await current.newPage();
      try {
        assert.equal((await login(current.request, original)).status(), 200);
        assert.equal((await login(other.request, original)).status(), 200);
        await settings.clock.install();
        await settings.goto(base);
        await settings.locator(".courses").waitFor();
        await settings
          .getByRole("button", { name: "Settings", exact: true })
          .click();
        await settings
          .getByRole("button", { name: "Change app password", exact: true })
          .click();
        const dialog = settings.getByRole("dialog", {
          name: "Change app password",
          exact: true,
        });
        await dialog
          .getByLabel("Current password", { exact: true })
          .fill(original);
        await dialog.getByLabel("New password", { exact: true }).fill(next);
        await dialog
          .getByLabel("Confirm new password", { exact: true })
          .fill(next);
        await dialog
          .getByRole("button", { name: "Save password", exact: true })
          .click();
        const confirmation = settings.getByText("App password changed.", {
          exact: true,
        });
        await confirmation.waitFor();
        await settings.clock.fastForward(5000);
        await confirmation.waitFor({ state: "hidden" });
        const status = await (
          await current.request.get(base + "/api/status")
        ).json();
        assert.equal(status.authenticated, true);
        assert.equal(status.schoologyConnected, true);
        assert.equal(
          (await (await other.request.get(base + "/api/status")).json())
            .authenticated,
          false,
        );
        assert.equal((await login(other.request, original)).status(), 401);
        assert.equal((await login(other.request, next)).status(), 200);
        assert.equal((await login(other.request, reset)).status(), 200);
        assert.equal((await login(current.request, next)).status(), 401);
        assert.equal(
          (await (await other.request.get(base + "/api/status")).json())
            .schoologyConnected,
          true,
        );
        assert.equal(
          (
            await other.request.post(base + "/api/scan/start", {
              headers: { Origin: base },
              data: {},
            })
          ).status(),
          200,
        );
        assert.equal(
          (
            await other.request.post(base + "/api/password", {
              headers: { Origin: base },
              data: { currentPassword: reset, newPassword: next },
            })
          ).status(),
          200,
        );
        assert.equal((await login(current.request, reset)).status(), 401);

        const returning = await other.newPage();
        await returning.goto(base);
        await returning.locator(".courses").waitFor();
        await returning.getByRole("button", { name: "Settings", exact: true }).click();
        await returning.getByRole("button", { name: "Reset app data", exact: true }).click();
        const resetDialog = returning.getByRole("dialog", { name: "Reset GradeViewer data?" });
        const resetPassword = resetDialog.getByLabel("Current app password");
        const confirmReset = resetDialog.getByRole("button", { name: "Reset all app data" });
        await resetPassword.fill("incorrect-synthetic-password");
        await confirmReset.click();
        await resetDialog.getByText("That app password was not accepted.").waitFor();
        assert.equal((await (await other.request.get(base + "/api/status")).json()).schoologyConnected, true);
        await resetPassword.fill(next);
        await returning.evaluate(() => {
          const fetch = window.fetch;
          window.fetch = async (path, options) => {
            if (path !== "/api/reset") return fetch(path, options);
            window.fetch = fetch;
            const response = await fetch(path, options);
            if (!response.ok) return response;
            throw new TypeError("Synthetic response lost after reset");
          };
        });
        await Promise.all([
          returning.waitForNavigation({ waitUntil: "domcontentloaded" }),
          confirmReset.click(),
        ]);
        await returning.getByRole("heading", { name: "Choose a password", exact: true }).waitFor();
        assert.equal((await login(current.request, next)).status(), 403);
        assert.equal((await current.request.post(base + "/api/setup/finish", {
          headers: { Origin: base },
          data: { password: original },
        })).status(), 403);
        await returning.evaluate(() => localStorage.setItem("gradeviewer:setup-seen", "1"));
        await returning.reload();
        await returning
          .getByRole("heading", { name: "Choose a password", exact: true })
          .waitFor();
        const appPassword = returning.getByLabel("App password", { exact: true });
        for (const [width, height] of [[390, 844], [1280, 800]]) {
          await returning.setViewportSize({ width, height });
          const card = returning.locator(".owner-setup-layout");
          const bounds = await card.boundingBox();
          assert.ok(Math.abs(bounds.x + bounds.width / 2 - width / 2) < 2);
          assert.ok(Math.abs(bounds.y + bounds.height / 2 - height / 2) < 2);
          await returning.screenshot({ path: directory + "/choose-password-" + width + ".png" });
        }
        await returning.evaluate(() => {
          window.onboardingMountedApp = false;
          window.onboardingObserver = new MutationObserver(() => {
            if (document.querySelector("#root .app")) window.onboardingMountedApp = true;
          });
          window.onboardingObserver.observe(document.querySelector("#root"), { subtree: true, childList: true });
        });
        const replacement = "synthetic-fresh-password-after-reset";
        await appPassword.fill(replacement);
        const [firstPassword] = await Promise.all([
          returning.waitForResponse(
            (response) => new URL(response.url()).pathname === "/api/setup/finish",
          ),
          returning.getByRole("button", { name: "Save password and continue", exact: true }).click(),
        ]);
        assert.equal(firstPassword.status(), 200, "the resetting browser can set its new password");
        const newSetup = returning.getByRole("dialog", { name: "Connect your grades" });
        await newSetup.waitFor();
        await returning.keyboard.press("Escape");
        await returning.mouse.click(5, 5);
        assert.equal(await newSetup.isVisible(), true);
        await newSetup.getByRole("button", { name: "Skip grades", exact: true }).click();
        const installGuide = returning.getByRole("dialog", { name: "Add to Home Screen" });
        await installGuide.getByText("Bookmark this page", { exact: true }).waitFor();
        await installGuide.getByRole("heading", { name: "On your computer" }).waitFor();
        for (const name of ["iPhone / iPad", "Android"]) {
          await installGuide.getByRole("heading", { name, exact: true }).waitFor();
        }
        await installGuide.screenshot({ path: directory + "/setup-install-desktop.png" });
        await checkInstallButton(returning, installGuide, "setup-install-desktop-prompt.png");
        assert.equal(await returning.evaluate(() => {
          window.onboardingObserver.disconnect();
          return window.onboardingMountedApp;
        }), false);
        await installGuide.getByRole("button", { name: "Finish setup", exact: true }).click();
        assert.equal((await (await other.request.get(base + "/api/status")).json()).schoologyConnected, false);
        assert.equal(await returning.evaluate(async () => {
          const db = await new Promise((resolve, reject) => {
            const request = indexedDB.open("gradeviewer");
            request.onsuccess = () => resolve(request.result);
            request.onerror = reject;
          });
          return await new Promise((resolve) => {
            const request = db.transaction("state").objectStore("state").get("active");
            request.onsuccess = () => { db.close(); resolve(request.result?.courses.length ?? 0); };
          });
        }), 0);
        assert.equal((await login(current.request, next)).status(), 401);
        assert.equal((await login(current.request, replacement)).status(), 200);
        await returning.evaluate(() => localStorage.setItem("gradeviewer:setup-seen", "open"));
        await returning.reload();
        await newSetup.getByLabel("Schoology API key", { exact: true }).fill("fixture");
        await newSetup.getByLabel("Schoology API secret", { exact: true }).fill("fixture-secret");
        await newSetup.getByRole("button", { name: "Connect Schoology", exact: true }).click();
        const picker = returning.getByRole("dialog", { name: "Classes and GPA" });
        await picker.getByRole("switch", { name: "Use Dublin GPA scale" }).check();
        const biology = picker.getByRole("group", { name: "AP Biology", exact: true });
        await biology.getByLabel("Course level").selectOption("honors");
        await biology.getByRole("switch", { name: "Exclude from GPA" }).check();
        await picker.getByRole("group", { name: "AP Physics 1", exact: true })
          .getByRole("switch", { name: "Show in Grades" }).click();
        await picker.getByRole("button", { name: "Continue", exact: true }).click();
        await returning.getByRole("dialog", { name: "Appearance" })
          .getByRole("button", { name: "Continue", exact: true }).click();
        await installGuide.getByRole("button", { name: "View my grades", exact: true }).click();
        await returning.reload();
        const grades = returning.locator(".courses");
        await grades.getByRole("button", { name: /AP Biology/ }).waitFor();
        assert.equal(await grades.getByRole("button", { name: /AP Physics 1/ }).count(), 0);
        await returning.locator(".gpa-trigger").click();
        const estimate = returning.getByRole("dialog", { name: "Semester GPA", exact: true });
        await estimate.getByRole("button", { name: "Edit courses" }).click();
        const savedBiology = estimate.getByRole("group", { name: "AP Biology", exact: true });
        assert.equal(await savedBiology.getByRole("switch", { name: "Exclude from GPA" }).isChecked(), true);
        assert.equal(await savedBiology.getByRole("combobox", { name: /^Level/ }).inputValue(), "honors");
      } finally {
        await current.close();
        await other.close();
      }
    },
  );
  assert.deepEqual(errors, []);
  if (
    engine === "webkit" &&
    profile === "platform" &&
    !process.env.GRADEVIEWER_E2E_CHECK
  ) {
    const expectedOmitted =
      group in groupChecks
        ? [...groupChecks[group]].filter((name) => sharedChecks.has(name)).length
        : group === "grades"
          ? [...sharedChecks].filter((name) => !nonGradeChecks.has(name)).length
          : sharedChecks.size;
    assert.equal(
      omitted,
      expectedOmitted,
      "Browser coverage exclusions must match actual checks",
    );
  }
  if (!process.env.GRADEVIEWER_E2E_CHECK) {
    if (group in groupChecks) {
      const skipped =
        engine === "webkit" && profile === "platform" ? omitted : 0;
      assert.equal(completed, groupChecks[group].size + 1 - skipped);
    }
    if (group === "functional") assert.equal(omittedMotion, motionChecks.size);
    if (group === "grades") {
      const skipped =
        engine === "webkit" && profile === "platform" ? omitted : 0;
      assert.equal(completed, 25 - skipped);
    }
  }
  console.log(`Completed ${completed} browser/integration checks.`);
} catch (e) {
  console.error(e);
  if (browser) {
    const pages = browser.contexts().flatMap((c) => c.pages());
    for (let i = 0; i < pages.length; i++) {
      console.error(
        "Synthetic browser state:",
        await pages[i]
          .locator("body")
          .innerText()
          .catch(() => ""),
      );
      await pages[i]
        .screenshot({ path: directory + `/failure-${i}.png` })
        .catch(() => {});
    }
  }
  process.exitCode = 1;
} finally {
  await browser?.close();
  await stop();
  await rm(assets, { recursive: true, force: true });
}
