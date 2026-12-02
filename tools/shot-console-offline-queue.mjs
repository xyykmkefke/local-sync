// 离线排队验收：断网后写 3 条 → 队列攒 3 条、一次同步都没发起 → 回网自动按序补齐、队列归零。
// 这是「离线期间排队并按序全推」的硬验收：不只看日志，断言的是 __app.pending() 与远端条目数。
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
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
}

const server = http.createServer((req, resp) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const file = path.join(ROOT, decodeURIComponent(url.pathname))
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    resp.writeHead(404); resp.end('not found'); return
  }
  resp.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' })
  fs.createReadStream(file).pipe(resp)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port
const url = `http://127.0.0.1:${port}/app/index.html` // 不带参数：走默认 Yjs + 自动推送

fs.mkdirSync(OUT, { recursive: true })
const report = { steps: [], errors: [] }

const { chromium } = await import('playwright')
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 880 }, deviceScaleFactor: 2 })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => report.errors.push(String(e).slice(0, 200)))
  page.on('console', (m) => { if (m.type() === 'error') report.errors.push(m.text().slice(0, 200)) })

  await page.goto(url, { waitUntil: 'load' })
  await page.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
  await page.waitForFunction(() => navigator.serviceWorker.getRegistration().then((r) => !!r?.active), null, { timeout: 15000 }).catch(() => {})
  const before = await page.evaluate(() => ({ pending: window.__app.pending(), lastAt: window.__app.status().last?.at ?? null }))
  report.steps.push({ step: '开局队列为空', ...before })

  // ① 断网：写 3 条，队列应该攒 3 条，且不发起同步（last.at 不变）
  await ctx.setOffline(true)
  await page.waitForTimeout(300)
  await page.evaluate(() => {
    window.__app.add('离线第 1 条')
    window.__app.add('离线第 2 条')
    window.__app.add('离线第 3 条')
  })
  await page.waitForTimeout(1200) // 跨过 400ms 去抖 + 本来会触发的推送
  const offline = await page.evaluate(() => ({
    pending: window.__app.pending(),
    queued: window.__app.outboxItems().map((e) => e.kind),
    items: window.__app.items().length,
    lastAt: window.__app.status().last?.at ?? null,
    statusPending: window.__app.status().pending,
    // 面板在 shadow DOM 里：要从 shadowRoot 读，document.querySelectorAll('sync-status *') 永远拿不到
    panelPending: (() => {
      const meta = document.querySelector('sync-status')?.shadowRoot?.querySelector('.meta')
      return (meta?.textContent ?? '').includes('待推 3 条')
    })(),
  }))
  report.steps.push({ step: '断网写 3 条 → 队列 3、未发起同步', ...offline, lastUnchanged: offline.lastAt === before.lastAt })
  await page.screenshot({ path: path.join(OUT, 'console-offline-queue.png'), fullPage: false })

  // ② 回网：自动按序补推，队列归零，远端真有这 3 条
  await ctx.setOffline(false)
  await page.waitForFunction(() => window.__app.pending() === 0, null, { timeout: 20000 })
  await page.waitForTimeout(800)
  const online = await page.evaluate(() => ({
    pending: window.__app.pending(),
    items: window.__app.items().length,
    cloudKeys: Object.keys(localStorage).filter((k) => k.startsWith('local-sync:file:')).length,
    cloudBytes: Object.keys(localStorage)
      .filter((k) => k.startsWith('local-sync:file:'))
      .reduce((n, k) => n + (localStorage.getItem(k) ?? '').length, 0),
    lastStatus: window.__app.status().last?.result ?? null,
    pendingSince: window.__app.status().pendingSince,
    logHasRefill: document.body.textContent.includes('回网补齐：3 条'),
  }))
  report.steps.push({ step: '回网自动补齐 → 队列归零、远端有数据', ...online })
  await page.screenshot({ path: path.join(OUT, 'console-offline-queue-after.png'), fullPage: false })

  // ③ 刷新后队列仍为空（ack 落盘了），文档还在
  await page.reload({ waitUntil: 'load' })
  await page.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
  const reloaded = await page.evaluate(() => ({ pending: window.__app.pending(), items: window.__app.items().length }))
  report.steps.push({ step: '刷新后队列仍为 0、文档还在', ...reloaded })

  report.verdict = {
    offlineQueuedThree: offline.pending === 3 && offline.queued.length === 3,
    offlineDidNotSync: offline.lastAt === before.lastAt,
    panelShowsPending: offline.statusPending === 3,
    onlineDrained: online.pending === 0 && online.logHasRefill,
    cloudHasData: online.cloudKeys > 0 && online.cloudBytes > 0,
    reloadKeepsItems: reloaded.pending === 0 && reloaded.items >= 3,
    ok:
      offline.pending === 3 &&
      offline.queued.length === 3 &&
      offline.lastAt === before.lastAt &&
      offline.statusPending === 3 &&
      online.pending === 0 &&
      online.cloudKeys > 0 &&
      online.cloudBytes > 0 &&
      reloaded.pending === 0 &&
      reloaded.items >= 3 &&
      report.errors.length === 0,
  }
} finally {
  await browser.close()
  server.close()
}

console.log(JSON.stringify(report, null, 2))
if (!report.verdict?.ok) process.exitCode = 1
