// 最小可跑的 Node CLI 示例：把一份清单同步到本地目录（文件后端，零网络、零 token）。
//
// 用法：
//   node examples/node-cli/index.mjs add "买牛奶"
//   node examples/node-cli/index.mjs list
//   node examples/node-cli/index.mjs done <id>
//   node examples/node-cli/index.mjs sync            # 只同步，看看状态
//
// 换云端只要换后端与 token 来源，createSync / adapter 一行不动：
//   import { createGistBackend } from '../../src/backends/gist.js'
//   const backend = createGistBackend({ gistId, token })
//
// 每次运行都是一个新进程、新 peerId：本地文档是空的，先 syncOnce 把云端拉下来，
// 改完再 syncOnce 推上去——这正是「离线优先」的最小形态。
import os from 'node:os'
import path from 'node:path'
import { createSync } from '../../src/createSync.js'
import { createFileBackend } from '../../src/backends/file.js'
import { createYjsAdapter } from '../../src/doc/yjs.js'

const dir = process.env.LOCAL_SYNC_DIR || path.join(os.homedir(), '.local-sync-example')
const adapter = createYjsAdapter() // 随机 peerId；同进程多标签页才需要自己固定
const backend = createFileBackend({ dir })
const sync = createSync({ adapter, backend, owner: `node-cli-${process.pid}` })
const items = adapter.doc.getMap('items')

const cmd = process.argv[2] ?? 'list'
const rest = process.argv.slice(3)

function render() {
  const rows = [...items.entries()].sort((a, b) => (a[1].at ?? 0) - (b[1].at ?? 0))
  if (!rows.length) return '（空清单）'
  return rows.map(([id, v]) => `${v.done ? '✓' : '•'} ${id}  ${v.text}`).join('\n')
}

async function syncAndReport(label) {
  const r = await sync.syncOnce()
  const s = sync.status
  console.log(`[${label}] ${r.status}${r.reason ? `（${r.reason}）` : ''} · ${s.mode ?? '—'} · ${s.bytes} B · 本地改动 ${s.localChanges} / 远端改动 ${s.remoteChanges}`)
  return r
}

// 先拉一次：远端可能已经有别人（另一台设备）写的东西
await syncAndReport('pull')

if (cmd === 'add') {
  const text = rest.join(' ').trim()
  if (!text) {
    console.error('用法：add "一条内容"')
    process.exit(2)
  }
  const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6)
  items.set(id, { text, done: false, at: Date.now() })
  adapter.commit()
  await syncAndReport('push')
  console.log(`已添加 ${id}`)
} else if (cmd === 'done') {
  const id = rest[0]
  const cur = id ? items.get(id) : null
  if (!cur) {
    console.error(`没有这条：${id ?? '(缺 id)'}`)
    process.exit(2)
  }
  items.set(id, { ...cur, done: true })
  adapter.commit()
  await syncAndReport('push')
  console.log(`已完成 ${id}`)
} else if (cmd === 'sync') {
  // 上面已经同步过一次，这里只是把状态打全
  console.log(`后端 ${sync.status.backend} · hasCas=${sync.status.hasCas} · mutex=${sync.status.mutex}`)
} else if (cmd !== 'list') {
  console.error(`未知命令：${cmd}（可用：add / list / done / sync）`)
  process.exit(2)
}

console.log(render())
