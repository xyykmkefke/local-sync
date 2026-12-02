// 续租：长上传必须有人在 TTL 过期前把 expiresAt 往后推，且提交期间不能插一脚
import assert from 'node:assert/strict'
import test from 'node:test'

import { createLease, LEASE_FILE } from '../src/lease.js'
import { createFakeBackend } from '../src/backends/fake.js'
import { createLoroAdapter } from '../src/doc/loro.js'
import { createSync } from '../src/createSync.js'

const fastSleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5)))
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const leaseOf = (backend) => JSON.parse(backend.snapshot()[LEASE_FILE].content)

test('续租：心跳把 expiresAt 往后推，别的设备不会看到「过期」', async () => {
  const backend = createFakeBackend()
  const a = createLease({ backend, owner: 'A', ttlMs: 600, confirmMs: 0, sleep: fastSleep })
  const got = await a.acquire()
  assert.equal(got.ok, true)
  const first = leaseOf(backend).expiresAt

  const hb = a.startAutoRenew({ intervalMs: 120 })
  await wait(400)
  const after = leaseOf(backend).expiresAt
  hb.stop()
  assert.ok(after > first, `expiresAt 没被续期：${first} → ${after}`)

  // 另一台设备此刻来抢，必须被拒（说明续期确实在保命）
  const b = createLease({ backend, owner: 'B', ttlMs: 600, confirmMs: 0, sleep: fastSleep })
  const r = await b.acquire()
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'held-by-other')
})

test('续租：被发现顶掉后 lost() 给出原因，不装作还持有', async () => {
  const backend = createFakeBackend()
  const a = createLease({ backend, owner: 'A', ttlMs: 600, confirmMs: 0, sleep: fastSleep })
  await a.acquire()
  const hb = a.startAutoRenew({ intervalMs: 80 })

  // 直接模拟别人抢走：覆盖 lease.json
  backend._files.set(LEASE_FILE, { content: JSON.stringify({ owner: 'B', nonce: 'stolen', expiresAt: Date.now() + 60_000 }), sha: 'x' })
  await wait(300)
  const lost = hb.lost()
  hb.stop()
  assert.ok(lost, '被顶掉必须被心跳察觉')
  assert.match(lost.reason, /stolen|lost-confirm|lost-lease/)
})

test('续租：quiet() 期间不续租，resume() 之后恢复', async () => {
  const backend = createFakeBackend()
  const a = createLease({ backend, owner: 'A', ttlMs: 600, confirmMs: 0, sleep: fastSleep })
  await a.acquire()
  const hb = a.startAutoRenew({ intervalMs: 80 })

  await hb.quiet()
  const frozen = leaseOf(backend).expiresAt
  await wait(300)
  assert.equal(leaseOf(backend).expiresAt, frozen, 'quiet 期间不该动 lease.json')

  hb.resume()
  await wait(300)
  hb.stop()
  assert.ok(leaseOf(backend).expiresAt >= frozen, '恢复后应继续续期')
})

test('续租：stop() 之后彻底不再写 lease.json', async () => {
  const backend = createFakeBackend()
  const a = createLease({ backend, owner: 'A', ttlMs: 600, confirmMs: 0, sleep: fastSleep })
  await a.acquire()
  const hb = a.startAutoRenew({ intervalMs: 60 })
  await wait(150)
  await hb.stop()
  const writes = backend.writes.length
  await wait(300)
  assert.equal(backend.writes.length, writes, 'stop 后不应再有写入')
})

test('续租：TTL 很短 + 慢后端时，同步过程中不会把租约弄丢', async () => {
  const backend = createFakeBackend({ latencyMs: 120 })
  const sync = createSync({
    adapter: createLoroAdapter(21),
    backend,
    owner: 'A',
    ttlMs: 400,
    confirmMs: 0,
    sleep: fastSleep,
  })
  sync.adapter.doc.getMap('ledger').set('k', { title: '一' })
  sync.adapter.doc.commit()
  const p = sync.syncOnce() // 期间心跳应该至少续一次
  await wait(250)
  const b = createLease({ backend, owner: 'B', ttlMs: 400, confirmMs: 0, sleep: fastSleep })
  const r = await b.acquire() // A 还在同步，B 不该拿到
  const out = await p
  assert.equal(out.status, 'synced')
  assert.equal(r.ok, false, 'A 还在写时 B 却拿到了租约，说明续期没生效')
})
