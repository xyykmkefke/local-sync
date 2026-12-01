// 最小 Service Worker：缓存应用外壳（含 wasm 与库里用到的模块），断网也能打开。
const VERSION = 'ls-console-v1'
const SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './loroAdapter.js',
  './localBackend.js',
  './manifest.webmanifest',
  './vendor/loro/index.js',
  './vendor/loro/loro_wasm.js',
  './vendor/loro/loro_wasm_bg.js',
  './vendor/loro/loro_wasm_bg.wasm',
  '../src/createSync.js',
  '../src/lease.js',
  '../src/snapshotStore.js',
  '../src/fingerprint.js',
  '../src/base64.js',
  '../src/tabs.js',
  '../src/deviceId.js',
  '../src/doc/loro.js',
  '../src/ui/sync-status.js',
  '../src/ui/syncStatusView.js',
  '../src/backends/gist.js',
  '../src/backends/fake.js',
]
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()))
})
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  )
})
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== location.origin) return
  if (url.pathname.startsWith('/api/')) return // 别缓存 GitHub API
  e.respondWith(
    caches.match(e.request).then((hit) => {
      const net = fetch(e.request)
        .then((res) => {
          if (res.ok && res.type === 'basic') caches.open(VERSION).then((c) => c.put(e.request, res.clone()))
          return res
        })
        .catch(() => hit)
      return hit || net
    }),
  )
})
