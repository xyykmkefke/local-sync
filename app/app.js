// 同步调试台：两个标签页改同一份文档，看它们怎么收敛。
// 三条通道同时演示：① BroadcastChannel 即时合并（零网络）② 本地存储当"云"（同步引擎走真代码）③ 可选真 Gist。
//
// 引擎可换：默认 Yjs（纯 JS、无 wasm），`?engine=loro` 或点标签栏切到 Loro（wasm 4.2MB，模板化数据更小）。
// 两家的二进制互不兼容，所以引擎还决定本地快照 key 与本地「云」的 key 前缀（见 src/engineSelect.js）。
// 两家的二进制互不兼容，所以引擎还决定本地快照 key 与本地「云」的 key 前缀（见 src/engineSelect.js）。
import { createLocalStorageBackend } from './localBackend.js'
import { createSync } from '../src/createSync.js'
import { createRetryLoop } from '../src/retry.js'
import { createTabLink } from '../src/tabs.js'
import { getOrCreatePeerId } from '../src/deviceId.js'
import { createGistBackend } from '../src/backends/gist.js'
import { createRepoBackend } from '../src/backends/repo.js'
import { defineSyncStatus } from '../src/ui/sync-status.js'
import { bytesToBase64, base64ToBytes } from '../src/base64.js'
import { createOutbox } from '../src/outbox.js'
import { resolveEngineName, engineSpec, docKeyFor, cloudPrefixFor, LEGACY_LORO_DOC_KEY } from '../src/engineSelect.js'

defineSyncStatus()

// 引擎解析顺序（实现在 src/engineSelect.js，有单测）：① `?engine=` ② 上次记住的选择
// ③ 本地已有 Loro 快照就继续用 Loro（换默认不能把老用户的文档变成空界面） ④ 默认 Yjs。
const params = new URLSearchParams(location.search)
const hasLoroSnapshot = (() => {
  try { return Boolean(localStorage.getItem(LEGACY_LORO_DOC_KEY)) } catch { return false }
})()
const ENGINE = resolveEngineName({
  param: params.get('engine'),
  stored: (() => { try { return localStorage.getItem('local-sync:engine') } catch { return null } })(),
  hasLoroSnapshot,
})
const ENGINE_SPEC = engineSpec(ENGINE)
// 动态 import：选 yjs 时就不该把 4.2MB wasm 拉下来，反过来也一样。
const adapterModule = ENGINE === 'yjs' ? await import('./yjsAdapter.js') : await import('./loroAdapter.js')

// 注意：peerId 必须「每标签页唯一」，不能用 localStorage 的设备级 id。
// 两个标签页若共用 peerId，各自产生操作后一同步就撞 op id（Loro 会抛 Every op id should be unique）。
// 所以这里用 sessionStorage：同一标签页刷新不变，两个标签页互不相同。
const peer = getOrCreatePeerId({ storage: sessionStorage, key: 'local-sync:tabPeerId' })
const owner = '本机·' + peer.peerId.toString(36).slice(-6)
const adapter = adapterModule.createAdapter(peer.peerId)
const localCloud = createLocalStorageBackend({ prefix: cloudPrefixFor(ENGINE) })

// 本地快照必须自己存一份：刷新后文档是空的，而 peerId 又沿用同一个，
// 这时先写新操作、再从远端拉同一 peer 的旧操作 → Loro 直接抛
// "Every op id should be unique. ID 0@<peer> has been used"（实测踩过）。
// 有了这份本地快照，刷新/断网重开都能先把文档恢复回来，再同步。
const DOC_KEY = docKeyFor(ENGINE)

// 待推队列：本地每改一次就记一条，离线时攒着、回网按序补推。
// 按引擎分开（两套数据空间不能共用一条队列，否则 ack 会把别人的条目吃掉）。
const outbox = createOutbox({ storage: localStorage, key: `local-sync:outbox:${ENGINE}` })
// 本地快照写不进去时的状态：以前是 catch 掉当没事（离线优先的 PWA 里这很危险——
// 改动只在内存里，一刷新就没了）。现在记下来给面板与 __app 读，并在恢复时清掉。
let localPersistFailed = false
let localPersistBytes = 0
function persistDoc() {
  const encoded = bytesToBase64(adapter.snapshot())
  try {
    localStorage.setItem(DOC_KEY, encoded)
    if (localPersistFailed) log('本地快照又能存下了（之前配额不够）')
    localPersistFailed = false
    localPersistBytes = encoded.length
  } catch (e) {
    localPersistBytes = encoded.length
    if (!localPersistFailed) {
      log(`本地快照写不进 localStorage（${e?.name ?? 'QuotaExceeded'}，约 ${Math.round(encoded.length / 1024)} KB）：刷新会丢未同步的改动，先让它同步成功`)
    }
    localPersistFailed = true
  }
  if (sync) {
    sync.status.localPersist = localPersistFailed ? 'failed' : 'ok'
    sync.status.localPersistBytes = localPersistBytes
  }
  refreshPanel()
}
function restoreDoc() {
  const saved = localStorage.getItem(DOC_KEY)
  if (!saved) return false
  try {
    adapter.apply(base64ToBytes(saved))
    return true
  } catch {
    return false
  }
}
restoreDoc()

const link = createTabLink({
  channelName: 'local-sync-console',
  tabId: peer.peerId.toString(36),
  staleMs: 10_000, // 后台标签页的心跳会被浏览器节流，判"走了"要宽松些
}).start()

const $ = (id) => document.getElementById(id)
const panel = $('panel')
let sync = null
let mutating = false

const refreshPanel = () => { if (sync && panel) panel.status = sync.status }

function log(msg) {
  const li = document.createElement('li')
  const t = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  li.innerHTML = `<time>${t}</time><span></span>`
  li.querySelector('span').textContent = msg
  const box = $('log')
  box.prepend(li)
  while (box.children.length > 30) box.lastElementChild.remove()
}

function commitAndShare(reason) {
  adapter.commit()
  persistDoc()
  link.broadcastSnapshot(adapter.snapshot())
  // 入队：不管有没有网，先把「这条改动还没推上去」记下来；drain 成功才 ack
  outbox.add(reason)
  reflectOutbox()
  render()
  log(reason)
  // ?auto=0 时连「写完就推」也关掉：验收脚本要自己决定什么时候写远端（否则配额会被悄悄烧掉）
  if (autoSync && link.isLeader()) queueSync()
}

function render() {
  const items = adapter.items().sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
  $('count').textContent = `${items.length} 条`
  const ul = $('items')
  ul.innerHTML = ''
  if (!items.length) {
    ul.innerHTML = '<li class="empty">还没内容，上面输入框加一条</li>'
    return
  }
  for (const it of items) {
    const li = document.createElement('li')
    const txt = document.createElement('span')
    txt.className = 'txt'
    // 长文本（比如 90 万字符的记录）不能整段塞进 DOM：会把一行顶出横向滚动、拖慢渲染。
    // 列表里只显示开头，全文放 title，点「改」时 prompt 里仍是完整内容。
    const full = String(it.text ?? '')
    const shown = full.length > 120 ? full.slice(0, 120) + `…（共 ${full.length} 字符）` : full
    txt.textContent = shown || '(空)'
    if (full.length > 120) txt.title = full
    const meta = document.createElement('span')
    meta.className = 'meta'
    meta.textContent = it.at ? new Date(it.at).toLocaleTimeString('zh-CN', { hour12: false }) : ''
    const edit = document.createElement('button')
    edit.textContent = '改'
    edit.onclick = () => {
      const next = prompt('改成什么？', it.text ?? '')
      if (next == null) return
      // LoroMap.get() 拿回来的是值快照，不是可写的子 map，所以整条重设
      adapter.put(it.id, { text: next, at: it.at ?? Date.now() })
      commitAndShare('改了一条')
    }
    const del = document.createElement('button')
    del.textContent = '删'
    del.onclick = () => {
      adapter.remove(it.id)
      commitAndShare('删了一条')
    }
    li.append(txt, meta, edit, del)
    ul.appendChild(li)
  }
}

function renderWho() {
  const peers = link.peers()
  const role = link.isLeader() ? '队长（负责远端）' : '跟随（远端交给队长）'
  $('who').textContent = `标签页 ${peer.peerId.toString(36).slice(-6)} · 同伴 ${Math.max(0, peers.length - 1)} · ${role}`
  $('role').textContent = `${peers.length} 个标签页`
  const tag = $('engineTag')
  if (tag) {
    tag.textContent = `引擎 ${ENGINE_SPEC.short}`
    tag.title = ENGINE_SPEC.label + ' · 点击切换（换引擎会换一套独立数据，原来的内容不会丢，只是互不相通）'
  }
}

// 点引擎标签就切到另一家并重开：两套引擎的字节互不兼容，不能热替换。
$('engineTag').onclick = () => {
  const next = ENGINE === 'yjs' ? 'loro' : 'yjs'
  localStorage.setItem('local-sync:engine', next)
  log(`切到 ${next} 引擎，正在重开…`)
  setTimeout(() => location.reload(), 200)
}

// 分片阈值可以从 URL 调：?chunk=20000 强制走进分片模式（验收脚本用它造真正的多分片场景）。
// 默认 50,000 是为了让演示里随便写几万字就能看到分片，而不是等快照长到 300k。
const CHUNK_CHARS = (() => {
  const n = Number(new URLSearchParams(location.search).get('chunk'))
  return Number.isFinite(n) && n > 1000 ? n : 50_000
})()

function buildSync(backend) {
  if (sync) sync.stop()
  sync = createSync({ adapter, backend, owner, confirmMs: 200, chunkChars: CHUNK_CHARS })
  panel.bind(sync, { intervalMs: 600 })
  reflectOutbox()
  $('backendName').textContent =
    backend.kind === 'gist' ? `Gist ${backend.gistId.slice(0, 8)}…`
      : backend.kind === 'repo' ? `仓库 ${backend.owner ?? ''}/${backend.repo ?? ''}`
        : '本地存储'
  log(`后端切到 ${backend.kind}（${backend.hasCas ? '有 CAS' : '无 CAS，租约兜底'}；分片阈值 ${CHUNK_CHARS.toLocaleString()} 字符）`)
  return sync
}

buildSync(localCloud)

let syncTimer = null
let drainingNow = false
let drainTimer = null
let drainFailures = 0

// 别人正握着租约时不要立刻放弃：真实用法里对方几秒内就会释放。
// （实测：另一台设备同步的瞬间撞上，busy 会一直占到对方 TTL 结束）
// 同样要退避的还有 GitHub 的并发限流（403 Rate limited）与 gist 并发写冲突（409）。

// 重试策略在 src/retry.js 里（有单测），这里只负责把结果接进界面。
// 为什么必须退避：GitHub 的 secondary 限流按「内容创建频率」算，1.5s 一次猛试只会把窗口越撑越长。
const syncLoop = createRetryLoop({
  run: async () => {
    try {
      return await sync.syncOnce()
    } catch (e) {
      return { status: 'error', error: e }
    }
  },
  sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
  tries: 6,
  onRetry: ({ result, waitMs }) => {
    // 把「退避了几次」写进 status：面板要能回答「我是该再点一次，还是等它自己好」
    retry.view.count++
    retry.view.code = result.status === 'busy' ? 'BUSY' : (result.error?.code ?? 'UNKNOWN')
    retry.view.waitMs += waitMs
    log(`先让一让（${result.status === 'busy' ? '租约在 ' + (result.holder?.owner ?? result.holder) + ' 手上' : result.error?.code}），${Math.round(waitMs / 1000)}s 后重试`)
  },
})

// 一轮同步开始清零；面板读的是 retry.view（同步结束时把最终值留在 status 上，方便回看）
const retry = { view: { count: 0, code: null, waitMs: 0 } }

async function syncWithRetry() {
  retry.view = { count: 0, code: null, waitMs: 0 }
  const r = await syncLoop()
  if (sync) {
    sync.status.retries = retry.view.count
    sync.status.retryCode = retry.view.code
    sync.status.retryWaitMs = retry.view.waitMs
  }
  return r
}

// 队列的可见部分：把「待推几条 / 最早一条排了多久」写进 status，面板与 __app 都能读
function reflectOutbox() {
  if (sync) {
    sync.status.pending = outbox.size()
    sync.status.pendingSince = outbox.span()?.first ?? null
  }
  refreshPanel()
}

// 排一轮推送（去抖 400ms）；真正的推送在 drain 里
function queueSync(delayMs = 400) {
  clearTimeout(syncTimer)
  syncTimer = setTimeout(() => { drain() }, delayMs)
}

/**
 * 按序把队列推上去。
 * - 离线：一次都不发请求（以前是每次编辑都打 6 轮退避，纯烧通知/配额），队列留着等 online；
 * - 有网：一次 syncOnce 的快照已包含全部本地状态，成功就按序 ack 掉整批；
 * - 失败：队列原样保留（顺序不乱、内容不丢），自己按退避再排一轮，不依赖「用户再编辑一次」。
 */
async function drain() {
  if (drainingNow) return { status: 'skipped', reason: 'draining' }
  const queued = outbox.size()
  if (!queued) {
    // 没有待推也别空打一次请求：只有被人显式点「同步」时才强制走一遍（forceDrain 见下）
    return { status: 'skipped', reason: 'empty' }
  }
  if (!navigator.onLine) {
    reflectOutbox()
    log(`离线：${queued} 条改动已排队，回网按序补推`)
    return { status: 'offline', pending: queued }
  }

  drainingNow = true
  try {
    const r = await syncWithRetry()
    log(`同步：${r.status}${r.changed ? '（有改动）' : ''}${r.reason ? ' / ' + r.reason : ''}${r.error ? ' / ' + (r.error.code ?? r.error.message) : ''}`)
    if (r.error?.code === 'PEER_ID_CONFLICT') log('本地文档与远端用了同一个 peerId，点「重置本地文档」重建一个 peerId 再同步')

    if (r.status === 'synced') {
      const acked = outbox.ack(outbox.size())
      drainFailures = 0
      if (acked.length) log(`回网补齐：${acked.length} 条待推改动已按序推上去`)
    } else {
      // busy（别人在写）也算没推上去：队列必须留着，否则改动就被「ack 掉了但没真的写」
      drainFailures++
      if (outbox.size()) {
        const wait = Math.min(60_000, 5_000 * 2 ** Math.min(drainFailures - 1, 4))
        clearTimeout(drainTimer)
        drainTimer = setTimeout(() => { drain() }, wait)
        log(`这轮没推上去（${r.reason ?? r.error?.code ?? r.status}），${outbox.size()} 条留在队列，${Math.round(wait / 1000)}s 后再试`)
      }
    }
    persistDoc()
    render()
    return r
  } finally {
    drainingNow = false
    reflectOutbox()
  }
}

// 手动点「同步一次」：即使队列是空的也要跑一轮（用户想看远端有没有新东西）
async function forceDrain() {
  if (drainingNow) return { status: 'skipped', reason: 'draining' }
  drainingNow = true
  try {
    const r = await syncWithRetry()
    log(`同步：${r.status}${r.changed ? '（有改动）' : ''}${r.reason ? ' / ' + r.reason : ''}${r.error ? ' / ' + (r.error.code ?? r.error.message) : ''}`)
    if (r.status === 'synced') {
      const acked = outbox.ack(outbox.size())
      if (acked.length) log(`回网补齐：${acked.length} 条待推改动已按序推上去`)
    }
    persistDoc()
    render()
    return r
  } finally {
    drainingNow = false
    reflectOutbox()
  }
}

// 收到同设备其它标签页的快照：直接应用（不经过服务器）
link.onSnapshot(({ bytes, from }) => {
  if (mutating) return
  try {
    adapter.apply(bytes)
    persistDoc()
    render()
    log(`收到标签页 ${from} 的改动`)
  } catch (e) {
    log(`应用同伴快照失败：${e.code ?? e.message}`)
  }
})
link.onLeaderChange(({ isLeader, leader }) => {
  renderWho()
  log(isLeader ? '本标签页接管远端同步' : `远端由 ${leader} 负责`)
})

// ?auto=0 关掉队长的定时自动同步（自动化测试用，避免自己把自己打上 GitHub 限流）
const autoSync = new URLSearchParams(location.search).get('auto') !== '0'
setInterval(() => {
  renderWho()
  // 轮询用 forceDrain：队列空也要跑一轮，否则拉不到远端的新改动
  if (autoSync && link.isLeader()) forceDrain()
}, 8000)

$('addBtn').onclick = () => {
  const text = $('newText').value.trim()
  if (!text) return
  const id = 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  mutating = true
  adapter.put(id, { text, at: Date.now() })
  mutating = false
  $('newText').value = ''
  commitAndShare('加了一条')
}

$('newText').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('addBtn').click() })

$('syncBtn').onclick = () => forceDrain()

$('useLocal').onclick = () => { $('gistBox').hidden = true; buildSync(localCloud); forceDrain() }
$('useGist').onclick = () => { $('gistBox').hidden = false; $('repoBox').hidden = true }
$('useRepo').onclick = () => { $('repoBox').hidden = false; $('gistBox').hidden = true }

const saved = JSON.parse(localStorage.getItem('local-sync:gist') || '{}')
if (saved.token) $('token').value = saved.token
if (saved.gistId) $('gistId').value = saved.gistId

$('saveGist').onclick = () => {
  const token = $('token').value.trim()
  const gistId = $('gistId').value.trim()
  if (!token || !gistId) return log('token 和 gist id 都要填')
  localStorage.setItem('local-sync:gist', JSON.stringify({ token, gistId }))
  const backend = createGistBackend({ gistId, token })
  buildSync(backend)
  // ?auto=0 时连接完不立刻写：验收脚本要先看清旧的远端状态，再决定点哪一步。
  // 真用户没人会带这个参数，所以默认行为不变。
  if (autoSync) forceDrain()
}

// 仓库后端：同一份快照放进自己的私有仓库（Contents API），写侧有真 CAS
const savedRepo = JSON.parse(localStorage.getItem('local-sync:repo') || '{}')
if (savedRepo.owner) $('repoOwner').value = savedRepo.owner
if (savedRepo.repo) $('repoName').value = savedRepo.repo
if (savedRepo.branch) $('repoBranch').value = savedRepo.branch
if (savedRepo.basePath) $('repoBasePath').value = savedRepo.basePath
if (savedRepo.token) $('repoToken').value = savedRepo.token

function repoConfigFromForm() {
  const owner = $('repoOwner').value.trim()
  const repo = $('repoName').value.trim()
  const branch = $('repoBranch').value.trim() || 'main'
  const basePath = $('repoBasePath').value.trim()
  const token = $('repoToken').value.trim()
  return { owner, repo, branch, basePath, token }
}

$('saveRepo').onclick = () => {
  const cfg = repoConfigFromForm()
  if (!cfg.owner || !cfg.repo || !cfg.token) return log('owner、repo、token 都要填（分支不填按 main）')
  localStorage.setItem('local-sync:repo', JSON.stringify(cfg))
  const backend = createRepoBackend(cfg)
  buildSync(backend)
  log(`仓库后端：${cfg.owner}/${cfg.repo}@${cfg.branch}${cfg.basePath ? ' · ' + cfg.basePath + '/' : ''}（写侧有 CAS）`)
  if (autoSync) forceDrain()
}

$('clearBtn').onclick = async () => {
  await localCloud.clear()
  log('已清空本地「云」（本地文档还在，下次同步会重新写上去）')
}

// 撞上 PEER_ID_CONFLICT 时的逃生口：丢掉本地快照 + 换一个新 peerId 重开
$('resetDoc').onclick = () => {
  localStorage.removeItem(DOC_KEY)
  sessionStorage.removeItem('local-sync:tabPeerId')
  log('已重置本地文档与 peerId，正在重开…')
  location.reload()
}

render()
renderWho()
// 刷新后队列还在：先把「还有几条没推上去」显示出来，再决定要不要推
reflectOutbox()
if (outbox.size()) log(`本地队列里还有 ${outbox.size()} 条待推改动（上次没推完）`)
log(`本标签页 peerId=${peer.peerId}${peer.created ? '（新生成）' : '（沿用）'}`)
log(`引擎 ${ENGINE_SPEC.short}：${ENGINE_SPEC.label}${ENGINE_SPEC.needsWasm ? '（首次打开要取 4.2MB wasm）' : '（离线只依赖脚本缓存）'}`)

// 给自动化脚本用的最小钩子（不参与业务逻辑）
window.__app = {
  peerId: peer.peerId,
  engine: ENGINE,
  engineNeedsWasm: ENGINE_SPEC.needsWasm,
  items: () => adapter.items().map((i) => i.text),
  add: (text) => {
    $('newText').value = text
    $('addBtn').click()
  },
  syncOnce: async () => {
    const r = await forceDrain() // 手动一轮（含队列 ack）
    refreshPanel()
    render()
    return r
  },
  // 待推队列：验收脚本要断言「离线攒了几条、回网清成几条」
  pending: () => outbox.size(),
  outboxItems: () => outbox.list(),
  drain: () => drain(),
  // 验收脚本要造「本地配额满」的场景：在页面里生成大文本再走真实 commitAndShare
  addGenerated: (text) => {
    mutating = true
    adapter.put('i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), { text, at: Date.now() })
    mutating = false
    commitAndShare('加了一条大记录')
    return text.length
  },
  repersist: () => { persistDoc(); return { localPersist: sync.status.localPersist, bytes: sync.status.localPersistBytes } },
  peers: () => link.peers(),
  rawSync: async () => {
    const r = await sync.syncOnce() // 不重试，自动化测试用来数尝试次数
    log(`同步：${r.status}${r.changed ? '（有改动）' : ''}${r.reason ? ' / ' + r.reason : ''}${r.error ? ' / ' + (r.error.code ?? r.error.message) : ''}`)
    if (r.status === 'synced') outbox.ack(outbox.size())
    persistDoc()
    refreshPanel()
    render()
    return r
  },
  status: () => ({ ...sync.status, lastError: sync.status.lastError ? { code: sync.status.lastError.code } : null }),
  // 后端请求计数（gist 后端有 stats）：验「浏览器到底是走 raw 还是读了截断内容」
  stats: () => (sync.backend?.stats ? { ...sync.backend.stats } : null),
  // 只读远端（不拿租约、不写）：验 raw/分片读取用，避免验收时往别人的 gist 写租约
  readRemote: async () => {
    const r = await sync.store.read()
    if (!r) return null
    adapter.apply(r.bytes)
    persistDoc()
    log(`只读拉取：${r.mode}，${r.bytes.length} 字节（未写远端）`)
    refreshPanel()
    render()
    return { mode: r.mode, bytes: r.bytes.length, sha: r.sha, items: adapter.items().map((i) => i.text) }
  },
  chunkChars: CHUNK_CHARS,
  leader: () => link.isLeader(),
  ready: true,
}

// 断网/回网：断网时照常写本地（CRDT 不需要服务器），改动进队列；回网立刻按序补推
function wireNetwork() {
  const online = navigator.onLine
  document.body.classList.toggle('offline', !online)
  const tag = $('net')
  if (tag) tag.hidden = online
  if (!online) {
    log(`网络断了：改动照常写本地并进队列${outbox.size() ? `（现在 ${outbox.size()} 条待推）` : ''}，回网按序补推`)
  }
  reflectOutbox()
}
window.addEventListener('offline', wireNetwork)
window.addEventListener('online', () => {
  document.body.classList.remove('offline')
  const tag = $('net')
  if (tag) tag.hidden = true
  log(`网络回来了，开始按序补推${outbox.size() ? `（${outbox.size()} 条）` : ''}`)
  forceDrain()
})
wireNetwork()

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {})
}
