// 分辨「是 raw 这个地址不行」还是「只有大文件不行」：同时测同一个 gist 的 README.md（几字节）
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, '.probe-gist-big.json'), 'utf8'))
const token = process.env.GITHUB_TOKEN
const api = await fetch(`https://api.github.com/gists/${fixture.gistId}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' } }).then((r) => r.json())
const small = api.files['README.md']?.raw_url
console.log('small raw:', small, '/ big raw chars:', fixture.b64Length)

const server = http.createServer((req, resp) => {
  resp.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  resp.end('<html><body>probe</body></html>')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/`
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage()
await page.goto(url)

async function tryFetch(label, target, opts = {}) {
  const out = await page.evaluate(
    async ([u, o]) => {
      const t0 = performance.now()
      try {
        const res = await fetch(u, { signal: AbortSignal.timeout(20_000), ...o })
        const text = await res.text()
        return { ok: res.ok, status: res.status, chars: text.length, ms: Math.round(performance.now() - t0) }
      } catch (e) {
        return { error: String(e).slice(0, 120), ms: Math.round(performance.now() - t0) }
      }
    },
    [target, opts],
  )
  console.log(label, JSON.stringify(out))
}

await tryFetch('README（小文件）', small)
await tryFetch('大文件（不读 body，只看响应头）', fixture.rawUrl, { method: 'GET' }).catch(() => {})
// 只等响应头、不读 body 的版本（用 abort 读完 header 就停）
const headerOnly = await page.evaluate(async (u) => {
  const t0 = performance.now()
  try {
    const res = await fetch(u, { signal: AbortSignal.timeout(20_000) })
    const info = { status: res.status, len: res.headers.get('content-length'), type: res.headers.get('content-type'), ms: Math.round(performance.now() - t0) }
    await res.body?.cancel()
    return info
  } catch (e) {
    return { error: String(e).slice(0, 120), ms: Math.round(performance.now() - t0) }
  }
}, fixture.rawUrl)
console.log('大文件（只拿头再 cancel）', JSON.stringify(headerOnly))

await browser.close()
server.close()
