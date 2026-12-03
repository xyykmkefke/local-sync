// 浏览器最小示例的验收：不是「打开不报错」，而是「加两条 → 真同步 → 刷新后还在」。
// 跑法：node tools/shot-example-browser.mjs（需要本机 Edge）
import { spawn } from 'node:child_process'
import { chromium } from 'playwright'

const PORT = 5199
const URL = `http://127.0.0.1:${PORT}/examples/browser/index.html`
const OUT = 'docs/img/example-browser.png'

const server = spawn(process.execPath, ['tools/serve-demo.mjs', '/examples/browser/index.html'], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
})
const stopServer = () => { try { server.kill() } catch { /* 已经退了 */ } }
process.on('exit', stopServer)

async function waitForServer(timeoutMs = 15000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(URL)
      if (r.ok) return
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error('示例服务没起来')
}
await waitForServer()

const browser = await chromium.launch({ channel: 'msedge' })
const ctx = await browser.newContext({ viewport: { width: 900, height: 720 } })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })

await page.goto(URL, { waitUntil: 'networkidle' })
await page.waitForFunction(() => !!window.__example, null, { timeout: 20000 })

const added = await page.evaluate(async () => {
  const ex = window.__example
  const a = await ex.add('示例条目 A：先写本地再同步')
  const b = await ex.add('示例条目 B：刷新后仍在')
  return { a: a?.status ?? null, b: b?.status ?? null }
})

const afterAdd = await page.evaluate(() => ({
  rows: document.querySelectorAll('#list li').length,
  status: document.getElementById('status').textContent,
}))
await page.screenshot({ path: OUT, fullPage: true })

// 刷新：本地内存文档没了，但「云」（localStorage）里有快照 → 首次拉取应该把它拿回来
await page.reload({ waitUntil: 'networkidle' })
await page.waitForFunction(() => !!window.__example, null, { timeout: 20000 })
const afterReload = await page.evaluate(async () => {
  await window.__example.runSync('刷新后拉取')
  return {
    rows: document.querySelectorAll('#list li').length,
    status: document.getElementById('status').textContent,
    texts: [...document.querySelectorAll('#list li span:first-child')].map((n) => n.textContent),
  }
})
await page.screenshot({ path: `${OUT.replace('.png', '-after-reload.png')}`, fullPage: true })

const verdict = {
  added,
  afterAdd,
  afterReload,
  pageErrors: errors,
  ok: added.a === 'synced' && added.b === 'synced' && afterAdd.rows === 2 &&
    afterReload.rows === 2 && afterReload.texts.length === 2 && errors.length === 0,
}
console.log(JSON.stringify(verdict, null, 2))

await browser.close()
stopServer()
process.exit(verdict.ok ? 0 : 1)
