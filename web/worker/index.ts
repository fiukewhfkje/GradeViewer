import { normalizeEmail, type HostedUser } from "../shared/contracts";
import { hash } from "./crypto";
import { emailCodeEnabled } from "./email";
import {
  directory,
  userVault,
  internal,
  json,
  failure,
  cookieName,
  type Env,
} from "./http";
import { ApiError } from "./provider";
export { Directory } from "./directory";
export { UserVault } from "./vault";
export type { Env } from "./http";

async function api(request: Request, url: URL, env: Env) {
  if (
    !env.MASTER_VAULT_SECRET ||
    env.MASTER_VAULT_SECRET.length < 24 ||
    !normalizeEmail(env.OWNER_EMAIL)
  )
    throw new ApiError(503, "serverConfigRequired");
  const post = request.method === "POST";
  if (!post && request.method !== "GET")
    throw new ApiError(405, "methodNotAllowed");
  if (
    request.headers.get("Sec-Fetch-Site") === "cross-site" ||
    (post && request.headers.get("Origin") !== url.origin)
  )
    throw new ApiError(403, "originRejected");
  const allowedOrigin = env.ALLOWED_ORIGIN?.trim().replace(/\/+$/, "");
  if (allowedOrigin && url.origin !== allowedOrigin)
    throw new ApiError(403, "originRejected");
  const secure = url.protocol === "https:";
  if (
    !secure &&
    !(
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(url.hostname)
    )
  )
    throw new ApiError(403, "originRejected");
  const name = cookieName(secure) + "=";
  const token = request.headers
    .get("Cookie")
    ?.split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(name))
    ?.slice(name.length);
  const tokenHash = token ? await hash(token) : "";
  const headers = request.headers;
  headers.delete("Cookie");
  headers.delete("Authorization");
  if (url.pathname.startsWith("/api/auth/")) {
    const client = headers.get("CF-Connecting-IP")?.trim().toLowerCase() || "local";
    headers.set("X-GV-Client-IP", await hash(client));
    headers.set("X-GV-Secure", secure ? "1" : "0");
    headers.set("X-GV-Token-Hash", tokenHash);
    return directory(env).fetch(request);
  }
  const session = tokenHash
    ? await internal<
        | {
            authenticated: true;
            user: HostedUser;
            sessionExpires: number;
            vaultSalt: string;
          }
        | { authenticated: false }
      >(env, "session/resolve", { tokenHash })
    : undefined;
  if (!session?.authenticated) {
    const status = {
      authenticated: false,
      connected: false,
      schoologyConnected: false,
      auth: {
        password: true,
        emailCode: emailCodeEnabled(env),
      },
    };
    if (!post && url.pathname === "/api/status") return json(status);
    if (post && url.pathname === "/api/refresh/start") return json({ status });
    throw new ApiError(401, "signInRequired");
  }
  const { user, sessionExpires, vaultSalt } = session;
  headers.set("X-GV-User-Id", user.id);
  headers.set("X-GV-User-Role", user.role);
  if (url.pathname.startsWith("/api/admin/")) {
    if (env.ADMIN_ENABLED !== "1") throw new ApiError(404, "notFound");
    if (user.role !== "owner") throw new ApiError(403, "adminRequired");
    headers.set("X-GV-Token-Hash", tokenHash);
    headers.set("X-GV-Host", url.host);
    return directory(env).fetch(request);
  }
  headers.set("X-GV-User-Email", encodeURIComponent(user.email));
  headers.set("X-GV-User-Features", JSON.stringify(user.features));
  headers.set("X-GV-Session-Expires", String(sessionExpires));
  headers.set("X-GV-Vault-Salt", vaultSalt);
  return userVault(env, user.id).fetch(request);
}
export default {
  async fetch(input: Request, env: Env) {
    const request = new Request(input);
    for (const name of [...request.headers.keys()])
      if (name.toLowerCase().startsWith("x-gv-")) request.headers.delete(name);
    const url = new URL(request.url);
    const hashedAsset = url.pathname.startsWith("/assets/");
    let response: Response;
    try {
      if (url.pathname.startsWith("/api/"))
        response = await api(request, url, env);
      else if (url.pathname.startsWith("/internal/"))
        response = json({ error: "notFound" }, 404);
      else response = await env.ASSETS.fetch(request);
    } catch (e) {
      response = failure(e);
    }
    if (hashedAsset) {
      const assetType = (value: string | null) => {
        const type = value?.split(";")[0].trim().toLowerCase();
        if (!type) return false;
        if (/\.m?js$/i.test(url.pathname))
          return ["text/javascript", "application/javascript"].includes(type);
        if (/\.css$/i.test(url.pathname)) return type === "text/css";
        return /^(?:image\/|font\/|application\/(?:json|wasm|octet-stream)$)/.test(
          type,
        );
      };
      const type = response.headers.get("Content-Type");
      const validAsset =
        response.status === 200
          ? assetType(type)
          : response.status === 304 &&
            (assetType(type) ||
              (!type &&
                (await (async () => {
                  const probe = await env.ASSETS.fetch(
                    new Request(request.url, { method: "HEAD" }),
                  );
                  const ok =
                    probe.status === 200 &&
                    assetType(probe.headers.get("Content-Type"));
                  void probe.body?.cancel().catch(() => {});
                  return ok;
                })())));
      if (!validAsset) {
        void response.body?.cancel().catch(() => {});
        response = new Response("Not found", {
          status: 404,
          headers: {
            "Content-Type": "text/plain",
            "Cache-Control": "no-store",
          },
        });
      }
    }
    const secured = new Response(response.body, response);
    secured.headers.set("X-Content-Type-Options", "nosniff");
    secured.headers.set("Referrer-Policy", "no-referrer");
    secured.headers.set("Cross-Origin-Opener-Policy", "same-origin");
    secured.headers.set("X-Frame-Options", "DENY");
    secured.headers.set(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=()",
    );
    secured.headers.set(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    if (
      url.pathname === "/sw.js" ||
      url.pathname === "/index.html" ||
      url.pathname === "/"
    )
      secured.headers.set("Cache-Control", "no-cache");
    else if (url.pathname.startsWith("/api/"))
      secured.headers.set("Cache-Control", "no-store");
    else if (hashedAsset)
      secured.headers.set(
        "Cache-Control",
        response.status === 200 || response.status === 304
          ? "public, max-age=31536000, immutable"
          : "no-store",
      );
    else secured.headers.set("Cache-Control", "no-cache");
    return secured;
  },
};
