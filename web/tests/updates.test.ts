import { expect, it, vi } from "vitest";
import {
  checkForAppUpdate,
  activateAppUpdate,
  updateMessage,
  isNewAppShell,
  cleanupAppCaches,
  readOfficialRelease,
  updateDispatchMessage,
  type UpdateDispatchResult,
} from "../src/updates";
import {
  dispatchUpdateWorkflow,
  updateDispatchConfig,
} from "../worker/updates";

const repository = "synthetic-owner/private-copy";
const token = "synthetic-dispatch-token";
const workflowUrl = `https://github.com/${repository}/actions/workflows/gradeviewer-update.yml`;
const workflowApi = `https://api.github.com/repos/${repository}/actions/workflows/gradeviewer-update.yml`;

it.each([
  ["dispatched", "Update requested for 0.2.11"],
  ["alreadyRunning", "already running"],
  ["unauthorized", "Actions permissions"],
  ["unavailable", "workflow is unavailable"],
  ["notConfigured", "midnight Eastern"],
  ["officialRepo", "personal copies"],
  ["upToDate", "You’re up to date."],
] as const satisfies ReadonlyArray<
  readonly [UpdateDispatchResult["status"], string]
>)("describes the %s update request result", (status, message) =>
  expect(updateDispatchMessage("0.2.11", { status })).toContain(message),
);

it("only configures valid personal repositories and branch overrides", async () => {
  const fetchFn = vi.fn();
  for (const invalid of [
    "owner/..",
    "owner/.",
    "owner/repo?private",
    "owner/repo/extra",
    "owner/repo\n",
    "https://github.com/owner/repo",
  ]) {
    expect(
      updateDispatchConfig({
        GITHUB_UPDATE_REPO: invalid,
        GITHUB_UPDATE_TOKEN: token,
      }),
    ).toEqual({
      configured: false,
      officialRepo: false,
    });
    await expect(
      dispatchUpdateWorkflow({ repository: invalid, token, fetchFn }),
    ).resolves.toEqual({ status: "unavailable" });
  }
  const env = { GITHUB_UPDATE_REPO: repository, GITHUB_UPDATE_TOKEN: token };
  for (const invalid of [
    "/main",
    "main/",
    "refs//main",
    "refs/../main",
    "main\n",
    "main\t",
    "main%20",
  ]) {
    expect(
      updateDispatchConfig({ ...env, GITHUB_UPDATE_BRANCH: invalid }),
    ).toMatchObject({ configured: false, workflowUrl });
    await expect(
      dispatchUpdateWorkflow({ repository, branch: invalid, token, fetchFn }),
    ).resolves.toEqual({ status: "unavailable", workflowUrl });
  }
  const official = "Fiukewhfkje/GRADEVIEWER";
  expect(
    updateDispatchConfig({ ...env, GITHUB_UPDATE_REPO: official }),
  ).toEqual({ configured: false, officialRepo: true });
  await expect(
    dispatchUpdateWorkflow({ repository: official, token, fetchFn }),
  ).resolves.toEqual({ status: "officialRepo" });
  expect(fetchFn).not.toHaveBeenCalled();
  expect(
    updateDispatchConfig({
      ...env,
      GITHUB_UPDATE_BRANCH: "release/stable-1.0",
    }),
  ).toEqual({
    configured: true,
    officialRepo: false,
    repository,
    branch: "release/stable-1.0",
    workflowUrl,
  });
});

it.each(["queued", "in_progress", "waiting", "requested", "pending"])(
  "does not dispatch when a workflow run is %s",
  async (status) => {
    const fetchFn = vi.fn(async (_request: Request) =>
      Response.json({ workflow_runs: [{ status: "completed" }, { status }] }),
    );
    await expect(
      dispatchUpdateWorkflow({ repository, token, fetchFn }),
    ).resolves.toEqual({ status: "alreadyRunning", workflowUrl });
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(fetchFn.mock.calls[0][0].url).toBe(`${workflowApi}/runs?per_page=5`);
    expect(fetchFn.mock.calls[0][0].method).toBe("GET");
  },
);

it.each([
  { explicit: "release/stable", expected: "release/stable" },
  { defaultBranch: "trunk", expected: "trunk" },
  { expected: "main" },
])(
  "dispatches only the requested ref $expected and protects every GitHub call",
  async ({ explicit, defaultBranch, expected }) => {
    const fetchFn = vi.fn(async (request: Request) => {
      if (request.url.endsWith("/runs?per_page=5"))
        return Response.json({ workflow_runs: [] });
      if (request.method === "GET")
        return Response.json({ default_branch: defaultBranch });
      return new Response(null, { status: 204 });
    });
    await expect(
      dispatchUpdateWorkflow({ repository, token, branch: explicit, fetchFn }),
    ).resolves.toEqual({ status: "dispatched", workflowUrl });
    const requests = fetchFn.mock.calls.map(([request]) => request);
    expect(requests.map(({ method, url }) => [method, url])).toEqual([
      ["GET", `${workflowApi}/runs?per_page=5`],
      ...(!explicit
        ? [["GET", `https://api.github.com/repos/${repository}`]]
        : []),
      ["POST", `${workflowApi}/dispatches`],
    ]);
    for (const request of requests) {
      expect(request.redirect).toBe("manual");
      expect(request.signal.aborted).toBe(false);
      expect(Object.fromEntries(request.headers)).toMatchObject({
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "GradeViewer-update-dispatch",
      });
    }
    expect(await requests.at(-1)?.json()).toEqual({ ref: expected });
  },
);

it.each([
  [401, "unauthorized"],
  [403, "unauthorized"],
  [404, "unavailable"],
  [422, "unavailable"],
  [503, "unavailable"],
])(
  "sanitizes a GitHub dispatch response with status %s",
  async (httpStatus, status) => {
    const cancel = vi.fn();
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ workflow_runs: [] }))
      .mockResolvedValueOnce(
        new Response(new ReadableStream({ cancel }), { status: httpStatus }),
      );
    await expect(
      dispatchUpdateWorkflow({ repository, token, branch: "main", fetchFn }),
    ).resolves.toEqual({ status, workflowUrl });
    expect(cancel).toHaveBeenCalledOnce();
  },
);

it("rejects a GitHub redirect without following it or dispatching", async () => {
  const cancel = vi.fn();
  const fetchFn = vi.fn(async () =>
    new Response(new ReadableStream({ cancel }), {
      status: 302,
      headers: { Location: "https://other.test/" },
    }),
  );
  await expect(
    dispatchUpdateWorkflow({ repository, token, fetchFn }),
  ).resolves.toEqual({ status: "unavailable", workflowUrl });
  expect(fetchFn).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
});

it.each([
  () => Promise.reject(new Error("private network error")),
  () => new Response("x".repeat(1_000_001)),
  () => Response.json({ workflow_runs: [{}] }),
])("does not dispatch after a failed or invalid run check", async (respond) => {
  const fetchFn = vi.fn(async () => respond());
  await expect(
    dispatchUpdateWorkflow({ repository, token, fetchFn }),
  ).resolves.toEqual({ status: "unavailable", workflowUrl });
  expect(fetchFn).toHaveBeenCalledOnce();
});

it.each([
  () => new Response("private response", { status: 404 }),
  () => Response.json({ default_branch: "../unsafe" }),
])(
  "does not guess a branch when the repository lookup fails or returns an invalid ref",
  async (respond) => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ workflow_runs: [] }))
      .mockResolvedValueOnce(respond());
    await expect(
      dispatchUpdateWorkflow({ repository, token, fetchFn }),
    ).resolves.toEqual({ status: "unavailable", workflowUrl });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  },
);

function fixture() {
  const worker = Object.assign(new EventTarget(), { state: "installing" });
  const reg = {
    waiting: null,
    installing: null,
    update: vi.fn(async () => {}),
  };
  return {
    worker,
    reg,
    registration: reg as unknown as ServiceWorkerRegistration,
  };
}
it("offers a cached update without another network check", async () => {
  const { worker, reg, registration } = fixture();
  Object.assign(reg, { waiting: worker });
  expect(await checkForAppUpdate(registration)).toBe(worker);
  expect(reg.update).not.toHaveBeenCalled();
});
it("waits for controller takeover before reloading an activated shell", async () => {
  const worker = Object.assign(new EventTarget(), { state: "activated" });
  const container = Object.assign(new EventTarget(), {
    controller: null as unknown,
  });
  const reload = vi.fn();
  const result = activateAppUpdate(
    worker as ServiceWorker,
    reload,
    container as ServiceWorkerContainer,
  );
  expect(reload).not.toHaveBeenCalled();
  container.controller = worker;
  container.dispatchEvent(new Event("controllerchange"));
  await result;
  expect(reload).toHaveBeenCalledOnce();
});
it("compares shell content identity without offering the running build again", async () => {
  vi.stubGlobal("document", {
    querySelector: () => ({ content: "current-build" }),
  });
  try {
    const worker = (build: string) =>
      ({
        state: "activated",
        postMessage: (_: unknown, ports: MessagePort[]) =>
          ports[0].postMessage({ build }),
      }) as unknown as ServiceWorker;
    expect(await isNewAppShell(worker("current-build"))).toBe(false);
    expect(await isNewAppShell(worker("new-build"))).toBe(true);
    expect(await isNewAppShell({ state: "redundant" } as ServiceWorker)).toBe(
      false,
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
it.each([
  ["preview", "stable", "releases/latest?channel=preview", "releases/latest"],
  ["stable", "preview", "releases/latest", "releases/latest?channel=preview"],
] as const)(
  "refetches official releases after a deployment switches from %s to %s",
  async (previous, channel, first, second) => {
    const cached = {
      version: "0.2.9",
      automation: "installed" as const,
      channel: previous,
    };
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error("old channel unavailable"))
      .mockResolvedValueOnce({ version: "0.2.9" });
    await expect(
      readOfficialRelease(
        cached,
        Promise.resolve({ ...cached, channel }),
        read,
      ),
    ).resolves.toEqual({ version: "0.2.9" });
    expect(read.mock.calls).toEqual([[first], [second]]);
  },
);

it("cleans shell caches only after the active controller confirms the running page build", async () => {
  const worker = (build: string) => ({
    postMessage: vi.fn((message: { type: string }, ports?: MessagePort[]) => {
      if (message.type === "SHELL_INFO") ports?.[0].postMessage({ build });
    }),
  });
  const original = worker("v1");
  const replacement = worker("v2");
  const container = { controller: original };
  const cleanup = (build: string) =>
    cleanupAppCaches(container as unknown as ServiceWorkerContainer, build);
  await cleanup("v2");
  expect(original.postMessage).toHaveBeenCalledTimes(1);
  const oldRequest = cleanup("v1");
  container.controller = replacement;
  await oldRequest;
  expect(original.postMessage).toHaveBeenCalledTimes(2);
  await cleanup("v2");
  expect(replacement.postMessage).toHaveBeenLastCalledWith({
    type: "CLEANUP_CACHES",
    build: "v2",
  });
});
it("distinguishes official releases, pending deployments, ready shells, missing automation and stalls", () => {
  const installed = { version: "0.1.3", automation: "installed" as const };
  const now = Date.parse("2026-10-17T12:00:00Z");
  expect(updateMessage("0.1.3", installed, { version: "0.1.3" }, false)).toBe(
    "You’re up to date.",
  );
  expect(
    updateMessage(
      "0.1.3",
      installed,
      { version: "0.1.4", publishedAt: "2026-10-17T10:00:00Z" },
      false,
      now,
    ),
  ).toContain("Update available");
  expect(
    updateMessage(
      "0.1.3",
      installed,
      { version: "0.1.4", publishedAt: "2026-10-14T10:00:00Z" },
      false,
      now,
    ),
  ).toContain("Update stalled");
  expect(
    updateMessage("0.1.3", installed, { version: "0.1.4" }, true),
  ).toContain("Update ready");
  expect(
    updateMessage(
      "0.1.3",
      { ...installed, automation: "missing" },
      { version: "0.1.3" },
      false,
    ),
  ).toContain("one-time setup repair");
  expect(
    updateMessage(
      "0.1.3",
      { ...installed, version: "0.1.4" },
      { version: "0.1.4" },
      false,
    ),
  ).toContain("could not finish caching");
  expect(() =>
    updateMessage("0.1.3", installed, { version: "garbage" }, false),
  ).toThrow();
});
it("reloads only after this tab explicitly requests activation, including an update accepted by another tab", async () => {
  const worker = Object.assign(new EventTarget(), {
    state: "installed",
    postMessage: vi.fn(),
  });
  const reload = vi.fn();
  const result = activateAppUpdate(worker as unknown as ServiceWorker, reload);
  expect(worker.postMessage).toHaveBeenCalledWith({ type: "ACTIVATE" });
  expect(reload).not.toHaveBeenCalled();
  worker.state = "activated";
  worker.dispatchEvent(new Event("statechange"));
  await result;
  expect(reload).toHaveBeenCalledOnce();
  await activateAppUpdate(worker as unknown as ServiceWorker, reload);
  expect(reload).toHaveBeenCalledTimes(2);
});
it("reports no update only after checking the server", async () => {
  const { reg, registration } = fixture();
  expect(await checkForAppUpdate(registration)).toBeUndefined();
  expect(reg.update).toHaveBeenCalledOnce();
});
it("offers the active controller when its cached shell differs from the open page", async () => {
  const { registration } = fixture();
  vi.stubGlobal("document", {
    querySelector: () => ({ content: "open-build" }),
  });
  try {
    let build = "newer-build";
    const worker = {
      state: "activated",
      postMessage: (message: unknown, ports: MessagePort[]) => {
        expect(message).toEqual({ type: "SHELL_INFO" });
        ports[0].postMessage({ build });
      },
    } as unknown as ServiceWorker;
    const container = { controller: worker } as ServiceWorkerContainer;
    expect(await checkForAppUpdate(registration, container)).toBe(worker);
    build = "open-build";
    expect(await checkForAppUpdate(registration, container)).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});
it("waits for installation and caching to finish", async () => {
  const { worker, reg, registration } = fixture();
  Object.assign(reg, { installing: worker });
  const result = checkForAppUpdate(registration);
  await Promise.resolve();
  Object.assign(reg, { waiting: worker });
  worker.state = "installed";
  worker.dispatchEvent(new Event("statechange"));
  expect(await result).toBe(worker);
});
it("does not report failed installation as an up-to-date app", async () => {
  const { worker, reg, registration } = fixture();
  Object.assign(reg, { installing: worker });
  const result = checkForAppUpdate(registration);
  await Promise.resolve();
  worker.state = "redundant";
  worker.dispatchEvent(new Event("statechange"));
  await expect(result).rejects.toThrow("installation failed");
});
it("propagates network failures and bounds a stalled installation", async () => {
  const { reg, registration } = fixture();
  reg.update.mockRejectedValueOnce(new Error("offline"));
  await expect(checkForAppUpdate(registration)).rejects.toThrow("offline");
  vi.useFakeTimers();
  try {
    Object.assign(reg, { installing: new EventTarget() });
    const result = checkForAppUpdate(registration);
    const rejected = expect(result).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(20000);
    await rejected;
  } finally {
    vi.useRealTimers();
  }
});

it("rechecks whether reload is safe after the service worker takes control", async () => {
  const worker = Object.assign(new EventTarget(), { state: "activated" });
  const container = Object.assign(new EventTarget(), {
    controller: null as unknown,
  });
  const reload = vi.fn();
  let clean = true;
  const canReload = vi.fn(() => clean);
  const result = activateAppUpdate(
    worker as ServiceWorker,
    reload,
    container as ServiceWorkerContainer,
    canReload,
  );
  expect(canReload).not.toHaveBeenCalled();
  clean = false;
  container.controller = worker;
  container.dispatchEvent(new Event("controllerchange"));
  await expect(result).rejects.toThrow("Update activation postponed.");
  expect(reload).not.toHaveBeenCalled();
  clean = true;
  await activateAppUpdate(
    worker as ServiceWorker,
    reload,
    container as ServiceWorkerContainer,
    canReload,
  );
  expect(reload).toHaveBeenCalledOnce();
});
