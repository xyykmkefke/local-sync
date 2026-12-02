// 调试台验收：两个标签页改同一份文档 → 本地即时合并 → 走同步引擎落盘 → 刷新能拉回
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
const report = { steps: [], errors: [] }
const { chromium } = await import('playwright')
const { server, port } = await serve()
const url = `http://127.0.0.1:${port}/app/index.html?engine=loro` // 这份验收跑 Loro 路径，显式钉住（默认已是 Yjs）

let browser
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 860 }, deviceScaleFactor: 2 })
  const p1 = await ctx.newPage()
  const p2 = await ctx.newPage()
  for (const [name, p] of [['tab1', p1], ['tab2', p2]]) {
    p.on('pageerror', (e) => report.errors.push(`${name}: ${String(e).slice(0, 200)}`))
    p.on('console', (m) => { if (m.type() === 'error') report.errors.push(`${name}: ${m.text().slice(0, 200)}`) })
  }

  await p1.goto(url, { waitUntil: 'load' })
  await p2.goto(url, { waitUntil: 'load' })
  await p1.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
  await p2.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
  await p1.waitForTimeout(600)

  report.steps.push({ step: '两标签页 peerId 不同（必须）', tab1: await p1.evaluate(() => window.__app.peerId), tab2: await p2.evaluate(() => window.__app.peerId), differ: (await p1.evaluate(() => window.__app.peerId)) !== (await p2.evaluate(() => window.__app.peerId)) })
  await p1.waitForFunction(() => window.__app.peers().length >= 2, null, { timeout: 5000 })
  await p2.waitForFunction(() => window.__app.peers().length >= 2, null, { timeout: 5000 })
  const leaders = { tab1: await p1.evaluate(() => window.__app.leader()), tab2: await p2.evaluate(() => window.__app.leader()) }
  report.steps.push({ step: '谁是队长（必须唯一）', ...leaders, exactlyOne: leaders.tab1 !== leaders.tab2 })

  await p1.evaluate(() => { window.__app.add('tab1 的第一条'); window.__app.add('tab1 的第二条') })
  await p2.waitForFunction(() => window.__app.items().length >= 2, null, { timeout: 5000 })
  report.steps.push({ step: 'tab1 写两条 → tab2 通过 BroadcastChannel 收到', tab2items: await p2.evaluate(() => window.__app.items()) })

  await p2.evaluate(() => window.__app.add('tab2 的一条'))
  await p1.waitForFunction(() => window.__app.items().length >= 3, null, { timeout: 5000 })
  report.steps.push({ step: 'tab2 写一条 → tab1 收到（双向收敛）', tab1items: await p1.evaluate(() => window.__app.items()) })

  const r1 = await p1.evaluate(() => window.__app.syncOnce())
  report.steps.push({ step: 'tab1 同步到「云」', result: r1.status, bytes: r1.bytes, changed: r1.changed })
  await p1.waitForTimeout(700)
  report.steps.push({
    step: '两标签页各自看到的同伴',
    tab1: await p1.evaluate(() => window.__app.peers()),
    tab2: await p2.evaluate(() => window.__app.peers()),
  })

  await p1.screenshot({ path: path.join(OUT, 'console-tab1.png'), fullPage: false })
  await p2.screenshot({ path: path.join(OUT, 'console-tab2.png'), fullPage: false })

  // PWA 外壳：manifest / 图标 / wasm / SW 都要真能取到
  report.steps.push({
    step: 'PWA 资源可获取',
    manifest: await p1.evaluate(() => fetch('./manifest.webmanifest').then((r) => r.status)),
    icon: await p1.evaluate(() => fetch('./icons/icon-512.png').then((r) => r.status)),
    wasm: await p1.evaluate(() => fetch('./vendor/loro-web/loro_wasm_bg.wasm').then((r) => r.status)),
    sw: await p1.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => (r ? r.active?.state ?? r.installing?.state ?? 'registered' : 'none'))),
  })
  await p1.setViewportSize({ width: 430, height: 900 })
  await p1.waitForTimeout(200)
  report.steps.push({ step: '窄屏横向溢出', overflowX: await p1.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) })
  await p1.screenshot({ path: path.join(OUT, 'console-mobile.png'), fullPage: false })
  await p1.setViewportSize({ width: 1180, height: 860 })

  // 刷新 tab1：文档是内存里的，靠同步从「云」拉回来
  await p1.reload({ waitUntil: 'load' })
  await p1.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
  const beforeSync = await p1.evaluate(() => window.__app.items())
  await p1.evaluate(() => window.__app.syncOnce())
  await p1.waitForTimeout(400)
  const afterSync = await p1.evaluate(() => window.__app.items())
  report.steps.push({ step: '刷新后从云端恢复', beforeSync, afterSync, recovered: afterSync.length === 3 })

  await p1.screenshot({ path: path.join(OUT, 'console-after-reload.png'), fullPage: false })

  // 断网：靠 SW 打开页面，本地后端照常可写；回网后自动补一次同步
  await ctx.setOffline(true)
  await p1.reload({ waitUntil: 'load' })
  const offlineLoaded = await p1
    .waitForFunction(() => window.__app?.ready === true, null, { timeout: 15000 })
    .then(() => true)
    .catch(() => false)
  await p1.evaluate(() => window.__app.add('断网时写下的一条'))
  const offlineSync = await p1.evaluate(() => window.__app.rawSync())
  report.steps.push({
    step: '断网仍能打开（SW 缓存生效）',
    pageLoadedOffline: offlineLoaded,
    netTagVisible: await p1.evaluate(() => !document.getElementById('net').hidden),
    localItems: await p1.evaluate(() => window.__app.items()),
    localBackendSync: { status: offlineSync.status, code: offlineSync.error?.code ?? null },
  })
  await p1.screenshot({ path: path.join(OUT, 'console-offline.png'), fullPage: false })

  await ctx.setOffline(false)
  await p1.waitForTimeout(1500) // 等 online 事件触发的补同步
  const afterOnline = await p1.evaluate(() => window.__app.items())
  report.steps.push({
    step: '回网自动补同步',
    netTagHidden: await p1.evaluate(() => document.getElementById('net').hidden),
    lastResult: await p1.evaluate(() => window.__app.status().last?.result ?? null),
    itemsAfter: afterOnline,
    keptOfflineItem: afterOnline.includes('断网时写下的一条'),
  })
  const status = await p1.evaluate(() => window.__app.status())
  report.steps.push({ step: '面板状态', status })
} finally {
  if (browser) await browser.close()
  server.close()
}

console.log(JSON.stringify(report, null, 2))
