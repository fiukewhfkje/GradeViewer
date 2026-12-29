import personal, { type Env } from "../web/worker/index";
export { CredentialVault } from "../web/worker/index";

interface Bridge extends Env {
  HOSTED: Fetcher;
  PRIMARY_ORIGIN: string;
  HOSTED_ORIGIN: string;
}

export default {
  async fetch(request: Request, env: Bridge) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    if (
      url.origin !== env.PRIMARY_ORIGIN ||
      (request.method !== "GET" && origin !== url.origin) ||
      (url.pathname.startsWith("/api/") &&
        request.headers.get("Sec-Fetch-Site") === "cross-site" &&
        request.headers.get("Sec-Fetch-Mode") !== "navigate")
    )
      return new Response("Forbidden", { status: 403 });
    if (
      url.pathname === "/api/personal-backup" ||
      url.pathname === "/api/personal-backup.js"
    ) {
      if (request.method !== "GET") return new Response(null, { status: 405 });
      const script = url.pathname.endsWith(".js");
      const file = await env.ASSETS.fetch(
        new Request(url.origin + (script ? "/backup.js" : "/backup.html")),
      );
      const response = new Response(file.body, file);
      response.headers.set("Cache-Control", "no-store");
      response.headers.set("X-Content-Type-Options", "nosniff");
      response.headers.set("Referrer-Policy", "no-referrer");
      response.headers.set(
        "Content-Security-Policy",
        "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      );
      return response;
    }
    if (
      url.pathname === "/api/personal/login" ||
      url.pathname === "/api/personal/export"
    ) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      url.pathname = url.pathname.endsWith("/login")
        ? "/api/login"
        : "/api/migration/export";
      return personal.fetch(new Request(url, request), env);
    }
    const target = new URL(env.HOSTED_ORIGIN);
    target.pathname = url.pathname;
    target.search = url.search;
    const upstream = new Request(target, request);
    if (origin === url.origin) upstream.headers.set("Origin", target.origin);
    const session = request.headers
      .get("Cookie")
      ?.split(";")
      .map((x) => x.trim())
      .find((x) => x.startsWith("__Host-gradeviewer-hosted="));
    upstream.headers.delete("Cookie");
    if (session) upstream.headers.set("Cookie", session);
    return env.HOSTED.fetch(upstream);
  },
};
