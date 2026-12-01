// P1 fixture：造一个「确实被 Gist 截断」的大快照 gist，给浏览器侧做只读验证。
// 为什么是只读：写侧已经在 Node 上验过（≥1MB 会被截断、raw_url 能取全量），
// 浏览器侧唯一没验过的是「带着 CORS 能不能把 raw 拉下来」，只读就够。
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import { createLoroAdapter } from '../src/doc/loro.js'
import { bytesToBase64 } from '../src/base64.js'

const API = 'https://api.github.com'
const MARK = 'END-MARK-9f3'

const token = process.env.GITHUB_TOKEN
if (!token) {
  console.error('需要 GITHUB_TOKEN（PowerShell: $env:GITHUB_TOKEN = (gh auth token)）')
  process.exit(1)
}

async function gh(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers || {}) },
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} -> ${res.status} ${text.slice(0, 200)}`)
  return text ? JSON.parse(text) : null
}

// 造内容：一条 90 万字符的**随机**记录 + 明确的尾部标记。
// 必须随机：先试过 'x'.repeat(76 万)，Loro 压缩后快照只有 6.3KB（base64 8.4KB），
// 根本碰不到截断线——这就是「拿重复字符做体积测试」的经典坑。
const PAD = 900_000
function randomText(n) {
  let s = ''
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  while (s.length < n) {
    const bytes = crypto.randomBytes(2048)
    for (const b of bytes) {
      s += alphabet[b & 63]
      if (s.length >= n) break
    }
  }
  return s
}
const adapter = createLoroAdapter(424242)
// 写进 app 真正读的那个 map（`items`），形状也和 app 的条目一致：
// { text, at }。第一版写成 map 'ledger'，浏览器读回来了却「0 条」——教训：fixture 必须贴合消费方。
adapter.doc.getMap('items').set('big', { text: randomText(PAD) + MARK, at: 1_760_000_000_000 })
adapter.doc.commit()
const b64 = bytesToBase64(adapter.snapshot())
console.log('快照字节:', adapter.snapshot().length, '/ base64 字符:', b64.length)

// 先删掉上一次的 fixture，避免临时 gist 越积越多
const prev = await import('node:fs').then((m) => {
  try {
    return JSON.parse(m.readFileSync(new URL('../.probe-gist-big.json', import.meta.url), 'utf8'))
  } catch {
    return null
  }
})
if (prev?.gistId) {
  await gh(`/gists/${prev.gistId}`, { method: 'DELETE' }).catch((e) => console.log('旧 fixture 删除失败（无所谓）:', String(e).slice(0, 80)))
  console.log('已删除旧 fixture:', prev.gistId)
}

const gist = await gh('/gists', {
  method: 'POST',
  body: JSON.stringify({
    description: 'local-sync G8 fixture (auto-delete)',
    public: false,
    files: { 'README.md': { content: 'fixture for ≥1MB raw test\n' }, 'sync.loro.b64': { content: b64 } },
  }),
})
console.log('gist:', gist.id)

// 立刻证明「它真的被截断了」：API 视图里该文件应是 truncated + 只回 921,600 字符
const view = await gh(`/gists/${gist.id}`)
const f = view.files['sync.loro.b64']
console.log('API 视图:', JSON.stringify({ truncated: f.truncated, size: f.size, returnedChars: (f.content ?? '').length }))
console.log('raw_url:', f.raw_url)
console.log('本地方便复核的长度:', b64.length, '尾部标记:', MARK)

// 把 id 与 raw_url 交给下一步（写到临时文件，避免用例里手抄）
const { writeFileSync } = await import('node:fs')
writeFileSync(new URL('../.probe-gist-big.json', import.meta.url), JSON.stringify({ gistId: gist.id, rawUrl: f.raw_url, b64Length: b64.length, mark: MARK }, null, 2))
console.log('已写 .probe-gist-big.json')
if (process.env.KEEP !== '1') console.log('（临时 gist 未删除；浏览器验证完请跑 tools/gist-big-fixture.mjs --delete 或手动删）')
