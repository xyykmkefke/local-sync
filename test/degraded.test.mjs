// P0-2：无 CAS 后端的多写者冲突显式报错（不静默降级）。
// 目标：不改变默认同步行为（不自动切后端、单写者成功语义不变），只增加 status.degraded + 返回体 warn 的可见性。
import assert from 'node:assert/strict'
import test from 'node:test'

import { createLoroAdapter } from '../src/doc/loro.js'
import { createFakeBackend } from '../src/backends/fake.js'
import { createSync } from '../src/createSync.js'

const noSleep = () => new Promise((r) => setTimeout(r, 5))
const make = (backend, owner) =>
  createSync({ adapter: createLoroAdapter(owner.length + 30), backend, owner, confirmMs: 10, sleep: noSleep })

test('D1：非 CAS 后端预埋版本冲突 → status.degraded=true 且返回体出现 warn', async () => {
  const backend = createFakeBackend()
  const sync = make(backend, 'device-a')
  sync.adapter.doc.getMap('ledger').set('k1', { title: '并发写' })
  sync.adapter.doc.commit()

  // 预埋一次 409/版本冲突：fake 后端的 writeMany 会抛出 VERSION_CONFLICT
  backend.failNextWrites({ code: 'VERSION_CONFLICT', message: 'conflict' })

  const r1 = await sync.syncOnce()
  assert.equal(sync.status.conflicts, 1, '冲突被如实计数，不静默吞掉')
  assert.equal(sync.status.degraded, true, '无 CAS 后端出现冲突必须显式降级')
  assert.ok(sync.status.degradedReason, '降级必须带原因')
  assert.ok(r1.warn, '返回体必须带 warn，绝不静默')
  assert.equal(r1.warn.code, 'DEGRADED_MULTI_WRITER')
  assert.match(r1.warn.message, /无 CAS|丢更新/)

  // 冲突迹象在窗口内保持可见：即便下一轮同步成功，也不能悄悄把降级收回去
  const r2 = await sync.syncOnce()
  assert.equal(r2.status, 'synced')
  assert.equal(sync.status.degraded, true, '迹象窗口内保持 degraded')
  assert.ok(r2.warn, '后续成功的这一轮也要带 warn，继续提醒')
})

test('D2：单写者正常同步 → degraded=false 且无 warn（成功语义不变）', async () => {
  const backend = createFakeBackend()
  const sync = make(backend, 'device-a')
  sync.adapter.doc.getMap('ledger').set('k1', { title: '正常单写' })
  sync.adapter.doc.commit()

  const r = await sync.syncOnce()
  assert.equal(r.status, 'synced')
  assert.equal(sync.status.degraded, false)
  assert.equal(sync.status.degradedReason, null)
  assert.equal('warn' in r, false, '单写者不该冒 warn，避免误报')
})

test('D3：旧调用方只读旧字段 → 行为不变（向后兼容）', async () => {
  const backend = createFakeBackend()
  const sync = make(backend, 'device-a')
  sync.adapter.doc.getMap('ledger').set('k1', { title: '兼容' })
  sync.adapter.doc.commit()

  // 旧调用方的写法：只解构既有字段，不读新增的 warn / degraded
  const { status, changed, sha, mode } = await sync.syncOnce()
  assert.equal(status, 'synced')
  assert.equal(changed, true)
  assert.equal(typeof sha, 'string')
  assert.equal(mode, 'single')
  // 新增字段只是附加，旧逻辑忽略它照常工作
  assert.equal(sync.status.degraded, false)
})

test('D4：租约短时间内于多个设备间易主 → degraded=true（反复易主信号）', async () => {
  const backend = createFakeBackend()
  const sync = make(backend, 'device-a')

  const writeLease = async (owner) => {
    const cur = backend.snapshot()['lease.json']
    await backend.write(
      'lease.json',
      JSON.stringify({ owner, nonce: 'n-' + owner, expiresAt: 9e15, snapshotSha: null }),
      { baseSha: cur?.sha ?? null },
    )
  }

  await writeLease('device-b')
  const r1 = await sync.syncOnce() // 被 device-b 占着 → busy
  assert.equal(r1.status, 'busy')

  await writeLease('device-c')
  const r2 = await sync.syncOnce() // 换成 device-c 占着 → busy，且两轮不同持租者
  assert.equal(r2.status, 'busy')

  assert.equal(sync.status.degraded, true, '两个不同持租者 = 反复易主，应降级')
  assert.match(String(sync.status.degradedReason), /易主|多写者/)
  assert.ok(r2.warn, '降级后的返回体要带 warn')
})