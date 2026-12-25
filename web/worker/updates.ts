import {
  compareVersions,
  officialRelease,
  releaseVersion,
  upstream,
  type ReleaseChannel,
} from "../src/release";
import type {
  UpdateDispatchInfo,
  UpdateDispatchResult,
  UpdateWorkflowStatus,
} from "../src/updates";
import type { Env } from "./index";
import { cancelBody, type Fetcher } from "./provider";

export type { UpdateWorkflowStatus } from "../src/updates";

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function readUpdateJson(response: Response): Promise<unknown> {
  const limit = 1_000_000;
  if (!response.ok || !response.body) {
    void cancelBody(response.body);
    throw new Error("Release check unavailable.");
  }
  if (Number(response.headers.get("Content-Length")) > limit) {
    void cancelBody(response.body);
    throw new Error("Release response too large.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "",
    size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("Release response too large.");
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  }
  return JSON.parse(text + decoder.decode());
}

export function releaseReader(
  upstreamFetch: typeof fetch = fetch,
  now = () => Date.now(),
) {
  type Release = ReturnType<typeof officialRelease>;
  const channels: Record<
    ReleaseChannel,
    {
      cached?: { value: Release; until: number };
      flight?: Promise<Release>;
    }
  > = { stable: {}, preview: {} };
  return async (channel: ReleaseChannel = "stable") => {
    const state = channels[channel];
    if (state.cached && state.cached.until > now()) return state.cached.value;
    if (state.flight) return state.flight;
    state.flight = (async () => {
      const requestOptions = () => ({
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "GradeViewer-update-check",
        },
        signal: AbortSignal.timeout(10000),
      });
      const response = await upstreamFetch(
        channel === "preview"
          ? `https://api.github.com/repos/${upstream}/releases?per_page=100`
          : `https://github.com/${upstream}/releases/latest/download/manifest.json`,
        requestOptions(),
      );
      if (channel === "stable" && [403, 429].includes(response.status)) {
        void cancelBody(response.body);
        const data = await readUpdateJson(
          await upstreamFetch(
            `https://api.github.com/repos/${upstream}/releases/latest`,
            requestOptions(),
          ),
        );
        const value = officialRelease(data);
        const download = `https://github.com/${upstream}/releases/download/v${value.version}/`;
        const assets = isObject(data) ? data.assets : undefined;
        // This is discovery only. The copy's workflow verifies the signed source.
        if (
          !Array.isArray(assets) ||
          !["manifest.json", "provenance.json", "gradeviewer-source.json"].every(
            (name) => assets.some((asset) =>
              isObject(asset) && asset.state === "uploaded" &&
              asset.browser_download_url === download + name,
            ),
          )
        )
          throw new Error("Official release assets are unavailable.");
        state.cached = { value, until: now() + 15 * 60000 };
        return value;
      }
      const data = await readUpdateJson(response);
      if (channel === "preview") {
        if (!Array.isArray(data))
          throw new Error("Invalid official release list.");
        let latest: Release | undefined;
        for (const candidate of data) {
          try {
            const release = officialRelease(candidate, "preview");
            if (!latest || compareVersions(release.version, latest.version) > 0)
              latest = release;
          } catch {}
        }
        if (!latest) throw new Error("No official preview-channel release.");
        state.cached = { value: latest, until: now() + 15 * 60000 };
        return latest;
      }
      const manifest = data;
      if (
        !isObject(manifest) ||
        manifest.schema !== 2 ||
        manifest.verification !== "github-attestation" ||
        manifest.localSchema !== 1 ||
        typeof manifest.version !== "string" ||
        !releaseVersion.test(manifest.version) ||
        manifest.version.includes("-") ||
        typeof manifest.sourceCommit !== "string" ||
        !/^[a-f0-9]{40}$/.test(manifest.sourceCommit) ||
        typeof manifest.archiveSha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(manifest.archiveSha256) ||
        manifest.archive !== "gradeviewer-source.json"
      )
        throw new Error("Invalid official release manifest.");
      const modified = response.headers.get("Last-Modified");
      const value = {
        version: manifest.version,
        publishedAt:
          modified && Number.isFinite(Date.parse(modified))
            ? new Date(modified).toISOString()
            : undefined,
      };
      state.cached = { value, until: now() + 15 * 60000 };
      return value;
    })();
    try {
      return await state.flight;
    } finally {
      state.flight = undefined;
    }
  };
}
export const latestRelease = releaseReader();

declare const __GRADEVIEWER_REPO__: string | undefined;
declare const __GRADEVIEWER_BRANCH__: string | undefined;
export const updateWorkflowPath = "/actions/workflows/gradeviewer-update.yml";
const activeStatuses = new Set([
  "queued",
  "in_progress",
  "waiting",
  "requested",
  "pending",
]);

function validRepository(repository: unknown): repository is string {
  return (
    typeof repository === "string" &&
    /^[\w-]+\/[\w.-]+$/.test(repository) &&
    !/\/(?:\.|\.\.)$/.test(repository)
  );
}

function validBranch(branch: unknown): branch is string {
  return (
    typeof branch === "string" &&
    /^[\w./-]+$/.test(branch) &&
    !branch.includes("..") &&
    !branch.startsWith("/") &&
    !branch.endsWith("/") &&
    !branch.includes("//")
  );
}

export function updateDispatchConfig(
  env: Pick<
    Env,
    "GITHUB_UPDATE_TOKEN" | "GITHUB_UPDATE_REPO" | "GITHUB_UPDATE_BRANCH"
  >,
): UpdateDispatchInfo & {
  repository?: string;
  branch?: string;
  officialRepo: boolean;
} {
  const detectedRepo =
    typeof __GRADEVIEWER_REPO__ === "string" ? __GRADEVIEWER_REPO__ : undefined;
  const repository = env.GITHUB_UPDATE_REPO ?? detectedRepo;
  if (!validRepository(repository)) return { configured: false, officialRepo: false };
  if (repository.toLowerCase() === upstream.toLowerCase())
    return { configured: false, officialRepo: true };
  const detectedBranch =
    repository.toLowerCase() === detectedRepo?.toLowerCase() &&
    typeof __GRADEVIEWER_BRANCH__ === "string"
      ? __GRADEVIEWER_BRANCH__
      : undefined;
  const branch = env.GITHUB_UPDATE_BRANCH ?? detectedBranch;
  return {
    configured:
      typeof env.GITHUB_UPDATE_TOKEN === "string" &&
      !!env.GITHUB_UPDATE_TOKEN.trim() &&
      (env.GITHUB_UPDATE_BRANCH === undefined ||
        validBranch(env.GITHUB_UPDATE_BRANCH)),
    repository,
    branch: validBranch(branch) ? branch : undefined,
    officialRepo: false,
    workflowUrl: `https://github.com/${repository}${updateWorkflowPath}`,
  };
}

export async function requestGitHub(
  fetchFn: Fetcher,
  url: string,
  token: string,
  body?: { ref: string },
) {
  const response = await fetchFn(
    new Request(url, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${token.trim()}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "GradeViewer-update-dispatch",
        ...(body && { "Content-Type": "application/json" }),
      },
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
      body: body && JSON.stringify(body),
    }),
  );
  if (response.status >= 300 && response.status < 400) {
    void cancelBody(response.body);
    throw new Error("Unexpected GitHub redirect.");
  }
  return response;
}

export async function readUpdateWorkflowStatus({
  repository,
  token,
  fetchFn = fetch,
}: {
  repository: string;
  token: string;
  fetchFn?: Fetcher;
}): Promise<UpdateWorkflowStatus> {
  if (!validRepository(repository)) return { state: "unavailable" };
  if (repository.toLowerCase() === upstream.toLowerCase())
    return { state: "idle" };
  try {
    const response = await requestGitHub(
      fetchFn,
      `https://api.github.com/repos/${repository}${updateWorkflowPath}/runs?per_page=1`,
      token,
    );
    const data = await readUpdateJson(response);
    if (!isObject(data) || !Array.isArray(data.workflow_runs))
      return { state: "unavailable" };
    if (!data.workflow_runs.length) return { state: "idle" };
    const run: unknown = data.workflow_runs[0];
    if (!isObject(run) || typeof run.status !== "string")
      return { state: "unavailable" };
    const timestamp = typeof run.updated_at === "string" ? run.updated_at : "";
    const date = timestamp.slice(0, 10);
    const updatedAt =
      /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp) &&
      Number.isFinite(Date.parse(timestamp)) &&
      new Date(date).toISOString().startsWith(date + "T")
        ? timestamp
        : undefined;
    if (activeStatuses.has(run.status)) return { state: "running", updatedAt };
    if (run.status === "completed") {
      switch (run.conclusion) {
        case "success":
          return { state: "succeeded", updatedAt };
        case "failure":
        case "cancelled":
        case "timed_out":
        case "action_required":
        case "startup_failure":
          return { state: "failed", updatedAt };
        case "skipped":
          return { state: "idle", updatedAt };
      }
    }
  } catch {}
  return { state: "unavailable" };
}

export async function dispatchUpdateWorkflow({
  repository,
  branch,
  token,
  fetchFn = fetch,
}: {
  repository: string;
  branch?: string;
  token: string;
  fetchFn?: Fetcher;
}): Promise<UpdateDispatchResult> {
  if (!validRepository(repository)) return { status: "unavailable" };
  if (repository.toLowerCase() === upstream.toLowerCase())
    return { status: "officialRepo" };
  const workflowUrl = `https://github.com/${repository}${updateWorkflowPath}`;
  const repoUrl = `https://api.github.com/repos/${repository}`;
  const workflowApi = repoUrl + updateWorkflowPath;
  const failure = (response: Response): UpdateDispatchResult => {
    void cancelBody(response.body);
    return {
      status:
        response.status === 401 || response.status === 403
          ? "unauthorized"
          : "unavailable",
      workflowUrl,
    };
  };
  try {
    if (branch !== undefined && !validBranch(branch))
      return { status: "unavailable", workflowUrl };
    const runs = await requestGitHub(
      fetchFn,
      `${workflowApi}/runs?per_page=5`,
      token,
    );
    if (!runs.ok) return failure(runs);
    const data = await readUpdateJson(runs);
    if (!isObject(data) || !Array.isArray(data.workflow_runs))
      return { status: "unavailable", workflowUrl };
    for (const run of data.workflow_runs) {
      if (!isObject(run) || typeof run.status !== "string")
        return { status: "unavailable", workflowUrl };
      if (activeStatuses.has(run.status))
        return { status: "alreadyRunning", workflowUrl };
    }
    if (branch === undefined) {
      const response = await requestGitHub(fetchFn, repoUrl, token);
      if (!response.ok) return failure(response);
      const repo = await readUpdateJson(response);
      if (!isObject(repo)) return { status: "unavailable", workflowUrl };
      const ref =
        repo.default_branch === undefined ? "main" : repo.default_branch;
      if (!validBranch(ref)) return { status: "unavailable", workflowUrl };
      branch = ref;
    }
    const response = await requestGitHub(
      fetchFn,
      `${workflowApi}/dispatches`,
      token,
      { ref: branch },
    );
    if (response.status === 204) return { status: "dispatched", workflowUrl };
    return failure(response);
  } catch {
    return { status: "unavailable", workflowUrl };
  }
}
