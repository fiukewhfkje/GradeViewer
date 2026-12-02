import { describe, expect, it, vi } from "vitest";
import { pooledFetcher } from "../worker/request-pool";

describe("shared provider response budget", () => {
  it.each([false, true])(
    "holds the slot during a pending cancel (stalled: %s)",
    async (stalled) => {
      vi.useFakeTimers();
      try {
        let finish!: () => void;
        const cancel = vi.fn(
          () =>
            new Promise<void>((resolve) => {
              finish = resolve;
            }),
        );
        const upstream = vi
          .fn()
          .mockResolvedValueOnce(new Response(new ReadableStream({ cancel })))
          .mockResolvedValueOnce(new Response(null));
        const fetcher = pooledFetcher(upstream, 1);
        const first = await fetcher(new Request("https://fixture.test/first"));
        const next = fetcher(new Request("https://fixture.test/next"));
        const canceled = first.body!.cancel();
        await vi.advanceTimersByTimeAsync(10);
        expect(cancel).toHaveBeenCalledOnce();
        expect(upstream).toHaveBeenCalledOnce();
        if (stalled) await vi.advanceTimersByTimeAsync(1000);
        else finish();
        await canceled;
        await next;
        expect(upstream).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    },
  );
  it("holds slots through streaming bodies and releases on EOF and cancellation", async () => {
    let calls = 0;
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
    const fetcher = pooledFetcher(async () => {
      calls++;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controllers.push(controller);
          },
        }),
        {
          headers: [
            ["Set-Cookie", "first=synthetic; Path=/"],
            ["Set-Cookie", "second=synthetic; Path=/"],
          ],
        },
      );
    }, 2);
    const first = await fetcher(new Request("https://fixture.test/1"));
    const second = await fetcher(new Request("https://fixture.test/2"));
    const third = fetcher(new Request("https://fixture.test/3"));
    expect(calls).toBe(2);
    expect(first.headers.getSetCookie()).toHaveLength(2);
    controllers[0].close();
    await first.text();
    const final = await third;
    expect(calls).toBe(3);
    const fourth = fetcher(new Request("https://fixture.test/4"));
    await second.body!.cancel();
    const last = await fourth;
    expect(calls).toBe(4);
    await final.body!.cancel();
    await last.body!.cancel();
  });
  it("releases failed reads and drops an aborted queued request before fetching it", async () => {
    let calls = 0;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const fetcher = pooledFetcher(async () => {
      calls++;
      if (calls === 2) throw new Error("synthetic network failure");
      return new Response(
        new ReadableStream<Uint8Array>({
          start(value) {
            controller = value;
          },
        }),
      );
    }, 1);
    const response = await fetcher(new Request("https://fixture.test/1"));
    const cancelled = new AbortController();
    const aborted = fetcher(
      new Request("https://fixture.test/aborted", {
        signal: cancelled.signal,
      }),
    ).catch((error: unknown) => error);
    cancelled.abort();
    expect(await aborted).toMatchObject({ name: "AbortError" });
    await expect(
      fetcher(
        new Request("https://fixture.test/pre-aborted", {
          signal: cancelled.signal,
        }),
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    controller.error(new Error("synthetic stream failure"));
    await expect(response.text()).rejects.toThrow("synthetic stream failure");
    expect(calls).toBe(1);
    await expect(
      fetcher(new Request("https://fixture.test/2")),
    ).rejects.toThrow("synthetic network failure");
    const final = await fetcher(new Request("https://fixture.test/3"));
    expect(calls).toBe(3);
    await final.body!.cancel();
  });
});
