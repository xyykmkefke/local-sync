// 同步调试台：两个标签页改同一份 Loro 文档，看它们怎么收敛。
// 三条通道同时演示：① BroadcastChannel 即时合并（零网络）② 本地存储当"云"（同步引擎走真代码）③ 可选真 Gist。
import { BrowserLoroAdapter } from './loroAdapter.js'
import { createLocalStorageBackend } from './localBackend.js'
import { createSync } from '../src/createSync.js'
import { createTabLink } from '../src/tabs.js'
import { getOrCreatePeerId } from '../src/deviceId.js'
import { createGistBackend } from '../src/backends/gist.js'
import { defineSyncStatus } from '../src/ui/sync-status.js'
import { bytesToBase64, base64ToBytes } from '../src/base64.js'

defineSyncStatus()

// 注意：peerId 必须「每标签页唯一」，不能用 localStorage 的设备级 id。
// 两个标签页若共用 peerId，各自产生操作后一同步就撞 op id（Loro 会抛 Every op id should be unique）。
// 所以这里用 sessionStorage：同一标签页刷新不变，两个标签页互不相同。
const peer = getOrCreatePeerId({ storage: sessionStorage, key: 'local-sync:tabPeerId' })
const adapter = new BrowserLoroAdapter(peer.peerId)
const localCloud = createLocalStorageBackend()
const owner = '本机·' + peer.peerId.toString(36).slice(-6)

// 本地快照必须自己存一份：刷新后文档是空的，而 peerId 又沿用同一个，
// 这时先写新操作、再从远端拉同一 peer 的旧操作 → Loro 直接抛
// "Every op id should be unique. ID 0@<peer> has been used"（实测踩过）。
// 有了这份本地快照，刷新/断网重开都能先把文档恢复回来，再同步。
const DOC_KEY = 'local-sync:doc'
function persistDoc() {
  try {
    localStorage.setItem(DOC_KEY, bytesToBase64(adapter.snapshot()))
  } catch {
    /* 存不下就算了，不影响内存里的文档 */
  }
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
  adapter.doc.commit()
  persistDoc()
  link.broadcastSnapshot(adapter.snapshot())
  render()
  log(reason)
  if (link.isLeader()) queueSync()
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
    txt.textContent = it.text ?? '(空)'
    const meta = document.createElement('span')
    meta.className = 'meta'
    meta.textContent = it.at ? new Date(it.at).toLocaleTimeString('zh-CN', { hour12: false }) : ''
    const edit = document.createElement('button')
    edit.textContent = '改'
    edit.onclick = () => {
      const next = prompt('改成什么？', it.text ?? '')
      if (next == null) return
      // LoroMap.get() 拿回来的是值快照，不是可写的子 map，所以整条重设
      adapter.doc.getMap('items').set(it.id, { text: next, at: it.at ?? Date.now() })
      commitAndShare('改了一条')
    }
    const del = document.createElement('button')
    del.textContent = '删'
    del.onclick = () => {
      adapter.doc.getMap('items').delete(it.id)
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
}

function buildSync(backend) {
  if (sync) sync.stop()
  sync = createSync({ adapter, backend, owner, confirmMs: 200, chunkChars: 50_000 })
  panel.bind(sync, { intervalMs: 600 })
  $('backendName').textContent = backend.kind === 'gist' ? `Gist ${backend.gistId.slice(0, 8)}…` : '本地存储'
  log(`后端切到 ${backend.kind}`)
  return sync
}

buildSync(localCloud)

let syncTimer = null
let pending = false

// 别人正握着租约时不要立刻放弃：真实用法里对方几秒内就会释放。
// （实测：另一台设备同步的瞬间撞上，busy 会一直占到对方 TTL 结束）
// 同样要退避的还有 GitHub 的并发限流（403 Rate limited）与 gist 并发写冲突（409）。
const RETRYABLE = new Set(['RATE_LIMITED', 'GIST_CONFLICT', 'LEASE_LOST'])

async function syncWithRetry({ tries = 6, waitMs = 1500 } = {}) {
  for (let i = 0; i < tries; i++) {
    let r
    try {
      r = await sync.syncOnce()
    } catch (e) {
      r = { status: 'error', error: e }
    }
    const code = r.error?.code
    const retry = (r.status === 'busy' && r.reason === 'held-by-other') || (r.status === 'error' && RETRYABLE.has(code))
    if (retry && i < tries - 1) {
      // 退避而不是死磕：GitHub 的 secondary 限流是按「内容创建频率」算的，
      // 1.5s 一次重试只会把窗口越撑越长，所以用指数退避（服务端给了 Retry-After 就听它的）。
      const base = code === 'RATE_LIMITED' ? 5000 : waitMs
      const wait = r.error?.retryAfterMs || Math.min(base * 2 ** i, 60_000)
      log(`先让一让（${r.status === 'busy' ? '租约在 ' + (r.holder?.owner ?? r.holder) + ' 手上' : code}），${Math.round(wait / 1000)}s 后重试`)
      await new Promise((res) => setTimeout(res, wait))
      continue
    }
    return r
  }
  return { status: 'busy', reason: 'held-by-other' }
}

function queueSync() {
  if (pending) return
  pending = true
  clearTimeout(syncTimer)
  syncTimer = setTimeout(async () => {
    pending = false
    const r = await syncWithRetry()
    log(`同步：${r.status}${r.changed ? '（有改动）' : ''}${r.reason ? ' / ' + r.reason : ''}${r.error ? ' / ' + (r.error.code ?? r.error.message) : ''}`)
    if (r.error?.code === 'PEER_ID_CONFLICT') log('本地文档与远端用了同一个 peerId，点「重置本地文档」重建一个 peerId 再同步')
    persistDoc()
    refreshPanel()
    render()
  }, 400)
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
  if (autoSync && link.isLeader()) queueSync()
}, 8000)

$('addBtn').onclick = () => {
  const text = $('newText').value.trim()
  if (!text) return
  const id = 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  mutating = true
  adapter.doc.getMap('items').set(id, { text, at: Date.now() })
  mutating = false
  $('newText').value = ''
  commitAndShare('加了一条')
}

$('newText').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('addBtn').click() })

$('syncBtn').onclick = () => queueSync()

$('useLocal').onclick = () => { $('gistBox').hidden = true; buildSync(localCloud); queueSync() }
$('useGist').onclick = () => { $('gistBox').hidden = false }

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
  queueSync()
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
log(`本标签页 peerId=${peer.peerId}${peer.created ? '（新生成）' : '（沿用）'}`)

// 给自动化脚本用的最小钩子（不参与业务逻辑）
window.__app = {
  peerId: peer.peerId,
  items: () => adapter.items().map((i) => i.text),
  add: (text) => {
    $('newText').value = text
    $('addBtn').click()
  },
  syncOnce: async () => {
    const r = await syncWithRetry()
    refreshPanel()
    render()
    return r
  },
  peers: () => link.peers(),
  rawSync: async () => {
    const r = await sync.syncOnce() // 不重试，自动化测试用来数尝试次数
    log(`同步：${r.status}${r.changed ? '（有改动）' : ''}${r.reason ? ' / ' + r.reason : ''}${r.error ? ' / ' + (r.error.code ?? r.error.message) : ''}`)
    persistDoc()
    refreshPanel()
    render()
    return r
  },
  status: () => ({ ...sync.status, lastError: sync.status.lastError ? { code: sync.status.lastError.code } : null }),
  leader: () => link.isLeader(),
  ready: true,
}

// 断网/回网：断网时照常写本地（CRDT 不需要服务器），回网立刻补一次同步
function wireNetwork() {
  const online = navigator.onLine
  document.body.classList.toggle('offline', !online)
  const tag = $('net')
  if (tag) tag.hidden = online
  if (!online) log('网络断了：改动照常写在本地，回网再推')
}
window.addEventListener('offline', wireNetwork)
window.addEventListener('online', () => {
  document.body.classList.remove('offline')
  const tag = $('net')
  if (tag) tag.hidden = true
  log('网络回来了，补一次同步')
  queueSync()
})
wireNetwork()

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {})
}
