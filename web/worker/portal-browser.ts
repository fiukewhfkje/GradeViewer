import {
  campusCaptureHome,
  campusEntryURL,
  campusLogin,
  observedCampusPortal,
} from "./campus-url";
import { ApiError } from "./provider";
import type {
  BrowserWorker,
  Browser,
  BrowserContext,
} from "@cloudflare/playwright";
import type { CarmenRecoveryStep } from "../src/core/carmen-diagnostics";
export type PortalBinding = BrowserWorker &
  Pick<BrowserRun, "acquire" | "closeSession" | "getLiveView" | "devtools"> &
  Partial<Pick<BrowserRun, "getSession">>;
export interface BrowserState {
  cookies: {
    name: string;
    value: string;
    domain: string;
    path: string;
    expires: number;
    httpOnly: boolean;
    secure: boolean;
    sameSite: "Strict" | "Lax" | "None";
  }[];
  origins: {
    origin: string;
    localStorage: { name: string; value: string }[];
  }[];
}
export interface PortalBrowser {
  id: string;
  state(): Promise<BrowserState>;
  live(): Promise<string>;
  navigate(
    url: string,
    waitUntil?: "commit" | "domcontentloaded",
  ): Promise<void>;
  url(): string;
  studentPortal?(): Promise<string | undefined>;
  ready(origin: string): Promise<void>;
  recoveryStep?(): Promise<CarmenRecoveryStep>;
  waitForProfile?(origin: string, timeoutMs?: number): Promise<void>;
  ssoEntry?(origin: string): Promise<string | undefined>;
  studentNumber?(origin: string): Promise<string | undefined>;
  detach?(): Promise<void>;
  close(): Promise<void>;
}
export function browserQuotaRetryAfter() {
  const now = new Date();
  const nextDay = new Date(now);
  nextDay.setUTCHours(24, 0, 0, 0);
  return Math.ceil((nextDay.getTime() - now.getTime()) / 1000);
}
export class PortalBrowserError extends ApiError {
  constructor(
    status: number,
    code: string,
    public sessionID?: string,
    retryAfter?: number,
    public acquisitionPending = false,
  ) {
    super(status, code, retryAfter);
  }
}
export async function boundedBrowser<T>(
  task: Promise<T>,
  ms = 15_000,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new ApiError(502, "browserUnavailable")),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export async function closeBrowserSession(
  binding: PortalBinding,
  id: string,
  ms = 5000,
) {
  await boundedBrowser(
    (async () => {
      const result = await binding.closeSession(id).catch(() => undefined);
      if (result?.status === "closed") return;
      if ((await binding.getSession?.(id)) === null) return;
      throw new ApiError(502, "browserUnavailable");
    })(),
    ms,
  );
}
export async function portalBrowser(
  binding: PortalBinding,
  saved?: BrowserState,
  session?: string,
  onEntry?: (url: string) => void,
  onStudentPortal?: (url: string, sessionID: string) => void,
  keepAlive = 240_000,
  onLateSession?: (late: Promise<string>) => void,
): Promise<PortalBrowser> {
  let browser: Browser | undefined;
  let sessionID = session;
  const deadline = Date.now() + 15_000;
  const duringSetup = <T>(operation: Promise<T>) =>
    boundedBrowser(operation, Math.max(1, deadline - Date.now()));
  try {
    if (!sessionID) {
      let rejected = false;
      const acquisition = binding.acquire({ keepAlive }).then(
        (result) => {
          sessionID = result.sessionId;
          return sessionID;
        },
        (error: unknown) => {
          rejected = true;
          throw error;
        },
      );
      try {
        sessionID = await duringSetup(acquisition);
      } catch (error) {
        if (!sessionID && !rejected) {
          if (onLateSession) onLateSession(acquisition);
          else
            void acquisition
              .then((id) => closeBrowserSession(binding, id, 3000))
              .catch(() => {});
          throw new PortalBrowserError(
            502,
            "browserUnavailable",
            undefined,
            undefined,
            true,
          );
        }
        throw error;
      }
    }

    const sdk = await duringSetup(import("@cloudflare/playwright"));
    const endpoint = new URL(
      sdk.endpointURLString(binding, { sessionId: sessionID }),
    );
    endpoint.searchParams.set("persistent", "true");
    browser = await duringSetup(sdk.connect(endpoint));
    const { context, page } = await duringSetup(
      (async () => {
        const context: BrowserContext =
          browser!.contexts()[0] ??
          (await browser!.newContext({
            viewport: { width: 390, height: 844 },
          }));
        if (!session && saved) {
          const nowSec = Date.now() / 1000;
          const liveCookies = saved.cookies.filter(
            (c) => c.expires < 0 || c.expires > nowSec,
          );
          if (liveCookies.length) await context.addCookies(liveCookies);
          await context.addInitScript((origins) => {
            const own = origins.find((x) => x.origin === location.origin);
            for (const item of own?.localStorage ?? [])
              localStorage.setItem(item.name, item.value);
          }, saved.origins);
        }
        return {
          context,
          page: context.pages()[0] ?? (await context.newPage()),
        };
      })(),
    );
    let selectedPortal: string | undefined;
    const observe = (url: string) => {
      const portal = observedCampusPortal(url);
      if (!portal) return;
      if (portal !== selectedPortal) {
        selectedPortal = portal;
        if (sessionID) onStudentPortal?.(portal, sessionID);
      }
      const entry = campusEntryURL(url);
      if (entry) onEntry?.(entry);
    };
    const watch = (open: typeof page) => {
      open.on("framenavigated", (frame) => {
        if (!frame.parentFrame()) observe(frame.url());
      });
    };

    context.on("request", (request) => {
      if (!request.isNavigationRequest()) return;
      try {
        if (!request.frame().parentFrame()) observe(request.url());
      } catch {}
    });
    for (const open of context.pages()) watch(open);
    context.on("page", watch);
    const readNumberFromPage = () => {
      const text = document.body?.innerText ?? "";
      if (!/^\s*Student Profile\s*$/im.test(text)) return;
      const numbers = [
        ...text.matchAll(
          /^[ \t]*Student Number[ \t]*:?[ \t\r\n]+(\d{1,24})[ \t]*$/gim,
        ),
      ].map((match) => match[1]);
      if (new Set(numbers).size === 1) return numbers[0];
    };
    const isDistrictFrame = (origin: string, href: string) => {
      try {
        const url = new URL(href);
        return url.origin === origin && url.pathname.startsWith("/campus/");
      } catch {
        return false;
      }
    };
    const findProfileFrame = async (origin: string) => {
      for (const open of [...context.pages()].reverse().slice(0, 6)) {
        const home = campusCaptureHome(open.url());
        if (!home || new URL(home).origin !== origin) continue;
        for (const frame of open.frames().slice(0, 10)) {
          if (
            isDistrictFrame(origin, frame.url()) &&
            (await boundedBrowser(frame.evaluate(readNumberFromPage), 2500).catch(
              () => undefined,
            ))
          )
            return frame;
        }
      }
    };
    return {
      id: browser.sessionId(),
      state: () => boundedBrowser(context.storageState()),
      detach: async () => {
        await boundedBrowser(browser!.close(), 3000);
      },
      ssoEntry: async (origin) => {
        for (const open of [...context.pages()].reverse().slice(0, 6)) {
          let cdp;
          try {
            cdp = await context.newCDPSession(open);
            const history = await boundedBrowser(
              cdp.send("Page.getNavigationHistory"),
              2500,
            );
            for (const item of [...(history.entries ?? [])].reverse()) {
              const entry = campusEntryURL(item.url);
              if (entry && new URL(entry).origin === origin) return entry;
            }
          } catch {
          } finally {
            await cdp?.detach().catch(() => {});
          }
        }
      },
      waitForProfile: async (origin, timeoutMs = 5000) => {
        const end = Date.now() + timeoutMs;
        while (Date.now() < end) {
          if (await findProfileFrame(origin)) return;
          const remaining = end - Date.now();
          if (remaining <= 0) break;
          await new Promise((resolve) =>
            setTimeout(resolve, Math.min(250, remaining)),
          );
        }
      },
      studentNumber: async (origin) => {
        const frame = await findProfileFrame(origin);
        if (!frame) return;
        try {
          const [response] = await Promise.all([
            frame.waitForNavigation({
              waitUntil: "domcontentloaded",
              timeout: 5000,
            }),
            boundedBrowser(
              frame.evaluate(() => {
                setTimeout(() => location.reload(), 0);
              }),
              2500,
            ).catch(() => {}),
          ]);
          if (
            (!response?.ok() && response?.status() !== 304) ||
            !isDistrictFrame(origin, frame.url())
          )
            return;
          const number = await frame.waitForFunction(
            readNumberFromPage,
            undefined,
            {
              timeout: 5000,
            },
          );
          const result = await boundedBrowser(number.jsonValue(), 2500);
          return isDistrictFrame(origin, frame.url()) ? result : undefined;
        } catch {
          return;
        }
      },
      live: async () => {
        const result = await boundedBrowser(
          binding.getLiveView(sessionID!, {
            mode: "full",
            expiresInMs: 300_000,
          }),
        );
        const u = new URL(result.devtoolsFrontendUrl);
        if (u.protocol !== "https:" || u.hostname !== "live.browser.run")
          throw new Error("browserUnavailable");
        return u.href;
      },
      navigate: async (url, waitUntil = "domcontentloaded") => {
        const response = await page.goto(url, {
          waitUntil,
          timeout: 20_000,
        });
        const status = response?.status() ?? 0;
        if (status >= 500 && (url === campusLogin || observedCampusPortal(url)))
          throw new ApiError(status, "portalUnavailable");
      },
      url: () => page.url(),
      studentPortal: async () =>
        [...context.pages()]
          .reverse()
          .map((p) => observedCampusPortal(p.url()))
          .find(Boolean) ?? selectedPortal,
      ready: async (origin) => {
        const destination = (url: URL) => {
          if (url.origin !== origin) return false;
          return url.hostname === "osu.instructure.com"
            ? !/^\/(login|saml2)(?:\/|$)/i.test(url.pathname)
            : campusCaptureHome(url.href) !== undefined;
        };
        let ready!: () => void;
        const pending = new Promise<void>((resolve) => {
          ready = resolve;
        });
        const check = () => {
          if (
            context.pages().some((open) => {
              try {
                return destination(new URL(open.url()));
              } catch {
                return false;
              }
            })
          )
            ready();
        };
        const pages = new Set<typeof page>();
        const watchPage = (open: typeof page) => {
          if (pages.has(open)) return;
          pages.add(open);
          open.on("framenavigated", check);
          check();
        };
        try {
          context.on("page", watchPage);
          for (const open of context.pages()) watchPage(open);
          await boundedBrowser(pending, 15_000);
        } finally {
          context.off("page", watchPage);
          for (const open of pages) open.off("framenavigated", check);
        }
      },
      recoveryStep: async () => {
        for (const open of [...context.pages()].reverse().slice(0, 6)) {
          let url: URL;
          try {
            url = new URL(open.url());
          } catch {
            continue;
          }
          if (url.protocol !== "https:") continue;
          if (/(^|\.)duosecurity\.com$/.test(url.hostname)) return "duo";
          const step = await boundedBrowser(
            open.evaluate(() => {
              if (
                document.querySelector('iframe[src*="duosecurity.com"]') ||
                /duo security|verify with duo|duo push/i.test(
                  document.body?.innerText ?? "",
                )
              )
                return "duo" as const;
              if (document.querySelector('input[type="password"]'))
                return "credentials" as const;
              if (
                /accept.*(?:policy|terms)|agree.*terms/i.test(
                  document.body?.innerText ?? "",
                )
              )
                return "policy" as const;
              return "unknown" as const;
            }),
            1500,
          ).catch(() => "unknown" as const);
          if (step !== "unknown") return step;
        }
        return "unknown";
      },
      close: () => closeBrowserSession(binding, sessionID!),
    };
  } catch (error) {
    if (error instanceof PortalBrowserError && error.acquisitionPending)
      throw error;
    if (!session && sessionID) {
      try {
        await closeBrowserSession(binding, sessionID, 3000);
        sessionID = undefined;
      } catch {}
    }
    const message = error instanceof Error ? error.message : "";
    if (/browser time limit exceeded for today/i.test(message))
      throw new PortalBrowserError(
        429,
        "portalBrowserDailyLimit",
        sessionID,
        browserQuotaRetryAfter(),
      );
    if (/\b429\b|rate limit/i.test(message))
      throw new PortalBrowserError(
        429,
        "portalBrowserRateLimited",
        sessionID,
        20,
      );
    throw new PortalBrowserError(502, "browserUnavailable", sessionID);
  }
}
