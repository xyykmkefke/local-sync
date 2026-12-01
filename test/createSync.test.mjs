// M1 门面测试：三行接入、双设备交替同步、合并不丢、忙时跳过、读回失败可检出
import assert from 'node:assert/strict'
import test from 'node:test'

import { createLoroAdapter } from '../src/doc/loro.js'
import { createFakeBackend } from '../src/backends/fake.js'
import { createSync } from '../src/createSync.js'
import { SNAPSHOT_FILE } from '../src/lease.js'

const fastSleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5)))
const make = (backend, owner) =>
  createSync({ adapter: createLoroAdapter(1), backend, owner, confirmMs: 10, sleep: fastSleep })

test('M1：三行接入即可同步（最小可用路径）', async () => {
  const backend = createFakeBackend()
  const sync = make(backend, 'device-a')
  sync.adapter.doc.getMap('ledger').set('k1', { title: '第一条' })
  sync.adapter.doc.commit()
  const r = await sync.syncOnce()
  assert.equal(r.status, 'synced')
  assert.equal(r.changed, true)
  assert.ok(backend.snapshot()[SNAPSHOT_FILE], '快照已落到后端')
})

test('M1：双设备交替同步，双方改动都保留（G2 无丢失）', async () => {
  const backend = createFakeBackend()
  const a = make(backend, 'device-a')
  const b = createSync({ adapter: createLoroAdapter(2), backend, owner: 'device-b', confirmMs: 10, sleep: fastSleep })

  a.adapter.doc.getMap('ledger').set('from-a', { title: 'A 写的' })
  a.adapter.doc.commit()
  await a.syncOnce()

  await b.syncOnce() // b 拉到 a 的内容
  b.adapter.doc.getMap('ledger').set('from-b', { title: 'B 写的' })
  b.adapter.doc.commit()
  await b.syncOnce()

  await a.syncOnce() // a 拉到 b 的内容
  assert.deepEqual(a.adapter.state(), b.adapter.state())
  assert.ok(a.adapter.doc.getMap('ledger').get('from-a'))
  assert.ok(a.adapter.doc.getMap('ledger').get('from-b'))
})

test('M1：别人持租约时同步被跳过（不写、不丢数据）', async () => {
  const backend = createFakeBackend()
  const a = make(backend, 'device-a')
  await a.syncOnce()
  // 伪造一个长期持租者
  await backend.write('lease.json', JSON.stringify({ owner: 'device-x', nonce: 'n', expiresAt: 9e15, snapshotSha: null }), { baseSha: backend.snapshot()['lease.json']?.sha ?? null })

  a.adapter.doc.getMap('ledger').set('local-only', { title: '本地改' })
  a.adapter.doc.commit()
  const r = await a.syncOnce()
  assert.equal(r.status, 'busy')
  assert.equal(r.holder, 'device-x')
  assert.equal(a.status.busySkips, 1)
})

test('M1：写后读回发现快照被覆盖 → 不静默成功，下一次同步必然暴露（G9）', async () => {
  const backend = createFakeBackend()
  const a = make(backend, 'device-a')
  a.adapter.doc.getMap('ledger').set('k1', { title: 'x' })
  a.adapter.doc.commit()

  const originalWriteMany = backend.writeMany.bind(backend)
  let sabotaged = false
  backend.writeMany = async (entries) => {
    const r = await originalWriteMany(entries)
    if (!sabotaged) {
      sabotaged = true
      // 模拟别人整文件覆盖：把快照换成一段不是合法 Loro 文档的内容
      await originalWriteMany([{ name: SNAPSHOT_FILE, content: 'eyJldmlsIjoxfQ==' }])
    }
    return r
  }

  const first = await a.syncOnce()
  assert.equal(first.status, 'synced', '第一次写用回显校验，回显确实是自己的内容，所以算成功')

  // 关键：下一次同步读到的是别人的内容，必须判失败而不是把脏数据当成自己的状态
  const next = await a.syncOnce()
  assert.equal(next.status, 'error', '被覆盖的快照不可被静默接受')
  assert.equal(a.status.phase, 'error')
})

test('M1：无变化时不重复上传（省配额）', async () => {
  const backend = createFakeBackend()
  const a = make(backend, 'device-a')
  a.adapter.doc.getMap('ledger').set('k1', { title: 'x' })
  a.adapter.doc.commit()
  await a.syncOnce()
  const writesAfterFirst = backend.writes.filter((w) => w.name === SNAPSHOT_FILE).length
  const r = await a.syncOnce()
  assert.equal(r.status, 'synced')
  assert.equal(r.changed, false)
  assert.equal(backend.writes.filter((w) => w.name === SNAPSHOT_FILE).length, writesAfterFirst)
})
