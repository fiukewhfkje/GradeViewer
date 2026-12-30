import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";

for (const [tool, arg] of [
  ["tsc", "--noEmit"],
  ["vite", "build"],
])
  execFileSync("node_modules/.bin/" + tool, [arg], { stdio: "inherit" });

const files = (await readdir("dist", { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile())
  .map((entry) => entry.parentPath.slice(4) + "/" + entry.name)
  .filter(
    (path) =>
      /^\/(assets\/|[^/]+\.(png|svg|webmanifest)$)/.test(path) &&
      !/^\/assets\/AdminPanel-/.test(path),
  )
  .sort();
const html = await readFile("dist/index.html", "utf8");
const hash = createHash("sha256").update(html);
for (const path of files)
  hash.update(path).update(await readFile("dist" + path));
const build = hash.digest("hex").slice(0, 20);
await writeFile(
  "dist/index.html",
  html.replace(
    "</head>",
    `  <meta name="gradeviewer-build" content="${build}"/>\n  </head>`,
  ),
);
await writeFile(
  "dist/sw.js",
  `
const prefix = "gradeviewer-hosted-";
const build = ${JSON.stringify(build)};
const name = prefix + build;
const files = ${JSON.stringify(["/", ...files])};
const versions = new Map();
self.addEventListener("install", event => event.waitUntil((async () => {
  const cache = await caches.open(name);
  await cache.addAll(files.map(path => new Request(path, {cache:"reload"})));
  const html = await (await cache.match("/")).text();
  if (!html.includes('<meta name="gradeviewer-build" content="' + build + '"')) {
    await caches.delete(name);
    throw new Error("GradeViewer build changed during installation");
  }
  await self.skipWaiting();
})()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("message", event => {
  if (event.data?.type !== "CLEANUP_CACHES" || !event.source) return;
  versions.set(event.source.id, event.data.build);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({type:"window", includeUncontrolled:true});
    if (!windows.length || windows.some(client => versions.get(client.id) !== build)) return;
    for (const key of await caches.keys())
      if (key.startsWith("gradeviewer-") && key !== name) await caches.delete(key);
  })());
});
self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate" && ["/","/index.html"].includes(url.pathname)) {
    event.respondWith((async () => {
      if (url.searchParams.get("recover") === "1") {
        const fresh = await fetch(request, {
          cache: "reload", signal: AbortSignal.timeout(8000),
        }).catch(() => undefined);
        if (fresh?.ok) return fresh;
      }
      return (await (await caches.open(name)).match("/")) || fetch(request);
    })());
  } else if (files.includes(url.pathname) || url.pathname.startsWith("/assets/")) {
    event.respondWith((async () => {
      const cached = await (await caches.open(name)).match(url.pathname);
      if (cached) return cached;
      for (const key of await caches.keys()) {
        if (!key.startsWith(prefix) || key === name) continue;
        const prior = await (await caches.open(key)).match(url.pathname);
        if (prior) return prior;
      }
      return fetch(request);
    })());
  }
});
`,
);
