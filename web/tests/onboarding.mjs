import { chromium } from "playwright-core";
import { createServer } from "vite";
const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  configFile: false,
  optimizeDeps: { noDiscovery: true },
});
const { syntheticPayload } = await server.ssrLoadModule(
  "/tests/schoology-fixture.ts",
);
await server.close();
import assert from "node:assert/strict";
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
const origin = "https://fixture.test";
async function test(width, role, route, gpa, interrupt) {
  const p = await browser.newPage({
    viewport: { width, height: 830 },
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  p.setDefaultTimeout(8000);
  const label = [width, role, route, gpa, interrupt].join("-");
  let linked = false;
  const owner = role === "owner",
    user = {
      id: "student12345678",
      email: "student@example.test",
      role,
      features: {
        schoology: true,
        campus: true,
        carmen: owner,
        dublinGpa: gpa !== "disabled",
        osuGpa: owner,
        admin: owner,
      },
    };
  let workspaceRevision = 0;
  let workspaceSaved = undefined;
  const portal = { connected: false, needsReconnect: false, selected: [] };
  const status = () => ({
    authenticated: true,
    user,
    sessionExpires: Date.now() + 86400000,
    schoologyConnected: linked,
    connected: linked,
    account: linked ? "sample-student" : undefined,
    revision: linked ? 1 : 0,
    workspaceRevision,
    portals: { campus: portal, ...(owner ? { carmen: portal } : {}) },
  });
  const payloads = ["100", "101"].map((id) => ({
    id,
    ...syntheticPayload(id),
  }));
  const scan = {
    scan: "scan-1",
    account: "sample-student",
    reused: [],
    roots: {
      sections: {
        data: { section: payloads.map((x) => x.section) },
        next: false,
      },
      grades: {
        ok: true,
        value: {
          data: { section: payloads.flatMap((x) => x.grades.section) },
          next: false,
        },
      },
    },
  };
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.route("**/*", async (r) => {
    const path = new URL(r.request().url()).pathname;
    if (!path.startsWith("/api/"))
      return r.fulfill({
        path: process.cwd() + "/dist" + (path === "/" ? "/index.html" : path),
      });
    const send = (json) => r.fulfill({ json });
    const b = r.request().postDataJSON();
    switch (path.slice(5)) {
      case "status":
        return send(status());
      case "refresh/start":
        return send({
          status: status(),
          ...(linked ? { schoology: { ok: true, value: scan } } : {}),
        });
      case "scan/reuse":
        return send({ ok: true });
      case "scan/start":
        return send(scan);
      case "scan/read-batch":
        return send({ results: b.jobs.map((j) => answerScanJob(payloads, j)) });
      case "scan/read":
        return send(answerScanJob(payloads, b).value);
      case "scan/commit":
        linked = true;
        return send({ ok: true, revision: 1 });
      case "workspace":
        if (r.request().method() === "POST") {
          workspaceRevision++;
          workspaceSaved = b?.saved;
          return send({ ok: true, revision: workspaceRevision, updatedAt: Date.now() });
        }
        return send({
          revision: workspaceRevision,
          ...(workspaceSaved ? { saved: workspaceSaved } : {}),
          status: status(),
        });
      default:
        errors.push(path);
        return r.fulfill({ status: 404, json: { error: "notFound" } });
    }
  });
  const btn = (name) =>
    p.getByRole("button", { name, exact: typeof name === "string" });
  const click = async (name) => btn(name).click();
  const heading = (name) =>
    p.getByRole("heading", { name, exact: true }).waitFor();
  const snap = async (name) => {
    if (process.env.SHOTS) await p.screenshot({ path: label + name + ".png" });
    assert(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
  };
  const connect = async () => {
    await p.getByLabel("Schoology API key").fill("synthetic-key-000");
    await p.getByLabel("Schoology API secret").fill("synthetic-secret-000");
    await click(/^Connect( Schoology)?$/);
  };
  try {
    await p.goto(origin);
    await heading("Connect Schoology");
    if (interrupt) {
      if (owner) {
        await click("Use CarmenCanvas");
        await click("Use Schoology");
      }
      await click(/Import your backup/);
      await click("Back to Schoology setup");
    }
    if (route === "skip") await click("Skip for now");
    else {
      await connect();
      await heading(gpa === "disabled" ? "Visible classes" : "Classes and GPA");
      if (gpa === "now" || gpa === "credits") {
        await p.getByText("Use Dublin GPA scale", { exact: true }).click();
        if (gpa === "credits") {
          await p.getByText("Weight by semester credits").click();
          for (const input of await p
            .locator(".setup-courses input[type=number]:visible")
            .all())
            await input.fill("0.5");
        }
      }
      await snap("courses");
      await click("Continue");
    }
    await heading("Appearance");
    if (interrupt) {
      await click(route === "skip" ? "Back to connections" : "Back to classes");
      await click(route === "skip" ? "Skip for now" : "Continue");
      await heading("Appearance");
      await p.reload();
      await heading("Appearance");
    }
    await click("Continue");
    await heading("Finish setup");
    await snap("extras");
    if (interrupt) {
      await click("Back to appearance");
      await click("Continue");
    }
    await btn(route === "skip" ? "Go to Settings" : "View my grades").waitFor();
    await click(
      /View my grades|Finish later|Go to Settings|Finish setup|Go to Grades/,
    );
    await p.locator("dialog[open]").waitFor({ state: "hidden" });
    await snap("end");
    if (route === "skip") {
      await p.getByLabel("Schoology API key").waitFor();
      await connect();
    }
    await btn(/AP Biology/)
      .first()
      .waitFor();
    if (gpa === "later") {
      await p.locator(".gpa-trigger").click();
      await click("Use Dublin GPA scale");
      await p.locator(".gpa-dialog-bar").waitFor();
      await p.keyboard.press("Escape");
    }
    await p.reload();
    await btn(/AP Biology/)
      .first()
      .waitFor();
    if (gpa === "disabled")
      assert.equal(await p.locator(".gpa-trigger").count(), 0);
    else {
      await p.locator(".gpa-trigger").waitFor();
      assert.equal(
        await p.locator(".gpa-setup-badge").count(),
        gpa === "off" ? 1 : 0,
      );
    }
    assert.deepEqual(errors, []);
    console.log("PASS", label);
  } catch (e) {
    console.log(
      "FAIL",
      label,
      e.message.slice(0, 200),
      errors,
      (await p.locator("body").innerText()).slice(-340),
    );
    process.exitCode = 1;
  } finally {
    await p.close();
  }
}
function answerScanJob(payloads, job) {
  const p = payloads.find((x) => x.id === String(job.section));
  if (!p) return { ok: false, error: "notFound", status: 404 };
  if (job.resource === "section")
    return { ok: true, value: { data: p.section, next: false } };
  if (job.resource === "grades")
    return { ok: true, value: { data: p.grades, next: false } };
  if (job.resource === "items")
    return { ok: true, value: { data: { assignment: p.items }, next: false } };
  if (job.resource === "categories")
    return {
      ok: true,
      value: { data: { grading_category: p.categories }, next: false },
    };
  if (job.resource === "periods")
    return {
      ok: true,
      value: { data: { grading_period: p.periods }, next: false },
    };
  if (job.resource === "scales")
    return { ok: true, value: { data: { grading_scale: [] }, next: false } };
  return { ok: true, value: { data: {}, next: false } };
}
let cases = [];
for (let w of [390, 1280])
  for (let role of ["owner", "member"])
    for (let route of ["skip", "connect"])
      for (let gpa of route === "skip"
        ? ["later", "off", "disabled"]
        : ["now", "credits", "later", "off", "disabled"])
        for (let resume of [false, true])
          cases.push([w, role, route, gpa, resume]);

try {
  while (cases.length)
    await Promise.all(cases.splice(0, 4).map((args) => test(...args)));
} finally {
  await browser.close();
}
