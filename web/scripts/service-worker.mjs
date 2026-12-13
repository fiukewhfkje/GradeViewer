import { readdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { installationInfo } from "./installation.mjs";
const pkg = JSON.parse(await readFile("package.json", "utf8"));
const { automation, channel, checkedAt } = await installationInfo();
await writeFile(
  "dist/installation.json",
  JSON.stringify({ version: pkg.version, automation, channel, checkedAt }),
);
const assets = [
  "/",
  "/manifest.webmanifest",
  "/favicon.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
  ...(await readdir("dist/assets")).map((x) => "/assets/" + x),
];
const version = createHash("sha256");
const html = (await readFile("dist/index.html", "utf8")).replace(
  /<meta name="gradeviewer-build" content="[a-f0-9]+"\s*\/?>/g,
  "",
);
for (const asset of assets)
  version.update(asset === "/" ? html : await readFile("dist" + asset));
const build = version.digest("hex").slice(0, 16);
await writeFile(
  "dist/index.html",
  html.replace(
    "</head>",
    `<meta name="gradeviewer-build" content="${build}"/></head>`,
  ),
);
await writeFile(
  "dist/sw.js",
  `const BUILD='${build}';
const CACHE='gradeviewer-'+BUILD;
const ASSETS=${JSON.stringify(assets)};
const ASSET_SET=new Set(ASSETS);
let cachePromise;
function openAppCache() {
  return (cachePromise ??= caches.open(CACHE).catch(err => {
    cachePromise = undefined;
    throw err;
  }));
}
const clientBuilds = new Map();
async function cleanupCaches(build) {
  const clients = await self.clients.matchAll({type:'window',includeUncontrolled:true});
  const live = new Set(clients.map(client=>client?.id));
  for (const id of clientBuilds.keys()) if (!live.has(id)) clientBuilds.delete(id);
  if (build ? clients.some(client=>clientBuilds.get(client.id)!==BUILD) : clients.length > 1) return;
  const keys = await caches.keys();
  if (self.registration.installing || self.registration.waiting) return;
  await Promise.all(keys.filter(key=>key.startsWith('gradeviewer-')&&key!==CACHE).map(key=>caches.delete(key)));
}
const mediaTypes = {
  js: /javascript/i,
  mjs: /javascript/i,
  css: /text\\/css/i,
  svg: /image\\/svg\\+xml/i,
  png: /image\\/png/i,
  webmanifest: /manifest\\+json|application\\/json/i,
};
async function cacheAssets() {
  const responses = await Promise.all(ASSETS.map(async (path) => {
    const response = await fetch(path, {cache:'reload'});
    const mediaType = mediaTypes[path.split('.').pop()];
    if (!response.ok ||
        (path === '/' && !(await response.clone().text()).includes('<meta name="gradeviewer-build" content="' + BUILD + '"')) ||
        (mediaType && !mediaType.test(response.headers.get('Content-Type') || '')))
      throw new Error('Invalid GradeViewer asset: ' + path);
    return response;
  }));
  const cache = await openAppCache();
  await Promise.all(ASSETS.map((path, index) => cache.put(path, responses[index])));
}
self.addEventListener('install',event=>event.waitUntil(cacheAssets()));
self.addEventListener('message',event=>{
  if(event.data?.type==='ACTIVATE')event.waitUntil(self.skipWaiting());
  if(event.data?.type==='SHELL_INFO')event.ports[0]?.postMessage({build:BUILD});
  if(event.data?.type==='CLEANUP_CACHES' && event.source?.type==='window') {
    const build = event.data.build;
    if (typeof build === 'string' && build) clientBuilds.set(event.source.id, build);
    event.waitUntil(cleanupCaches(build));
  }
});
self.addEventListener('activate',event=>event.waitUntil(cleanupCaches().then(()=>self.clients.claim())));
self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin ||
      url.pathname.startsWith('/api/') ||
      (url.search && request.mode !== 'navigate')) return;
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(openAppCache()
      .then(cache => cache.match(request))
      .then(saved => saved || caches.match(request))
      .then(saved => saved || fetch(request)));
  } else if (request.mode === 'navigate') {
    event.respondWith(openAppCache()
      .then(cache => cache.match('/'))
      .then(saved => saved || fetch(request)));
  } else if (ASSET_SET.has(url.pathname)) {
    event.respondWith(openAppCache()
      .then(cache => cache.match(request))
      .then(saved => saved || fetch(request)));
  }
});\n`,
);
