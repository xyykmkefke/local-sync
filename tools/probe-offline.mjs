// 单独诊断：SW 到底有没有接管、断网时哪些请求失败
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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
const url = `http://127.0.0.1:${port}/app/index.html?auto=0`

const { chromium } = await import('playwright')
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const ctx = await browser.newContext()
const page = await ctx.newPage()
const failed = []
page.on('requestfailed', (r) => failed.push(`${r.url()} :: ${r.failure()?.errorText}`))
page.on('pageerror', (e) => failed.push('pageerror: ' + e.message))

await page.goto(url, { waitUntil: 'load' })
await page.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
// 等 SW 真正装完并接管（第一页不会自动受控，必须再重载一次）
await page.evaluate(() => navigator.serviceWorker.ready)
await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15000 }).catch(() => {})
// 等 4.2 MB 的 wasm 进缓存（activate 里后台补的），否则断网时应用起不来
await page
  .waitForFunction(
    async () => (await caches.match('./vendor/loro-web/loro_wasm_bg.wasm', { ignoreSearch: true })) !== undefined,
    null,
    { timeout: 30000, polling: 500 },
  )
  .catch(() => {})
const swState = await page.evaluate(async () => {
  const reg = await navigator.serviceWorker.getRegistration()
  const keys = await caches.keys()
  const names = []
  for (const k of keys) {
    const c = await caches.open(k)
    names.push([k, (await c.keys()).length])
  }
  return { scope: reg?.scope ?? null, state: reg?.active?.state ?? null, controller: !!navigator.serviceWorker.controller, caches: names }
})
console.log('SW:', JSON.stringify(swState))

await ctx.setOffline(true)
// 关键前提：wasm 必须在缓存里。不在的话断网重开会失败，先断言清楚再重载。
const wasmCached = await page.evaluate(() => caches.match('/app/vendor/loro-web/loro_wasm_bg.wasm', { ignoreSearch: true }).then((r) => !!r))
console.log('wasm 已进缓存:', wasmCached)
console.log('断网后经 SW 取 wasm:', await page.evaluate(() => fetch('./vendor/loro-web/loro_wasm_bg.wasm').then((r) => r.status).catch((e) => 'ERR ' + e.message)))
await page.reload({ waitUntil: 'load' }).catch((e) => console.log('reload err', String(e).slice(0, 120)))
await page.waitForTimeout(1500)
console.log('title offline:', await page.title())
console.log('has __app:', await page.evaluate(() => !!window.__app))
console.log('body text head:', (await page.evaluate(() => document.body?.innerText?.slice(0, 80) ?? '(no body)')).replace(/\n/g, ' / '))
console.log('failed requests:', failed.slice(0, 12))
await browser.close()
server.close()
