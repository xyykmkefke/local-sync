// 设备 peerId：必须按设备唯一、且跨会话持久化。
// Loro 的硬约束是「同一 peerId 不能在两处产生新操作」，写死或每次随机都会出问题：
//   - 写死 → 两台设备撞 op id，抛 `Every op id should be unique`
//   - 每次随机 → 同一设备的两个标签页各自产生新 peer，历史分叉、快照越滚越大

export const PEER_ID_KEY = 'local-sync:peerId'
export const PEER_ID_MIN = 1
export const PEER_ID_MAX = 0xffffffff

function defaultRandom() {
  const c = globalThis.crypto
  if (c?.getRandomValues) {
    // 取 32 位无符号，映射到 [1, 2^32-1]
    const buf = new Uint32Array(1)
    c.getRandomValues(buf)
    return buf[0] === 0 ? PEER_ID_MAX : buf[0]
  }
  return (Math.floor(Math.random() * 0xfffffffe) + 1) >>> 0
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null // Safari 隐私模式等场景访问 localStorage 会直接抛
  }
}

function isValid(v) {
  return Number.isInteger(v) && v >= PEER_ID_MIN && v <= PEER_ID_MAX
}

function parse(raw) {
  if (raw == null) return null
  const n = Number(raw)
  return isValid(n) ? n : null
}

/**
 * 读取或生成设备 peerId 并持久化。
 * @returns {{peerId:number, created:boolean, persisted:boolean, reason?:string}}
 */
export function getOrCreatePeerId({ storage, key = PEER_ID_KEY, random = defaultRandom } = {}) {
  const store = resolveStorage(storage)
  let persisted = false
  let reason

  if (!store) {
    reason = 'storage-unavailable'
  } else {
    try {
      const existing = parse(store.getItem(key))
      if (existing) return { peerId: existing, created: false, persisted: true }
    } catch (e) {
      reason = `storage-read-failed: ${e?.name ?? e}`
    }
  }

  const peerId = random()
  if (!isValid(peerId)) throw new Error(`peerId 生成越界：${peerId}`)

  if (store) {
    try {
      store.setItem(key, String(peerId))
      persisted = true
    } catch (e) {
      reason = `storage-write-failed: ${e?.name ?? e}`
    }
  }
  return { peerId, created: true, persisted, ...(reason ? { reason } : {}) }
}

/** 换一台设备（或用户主动重置）时用：清掉持久化的 peerId */
export function resetPeerId({ storage, key = PEER_ID_KEY } = {}) {
  const store = resolveStorage(storage)
  if (!store) return { ok: false, reason: 'storage-unavailable' }
  try {
    store.removeItem(key)
    return { ok: true }
  } catch (e) {
    return { ok: false, reason: `storage-remove-failed: ${e?.name ?? e}` }
  }
}
