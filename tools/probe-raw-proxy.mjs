// 继续二分：绕过系统代理 / 关 HTTP2，看是不是环境网络路径的问题
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, '.probe-gist-big.json'), 'utf8'))

const server = http.createServer((req, resp) => {
  resp.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  resp.end('<html><body>probe</body></html>')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}/`

async function run(label, launchOpts) {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, ...launchOpts })
  const page = await browser.newPage()
  await page.goto(base)
  const out = await page.evaluate(async (u) => {
    const t0 = performance.now()
    try {
      const res = await fetch(u, { signal: AbortSignal.timeout(25_000) })
      const text = await res.text()
      return { ok: res.ok, status: res.status, chars: text.length, ms: Math.round(performance.now() - t0), proto: res.headers.get('via') }
    } catch (e) {
      return { error: String(e).slice(0, 90), ms: Math.round(performance.now() - t0) }
    }
  }, fixture.rawUrl)
  console.log(label, JSON.stringify(out))
  await browser.close()
}

await run('默认', {})
await run('--no-proxy-server', { args: ['--no-proxy-server'] })
await run('--disable-http2', { args: ['--disable-http2'] })
await run('两个都关', { args: ['--no-proxy-server', '--disable-http2'] })
server.close()
