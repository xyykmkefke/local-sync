// 统一文档适配器：只暴露同步层需要的四个动作，隔离 Loro / Yjs 差异。
import { LoroDoc } from 'loro-crdt'

const U32 = 2 ** 32

/**
 * 随机 peerId。
 * Loro 的硬约束：**同一个 peerId 不能在两处产生新操作**，否则会抛
 * "Every op id should be unique. ID x@9 has been used. You should use a new PeerID"。
 * 所以每个设备/每个会话必须持有唯一 peerId，并且要持久化复用，不能固定写 1。
 */
export function randomPeerId() {
  return 1 + Math.floor(Math.random() * (U32 - 2))
}

/** Loro 实现。默认选它：同数据体积约为 Yjs 的 0.4 倍，版本向量可读，可 checkout 回滚。 */
export class LoroAdapter {
  constructor(peerId = randomPeerId()) {
    const n = typeof peerId === 'bigint' ? Number(peerId) : Number(peerId)
    if (!Number.isInteger(n) || n <= 0 || n >= U32) {
      throw new Error('LoroAdapter: peerId 必须是 1..2^32-1 的整数（建议用 randomPeerId() 并持久化）')
    }
    this.peerId = n
    this.doc = new LoroDoc()
    this.doc.setPeerId(BigInt(n))
  }

  /** 应用一段二进制（快照或增量都行；重复/乱序投递由 Loro 自身幂等） */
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

  /** 当前全量快照 */
  snapshot() { return this.doc.export({ mode: 'snapshot' }) }

  /**
   * 把当前改动落成一个事务（可选）。
   * Loro 有显式 commit，Yjs 没有——所以两个适配器都提供这个方法，调用方不用分叉。
   * 干净项目装包实测暴露过这个坑：直接写 `adapter.doc.commit()` 在 Yjs 下是 undefined。
   */
  commit() { this.doc.commit() }

  /** 版本令牌：可读的版本向量，用来回答「远端比我新还是旧」 */
  version() { return this.doc.oplogVersion() }

  /** 相对某个版本令牌的增量（远端已有该版本时只传这部分） */
  deltaSince(versionToken) { return this.doc.export({ mode: 'update', from: versionToken }) }

  /** 业务状态（测试与冲突展示用） */
  state() { return this.doc.toJSON() }

  /** 条目数（冲突断言用） */
  size() { return [...this.doc.getMap('ledger').entries()].length }
}

export function createLoroAdapter(peerId) { return new LoroAdapter(peerId) }
