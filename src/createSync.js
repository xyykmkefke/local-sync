// createSync：接入只需要三行的同步门面。
// 语义：拿到租约 → 先合并远端 → 写回合并结果 → 读回校验 → 释放租约。
import { createLease, LEASE_FILE, SNAPSHOT_FILE, contentSha } from './lease.js'
import { bytesToBase64, base64ToBytes } from './base64.js'

const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms))

export function createSync({
  adapter,
  backend,
  owner,
  ttlMs = 30_000,
  confirmMs = 250,
  retryBaseMs = 800,
  sleep = sleepDefault,
  now = Date.now,
} = {}) {
  if (!adapter) throw new Error('createSync: 需要 adapter')
  if (!backend) throw new Error('createSync: 需要 backend')
  if (!owner) throw new Error('createSync: 需要 owner（设备标识）')

  const lease = createLease({ backend, owner, ttlMs, confirmMs, sleep, now })
  const status = {
    owner,
    phase: 'idle',
    lastSyncAt: null,
    lastError: null,
    conflicts: 0,
    busySkips: 0,
    bytes: 0,
    snapshotSha: null,
  }
  let timer = null
  let running = false

  async function syncOnce() {
    if (running) return { status: 'skipped', reason: 'in-flight' }
    running = true
    status.phase = 'acquiring'
    // 一个 pass 内的读共享一次 GET（Gist 后端实现缓存），pass 结束即失效
    backend.beginPass?.()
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
      return { status: 'busy', reason: got.reason, holder: got.holder ?? null }
    }

    try {
      status.phase = 'merging'
      const remote = await backend.read(SNAPSHOT_FILE)
      if (remote?.content) adapter.apply(base64ToBytes(remote.content))

      const bytes = adapter.snapshot()
      const want = bytesToBase64(bytes)
      const changed = !remote || remote.content !== want

      if (changed) {
        status.phase = 'uploading'
        // 快照与租约一次写完；写后用 PATCH 回显逐字节校验（G8/G9）
        const commit = await lease.commitWithSnapshot(want, remote?.sha ?? null)
        if (!commit.ok) {
          status.phase = 'busy'
          status.busySkips++
          return { status: 'busy', reason: commit.reason }
        }
        status.snapshotSha = commit.snapshotSha
      } else {
        status.snapshotSha = remote.sha
      }

      status.phase = 'idle'
      status.lastSyncAt = now()
      status.lastError = null
      status.bytes = bytes.length
      return { status: 'synced', changed, bytes: bytes.length, sha: status.snapshotSha }
    } catch (e) {
      status.phase = 'error'
      status.lastError = e
      if (e?.code === 'READBACK_MISMATCH' || e?.code === 'VERSION_CONFLICT') status.conflicts++
      return { status: 'error', stage: 'sync', error: e }
    } finally {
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

  return { syncOnce, start, stop, status, lease, backend, adapter }
}
