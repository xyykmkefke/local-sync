// 浏览器 M0 驱动：起静态服务 + Edge（不额外下 chromium）+ 两个标签页跑通道测试。
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
}

function serve() {
  return new Promise((res) => {
    const server = http.createServer((req, resp) => {
      const uri = decodeURIComponent(req.url.split('?')[0])
      // loro 的 browser 构建用无扩展名 import（"./loro_wasm"），静态托管需补扩展名
      let file = path.join(ROOT, uri)
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.js')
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

const rows = []
const say = (k, v) => { rows.push({ k, v }); console.log(String(k).padEnd(30), typeof v === 'object' ? JSON.stringify(v) : v) }

const { chromium } = await import('playwright')
const { server, port } = await serve()
const base = `http://127.0.0.1:${port}/probe/browser/index.html`

let browser
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const ctx = await browser.newContext()
  const p1 = await ctx.newPage()
  const consoleErrors = []
  p1.on('pageerror', (e) => consoleErrors.push(String(e)))
  p1.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()) })

  await p1.goto(base, { waitUntil: 'load' })
  await p1.waitForFunction(() => !!window.probe, null, { timeout: 20000 })

  say('wasm 加载', await p1.evaluate(() => window.probe.wasmLoad()))
  say('IndexedDB 500 条', await p1.evaluate(() => window.probe.idbRoundtrip(500)))
  say('IndexedDB 2000 条', await p1.evaluate(() => window.probe.idbRoundtrip(2000)))

  // 双标签页
  const p2 = await ctx.newPage()
  p2.on('pageerror', (e) => consoleErrors.push('tab2: ' + String(e)))
  await p2.goto(base, { waitUntil: 'load' })
  await p2.waitForFunction(() => !!window.probe, null, { timeout: 20000 })

  const CH = 'local-sync-probe-' + Date.now()
  say('tab1 开通道', await p1.evaluate((n) => window.probe.openChannel(n), CH))
  say('tab2 开通道', await p2.evaluate((n) => window.probe.openChannel(n), CH))

  say('tab1 写 a', await p1.evaluate(() => window.probe.addItem('a')))
  await p2.waitForFunction(() => window.probe.count() > 0, null, { timeout: 5000 }).catch(() => {})
  say('tab2 收到后条目数', await p2.evaluate(() => window.probe.count()))
  say('tab2 keys', await p2.evaluate(() => window.probe.keys()))

  say('tab2 写 b', await p2.evaluate(() => window.probe.addItem('b')))
  await p1.waitForFunction(() => window.probe.keys().includes('b'), null, { timeout: 5000 }).catch(() => {})
  say('tab1 keys', await p1.evaluate(() => window.probe.keys()))
  say('双向收敛一致', JSON.stringify(await p1.evaluate(() => window.probe.keys())) === JSON.stringify(await p2.evaluate(() => window.probe.keys())))

  // 离线：断网后本地还能写，恢复后补同步
  await ctx.setOffline(true)
  say('断网后 tab1 本地写入', await p1.evaluate(() => window.probe.addItem('offline-1')))
  say('断网后 tab1 条目数', await p1.evaluate(() => window.probe.count()))
  await ctx.setOffline(false)

  say('页面错误数', consoleErrors.length)
  if (consoleErrors.length) say('页面错误样例', consoleErrors.slice(0, 3))

  // 汇总明细
  const detail = await p1.evaluate(() => window.__results)
  say('tab1 事件明细条数', detail.length)
} catch (e) {
  say('驱动失败', String(e).slice(0, 300))
} finally {
  if (browser) await browser.close()
  server.close()
}

fs.writeFileSync(path.join(ROOT, 'probe', 'output', 'browser-m0.json'), JSON.stringify(rows, null, 2))

