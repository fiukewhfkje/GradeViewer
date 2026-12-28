import "fake-indexeddb/auto";
import { describe, it, expect } from "vitest";
import * as repo from "../src/repository";
import { emptyState, type SavedState } from "../src/core/model";
import { errorMessage, RequestError } from "../src/api";

function sample(id: string): SavedState {
  const account = "same-provider";
  return {
    ...emptyState(),
    account,
    courses: [
      {
        id,
        title: id,
        teacher: "Synthetic",
        term: { id, name: "Term" },
        grade: { percent: 85 },
        categories: [],
        assignments: [],
        method: "points",
        fetched: 1,
        fields: {},
        history: [
          { id, date: 1, grade: { percent: 75 }, provider: "schoology" },
        ],
        hidden: false,
        order: 0,
        removed: [],
      },
    ],
    scenarios: { [id]: { scores: { test: 90 }, ignored: [], added: [] } },
    schoologyVisibility: { account, scope: id, revision: 1 },
    hiddenSchoology: [id],
    metadata: {
      [id]: {
        account,
        fetched: 1,
        fingerprint: id,
        payload: { section: { id }, categories: [], items: [], periods: [] },
      },
    },
  };
}
async function verify(id: string) {
  const generation = await repo.generation(id);
  const saved = await repo.confirmAccess(
    "same-provider",
    Date.now() + 60000,
    generation,
    () => true,
    true,
    undefined,
    id,
  );
  expect(saved?.account).toBe("same-provider");
  return repo.workspace();
}
async function seed(id: string) {
  await repo.unlock(id);
  await repo.save(sample(id), undefined, id);
  return verify(id);
}
const readable = (data: repo.WorkspaceData) =>
  repo.canReadCache(data.saved, data.receipt, Date.now(), data.userId);
describe("hosted workspaces", () => {
  it("isolates grades, history, scenarios, visibility, metadata, prepared scans and retries even for identical provider accounts", async () => {
    const a = await seed("A");
    expect(readable(a)).toBe(true);
    await repo.prepare(
      {
        state: sample("A"),
        account: "same-provider",
        scan: "scan-A",
        generation: a.generation,
      },
      "A",
    );
    await repo.planRetry("same-provider", 60, a.generation, "A");
    await repo.unlock("B");
    const b = await repo.workspace();
    expect(b.userId).toBe("B");
    expect(b.saved).toEqual(emptyState());
    expect(readable(b)).toBe(false);
    expect(await repo.load("B")).toEqual(emptyState());
    expect(await repo.loadMetadata("B")).toBeUndefined();
    expect(await repo.refreshContext("B")).toMatchObject({
      pending: undefined,
      refreshRetry: undefined,
      metadataSummary: undefined,
    });
    expect(repo.canReadCache(a.saved, a.receipt, Date.now(), "B")).toBe(false);
    expect(readable(await repo.workspace("A"))).toBe(false);
    await expect(
      repo.save(sample("late"), { expectedGeneration: a.generation }, "A"),
    ).rejects.toThrow("accountChanged");
    expect(await repo.load("A")).toEqual(sample("A"));
  });
  it("locks cold startup until verification restores the same user's data", async () => {
    const before = await seed("returning");
    await repo.lock("returning");
    const cold = await repo.workspace();
    expect(cold.userId).toBeUndefined();
    expect(cold.saved).toEqual(emptyState());
    expect(readable(cold)).toBe(false);
    expect(readable(await repo.workspace("returning"))).toBe(false);
    await repo.unlock("returning");
    expect(readable(await repo.workspace())).toBe(false);
    expect(
      await repo.confirmAccess(
        "same-provider",
        Date.now() + 60000,
        before.generation,
        () => true,
        true,
        undefined,
        "returning",
      ),
    ).toBeUndefined();
    const after = await verify("returning");
    expect(readable(after)).toBe(true);
    expect(after.saved).toEqual(before.saved);
    expect(
      repo.canReadCache(
        after.saved,
        after.receipt,
        after.cachedUntil,
        "returning",
      ),
    ).toBe(false);
  });
  it("clears only the requested user and fences late writes across idempotent resets", async () => {
    const a = await seed("clear-A");
    const b = await seed("keep-B");
    expect(await repo.clear("reset", "clear-A")).toBe(true);
    expect(await repo.clear("reset", "clear-A")).toBe(false);
    expect(await repo.load("clear-A")).toEqual(emptyState());
    expect(await repo.access("clear-A")).toBeUndefined();
    await expect(
      repo.save(
        sample("stale"),
        { expectedGeneration: a.generation },
        "clear-A",
      ),
    ).rejects.toThrow("accountChanged");
    expect(await repo.workspace()).toEqual(b);
    expect(await repo.load("keep-B")).toEqual(sample("keep-B"));
    expect(readable(b)).toBe(true);
  });
});
it.each([
  ["signInRequired", "Sign in with your email to continue."],
  [
    "inviteRequired",
    "GradeViewer is invite-only. Ask the host to approve your email.",
  ],
  ["invalidEmail", "Enter a valid email address."],
  [
    "invalidCode",
    "That verification code wasn’t accepted. Check the code and try again.",
  ],
  ["codeExpired", "That verification code expired. Request a new code."],
  ["codeRateLimited", "Wait a moment before requesting another code."],
  ["featureDisabled", "This feature isn’t enabled for your account."],
  ["adminRequired", "Admin access is required."],
  ["userLimitReached", "The invite list has reached its user limit."],
  ["userAlreadyExists", "That email is already on the invite list."],
  ["cannotModifySelf", "You can’t revoke or remove your own owner account."],
  [
    "portalBrowserBusy",
    "Another sign-in browser is active right now. Try again in a moment.",
  ],
  [
    "portalBrowserMonthlyLimit",
    "The shared monthly sign-in browser limit was reached. It resets on the 1st of the month.",
  ],
  [
    "emailDeliveryUnavailable",
    "Email sign-in delivery isn’t configured on this server yet.",
  ],
  [
    "serverConfigRequired",
    "This hosted deployment is missing required server configuration.",
  ],
])("explains %s", (code, message) =>
  expect(errorMessage(new RequestError(code))).toBe(message),
);
