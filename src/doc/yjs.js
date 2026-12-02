// Yjs 适配器：给「不想加载 4MB wasm」的轻量场景一个等价实现（Yjs 是纯 JS）。
// 与 src/doc/loro.js 同一组方法，所以同步层（createSync / snapshotStore / lease）一行都不用改。
import * as Y from 'yjs'

const U32 = 2 ** 32

export function randomYjsPeerId() {
  return 1 + Math.floor(Math.random() * (U32 - 2))
}

export class YjsAdapter {
  constructor(peerId = randomYjsPeerId()) {
    const n = Number(peerId)
    if (!Number.isInteger(n) || n <= 0 || n >= U32) throw new Error('YjsAdapter: peerId 必须是 1..2^32-1 的整数')
    this.peerId = n
    this.doc = new Y.Doc()
    // Yjs 的硬约束和 Loro 一样：同一个 clientID 不能在两处产生新操作
    this.doc.clientID = n
  }

  /** 应用一段二进制（快照或增量都行；Yjs 自己保证幂等） */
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

  /** Yjs 每次改完自动合批，没有 Loro 那种显式 commit；留空实现让调用方不用分叉 */
  commit() {}

  version() { return Y.encodeStateVector(this.doc) }

  deltaSince(versionToken) { return Y.encodeStateAsUpdate(this.doc, versionToken) }

  // Y.Doc#toJSON 对「值为普通对象」的条目会返回空（Yjs 只展开 Y.Map/Y.Array 之类的 CRDT 类型）。
  // 同步层的 state() 契约要的是「业务状态」，所以这里自己展平。
  state() {
    const out = {}
    for (const [k, v] of this.doc.getMap('ledger').entries()) {
      out[k] = typeof v?.toJSON === 'function' ? v.toJSON() : v
    }
    return { ledger: out }
  }

  size() { return this.doc.getMap('ledger').size }
}

export function createYjsAdapter(peerId) { return new YjsAdapter(peerId) }
