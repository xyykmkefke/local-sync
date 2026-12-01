// 真实 Gist 冒烟：验证「租约 + 快照往返 + 读回校验」在真网络上成立。
// 用法：TOKEN=$(gh auth token) GIST_ID=<id> node tools/gist-smoke.mjs
import { createLoroAdapter, randomPeerId } from '../src/doc/loro.js'
import { createGistBackend } from '../src/backends/gist.js'
import { createSync } from '../src/createSync.js'

const token = process.env.GITHUB_TOKEN
const gistId = process.env.GIST_ID
if (!token || !gistId) {
  console.error('需要 GITHUB_TOKEN 与 GIST_ID（TOKEN 可用 gh auth token 取）')
  process.exit(2)
}

const backend = createGistBackend({ gistId, token })
const owner = 'smoke-' + Math.random().toString(36).slice(2, 8)
const adapter = createLoroAdapter(randomPeerId()) // 每次冒烟当一台新设备，避免复用 peerId 撞 op id
const sync = createSync({ adapter, backend, owner, confirmMs: 400 })

adapter.doc.getMap('ledger').set('smoke-' + Date.now(), { note: '真实 Gist 冒烟' })
adapter.doc.commit()

const t0 = Date.now()
const result = await sync.syncOnce()
console.log('同步结果', { status: result.status, changed: result.changed, bytes: result.bytes })
console.log('耗时 ms', Date.now() - t0)

const remote = await backend.read('sync.loro.b64')
console.log('远端快照', remote ? { sha: remote.sha.slice(0, 12), bytes: remote.content.length, revision: remote.revision?.slice(0, 7) } : null)

// 冷启动反证：另一个空设备能靠这份远端快照重建
const fresh = createLoroAdapter(randomPeerId())
fresh.apply(Buffer.from(remote.content, 'base64'))
console.log('新设备从远端重建条目数', fresh.size())

const lease = await backend.read('lease.json')
console.log('租约状态', lease ? JSON.parse(lease.content) : null)
console.log('历史版本数', (await backend.history(10)).length)

