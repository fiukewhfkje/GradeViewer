import { authorization, type Credentials } from "./crypto";
const decoder = new TextDecoder();
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public retryAfter?: number,
  ) {
    super(code);
  }
}
export type Fetcher = (request: Request) => Promise<Response>;
export async function cancelBody(body: ReadableStream | null | undefined) {
  try {
    await body?.cancel();
  } catch {}
}
export const origin = "https://api.schoology.com";
export function retryAfterSeconds(raw: string | null, now = Date.now()) {
  const value = raw?.trim();
  const seconds =
    value && /^\d+$/.test(value)
      ? Math.min(86400, Number(value))
      : value && !/^-\d+$/.test(value)
        ? Math.ceil((Date.parse(value) - now) / 1000)
        : 60;
  return Math.min(86400, Math.max(1, Number.isFinite(seconds) ? seconds : 60));
}
export function cooldownFetcher(
  fetcher: Fetcher,
  cooldown: () => number,
  record: (until: number) => void,
  code = "rateLimited",
  maxSeconds = 86400,
): Fetcher {
  return async (request) => {
    const remaining = cooldown() - Date.now();
    if (remaining > 0)
      throw new ApiError(429, code, Math.ceil(remaining / 1000));
    const response = await fetcher(request);
    if (response.status === 429) {
      const now = Date.now();
      const seconds = retryAfterSeconds(
        response.headers.get("Retry-After"),
        now,
      );
      record(Math.max(cooldown(), now + Math.min(maxSeconds, seconds) * 1000));
    }
    return response;
  };
}
export const validID = (v: unknown): v is string =>
  typeof v === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(v);
export function safeURL(input: string | URL, expected?: URL) {
  const u = new URL(input);
  if (
    u.origin !== origin ||
    u.username ||
    u.password ||
    u.hash ||
    !/^\/v1\/(?:users|sections|courses)\/[a-zA-Z0-9_/-]+$/.test(u.pathname) ||
    u.pathname.includes("//")
  )
    throw new ApiError(502, "unsafeProviderURL");
  if (
    expected &&
    (u.pathname !== expected.pathname ||
      [...u.searchParams.keys()].some(
        (k) =>
          !["limit", "start", "offset"].includes(k) &&
          u.searchParams.get(k) !== expected.searchParams.get(k),
      ))
  )
    throw new ApiError(502, "invalidPagination");
  if (
    [...u.searchParams.keys()].some(
      (k) =>
        !["limit", "start", "offset", "section_id"].includes(k) ||
        u.searchParams.getAll(k).length > 1,
    )
  )
    throw new ApiError(502, "unsafeProviderURL");
  for (const k of ["limit", "start", "offset"])
    if (
      u.searchParams.has(k) &&
      (!/^\d{1,7}$/.test(u.searchParams.get(k)!) ||
        Number(u.searchParams.get(k)) > 100000 ||
        (k === "limit" && Number(u.searchParams.get(k)) > 200))
    )
      throw new ApiError(502, "invalidPagination");
  return u;
}
export function rows(data: unknown, key: string): Record<string, unknown>[] {
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    !(key in data)
  )
    throw new ApiError(502, "malformedProvider");
  const v = (data as Record<string, unknown>)[key],
    list = Array.isArray(v) ? v : [v];
  if (list.some((r) => !r || typeof r !== "object" || Array.isArray(r)))
    throw new ApiError(502, "malformedProvider");
  return list as Record<string, unknown>[];
}
export async function readProvider(
  path: string,
  c: Pick<Credentials, "key" | "secret">,
  fetcher: Fetcher = fetch,
): Promise<Record<string, unknown>> {
  let url = safeURL(origin + "/v1/" + path);
  for (let redirects = 0; redirects < 4; redirects++) {
    let response: Response;
    try {
      response = await fetcher(
        new Request(url, {
          headers: {
            Authorization: await authorization(url, c),
            Accept: "application/json",
          },
          redirect: "manual",
          signal: AbortSignal.timeout(25000),
        }),
      );
    } catch (error) {
      if (
        error instanceof ApiError &&
        ["batchDeferred", "rateLimited"].includes(error.code)
      )
        throw error;
      throw new ApiError(502, "providerUnavailable");
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("Location");
      await cancelBody(response.body);
      let target: URL;
      try {
        if (!location) throw new Error();
        target = new URL(location, url);
      } catch {
        throw new ApiError(502, "invalidRedirect");
      }
      const next = safeURL(target);
      if (
        ["section_id", "start", "offset", "limit"].some(
          (key) => next.searchParams.get(key) !== url.searchParams.get(key),
        ) ||
        (next.pathname !== url.pathname &&
          !(
            url.pathname === "/v1/users/me" &&
            /^\/v1\/users\/[a-zA-Z0-9_-]+$/.test(next.pathname)
          ))
      )
        throw new ApiError(502, "invalidRedirect");
      url = next;
      continue;
    }
    if (response.status === 429) {
      const seconds = retryAfterSeconds(response.headers.get("Retry-After"));
      await cancelBody(response.body);
      throw new ApiError(429, "rateLimited", seconds);
    }
    if (response.status !== 200) {
      await cancelBody(response.body);
      throw new ApiError(
        response.status === 401 || response.status === 403
          ? response.status
          : 502,
        response.status === 401
          ? "schoologyCredentialsRejected"
          : response.status === 403
            ? "schoologyAccessDenied"
            : "providerUnavailable",
      );
    }
    if (Number(response.headers.get("Content-Length")) > 4000000) {
      await cancelBody(response.body);
      throw new ApiError(502, "providerTooLarge");
    }
    const reader = response.body?.getReader();
    if (!reader) throw new ApiError(502, "malformedProvider");
    let size = 0;
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 4000000) {
        await reader.cancel();
        throw new ApiError(502, "providerTooLarge");
      }
      chunks.push(value);
    }
    try {
      let bytes: Uint8Array;
      if (chunks.length === 1) {
        bytes = chunks[0];
      } else {
        bytes = new Uint8Array(size);
        let n = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, n);
          n += chunk.length;
        }
      }
      const data = JSON.parse(decoder.decode(bytes));
      if (!data || typeof data !== "object" || Array.isArray(data)) throw 0;
      return data;
    } catch {
      throw new ApiError(502, "malformedProvider");
    }
  }
  throw new ApiError(502, "tooManyRedirects");
}
export function nextPage(data: Record<string, unknown>, path: string) {
  const links = data.links as Record<string, unknown> | undefined,
    next = links?.next;
  if (next == null || next === "") return undefined;
  if (typeof next !== "string") throw new ApiError(502, "invalidPagination");
  const original = new URL(origin + "/v1/" + path),
    u = safeURL(new URL(next, original), original);
  if (
    u.searchParams.get("section_id") !== original.searchParams.get("section_id")
  )
    throw new ApiError(502, "invalidPagination");
  return u.pathname.slice(4) + u.search;
}
