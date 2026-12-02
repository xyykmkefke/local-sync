// Yjs 引擎验收：同一条调试台链路，?engine=yjs 走纯 JS 路径。
// 要证明三件事：① 全程没碰 4.2MB wasm ② 双标签 + 本地「云」照样收敛 ③ 断网也能打开、能写（不依赖 wasm 缓存）
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'docs', 'img')
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
}

function serve() {
  return new Promise((res) => {
    const server = http.createServer((req, resp) => {
      const uri = decodeURIComponent(req.url.split('?')[0])
      let file = path.join(ROOT, uri)
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html')
      if (!fs.existsSync(file) && fs.existsSync(file + '.js')) file += '.js'
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        resp.writeHead(404).end('not found')
        return
      }
      resp.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' })
      fs.createReadStream(file).pipe(resp)
    })
    server.listen(0, '127.0.0.1', () => res({ server, port: server.address().port }))
  })
}

fs.mkdirSync(OUT, { recursive: true })
const report = { steps: [], errors: [], wasmRequests: [] }
const { chromium } = await import('playwright')
const { server, port } = await serve()
const url = `http://127.0.0.1:${port}/app/index.html?engine=yjs&auto=0`

let browser
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 860 }, deviceScaleFactor: 2 })
  const p1 = await ctx.newPage()
  const p2 = await ctx.newPage()
  for (const [name, p] of [['tab1', p1], ['tab2', p2]]) {
    p.on('pageerror', (e) => report.errors.push(`${name}: ${String(e).slice(0, 200)}`))
    p.on('console', (m) => { if (m.type() === 'error') report.errors.push(`${name}: ${m.text().slice(0, 200)}`) })
    p.on('request', (r) => { if (r.url().includes('loro_wasm_bg.wasm')) report.wasmRequests.push(`${name}: ${r.url()}`) })
  }

  await p1.goto(url, { waitUntil: 'load' })
  await p1.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
  await p2.goto(url, { waitUntil: 'load' })
  await p2.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
  await p1.waitForTimeout(600)
  // 先把 SW 装好并接管页面，否则「断网重开」时外壳还没缓存，测出来的失败是测试时序问题
  await p1.evaluate(() => navigator.serviceWorker.ready.then(() => true)).catch(() => false)
  await p1.waitForFunction(() => navigator.serviceWorker.getRegistration().then((r) => !!r?.active), null, { timeout: 15000 }).catch(() => {})
  await p1.reload({ waitUntil: 'load' })
  await p1.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
  await p1.waitForTimeout(300)

  report.steps.push({
    step: '引擎确实是 yjs',
    engine: await p1.evaluate(() => window.__app.engine),
    needsWasm: await p1.evaluate(() => window.__app.engineNeedsWasm),
    tag: await p1.evaluate(() => document.getElementById('engineTag').textContent),
    peersDiffer: (await p1.evaluate(() => window.__app.peerId)) !== (await p2.evaluate(() => window.__app.peerId)),
  })

  // 双标签互相广播 + 走同步引擎落盘
  await p1.evaluate(() => { window.__app.add('yjs tab1 第一条'); window.__app.add('yjs tab1 第二条') })
  await p2.waitForFunction(() => window.__app.items().length >= 2, null, { timeout: 5000 })
  await p2.evaluate(() => window.__app.add('yjs tab2 一条'))
  await p1.waitForFunction(() => window.__app.items().length >= 3, null, { timeout: 5000 })
  const leaders = { tab1: await p1.evaluate(() => window.__app.leader()), tab2: await p2.evaluate(() => window.__app.leader()) }
  report.steps.push({ step: '双标签收敛 + 队长唯一', tab1items: await p1.evaluate(() => window.__app.items()), exactlyOne: leaders.tab1 !== leaders.tab2 })

  const r1 = await p1.evaluate(() => window.__app.syncOnce())
  report.steps.push({ step: '同步到本地「云」', status: r1.status, mode: r1.mode, bytes: r1.bytes, changed: r1.changed })

  // 同一份数据在两家引擎下的快照体积（口径：3 条清单记录）
  report.steps.push({
    step: '本地快照体积（Yjs）',
    docKey: await p1.evaluate(() => Object.keys(localStorage).find((k) => k.startsWith('local-sync:doc')) ?? null),
    snapshotChars: await p1.evaluate(() => (localStorage.getItem('local-sync:doc:yjs') ?? '').length),
  })

  await p1.screenshot({ path: path.join(OUT, 'console-yjs.png'), fullPage: false })

  // 刷新恢复 + 断网重开（这一步是重点：没有 wasm，只靠脚本缓存）
  await p1.reload({ waitUntil: 'load' })
  await p1.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
  const afterReload = await p1.evaluate(() => window.__app.items())

  await ctx.setOffline(true)
  await p1.reload({ waitUntil: 'load' })
  const offlineLoaded = await p1
    .waitForFunction(() => window.__app?.ready === true, null, { timeout: 15000 })
    .then(() => true)
    .catch(() => false)
  await p1.evaluate(() => window.__app.add('断网时 Yjs 也写得进去'))
  const offlineItems = await p1.evaluate(() => window.__app.items())
  await p1.screenshot({ path: path.join(OUT, 'console-yjs-offline.png'), fullPage: false })

  await ctx.setOffline(false)
  await p1.waitForTimeout(1200)
  await p1.evaluate(() => window.__app.syncOnce())
  report.steps.push({
    step: '刷新 + 断网重开',
    afterReload,
    offlineLoaded,
    offlineItems,
    swCached: await p1.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r?.active)),
  })

  report.steps.push({
    step: '全程没碰 wasm',
    wasmRequests: report.wasmRequests,
    count: report.wasmRequests.length,
  })
} finally {
  if (browser) await browser.close()
  server.close()
}

console.log(JSON.stringify(report, null, 2))
