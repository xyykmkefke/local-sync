// 端到端加密（E2EE）：AES-256-GCM + PBKDF2 口令派生 key。
// 只用 WebCrypto，Node >= 20 与浏览器同一份代码，零第三方依赖。
//
// 设计要点：
//   · 每条消息随机 12 字节 IV（GCM 要求 IV 不复用）；随机 16 字节盐参与 PBKDF2，
//     让「同一口令」每次派生出不同的 key，避免彩虹表与「同口令同 key」的复用风险。
//   · AAD（附加认证数据）默认绑定固定用途标签，把信封与「这是 local-sync 快照」绑死，
//     防止把别的密文挪到快照位置也能被认下。
//   · 信封自包含：magic + iterations + salt + iv + 密文(含 GCM tag)，
//     解密方只要口令正确即可解开，不需要外部再传迭代次数等参数。
//   · 默认关闭：调用方不传 encrypt 时，snapshotStore 完全不走这里，行为与旧版一字不差。

// magic = "LSENCV1\0"，用于把「加密信封」与「旧版明文快照」区分开
const MAGIC = new Uint8Array([0x4c, 0x53, 0x45, 0x4e, 0x43, 0x56, 0x31, 0x00])
const SALT_LEN = 16
const IV_LEN = 12
const ITER_LEN = 4
// 头部布局：magic(8) | iterations(4, 大端) | salt(16) | iv(12)
export const HEADER_LEN = MAGIC.length + ITER_LEN + SALT_LEN + IV_LEN

export const DEFAULT_ITERATIONS = 150_000
export const DEFAULT_AAD = 'local-sync/e2ee/v1'

function subtleCrypto() {
  const c = globalThis.crypto
  if (!c || !c.subtle) throw new Error('crypto: 当前环境没有 WebCrypto（需要 Node >= 20 或浏览器）')
  return c
}

function toBytes(x) {
  if (x instanceof Uint8Array) return x
  if (typeof x === 'string') return new TextEncoder().encode(x)
  return new Uint8Array(x)
}

function randomBytes(n) {
  const out = new Uint8Array(n)
  subtleCrypto().getRandomValues(out)
  return out
}

function aadBytes(aad) {
  return aad == null ? new Uint8Array(0) : toBytes(aad)
}

/** 从口令派生 AES-256-GCM key（PBKDF2-SHA256）。salt 需与加密时一致。 */
export async function deriveKey(passphrase, salt, iterations = DEFAULT_ITERATIONS) {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new Error('crypto: passphrase 必须是非空字符串')
  }
  const subtle = subtleCrypto().subtle
  const baseKey = await subtle.importKey('raw', toBytes(passphrase), 'PBKDF2', false, ['deriveKey'])
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: toBytes(salt), iterations: clampIterations(iterations), hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/** 判断一段字节是否为本地加密信封（用于区分密文快照与旧版明文快照）。 */
export function isEncrypted(bytes) {
  const b = toBytes(bytes)
  if (b.length < HEADER_LEN) return false
  for (let i = 0; i < MAGIC.length; i++) if (b[i] !== MAGIC[i]) return false
  return true
}

/**
 * 加密一段明文，返回自包含信封字节。
 * @param {{plaintext: Uint8Array|ArrayBuffer|number[], passphrase: string, iterations?: number, aad?: string}} opts
 * @returns {Promise<Uint8Array>}
 */
export async function encryptBytes({ plaintext, passphrase, iterations = DEFAULT_ITERATIONS, aad = DEFAULT_AAD } = {}) {
  const subtle = subtleCrypto().subtle
  const iters = clampIterations(iterations)
  const salt = randomBytes(SALT_LEN)
  const iv = randomBytes(IV_LEN)
  const key = await deriveKey(passphrase, salt, iters)
  const ct = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aadBytes(aad), tagLength: 128 },
      key,
      toBytes(plaintext),
    ),
  )

  const out = new Uint8Array(HEADER_LEN + ct.length)
  out.set(MAGIC, 0)
  writeU32(out, MAGIC.length, iters)
  out.set(salt, MAGIC.length + ITER_LEN)
  out.set(iv, MAGIC.length + ITER_LEN + SALT_LEN)
  out.set(ct, HEADER_LEN)
  return out
}

/**
 * 解密一个信封，返回明文字节。口令错误 / 数据被篡改 → 抛 code=DECRYPT_FAILED。
 * @param {{envelope: Uint8Array|ArrayBuffer|number[], passphrase: string, aad?: string}} opts
 * @returns {Promise<Uint8Array>}
 */
export async function decryptBytes({ envelope, passphrase, aad = DEFAULT_AAD } = {}) {
  const bytes = toBytes(envelope)
  if (!isEncrypted(bytes)) {
    const err = new Error('crypto: 数据不是加密信封')
    err.code = 'NOT_ENCRYPTED'
    throw err
  }
  const iterations = readU32(bytes, MAGIC.length)
  const salt = bytes.slice(MAGIC.length + ITER_LEN, MAGIC.length + ITER_LEN + SALT_LEN)
  const iv = bytes.slice(MAGIC.length + ITER_LEN + SALT_LEN, HEADER_LEN)
  const ct = bytes.slice(HEADER_LEN)
  const subtle = subtleCrypto().subtle
  const key = await deriveKey(passphrase, salt, iterations)
  try {
    const pt = await subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aadBytes(aad), tagLength: 128 },
      key,
      ct,
    )
    return new Uint8Array(pt)
  } catch (e) {
    // GCM 认证失败：口令不对，或密文/AAD 被改过。统一收敛成一个可判别的错误。
    const err = new Error('crypto: 解密失败（口令错误或数据被篡改）')
    err.code = 'DECRYPT_FAILED'
    err.cause = e
    throw err
  }
}

function clampIterations(n) {
  const v = Number.isFinite(n) ? Math.floor(n) : DEFAULT_ITERATIONS
  if (v < 1) return 1
  return Math.min(v, 0xffffffff)
}

function writeU32(buf, off, value) {
  const v = value >>> 0
  buf[off] = (v >>> 24) & 0xff
  buf[off + 1] = (v >>> 16) & 0xff
  buf[off + 2] = (v >>> 8) & 0xff
  buf[off + 3] = v & 0xff
}

function readU32(buf, off) {
  return (((buf[off] << 24) >>> 0) + (buf[off + 1] << 16) + (buf[off + 2] << 8) + buf[off + 3]) >>> 0
}