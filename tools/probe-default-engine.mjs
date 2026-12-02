// 默认引擎的浏览器侧探针：解析顺序只在真浏览器里才能验（localStorage、URL、localStorage 里躺着的旧快照）。
// 四个场景，每个都断言 window.__app.engine 的最终值：
//   ① 全新上下文、不带参数                → yjs（新默认）
//   ② 全新上下文 + ?engine=loro           → loro（显式参数能压过默认）
//   ③ 有旧 Loro 快照（local-sync:doc 非空）→ loro（换默认不能让老用户看到空界面）
//   ④ 有旧快照 + 用户点过「yjs」          → yjs（记住的选择算显式，压过保护逻辑）
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }

const server = http.createServer((req, resp) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const file = path.join(ROOT, decodeURIComponent(url.pathname))
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    resp.writeHead(404); resp.end('not found'); return
  }
  resp.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' })
  fs.createReadStream(file).pipe(resp)
})

await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port
const base = `http://127.0.0.1:${port}/app/index.html`

const { chromium } = await import('playwright')
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const results = []
const errors = []

// 一份合法的 Loro 快照（base64），用来模拟「老用户 localStorage 里躺着 Loro 文档」。
// 用演示台同一个 map 名（items）和同一条记录形状，这样 case ③ 还能顺带断言「文档被恢复出来了」。
async function loroSnapshotB64() {
  const { createLoroAdapter } = await import('../src/doc/loro.js')
  const a = createLoroAdapter(7)
  a.doc.getMap('items').set('old-1', { text: '换默认之前写的一条', at: 1_760_000_000_000 })
  a.commit()
  return Buffer.from(a.snapshot()).toString('base64')
}

async function open({ search = '', seedDoc = null, seedEngine = null }) {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)) })
  if (seedDoc || seedEngine) {
    await page.addInitScript(([doc, engine]) => {
      if (doc) localStorage.setItem('local-sync:doc', doc)
      if (engine) localStorage.setItem('local-sync:engine', engine)
    }, [seedDoc, seedEngine])
  }
  await page.goto(base + search, { waitUntil: 'load' })
  await page.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
  const out = await page.evaluate(() => ({
    engine: window.__app.engine,
    needsWasm: window.__app.engineNeedsWasm,
    tag: document.getElementById('engineTag').textContent,
    items: window.__app.items().length,
  }))
  await ctx.close()
  return out
}

const oldDoc = await loroSnapshotB64()
const cases = [
  ['全新上下文、不带参数 → yjs', { search: '' }, 'yjs'],
  ['全新上下文 + ?engine=loro → loro', { search: '?engine=loro' }, 'loro'],
  ['有旧 Loro 快照 → loro（不把老用户的文档变成空界面）', { seedDoc: oldDoc }, 'loro', 1],
  ['有旧 Loro 快照 + 点过 yjs → yjs（记住的选择算显式）', { seedDoc: oldDoc, seedEngine: 'yjs' }, 'yjs'],
]

for (const [label, opts, want, wantItems] of cases) {
  const got = await open(opts)
  const itemsOk = wantItems === undefined || got.items >= wantItems
  results.push({ case: label, want, got: got.engine, ok: got.engine === want && itemsOk, tag: got.tag, needsWasm: got.needsWasm, items: got.items })
}

await browser.close()
server.close()

const report = { port, results, errors, ok: results.every((r) => r.ok) && errors.length === 0 }
console.log(JSON.stringify(report, null, 2))
if (!report.ok) process.exitCode = 1
