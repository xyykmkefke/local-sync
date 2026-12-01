// 分片与 manifest：大快照能存能取、坏了能查出、切模式能清理
import assert from 'node:assert/strict'
import test from 'node:test'

import { createLoroAdapter } from '../src/doc/loro.js'
import { createFakeBackend } from '../src/backends/fake.js'
import { createSync } from '../src/createSync.js'
import { createSnapshotStore, MANIFEST_FILE, SINGLE_FILE } from '../src/snapshotStore.js'

const fastSleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5)))

function fill(adapter, n, chunkLen = 80) {
  const map = adapter.doc.getMap('ledger')
  for (let i = 0; i < n; i++) map.set('item-' + i, { title: '记录 ' + i + ' ' + 'x'.repeat(chunkLen), amount: i })
  adapter.doc.commit()
}

const mk = (backend, owner, chunkChars, peerId) =>
  createSync({ adapter: createLoroAdapter(peerId), backend, owner, confirmMs: 5, sleep: fastSleep, chunkChars })

test('分片：超过阈值自动切片，manifest 记录分片数与整档指纹', async () => {
  const backend = createFakeBackend()
  const a = mk(backend, 'a', 300, 1)
  fill(a.adapter, 60)
  const r = await a.syncOnce()
  assert.equal(r.status, 'synced')
  assert.equal(r.mode, 'chunked', '应当走分片路径')

  const files = Object.keys(backend.snapshot())
  const parts = files.filter((f) => f.includes('.part-'))
  assert.ok(parts.length > 1, `分片数应 >1，实际 ${parts.length}`)
  assert.ok(files.includes(MANIFEST_FILE))
  assert.ok(!files.includes(SINGLE_FILE), '分片模式不应残留单文件')

  const manifest = JSON.parse(backend.snapshot()[MANIFEST_FILE].content)
  assert.equal(manifest.chunks.length, parts.length)
  assert.equal(manifest.sha256, r.sha)
})

test('分片：另一台设备能按 manifest 拼回同一份文档', async () => {
  const backend = createFakeBackend()
  const a = mk(backend, 'a', 300, 1)
  fill(a.adapter, 60)
  await a.syncOnce()

  const b = mk(backend, 'b', 300, 2)
  const rb = await b.syncOnce()
  assert.equal(rb.status, 'synced')
  assert.equal(b.adapter.size(), 60)
  assert.deepEqual(b.adapter.state(), a.adapter.state())

  // 反向再同步：b 改一条 → a 收到
  b.adapter.doc.getMap('ledger').set('from-b', { title: 'b 写的' })
  b.adapter.doc.commit()
  await b.syncOnce()
  await a.syncOnce()
  assert.ok(a.adapter.doc.getMap('ledger').get('from-b'))
  assert.deepEqual(a.adapter.state(), b.adapter.state())
})

test('分片：分片被篡改 → 读侧报 CHUNK_INTEGRITY，不会把坏数据当成状态', async () => {
  const backend = createFakeBackend()
  const a = mk(backend, 'a', 300, 1)
  fill(a.adapter, 60)
  await a.syncOnce()

  const stores = createSnapshotStore({ backend, chunkChars: 300 })
  const parts = Object.keys(backend.snapshot()).filter((f) => f.includes('.part-'))
  backend._files.get(parts[0]).content = 'AAAA' // 破坏第一片

  await assert.rejects(
    () => stores.read(),
    (e) => e.code === 'CHUNK_INTEGRITY' || e.code === 'MANIFEST_INVALID',
  )

  const b = mk(backend, 'b', 300, 2)
  const rb = await b.syncOnce()
  assert.equal(rb.status, 'error', '坏分片必须让同步失败')
  assert.ok(['CHUNK_INTEGRITY', 'MANIFEST_INVALID'].includes(rb.error.code))
})

test('分片：分片缺失 → CHUNK_MISSING', async () => {
  const backend = createFakeBackend()
  const a = mk(backend, 'a', 300, 1)
  fill(a.adapter, 60)
  await a.syncOnce()
  const parts = Object.keys(backend.snapshot()).filter((f) => f.includes('.part-'))
  await backend.remove([parts[1]])
  const stores = createSnapshotStore({ backend, chunkChars: 300 })
  await assert.rejects(() => stores.read(), (e) => e.code === 'CHUNK_MISSING')
})

test('分片：阈值放大后切回单文件，旧 manifest 与旧分片被清理', async () => {
  const backend = createFakeBackend()
  const a = mk(backend, 'a', 300, 1)
  fill(a.adapter, 60)
  await a.syncOnce()
  assert.equal(a.status.mode, 'chunked')

  // 换一个阈值更大、且同一份数据的同步器（模拟「数据变小」或策略调整）
  const c = createSync({
    adapter: createLoroAdapter(3),
    backend,
    owner: 'c',
    confirmMs: 5,
    sleep: fastSleep,
    chunkChars: 1_000_000,
  })
  const rc = await c.syncOnce()
  assert.equal(rc.status, 'synced')
  // 无变更时不会重写，先改一条触发写入
  c.adapter.doc.getMap('ledger').set('extra', { title: 'x' })
  c.adapter.doc.commit()
  const rc2 = await c.syncOnce()
  assert.equal(rc2.mode, 'single', '低于阈值应回到单文件')

  const files = Object.keys(backend.snapshot())
  assert.ok(files.includes(SINGLE_FILE))
  assert.ok(!files.includes(MANIFEST_FILE), '旧 manifest 必须删掉，否则读侧仍走分片')
  assert.equal(files.filter((f) => f.includes('.part-')).length, 0, '旧分片必须清理')
})

test('分片：后端声明原子多文件写 → 分片与 manifest 合并成一次写（少一次往返）', async () => {
  const backend = createFakeBackend({ atomicMultiWrite: true })
  const a = mk(backend, 'a', 300, 1)
  fill(a.adapter, 60)
  const r = await a.syncOnce()
  assert.equal(r.status, 'synced')
  assert.equal(r.mode, 'chunked')

  assert.equal(backend.writeManyCalls.length, 1, `原子后端应只写一次，实际 ${backend.writeManyCalls.length} 次`)
  const batch = backend.writeManyCalls[0]
  assert.ok(batch.includes(MANIFEST_FILE), '同一次写入里必须带 manifest')
  assert.ok(batch.filter((n) => n.includes('.part-')).length > 1, '同一次写入里必须带全部分片')
  assert.ok(batch.includes('lease.json'), '租约也应在同一批里（省一次往返）')
})

test('分片：非原子后端仍走两段式（先分片、后 manifest 提交点）', async () => {
  const backend = createFakeBackend() // 默认 atomicMultiWrite=false
  const a = mk(backend, 'a', 300, 1)
  fill(a.adapter, 60)
  const r = await a.syncOnce()
  assert.equal(r.mode, 'chunked')
  assert.equal(backend.writeManyCalls.length, 2, `非原子后端应写两次，实际 ${backend.writeManyCalls.length} 次`)
  assert.ok(!backend.writeManyCalls[0].includes(MANIFEST_FILE), '第一次不该带 manifest')
  assert.ok(backend.writeManyCalls[1].includes(MANIFEST_FILE), '第二次必须是 manifest 提交点')
})

test('单文件兼容：只存在旧版 sync.loro.b64 时仍能读（向后兼容）', async () => {
  const backend = createFakeBackend()
  const a = mk(backend, 'a', 1_000_000, 1)
  fill(a.adapter, 5)
  await a.syncOnce()
  assert.equal(a.status.mode, 'single')

  const stores = createSnapshotStore({ backend })
  const r = await stores.read()
  assert.equal(r.mode, 'single')
  assert.equal(r.sha, a.status.snapshotSha)
})

