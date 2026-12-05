import { expect, it, vi } from "vitest";
import { releaseReader } from "../worker/updates";
import { compareVersions, officialRelease } from "../src/release";
import worker, { type Env } from "../worker/index";
it("compares stable and opt-in preview versions numerically", () => {
  expect(compareVersions("0.10.0", "0.9.9")).toBe(1);
  expect(compareVersions("0.2.0", "0.2.0-rc.9")).toBe(1);
  expect(compareVersions("0.2.0-beta.10", "0.2.0-beta.2")).toBe(1);
  expect(() =>
    officialRelease({
      tag_name: "v0.2.0-rc.1",
      draft: false,
      prerelease: true,
    }),
  ).toThrow();
  expect(
    officialRelease(
      { tag_name: "v0.2.0-rc.1", draft: false, prerelease: true },
      "preview",
    ).version,
  ).toBe("0.2.0-rc.1");
});
const manifest = {
  schema: 2,
  verification: "github-attestation",
  localSchema: 1,
  version: "0.1.3",
  sourceCommit: "a".repeat(40),
  archive: "gradeviewer-source.json",
  archiveSha256: "b".repeat(64),
};
it("coalesces and caches validated official metadata, using only a fixed credential-free request", async () => {
  let clock = 0;
  const fetcher = vi.fn(
    async (url: RequestInfo | URL, options?: RequestInit) => {
      expect(url).toBe(
        "https://github.com/fiukewhfkje/GradeViewer/releases/latest/download/manifest.json",
      );
      expect(new Headers(options?.headers).has("Authorization")).toBe(false);
      expect(new Headers(options?.headers).has("Cookie")).toBe(false);
      return Response.json(manifest, {
        headers: { "Last-Modified": "Sat, 17 Oct 2026 04:00:00 GMT" },
      });
    },
  );
  const read = releaseReader(fetcher as typeof fetch, () => clock);
  expect(await Promise.all([read(), read()])).toEqual([
    expect.objectContaining({ publishedAt: "2026-10-17T04:00:00.000Z" }),
    expect.anything(),
  ]);
  await read();
  expect(fetcher).toHaveBeenCalledOnce();
  clock = 16 * 60000;
  await read();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("never presents failed or malformed release checks as current", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({}, { status: 502 }))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(Response.json(manifest));
  const read = releaseReader(fetcher);
  await expect(read()).rejects.toThrow();
  await expect(read()).rejects.toThrow();
  await expect(read()).resolves.toMatchObject({ version: "0.1.3" });
});
it("discovers a published stable release when GitHub throttles the manifest download", async () => {
  const latest = "https://api.github.com/repos/fiukewhfkje/GradeViewer/releases/latest";
  const response = {
    tag_name: "v0.2.12",
    draft: false,
    prerelease: false,
    assets: ["manifest.json", "provenance.json", "gradeviewer-source.json"].map(
      (filename) => ({
        state: "uploaded",
        browser_download_url: `https://github.com/fiukewhfkje/GradeViewer/releases/download/v0.2.12/${filename}`,
      }),
    ),
  };
  const read = (assets: typeof response.assets) => releaseReader(async (url, options) => {
    expect(new Headers(options?.headers).has("Authorization")).toBe(false);
    return url === latest
      ? Response.json({ ...response, assets })
      : new Response(null, { status: 429 });
  })();
  await expect(read(response.assets)).resolves.toMatchObject({ version: "0.2.12" });
  await expect(read(response.assets.slice(0, 2))).rejects.toThrow("Official release assets are unavailable.");
});
it("cancels oversized release metadata while streaming UTF-8 bytes", async () => {
  const chunk = new TextEncoder().encode("é".repeat(260_000));
  const cancel = vi.fn(() => new Promise<void>(() => {}));
  const pull = vi.fn(
    (controller: ReadableStreamDefaultController<Uint8Array>) => {
      controller.enqueue(chunk);
    },
  );
  const read = releaseReader(
    async () =>
      new Response(new ReadableStream({ pull, cancel }, { highWaterMark: 0 })),
  );
  await expect(read()).rejects.toThrow("Release response too large.");
  expect(pull).toHaveBeenCalledTimes(2);
  expect(cancel).toHaveBeenCalledOnce();
});
it("checks stable releases successfully when the public REST API is throttled", async () => {
  const fetcher = vi.fn(async (url: RequestInfo | URL) =>
    String(url).startsWith("https://api.github.com/")
      ? Response.json({}, { status: 429 })
      : Response.json(manifest),
  );
  await expect(releaseReader(fetcher as typeof fetch)()).resolves.toMatchObject(
    { version: "0.1.3" },
  );
  expect(fetcher).toHaveBeenCalledWith(
    "https://github.com/fiukewhfkje/GradeViewer/releases/latest/download/manifest.json",
    expect.anything(),
  );
});
it("selects the highest official preview version and expires its cache independently", async () => {
  let clock = 0;
  const fetcher = vi.fn(async (url: RequestInfo | URL) => {
    if (String(url).includes("/latest/download/"))
      return Response.json(manifest);
    expect(url).toBe(
      "https://api.github.com/repos/fiukewhfkje/GradeViewer/releases?per_page=100",
    );
    return Response.json([
      { tag_name: "v0.2.0-rc.2", draft: false, prerelease: true },
      {
        tag_name: "v0.2.0-rc.10",
        draft: false,
        prerelease: true,
        published_at: "2026-10-17T04:00:00Z",
      },
      { tag_name: "v0.3.0", draft: true, prerelease: false },
      { tag_name: "v0.4.0", draft: false, prerelease: true },
    ]);
  });
  const read = releaseReader(fetcher as typeof fetch, () => clock);
  await read();
  clock = 10 * 60_000;
  const choices = await Promise.all([read("preview"), read("preview")]);
  expect(choices).toEqual(
    Array(2).fill({
      version: "0.2.0-rc.10",
      publishedAt: "2026-10-17T04:00:00Z",
    }),
  );
  expect(fetcher).toHaveBeenCalledTimes(2);
  clock = 16 * 60_000;
  await read("preview");
  expect(fetcher).toHaveBeenCalledTimes(2);
  await read();
  expect(fetcher).toHaveBeenCalledTimes(3);
  clock = 26 * 60_000;
  await read("preview");
  expect(fetcher).toHaveBeenCalledTimes(4);
});
it("rejects unknown release channels before any upstream check", async () => {
  const response = await worker.fetch(
    new Request("https://app.test/api/releases/latest?channel=unknown"),
    {} as Env,
  );
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "invalidRequest" });
});
