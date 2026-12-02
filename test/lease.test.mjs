// 单写者租约的行为测试：争抢、过期抢占、释放、并发双持有率、读回比对
import assert from 'node:assert/strict'
import test from 'node:test'

import { createLease, LEASE_FILE } from '../src/lease.js'
import { createFakeBackend } from '../src/backends/fake.js'

const fastSleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5)))

function clock(start = 0) {
  let t = start
  return { now: () => t, advance: (ms) => { t += ms } }
}

test('租约：A 持有期间 B 被拒，且能读到 holder', async () => {
  const backend = createFakeBackend()
  const c = clock()
  const a = createLease({ backend, owner: 'device-a', confirmMs: 10, sleep: fastSleep, now: c.now })
  const b = createLease({ backend, owner: 'device-b', confirmMs: 10, sleep: fastSleep, now: c.now })

  assert.equal((await a.acquire()).ok, true)
  const denied = await b.acquire()
  assert.equal(denied.ok, false)
  assert.equal(denied.reason, 'held-by-other')
  assert.equal(denied.holder, 'device-a')
})

test('租约：过期后可被别的设备抢占', async () => {
  const backend = createFakeBackend()
  const c = clock()
  const ttlMs = 30_000
  const a = createLease({ backend, owner: 'device-a', ttlMs, confirmMs: 10, sleep: fastSleep, now: c.now })
  const b = createLease({ backend, owner: 'device-b', ttlMs, confirmMs: 10, sleep: fastSleep, now: c.now })

  await a.acquire()
  c.advance(ttlMs + 1)
  const stolen = await b.acquire()
  assert.equal(stolen.ok, true)
  assert.equal(stolen.lease.owner, 'device-b')
})

test('租约：主动释放后别人能立刻拿到', async () => {
  const backend = createFakeBackend()
  const c = clock()
  const a = createLease({ backend, owner: 'device-a', confirmMs: 10, sleep: fastSleep, now: c.now })
  const b = createLease({ backend, owner: 'device-b', confirmMs: 10, sleep: fastSleep, now: c.now })
  await a.acquire()
  await a.release()
  const got = await b.acquire()
  assert.equal(got.ok, true)
})

test('租约：并发抢占的双持有率（确定性到达，应该为 0）', async () => {
  const backend = createFakeBackend({ latencyMs: 1 })
  let doubles = 0
  const rounds = 20
  for (let i = 0; i < rounds; i++) {
    const holders = []
    const contenders = Array.from({ length: 5 }, (_, k) =>
      createLease({ backend, owner: `d${i}-${k}`, confirmMs: 30, sleep: fastSleep, now: () => 1_000_000 + i }),
    )
    const results = await Promise.all(contenders.map((x) => x.acquire()))
    results.forEach((r, k) => { if (r.ok) holders.push(contenders[k].held.owner) })
    const file = JSON.parse(backend.snapshot()[LEASE_FILE].content)
    if (holders.length > 1) doubles++
    assert.ok(file.owner, '租约文件里必须有一个明确的持有者')
  }
  assert.equal(doubles, 0, '同时到达时不应出现双持有')
})

test('租约：陈旧读取 + 迟到写入 → 双持有窗口客观存在（所以还要读回比对兜底）', async () => {
  const backend = createFakeBackend({ latencyMs: 1 })
  // 手工建模真实窗口：B 在 A 写入之前就读了租约（读到空），写入却发生在 A 确认之后
  const staleView = {} // A 写入前，文件系统是空的
  let bFirstReadDone = false
  const staleBackend = {
    ...backend,
    async read(name) {
      if (name === LEASE_FILE && !bFirstReadDone) {
        bFirstReadDone = true
        const snap = staleView[name]
        return snap ? { content: snap, sha: null } : null
      }
      return backend.read(name)
    },
  }

  const a = createLease({ backend, owner: 'device-a', confirmMs: 10, sleep: fastSleep })
  const b = createLease({ backend: staleBackend, owner: 'device-b', confirmMs: 10, sleep: fastSleep })

  assert.equal((await a.acquire()).ok, true, 'A 先拿到')
  assert.equal((await b.acquire()).ok, true, 'B 拿的是旧视图，也认为自己拿到')

  // 结论：租约本身不能消灭这个窗口，必须叠加 G9（baseSha + 写后读回）
  const finalOwner = JSON.parse(backend.snapshot()[LEASE_FILE].content).owner
  assert.equal(finalOwner, 'device-b')
})

test('租约：写后读回能发现被别人顶掉', async () => {
  const backend = createFakeBackend({ latencyMs: 1 })
  const lease = createLease({ backend, owner: 'device-a', confirmMs: 20, sleep: fastSleep })
  const original = backend.write.bind(backend)
  let sabotaged = false
  backend.write = async (name, content, opts) => {
    const r = await original(name, content, opts)
    if (name === LEASE_FILE && !sabotaged) {
      sabotaged = true
      await original(name, JSON.stringify({ owner: 'device-x', nonce: 'x', expiresAt: 9e15 }), { baseSha: r.sha })
    }
    return r
  }
  const got = await lease.acquire()
  assert.equal(got.ok, false)
  assert.equal(got.reason, 'lost-confirm')
  assert.equal(got.holder, 'device-x')
})


test('租约：有 CAS 的后端不再「等一会儿再读回」，少一次 GET、少 confirmMs 的等待', async () => {
  const sleeps = []
  const slowSleep = (ms) => { sleeps.push(ms); return new Promise((r) => setTimeout(r, Math.min(ms, 1))) }
  let reads = 0
  const store = new Map()
  const backend = {
    hasCas: true,
    async read(name) { reads++; const v = store.get(name); return v ? { content: v.content, sha: v.sha } : null },
    async write(name, content, { baseSha = null } = {}) {
      const cur = store.get(name)
      if ((cur?.sha ?? null) !== (baseSha ?? null)) { const e = new Error('conflict'); e.code = 'VERSION_CONFLICT'; throw e }
      const sha = `sha-${content.length}-${Date.now()}`
      store.set(name, { content, sha })
      return { sha }
    },
  }
  const lease = createLease({ backend, owner: 'cas-dev', confirmMs: 250, sleep: slowSleep })
  const got = await lease.acquire()
  assert.equal(got.ok, true)
  assert.equal(got.confirmedByCas, true, 'CAS 后端靠写入本身确认，不再读回')
  assert.equal(reads, 1, '只读一次（拿 baseSha），confirm 那次读被省掉')
  assert.deepEqual(sleeps, [], '也不该有 confirmMs 的等待')
})

test('租约：非 CAS 后端仍然读回确认（这条不能顺手删）', async () => {
  const backend = createFakeBackend()
  const lease = createLease({ backend, owner: 'nocas-dev', confirmMs: 10, sleep: fastSleep })
  const got = await lease.acquire()
  assert.equal(got.ok, true)
  assert.equal(got.confirmedByCas, undefined)
})
