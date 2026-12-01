// 演示页：用内存后端 + 最简适配器跑真实同步路径，把产生的 status 交给 <sync-status> 渲染。
// 适配器故意不用 Loro（浏览器里要额外引 browser 构建），但 createSync / lease / snapshotStore 都是真身。
import { defineSyncStatus, SyncStatusElement } from '../src/ui/sync-status.js'
import { createSync } from '../src/createSync.js'
import { createLease } from '../src/lease.js'
import { createFakeBackend } from '../src/backends/fake.js'
import { getOrCreatePeerId, PEER_ID_KEY } from '../src/deviceId.js'

defineSyncStatus()

// 真实走 localStorage：同一浏览器两个标签页会拿到同一个 peerId，刷新也不变
const ME = getOrCreatePeerId()
const peer = (n) => (ME.peerId + n) % 0xffffffff || 1
window.__deviceId = { ...ME, key: PEER_ID_KEY }

const fastSleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 6)))

/** 最简「文档适配器」：一个字符串映射，快照 = UTF-8 JSON 字节 */
function createMapAdapter(peerId) {
  const values = new Map()
  return {
    peerId,
    set: (k, v) => values.set(k, v),
    get: (k) => values.get(k),
    size: () => values.size,
    snapshot: () => new TextEncoder().encode(JSON.stringify({ peerId, values: [...values] })),
    apply: (bytes) => {
      const parsed = JSON.parse(new TextDecoder().decode(bytes))
      // 同 peerId 在两处产生操作，正是真实 Loro 会拒绝的情形（见 test/peerId.test.mjs）
      if (parsed.peerId === peerId) {
        const e = new Error(`Every op id should be unique. 同 peerId ${peerId} 在两处产生操作`)
        e.code = 'PEER_ID_CONFLICT'
        throw e
      }
      for (const [k, v] of parsed.values) values.set(k, v)
    },
    state: () => Object.fromEntries(values),
  }
}

const mk = ({ backend, owner, peerId, chunkChars = 300_000 }) =>
  createSync({ adapter: createMapAdapter(peerId), backend, owner, confirmMs: 5, sleep: fastSleep, chunkChars })

const jsonSafe = (status) => ({
  ...status,
  lastError: status.lastError ? { code: status.lastError.code ?? null, message: String(status.lastError.message ?? status.lastError) } : null,
})

const fill = (adapter, n, tag) => {
  for (let i = 0; i < n; i++) adapter.set(`${tag}-${i}`, { title: `${tag} 条目 ${i}` })
}

// ── 情景 ────────────────────────────────────────────────────────────
async function scFresh() {
  const backend = createFakeBackend()
  const a = mk({ backend, owner: '设备 A', peerId: peer(0) })
  return { title: '首次加载 · 还没同步', status: jsonSafe(a.status) }
}

async function scSynced() {
  const backend = createFakeBackend()
  const a = mk({ backend, owner: '设备 A', peerId: peer(0) })
  fill(a.adapter, 3, '本地')
  await a.syncOnce()
  return { title: '只推本地改动', status: jsonSafe(a.status) }
}

async function scMerged() {
  const backend = createFakeBackend()
  const b = mk({ backend, owner: '设备 B', peerId: peer(1) })
  fill(b.adapter, 2, 'B')
  await b.syncOnce() // B 先推两条
  const a = mk({ backend, owner: '设备 A', peerId: peer(0) })
  fill(a.adapter, 2, 'A')
  await a.syncOnce() // A 带着自己的两条，同时收到 B 的两条
  return { title: '双设备合并 · 两边都有改动', status: jsonSafe(a.status), state: a.adapter.state() }
}

async function scBusy() {
  const backend = createFakeBackend()
  const seed = mk({ backend, owner: '设备 B', peerId: peer(1) })
  fill(seed.adapter, 2, 'B')
  await seed.syncOnce()
  const holder = createLease({ backend, owner: '设备 B', confirmMs: 5, sleep: fastSleep })
  await holder.acquire() // B 拿着租约不放
  const a = mk({ backend, owner: '设备 A', peerId: peer(0) })
  fill(a.adapter, 1, 'A')
  await a.syncOnce() // → busy
  return { title: '另一台设备正在写', status: jsonSafe(a.status) }
}

async function scPeerConflict() {
  const backend = createFakeBackend()
  const b = mk({ backend, owner: '设备 B', peerId: peer(0) })
  fill(b.adapter, 2, 'B')
  await b.syncOnce()
  const a = mk({ backend, owner: '设备 A', peerId: peer(0) }) // 故意同一个 peerId
  fill(a.adapter, 1, 'A')
  await a.syncOnce() // → apply 时撞 op id
  return { title: 'peerId 撞车 · 真错误码', status: jsonSafe(a.status) }
}

async function scChunked() {
  const backend = createFakeBackend()
  const a = mk({ backend, owner: '设备 A', peerId: peer(0), chunkChars: 300 })
  fill(a.adapter, 30, '条目')
  await a.syncOnce()
  const files = Object.keys(backend.snapshot())
  return { title: '大快照 · 分片 + manifest', status: jsonSafe(a.status), files }
}

const SCENARIOS = { fresh: scFresh, synced: scSynced, merged: scMerged, busy: scBusy, peerconflict: scPeerConflict, chunked: scChunked }

// ── 实时面板 ─────────────────────────────────────────────────────────
const liveEl = document.getElementById('live')
const liveBackend = createFakeBackend()
const liveSync = mk({ backend: liveBackend, owner: '设备 A', peerId: peer(0) })
liveEl.bind(liveSync, { intervalMs: 600 })

document.getElementById('act-local').onclick = () => fill(liveSync.adapter, 1, '手写' + Math.floor(Math.random() * 1e4))
document.getElementById('act-sync').onclick = () => liveSync.syncOnce()
document.getElementById('act-busy').onclick = async () => {
  const l = createLease({ backend: liveBackend, owner: '设备 B', confirmMs: 5, sleep: fastSleep })
  await l.acquire()
  await liveSync.syncOnce()
}

// ── 画廊：每个情景一张卡，状态由库真实产生 ───────────────────────────
const gallery = document.getElementById('gallery')

async function renderGallery() {
  for (const [id, fn] of Object.entries(SCENARIOS)) {
    const res = await fn()
    const slot = document.createElement('div')
    slot.className = 'slot'
    slot.dataset.scenario = id
    slot.innerHTML = `<sync-status heading="${res.title}"></sync-status>`
    gallery.appendChild(slot)
    slot.querySelector('sync-status').status = res.status
    slot.dataset.mode = res.status.mode || ''
    window.__scenarios = { ...(window.__scenarios || {}), [id]: res }
  }
  window.__galleryReady = true
}

window.demo = {
  run: async (id) => {
    const res = await SCENARIOS[id]()
    window.__scenarios = { ...(window.__scenarios || {}), [id]: res }
    return res
  },
  renderCard: (id, host = document.body) => {
    const res = window.__scenarios?.[id]
    if (!res) throw new Error('先 run(' + id + ')')
    const el = document.createElement('sync-status')
    el.setAttribute('heading', res.title)
    el.id = 'card'
    el.status = res.status
    host.appendChild(el)
    return true
  },
  el: () => SyncStatusElement,
}

renderGallery()

