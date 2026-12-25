import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const pkgVersion = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
).version;

const account = "synthetic-owner";
const now = new Date("2026-11-30T17:00:00Z");
const status = {
  account,
  authenticated: true,
  connected: true,
  schoologyConnected: true,
  sessionExpires: +now + 3_600_000,
};
const server = await createServer({
  server: { host: "127.0.0.1", port: 0, hmr: false },
});
await server.listen();
const base = "http://127.0.0.1:" + server.httpServer.address().port;
let browser;

async function check(
  name,
  run,
  routeApi = async () => false,
  { viewport = { width: 1280, height: 720 }, reducedMotion = "reduce", hasTouch = false } = {},
) {
  const context = await browser.newContext({
    viewport,
    hasTouch,
    reducedMotion,
    serviceWorkers: "block",
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.clock.install({ time: now });
    await page.route(base + "/fixture", (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
    );
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (await routeApi(path, route, page)) return;
      if (path === "/api/status") return route.fulfill({ json: status });
      if (path === "/api/carmen/start")
        return route.fulfill({
          json: { url: base + "/fixture", expires: status.sessionExpires },
        });
      return route.fulfill({
        status: 404,
        json: { error: "unexpectedRequest" },
      });
    });
    await page.goto(base + "/fixture");
    await page.evaluate(async ({ account, sessionExpires }) => {
      const repository = await import("/src/repository.ts");
      const { syntheticCourses } = await import("/tests/schoology-fixture.ts");
      const courses = syntheticCourses().map((c) => ({
        ...c,
        fetched: Date.now() + 60_000,
      }));
      await repository.save({ schema: 1, account, courses, scenarios: {} });
      await repository.rememberAccess(account, sessionExpires);
    }, status);
    await page.goto(base);
    await page.locator(".desktop-refresh:not([disabled])").waitFor({ state: hasTouch ? "attached" : "visible" });
    await run(page);
    console.log("PASS " + name);
  } catch (error) {
    process.exitCode = 1;
    console.error("FAIL " + name, error);
  } finally {
    await context.close();
  }
}

const drag = (locator, dx, dy, end = "touchend") =>
  locator.evaluate(
    async (node, { dx, dy, end }) => {
      const send = (type, x, y) => {
        const touch = new Touch({
          identifier: 1,
          target: node,
          clientX: x,
          clientY: y,
        });
        node.dispatchEvent(
          new TouchEvent(type, {
            bubbles: true,
            cancelable: true,
            touches:
              type === "touchend" || type === "touchcancel"
                ? []
                : [touch],
            changedTouches: [touch],
          }),
        );
      };
      send("touchstart", 8, 100);
      send("touchmove", 8 + dx, 100 + dy);
      const transform = node.closest("dialog, main")?.style.transform;
      send("touchmove", 8 + dx, 100 + dy);
      if (end) send(end, 8 + dx, 100 + dy);
      return transform;
    },
    { dx, dy, end },
  );

async function openBiology(page) {
  await page
    .locator(".courses")
    .getByRole("button", { name: /AP Biology/ })
    .click();
}

async function editGpa(page) {
  await page.locator(".gpa-trigger").click();
  const dialog = page.getByRole("dialog", { name: "Semester GPA" });
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "Use Dublin GPA scale" }).click();
  await dialog.getByRole("button", { name: "Edit courses" }).click();
  return dialog;
}

function animatedProperties(frames) {
  return [
    ...new Set(
      frames.flatMap((frame) =>
        Object.keys(frame).filter(
          (key) =>
            !["offset", "computedOffset", "easing", "composite"].includes(key),
        ),
      ),
    ),
  ].sort();
}

function assertSurfaceMotion(keyframes, from, to) {
  const surface = keyframes.filter((frames) =>
    animatedProperties(frames).includes("transform"),
  );
  assert.equal(surface.length, 1, JSON.stringify(keyframes));
  const frames = surface[0];
  assert.deepEqual(animatedProperties(frames), ["opacity", "transform"]);
  assert.equal(frames[0].opacity, from);
  assert.equal(frames.at(-1).opacity, to);
  assert.notEqual(frames[0].transform, frames.at(-1).transform);
  for (const frames of keyframes.filter((frames) => frames !== surface[0]))
    assert.deepEqual(animatedProperties(frames), ["opacity"]);
}

async function reduceMotion(page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForFunction(
    () => document.documentElement.dataset.motion === "reduce",
  );
}

try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });

  await check(
    "one tap opens a centered desktop assignment editor",
    async (page) => {
      await openBiology(page);
      await page.locator(".assignment-main").first().click();
      const box = await page
        .getByRole("dialog", { name: "Edit Assignment Grade" })
        .boundingBox();
      assert.ok(box.width < 1280 && Math.abs(box.x + box.width / 2 - 640) < 1);
      assert.ok(Math.abs(box.y + box.height / 2 - 360) < 1);
    },
  );

  await check(
    "phone navigation, touch focus, sheet dismissal and rubber-band refresh",
    async (page) => {
      const scroller = page.locator(".app-scroll");
      await scroller.evaluate((node) =>
        Object.defineProperty(node, "scrollTop", {
          configurable: true,
          value: -18,
        }),
      );
      await drag(scroller, 0, 220, null);
      await page
        .locator('.pull-refresh[data-phase="pulling"][data-armed="true"]')
        .waitFor();
      await scroller.evaluate((node) => {
        delete node.scrollTop;
        node.dispatchEvent(new TouchEvent("touchcancel"));
      });
      await page
        .locator('.pull-refresh[data-phase="idle"]')
        .waitFor({ state: "attached" });
      const dividers = await page.locator(".courses .course + .course").evaluateAll((nodes) =>
        nodes.map((node) => parseFloat(getComputedStyle(node, "::before").height)),
      );
      assert.ok(dividers.length > 0 && dividers.every((height) => height >= 0.5));
      await openBiology(page);
      await scroller.evaluate((node) => node.scrollTo(0, 180));
      const bar = page.locator('.ios-nav-bar[data-scrolled="true"]');
      await bar.waitFor();
      assert.equal((await bar.boundingBox()).y, 0);
      assert.ok((await bar.locator(".back").boundingBox()).y >= 0);
      const chart = page.locator(".chart");
      await chart.tap();
      await chart.focus();
      const outline = () =>
        chart.evaluate((node) => getComputedStyle(node).outlineStyle);
      assert.equal(await outline(), "none");
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      assert.equal(
        await chart.evaluate((node) => node === document.activeElement),
        true,
      );
      assert.notEqual(await outline(), "none");
      const row = page.locator(".assignment-main").first();
      await row.tap();
      const editor = page.getByRole("dialog", {
        name: "Edit Assignment Grade",
      });
      await editor.waitFor();
      await editor.evaluate((node) =>
        Promise.all(node.getAnimations().map((a) => a.finished)),
      );
      const box = await editor.boundingBox();
      assert.equal(box.x, 0);
      assert.equal(box.width, 390);
      assert.equal(box.y + box.height, 844);
      await page.touchscreen.tap(195, box.y / 2);
      await editor.waitFor({ state: "detached" });
      await row.tap();
      await drag(editor.locator(".dialog-grabber"), 0, 110);
      await editor.waitFor({ state: "detached" });
      await row.tap();
      const input = editor.getByLabel("Score", { exact: true });
      await input.fill("7");
      assert.equal(
        await drag(editor.locator(".dialog-grabber"), 0, 110),
        "translate3d(0px, 22px, 0px)",
      );
      await editor.evaluate((node) =>
        Promise.all(node.getAnimations().map((a) => a.finished)),
      );
      assert.equal(await input.inputValue(), "7");
      await editor.getByLabel("Close dialog").click();
      await editor.waitFor({ state: "detached" });
      const main = page.locator("main");
      assert.equal(await drag(main, 36, 0), "translate3d(36px, 0px, 0px)");
      await page
        .locator("main[data-swiping-back]")
        .waitFor({ state: "detached" });
      assert.equal(await main.evaluate((node) => node.style.transform), "");
      await drag(main, 36, 0);
      await main.evaluate((node) => {
        for (const animation of node.getAnimations()) animation.cancel();
      });
      await page
        .locator("main[data-swiping-back]")
        .waitFor({ state: "detached" });
      assert.equal(await main.evaluate((node) => node.style.transform), "");
      await page.locator("button.back").waitFor();
      await drag(main, 160, 0);
      await page.locator(".courses").waitFor();
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("heading", { name: "Settings", exact: true }).waitFor();
      assert.equal(await page.locator(".desktop-only-preference").isVisible(), false);
    },
    undefined,
    {
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      reducedMotion: "no-preference",
    },
  );

  await check(
    "Q2 pull keeps compact navigation fixed and period observers stable",
    async (page) => {
      await openBiology(page);
      await page.getByRole("button", { name: "View All Assignments" }).click();
      const q2 = page.getByRole("button", { name: "Q2", exact: true });
      await q2.click();
      assert.equal(await q2.getAttribute("aria-pressed"), "true");
      const bar = page.locator('.app > .ios-nav-bar[data-view="assignments"]');
      const rect = await bar.boundingBox();
      assert.ok(
        (await page.locator(".pills").boundingBox()).y - rect.y - rect.height >=
          12,
      );
      await bar.evaluate((node) => {
        window.churn = [];
        new MutationObserver(() => window.churn.push("scrolled")).observe(
          node,
          {
            attributeFilter: ["data-scrolled"],
          },
        );
        const scroller = node.closest(".app-scroll");
        const remove = scroller.removeEventListener;
        scroller.removeEventListener = function (type, ...args) {
          if (type === "scroll") window.churn.push("scroll listener");
          return remove.call(this, type, ...args);
        };
        const observe = ResizeObserver.prototype.observe;
        ResizeObserver.prototype.observe = function (target, options) {
          if (target.closest(".pills")) window.churn.push("observe");
          return observe.call(this, target, options);
        };
      });
      const gate = Promise.withResolvers();
      await page.route("**/api/refresh/start", async (route) => {
        await gate.promise;
        await route.fulfill({ json: { status } });
      });
      const checkPull = async (phase) => {
        const pull = page.locator(`.pull-refresh[data-phase="${phase}"]`);
        await pull.waitFor();
        const layout = await pull.evaluate((node) => {
          const bar = document.querySelector(".ios-nav-bar");
          const rect = bar.getBoundingClientRect();
          const spinner = node
            .querySelector(".loading-indicator")
            .getBoundingClientRect();
          const hit = document.elementFromPoint(
            spinner.x + spinner.width / 2,
            spinner.y + spinner.height / 2,
          );
          return {
            position: getComputedStyle(bar).position,
            top: rect.top,
            below: node.getBoundingClientRect().top >= rect.bottom,
            visible:
              !!hit &&
              !hit.closest(".ios-nav-bar") &&
              getComputedStyle(node).opacity === "1",
            churn: window.churn,
          };
        });
        assert.deepEqual(layout, {
          position: "fixed",
          top: 0,
          below: true,
          visible: true,
          churn: [],
        });
      };
      try {
        await drag(q2, 0, 220, null);
        await checkPull("pulling");
        const started = page.waitForRequest("**/api/refresh/start");
        await q2.dispatchEvent("touchend");
        await started;
        await checkPull("refreshing");
      } finally {
        gate.resolve();
      }
      const pills = page.locator(".pills");
      await pills.evaluate((node) => {
        Object.defineProperty(node, "scrollWidth", {
          configurable: true,
          value: node.clientWidth + 120,
        });
        Object.defineProperty(node, "scrollLeft", {
          configurable: true,
          value: 24,
        });
      });
      await drag(pills.locator("button").first(), 80, 0);
      assert.equal(
        await page.locator("main").evaluate((node) => node.style.transform),
        "",
      );
      assert.equal(await pills.isVisible(), true);
    },
    undefined,
    { viewport: { width: 390, height: 844 }, hasTouch: true },
  );

  await check("verified access expires while a course is open", async (page) => {
    await openBiology(page);
    await page.clock.fastForward(3_601_000);
    await page.getByRole("button", { name: "Unlock app" }).waitFor();
    assert.equal(await page.getByText("AP Biology").count(), 0);
  });

  await check("a displayed minimum final score meets the target", async (page) => {
    await openBiology(page);
    await page.locator(".detail-actions")
      .getByRole("button", { name: "Final Grade Calculator" }).click();
    const dialog = page.getByRole("dialog");
    const current = dialog.getByLabel("Current grade (%)", { exact: true });
    await current.fill("91");
    await dialog.getByRole("button", { name: "15%", exact: true }).click();
    const needed = dialog.locator(".final-grade-value");
    assert.equal(await needed.innerText(), "84.34%");
    await current.fill("90");
    assert.equal(await needed.innerText(), "90%");
    const target = dialog.getByLabel("Target grade (%)", { exact: true });
    await dialog.getByLabel("Final weight (%)", { exact: true }).fill("20.0");
    assert.equal(await dialog.getByRole("button", { name: "20%", exact: true }).getAttribute("aria-pressed"), "true");
    await current.fill("80");
    assert.equal(await needed.innerText(), "130%");
    assert.match(await dialog.locator(".final-note").innerText(), /84%/);
    await current.fill("95");
    await target.fill("75");
    assert.equal(await needed.innerText(), "0%");
    assert.match(await dialog.locator(".final-note").innerText(), /76%/);
  });

  await check(
    "assignment grade Save returns keyboard focus to the menu trigger",
    async (page) => {
      await openBiology(page);
      const trigger = page.locator(".assignment .menu summary").first();
      await trigger.press("Enter");
      await page
        .getByRole("button", { name: "Edit Grade", exact: true })
        .press("Enter");
      const score = page.getByLabel("Score", { exact: true });
      await score.fill("7");
      await score.press("Enter");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      assert.equal(
        await trigger.evaluate((node) => document.activeElement === node),
        true,
      );
    },
  );

  await check(
    "the course menu closes when its trigger scrolls above the 390×568 viewport",
    async (page) => {
      await page.setViewportSize({ width: 390, height: 568 });
      await openBiology(page);
      const trigger = page.getByLabel("Course options", { exact: true });
      await trigger.press("Enter");
      await page.locator(".menu[open]").waitFor();
      await page.locator(".app-scroll").evaluate((scroller) => {
        scroller.scrollTop = scroller.scrollHeight;
      });
      assert.equal(
        await trigger.evaluate(
          (node) =>
            node.getBoundingClientRect().bottom <=
            node.closest(".app-scroll").getBoundingClientRect().top,
        ),
        true,
      );
      await page.locator(".menu[open]").waitFor({ state: "detached" });
    },
  );

  await check(
    "CarmenCanvas keeps its title on one line as the sign-in badge wraps",
    async (page) => {
      await page.setViewportSize({ width: 375, height: 667 });
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      const heading = page
        .locator(".connection-heading")
        .filter({ hasText: "CarmenCanvas" });
      await heading.click();
      await page
        .getByRole("button", { name: "Connect CarmenCanvas", exact: true })
        .click();
      await heading.getByText("Ready to sign in", { exact: true }).waitFor();
      await heading.getByText("Experimental", { exact: true }).waitFor();
      for (const [width, wraps] of [
        [375, false],
        [320, true],
      ]) {
        await page.setViewportSize({ width, height: 667 });
        assert.deepEqual(
          await heading.evaluate((node) => {
            const title = new Range();
            title.selectNodeContents(node.querySelector("strong").firstChild);
            const status = node
              .querySelector(".connection")
              .getBoundingClientRect();
            return [
              title.getClientRects().length,
              title.getBoundingClientRect().bottom <= status.top,
              node.scrollWidth === node.clientWidth,
            ];
          }),
          [1, wraps, true],
        );
      }
    },
  );

  await check(
    "Schoology course displays derive the letter from a cached percentage",
    async (page) => {
      await page.evaluate(async (account) => {
        const { update } = await import("/src/repository.ts");
        await update(account, (current) => ({
          ...current,
          courses: current.courses.map((course) => {
            if (course.term.id !== "p3") return course;
            if (course.title === "AP Biology")
              return { ...course, grade: { percent: 92.5, letter: "B+" } };
            if (course.title === "AP Physics 1")
              return { ...course, grade: { letter: "P" } };
            return course;
          }),
        }));
      }, account);
      await page.reload();
      const courses = page.locator(".courses");
      const biology = courses.getByRole("button", { name: /AP Biology/ });
      await biology.waitFor();
      assert.deepEqual(
        await biology.locator(".grade > span").allTextContents(),
        ["92.5%", "A"],
      );
      const physics = courses.getByRole("button", { name: /AP Physics 1/ });
      assert.equal(await physics.locator(".grade").textContent(), "—");
      await biology.click();
      assert.deepEqual(
        await page.locator(".summary .grade > span").allTextContents(),
        ["92.5%", "A"],
      );
    },
  );

  await check(
    "GPA Save migrates edited rows and preserves settings after a semester date shift",
    async (page) => {
      const dialog = await editGpa(page);
      const biology = dialog.getByRole("group", { name: "AP Biology" });
      const level = biology.getByLabel("Level");
      await level.selectOption("honors");
      const oldKey = (await level.getAttribute("name")).replace(/:level$/, "");
      const newKey = await page.evaluate(async (oldKey) => {
        const repository = await import("/src/repository.ts");
        const { gpaSemesters } = await import("/src/core/gpa.ts");
        const current = await repository.load();
        const courses = current.courses.map((c) =>
          c.term.id === "p3"
            ? { ...c, term: { ...c.term, end: c.term.end + 86_400_000 } }
            : c,
        );
        await repository.update(current.account, (s) => ({
          ...s,
          courses,
          gpa: { ...s.gpa, courses: { [oldKey]: { credits: 0.5 } } },
        }));
        return JSON.stringify([
          gpaSemesters(courses)[0].id,
          JSON.parse(oldKey)[1],
        ]);
      }, oldKey);
      assert.notEqual(oldKey, newKey);
      await dialog.getByRole("button", { name: "Save GPA settings" }).click();
      await dialog.getByRole("button", { name: "Edit courses" }).waitFor();
      assert.deepEqual(
        await page.evaluate(async () => {
          const { load } = await import("/src/repository.ts");
          return (await load()).gpa.courses;
        }),
        { [newKey]: { level: "honors", credits: 0.5 } },
      );
    },
  );

  await check(
    "GPA Save keeps the form open and reports a hidden edited course",
    async (page) => {
      const dialog = await editGpa(page);
      const level = dialog
        .getByRole("group", { name: "AP Biology" })
        .getByLabel("Level");
      await level.selectOption("honors");
      await page.evaluate(async () => {
        const repository = await import("/src/repository.ts");
        const { physicalKey } = await import("/src/core/periods.ts");
        const current = await repository.load();
        const biology = current.courses.find((c) => c.title === "AP Biology");
        await repository.mergeVisibility(current.account, {
          account: biology.fields.user_id,
          scope: "synthetic-connection",
          revision: 1,
          hidden: [physicalKey(biology)],
        });
      });
      const save = dialog.getByRole("button", { name: "Save GPA settings" });
      await save.click();
      const error = dialog.locator("form").getByRole("alert");
      await error.waitFor();
      assert.match(await error.innerText(), /course list changed/);
      assert.equal(await level.inputValue(), "honors");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      assert.equal(await error.count(), 0);
    },
  );

  const requests = [];
  let workerCooldown;
  const throttled = { status: 429, error: "rateLimited", retryAfter: 1 };
  await check(
    "foreground Schoology retry claims once, refreshes Campus, and stops on a second 429",
    async (page) => {
      await page.getByLabel("Refresh grades", { exact: true }).click();
      const retryPhase = async (phase) => {
        const until = Date.now() + 10_000;
        while (Date.now() < until) {
          const current = await page.evaluate(
            async () =>
              (await (await import("/src/repository.ts")).refreshRetry())
                ?.phase,
          );
          if (current === phase) return;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        throw new Error("Timed out waiting for retry phase " + phase);
      };
      const idle = page.locator('.desktop-refresh[aria-busy="false"]');
      await retryPhase("waiting");
      assert.equal(await page.getByRole("alert").count(), 0);
      assert.equal(await page.locator(".refresh-status").count(), 0);
      await idle.waitFor();
      const visibility = (value) =>
        page.evaluate((value) => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value,
          });
          document.dispatchEvent(new Event("visibilitychange"));
        }, value);
      await visibility("hidden");
      requests.length = 0;
      await page.clock.fastForward(70_000);
      assert.deepEqual(requests, []);
      workerCooldown = await page.evaluate(() => Date.now() + 10_000);
      const campusRefreshed = page.waitForResponse((response) =>
        response.url().endsWith("/api/campus/snapshot"),
      );
      await visibility("visible");
      await campusRefreshed;
      await idle.waitFor();
      assert.deepEqual(requests, ["/api/status", "/api/campus/snapshot"]);
      const deferred = await page.evaluate(async () =>
        (await import("/src/repository.ts")).refreshRetry(),
      );
      assert.equal(deferred.phase, "waiting");
      assert.ok(deferred.due >= workerCooldown + 5000);

      await visibility("hidden");
      requests.length = 0;
      await page.clock.fastForward(16_000);
      assert.deepEqual(requests, []);
      await visibility("visible");
      await retryPhase("failed");
      assert.equal(await page.getByRole("alert").count(), 0);
      assert.equal(await page.locator(".refresh-status").count(), 0);
      await idle.waitFor();
      const expected = [
        "/api/status",
        "/api/scan/start:attempted",
        "/api/campus/snapshot",
      ];
      assert.deepEqual(requests, expected);
      await page.clock.fastForward("30:00");
      assert.deepEqual(requests, expected);
    },
    async (path, route, page) => {
      const withCampus = {
        ...status,
        cooldown: workerCooldown,
        portals: {
          campus: { connected: true, needsReconnect: false, selected: [] },
        },
      };
      if (path === "/api/refresh/start") {
        requests.push(path);
        await route.fulfill({
          json: {
            status: withCampus,
            schoology: { ok: false, ...throttled },
            campus: {
              ok: true,
              value: { account: "synthetic-campus", courses: [] },
            },
          },
        });
      } else if (path === "/api/status") {
        requests.push(path);
        await route.fulfill({ json: withCampus });
      } else if (path === "/api/scan/start") {
        const phase = await page.evaluate(
          async () =>
            (await (await import("/src/repository.ts")).refreshRetry())?.phase,
        );
        requests.push(path + ":" + phase);
        await route.fulfill({ status: 429, json: throttled });
      } else if (path === "/api/campus/snapshot") {
        requests.push(path);
        await route.fulfill({
          json: { account: "synthetic-campus", courses: [] },
        });
      } else return false;
      return true;
    },
  );

  await check(
    "iOS Safari menu touch sequence runs menu items, outside pointerdown closes, and Tab focusin closes",
    async (page) => {
      await openBiology(page);
      const trigger = page.getByLabel("Course options", { exact: true });
      await trigger.click();
      await page.locator(".menu[open]").waitFor();
      await page
        .locator(".menu[open]")
        .getByRole("button", { name: "Final Grade Calculator", exact: true })
        .evaluate((button) => {
          const summary = button.closest(".menu").querySelector("summary");
          button.dispatchEvent(
            new PointerEvent("pointerdown", { bubbles: true }),
          );
          window.dispatchEvent(
            new PointerEvent("pointerup", { bubbles: true }),
          );
          summary.dispatchEvent(
            new FocusEvent("blur", { bubbles: true, relatedTarget: null }),
          );
          button.click();
        });
      const final = page.getByRole("dialog", {
        name: "Final grade",
        exact: true,
      });
      await final.waitFor();
      assert.equal(
        await final.evaluate((node) => node.matches("dialog:modal")),
        true,
      );
      await final
        .getByRole("button", { name: "Close dialog", exact: true })
        .click();
      await final.waitFor({ state: "detached" });
      const rowTrigger = page.locator(".assignment .menu summary").first();
      await rowTrigger.click();
      await page.locator(".assignment .menu[open]").waitFor();
      await page
        .getByRole("button", { name: "Edit Grade", exact: true })
        .evaluate((button) => {
          const summary = button.closest(".menu").querySelector("summary");
          button.dispatchEvent(
            new PointerEvent("pointerdown", { bubbles: true }),
          );
          window.dispatchEvent(
            new PointerEvent("pointerup", { bubbles: true }),
          );
          summary.dispatchEvent(
            new FocusEvent("blur", { bubbles: true, relatedTarget: null }),
          );
          button.click();
        });
      await page.getByRole("dialog").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });

      await trigger.click();
      await page.locator(".menu[open]").waitFor();
      await page.locator(".summary strong").evaluate((el) => {
        el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      });
      assert.equal(await page.locator(".menu[open]").count(), 0);

      await trigger.click();
      await page.locator(".menu[open]").waitFor();
      await page.locator(".view-all").focus();
      assert.equal(await page.locator(".menu[open]").count(), 0);
    },
    async () => false,
    { viewport: { width: 390, height: 844 }, reducedMotion: "reduce" },
  );

  await check(
    "course menu enters and exits with transform and opacity, then closes immediately with reduced motion",
    async (page) => {
      await openBiology(page);
      const trigger = page.getByLabel("Course options", { exact: true });
      const full = await trigger.evaluate(async (node) => {
        const menu = node.closest("details");
        const items = menu.querySelector(".menu-items");
        const read = () => items.getAnimations();
        node.click();
        const entering = read();
        const opening = entering.map((a) => a.effect.getKeyframes());
        await Promise.all(entering.map((a) => a.finished));
        const settledOpen = menu.open && read().length === 0;
        node.click();
        const leaving = read();
        const closing = leaving.map((a) => a.effect.getKeyframes());
        const openDuringClose = menu.open && items.inert;
        await Promise.all(leaving.map((a) => a.finished));
        return {
          opening,
          settledOpen,
          closing,
          openDuringClose,
          settledClosed: !menu.open && !items.inert && read().length === 0,
        };
      });
      assert.equal(full.opening.length, 1);
      assert.equal(full.closing.length, 1);
      assertSurfaceMotion(full.opening, "0", "1");
      assertSurfaceMotion(full.closing, "1", "0");
      assert.equal(full.settledOpen, true);
      assert.equal(full.openDuringClose, true);
      assert.equal(full.settledClosed, true);
      await page
        .locator(".menu[open] .menu-items")
        .waitFor({ state: "detached" });
      assert.equal(
        await page.getByRole("button", { name: "Categories" }).count(),
        0,
      );

      await reduceMotion(page);
      const reduced = await trigger.evaluate((node) => {
        const menu = node.closest("details");
        node.click();
        const opened = menu.open;
        const entering = menu.getAnimations({ subtree: true }).length;
        node.click();
        return {
          opened,
          entering,
          closed: !menu.open,
          leaving: menu.getAnimations({ subtree: true }).length,
        };
      });
      assert.deepEqual(reduced, {
        opened: true,
        entering: 0,
        closed: true,
        leaving: 0,
      });
    },
    async () => false,
    { viewport: { width: 390, height: 844 }, reducedMotion: "no-preference" },
  );

  await check(
    "period pill indicator slides between quarters and aligns immediately with reduced motion",
    async (page) => {
      await openBiology(page);
      await page.locator(".view-all").click();
      const pills = page.getByRole("group", { name: "Assignment periods" });
      await pills.locator('.pills-indicator[data-ready="true"]').waitFor();
      const switchQuarter = (quarter) =>
        pills
          .getByRole("button", { name: quarter, exact: true })
          .evaluate(async (button) => {
            const indicator =
              button.parentElement.querySelector(".pills-indicator");
            const position = (node) => node.getBoundingClientRect().left;
            const before = position(indicator);
            button.click();
            await new Promise(requestAnimationFrame);
            const animations = indicator.getAnimations();
            const keyframes = animations.map((a) => a.effect.getKeyframes());
            let during;
            if (animations.length === 1) {
              const [animation] = animations;
              animation.pause();
              animation.currentTime =
                Number(animation.effect.getTiming().duration) / 2;
              during = position(indicator);
              animation.finish();
              await animation.finished;
            }
            return {
              before,
              during,
              after: position(indicator),
              target: position(button),
              selected: button.getAttribute("aria-pressed"),
              keyframes,
              remaining: indicator.getAnimations().length,
            };
          });
      for (const motion of ["full", "reduce"]) {
        if (motion === "reduce") await reduceMotion(page);
        for (const quarter of ["Q1", "Q2"]) {
          const result = await switchQuarter(quarter);
          assert.equal(result.selected, "true", quarter);
          assert.ok(Math.abs(result.before - result.after) > 1, quarter);
          assert.ok(Math.abs(result.target - result.after) < 1, quarter);
          assert.equal(result.remaining, 0, quarter);
          if (motion === "reduce") {
            assert.deepEqual(result.keyframes, []);
          } else {
            assert.deepEqual(result.keyframes.map(animatedProperties), [
              ["transform"],
            ]);
            assert.ok(
              Math.min(result.before, result.after) < result.during &&
                result.during < Math.max(result.before, result.after),
              quarter,
            );
          }
        }
      }
    },
    async () => false,
    { viewport: { width: 390, height: 844 }, reducedMotion: "no-preference" },
  );

  await check(
    "final grade and score dialogs animate on the backdrop and dismiss safely with either motion setting",
    async (page) => {
      await openBiology(page);
      const course = page.getByRole("heading", {
        name: "AP Biology",
        exact: true,
      });
      const assignment = page.locator(".recent-card .assignment").first();
      const assignmentTitle = await assignment
        .locator(".row-text strong")
        .innerText();
      const savedScore = await assignment.locator(".score").innerText();
      for (const motion of ["full", "reduce"]) {
        if (motion === "reduce") await reduceMotion(page);
        for (const title of ["Final grade", "Edit Assignment Grade"]) {
          const final = title === "Final grade";
          for (const dirty of [false, true]) {
            if (!final) await assignment.locator(".menu summary").click();
            const trigger = final
              ? page
                  .locator(".detail-actions")
                  .getByRole("button", { name: "Final Grade Calculator" })
              : assignment.getByRole("button", { name: "Edit Grade" });
            const opening = await trigger.evaluate(async (node) => {
              node.click();
              await new Promise(requestAnimationFrame);
              const dialog = document.querySelector("dialog:modal");
              const animations = dialog
                .getAnimations({ subtree: true })
                .filter((a) => a.effect.target === dialog);
              const keyframes = animations.map((a) => a.effect.getKeyframes());
              await Promise.all(animations.map((a) => a.finished));
              return keyframes;
            });
            if (motion === "full") assertSurfaceMotion(opening, "0", "1");
            else assert.deepEqual(opening, []);
            const dialog = page.getByRole("dialog", { name: title, exact: true });
            if (!final)
              assert.equal(
                await dialog.locator(".dialog-subtitle").innerText(),
                assignmentTitle,
              );
            const input = dialog.getByLabel(
              final ? "Current grade (%)" : "Score",
              { exact: true },
            );
            if (dirty) await input.fill("7");
            const box = await dialog.boundingBox();
            assert.ok(box && (box.x > 4 || box.y > 4));
            const backdropClick = () =>
              page.mouse.click(4, box.x > 4 ? box.y + box.height / 2 : box.y / 2);
            if (dirty) {
              await backdropClick();
              assert.equal(await input.inputValue(), "7", title);
            } else {
              await dialog.evaluate((node) => node.click());
              await page.mouse.click(box.x + box.width / 2, box.y + 8);
            }
            assert.equal(
              await dialog.evaluate((node) => node.open && !node.inert),
              true,
              title,
            );

            const exit = await dialog.evaluateHandle((node) => ({
              result: new Promise((resolve) => {
                document.addEventListener(
                  "click",
                  (event) =>
                    resolve({
                      backdrop: event.target === node,
                      open: node.open,
                      inert: node.inert,
                      keyframes: node
                        .getAnimations({ subtree: true })
                        .filter((a) => a.effect.target === node)
                        .map((a) => a.effect.getKeyframes()),
                    }),
                  { once: true },
                );
              }),
            }));
            if (dirty)
              await dialog.getByRole("button", { name: "Close dialog" }).click();
            else await backdropClick();
            const { backdrop, open, inert, keyframes } = await exit.evaluate(
              (probe) => probe.result,
            );
            await exit.dispose();
            assert.equal(backdrop, !dirty, title);
            if (motion === "full") {
              assert.equal(open && inert, true, title);
              assertSurfaceMotion(keyframes, "1", "0");
            } else {
              assert.equal(open, false, title);
              assert.deepEqual(keyframes, []);
            }
            await page.locator("dialog").waitFor({ state: "detached" });
            await course.waitFor();
            assert.equal(
              await assignment.locator(".score").innerText(),
              savedScore,
            );
          }
        }
      }
    },
    async () => false,
    { viewport: { width: 390, height: 844 }, reducedMotion: "no-preference" },
  );

  await check(
    "phone GPA dialog and category disclosure use GPU motion without layout animation",
    async (page) => {
      const gpaResult = await page
        .locator(".gpa-trigger")
        .evaluate(async (trigger) => {
          trigger.click();
          await new Promise(requestAnimationFrame);
          const dialog = document.querySelector("dialog[open]");
          const readMotion = (from, to) => {
            const keyframes = dialog
              .getAnimations({ subtree: true })
              .map((animation) => animation.effect.getKeyframes());
            return {
              transformOpacity: keyframes.some((frames) => {
                const start = frames[0];
                const end = frames.at(-1);
                return (
                  start?.opacity === from &&
                  end?.opacity === to &&
                  start.transform !== end.transform &&
                  frames.every((frame) =>
                    frame.transform?.startsWith("translate3d("),
                  )
                );
              }),
              layoutMotion: keyframes.flat().some(
                (frame) =>
                  "height" in frame ||
                  "maxHeight" in frame ||
                  "clipPath" in frame,
              ),
            };
          };
          const opening = readMotion("0", "1");
          for (const animation of dialog.getAnimations()) animation.finish();
          dialog.querySelector('[aria-label="Close dialog"]').click();
          return {
            opening,
            closing: readMotion("1", "0"),
            openDuringClose: dialog.open,
          };
        });
      assert.deepEqual(gpaResult, {
        opening: { transformOpacity: true, layoutMotion: false },
        closing: { transformOpacity: true, layoutMotion: false },
        openDuringClose: true,
      });
      await page.locator("dialog").waitFor({ state: "detached" });

      await openBiology(page);
      await page.locator(".view-all").click();
      await page.locator(".assignment-group").first().waitFor();
      const catResult = await page.evaluate(async () => {
        const cats = document.querySelectorAll(".assignment-group");
        const card = cats[0];
        const trigger = card.querySelector(".assignment-group-trigger");
        const nextCat = cats[1];
        const start = nextCat.getBoundingClientRect().top;
        trigger.click();
        await new Promise(requestAnimationFrame);
        const animations = document
          .querySelector("main")
          .getAnimations({ subtree: true });
        const slide = nextCat
          .getAnimations()
          .find((a) => "transform" in a.effect.getKeyframes()[0]);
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
        for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
          for (const animation of animations) {
            animation.pause();
            animation.currentTime =
              Number(animation.effect.getTiming().duration) * progress;
          }
          positions.push(nextCat.getBoundingClientRect().top);
        }
        for (const animation of animations) animation.finish();
        await Promise.allSettled(animations.map((a) => a.finished));
        return {
          open: card.dataset.open === "true",
          layoutMotion,
          slidDown:
            Math.abs(start - positions[0]) < 1 &&
            positions.every((top, i) => !i || top > positions[i - 1]),
          duration: slide?.effect.getTiming().duration,
          clipOverflow: getComputedStyle(
            card.querySelector(":scope > .disclosure-clip"),
          ).overflow,
        };
      });
      assert.deepEqual(catResult, {
        open: true,
        layoutMotion: false,
        slidDown: true,
        duration: 210,
        clipOverflow: "visible",
      });
      const practice = page.getByRole("button", { name: "Practice", exact: true });
      if ((await practice.getAttribute("aria-expanded")) === "false")
        await practice.press("Enter");
      const card = page.locator('.assignment-group[data-open="true"]').filter({
        has: practice,
      });
      await practice.focus();
      await page.keyboard.press("Tab");
      assert.equal(
        await card.getByRole("button", { name: "Add Grade to Practice" })
          .evaluate((node) => node === document.activeElement),
        true,
      );
      await page.keyboard.press("Tab");
      assert.deepEqual(
        await page.locator(".assignment-main:focus").evaluate((node) => {
          const ring = getComputedStyle(node, "::after");
          return [ring.borderTopWidth, ring.borderRadius];
        }),
        ["3px", "12px"],
      );
      await page.keyboard.press("Tab");
      const menu = card.locator(".assignment .menu summary").first();
      assert.deepEqual(
        await menu.evaluate((node) => {
          const indicator = getComputedStyle(node, "::after");
          return [
            node === document.activeElement,
            indicator.borderTopWidth,
            indicator.borderRadius,
          ];
        }),
        [true, "3px", "12px"],
      );
    },
    async () => false,
    { viewport: { width: 390, height: 844 }, reducedMotion: "no-preference" },
  );

  await check(
    "Settings update check silently retries transient slow-network failures",
    async (page) => {
      await page.route(base + "/installation.json", (route) =>
        route.fulfill({
          json: { version: pkgVersion, automation: "installed" },
        }),
      );
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("heading", { name: "Settings", exact: true }).waitFor();
      await page.evaluate(() => Object.defineProperty(navigator, "onLine", {
        configurable: true, value: false,
      }));
      let attempts = 0;
      await page.route("**/api/releases/latest*", (route) => {
        attempts++;
        if (attempts === 1) return route.fulfill({ status: 200, body: "{" });
        if (attempts === 2)
          return route.fulfill({
            status: 503,
            json: { error: "releaseCheckUnavailable" },
          });
        return route.fulfill({ json: { version: pkgVersion } });
      });
      await page.evaluate(() => {
        const result = document.querySelector(".update-result");
        window.seenUpdateErrors = [];
        new MutationObserver(() => {
          const text = result?.textContent || "";
          if (/couldn’t|timed out|unavailable|error/i.test(text))
            window.seenUpdateErrors.push(text);
        }).observe(result, { childList: true, subtree: true, characterData: true });
      });
      await page
        .getByRole("button", { name: "Check for updates", exact: true })
        .click();
      await page.getByText("Checking for updates…", { exact: true }).waitFor();
      await page.clock.runFor(600);
      await page.clock.runFor(1100);
      await page.getByText("You’re up to date.", { exact: true }).waitFor();
      assert.equal(attempts, 3);
      assert.deepEqual(
        await page.evaluate(() => window.seenUpdateErrors),
        [],
      );
    },
    async () => false,
  );

  await check(
    "interrupted edge-swipe and sheet drags reset transform cleanly on blur, resize, and hide",
    async (page) => {
      await openBiology(page);
      const main = page.locator("main");
      const swipeTransform = await drag(main, 60, 0, "");
      assert.equal(swipeTransform, "translate3d(60px, 0px, 0px)");
      assert.equal(await main.getAttribute("data-swiping-back"), "true");
      await page.evaluate(() => window.dispatchEvent(new Event("blur")));
      await page.waitForFunction(
        () =>
          document.querySelector("main")?.style.transform === "" &&
          !document.querySelector("main")?.dataset.swipingBack,
      );

      await page
        .locator(".detail-actions")
        .getByRole("button", { name: "Final Grade Calculator" })
        .click();
      const dialog = page.getByRole("dialog", {
        name: "Final grade",
        exact: true,
      });
      await dialog.waitFor();
      const sheetTransform = await drag(
        dialog.locator(".dialog-heading"),
        0,
        48,
        "",
      );
      assert.equal(sheetTransform, "translate3d(0px, 48px, 0px)");
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "hidden",
        });
        Object.defineProperty(document, "hidden", {
          configurable: true,
          value: true,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.waitForFunction(
        () => document.querySelector("dialog[open]")?.style.transform === "",
      );
      await page.evaluate(() => {
        Reflect.deleteProperty(document, "visibilityState");
        Reflect.deleteProperty(document, "hidden");
      });
      assert.equal(
        await dialog.evaluate((node) => node.open),
        true,
      );
    },
    async () => false,
    { viewport: { width: 390, height: 844 }, reducedMotion: "reduce", hasTouch: true },
  );

  {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    let releaseInitialRefresh;
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.clock.install({ time: now });
      const workflowUrl =
        "https://github.com/example/gradeviewer/actions/workflows/gradeviewer-update.yml";
      const initialRefreshHeld = new Promise((resolve) => {
        releaseInitialRefresh = resolve;
      });
      await page.route(base + "/fixture", (route) =>
        route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
      );
      await page.route(base + "/installation.json", (route) =>
        route.fulfill({
          json: { version: pkgVersion, automation: "installed" },
        }),
      );
      await page.route("**/api/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/api/refresh/start") {
          await initialRefreshHeld;
          return route.fulfill({
            json: { status: { ...status, updateDispatch: { configured: false, workflowUrl } } },
          });
        }
        if (path === "/api/status") {
          return route.fulfill({
            json: {
              ...status,
              updateDispatch: { configured: false, workflowUrl },
            },
          });
        }
        if (path === "/api/releases/latest")
          return route.fulfill({ json: { version: "0.99.0" } });
        return route.fulfill({
          status: 404,
          json: { error: "unexpectedRequest" },
        });
      });
      await page.goto(base + "/fixture");
      await page.evaluate(async ({ account, sessionExpires }) => {
        const repository = await import("/src/repository.ts");
        const { syntheticCourses } = await import("/tests/schoology-fixture.ts");
        const courses = syntheticCourses().map((c) => ({
          ...c,
          fetched: Date.now() - 60_000,
        }));
        await repository.save({ schema: 1, account, courses, scenarios: {} });
        await repository.rememberAccess(account, sessionExpires);
      }, status);
      await page.goto(base);
      await page.locator(".courses").waitFor();
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("heading", { name: "Settings", exact: true }).waitFor();
      await page
        .getByRole("button", { name: "Check for updates", exact: true })
        .click();
      const manual = page
        .locator(".app-update-copy")
        .getByRole("link", { name: "Run update on GitHub" });
      await manual.waitFor();
      assert.equal(await manual.getAttribute("href"), workflowUrl);
      releaseInitialRefresh();
      console.log(
        "PASS cached-unlock Settings update check hydrates status and renders fallback link while initial refresh is in flight",
      );
    } catch (error) {
      process.exitCode = 1;
      console.error(
        "FAIL cached-unlock Settings update check hydrates status and renders fallback link while initial refresh is in flight",
        error,
      );
    } finally {
      releaseInitialRefresh?.();
      await context.close();
    }
  }

  {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    let releaseRefresh;
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.clock.install({ time: now });
      let armRefresh = false;
      const refreshHeld = new Promise((resolve) => {
        releaseRefresh = resolve;
      });
      let reloads = 0;
      await page.addInitScript(() => {
        const listeners = new Set();
        const worker = { state: "activated", postMessage() {} };
        window.activateShell = () => {
          container.controller = worker;
          for (const fn of listeners) fn();
        };
        const registration = {
          waiting: null,
          active: null,
          installing: null,
          update: async () => undefined,
          addEventListener() {},
          removeEventListener() {},
        };
        const container = {
          controller: { postMessage() {} },
          register: async () => registration,
          getRegistration: async () => registration,
          addEventListener(type, fn) {
            if (type === "controllerchange") listeners.add(fn);
          },
          removeEventListener(type, fn) {
            if (type === "controllerchange") listeners.delete(fn);
          },
        };
        Object.defineProperty(navigator, "serviceWorker", {
          configurable: true,
          value: container,
        });
      });
      await page.route(base + "/fixture", (route) =>
        route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
      );
      await page.route(base + "/installation.json", (route) =>
        route.fulfill({
          json: { version: pkgVersion, automation: "installed" },
        }),
      );
      await page.route("**/api/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (armRefresh) await refreshHeld;
        if (path === "/api/status")
          return route.fulfill({ json: status });
        return route.fulfill({
          status: 404,
          json: { error: "unexpectedRequest" },
        });
      });
      await page.goto(base + "/fixture");
      await page.evaluate(async ({ account, sessionExpires }) => {
        const repository = await import("/src/repository.ts");
        const { syntheticCourses } = await import("/tests/schoology-fixture.ts");
        const courses = syntheticCourses().map((c) => ({
          ...c,
          fetched: Date.now() + 60_000,
        }));
        await repository.save({ schema: 1, account, courses, scenarios: {} });
        await repository.rememberAccess(account, sessionExpires);
      }, status);
      page.on("request", (request) => {
        if (
          request.isNavigationRequest() &&
          request.url().startsWith(base) &&
          request.url() !== base + "/fixture"
        )
          reloads++;
      });
      await page.goto(base);
      const reloadButton = page.getByRole("button", {
        name: "Reload to update",
        exact: true,
      });

      await page.locator(".courses").waitFor();
      await page.locator(".desktop-refresh:not([disabled])").waitFor();
      const reloadsBefore = reloads;
      armRefresh = true;
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "visible",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.locator(".desktop-refresh[disabled]").waitFor();
      await page.evaluate(() => window.activateShell());
      assert.equal(await reloadButton.count(), 0);
      assert.equal(reloads, reloadsBefore);
      releaseRefresh();
      await page.locator(".desktop-refresh:not([disabled])").waitFor();
      assert.equal(reloads, reloadsBefore);
      console.log(
        "PASS automatic update during refresh preserves the open page",
      );
    } catch (error) {
      process.exitCode = 1;
      console.error(
        "FAIL automatic update during refresh preserves the open page",
        error,
      );
    } finally {
      releaseRefresh?.();
      await context.close();
    }
  }

  {
    let armBudgetDelay = false;
    await check(
      "Schoology budget gray-out disables refresh without a banner and re-enables automatically",
      async (page) => {
        const refreshButton = page.locator("header .desktop-refresh");
        await refreshButton.waitFor();
        assert.equal(await refreshButton.isDisabled(), false);

        armBudgetDelay = true;
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "hidden",
          });
          document.dispatchEvent(new Event("visibilitychange"));
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "visible",
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await page.locator("header .desktop-refresh[disabled]").waitFor();
        assert.equal(await page.getByRole("alert").count(), 0);
        assert.equal(await page.locator(".refresh-status").count(), 0);

        await page.getByRole("button", { name: "Settings", exact: true }).click();
        const settingsRefresh = page
          .locator(".app-actions")
          .getByRole("button", { name: "Refresh grades", exact: true });
        assert.equal(await settingsRefresh.isDisabled(), true);

        await page.clock.fastForward(4_500);
        assert.equal(await settingsRefresh.isDisabled(), false);

        await page.getByRole("button", { name: "Grades", exact: true }).click();
        assert.equal(await refreshButton.isDisabled(), false);
      },
      async (path, route) => {
        if (path === "/api/status" && armBudgetDelay) {
          await route.fulfill({
            json: {
              ...status,
              refreshAvailableAt: +now + 4_000,
            },
          });
          return true;
        }
        return false;
      },
    );
  }

  await check(
    "year-long courses roll over to S2 overall and cached Sem-1-only courses stay on My grades until hidden",
    async (page) => {
      const { yearLongTitle, sem1OnlyTitle, sem1OnlyKey } = await page.evaluate(async () => {
        const repository = await import("/src/repository.ts");
        const { physicalKey } = await import("/src/core/periods.ts");
        const current = await repository.loadActive();
        const keys = [...new Set(current.courses.map((c) => physicalKey(c)))];
        const key = keys[0];
        const sem1Key = keys[1];
        const dayMs = 86_400_000;
        const now = Date.now();
        const q1Start = now - 150 * dayMs;
        const q1End = now - 90 * dayMs;
        const q2Start = q1End + dayMs;
        const q2End = now - 20 * dayMs;
        const q3Start = now - 14 * dayMs;
        const q3End = now + 45 * dayMs;
        const q4Start = q3End + dayMs;
        const q4End = q4Start + 60 * dayMs;
        const shiftS1 = (rows) =>
          rows.map((c) => {
            const name = c.term.name;
            const [start, end] = /^Quarter 1/i.test(name)
              ? [q1Start, q1End]
              : /^Quarter 2/i.test(name)
                ? [q2Start, q2End]
                : /^Exam/i.test(name)
                  ? [q2End - 3 * dayMs, q2End]
                  : [q1Start, q2End];
            return {
              ...c,
              term: { ...c.term, start, end },
              fields: {
                ...c.fields,
                period_start_date_only: "false",
                period_end_date_only: "false",
              },
            };
          });
        const s1Rows = shiftS1(current.courses.filter((c) => physicalKey(c) === key));
        const sem1OnlyRows = shiftS1(current.courses.filter((c) => physicalKey(c) === sem1Key));
        const template = s1Rows.find((c) => /^Quarter 2/i.test(c.term.name)) ?? s1Rows[0];
        const base = {
          ...template,
          assignments: [],
          history: [],
          removed: [],
        };
        const s2Rows = [
          {
            ...base,
            id: key + ":q3",
            term: { id: "q3", name: "Quarter 3", start: q3Start, end: q3End, weight: 45 },
            grade: { percent: 88.5, letter: "B+" },
            fields: { ...base.fields, period_id: "q3", period_kind: "quarter" },
          },
          {
            ...base,
            id: key + ":q4",
            term: { id: "q4", name: "Quarter 4", start: q4Start, end: q4End, weight: 45 },
            grade: {},
            fields: { ...base.fields, period_id: "q4", period_kind: "quarter" },
          },
          {
            ...base,
            id: key + ":s2",
            term: { id: "s2", name: "Semester 2", start: q3Start, end: q4End, weight: 100 },
            grade: { percent: 88.5, letter: "B+" },
            fields: { ...base.fields, period_id: "s2", period_kind: "semester" },
          },
        ];
        await repository.save({
          ...current,
          courses: [
            ...current.courses.filter(
              (c) => physicalKey(c) !== key && physicalKey(c) !== sem1Key,
            ),
            ...s2Rows,
          ],
          archivedSchoology: [...s1Rows, ...sem1OnlyRows],
        });
        return {
          yearLongTitle: template.title,
          sem1OnlyTitle: sem1OnlyRows[0].title,
          sem1OnlyKey: sem1Key,
        };
      });
      await page.reload();
      await page.locator(".courses").waitFor();
      assert.equal(await page.locator(".past-courses-trigger").count(), 0);
      const card = page
        .locator(".courses .course")
        .filter({ hasText: yearLongTitle })
        .first();
      await card.waitFor();
      assert.match(await card.innerText(), /88\.5%/);
      const sem1Card = page
        .locator(".courses .course")
        .filter({ hasText: sem1OnlyTitle })
        .first();
      await sem1Card.waitFor();

      await card.click();
      assert.match(
        await page.locator(".summary-meta").first().innerText(),
        /S2 overall/,
      );
      await page.getByRole("button", { name: /View All Assignments/i }).click();
      const pills = await page.locator(".pills button").allInnerTexts();
      assert.deepEqual(pills, ["Q1", "Q2", "Q3", "Q4"]);
      await page.locator(".pills button", { hasText: /^Q2$/ }).click();
      await page.locator(".assignment-group-trigger").first().waitFor();
      assert.equal(await page.locator(".category-add").count(), 0);
      assert.match(
        await page.locator(".summary-meta").first().innerText(),
        /S1 overall/,
      );
      await page.locator(".exam-card").waitFor();

      await page.getByRole("button", { name: "Grades", exact: true }).click();
      await sem1Card.click();
      assert.match(
        await page.locator(".summary-meta").first().innerText(),
        /S1 overall/,
      );
      await page.evaluate(async (hiddenKey) => {
        const repository = await import("/src/repository.ts");
        const current = await repository.loadActive();
        await repository.save({
          ...current,
          hiddenSchoology: [hiddenKey],
        });
      }, sem1OnlyKey);
      await page.reload();
      await page.locator(".courses").waitFor();
      assert.equal(
        await page.locator(".courses .course").filter({ hasText: sem1OnlyTitle }).count(),
        0,
      );
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page
        .locator(".hidden-course")
        .filter({ hasText: sem1OnlyTitle })
        .waitFor();
    },
    async () => false,
  );
} finally {
  await browser?.close();
  await server.close();
}
