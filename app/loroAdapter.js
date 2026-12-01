// 浏览器侧适配器：与 src/doc/loro.js 同一份语义，但吃 app/vendor 里的浏览器构建
// （src 那份 import 'loro-crdt' 会解析到 nodejs 构建，在浏览器里跑不起来）。
import { LoroDoc } from './vendor/loro/index.js'

const U32 = 2 ** 32

export class BrowserLoroAdapter {
  constructor(peerId) {
    const n = Number(peerId)
    if (!Number.isInteger(n) || n <= 0 || n >= U32) throw new Error('peerId 必须是 1..2^32-1 的整数')
    this.peerId = n
    this.doc = new LoroDoc()
    this.doc.setPeerId(BigInt(n))
  }

  apply(bytes) {
    try {
      this.doc.import(bytes)
    } catch (e) {
      const msg = String(e?.message ?? e)
      const err = new Error('应用远端快照失败：' + msg)
      err.code = /peerid|op id should be unique|has been used/i.test(msg) ? 'PEER_ID_CONFLICT' : 'DOC_IMPORT_FAILED'
      throw err
    }
    return this
  }

  snapshot() { return this.doc.export({ mode: 'snapshot' }) }
  version() { return this.doc.oplogVersion() }
  deltaSince(v) { return this.doc.export({ mode: 'update', from: v }) }
  state() { return this.doc.toJSON() }
  items() {
    const map = this.doc.getMap('items')
    return [...map.entries()].map(([id, v]) => ({ id, ...(typeof v?.toJSON === 'function' ? v.toJSON() : v) }))
  }
}
