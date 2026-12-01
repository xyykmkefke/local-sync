// 探针：合并写之后，一次 PATCH 可能带好几个 300k 字符的分片。请求体多大开始出问题？
// 结论用来定 snapshotStore 的「原子批大小上限」：超过上限就退回两段式，别赌。
const token = process.env.GITHUB_TOKEN
if (!token) throw new Error('需要 $env:GITHUB_TOKEN（gh auth token）')

const API = 'https://api.github.com'
const headers = {
  accept: 'application/vnd.github+json',
  authorization: `Bearer ${token}`,
  'x-github-api-version': '2022-11-28',
  'content-type': 'application/json',
}
const results = []
const t0 = Date.now()
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)

async function call(method, path, body) {
  const payload = body ? JSON.stringify(body) : undefined
  const res = await fetch(API + path, { method, headers, body: payload })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* ignore */ }
  return { status: res.status, ok: res.ok, json, text: text.slice(0, 200), sentBytes: payload ? Buffer.byteLength(payload) : 0 }
}

const created = await call('POST', '/gists', { description: 'big-batch 探针（用完即删）', public: false, files: { 'seed.txt': { content: 'seed' } } })
if (!created.ok) throw new Error(`建 gist 失败 ${created.status} ${created.text}`)
const gistId = created.json.id
log('临时 gist：', created.json.html_url)

// 每片 300,000 字符（与 snapshotStore 默认 chunkChars 一致），内容用可压缩性低的随机字符
function chunk(n) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let s = ''
  for (let i = 0; i < n; i++) s += alphabet[(i * 7919 + n) % 64]
  return s
}
const CHUNK_CHARS = 300_000
const base = chunk(CHUNK_CHARS)

async function caseBatch(count, label) {
  const files = {}
  for (let i = 0; i < count; i++) files[`sync.big.part-${String(i).padStart(3, '0')}.b64`] = { content: base + i }
  const t = Date.now()
  const res = await call('PATCH', `/gists/${gistId}`, { files })
  const ms = Date.now() - t
  const row = {
    label,
    parts: count,
    sentMB: Number((res.sentBytes / 1024 / 1024).toFixed(2)),
    status: res.status,
    message: res.json?.message ?? null,
    ms,
    allPresent: null,
  }
  if (res.ok) {
    const g = await call('GET', `/gists/${gistId}`)
    row.allPresent = Object.keys(files).every((n) => g.json?.files?.[n])
    row.revisions = g.json?.history?.length ?? null
  }
  results.push(row)
  log(label, `→ ${res.status}`, `${row.sentMB}MB`, `${ms}ms`, row.allPresent === null ? '' : `全在=${row.allPresent}`)
  return row
}

await caseBatch(2, '2 片 ≈0.6MB')
await caseBatch(5, '5 片 ≈1.5MB')
await caseBatch(10, '10 片 ≈3MB')

const del = await call('DELETE', `/gists/${gistId}`)
log('删除临时 gist：', del.status)
console.log(JSON.stringify({ cases: results, seconds: Number(((Date.now() - t0) / 1000).toFixed(1)) }, null, 2))
