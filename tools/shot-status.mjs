// 截图驱动：起静态服务 + Edge，把 demo/status.html 的每张状态卡截成 PNG，顺手做溢出检查与控制台报错收集。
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
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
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
const report = []
const { chromium } = await import('playwright')
const { server, port } = await serve()
const url = `http://127.0.0.1:${port}/demo/status.html`

let browser
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const ctx = await browser.newContext({ viewport: { width: 760, height: 900 }, deviceScaleFactor: 2 })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })

  await page.goto(url, { waitUntil: 'load' })
  await page.waitForFunction(() => window.__galleryReady === true, null, { timeout: 20000 })

  const ids = await page.evaluate(() => [...document.querySelectorAll('.slot')].map((s) => s.dataset.scenario))
  for (const id of ids) {
    const el = page.locator(`.slot[data-scenario="${id}"] sync-status`)
    await el.scrollIntoViewIfNeeded()
    const box = await el.boundingBox()
    const overflow = await el.evaluate((node) => {
      const card = node.shadowRoot.querySelector('.card')
      return { sw: card.scrollWidth, cw: card.clientWidth, sh: card.scrollHeight, ch: card.clientHeight }
    })
    await el.screenshot({ path: path.join(OUT, `status-${id}.png`) })
    report.push({ id, width: Math.round(box.width), height: Math.round(box.height), overflowX: overflow.sw > overflow.cw + 1 })
  }

  // 实时面板：点按钮产生真实状态变化后再截
  await page.click('#act-busy')
  await page.waitForTimeout(900)
  const live = page.locator('#live')
  await live.screenshot({ path: path.join(OUT, 'status-busy-live.png') })

  await page.locator('#live').screenshot({ path: path.join(OUT, 'status-live-panel.png') })
  await page.locator('#gallery').screenshot({ path: path.join(OUT, 'status-gallery.png') })

  const scenarios = await page.evaluate(() => {
    const out = {}
    for (const [k, v] of Object.entries(window.__scenarios || {})) {
      out[k] = { mode: v.status.mode, local: v.status.localChanges, remote: v.status.remoteChanges, merges: v.status.merges, phase: v.status.phase, err: v.status.lastError?.code ?? null, files: v.files ?? null }
    }
    return out
  })

  report.push({ errors, scenarios })

  // 设备 id：同一浏览器刷新前后必须是同一个值（持久化才算成立）
  const before = await page.evaluate(() => ({ id: window.__deviceId, stored: localStorage.getItem(window.__deviceId.key) }))
  await page.reload({ waitUntil: 'load' })
  await page.waitForFunction(() => window.__galleryReady === true, null, { timeout: 20000 })
  const after = await page.evaluate(() => ({ id: window.__deviceId, stored: localStorage.getItem(window.__deviceId.key) }))
  report.push({
    deviceId: {
      before: before.id.peerId,
      after: after.id.peerId,
      persistedAcrossReload: before.id.peerId === after.id.peerId,
      storedKey: after.id.key,
      storedValue: after.stored,
      firstVisitCreated: before.id.created,
    },
  })

  console.log(JSON.stringify(report, null, 2))
} finally {
  if (browser) await browser.close()
  server.close()
}

