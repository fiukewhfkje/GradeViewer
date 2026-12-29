import "fake-indexeddb/auto";
import { restoreBackup } from "../src/MigrationImport";

import { MEMBER_DEFAULT_FEATURES } from "../shared/contracts";
import { describe, it, expect, vi } from "vitest";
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
  [
    "passwordSetupRequired",
    "Select Change and enter your email again to choose a password.",
  ],
  [
    "passwordAlreadySet",
    "A password is already set. Select Change and enter your email again to sign in.",
  ],
  [
    "ownerCannotReset",
    "Use the OWNER_PASSWORD_RESET Worker secret to reset the owner password.",
  ],
  ["userNotApproved", "Restore access before allowing a password reset."],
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

describe("hosted local migration", () => {
  function fixture(user: string) {
    const saved = sample("new");
    saved.gpa = {
      weighting: "equal",
      courses: { new: {}, "campus:x": {}, "carmen:x": {} },
    };
    const payload = {
      schema: 1 as const,
      exportedAt: 1,
      local: { saved, appearance: { theme: "dark" } },
      credentials: { schoology: { key: "alpha", secret: "test" } },
    };
    const options: Parameters<typeof restoreBackup>[1] = {
      features: { ...MEMBER_DEFAULT_FEATURES, campus: false },
      appearance: {
        theme: "system",
        dark: false,
        setTheme: vi.fn(),
        motion: "system",
        setMotion: vi.fn(),
        reducedMotion: false,
        gradeOrder: "percent",
        setGradeOrder: vi.fn(),
        courseDensity: "comfortable",
        setCourseDensity: vi.fn(),
        courseLayout: "grid",
        setCourseLayout: vi.fn(),
      },
      onImported: vi.fn(async (next?: SavedState) => {
        if (next) await repo.save(next, undefined, user);
      }),
    };
    return { options, payload };
  }

  it.each([409, 200])(
    "blocks local writes and appearance on Schoology conflict (%i)",
    async (status) => {
      const user = "conflict-" + status;
      await seed(user);
      const before = await repo.load(user);
      const { options, payload } = fixture(user);
      const error = "disconnectBeforeSwitchingAccounts";
      vi.stubGlobal("fetch", async () =>
        Response.json(
          status === 409
            ? { error }
            : { schoology: { status: "failed", error } },
          { status },
        ),
      );
      await expect(restoreBackup(payload, options)).rejects.toThrow(error);
      expect(options.onImported).not.toHaveBeenCalled();
      expect(options.appearance.setTheme).not.toHaveBeenCalled();
      expect(await repo.load(user)).toEqual(before);
    },
  );

  it.each([413, 503, 0])(
    "restores local grades, history, scenarios and appearance despite upload failure (%i)",
    async (status) => {
      const user = "offline-import-" + status;
      await seed(user);
      const { options, payload } = fixture(user);
      vi.stubGlobal("fetch", async () => {
        if (!status) throw new Error("offline");
        return Response.json({ error: "requestFailed" }, { status });
      });
      const rows = await restoreBackup(payload, options);
      expect(rows).toContainEqual({
        tone: "warn",
        text: expect.stringMatching(/Reconnect.*manually/),
      });
      expect(options.appearance.setTheme).toHaveBeenCalledWith("dark");
      const restored = await repo.load(user);
      expect(restored.courses).toEqual(payload.local.saved.courses);
      expect(restored.scenarios).toEqual(payload.local.saved.scenarios);
      expect(restored.account).toBeUndefined();
      expect(restored.gpa?.courses).toEqual({ new: {} });
    },
  );

  it("blocks mismatched Settings import when connected and preserves verified account when matching", async () => {
    const user = "settings-connected";
    await seed(user);
    const { options, payload } = fixture(user);
    const localOnly = { ...payload, credentials: undefined };
    await expect(
      restoreBackup(localOnly, { ...options, currentAccount: "other-student" }),
    ).rejects.toThrow("disconnectBeforeSwitchingAccounts");
    expect(options.onImported).not.toHaveBeenCalled();
    expect(options.appearance.setTheme).not.toHaveBeenCalled();

    await restoreBackup(localOnly, {
      ...options,
      currentAccount: "same-provider",
    });
    expect(options.onImported).toHaveBeenCalledTimes(1);
    expect((await repo.load(user)).account).toBe("same-provider");
  });

  it("stops import without modifying local data on 401 signInRequired", async () => {
    const user = "expired-session";
    await seed(user);
    const before = await repo.load(user);
    const { options, payload } = fixture(user);
    vi.stubGlobal("fetch", async () =>
      Response.json({ error: "signInRequired" }, { status: 401 }),
    );
    await expect(restoreBackup(payload, options)).rejects.toThrow(
      "signInRequired",
    );
    expect(options.onImported).not.toHaveBeenCalled();
    expect(options.appearance.setTheme).not.toHaveBeenCalled();
    expect(await repo.load(user)).toEqual(before);
  });

  it("allows offline cache access and records importedAccount for disconnected local-only backups", async () => {
    const user = "imported-only";
    await repo.unlock(user);
    const imported = { ...sample("imp"), account: undefined };
    const gen = await repo.generation(user);
    await repo.save(
      imported,
      { expectedGeneration: gen, importedAccount: "same-provider", clearPending: true },
      user,
    );
    expect((await repo.refreshContext(user)).importedAccount).toBe(
      "same-provider",
    );
    const confirmed = await repo.confirmAccess(
      undefined,
      Date.now() + 60000,
      gen,
      () => true,
      false,
      undefined,
      user,
    );
    expect(confirmed).toBeDefined();
    const ws = await repo.workspace(user);
    expect(readable(ws)).toBe(true);
    await repo.save({ ...imported, account: "same-provider" }, undefined, user);
    expect((await repo.refreshContext(user)).importedAccount).toBeUndefined();
  });
});
