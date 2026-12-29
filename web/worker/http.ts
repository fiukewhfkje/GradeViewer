import { ApiError } from "./provider";
import type { PortalBinding } from "./portal-browser";
import type { EmailEnv } from "./email";
export interface Env extends EmailEnv {
  MASTER_VAULT_SECRET: string;
  OWNER_EMAIL: string;
  OWNER_PASSWORD?: string;
  OWNER_PASSWORD_RESET?: string;
  ADMIN_ENABLED?: string;
  ALLOWED_ORIGIN?: string;
  MAX_USERS?: string;
  MAX_CONCURRENT_BROWSERS?: string;
  MONTHLY_BROWSER_LIMIT_MINUTES?: string;
  BROWSER?: PortalBinding;
  DIRECTORY: DurableObjectNamespace;
  USER_VAULT: DurableObjectNamespace;
  ASSETS: { fetch(request: Request): Promise<Response> };
}
export function directory(env: Env) {
  return env.DIRECTORY.get(env.DIRECTORY.idFromName("directory"));
}
export function userVault(env: Env, id: string) {
  return env.USER_VAULT.get(env.USER_VAULT.idFromName("user:" + id));
}
export async function internal<T>(
  env: Env,
  path: string,
  data: unknown,
): Promise<T> {
  const response = await directory(env).fetch(
    new Request("https://directory.internal/internal/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }),
  );
  if (!response.ok)
    throw new ApiError(
      response.status,
      (await response.json<{ error: string }>()).error,
    );
  return response.json<T>();
}
export function failure(error: unknown) {
  const e =
    error instanceof ApiError ? error : new ApiError(500, "requestFailed");
  return json(
    { error: e.code, retryAfter: e.retryAfter },
    e.status,
    e.retryAfter ? { "Retry-After": String(e.retryAfter) } : {},
  );
}
export const cookieName = (secure: boolean) =>
  (secure ? "__Host-" : "") + "gradeviewer-hosted";
export const json = (
  value: unknown,
  status = 200,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify(value), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
export function ensure(value: unknown): asserts value {
  if (!value) throw new ApiError(400, "invalidRequest");
}
export async function readBody(
  request: Request,
  maxBytes = 8192,
): Promise<Record<string, unknown>> {
  if (!request.headers.get("Content-Type")?.startsWith("application/json"))
    throw new ApiError(400, "invalidRequest");
  if (Number(request.headers.get("Content-Length")) > maxBytes)
    throw new ApiError(413, "requestTooLarge");
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400, "invalidRequest");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const text = await Promise.race([
      (async () => {
        const decoder = new TextDecoder();
        let s = "",
          size = 0;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return s + decoder.decode();
          size += value.byteLength;
          if (size > maxBytes) throw new ApiError(413, "requestTooLarge");
          s += decoder.decode(value, { stream: true });
        }
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new ApiError(400, "invalidRequest")),
          10000,
        );
      }),
    ]);
    const v = JSON.parse(text);
    ensure(v && typeof v === "object" && !Array.isArray(v));
    return v;
  } catch (error) {
    void reader.cancel().catch(() => {});
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "invalidRequest");
  } finally {
    clearTimeout(timer);
  }
}
