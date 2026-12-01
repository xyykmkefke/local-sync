// 浏览器侧 M0 探针：只依赖 loro-crdt 的 browser 构建，不经打包器、不连服务器。
import { LoroDoc } from '/node_modules/loro-crdt/browser/index.js'

const results = []
window.__results = results
const rec = (k, v) => { results.push({ k, v }); render(); return v }

function render() {
  const out = document.getElementById('out')
  if (out) out.textContent = results.map((r) => r.k + ' :: ' + JSON.stringify(r.v)).join('\n')
}

// ---------- IndexedDB ----------
const DB = 'local-sync-probe'
function openDb() {
  return new Promise((res, rej) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore('snapshots')
    req.onsuccess = () => res(req.result)
    req.onerror = () => rej(req.error)
  })
}
async function idbPut(key, bytes) {
  const db = await openDb()
  return new Promise((res, rej) => {
    const tx = db.transaction('snapshots', 'readwrite')
    tx.objectStore('snapshots').put(bytes, key)
    tx.oncomplete = () => res(true)
    tx.onerror = () => rej(tx.error)
  })
}
async function idbGet(key) {
  const db = await openDb()
  return new Promise((res, rej) => {
    const tx = db.transaction('snapshots', 'readonly')
    const r = tx.objectStore('snapshots').get(key)
    r.onsuccess = () => res(r.result || null)
    r.onerror = () => rej(r.error)
  })
}

let doc = null
let channel = null

window.probe = {
  /** wasm 能不能在浏览器里起来，起了要多久、要多少字节 */
  async wasmLoad() {
    const t0 = performance.now()
    doc = new LoroDoc()
    doc.setPeerId(11n)
    doc.getMap('ledger').set('k0', { v: 1 })
    doc.commit()
    const ms = Math.round(performance.now() - t0)
    const res = performance.getEntriesByType('resource').filter((e) => e.name.includes('.wasm'))
    const wasmBytes = res.reduce((s, e) => s + (e.encodedBodySize || e.transferSize || 0), 0)
    return rec('wasmLoad', { ms, wasmBytes, wasmFetches: res.length, ramBytes: doc.export({ mode: 'snapshot' }).length })
  },

  /** 快照写入 IndexedDB 再读回，能否原样重建文档 */
  async idbRoundtrip(n) {
    doc = new LoroDoc()
    doc.setPeerId(12n)
    const map = doc.getMap('ledger')
    for (let i = 0; i < n; i++) map.set('item-' + i, { title: '记录 ' + i, amount: i })
    doc.commit()
    const snap = doc.export({ mode: 'snapshot' })
    const t0 = performance.now()
    await idbPut('snap-' + n, new Uint8Array(snap))
    const got = await idbGet('snap-' + n)
    const ms = Math.round(performance.now() - t0)
    if (!got) return rec('idbRoundtrip-' + n, { ok: false, reason: 'read null' })
    const back = new LoroDoc()
    back.import(new Uint8Array(got))
    const count = [...back.getMap('ledger').entries()].length
    return rec('idbRoundtrip-' + n, { ok: true, bytes: snap.length, ms, count, byteEqual: got.byteLength === snap.length })
  },

  /** 双标签页通道：同源 BroadcastChannel，全程不经过服务器 */
  openChannel(name) {
    doc = new LoroDoc()
    doc.setPeerId(BigInt(100 + Math.floor(Math.random() * 800)))
    channel = new BroadcastChannel(name)
    channel.onmessage = (e) => {
      doc.import(new Uint8Array(e.data.bytes))
      rec('inbound', { latencyMs: Date.now() - e.data.at, count: this._count() })
    }
    return rec('channelOpen', { name })
  },

  _count() { return doc ? [...doc.getMap('ledger').entries()].length : -1 },

  addItem(key) {
    doc.getMap('ledger').set(key, { title: key })
    doc.commit()
    const bytes = doc.export({ mode: 'update' })
    channel.postMessage({ bytes: new Uint8Array(bytes), at: Date.now() })
    return rec('addItem', { key, sentBytes: bytes.length, count: this._count() })
  },

  count() { return this._count() },
  keys() { return doc ? [...doc.getMap('ledger').keys()] : [] },
}
