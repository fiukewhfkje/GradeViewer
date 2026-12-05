import { sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { upstream } from "../src/release.ts";

const appId = 6064435;
const stableTag = /^v0\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const ownerName = /^[a-z\d](?:[a-z\d-]{0,38})$/i;
const copyName = /^[a-z\d][a-z\d-]{0,38}\/gradeviewer$/i;
const updateWorkflow = "gradeviewer-update.yml";

export function rolloutTarget(eventName, event) {
  const repository = event?.inputs?.repository;
  if (
    eventName === "workflow_dispatch" &&
    typeof repository === "string" &&
    copyName.test(repository)
  )
    return { repository };
  if (eventName !== "workflow_run") throw new Error("Invalid rollout request.");
  const run = event?.workflow_run;
  if (
    run?.event === "push" &&
    run.conclusion === "success" &&
    run.path === ".github/workflows/pwa.yml" &&
    run.head_repository?.full_name === upstream &&
    run.repository?.full_name === upstream &&
    stableTag.test(run.head_branch) &&
    /^[a-f0-9]{40}$/.test(run.head_sha)
  )
    return { tag: run.head_branch, commit: run.head_sha };
}

function appToken(key) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const message = [
    encode({ alg: "RS256", typ: "JWT" }),
    encode({ iat: now - 60, exp: now + 540, iss: appId }),
  ].join(".");
  return (
    message +
    "." +
    sign("RSA-SHA256", Buffer.from(message), key).toString("base64url")
  );
}

async function github(path, token, { body, optional = false } = {}) {
  const result = await fetch("https://api.github.com" + path, {
    method: body ? "POST" : "GET",
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body && { "Content-Type": "application/json" }),
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
  });
  if (optional && result.status === 404) return undefined;
  if (!result.ok)
    throw new Error(`GitHub rollout request failed (${result.status}).`);
  return result.status === 204 ? {} : result.json();
}

function isOptedIn(installation) {
  return (
    installation?.app_id === appId &&
    Number.isSafeInteger(installation.id) &&
    installation.repository_selection === "selected" &&
    installation.suspended_at === null &&
    installation.account?.type === "User" &&
    typeof installation.account.login === "string" &&
    ownerName.test(installation.account.login)
  );
}

async function dispatchCopy(repository, app, request) {
  if (repository.toLowerCase() === upstream.toLowerCase()) return false;
  const path = `/repos/${repository}`;
  const installation = await request(path + "/installation", app, {
    optional: true,
  });
  if (
    !isOptedIn(installation) ||
    installation.account.login.toLowerCase() !==
      repository.split("/")[0].toLowerCase()
  )
    return false;
  const { token } = await request(
    `/app/installations/${installation.id}/access_tokens`,
    app,
    {
      body: {
        repositories: ["gradeviewer"],
        permissions: { actions: "write" },
      },
    },
  );
  const repo = await request(path, token);
  if (
    repo.full_name?.toLowerCase() !== repository.toLowerCase() ||
    repo.private !== true ||
    repo.archived !== false ||
    repo.disabled === true ||
    typeof repo.default_branch !== "string" ||
    !repo.default_branch
  )
    return false;
  const workflowPath = path + `/actions/workflows/${updateWorkflow}`;
  const workflow = await request(workflowPath, token, { optional: true });
  if (
    workflow?.state !== "active" ||
    workflow.path !== `.github/workflows/${updateWorkflow}`
  )
    return false;
  await request(workflowPath + "/dispatches", token, {
    body: { ref: repo.default_branch },
  });
  return true;
}

export async function rolloutRelease(
  target,
  { key, sourceToken, request = github },
) {
  const latest = await request(
    `/repos/${upstream}/releases/latest`,
    sourceToken,
  );
  if (
    !stableTag.test(latest.tag_name) ||
    latest.draft !== false ||
    latest.prerelease !== false ||
    !["manifest.json", "provenance.json", "gradeviewer-source.json"].every(
      (name) =>
        latest.assets?.some(
          (asset) => asset.name === name && asset.state === "uploaded",
        ),
    )
  )
    throw new Error("The published stable release is incomplete.");
  if (target.tag) {
    if (latest.tag_name !== target.tag) return { obsolete: true };
    const commit = await request(
      `/repos/${upstream}/commits/${target.tag}`,
      sourceToken,
    );
    if (commit.sha !== target.commit)
      throw new Error("The release tag moved after verification.");
  }
  if (!key)
    throw new Error(
      "Set GRADEVIEWER_ROLLOUT_APP_KEY in the official repository's Actions secrets.",
    );
  const app = appToken(key);
  const totals = {
    version: latest.tag_name,
    dispatched: 0,
    skipped: 0,
    failed: 0,
  };
  if (target.repository) {
    if (!copyName.test(target.repository))
      throw new Error("Select one OWNER/gradeviewer repository.");
    if (await dispatchCopy(target.repository, app, request))
      totals.dispatched++;
    else totals.skipped++;
    return totals;
  }
  for (let page = 1; ; page++) {
    const installations = await request(
      `/app/installations?per_page=100&page=${page}`,
      app,
    );
    const candidates = installations.filter(isOptedIn);
    for (let start = 0; start < candidates.length; start += 4) {
      const results = await Promise.allSettled(
        candidates
          .slice(start, start + 4)
          .map(({ account }) =>
            dispatchCopy(`${account.login}/gradeviewer`, app, request),
          ),
      );
      for (const result of results) {
        if (result.status === "rejected") totals.failed++;
        else if (result.value) totals.dispatched++;
        else totals.skipped++;
      }
    }
    if (installations.length < 100) return totals;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    if (process.env.GITHUB_REPOSITORY !== upstream)
      throw new Error(
        "Only the official GradeViewer repository runs the release rollout.",
      );
    const payload = JSON.parse(
      await readFile(process.env.GITHUB_EVENT_PATH, "utf8"),
    );
    const target = rolloutTarget(process.env.GITHUB_EVENT_NAME, payload);
    if (target) {
      const result = await rolloutRelease(target, {
        key: process.env.GRADEVIEWER_ROLLOUT_APP_KEY,
        sourceToken: process.env.GH_TOKEN,
      });
      console.log(JSON.stringify(result));
      if (result.failed) process.exitCode = 1;
    } else console.log("No stable release to prepare.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
