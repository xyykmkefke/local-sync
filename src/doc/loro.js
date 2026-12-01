// 统一文档适配器：只暴露同步层需要的四个动作，隔离 Loro / Yjs 差异。
import { LoroDoc } from 'loro-crdt'

/** Loro 实现。默认选它：同数据体积约为 Yjs 的 0.4 倍，版本向量可读，可 checkout 回滚。 */
export class LoroAdapter {
  constructor(peerId = 1) {
    this.doc = new LoroDoc()
    this.doc.setPeerId(BigInt(peerId))
  }

  /** 应用一段二进制（快照或增量都行；重复/乱序投递由 Loro 自身幂等） */
  apply(bytes) { this.doc.import(bytes); return this }

  /** 当前全量快照 */
  snapshot() { return this.doc.export({ mode: 'snapshot' }) }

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
