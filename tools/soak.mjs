// 多写者长跑（soak）：验证「并发 + 断网 + 恢复」下不丢条目。
//
// 为什么需要它：现有并发证据都是短时的——2 个写者、单次 409、40/80ms 退避、几秒跑完的测试。
// 库对外承诺「离线可靠、并发不丢」，这需要时间维度上的证据，而不是一句逻辑断言。
//
// 为什么每个写者一个进程：文件后端用 `文件名.tmp-<pid>` 做原子替换，同进程多实例会撞同一个临时文件名
// （实测出过一次 EPERM）。三个进程 = 三个 pid = 三个真正的写者，这也更接近「三台设备」的真实形态。
//
// 故障注入：每个写者的后端包一层，随机加 2–11ms 延迟；随机进入 4–9 秒「断网窗口」，
// 窗口内所有 read/write 抛 NETWORK_DOWN（形状对齐 fetch 失败）。改动留在本地，恢复后靠读-合并-写追上。
//
// 收尾协议（父进程协调，保证结论不是「刚好收敛」）：
//   跑满时长 → 父进程发 stop → 子进程停止写入并报告各自写了几条 → 父进程算总数 → 发 settle
//   → 子进程反复 syncOnce 直到本地条目数 == 总数或 40 轮 → 报告最终条目集
//   → 父进程断言三方集合完全相同且等于总数，再用一个全新「设备」只读一遍核对磁盘快照。
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createSync } from '../src/createSync.js'
import { createFileBackend } from '../src/backends/file.js'
import { createYjsAdapter } from '../src/doc/yjs.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// 固定种子的 mulberry32：同 seed 同参数，操作序列一样，数字可复核
function makeRng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 后端包装：计数 + 延迟 + 断网注入 */
function wrapBackend(base, { rng, label }) {
  const state = { offlineUntil: 0, reads: 0, writes: 0, writeManys: 0, netErrors: 0, offlineWindows: 0 }
  async function guard() {
    await sleep(2 + Math.floor(rng() * 10))
    if (Date.now() < state.offlineUntil) {
      state.netErrors++
      const err = new Error(`${label}: 网络不可用（注入）`)
      err.code = 'NETWORK_DOWN'
      throw err
    }
  }
  return {
    kind: base.kind,
    dir: base.dir,
    hasCas: base.hasCas,
    state,
    async read(name) { await guard(); state.reads++; return base.read(name) },
    async write(name, content, opts) { await guard(); state.writes++; return base.write(name, content, opts) },
    async writeMany(entries) { await guard(); state.writeManys++; return base.writeMany(entries) },
    async list() { return base.list() },
    async remove(names) { return base.remove(names) },
    beginPass() { base.beginPass?.() },
    endPass() { base.endPass?.() },
  }
}

// ───────────────────────── 子进程：一个写者 ─────────────────────────
async function runWorker() {
  const i = Number(process.env.SOAK_I)
  const dir = process.env.SOAK_DIR
  const seed = Number(process.env.SOAK_SEED) + i * 7919
  const opMs = Number(process.env.SOAK_OP_MS ?? 350)
  const rng = makeRng(seed)

  const backend = wrapBackend(createFileBackend({ dir }), { rng, label: `w${i}` })
  // peerId 必须互不相同：同 peerId 合并会抛 PEER_ID_CONFLICT，这是设计上的护栏
  const adapter = createYjsAdapter(100 + i * 101)
  const sync = createSync({ adapter, backend, owner: `soak-w${i}`, confirmMs: 60, retryBaseMs: 300 })
  const map = adapter.doc.getMap('ledger')

  const tally = { attempts: 0, synced: 0, busy: 0, error: 0, skipped: 0, merges: 0 }
  const errorCodes = {}
  const backendStats = () => ({ reads: backend.state.reads, writes: backend.state.writes, writeManys: backend.state.writeManys, netErrors: backend.state.netErrors, offlineWindows: backend.state.offlineWindows })
  let seq = 0
  let running = true
  let loopDone = null

  // 写者进程不该静默死掉：任何未捕获异常都上报父进程，跑长跑时才知道是哪一步炸的
  const reportCrash = (e) => {
    try { process.send({ type: 'crash', i, message: String(e?.message ?? e), stack: String(e?.stack ?? '') }) } catch { /* 通道已断就只能退出 */ }
    process.exit(1)
  }
  process.on('uncaughtException', reportCrash)
  process.on('unhandledRejection', reportCrash)

  process.on('message', async (msg) => {
    if (msg?.type === 'stop') {
      running = false
      // 等手上这次 syncOnce 真正结束再报告，否则 settle 会撞上 in-flight 拿到 skipped
      if (loopDone) await loopDone
      process.send({ type: 'stopped', i, added: seq, tally, errorCodes, backend: backendStats(), bytes: sync.status.bytes, mode: sync.status.mode })
    } else if (msg?.type === 'settle') {
      const total = msg.total
      // 用时间预算而不是轮数：争租约时 busy 会让「40 轮」在几秒内烧完，看着像收敛失败，其实只是没等够
      const deadline = Date.now() + 45_000
      let rounds = 0
      const settle = { synced: 0, busy: 0, skipped: 0, error: 0, errorCodes: {} }
      while (Date.now() < deadline) {
        rounds++
        const r = await sync.syncOnce()
        if (r.status !== 'synced') settle[r.status] = (settle[r.status] ?? 0) + 1
        else settle.synced++
        if (r.status === 'error') {
          const code = r.error?.code ?? 'UNKNOWN'
          settle.errorCodes[code] = (settle.errorCodes[code] ?? 0) + 1
          await sleep(50)
        }
        // 给 event loop 喘口气，也避免 skipped 时把 CPU 打满
        await sleep(30)
        if (map.size === total) break
      }
      const keys = [...map.keys()].sort()
      process.send({ type: 'final', i, rounds, keys, size: map.size, hasAll: map.size === total && keys.length === total, settle, tally, errorCodes, backend: backendStats() })
      // 结算完就自己退，别让父进程等
      setTimeout(() => process.exit(0), 3_000)
    }
  })

  process.send({ type: 'ready', i })
  const loopStart = Date.now()
  loopDone = (async () => {
    while (running) {
      await sleep(opMs + Math.floor(rng() * 120))
      if (!running) break
      // 断网窗口：4–9 秒，期间改动只能留在本地
      if (backend.state.offlineUntil < Date.now() && rng() < 0.02) {
        backend.state.offlineUntil = Date.now() + 4_000 + Math.floor(rng() * 5_000)
        backend.state.offlineWindows++
      }
      seq++
      map.set(`w${i}-${String(seq).padStart(4, '0')}`, { text: `写者 ${i} 的第 ${seq} 条`, at: seq })
      adapter.commit()
      tally.attempts++
      const r = await sync.syncOnce()
      if (r.status === 'synced') tally.synced++
      else if (r.status === 'busy') tally.busy++
      else if (r.status === 'error') {
        tally.error++
        const code = r.error?.code ?? 'UNKNOWN'
        errorCodes[code] = (errorCodes[code] ?? 0) + 1
      } else tally.skipped++
      tally.merges = sync.status.merges
    }
  })().catch(reportCrash)

  // loopDone 正常结束（收到 stop）会走到这里；如果它提前结束，上报时间点便于定位
  loopDone.then(() => {
    try { process.send({ type: 'loop-ended', i, ranMs: Date.now() - loopStart, seq }) } catch { /* 通道已断 */ }
  })
  // 一直活着等父进程指令（父进程 15 分钟才发 stop）。
  // 以前这里写的是 await sleep(90_000)，于是子进程每 90 秒自己 exit(0)，父进程到点时只能看到
  // 「写者在停止写入阶段退出」——一个自制的假故障，排查了三轮才定位。
  // 父进程意外死掉时靠 IPC disconnect 兜底退出，不留孤儿。
  process.on('disconnect', () => process.exit(0))
  await new Promise(() => { setInterval(() => {}, 60_000) })
}

// ───────────────────────── 父进程：编排 + 结算 ─────────────────────────
export async function runSoak({
  seconds = 900,
  writers = 3,
  seed = 20261203,
  opMs = 350,
  dir,
  quiet = false,
  onProgress,
} = {}) {
  const ownDir = dir ?? (await fs.mkdtemp(path.join(os.tmpdir(), 'ls-soak-')))
  const ownsDir = !dir
  const started = Date.now()
  const self = fileURLToPath(import.meta.url)

  const children = []
  for (let i = 0; i < writers; i++) {
    const env = { ...process.env, SOAK_ROLE: 'worker', SOAK_I: String(i), SOAK_DIR: ownDir, SOAK_SEED: String(seed), SOAK_OP_MS: String(opMs) }
    delete env.SOAK_SECONDS
    const child = fork(self, [], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
    const c = { i, child, ready: false, stopped: null, final: null, crash: null, exit: null }
    // 子进程意外退出时必须留下原因：之前只看到 ERR_IPC_CHANNEL_CLOSED，等于把真相吞了
    child.on('exit', (code, signal) => { c.exit = { code, signal } })
    child.on('error', (e) => { c.crash = { message: String(e?.message ?? e) } })
    child.stderr.on('data', (d) => process.stderr.write(`[w${i}] ${d}`))
    children.push(c)
  }

  const onMsg = (c, msg) => {
    if (msg?.type === 'ready') c.ready = true
    if (msg?.type === 'crash') c.crash = msg
    if (msg?.type === 'stopped') c.stopped = msg
    if (msg?.type === 'final') c.final = msg
    onProgress?.(msg)
  }
  const waitFor = async (pred, timeoutMs, what) => {
    const t0 = Date.now()
    while (!pred()) {
      const dead = children.find((c) => c.exit && !c.final)
      if (dead) throw new Error(`soak: 写者 w${dead.i} 在「${what}」阶段退出（${JSON.stringify(dead.exit)}）${dead.crash ? `：${JSON.stringify(dead.crash)}` : ''}`)
      if (Date.now() - t0 > timeoutMs) throw new Error(`soak: 「${what}」阶段超时`)
      await sleep(50)
    }
  }
  const sendSafe = (c, msg) => {
    try {
      c.child.send(msg)
    } catch (e) {
      c.crash = { message: String(e?.message ?? e) }
    }
  }

  for (const c of children) c.child.on('message', (m) => onMsg(c, m))
  await waitFor(() => children.every((c) => c.ready), 15_000, '启动')

  await sleep(seconds * 1000)
  for (const c of children) sendSafe(c, { type: 'stop' })
  await waitFor(() => children.every((c) => c.stopped), 30_000, '停止写入')

  const total = children.reduce((n, c) => n + c.stopped.added, 0)
  for (const c of children) sendSafe(c, { type: 'settle', total })
  await waitFor(() => children.every((c) => c.final), 90_000, '收敛')

  const sameSet = children.every((c) => {
    const a = c.final.keys
    const b = children[0].final.keys
    return a.length === b.length && a.every((k, idx) => k === b[idx])
  })
  const allHaveAll = children.every((c) => c.final.size === total)

  // 耐久性：全新「设备」只读一遍，磁盘上的快照应该能给出全部条目
  const readerAdapter = createYjsAdapter(999)
  const reader = createSync({ adapter: readerAdapter, backend: createFileBackend({ dir: ownDir }), owner: 'soak-reader' })
  const readResult = await reader.syncOnce()
  const readerKeys = [...readerAdapter.doc.getMap('ledger').keys()].sort()

  const durationMs = Date.now() - started
  const summary = {
    seed, seconds, writers,
    durationMs,
    opsAdded: total,
    converge: {
      allWritersSameSet: sameSet,
      allWritersHaveAll: allHaveAll,
      settleRounds: children.map((c) => c.final.rounds),
    },
    perWriter: children.map((c) => ({
      owner: `soak-w${c.i}`,
      added: c.stopped.added,
      tally: c.stopped.tally,
      errorCodes: c.stopped.errorCodes,
      backend: c.stopped.backend,
      finalKeys: c.final.size,
      settle: c.final.settle,
      bytes: c.stopped.bytes,
      mode: c.stopped.mode,
    })),
    durableReader: { status: readResult.status, keys: readerKeys.length, sameAsExpected: readerKeys.length === total },
    ok: sameSet && allHaveAll && total > 0 && readerKeys.length === total,
    dir: ownsDir ? '<临时目录已删除>' : ownDir,
  }

  // 收摊必须等子进程真的退出：Node 24 的 Windows 上，只 kill() 不等 exit 会让父进程
  // 带着未关闭的 ChildProcess/管道句柄活着，`node --test` 于是卡在「测试跑完了却不退出」。
  const waitExit = (child, ms) => new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve()
    const t = setTimeout(resolve, ms)
    child.once('exit', () => { clearTimeout(t); resolve() })
  })
  for (const c of children) {
    if (c.child.exitCode === null && c.child.signalCode === null) c.child.kill()
  }
  await Promise.all(children.map((c) => waitExit(c.child, 5_000)))
  for (const c of children) {
    c.child.stdout?.destroy()
    c.child.stderr?.destroy()
  }

  if (!quiet) console.log(JSON.stringify(summary, null, 2))
  if (ownsDir) await fs.rm(ownDir, { recursive: true, force: true })
  return summary
}

if (process.env.SOAK_ROLE === 'worker') {
  await runWorker()
} else if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, '/')}`).href) {
  // CLI：npm run soak -- --seconds 120 [--writers 3] [--seed 7]
  const args = new Map()
  for (let i = 2; i < process.argv.length; i += 2) args.set(String(process.argv[i]).replace(/^--/, ''), process.argv[i + 1])
  try {
    const r = await runSoak({
      seconds: Number(args.get('seconds') ?? process.env.SOAK_SECONDS ?? 900),
      writers: Number(args.get('writers') ?? 3),
      seed: Number(args.get('seed') ?? 20261203),
      onProgress: (m) => {
        if (m?.type === 'loop-ended' || m?.type === 'crash') console.error('[soak]', JSON.stringify(m))
      },
    })
    process.exit(r.ok ? 0 : 1)
  } catch (e) {
    // 失败也要给结构化结论：CI 看 exit code，人看 JSON 里的 error
    console.log(JSON.stringify({ ok: false, error: String(e?.message ?? e) }, null, 2))
    process.exit(1)
  }
}
