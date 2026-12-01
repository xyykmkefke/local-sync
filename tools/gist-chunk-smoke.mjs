// 真实 Gist 分片冒烟：① 小阈值强制多分片 → 第二台设备重建 → 再写一遍触发旧分片清理
// ② 制造一个 >0.9MB 的旧单文件，验证「截断 → 走 raw_url 拿全量」这条 G8 路径
import { createHash } from 'node:crypto'
import { createGistBackend } from '../src/backends/gist.js'
import { createSnapshotStore, MANIFEST_FILE, SINGLE_FILE } from '../src/snapshotStore.js'
import { createLoroAdapter } from '../src/doc/loro.js'
import { createSync } from '../src/createSync.js'
import { bytesToBase64, base64ToBytes } from '../src/base64.js'

const token = process.env.GITHUB_TOKEN
const gistId = process.env.GIST_ID
if (!token || !gistId) throw new Error('需要 $env:GITHUB_TOKEN 与 $env:GIST_ID')

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const fastSleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 8)))
const t0 = Date.now()
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)

// ── 第一案：强制分片 ────────────────────────────────────────────────
const backend = createGistBackend({ gistId, token })
const CHUNK = 50_000

// 干净起点：清掉探针历史遗留的快照/manifest/分片（保留 lease.json）
async function wipe() {
  const all = await backend.list()
  const doomed = all.filter((n) => n.startsWith('sync'))
  if (doomed.length) await backend.remove(doomed)
  log('清理历史残留：', doomed.join(', ') || '(无)')
}
await wipe()

async function pushLedger(adapter, n, tag) {
  const map = adapter.doc.getMap('ledger')
  for (let i = 0; i < n; i++) map.set(`${tag}-${i}`, { title: `${tag} 记录 ${i}`, amount: i })
  adapter.doc.commit()
}

const a = createSync({
  adapter: createLoroAdapter(11),
  backend,
  owner: 'smoke-a',
  confirmMs: 5,
  sleep: fastSleep,
  chunkChars: CHUNK,
})
await pushLedger(a.adapter, 2000, 'a')
const r1 = await a.syncOnce()
log('A 同步：', r1.status, r1.mode, `${r1.bytes}B`, `${a.status.requests} req`)
if (r1.mode !== 'chunked') throw new Error('预期分片模式')

const files1 = Object.keys(backend.snapshot ? {} : {})
const listing = await backend.list()
const parts1 = listing.filter((f) => f.includes('.part-'))
log('分片数：', parts1.length, '文件：', listing.join(', '))

// 第二台设备：完全独立的后端缓存与 peerId
const backend2 = createGistBackend({ gistId, token })
const b = createSync({
  adapter: createLoroAdapter(12),
  backend: backend2,
  owner: 'smoke-b',
  confirmMs: 5,
  sleep: fastSleep,
  chunkChars: CHUNK,
})
const r2 = await b.syncOnce()
log('B 同步：', r2.status, r2.mode, 'changed=' + r2.changed)
if (b.adapter.size() !== 2000) throw new Error(`B 重建条数 ${b.adapter.size()} != 2000`)
const same = JSON.stringify(b.adapter.state()) === JSON.stringify(a.adapter.state())
log('B 与 A 状态一致：', same)
if (!same) throw new Error('分片重建后状态不一致')

// 再写一遍（B 改一条）→ A 的旧分片应被清理，只剩一版
b.adapter.doc.getMap('ledger').set('from-b', { title: 'b 追加' })
b.adapter.doc.commit()
const r3 = await b.syncOnce()
const listing2 = await backend2.list()
const parts2 = listing2.filter((f) => f.includes('.part-'))
log('B 改后同步：', r3.status, r3.mode, `分片 ${parts2.length} 个`, '文件：', listing2.join(', '))
if (parts2.some((p) => parts1.includes(p))) throw new Error('旧分片没被清理')

// A 侧再拉一次，确认 from-b 到手
const r4 = await a.syncOnce()
log('A 再拉：', r4.status, 'changed=' + r4.changed, 'from-b=' + !!a.adapter.doc.getMap('ledger').get('from-b'))
if (!a.adapter.doc.getMap('ledger').get('from-b')) throw new Error('B 的改动没同步到 A')

// ── 第二案：>0.9MB 旧单文件 → 必须走 raw ────────────────────────────
// 先把分片与 manifest 清掉，否则 read() 会优先走 manifest，测不到单文件的截断路径
const all2 = await backend.list()
await backend.remove(all2.filter((n) => n !== 'lease.json'))
log('第二案起点：', (await backend.list()).join(', ') || '(空)')

// 刚好越过截断线（~1MB bytes）的单文件，用来验 raw fallback
const big = Buffer.from(Array.from({ length: 795_000 }, (_, i) => (i * 37 + 11) % 256))
const bigB64 = bytesToBase64(big)
log('构造旧单文件：', `${bigB64.length} 字符 base64`, '(> 921,600 必然被截断)')

const res = await fetch(`https://api.github.com/gists/${gistId}`, {
  method: 'PATCH',
  headers: {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'x-github-api-version': '2022-11-28',
    'content-type': 'application/json',
  },
  body: JSON.stringify({ files: { [SINGLE_FILE]: { content: bigB64 } } }),
})
if (!res.ok) throw new Error(`写入大文件失败 ${res.status}`)
const echo = (await res.json()).files?.[SINGLE_FILE]
log('回显：truncated =', echo?.truncated, ' size =', echo?.size, ' content 长度 =', echo?.content?.length)

const backend3 = createGistBackend({ gistId, token })
const stores3 = createSnapshotStore({ backend: backend3, chunkChars: CHUNK })
let case2
const tRead = Date.now()
try {
  const read3 = await stores3.read()
  const rawSeconds = Number(((Date.now() - tRead) / 1000).toFixed(1))
  const sameBytes = Buffer.compare(read3.bytes, big) === 0
  log('raw 读取：', read3.mode, `raw 次数=${backend3.stats.raw}`, `耗时 ${rawSeconds}s`, '字节一致=', sameBytes)
  case2 = { truncated: true, rawOk: sameBytes && read3.sha === sha256(big), rawFetches: backend3.stats.raw, rawSeconds, mode: read3.mode }
} catch (e) {
  // raw 失败是已知风险（大文件走 raw 会被对端掐断），记录而不是中断
  log('raw 读取失败：', e.code ?? '', String(e.message).slice(0, 120))
  case2 = { truncated: true, rawOk: false, rawFetches: backend3.stats.raw, code: e.code ?? null, message: String(e.message).slice(0, 160) }
}

// 清理：即使 raw 读不动，也必须能把大文件删掉（M2 修过的自愈路径）
const before = await backend3.list()
await backend3.remove([SINGLE_FILE, MANIFEST_FILE, ...parts2])
const after = await backend3.list()
log('清理完成，剩余文件：', after.join(', ') || '(空)')
case2.removable = !after.includes(SINGLE_FILE) && before.includes(SINGLE_FILE)

console.log(
  JSON.stringify(
    {
      case1: { mode: r1.mode, chunks: parts1.length, requests: a.status.requests, reconverged: same },
      case2,
      totalRequests: backend.stats.requests + backend2.stats.requests + backend3.stats.requests,
      seconds: Number(((Date.now() - t0) / 1000).toFixed(1)),
    },
    null,
    2,
  ),
)
