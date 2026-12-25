import type { Fetcher } from "./provider";

export function pooledFetcher(fetcher: Fetcher, limit = 5): Fetcher {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (request) => {
    const { signal } = request;
    signal.throwIfAborted();
    if (active < limit) active++;
    else
      await new Promise<void>((resolve, reject) => {
        const dequeue = () => {
          signal.removeEventListener("abort", abort);
          resolve();
        };
        const abort = () => {
          const index = waiting.indexOf(dequeue);
          if (index >= 0) waiting.splice(index, 1);
          reject(signal.reason);
        };
        waiting.push(dequeue);
        signal.addEventListener("abort", abort, { once: true });
      });
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const next = waiting.shift();
      if (next) next();
      else active--;
    };
    try {
      signal.throwIfAborted();
      const response = await fetcher(request);
      if (!response.body) {
        release();
        return response;
      }
      const reader = response.body.getReader();
      let canceling = false;
      return new Response(
        new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const result = await reader.read();
              if (canceling) return;
              if (result.done) {
                release();
                controller.close();
              } else controller.enqueue(result.value);
            } catch (error) {
              if (canceling) return;
              release();
              controller.error(error);
            }
          },
          async cancel(reason) {
            canceling = true;
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              await Promise.race([
                reader.cancel(reason),
                new Promise<void>((resolve) => {
                  timer = setTimeout(resolve, 1000);
                }),
              ]);
            } finally {
              clearTimeout(timer);
              release();
            }
          },
        }),
        {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        },
      );
    } catch (error) {
      release();
      throw error;
    }
  };
}
