// 本地配额验收：localStorage 快满时，快照写不进去必须「看得见」，不能静默——
// 离线优先的 PWA 里，静默失败的后果是「刷新一下，没同步的改动就没了」。
// 步骤：填满 localStorage → 加大记录（快照塞不进）→ 断言 status.localPersist=failed 且面板红字 → 清出空间 → 恢复为 ok。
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
const url = `http://127.0.0.1:${port}/app/index.html?auto=0` // 关自动同步：先把「存不下」的状态看清楚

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

  // ① 把 localStorage 填到差一点满（每条 100 KB，直到 QuotaExceeded 为止）
  const fill = await page.evaluate(() => {
    const chunk = 'f'.repeat(100 * 1024)
    let n = 0
    try {
      for (; n < 200; n++) localStorage.setItem(`fill:${n}`, chunk)
    } catch (e) {
      return { keys: n, bytes: n * chunk.length, error: e?.name ?? String(e) }
    }
    return { keys: n, bytes: n * chunk.length, error: null }
  })
  report.steps.push({ step: '填满 localStorage（100KB/条）', ...fill })

  // ② 加一条 1.2 MB 的随机记录：Yjs 不压缩，快照 ≈1.2MB，base64 后 ≈1.6MB，必然塞不进剩余空间
  const added = await page.evaluate(() => {
    const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    let text = ''
    const parts = []
    for (let i = 0; i < 1_200_000; i++) parts.push(chars[Math.floor(Math.random() * chars.length)])
    text = parts.join('')
    window.__app.addGenerated(text) // 走真实 commitAndShare：入队 + persistDoc
    return { chars: text.length }
  })
  await page.waitForTimeout(1200) // 等 400ms 去抖的 drain：auto=0 时不自动推，队列应留 1 条
  const afterQuota = await page.evaluate(() => ({
    localPersist: window.__app.status().localPersist,
    localPersistBytes: window.__app.status().localPersistBytes,
    pending: window.__app.pending(),
    items: window.__app.items().length,
    snapshotChars: (localStorage.getItem('local-sync:doc:yjs') ?? '').length,
    panelText: document.body.innerText,
  }))
  // 注意：面板在 shadow DOM 里，body.innerText 读不到；要进 shadowRoot 取 .hint
  const panelHint = await page.evaluate(() => {
    const h = document.querySelector('sync-status')?.shadowRoot?.querySelector('.hint')
    return { text: h?.textContent ?? '', hidden: h?.hidden ?? true, tone: h?.className ?? '' }
  })
  const panelWarns = !panelHint.hidden && panelHint.text.includes('写不进 localStorage') && panelHint.text.includes('刷新可能丢')
  report.steps.push({ step: '加大记录 → 快照塞不进', ...afterQuota, panelWarns })
  await page.screenshot({ path: path.join(OUT, 'console-quota.png'), fullPage: false })

  // ③ 清掉填充数据、重新持久化：状态必须回到 ok（提示是「可恢复」的，不是永久红）
  const recover = await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.startsWith('fill:')) localStorage.removeItem(k)
    const r = window.__app.repersist()
    return { ...r, snapshotChars: (localStorage.getItem('local-sync:doc:yjs') ?? '').length, items: window.__app.items().length }
  })
  await page.waitForTimeout(300)
  const afterRecover = await page.evaluate(() => ({
    localPersist: window.__app.status().localPersist,
    panelText: document.body.innerText,
    logHasRecovered: document.body.innerText.includes('本地快照又能存下了'),
  }))
  report.steps.push({ step: '清空间 + 重新持久化', ...recover, after: afterRecover })
  await page.screenshot({ path: path.join(OUT, 'console-quota-after.png'), fullPage: false })

  report.verdict = {
    quotaHit: fill.error === 'QuotaExceededError' && fill.keys > 0,
    persistFailedVisible: afterQuota.localPersist === 'failed' && afterQuota.localPersistBytes > 0,
    panelWarns: panelWarns,
    pendingKept: afterQuota.pending >= 1,
    recovered: recover.localPersist === 'ok' && afterRecover.localPersist === 'ok' && afterRecover.logHasRecovered,
    noErrors: report.errors.length === 0,
    ok:
      fill.error === 'QuotaExceededError' &&
      afterQuota.localPersist === 'failed' &&
      afterQuota.localPersistBytes > 0 &&
      panelWarns &&
      afterQuota.pending >= 1 &&
      recover.localPersist === 'ok' &&
      afterRecover.localPersist === 'ok' &&
      report.errors.length === 0,
  }
} finally {
  await browser.close()
  server.close()
}

console.log(JSON.stringify(report, null, 2))
if (!report.verdict?.ok) process.exitCode = 1
