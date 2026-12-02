// 在线调试台的验收：不是「HTTP 200」，而是「页面真的起来了、能同步、断网还能重开」。
// 跑法：node tools/shot-pages-demo.mjs（需要本机 Edge；站点由 .github/workflows/pages.yml 发布）
import { chromium } from 'playwright'

const URL = 'https://xyykmkefke.github.io/local-sync/app/'
const OUT = 'docs/img/pages-demo.png'
const OFFLINE_OUT = 'docs/img/pages-demo-offline.png'

const browser = await chromium.launch({ channel: 'msedge' })
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })

await page.goto(URL, { waitUntil: 'networkidle' })
await page.waitForFunction(() => !!window.__app, null, { timeout: 20000 })

// 服务端注册是异步的：等 ready，再等 controller（SW 里有 clients.claim，所以不用再刷一次）
await page.evaluate(() => navigator.serviceWorker.ready)
await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 20000 })

const panelText = () => page.evaluate(() =>
  document.querySelector('sync-status')?.shadowRoot?.querySelector('.card')?.innerText?.replace(/\s+/g, ' ').trim() ?? null)

const boot = await page.evaluate(() => ({
  engine: document.querySelector('#engineTag')?.textContent?.trim(),
  hasApp: !!window.__app,
  sw: !!navigator.serviceWorker.controller,
  cacheNames: caches.keys ? [] : null,
}))
boot.panel = await panelText()
boot.caches = await page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith('ls-')))

// 本地存储后端跑一次真实同步：加一条 → syncOnce → 面板应显示已同步
const sync = await page.evaluate(async () => {
  const app = window.__app
  app.add('online demo')
  const r = await app.syncOnce()
  return { status: r?.status ?? null, changed: r?.changed ?? null, bytes: r?.bytes ?? null }
})
sync.panel = await panelText()

await page.screenshot({ path: OUT, fullPage: true })

// 断网重载：Service Worker 缓存过外壳，应该仍然能开
await ctx.setOffline(true)
let offline = { ok: false, error: null }
try {
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 25000 })
  await page.waitForFunction(() => !!window.__app, null, { timeout: 25000 })
  offline.ok = true
} catch (e) { offline.error = String(e).split('\n')[0].slice(0, 160) }
offline.panel = offline.ok ? await panelText() : null
await page.screenshot({ path: OFFLINE_OUT, fullPage: false })
await ctx.setOffline(false)

const verdict = {
  url: URL,
  boot,
  sync,
  offline,
  pageErrors: errors.slice(0, 5),
  screenshot: OUT,
  offlineScreenshot: OFFLINE_OUT,
  ok: !!boot.hasApp && boot.sw && sync.status === 'synced' && /已同步/.test(sync.panel ?? '') && offline.ok && errors.length === 0,
}
console.log(JSON.stringify(verdict, null, 2))
await browser.close()
process.exit(verdict.ok ? 0 : 1)
