// 浏览器侧适配器：与 src/doc/loro.js 同一份语义，但吃 app/vendor/loro-web 里的 web 构建。
//
// 为什么不用 browser 构建：它用**同步 XHR** 加载 wasm。同步请求 Service Worker 拦不住，
// 于是断网时页面能打开、wasm 却取不回来，整个应用起不来（实测踩过）。
// loro-crdt/web 是 fetch + instantiateStreaming，能被 SW 缓存命中，离线才真正可用。
import init, { LoroDoc } from './vendor/loro-web/index.js'

// 模块顶层就 init：import 这份文件的地方（app.js）自动等到 wasm 就绪
await init()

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
