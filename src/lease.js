// 单写者租约：用一个 lease.json 决定「此刻谁能写快照」。
// 前提：后端提供 baseSha 声明与写入后读回（G9），因为 Gist 没有 CAS。
import { sha256Hex } from './fingerprint.js'

export const LEASE_FILE = 'lease.json'
export const SNAPSHOT_FILE = 'sync.loro.b64'

const enc = (s) => new TextEncoder().encode(s)
const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms))

function parseLease(content) {
  if (!content) return null
  try {
    const v = JSON.parse(content)
    return v && typeof v.owner === 'string' ? v : null
  } catch {
    return null
  }
}

/**
 * @param {object} opts
 * @param {{read:Function, write:Function}} opts.backend 后端（必须实现 read/write/contentSha）
 * @param {string} opts.owner 设备标识（同一设备多标签页应共用同一个）
 * @param {number} [opts.ttlMs] 租约有效期
 * @param {Function} [opts.sleep] 注入 sleep 便于测试
 * @param {number} [opts.confirmMs] 写入后等待再读回确认的时间，用来暴露并发抢占
 */
export function createLease({ backend, owner, ttlMs = 30_000, sleep = sleepDefault, confirmMs = 250, now = Date.now }) {
  let held = null // { owner, nonce, expiresAt, snapshotSha }
  // 自动续租：长上传（Gist 一次同步能到十几秒）必须有人在租约过期前把 expiresAt 往后推，否则中途丢租
  let renewTimer = null
  let renewing = null
  let paused = false
let renewStopped = false
  let lostReason = null

  async function read(fresh = false) {
    const cur = await backend.read(LEASE_FILE, fresh ? { fresh: true } : undefined)
    return { lease: parseLease(cur?.content), sha: cur?.sha ?? null }
  }

  /** 尝试拿租约：返回 {ok, lease} 或 {ok:false, holder, expiresAt} */
  async function acquire() {
    const { lease: cur, sha } = await read()
    if (cur && cur.expiresAt > now() && cur.owner !== owner) {
      return { ok: false, reason: 'held-by-other', holder: cur.owner, expiresAt: cur.expiresAt }
    }
    const nonce = Math.random().toString(36).slice(2, 10)
    const next = {
      owner,
      nonce,
      expiresAt: now() + ttlMs,
      snapshotSha: cur?.snapshotSha ?? null,
      acquiredAt: now(),
    }
    await backend.write(LEASE_FILE, JSON.stringify(next), { baseSha: sha })
    // 关键：非 CAS 后端写后要等一小会儿再读回——并发抢占时后写者会覆盖，读回能发现自己被顶掉。
    // 有 CAS 的后端不需要这一步：那次写本身带 baseSha，抢输的一方当场 409，不存在「都以为拿到了」。
    if (!backend.hasCas) {
      await sleep(confirmMs)
      const { lease: seen } = await read(true) // 确认必须用新数据，不能吃缓存
      if (!seen || seen.owner !== owner || seen.nonce !== nonce) {
        return { ok: false, reason: 'lost-confirm', holder: seen?.owner ?? null }
      }
      held = seen
      return { ok: true, lease: seen }
    }
    held = next
    return { ok: true, lease: next, confirmedByCas: true }
  }

  /** 续租：只允许自己续，且不允许缩短 */
  async function renew(extra = 0) {
    if (!held) return { ok: false, reason: 'not-holding' }
    const { lease: cur, sha } = await read()
    if (cur && cur.owner !== owner) {
      held = null
      return { ok: false, reason: 'stolen', holder: cur.owner }
    }
    const next = { ...cur, ...held, expiresAt: now() + ttlMs + extra }
    await backend.write(LEASE_FILE, JSON.stringify(next), { baseSha: sha })
    await sleep(confirmMs)
    const { lease: seen } = await read()
    if (!seen || seen.nonce !== held.nonce) {
      held = null
      return { ok: false, reason: 'lost-confirm', holder: seen?.owner ?? null }
    }
    held = seen
    return { ok: true, lease: seen }
  }

  /** 记下本次写入的快照 sha，供下一个持租者做 baseSha 校验 */
  async function publishSnapshotSha(snapshotSha) {
    if (!held) return { ok: false, reason: 'not-holding' }
    const { lease: cur, sha } = await read()
    if (cur && cur.nonce !== held.nonce) {
      held = null
      return { ok: false, reason: 'lost-lease' }
    }
    const next = { ...held, snapshotSha }
    await backend.write(LEASE_FILE, JSON.stringify(next), { baseSha: sha })
    held = next
    return { ok: true, lease: next }
  }

  /**
   * 组装「提交租约」的条目但不立刻写：交给 snapshotStore 与快照合并进同一次 PATCH。
   * 返回的 entry 直接丢给 backend.writeMany 或 store.write(bytes, { leaseEntry })。
   */
  async function prepareCommit(snapshotSha, { releaseAfter = false } = {}) {
    if (!held) return { ok: false, reason: 'not-holding' }
    const { lease: cur, sha } = await read()
    if (cur && cur.nonce !== held.nonce) {
      held = null
      return { ok: false, reason: 'lost-lease' }
    }
    // releaseAfter：把「释放」并进这次提交写。反正提交完就要释放，
    // 分两次写等于多一个 commit（Gist 多一个 revision、仓库多一条历史），纯噪声。
    const released = { owner: '', nonce: '', expiresAt: 0, snapshotSha, releasedAt: now() }
    const next = releaseAfter ? released : { ...held, snapshotSha }
    const entry = { name: LEASE_FILE, content: JSON.stringify(next), baseSha: sha ?? null }
    entry.markHeld = () => { held = releaseAfter ? null : next }
    return { ok: true, entry, lease: next }
  }

  /**
   * 把快照与租约合并成一次多文件写入（单文件快照路径用）：
   * 同一次 PATCH 里既写快照、又把新的 snapshotSha 记进租约，少一次往返。
   */
  async function commitWithSnapshot(snapshotContent, snapshotBaseSha) {
    if (!held) return { ok: false, reason: 'not-holding' }
    const { lease: cur, sha } = await read()
    if (cur && cur.nonce !== held.nonce) {
      held = null
      return { ok: false, reason: 'lost-lease' }
    }
    const snapshotSha = await contentSha(snapshotContent)
    const nextLease = { ...held, snapshotSha }
    const result = await backend.writeMany([
      { name: SNAPSHOT_FILE, content: snapshotContent, baseSha: snapshotBaseSha ?? null },
      { name: LEASE_FILE, content: JSON.stringify(nextLease), baseSha: sha ?? null },
    ])
    held = nextLease
    return { ok: true, snapshotSha, lease: nextLease, result }
  }

  /**
   * 启动自动续租。interval 默认 TTL/3，留出两次失败的余量。
   * 续租与提交写的是同一个 lease.json，提交期间必须 quiet() 暂停，否则 baseSha 会打架。
   */
  function startAutoRenew({ intervalMs = Math.max(1_000, Math.floor(ttlMs / 3)) } = {}) {
    stopAutoRenew()
    lostReason = null
    paused = false
    renewStopped = false
    renewTimer = setInterval(() => {
      if (renewStopped || paused || !held || renewing) return
      renewing = (async () => {
        try {
          const r = await renew()
          if (!r.ok) lostReason = r
        } catch (e) {
          lostReason = { ok: false, reason: 'error', error: e }
        } finally {
          renewing = null
        }
      })()
    }, intervalMs)
    if (renewTimer.unref) renewTimer.unref()

    return {
      // 异步 stop：除了清定时器，还要等「已经在飞」的那次续租落地。
      // 否则调用方 stop 之后可能再冒一次写（Windows CI 上就偶发过这条断言翻红）。
      stop: async () => {
        renewStopped = true
        stopAutoRenew()
        if (renewing) await renewing
      },
      quiet: async () => {
        paused = true
        if (renewing) await renewing
      },
      resume: () => { paused = false },
      lost: () => lostReason,
      intervalMs,
    }
  }

  function stopAutoRenew() {
    if (renewTimer) clearInterval(renewTimer)
    renewTimer = null
  }

  /** 主动释放：owner 置空，留空文件比删文件更安全（少一次写失败面） */
  async function release() {
    if (!held) return { ok: true, released: false }
    const { lease: cur, sha } = await read()
    if (cur && cur.nonce !== held.nonce) {
      held = null
      return { ok: false, reason: 'lost-lease' }
    }
    const next = { owner: '', nonce: '', expiresAt: 0, snapshotSha: cur?.snapshotSha ?? null, releasedAt: now() }
    await backend.write(LEASE_FILE, JSON.stringify(next), { baseSha: sha })
    held = null
    return { ok: true, released: true }
  }

  return {
    acquire,
    renew,
    release,
    publishSnapshotSha,
    prepareCommit,
    commitWithSnapshot,
    read,
    startAutoRenew,
    stopAutoRenew,
    get held() { return held },
  }
}

/** 内容指纹（后端用它当版本号） */
export async function contentSha(content) {
  return sha256Hex(enc(content))
}
