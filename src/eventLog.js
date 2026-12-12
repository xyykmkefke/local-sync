// 可选：把每轮同步结果落成一行 JSONL「本地活动事件」。
// 字段对齐 foundation-opt/charters/00-events-contract.md 的最小共享契约：
//   { ts, actor, action, target, result, prev_hash?, hash? }
//
// 三条边界（见 backlog P0-3）：
//   · 默认关闭，只有显式 eventLog:{ enabled:true, path } 才启用；旧行为一字不变。
//   · best-effort：写失败只记 lastError，绝不影响同步主流程。
//   · hash 复用本仓已有的 SHA-256（fingerprint.js 的 WebCrypto 实现），不新造加密。
import { sha256Hex } from './fingerprint.js'

const GENESIS = '0'.repeat(64)

// 与 agent-guard 的 stableStringify 同款：键排序 + 稳定序列化，保证 hash 只依赖内容不依赖键序。
export function stableStringify(value) {
  if (value === undefined || value === null) return 'null'
  if (typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
}

/**
 * 建一个 JSONL 事件写入器。仅在 Node 下可用（node:fs 是动态 import，浏览器打包不会静态带上）。
 * @param {{ path: string }} opts
 */
export function createEventLog({ path: file } = {}) {
  if (!file) throw new Error('createEventLog: 需要 path')
  const self = {
    enabled: true,
    path: file,
    written: 0,
    lastError: null,
    /**
     * 追加一条事件。返回落盘的记录；失败返回 null 且记录 lastError（不抛）。
     * @param {{ ts: string, actor: string, action: string, target: string, result: string, detail?: object }} fields
     */
    async append(fields) {
      try {
        const fs = await import('node:fs')
        const nodePath = await import('node:path')
        const { ts, actor, action, target, result, detail } = fields || {}
        fs.mkdirSync(nodePath.dirname(file), { recursive: true })

        let prevHash = GENESIS
        try {
          const text = fs.readFileSync(file, 'utf8').trim()
          if (text) {
            const last = JSON.parse(text.split('\n').pop())
            if (last && typeof last.hash === 'string') prevHash = last.hash
          }
        } catch { /* 新文件 / 尾行损坏：当作从创世开始 */ }

        const record = { ts, actor, action, target, result, prev_hash: prevHash }
        if (detail && typeof detail === 'object' && Object.keys(detail).length) record.detail = detail
        record.hash = await sha256Hex(stableStringify(record))

        fs.appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8')
        self.written++
        self.lastError = null
        return record
      } catch (e) {
        self.lastError = e
        return null
      }
    },
  }
  return self
}