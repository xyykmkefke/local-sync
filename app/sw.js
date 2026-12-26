// 最小 Service Worker：缓存应用外壳（含库里用到的模块），断网也能打开。
// 注意 vendor 里必须是 loro-crdt 的 web 构建（fetch 加载 wasm），不是 browser 构建：
// browser 构建用同步 XHR 取 wasm，Service Worker 拦不到同步请求，断网时页面能开、应用起不来。
// 4.2 MB 的 wasm 不进预缓存：install 会因它变慢、装到一半断网就整份失败（实测踩过）。
// wasm 由 fetch 钩子在首次在线加载时动态缓存；Yjs 路径压根不需要它。
const VERSION = 'ls-console-v11'
const SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './loroAdapter.js',
  './yjsAdapter.js',
  './localBackend.js',
  './manifest.webmanifest',
  './vendor/loro-web/index.js',
  './vendor/loro-web/loro_wasm.js',
  './vendor/loro-web/snippets/loro-wasm-87e0eb8593f66d55/inline0.js',
  './vendor/loro-web/snippets/loro-wasm-87e0eb8593f66d55/inline1.js',
  './vendor/loro-web/snippets/loro-wasm-87e0eb8593f66d55/inline2.js',
  // Yjs 路径（?engine=yjs）：约 448 KB 脚本，没有 wasm，整整齐齐进预缓存。
  // 清单由 tools/vendor-yjs.mjs 生成（改了 vendor 就重跑，否则 --check 会报不一致）。
  './vendor/yjs/yjs.mjs',
  './vendor/yjs/lib0/array.js',
  './vendor/yjs/lib0/binary.js',
  './vendor/yjs/lib0/buffer.js',
  './vendor/yjs/lib0/conditions.js',
  './vendor/yjs/lib0/decoding.js',
  './vendor/yjs/lib0/dom.js',
  './vendor/yjs/lib0/encoding.js',
  './vendor/yjs/lib0/environment.js',
  './vendor/yjs/lib0/error.js',
  './vendor/yjs/lib0/eventloop.js',
  './vendor/yjs/lib0/function.js',
  './vendor/yjs/lib0/iterator.js',
  './vendor/yjs/lib0/json.js',
  './vendor/yjs/lib0/logging.common.js',
  './vendor/yjs/lib0/logging.js',
  './vendor/yjs/lib0/map.js',
  './vendor/yjs/lib0/math.js',
  './vendor/yjs/lib0/metric.js',
  './vendor/yjs/lib0/number.js',
  './vendor/yjs/lib0/object.js',
  './vendor/yjs/lib0/observable.js',
  './vendor/yjs/lib0/pair.js',
  './vendor/yjs/lib0/prng.js',
  './vendor/yjs/lib0/prng/Xoroshiro128plus.js',
  './vendor/yjs/lib0/prng/Xorshift32.js',
  './vendor/yjs/lib0/promise.js',
  './vendor/yjs/lib0/random.js',
  './vendor/yjs/lib0/schema.js',
  './vendor/yjs/lib0/set.js',
  './vendor/yjs/lib0/storage.js',
  './vendor/yjs/lib0/string.js',
  './vendor/yjs/lib0/symbol.js',
  './vendor/yjs/lib0/time.js',
  './vendor/yjs/lib0/trait/equality.js',
  './vendor/yjs/lib0/webcrypto.js',
  './icons/icon-512.png',
  // 4.2 MB 的 loro_wasm_bg.wasm 故意不放进预缓存清单：它会让 install 变慢，
  // 装到一半断网就整份缓存失败（实测踩过：cache 里 0 条、controller 永远 false）。
  // wasm 改由 fetch 钩子在首次在线加载时缓存（Yjs 路径不需要它）。
  '../src/createSync.js',
  '../src/retry.js',
  '../src/lease.js',
  '../src/snapshotStore.js',
  '../src/fingerprint.js',
  '../src/eventLog.js',
  '../src/base64.js',
  '../src/crypto.js',
  '../src/tabs.js',
  '../src/deviceId.js',
  '../src/engineSelect.js',
  '../src/outbox.js',
  '../src/doc/loro.js',
  '../src/ui/sync-status.js',
  '../src/ui/syncStatusView.js',
  '../src/backends/gist.js',
  '../src/backends/repo.js',
  '../src/backends/fake.js',
]
self.addEventListener('install', (e) => {
  e.waitUntil(
    (async () => {
      const c = await caches.open(VERSION)
      // 逐个 add + allSettled：addAll 只要有一个失败就整份回滚（实测：装到一半断网 →
      // cache 里 0 条、controller 永远 false，应用再也打不开）。这里失败也保留已写入的部分。
      const urls = [...SHELL, './vendor/loro-web/loro_wasm_bg.wasm']
      await Promise.allSettled(urls.map((u) => c.add(u)))
      await self.skipWaiting()
    })(),
  )
})
self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))
      await self.clients.claim()
      // 原来这里会在后台补 4.2 MB 的 loro wasm。现在删掉了：
      // ① 装 SW 的前提就是页面已经打开过，而页面打开时 loroAdapter 的 init() 必然取过 wasm，
      //    fetch 钩子那时就把它缓存了 —— 后台补一遍是纯重复下载；
      // ② 选 ?engine=yjs 的人根本不需要 wasm，不该为它付 4.2 MB。
    })(),
  )
})
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== location.origin) return
  if (url.pathname.startsWith('/api/')) return // 别缓存 GitHub API
  e.respondWith(
    (async () => {
      // ignoreSearch 是关键：app 的 URL 常带查询参数（?auto=0、utm 之类），
      // 严格匹配会让整页缓存失效——第一次写这个 SW 时就栽在这里（断网打不开）。
      const hit = await caches.match(e.request, { ignoreSearch: true })
      if (hit) {
        // 命中就直接用，**不做后台回填**。
        // 曾经这里是「stale-while-revalidate」：命中后再 fetch 一次刷新缓存。
        // 实测两个代价：① 断网时每个缓存文件都发起一次注定失败的请求，
        // 重载页面会看到一串 ERR_ABORTED（应用其实没坏，但日志很脏）；
        // ② 4.2 MB 的 wasm 每次打开页面都重新下一遍，缓存等于白做。
        // 更新机制改成「改逻辑就换 VERSION」，activate 时整份换新，更可控。
        return hit
      }
      try {
        const res = await fetch(e.request)
        if (res.ok && res.type === 'basic') caches.open(VERSION).then((c) => c.put(e.request, res.clone()))
        return res
      } catch (err) {
        // 断网 + 缓存没命中：导航请求回落到外壳，至少页面能打开
        if (e.request.mode === 'navigate') {
          const shell = await caches.match('./index.html', { ignoreSearch: true })
          if (shell) return shell
        }
        throw err
      }
    })(),
  )
})
