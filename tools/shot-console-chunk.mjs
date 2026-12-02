// P2 验收：浏览器侧走真正的分片模式（chunkChars=20000），两个上下文互相读回。
// 目的不是「分片能跑」（Node 侧早验过），而是「浏览器里 PATCH 多个文件 + manifest 提交点也能收敛」。
import fs from 'node:fs'
import crypto from 'node:crypto'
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
const base = `http://127.0.0.1:${port}/app/index.html?engine=loro&auto=0&chunk=20000`

const token = process.env.GITHUB_TOKEN
if (!token) { console.error('需要 GITHUB_TOKEN'); process.exit(1) }
const API = 'https://api.github.com'
async function gh(path, init = {}) {
  const res = await fetch(API + path, { ...init, headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers || {}) } })
  const text = await res.text()
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} -> ${res.status} ${text.slice(0, 160)}`)
  return text ? JSON.parse(text) : null
}

const MARK = 'CHUNK-END-7c1'
function randomText(n) {
  let s = ''
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  while (s.length < n) {
    const bytes = crypto.randomBytes(1024)
    for (const b of bytes) { s += alphabet[b & 63]; if (s.length >= n) break }
  }
  return s
}
const BIG = randomText(60_000) + MARK

const report = { steps: [], errors: [] }
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-http2'] })
let gist = null
try {
  gist = await gh('/gists', { method: 'POST', body: JSON.stringify({ description: 'local-sync chunk test (auto-delete)', public: false, files: { 'README.md': { content: 'chunk test\n' } } }) })
  report.steps.push({ step: '临时 gist', id: gist.id })

  // 设备 A：写一条 6 万字符的记录，强制走分片
  const ctxA = await browser.newContext()
  const a = await ctxA.newPage()
  a.on('pageerror', (e) => report.errors.push('A pageerror: ' + e.message))
  a.on('console', (m) => { if (m.type() === 'error') report.errors.push('A console: ' + m.text().slice(0, 200)) })
  await a.goto(base, { waitUntil: 'load' })
  await a.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
  await a.click('#useGist')
  await a.fill('#token', token)
  await a.fill('#gistId', gist.id)
  await a.click('#saveGist')
  await a.waitForTimeout(200)
  await a.evaluate((text) => window.__app.add(text), BIG)
  const rA = await a.evaluate(() => window.__app.syncOnce())
  const stA = await a.evaluate(() => window.__app.status())
  report.steps.push({ step: '设备 A 首次同步（分片）', result: rA.status, mode: rA.mode ?? stA.mode, bytes: rA.bytes ?? null, errorCode: rA.error?.code ?? null })
  await a.screenshot({ path: path.join(ROOT, 'docs/img/console-gist-chunked.png') })

  // gist 上的文件：应有 manifest + 至少两个 part
  const view = await gh(`/gists/${gist.id}`)
  const names = Object.keys(view.files)
  report.steps.push({ step: 'gist 上的文件', names, revisions: view.history.length, parts: names.filter((n) => /part-\d{3}\.b64$/.test(n)).length })

  // 设备 B：独立上下文只读，验证分片能被另一台设备拼回来
  const ctxB = await browser.newContext()
  const b = await ctxB.newPage()
  b.on('pageerror', (e) => report.errors.push('B pageerror: ' + e.message))
  await b.goto(base, { waitUntil: 'load' })
  await b.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
  await b.click('#useGist')
  await b.fill('#token', token)
  await b.fill('#gistId', gist.id)
  await b.click('#saveGist')
  await b.waitForTimeout(400)
  const readB = await b.evaluate(() => window.__app.readRemote())
  const bigB = (readB?.items ?? []).find((t) => typeof t === 'string' && t.includes(MARK))
  report.steps.push({
    step: '设备 B 读回分片',
    mode: readB?.mode ?? null,
    items: (readB?.items ?? []).length,
    bigLength: bigB ? bigB.length : null,
    endsWithMark: bigB ? bigB.endsWith(MARK) : false,
    expectLength: 60_000 + MARK.length,
  })

  report.ok = stA.mode === 'chunked' && report.steps[2].parts >= 2 && !!bigB && bigB.endsWith(MARK)
} finally {
  await browser.close()
  server.close()
  if (gist) {
    await gh(`/gists/${gist.id}`, { method: 'DELETE' }).then(() => report.steps.push({ step: '临时 gist 已删除', id: gist.id })).catch((e) => report.steps.push({ step: '临时 gist 删除失败', error: String(e).slice(0, 120) }))
  }
  console.log(JSON.stringify(report, null, 2))
}
