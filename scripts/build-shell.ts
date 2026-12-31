import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';

export function createWorker(version: string, assets: readonly string[]): string {
  if (!/^[a-f0-9]{6,64}$/.test(version) || assets.some(p=>!/^\/(?:[A-Za-z0-9_./-]*)$/.test(p)||p.includes('..'))) throw new Error('Invalid shell manifest');
  return `const CACHE = 'bh-shell-${version}';
const ASSETS = ${JSON.stringify(assets)};
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS)));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('bh-shell-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search || !ASSETS.includes(url.pathname)) return;
  const path = request.mode === 'navigate' && url.pathname === '/' ? '/index.html' : url.pathname;
  event.respondWith(caches.open(CACHE).then(cache => cache.match(path)).then(result => result || fetch(request)));
});
`;
}

async function emit() {
  const root = new URL('../apps/web/dist/', import.meta.url);
  const files = ['index.html','manifest.webmanifest','icon-192.png','icon-512.png','pdf-notices.txt',
    ...(await readdir(new URL('assets/',root))).filter(x=>/\.(?:js|css|ttf)$/.test(x)).map(x=>'assets/'+x)].sort();
  const hash = createHash('sha256');
  for (const name of files) { hash.update(name);hash.update(await readFile(new URL(name,root))); }
  const version = hash.digest('hex').slice(0,20);
  await writeFile(new URL('sw.js',root),createWorker(version,['/',...files.map(x=>'/'+x)]));
  console.log('Offline shell:',version,files.length,'static files');
}
if (import.meta.main) await emit();
