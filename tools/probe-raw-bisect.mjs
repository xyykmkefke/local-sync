// 定位「是谁不行」：同一个浏览器，分别拉本机 2.4MB / gist raw 2.4MB / 另一个公网大文件
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, '.probe-gist-big.json'), 'utf8'))
const big = Buffer.alloc(2_400_456, 'a')

const server = http.createServer((req, resp) => {
  if (req.url.startsWith('/big')) {
    resp.writeHead(200, { 'content-type': 'text/plain', 'content-length': String(big.length) })
    return resp.end(big)
  }
  resp.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  resp.end('<html><body>probe</body></html>')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage()
await page.goto(base + '/')
console.log('userAgent:', (await page.evaluate(() => navigator.userAgent)).slice(0, 100))

async function probe(label, url, extra = {}) {
  const out = await page.evaluate(
    async ([u, e]) => {
      const t0 = performance.now()
      try {
        const res = await fetch(u, { signal: AbortSignal.timeout(25_000), cache: 'no-store', ...e })
        const text = await res.text()
        return { ok: res.ok, status: res.status, chars: text.length, ms: Math.round(performance.now() - t0), enc: res.headers.get('content-encoding') }
      } catch (e) {
        return { error: String(e).slice(0, 100), ms: Math.round(performance.now() - t0) }
      }
    },
    [url, extra],
  )
  console.log(label, JSON.stringify(out))
}

await probe('本机 2.4MB', base + '/big')
await probe('gist raw 2.4MB', fixture.rawUrl)
await probe('gist raw 加 credentials:omit', fixture.rawUrl, { credentials: 'omit' })
await probe('gist raw 加 Accept-Encoding identity', fixture.rawUrl, { headers: { 'accept-encoding': 'identity' } })
await browser.close()
server.close()
