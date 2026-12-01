// 逐个检查 SW 预缓存清单里哪些 URL 取不到（addAll 只要一个 404 就整体失败，而且很难看出是哪个）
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

// 从 sw.js 里把 SHELL 数组抠出来（避免两份清单漂移）
const sw = fs.readFileSync(path.join(ROOT, 'app/sw.js'), 'utf8')
const shell = [...sw.matchAll(/'(\.[^']*)'/g)].map((m) => m[1]).filter((p) => p.startsWith('./') || p.startsWith('../'))
const base = `http://127.0.0.1:${port}/app/sw.js`
const bad = []
for (const p of shell) {
  const u = new URL(p, base).toString()
  const res = await fetch(u)
  if (!res.ok) bad.push(`${res.status} ${u}`)
}
console.log('清单条目:', shell.length)
console.log('取不到的:', bad.length ? bad : '无')
server.close()
