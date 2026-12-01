// 单独测「浏览器能不能 fetch 那个 raw 地址」，排除后端逻辑干扰
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, '.probe-gist-big.json'), 'utf8'))

const http = await import('node:http')
const server = http.createServer((req, resp) => {
  resp.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  resp.end('<html><body>probe</body></html>')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/`
const b2 = await chromium.launch({ channel: 'msedge', headless: true })
const p = await b2.newPage()
p.on('console', (m) => console.log('console:', m.type(), m.text().slice(0, 200)))
p.on('pageerror', (e) => console.log('pageerror:', e.message.slice(0, 200)))
await p.goto(url)
const out = await p.evaluate(async (rawUrl) => {
  const t0 = performance.now()
  try {
    const res = await fetch(rawUrl, { signal: AbortSignal.timeout(30_000) })
    const text = await res.text()
    return { ok: res.ok, status: res.status, chars: text.length, ms: Math.round(performance.now() - t0) }
  } catch (e) {
    return { error: String(e), ms: Math.round(performance.now() - t0) }
  }
}, fixture.rawUrl)
console.log('直接 fetch raw:', JSON.stringify(out))
await b2.close()
server.close()
