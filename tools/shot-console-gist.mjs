// 调试台 × 真 Gist：浏览器里走一遍真实网络路径（CORS、token、租约、快照读写）
// 用一个临时 secret gist，跑完即删。需要 $env:GITHUB_TOKEN
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'docs', 'img')
const TOKEN = process.env.GITHUB_TOKEN
if (!TOKEN) {
  console.error('缺 GITHUB_TOKEN（PowerShell: $env:GITHUB_TOKEN = (gh auth token)）')
  process.exit(1)
}
const API = 'https://api.github.com'
const gh = async (url, init = {}) => {
  const res = await fetch(url, {
    ...init,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'local-sync-console-test',
      ...(init.headers || {}),
    },
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${init.method || 'GET'} ${url} → ${res.status} ${text.slice(0, 300)}`)
  return text ? JSON.parse(text) : null
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8', '.wasm': 'application/wasm', '.png': 'image/png' }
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
const gist = await gh(`${API}/gists`, {
  method: 'POST',
  body: JSON.stringify({ description: 'local-sync console 浏览器测试（临时）', public: false, files: { 'README.md': { content: 'temporary' } } }),
})
report.gist = gist.id
const { server, port } = await serve()
let browser
try {
  const { chromium } = await import('playwright')
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const url = `http://127.0.0.1:${port}/app/index.html?engine=loro&auto=0` // 关掉定时自动同步，避免把配额打光

  const rawSync = async (page, label, tries = 4) => {
    for (let i = 0; i < tries; i++) {
      const r = await page.evaluate(() => window.__app.rawSync())
      const code = r.error?.code
      if (r.status !== 'error' || !['RATE_LIMITED', 'GIST_CONFLICT'].includes(code) || i === tries - 1) return r
      report.steps.push({ step: `${label} 第 ${i + 1} 次撞 ${code}，退避 6s`, status: r.status })
      await page.waitForTimeout(6000)
    }
  }

  // 设备 A：一个全新的浏览器上下文（干净的 localStorage，等于另一台电脑）
  const ctxA = await browser.newContext({ viewport: { width: 1180, height: 880 }, deviceScaleFactor: 2 })
  const a = await ctxA.newPage()
  a.on('pageerror', (e) => report.errors.push('A: ' + String(e).slice(0, 200)))
  a.on('console', (m) => { if (m.type() === 'error') report.errors.push('A: ' + m.text().slice(0, 200)) })
  a.on('response', (r) => { if (r.status() >= 400) report.errors.push(`A ${r.status()} ${r.request().method()} ${r.url()}`) })
  await a.goto(url, { waitUntil: 'load' })
  await a.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
  await a.click('#useGist')
  await a.fill('#token', TOKEN)
  await a.fill('#gistId', gist.id)
  await a.click('#saveGist')
  await a.waitForTimeout(300)
  await a.evaluate(() => window.__app.add('浏览器写给 Gist 的第一条'))
  await a.evaluate(() => window.__app.add('第二条（中文 + emoji 🚀）'))
  const rA = await rawSync(a, '设备 A 直连 Gist')
  report.steps.push({ step: '设备 A 直连 Gist 同步', status: rA.status, reason: rA.reason ?? null, bytes: rA.bytes })
  await a.waitForTimeout(500)
  await a.screenshot({ path: path.join(OUT, 'console-gist-a.png') })

  // 设备 B：另一个上下文，只有 token+gist id，没有文档内容 → 应能把 A 的数据拉下来
  const ctxB = await browser.newContext({ viewport: { width: 1180, height: 880 }, deviceScaleFactor: 2 })
  const b = await ctxB.newPage()
  b.on('pageerror', (e) => report.errors.push('B: ' + String(e).slice(0, 200)))
  b.on('console', (m) => { if (m.type() === 'error') report.errors.push('B: ' + m.text().slice(0, 200)) })
  b.on('response', async (r) => {
    if (r.status() >= 400) {
      let body = ''
      try { body = (await r.text()).slice(0, 240) } catch { /* 读不到就算了 */ }
      report.errors.push(`B ${r.status()} ${r.request().method()} ${r.url()} :: ${body}`)
    }
  })
  await b.addInitScript(({ token, gistId }) => localStorage.setItem('local-sync:gist', JSON.stringify({ token, gistId })), { token: TOKEN, gistId: gist.id })
  await b.goto(url, { waitUntil: 'load' })
  await b.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
  await b.click('#useGist')
  await b.click('#saveGist')
  const rB = await rawSync(b, '设备 B 首次拉取')
  report.steps.push({ step: '设备 B 首次拉取', status: rB.status, items: await b.evaluate(() => window.__app.items()) })
  await b.evaluate(() => window.__app.add('设备 B 也加一条'))
  const rB2 = await rawSync(b, '设备 B 推一条')
  report.steps.push({ step: '设备 B 加一条再推', status: rB2.status, reason: rB2.reason ?? null })
  const rA2 = await rawSync(a, '设备 A 回来拉取')
  report.steps.push({ step: '回到设备 A 同步后能看到 B 的条目', status: rA2.status, items: await a.evaluate(() => window.__app.items()) })

  const files = await gh(`${API}/gists/${gist.id}`)
  report.steps.push({ step: 'Gist 上的文件', files: Object.keys(files.files), revisions: files.history.length })
  await a.screenshot({ path: path.join(OUT, 'console-gist-a-after.png') })
  await b.screenshot({ path: path.join(OUT, 'console-gist-b.png') })
} finally {
  if (browser) await browser.close()
  server.close()
  try {
    await gh(`${API}/gists/${gist.id}`, { method: 'DELETE' })
    report.steps.push({ step: '临时 gist 已删除', gistId: gist.id })
  } catch (e) {
    report.errors.push('删除临时 gist 失败：' + e.message)
  }
}

console.log(JSON.stringify(report, null, 2))
