// 面板验收：后端能力位必须出现在面板上——「这个后端有没有 CAS」不能让用户去翻文档。
// 默认调试台用的是浏览器本地存储后端（无 CAS），所以这里能直接拍到「无 CAS」那一句；
// 有 CAS 的文案由单测（syncStatusView）把着，避免为了这张截图去建真仓库。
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
const url = `http://127.0.0.1:${port}/app/index.html`

let browser
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 860 }, deviceScaleFactor: 2 })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => report.errors.push(String(e).slice(0, 200)))
  page.on('console', (m) => { if (m.type() === 'error') report.errors.push(m.text().slice(0, 200)) })

  await page.goto(url, { waitUntil: 'load' })
  await page.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
  await page.evaluate(() => window.__app.add('后端能力位验收：一条记录，用来触发同步'))
  await page.evaluate(() => window.__app.syncOnce())
  await page.waitForTimeout(400)

  const status = await page.evaluate(() => window.__app.status())
  // 面板是 shadow DOM：body.innerText 读不到，必须进 shadowRoot
  const panel = await page.evaluate(() => {
    const el = document.querySelector('sync-status')
    const root = el?.shadowRoot
    return {
      backend: root?.querySelector('.meta [data-key="backend"]')?.innerText ?? null,
      meta: root?.querySelector('.meta')?.innerText ?? null,
      hint: root?.querySelector('.hint')?.innerText ?? null,
    }
  })

  report.steps.push({ step: 'status 里的能力位', backend: status.backend, hasCas: status.hasCas, mode: status.mode })
  report.steps.push({ step: '面板上的后端文案', ...panel })

  await page.screenshot({ path: path.join(OUT, 'console-backend-cas.png'), fullPage: false })
} finally {
  if (browser) await browser.close()
  server.close()
}

const cap = report.steps[0]
const ui = report.steps[1]
const backendLine = ui?.backend ?? ''
report.verdict = {
  statusHasCapability: cap?.backend === 'localStorage' && cap?.hasCas === false,
  panelShowsBackend: backendLine.includes('浏览器本地存储'),
  panelWarnsNoCas: /无 CAS/.test(backendLine) && /租约/.test(backendLine),
  noPageErrors: report.errors.length === 0,
  ok:
    cap?.backend === 'localStorage' &&
    cap?.hasCas === false &&
    backendLine.includes('浏览器本地存储') &&
    /无 CAS/.test(backendLine) &&
    /租约/.test(backendLine) &&
    report.errors.length === 0,
}

console.log(JSON.stringify(report, null, 2))
if (!report.verdict.ok) process.exitCode = 1
