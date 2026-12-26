// 快照存储层：自动在「单文件」与「分片 + manifest」之间切换。
// 背景：Gist 单文件内容 ≥ 约 1MB 时 API 只回 921,600 字符且 truncated=true，
// 所以大快照必须切片存放，并用 manifest 做提交点与完整性凭据。
import { sha256Hex } from './fingerprint.js'
import { bytesToBase64, base64ToBytes } from './base64.js'
import { encryptBytes, decryptBytes, isEncrypted } from './crypto.js'

export const MANIFEST_FILE = 'sync.manifest.json'
export const SINGLE_FILE = 'sync.loro.b64'
const PREFIX = 'sync'

// 可选 E2EE：encrypt = { passphrase, iterations?, aad? }。默认 null = 完全旧行为（明文落盘）。
function normalizePassphrase(encrypt) {
  if (encrypt == null) return null
  const p = encrypt.passphrase
  if (typeof p !== 'string' || p.length === 0) {
    throw new Error('createSnapshotStore: encrypt.passphrase 必须是非空字符串')
  }
  return p
}

export function createSnapshotStore({ backend, chunkChars = 300_000, encrypt = null } = {}) {
  if (!backend) throw new Error('createSnapshotStore: 需要 backend')
  const passphrase = normalizePassphrase(encrypt)
  const encIterations = encrypt?.iterations
  const encAad = encrypt?.aad

  // 序列化层接缝：密文只在「base64 编码前后」进出，manifest.sha256 / 文件名 / baseSha
  // 仍全部按明文算，因此并发、lease、快路径的 sha 语义与不加密时完全一致。
  async function decodeStored(raw) {
    if (!passphrase) return raw
    if (isEncrypted(raw)) return decryptBytes({ envelope: raw, passphrase, aad: encAad })
    return raw // 旧版明文快照：启用加密后依然可读（平滑迁移）
  }
  async function encodeStored(plain) {
    if (!passphrase) return plain
    return encryptBytes({ plaintext: plain, passphrase, iterations: encIterations, aad: encAad })
  }

  /** 读当前快照：优先 manifest（分片），回退旧版单文件 */
  async function read() {
    const m = await backend.read(MANIFEST_FILE)
    if (!m) {
      const legacy = await backend.read(SINGLE_FILE)
      if (!legacy) return null
      const bytes = await decodeStored(base64ToBytes(legacy.content))
      return { bytes, sha: await sha256Hex(bytes), rev: legacy.sha, mode: 'single', names: [SINGLE_FILE] }
    }
    let manifest
    try {
      manifest = JSON.parse(m.content)
    } catch {
      const err = new Error('manifest 无法解析')
      err.code = 'MANIFEST_INVALID'
      throw err
    }
    const parts = []
    for (const c of manifest.chunks || []) {
      const f = await backend.read(c.name)
      if (!f) {
        const err = new Error(`分片缺失：${c.name}`)
        err.code = 'CHUNK_MISSING'
        err.file = c.name
        throw err
      }
      parts.push(f.content)
    }
    const bytes = await decodeStored(base64ToBytes(parts.join('')))
    const sha = await sha256Hex(bytes)
    if (manifest.sha256 && sha !== manifest.sha256) {
      const err = new Error('分片拼接后指纹不符（截断或损坏）')
      err.code = 'CHUNK_INTEGRITY'
      err.expected = manifest.sha256
      err.actual = sha
      throw err
    }
    return {
      bytes,
      sha,
      rev: m.sha,
      mode: 'chunked',
      manifest,
      names: [MANIFEST_FILE, ...(manifest.chunks || []).map((c) => c.name)],
    }
  }

  /**
   * 写快照。baseSha 语义由本层定义：
   *   - 单文件模式 → 与 sync.loro.b64 的内容指纹比对
   *   - 分片模式 → 与 manifest 的内容指纹比对
   * rev 是上一次 read() 给的版本令牌；prevMode 决定 baseSha 该比谁（切换模式时目标文件不存在，须传 null）。
   * leaseEntry 可并入「提交那一次 PATCH」，省一次往返。
   */
  async function write(bytes, { rev = null, prevMode = null, leaseEntry = null } = {}) {
    const stored = await encodeStored(bytes)
    const b64 = bytesToBase64(stored)
    const wholeSha = await sha256Hex(bytes) // 明文指纹：文件名与 manifest.sha256 都按明文算

    if (b64.length <= chunkChars) {
      const baseSha = prevMode === 'chunked' ? null : rev
      const entries = [{ name: SINGLE_FILE, content: b64, baseSha }]
      if (leaseEntry) entries.push(leaseEntry)
      const res = await backend.writeMany(entries)
      // 只有「上一版是分片」才需要清理：否则这次只是原地覆盖单文件，没有任何东西可删。
      // 省掉的是一次目录 GET（仓库后端上就是一次 Contents API 请求）。
      if (prevMode === 'chunked') await cleanup([SINGLE_FILE], { dropManifest: true })
      leaseEntry?.markHeld?.()
      return { mode: 'single', sha: wholeSha, rev: res[SINGLE_FILE]?.sha ?? null, names: [SINGLE_FILE] }
    }

    const chunks = []
    for (let i = 0, idx = 0; i < b64.length; i += chunkChars, idx++) {
      chunks.push({
        name: `${PREFIX}.${wholeSha.slice(0, 8)}.part-${String(idx).padStart(3, '0')}.b64`,
        content: b64.slice(i, i + chunkChars),
      })
    }

    const manifest = {
      version: 1,
      sha256: wholeSha,
      totalBytes: bytes.length,
      chunkChars,
      chunks: chunks.map((c) => ({ name: c.name, chars: c.content.length })),
      createdAt: Date.now(),
    }
    const manifestBaseSha = prevMode === 'chunked' ? rev : null

    // 后端若声明「一次多文件写入是原子的」（Gist 实测一次 PATCH 只产生 1 个 revision），
    // 就把分片、manifest、租约合并成一次写：少一次往返，也不可能出现「分片写完但 manifest 没写」。
    if (backend.atomicMultiWrite) {
      const batch = chunks.map((c) => ({ name: c.name, content: c.content, baseSha: null }))
      batch.push({ name: MANIFEST_FILE, content: JSON.stringify(manifest), baseSha: manifestBaseSha })
      if (leaseEntry) batch.push(leaseEntry)
      const res = await backend.writeMany(batch)
      leaseEntry?.markHeld?.()
      await cleanup(chunks.map((c) => c.name), { dropSingle: true })
      return { mode: 'chunked', sha: wholeSha, rev: res[MANIFEST_FILE]?.sha ?? null, names: chunks.map((c) => c.name), manifest, singleWrite: true }
    }

    // 分片文件名带 sha 前缀，天然不与上一版冲突，无需 baseSha
    await backend.writeMany(chunks.map((c) => ({ name: c.name, content: c.content, baseSha: null })))

    // 提交点：manifest 最后写，写完才算这一版生效（非原子后端靠这个顺序保证）
    const entries = [{ name: MANIFEST_FILE, content: JSON.stringify(manifest), baseSha: manifestBaseSha }]
    if (leaseEntry) entries.push(leaseEntry)
    const res = await backend.writeMany(entries)
    await cleanup(chunks.map((c) => c.name), { dropSingle: true })
    leaseEntry?.markHeld?.()
    return { mode: 'chunked', sha: wholeSha, rev: res[MANIFEST_FILE]?.sha ?? null, names: chunks.map((c) => c.name), manifest }
  }

  /** 清理不属于当前版本的文件（旧分片、旧 manifest、旧单文件），失败不影响正确性 */
  async function cleanup(keep, { dropManifest = false, dropSingle = false } = {}) {
    if (!backend.list || !backend.remove) return
    try {
      const all = await backend.list()
      const stale = all.filter((n) => {
        if (keep.includes(n)) return false
        if (n === MANIFEST_FILE) return dropManifest
        if (n === SINGLE_FILE) return dropSingle
        return /^sync\.[0-9a-f]{8}\.part-\d{3}\.b64$/.test(n)
      })
      if (stale.length) await backend.remove(stale)
    } catch {
      /* 清理是卫生问题，不是正确性问题 */
    }
  }

  return { read, write, cleanup, chunkChars }
}
