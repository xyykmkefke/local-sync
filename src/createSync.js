// createSync：接入只需要三行的同步门面。
// 语义：拿到租约 → 先合并远端 → 写回合并结果 → 读回校验 → 释放租约。
import { createLease, LEASE_FILE, contentSha } from './lease.js'
import { createSnapshotStore } from './snapshotStore.js'
import { sha256Hex } from './fingerprint.js'

const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms))

export function createSync({
  adapter,
  backend,
  owner,
  ttlMs = 30_000,
  confirmMs = 250,
  retryBaseMs = 800,
  chunkChars = 300_000,
  sleep = sleepDefault,
  now = Date.now,
} = {}) {
  if (!adapter) throw new Error('createSync: 需要 adapter')
  if (!backend) throw new Error('createSync: 需要 backend')
  if (!owner) throw new Error('createSync: 需要 owner（设备标识）')

  const lease = createLease({ backend, owner, ttlMs, confirmMs, sleep, now })
  const store = createSnapshotStore({ backend, chunkChars })
  const status = {
    owner,
    phase: 'idle',
    mode: null, // single | chunked
    lastSyncAt: null,
    lastError: null,
    conflicts: 0,
    busySkips: 0,
    holder: null, // phase=busy 时是谁在写
    bytes: 0,
    snapshotSha: null,
    // 上一次同步结束时的本地快照指纹：用来判断「本地自那以后有没有动过」，快路径靠它
    localSha: null,
    requests: 0,
    // 可视化用计数器（M2 成果③）
    localChanges: 0, // 本次同步把本地改动推上去的次数
    remoteChanges: 0, // 本次同步从远端拿到新东西的次数
    merges: 0, // 两边都有改动、被合并的次数
    last: null, // 上一次 syncOnce 的结果摘要
    // 待推队列（由调用方注入，见 src/outbox.js）：库本身不关心「几条待推」，
    // 但 status 上留一个位置，状态面板才能显示「离线期间积了几条」。
    pending: 0,
    pendingSince: null,
    // 后端能力位：状态面板用它把「这个后端有没有 CAS」说清楚，而不是让用户去翻文档
    backend: backend.kind ?? 'unknown',
    hasCas: !!backend.hasCas,
  }
  let timer = null
  let running = false

  // 快路径：CAS 后端 + 本地自上次同步没动过 → 先读远端看看有没有事。
  // 命中时只花 2 个 GET，连租约都不碰（只读同步本来就不需要写权）。
  // 代价非 CAS 后端不吃这条路：Gist 写完没有服务端前置条件，拿到旧 rev 再写会把别人的更新盖掉。
  async function tryFastPath() {
    if (!backend.hasCas || !status.localSha) return null
    const localBefore = await sha256Hex(adapter.snapshot())
    if (localBefore !== status.localSha) return null // 本地有改动，别先白读一遍
    const remote = await store.read()
    if (!remote) return null // 远端空/被删：该走正常流程把本地推上去
    let remoteChanged = false
    if (localBefore !== remote.sha) {
      remoteChanged = true
      status.remoteChanges++
      adapter.apply(remote.bytes)
    }
    const bytes = adapter.snapshot()
    const sha = await sha256Hex(bytes)
    if (sha !== remote.sha) return null // 合并之后还是不一致，交给租约路径去写
    status.phase = 'idle'
    status.lastSyncAt = now()
    status.lastError = null
    status.holder = null
    status.snapshotSha = sha
    status.mode = remote.mode
    status.bytes = bytes.length
    status.localSha = sha
    status.requests = backend.stats?.requests ?? status.requests
    status.last = { at: status.lastSyncAt, result: 'synced', localChanged: false, remoteChanged, changed: false, mode: remote.mode, bytes: bytes.length, fastPath: true }
    return { status: 'synced', changed: false, localChanged: false, remoteChanged, bytes: bytes.length, sha, mode: remote.mode, fastPath: true }
  }

  async function syncOnce() {
    if (running) return { status: 'skipped', reason: 'in-flight' }
    running = true
    backend.beginPass?.()
    try {
      const fast = await tryFastPath().catch(() => null) // 快路径读失败就当没命中，别把同步弄挂
      if (fast) {
        running = false
        backend.endPass?.()
        return fast
      }
    } catch { /* 交给正常流程 */ }
    status.phase = 'acquiring'
    let got
    try {
      got = await lease.acquire()
    } catch (e) {
      running = false
      backend.endPass?.()
      status.phase = 'error'
      status.lastError = e
      return { status: 'error', stage: 'acquire', error: e }
    }
    if (!got.ok) {
      running = false
      backend.endPass?.()
      status.phase = 'busy'
      status.busySkips++
      status.holder = { owner: typeof got.holder === 'string' ? got.holder : got.holder?.owner ?? null, expiresAt: got.expiresAt ?? null }
      status.last = { at: now(), result: 'busy', reason: got.reason, holder: status.holder.owner }
      return { status: 'busy', reason: got.reason, holder: got.holder ?? null }
    }

    // 拿到租约后立刻起心跳：Gist 一次同步可能十几秒，TTL 30s 会被吃掉
    const hb = lease.startAutoRenew()

    try {
      status.phase = 'merging'
      const remote = await store.read()
      // 先记下「应用远端之前」的本地指纹，才能分清本地改动与远端改动
      let localChanged = false
      let remoteChanged = false
      if (remote) {
        const localBefore = await sha256Hex(adapter.snapshot())
        remoteChanged = localBefore !== remote.sha
        // 先计数再 apply：apply 抛错时也要如实显示「远端其实有新数据」
        if (remoteChanged) status.remoteChanges++
        adapter.apply(remote.bytes) // 同 peerId 冲突会在这里抛 PEER_ID_CONFLICT
      }

      const bytes = adapter.snapshot()
      const sha = await sha256Hex(bytes)
      localChanged = !remote || sha !== remote.sha
      const changed = !remote || remote.sha !== sha

      if (localChanged) status.localChanges++
      if (remoteChanged && localChanged) status.merges++

      if (changed) {
        status.phase = 'uploading'
        // 提交期间暂停续租（续租与提交写的是同一个 lease.json，baseSha 会打架）
        await hb.quiet()
        const lost = hb.lost()
        if (lost) {
          const err = new Error(`租约已丢（${lost.reason}），本次未写入：本地改动留在本地`)
          err.code = 'LEASE_LOST'
          err.reason = lost.reason
          throw err
        }
        const prep = await lease.prepareCommit(sha, { releaseAfter: true })
        if (!prep.ok) {
          status.phase = 'busy'
          status.busySkips++
          return { status: 'busy', reason: prep.reason }
        }
        // 小快照：快照 + 租约一次 PATCH；大快照：分片多次 PATCH，manifest 是提交点
        const res = await store.write(bytes, { rev: remote?.rev ?? null, prevMode: remote?.mode ?? null, leaseEntry: prep.entry })
        hb.resume()
        status.snapshotSha = res.sha
        status.mode = res.mode
      } else {
        status.snapshotSha = remote.sha
        status.mode = remote.mode
      }

      status.localSha = sha
      status.phase = 'idle'
      status.lastSyncAt = now()
      status.lastError = null
      status.holder = null
      status.bytes = bytes.length
      status.requests = backend.stats?.requests ?? status.requests
      status.last = { at: status.lastSyncAt, result: 'synced', localChanged, remoteChanged, changed, mode: status.mode, bytes: bytes.length }
      return { status: 'synced', changed, localChanged, remoteChanged, bytes: bytes.length, sha: status.snapshotSha, mode: status.mode }
    } catch (e) {
      status.phase = 'error'
      status.lastError = e
      status.last = { at: now(), result: 'error', code: e?.code ?? null, message: String(e?.message ?? e) }
      if (e?.code === 'READBACK_MISMATCH' || e?.code === 'VERSION_CONFLICT') status.conflicts++
      return { status: 'error', stage: 'sync', error: e }
    } finally {
      await hb.stop()
      try { await lease.release() } catch { /* 释放失败不影响本次结果，下次靠过期 */ }
      backend.endPass?.()
      running = false
    }
  }

  /** 轮询同步；返回 stop() */
  function start({ intervalMs = 60_000, immediate = true, onResult } = {}) {
    stop()
    const tick = async () => {
      const r = await syncOnce()
      if (onResult) onResult(r)
    }
    if (immediate) tick()
    timer = setInterval(tick, intervalMs)
    if (timer.unref) timer.unref()
    return stop
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = null
  }

  return { syncOnce, start, stop, status, lease, backend, adapter, store }
}
