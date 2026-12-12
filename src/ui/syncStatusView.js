// 纯函数视图模型：把 createSync 的 status 变成可渲染的字段。
// 不碰 DOM，方便在 Node 里断言（UI 逻辑和样式分开，改样式不会动语义）。
const PHASES = {
  idle: { tone: 'ok', label: '已同步' },
  acquiring: { tone: 'busy', label: '抢租约中' },
  merging: { tone: 'busy', label: '合并中' },
  uploading: { tone: 'busy', label: '上传中' },
  busy: { tone: 'wait', label: '别的设备在写' },
  error: { tone: 'bad', label: '同步失败' },
}

const fmtBytes = (n) => {
  if (!n) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

const fmtAgo = (ts, now = Date.now()) => {
  if (!ts) return '从未'
  const s = Math.max(0, Math.round((now - ts) / 1000))
  if (s < 5) return '刚刚'
  if (s < 60) return `${s} 秒前`
  if (s < 3600) return `${Math.round(s / 60)} 分钟前`
  return `${Math.round(s / 3600)} 小时前`
}

// 后端名字只在面板上用，写成人话；未知的 kind 直接显示原值（不编）
const BACKEND_LABELS = {
  gist: 'Gist',
  repo: 'Git 仓库',
  file: '本地文件',
  localStorage: '浏览器本地存储',
  memory: '内存',
  fake: '测试替身',
}

export function deriveView(status = {}, { now = Date.now(), staleMs = 120_000 } = {}) {
  const phase = PHASES[status.phase] || { tone: 'idle', label: String(status.phase ?? '空闲') }
  let tone = phase.tone
  let label = phase.label
  let hint = null
  // 提示条的颜色：只有「真出错 / 真存不下」才是红；「排队等推送」「让过几次」是黄，别吓人
  let hintTone = 'bad'

  // 空闲但很久没同步成功 → 提示可能没在跑
  if (status.phase === 'idle' && status.lastSyncAt && now - status.lastSyncAt > staleMs) {
    tone = 'wait'
    hintTone = 'wait'
    hint = `${fmtAgo(status.lastSyncAt, now)}没同步过，轮询可能停了`
  }
  if (status.phase === 'idle' && !status.lastSyncAt) {
    tone = 'idle'
    label = '还没同步过'
  }
  if (status.phase === 'busy' && status.holder?.owner) {
    hintTone = 'wait'
    hint = `${status.holder.owner} 正持有租约，本次跳过（不写、不丢数据）`
  }

  const err = status.lastError
  if (err) {
    tone = 'bad'
    const base = err.code ? `${err.code}：${trim(err.message)}` : trim(String(err.message ?? err))
    const retried = status.retries ?? 0
    hint = retried
      ? `${base}（本轮已退避 ${retried} 次、共等 ${Math.round((status.retryWaitMs ?? 0) / 1000)} 秒）`
      : base
  }
  // 没有错误但确实退避过（比如对方占着租约）：也要说清楚，否则用户以为「什么都没发生」
  if (!err && (status.retries ?? 0) > 0) {
    hintTone = 'wait'
    hint = `这一轮让了 ${status.retries} 次（共等 ${Math.round((status.retryWaitMs ?? 0) / 1000)} 秒）${status.retryCode ? '，原因 ' + status.retryCode : ''}`
  }
  // 本地快照写不进 localStorage：数据只在内存里，刷新就没了——这比「同步慢」严重，必须显眼
  if (!err && status.localPersist === 'failed') {
    tone = 'bad'
    hint = `本地快照写不进 localStorage（约 ${Math.round((status.localPersistBytes ?? 0) / 1024)} KB）：刷新可能丢未同步的改动，先让它同步成功`
  }

  // 有排队但没报错：告诉用户「这些改动没丢，在等推送」
  if (!err && !hint && (status.pending ?? 0) > 0) {
    hintTone = 'wait'
    hint = `${status.pending} 条改动在队列里等推送（离线时等回网，失败会自动重试）`
  }

  const requests = status.requests ?? 0
  // 后端能力位：无 CAS 的后端，双写只能靠「租约 + 读回」，那个极小窗口是客观存在的。
  // 这句话必须出现在面板上——否则用户以为「同步成功」等于「绝不覆盖」，那正是丢库的来源。
  const backendLabel = BACKEND_LABELS[status.backend] ?? null
  const guard = backendLabel
    ? status.hasCas
      ? 'CAS 写前校验 · 免租约'
      : '租约（无 CAS）'
    : '—'
  // 多写者降级：无 CAS 后端检测到并发写迹象时，面板必须红字说清「可能丢更新、请换后端」。
  // 优先级高于「排队/让过」这类黄提示；但若本轮已同步失败（有 lastError），错误信息优先。
  if (status.degraded && !err) {
    tone = 'bad'
    hintTone = 'bad'
    hint = `检测到多写者并发：${status.degradedReason || '当前后端无 CAS'}；当前后端无 CAS，可能丢更新，请改用 Git 仓库后端`
  }

  const items = [
    { key: 'local', label: '本地改动', value: status.localChanges ?? 0, tone: 'local' },
    { key: 'remote', label: '远端改动', value: status.remoteChanges ?? 0, tone: 'remote' },
    { key: 'merged', label: '已合并', value: status.merges ?? 0, tone: 'merged' },
    { key: 'conflict', label: '冲突', value: status.conflicts ?? 0, tone: status.conflicts ? 'bad' : 'none' },
  ]

  return {
    tone,
    label,
    hint,
    hintTone: hint ? hintTone : null,
    items,
    meta: [
      { key: 'backend', label: '后端', value: backendLabel ? `${backendLabel} · ${guard}` : '—' },
      { key: 'mode', label: '存储', value: status.mode === 'chunked' ? '分片 + manifest' : status.mode === 'single' ? '单文件' : '—' },
      { key: 'bytes', label: '快照', value: fmtBytes(status.bytes) },
      { key: 'requests', label: '请求数', value: requests ? String(requests) : '—' },
      { key: 'pending', label: '待推', value: status.pending ? `${status.pending} 条` : '—' },
      { key: 'retry', label: '退避', value: status.retries ? `${status.retries} 次` : '—' },
      { key: 'last', label: '上次同步', value: fmtAgo(status.lastSyncAt, now) },
      { key: 'sha', label: '指纹', value: status.snapshotSha ? status.snapshotSha.slice(0, 10) : '—' },
    ],
  }
}

const trim = (s, n = 90) => {
  const one = String(s).replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}

