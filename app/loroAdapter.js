// 浏览器侧适配器：与 src/doc/loro.js 同一份语义，但吃 app/vendor/loro-web 里的 web 构建。
//
// 为什么不用 browser 构建：它用**同步 XHR** 加载 wasm。同步请求 Service Worker 拦不住，
// 于是断网时页面能打开、wasm 却取不回来，整个应用起不来（实测踩过）。
// loro-crdt/web 是 fetch + instantiateStreaming，能被 SW 缓存命中，离线才真正可用。
import init, { LoroDoc } from './vendor/loro-web/index.js'

// 模块顶层就 init：import 这份文件的地方（app.js）自动等到 wasm 就绪
await init()

export const ENGINE = 'loro'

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

  // Loro 的改动要显式 commit 才落成一个事务；Yjs 没有这一步。
  // 应用层只调 adapter.commit()，两家引擎的差异就收在各自文件里。
  commit() { this.doc.commit() }

  map() { return this.doc.getMap('items') }

  // 不能写成 map.get(id).set(...)：Loro 的 get() 返回的是值快照（实测抛 cur.set is not a function），
  // 要改字段就整条重设。
  put(id, value) { this.map().set(id, value) }

  remove(id) { this.map().delete(id) }

  items() {
    const map = this.map()
    return [...map.entries()].map(([id, v]) => ({ id, ...(typeof v?.toJSON === 'function' ? v.toJSON() : v) }))
  }
}

export function createAdapter(peerId) { return new BrowserLoroAdapter(peerId) }
