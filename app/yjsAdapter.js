// 浏览器侧 Yjs 适配器：与 loroAdapter.js 同一套「应用层接口」，只换掉引擎。
//
// 换它的动机：Loro 的 web 构建要加载 4.2 MB wasm，冷启动和离线缓存都要为它付账；
// Yjs 是纯 JS（约 300 KB，且自带 lib0，无外部依赖），代价是快照更大（同数据约 1.66 倍）。
// 所以这是「用体积换启动与缓存成本」的可选路径，不是默认路径。
//
// 硬约束和 Loro 一样：同一个 clientID 不能在两处产生新操作（app 里 peerId 按标签页分开）。
import * as Y from './vendor/yjs/yjs.mjs'

export const ENGINE = 'yjs'

const U32 = 2 ** 32

export class BrowserYjsAdapter {
  constructor(peerId) {
    const n = Number(peerId)
    if (!Number.isInteger(n) || n <= 0 || n >= U32) throw new Error('peerId 必须是 1..2^32-1 的整数')
    this.peerId = n
    this.doc = new Y.Doc()
    this.doc.clientID = n
  }

  apply(bytes) {
    try {
      Y.applyUpdate(this.doc, bytes)
    } catch (e) {
      const msg = String(e?.message ?? e)
      const err = new Error('应用远端快照失败：' + msg)
      err.code = /clientid|already|duplicate/i.test(msg) ? 'PEER_ID_CONFLICT' : 'DOC_IMPORT_FAILED'
      throw err
    }
    return this
  }

  snapshot() { return Y.encodeStateAsUpdate(this.doc) }
  version() { return Y.encodeStateVector(this.doc) }
  deltaSince(v) { return Y.encodeStateAsUpdate(this.doc, v) }

  // Yjs 每次改完自动合批，没有 Loro 那种显式 commit()；留一个空实现让应用层代码不用分叉。
  commit() {}

  map() { return this.doc.getMap('items') }

  put(id, value) { this.map().set(id, value) }

  remove(id) { this.map().delete(id) }

  // Y.Map 存普通对象时取回来还是普通对象；万一存成了 Y.Map，这里也能展平。
  items() {
    return [...this.map().entries()].map(([id, v]) => ({ id, ...(typeof v?.toJSON === 'function' ? v.toJSON() : v) }))
  }

  state() { return { items: Object.fromEntries(this.map().entries()) } }

  size() { return this.map().size }
}

export function createAdapter(peerId) { return new BrowserYjsAdapter(peerId) }
