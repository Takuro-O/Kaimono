/* オフライン用 Service Worker
   アプリ本体は、ネットがつながれば最新版を（3秒まで待って）表示し、つながらなければキャッシュから即表示する。
   同期の通信（WebSocket）や他サイトへの通信には一切関与しない。 */
const V = 'kaimono-v3';
const FILES = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];

/* GitHub Pages は各ファイルを10分間キャッシュさせるので、古いキャッシュを経由しないよう必ず取り直す／確かめる */
self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin !== self.location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(V);
    const hit = await c.match(r, { ignoreSearch: true });
    const net = fetch(r, { cache: 'no-cache' }).then(res => { if (res && res.ok) c.put(r, res.clone()); return res; }).catch(() => null);
    if (!hit) return (await net) || (await c.match('./index.html')) || Response.error();
    // キャッシュがあっても、3秒以内に最新が取れればそれを返す（修正を早く届けるため）
    const fresh = await Promise.race([net, new Promise(res => setTimeout(() => res(null), 3000))]);
    if (!fresh) e.waitUntil(net);
    return fresh && fresh.ok ? fresh : hit;
  })());
});
