// 同一设备多标签页：本地用 BroadcastChannel 互相同步，远端只让「队长」去抢租约。
// 为什么需要：两个标签页共用同一个 owner，租约在它们之间形同虚设（owner 相同即视为自己），
// 会变成两个写者对同一个快照互相盖。队长的规则必须确定：活着的 tabId 最小者当队长，队长消失后自动接班。
const DEFAULT_STALE_MS = 3_000
const DEFAULT_BEAT_MS = 1_000

const randomId = () => Math.random().toString(36).slice(2, 10)

export function createTabLink({
  channelName = 'local-sync',
  channel,
  tabId = randomId(),
  heartbeatMs = DEFAULT_BEAT_MS,
  staleMs = DEFAULT_STALE_MS,
  now = Date.now,
} = {}) {
  const ch = channel ?? new BroadcastChannel(channelName)
  const peers = new Map([[tabId, now()]]) // tabId → 最后一次心跳
  const handlers = { snapshot: new Set(), leader: new Set() }
  let timer = null
  let lastLeader = tabId
  let started = false

  const post = (msg) => {
    try {
      ch.postMessage({ ...msg, from: tabId, at: now() })
    } catch {
      /* 通道已关闭 */
    }
  }

  const live = () => {
    const t = now()
    for (const [id, at] of peers) {
      if (id !== tabId && t - at > staleMs) peers.delete(id)
    }
    return [...peers.keys()].sort()
  }

  function leaderId() {
    const ids = live()
    return ids[0] // tabId 是随机字符串，排序确定
  }

  function isLeader() {
    return leaderId() === tabId
  }

  function emitLeaderIfChanged() {
    const cur = leaderId()
    if (cur !== lastLeader) {
      const prev = lastLeader
      lastLeader = cur
      for (const cb of handlers.leader) cb({ leader: cur, isLeader: cur === tabId, previous: prev })
    }
  }

  function onMessage(ev) {
    const msg = ev.data
    if (!msg || typeof msg.from !== 'string') return
    if (msg.type === 'bye') {
      peers.delete(msg.from)
      emitLeaderIfChanged()
      return
    }
    peers.set(msg.from, now())
    if (msg.type === 'snapshot' && msg.bytes) {
      for (const cb of handlers.snapshot) cb({ bytes: new Uint8Array(msg.bytes), from: msg.from })
    }
    emitLeaderIfChanged()
  }

  function beat() {
    post({ type: 'beat' })
    emitLeaderIfChanged() // 顺带清理超时的同伴并重算队长
  }

  let docHiddenHandler = null

  function start() {
    if (started) return api
    started = true
    ch.addEventListener('message', onMessage)
    post({ type: 'hello' })
    timer = setInterval(beat, heartbeatMs)
    if (timer.unref) timer.unref()
    // 标签页被浏览器节流（不可见时定时器会被压低频率）会让同伴误判我们已经走了，
    // 所以一重新可见/被聚焦就立刻补一次心跳。
    if (typeof document !== 'undefined') {
      docHiddenHandler = () => { if (!document.hidden) beat() }
      document.addEventListener('visibilitychange', docHiddenHandler)
    }
    if (typeof window !== 'undefined') window.addEventListener('focus', beat)
    // 别在构造时就宣布谁是队长：等第一轮心跳交换后再算，避免两边都以为自己是队长
    return api
  }

  function stop() {
    if (!started) return
    started = false
    post({ type: 'bye' })
    if (timer) clearInterval(timer)
    timer = null
    if (docHiddenHandler && typeof document !== 'undefined') document.removeEventListener('visibilitychange', docHiddenHandler)
    if (typeof window !== 'undefined') window.removeEventListener('focus', beat)
    docHiddenHandler = null
    ch.removeEventListener?.('message', onMessage)
    try { ch.close() } catch { /* ignore */ }
  }

  const api = {
    tabId,
    start,
    stop,
    isLeader,
    leader: leaderId,
    peers: () => live(),
    /** 把本地快照广播给同设备的其他标签页（不含自己） */
    broadcastSnapshot(bytes) {
      post({ type: 'snapshot', bytes: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes) })
    },
    onSnapshot(cb) {
      handlers.snapshot.add(cb)
      return () => handlers.snapshot.delete(cb)
    },
    onLeaderChange(cb) {
      handlers.leader.add(cb)
      return () => handlers.leader.delete(cb)
    },
    /** 只有队长才需要跑远端同步；非队长调用会被跳过 */
    async runIfLeader(fn) {
      if (!isLeader()) return { status: 'skipped', reason: 'not-leader', leader: leaderId() }
      return fn()
    },
  }
  return api
}
