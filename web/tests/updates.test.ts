import { expect, it, vi } from "vitest";
import {
  checkForAppUpdate,
  activateAppUpdate,
  updateMessage,
  isNewAppShell,
  cleanupAppCaches,
  readOfficialRelease,
  readInstallation,
  updateDispatchMessage,
  updatingProgressMessage,
  type UpdateDispatchResult,
} from "../src/updates";
import {
  dispatchUpdateWorkflow,
  readUpdateWorkflowStatus,
  updateDispatchConfig,
} from "../worker/updates";
import { GitHubUpdateAuth } from "../worker/github-update-auth";

it("rejects malformed installation versions and channels", async () => {
  try {
    for (const fields of [{ version: ["0.3.5"] }, { channel: "other" }]) {
      vi.stubGlobal("fetch", async () =>
        Response.json({
          version: "0.3.5",
          automation: "installed",
          ...fields,
        }),
      );
      await expect(readInstallation()).rejects.toThrow(
        "Deployment information unavailable",
      );
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

const repository = "synthetic-owner/private-copy";
const token = "synthetic-dispatch-token";
const workflowUrl = `https://github.com/${repository}/actions/workflows/gradeviewer-update.yml`;
const workflowApi = `https://api.github.com/repos/${repository}/actions/workflows/gradeviewer-update.yml`;

it("connects only the copy owner after device approval and rotates the stored GitHub grant", async () => {
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    const records = new Map<string, unknown>();
    const storage = {
      get: async (key: string) => records.get(key),
      put: async (key: string, value: unknown) => records.set(key, value),
      delete: async (keys: string | string[]) =>
        [keys].flat().forEach((key) => records.delete(key)),
    } as unknown as DurableObjectStorage;
    const app = {
      clientId: "syntheticClientIdentifier",
      installUrl: "https://github.com/apps/synthetic-updater/installations/new",
    };
    const device = {
      user_code: "TEST-CODE",
      device_code: "syntheticDeviceAuthorization",
      expires_in: 900,
      interval: 5,
    };
    const grant = {
      access_token: "ghu_syntheticFirstAccess",
      refresh_token: "ghr_syntheticFirstRefresh",
      expires_in: 28_800,
      refresh_token_expires_in: 15_897_600,
    };
    const fetcher = vi
      .fn<(request: Request) => Promise<Response>>()
      .mockResolvedValueOnce(Response.json(device))
      .mockResolvedValueOnce(Response.json({ error: "authorization_pending" }))
      .mockResolvedValueOnce(Response.json(grant))
      .mockResolvedValueOnce(Response.json({ login: "another-user" }))
      .mockResolvedValueOnce(Response.json(device))
      .mockResolvedValueOnce(Response.json(grant))
      .mockResolvedValueOnce(Response.json({ login: "synthetic-owner" }))
      .mockResolvedValueOnce(Response.json({ state: "active" }))
      .mockResolvedValueOnce(
        Response.json({
          ...grant,
          access_token: "ghu_syntheticSecondAccess",
          refresh_token: "ghr_syntheticSecondRefresh",
        }),
      );
    const connection = new GitHubUpdateAuth(
      storage,
      "synthetic-vault-root",
      repository,
      app,
      fetcher,
    );
    expect(await connection.begin("own-session")).toMatchObject({
      state: "pending",
      code: device.user_code,
    });
    expect(await connection.complete("other-session")).toEqual({
      state: "expired",
    });
    expect(await connection.complete("own-session")).toMatchObject({
      state: "pending",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    now += 5000;
    expect(await connection.complete("own-session")).toMatchObject({
      state: "pending",
    });
    now += 5000;
    expect(await connection.complete("own-session")).toEqual({
      state: "wrongAccount",
    });
    expect((await connection.info()).connected).toBe(false);
    await connection.begin("own-session");
    now += 5000;
    expect(await connection.complete("own-session")).toEqual({
      state: "connected",
    });
    expect(fetcher.mock.calls[7][0].url).toBe(workflowApi);
    expect(await connection.token()).toBe(grant.access_token);
    expect(JSON.stringify([...records.values()])).not.toContain(
      "ghr_synthetic",
    );
    now += 28_800_000;
    expect(await connection.token()).toBe("ghu_syntheticSecondAccess");
    expect(
      (await fetcher.mock.calls[8][0].formData()).get("refresh_token"),
    ).toBe(grant.refresh_token);
    await connection.disconnect();
    expect(await connection.token()).toBeUndefined();
  } finally {
    clock.mockRestore();
  }
});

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

it.each([
  ["starting", "Starting update to 0.2.11…"],
  ["running", "Updating to 0.2.11…"],
  ["deploying", "Deploying 0.2.11…"],
  [
    "failed",
    "Update couldn’t finish. Try Check again; your saved data is retained.",
  ],
  [
    "timeout",
    "Update 0.2.11 is taking longer than expected. Check again in a minute.",
  ],
] as const)("describes the %s update phase", (phase, message) =>
  expect(updatingProgressMessage("0.2.11", phase)).toBe(message),
);

it.each([
  ["queued", null, "running"],
  ["in_progress", null, "running"],
  ["waiting", null, "running"],
  ["requested", null, "running"],
  ["pending", null, "running"],
  ["completed", "success", "succeeded"],
  ["completed", "failure", "failed"],
  ["completed", "cancelled", "failed"],
  ["completed", "timed_out", "failed"],
  ["completed", "action_required", "failed"],
  ["completed", "startup_failure", "failed"],
  ["completed", "skipped", "idle"],
])(
  "maps the latest workflow run %s/%s to %s",
  async (status, conclusion, state) => {
    const updatedAt = "2026-12-03T14:00:00Z";
    const fetchFn = vi.fn(async (_request: Request) =>
      Response.json({
        workflow_runs: [
          { status, conclusion, updated_at: updatedAt },
          { status: "completed", conclusion: "failure" },
        ],
      }),
    );
    await expect(
      readUpdateWorkflowStatus({ repository, token, fetchFn }),
    ).resolves.toEqual({ state, updatedAt });
    expect(fetchFn).toHaveBeenCalledOnce();
    const [[request]] = fetchFn.mock.calls;
    expect(request.url).toBe(`${workflowApi}/runs?per_page=1`);
    expect(request.method).toBe("GET");
    expect(request.redirect).toBe("manual");
    expect(Object.fromEntries(request.headers)).toMatchObject({
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "GradeViewer-update-dispatch",
    });
  },
);

it("reports idle for an empty list or the official repository", async () => {
  const fetchFn = vi.fn(async () => Response.json({ workflow_runs: [] }));
  await expect(
    readUpdateWorkflowStatus({
      repository: "Fiukewhfkje/GRADEVIEWER",
      token,
      fetchFn,
    }),
  ).resolves.toEqual({ state: "idle" });
  expect(fetchFn).not.toHaveBeenCalled();
  await expect(
    readUpdateWorkflowStatus({ repository, token, fetchFn }),
  ).resolves.toEqual({ state: "idle" });
  expect(fetchFn).toHaveBeenCalledOnce();
});

it.each([undefined, "not-a-date", "2026-02-30T14:00:00Z"])(
  "omits missing or invalid workflow timestamps (%s)",
  async (updated_at) => {
    const fetchFn = vi.fn(async () =>
      Response.json({ workflow_runs: [{ status: "queued", updated_at }] }),
    );
    await expect(
      readUpdateWorkflowStatus({ repository, token, fetchFn }),
    ).resolves.toEqual({ state: "running", updatedAt: undefined });
  },
);

it.each([302, 401, 500])(
  "cancels an unsuccessful workflow status response (%s) without following redirects",
  async (status) => {
    const cancel = vi.fn();
    const fetchFn = vi.fn(async (_request: Request) =>
      new Response(new ReadableStream({ cancel }), {
        status,
        headers: { Location: "https://other.test/" },
      }),
    );
    await expect(
      readUpdateWorkflowStatus({ repository, token, fetchFn }),
    ).resolves.toEqual({ state: "unavailable" });
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(fetchFn.mock.calls[0][0].redirect).toBe("manual");
    expect(cancel).toHaveBeenCalledOnce();
  },
);

it.each([
  () => Promise.reject(new Error("private network error")),
  () => new Response("private non-JSON response"),
  () => Response.json({ workflow_runs: [], padding: "x".repeat(1_000_000) }),
  () => Response.json({ workflow_runs: [null] }),
])("reports unavailable when the workflow response cannot be read", async (respond) => {
  const fetchFn = vi.fn(async () => respond());
  await expect(
    readUpdateWorkflowStatus({ repository, token, fetchFn }),
  ).resolves.toEqual({ state: "unavailable" });
});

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
it("cancels an update check while the service worker is still installing", async () => {
  const { worker, reg, registration } = fixture();
  const controller = new AbortController();
  Object.assign(reg, { installing: worker });
  const check = checkForAppUpdate(registration, undefined, controller.signal);
  const stopped = expect(check).rejects.toThrow("Update check aborted");
  await Promise.resolve();
  controller.abort();
  await stopped;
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
      undefined,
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
