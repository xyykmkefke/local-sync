// P1 验收：浏览器侧能不能把 ≥1MB 被截断的 gist 文件完整读回来（raw_url + CORS）。
// fixture 由 tools/gist-big-fixture.mjs 生成（.probe-gist-big.json 里有 gistId/rawUrl）。
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm', '.png': 'image/png' }
const server = http.createServer((req, resp) => {
  const uri = decodeURIComponent(req.url.split('?')[0])
  let file = path.join(ROOT, uri)
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html')
  if (!fs.existsSync(file) && fs.existsSync(file + '.js')) file += '.js'
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return resp.writeHead(404).end('nope')
  resp.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' })
  fs.createReadStream(file).pipe(resp)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port

const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, '.probe-gist-big.json'), 'utf8'))
const token = process.env.GITHUB_TOKEN
if (!token) {
  console.error('需要 GITHUB_TOKEN')
  process.exit(1)
}

const report = { fixture: { gistId: fixture.gistId, b64Length: fixture.b64Length }, steps: [], errors: [] }
// 这台机器上 Edge 走 HTTP/2 拉这个 CDN 的大响应会挂住（curl 1s 能下完，见 tools/probe-raw-proxy.mjs）。
// 关掉 HTTP/2 才能验「内容是否完整」这件事本身；这是网络路径问题，不是代码问题，结论写进文档。
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-http2'] })
try {
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  page.on('pageerror', (e) => report.errors.push('pageerror: ' + e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') report.errors.push('console: ' + m.text().slice(0, 300))
  })

  // ?auto=0 关掉自动同步，避免一进来就写；chunk 给个巨大的值强制单文件模式（要走 raw 的那条路径）
  await page.goto(`http://127.0.0.1:${port}/app/index.html?engine=loro&auto=0&chunk=999999999`, { waitUntil: 'load' })
  await page.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })

  // 走真实界面路径：切到 Gist 后端，填 token/gistId，点连接
  await page.click('#useGist')
  await page.fill('#token', token)
  await page.fill('#gistId', fixture.gistId)
  await page.click('#saveGist')
  await page.waitForTimeout(300)

  const statsBefore = await page.evaluate(() => window.__app.stats())
  const readAt = Date.now()
  const read = await page.evaluate(() => window.__app.readRemote())
  const statsAfter = await page.evaluate(() => window.__app.stats())
  const status = await page.evaluate(() => window.__app.status())
  const items = read?.items ?? []

  const big = items.find((t) => typeof t === 'string' && t.includes(fixture.mark))
  report.steps.push({
    step: '浏览器读 ≥1MB（被截断）文件（只读，不写租约）',
    mode: read?.mode ?? null,
    bytes: read?.bytes ?? null,
    seconds: Math.round((Date.now() - readAt) / 100) / 10,
    rawCalls: (statsAfter?.raw ?? 0) - (statsBefore?.raw ?? 0),
    items: items.length,
    bigLength: big ? big.length : null,
    bigEndsWithMark: big ? big.endsWith(fixture.mark) : false,
    expectLength: 900_000 + fixture.mark.length,
  })
  report.steps.push({ step: '面板状态', mode: status.mode, bytes: status.bytes, requests: status.requests, lastError: status.lastError })

  await page.screenshot({ path: path.join(ROOT, 'docs/img/console-gist-big.png') })
  report.ok = !!big && big.endsWith(fixture.mark) && report.steps[0].rawCalls > 0
} finally {
  await browser.close()
  server.close()
  console.log(JSON.stringify(report, null, 2))
}
