// 视图模型：状态 → 面板字段。纯函数，不依赖 DOM。
import assert from 'node:assert/strict'
import test from 'node:test'

import { deriveView } from '../src/ui/syncStatusView.js'

const now = 1_700_000_000_000

test('UI：从未同步过 → 中性态，不假装成功', () => {
  const v = deriveView({ owner: '设备 A', phase: 'idle', lastSyncAt: null }, { now })
  assert.equal(v.tone, 'idle')
  assert.equal(v.label, '还没同步过')
  assert.equal(v.hint, null)
})

test('UI：同步成功 → 已同步，四项计数与存储方式都在', () => {
  const v = deriveView(
    { owner: '设备 A', phase: 'idle', mode: 'chunked', bytes: 1331, lastSyncAt: now - 2000, localChanges: 3, remoteChanges: 2, merges: 1, conflicts: 0, snapshotSha: 'abcdef1234567890' },
    { now },
  )
  assert.equal(v.tone, 'ok')
  assert.equal(v.label, '已同步')
  assert.deepEqual(v.items.map((i) => i.value), [3, 2, 1, 0])
  const mode = v.meta.find((m) => m.key === 'mode')
  assert.equal(mode.value, '分片 + manifest')
  assert.equal(v.meta.find((m) => m.key === 'sha').value, 'abcdef1234')
  assert.equal(v.meta.some((m) => m.key === 'owner'), false, '设备名只在头部出现一次')
})

test('UI：别人持租约 → 等一等，并点名是谁', () => {
  const v = deriveView({ owner: '设备 A', phase: 'busy', holder: { owner: '设备 B' }, busySkips: 2 }, { now })
  assert.equal(v.tone, 'wait')
  assert.equal(v.label, '别的设备在写')
  assert.match(v.hint, /设备 B/)
})

test('UI：错误 → 前缀错误码，长消息截断', () => {
  const long = 'x'.repeat(200)
  const v = deriveView({ phase: 'error', lastError: { code: 'PEER_ID_CONFLICT', message: long } }, { now })
  assert.equal(v.tone, 'bad')
  assert.match(v.hint, /^PEER_ID_CONFLICT：/)
  assert.ok(v.hint.length < 110, `hint 太长：${v.hint.length}`)
  assert.ok(v.hint.endsWith('…'))
})

test('UI：空闲但长时间没同步 → 提示轮询可能停了', () => {
  const v = deriveView({ phase: 'idle', lastSyncAt: now - 300_000 }, { now })
  assert.equal(v.tone, 'wait')
  assert.match(v.hint, /5 分钟前没同步过/)
})

test('UI：有冲突时冲突格变色', () => {
  const v = deriveView({ phase: 'idle', lastSyncAt: now, conflicts: 2 }, { now })
  assert.equal(v.items.find((i) => i.key === 'conflict').tone, 'bad')
})

test('UI：字节数按量级格式化', () => {
  const f = (n) => deriveView({ bytes: n }, { now }).meta.find((m) => m.key === 'bytes').value
  assert.equal(f(0), '—')
  assert.equal(f(512), '512 B')
  assert.equal(f(1331), '1.3 KB')
  assert.equal(f(1_500_000), '1.43 MB')
})

test('UI：退避 0 次时显示「—」，不占地方也不误导', () => {
  const v = deriveView({ phase: 'idle', lastSyncAt: now, retries: 0 }, { now })
  assert.equal(v.meta.find((m) => m.key === 'retry').value, '—')
  assert.equal(v.hint, null, '没退避也没错误就不该出提示')
})

test('UI：限流退避后失败 → 说清「退避几次、共等多久」，不只是甩一个错误码', () => {
  const v = deriveView({ phase: 'error', lastError: { code: 'RATE_LIMITED', message: 'API rate limit exceeded' }, retries: 3, retryWaitMs: 13_500 }, { now })
  assert.equal(v.tone, 'bad')
  assert.match(v.hint, /^RATE_LIMITED：/)
  assert.match(v.hint, /退避 3 次/)
  assert.match(v.hint, /共等 14 秒/, '13.5s 应四舍五入到 14 秒')
  assert.equal(v.meta.find((m) => m.key === 'retry').value, '3 次')
})

test('UI：没报错但确实让过（对方占租约）→ 也要说明，不能装作什么都没发生', () => {
  const v = deriveView({ phase: 'idle', lastSyncAt: now, retries: 2, retryWaitMs: 4500, retryCode: 'BUSY' }, { now })
  assert.equal(v.tone, 'ok')
  assert.match(v.hint, /让了 2 次/)
  assert.match(v.hint, /BUSY/)
  assert.equal(v.meta.find((m) => m.key === 'retry').value, '2 次')
})

test('UI：待推队列有货 → 面板显示「3 条」，并说明这些改动没丢', () => {
  const v = deriveView({ phase: 'idle', pending: 3, lastSyncAt: now }, { now })
  assert.equal(v.meta.find((m) => m.key === 'pending').value, '3 条')
  assert.match(v.hint, /3 条改动在队列里等推送/)
  assert.match(v.hint, /离线时等回网/)
})

test('UI：队列空 → 待推显示 —，不占一行废话', () => {
  const v = deriveView({ phase: 'idle', pending: 0, lastSyncAt: now }, { now })
  assert.equal(v.meta.find((m) => m.key === 'pending').value, '—')
  assert.equal(v.hint ?? null, null)
})

test('UI：报错时优先说错误，不被「待推几条」的提示盖掉', () => {
  const v = deriveView({ phase: 'error', pending: 2, lastError: { code: 'READBACK_MISMATCH', message: '读回校验不符' } }, { now })
  assert.match(v.hint, /READBACK_MISMATCH/)
  assert.equal(v.hint.includes('在队列里等推送'), false)
  assert.equal(v.meta.find((m) => m.key === 'pending').value, '2 条')
})

test('UI：本地快照写不进 → 红色提示「刷新可能丢改动」，比「同步慢」优先', () => {
  const v = deriveView({ phase: 'idle', lastSyncAt: now, localPersist: 'failed', localPersistBytes: 3_100_000, pending: 2 }, { now })
  assert.equal(v.tone, 'bad')
  assert.match(v.hint, /写不进 localStorage/)
  assert.match(v.hint, /刷新可能丢/)
  assert.equal(v.hint.includes('在队列里等推送'), false, '配额警告要压过「排队等推送」这句')
})

test('UI：提示条颜色分级——「排队/让过」是黄，「出错/存不下」才是红', () => {
  const pending = deriveView({ phase: 'idle', lastSyncAt: now, pending: 3 }, { now })
  assert.equal(pending.hintTone, 'wait')
  const error = deriveView({ phase: 'error', lastError: { code: 'READBACK_MISMATCH', message: '读回不符' } }, { now })
  assert.equal(error.hintTone, 'bad')
  const quota = deriveView({ phase: 'idle', lastSyncAt: now, localPersist: 'failed' }, { now })
  assert.equal(quota.hintTone, 'bad')
  const quiet = deriveView({ phase: 'idle', lastSyncAt: now }, { now })
  assert.equal(quiet.hintTone, null)
})

test('UI：多写者降级 → 红色提示，明确说 Gist 无 CAS 可能丢更新', () => {
  const v = deriveView(
    { phase: 'idle', lastSyncAt: now, degraded: true, degradedReason: '租约在短时间内于多个设备间易主', backend: 'gist', hasCas: false },
    { now },
  )
  assert.equal(v.tone, 'bad')
  assert.equal(v.hintTone, 'bad')
  assert.match(v.hint, /多写者/)
  assert.match(v.hint, /无 CAS/)
  assert.match(v.hint, /丢更新/)
})

test('UI：降级时若本轮同步已失败，错误信息仍然优先（不被降级提示盖掉）', () => {
  const v = deriveView(
    { phase: 'error', lastError: { code: 'READBACK_MISMATCH', message: '读回不符' }, degraded: true, degradedReason: 'x' },
    { now },
  )
  assert.match(v.hint, /READBACK_MISMATCH/)
  assert.equal(v.hint.includes('多写者'), false)
})

test('后端能力位：面板必须说清「这个后端有没有 CAS」', () => {
  const gist = deriveView({ backend: 'gist', hasCas: false, phase: 'idle', lastSyncAt: now }, { now })
  assert.equal(gist.meta.find((m) => m.key === 'backend').value, 'Gist · 租约（无 CAS）')
  const repo = deriveView({ backend: 'repo', hasCas: true, phase: 'idle', lastSyncAt: now }, { now })
  assert.equal(repo.meta.find((m) => m.key === 'backend').value, 'Git 仓库 · CAS 写前校验 · 免租约')
  const unknown = deriveView({ phase: 'idle', lastSyncAt: now }, { now })
  assert.equal(unknown.meta.find((m) => m.key === 'backend').value, '—', '不知道后端就别编名字')
})

