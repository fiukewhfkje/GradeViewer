import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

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
  { viewport = { width: 1280, height: 720 }, reducedMotion = "reduce" } = {},
) {
  const context = await browser.newContext({
    viewport,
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
    await page.locator(".desktop-refresh:not([disabled])").waitFor();
    await run(page);
    console.log("PASS " + name);
  } catch (error) {
    process.exitCode = 1;
    console.error("FAIL " + name, error);
  } finally {
    await context.close();
  }
}

async function openBiology(page) {
  await page
    .locator(".courses")
    .getByRole("button", { name: /AP Biology/ })
    .click();
}

async function editGpa(page) {
  const card = page.locator(".gpa-card");
  await card.locator("summary").click();
  await card.getByRole("button", { name: "Use Dublin GPA scale" }).click();
  await card.getByRole("button", { name: "Edit courses" }).click();
  return card;
}

try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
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
    "CarmenCanvas stays on one line above Ready to sign in at 375×667",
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
          ];
        }),
        [1, true],
      );
    },
  );

  await check(
    "GPA Save migrates edited rows and preserves settings after a semester date shift",
    async (page) => {
      const card = await editGpa(page);
      const biology = card.getByRole("group", { name: "AP Biology" });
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
      await card.getByRole("button", { name: "Save GPA settings" }).click();
      await card.getByRole("button", { name: "Edit courses" }).waitFor();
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
      const card = await editGpa(page);
      const level = card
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
      const save = card.getByRole("button", { name: "Save GPA settings" });
      await save.click();
      const error = card.locator("form").getByRole("alert");
      await error.waitFor();
      assert.match(await error.innerText(), /course list changed/);
      assert.equal(await level.inputValue(), "honors");
      await card.getByRole("button", { name: "Cancel", exact: true }).click();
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
      const retry = page.locator("[data-refresh-retry]");
      const idle = page.locator('.desktop-refresh[aria-busy="false"]');
      await retry.getByText(/One automatic refresh/).waitFor();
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
      await retry.getByText(/Automatic retries have stopped/).waitFor();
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
        .getByRole("button", { name: "Final Grade Calculator", exact: true })
        .evaluate((button) => {
          const summary = button.closest(".menu").querySelector("summary");
          button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
          window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
          summary.dispatchEvent(
            new FocusEvent("blur", { bubbles: true, relatedTarget: null }),
          );
          button.click();
        });
      await page
        .getByRole("heading", { name: "Final grade", exact: true })
        .waitFor();
      await page.getByRole("button", { name: "Back", exact: true }).click();
      const rowTrigger = page.locator(".assignment .menu summary").first();
      await rowTrigger.click();
      await page.locator(".assignment .menu[open]").waitFor();
      await page
        .getByRole("button", { name: "Edit Grade", exact: true })
        .evaluate((button) => {
          const summary = button.closest(".menu").querySelector("summary");
          button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
          window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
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
    "phone GPU disclosure slides GPA and category cards cleanly without layout animation",
    async (page) => {
      const gpaResult = await page.evaluate(async () => {
        const card = document.querySelector(".gpa-card");
        const summary = card.querySelector("summary");
        const surface = card.querySelector(":scope > .disclosure-surface");
        const clip = card.querySelector(":scope > .disclosure-clip");
        const body = clip.querySelector(":scope > .disclosure-body");
        const courses = document.querySelector(".courses");
        const start = courses.getBoundingClientRect().top;
        summary.click();
        const animations = document
          .querySelector("main")
          .getAnimations({ subtree: true });
        const slide = courses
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
        const sliding = card.hasAttribute("data-disclosure-slide");
        const positions = [];
        for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
          for (const animation of animations) {
            animation.pause();
            animation.currentTime =
              Number(animation.effect.getTiming().duration) * progress;
          }
          positions.push(courses.getBoundingClientRect().top);
        }
        for (const animation of animations) animation.finish();
        await Promise.allSettled(animations.map((a) => a.finished));
        return {
          open: card.open,
          sliding,
          layoutMotion,
          slidDown:
            Math.abs(start - positions[0]) < 1 &&
            positions.every((top, i) => !i || top > positions[i - 1]),
          duration: slide?.effect.getTiming().duration,
          settled: !card.hasAttribute("data-disclosure-slide"),
          willChangeCleared:
            surface.style.willChange === "" &&
            body.style.willChange === "" &&
            courses.style.willChange === "",
        };
      });
      assert.deepEqual(gpaResult, {
        open: true,
        sliding: true,
        layoutMotion: false,
        slidDown: true,
        duration: 210,
        settled: true,
        willChangeCleared: true,
      });

      await openBiology(page);
      await page.locator(".view-all").click();
      await page.locator(".assignment-group").first().waitFor();
      const catResult = await page.evaluate(async () => {
        const cats = document.querySelectorAll(".assignment-category");
        const card = cats[0].querySelector(".assignment-group");
        const summary = card.querySelector("summary");
        const nextCat = cats[1];
        const start = nextCat.getBoundingClientRect().top;
        summary.click();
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
          open: card.open,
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
    },
    async () => false,
    { viewport: { width: 390, height: 844 }, reducedMotion: "no-preference" },
  );
} finally {
  await browser?.close();
  await server.close();
}
