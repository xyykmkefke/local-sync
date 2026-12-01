// 重试策略测试：用 fake 后端的「预埋失败」确定性复现 Gist 的 409 / 403，
// 不依赖真网络的限流窗口（那个窗口一等就是十几分钟，没法进测试）。
import assert from 'node:assert/strict'
import test from 'node:test'

import { shouldRetry, nextDelayMs, createRetryLoop, RETRYABLE } from '../src/retry.js'
import { createLoroAdapter } from '../src/doc/loro.js'
import { createFakeBackend } from '../src/backends/fake.js'
import { createSync } from '../src/createSync.js'

const fastSleep = (ms) => Promise.resolve(ms) // 只记录，不真等
const noSleep = () => new Promise((r) => setTimeout(r, 5))

const err = (code, extra = {}) => ({ status: 'error', error: Object.assign(new Error(code), { code, ...extra }) })

test('R1：值得重试的只有限流 / 并发冲突 / 丢租约 / 别人握着租约', () => {
  assert.deepEqual([...RETRYABLE], ['RATE_LIMITED', 'GIST_CONFLICT', 'LEASE_LOST'])
  assert.equal(shouldRetry(err('GIST_CONFLICT')), true, '409 并发写冲突要退避重试')
  assert.equal(shouldRetry(err('RATE_LIMITED')), true, '403 secondary 限流要退避重试')
  assert.equal(shouldRetry(err('LEASE_LOST')), true)
  assert.equal(shouldRetry({ status: 'busy', reason: 'held-by-other' }), true)

  assert.equal(shouldRetry(err('VALIDATION_FAILED')), false, '422 是数据问题，重试只会拖时间')
  assert.equal(shouldRetry(err('READBACK_MISMATCH')), false)
  assert.equal(shouldRetry(err('PEER_ID_CONFLICT')), false)
  assert.equal(shouldRetry({ status: 'busy', reason: 'busy' }), false)
  assert.equal(shouldRetry({ status: 'synced' }), false)
  assert.equal(shouldRetry(null), false)
})

test('R2：退避曲线（409 用 1.5s 起、403 用 5s 起、都封顶 60s）', () => {
  const waits = (result, attempts) => attempts.map((a) => nextDelayMs(result, a))
  assert.deepEqual(waits(err('GIST_CONFLICT'), [0, 1, 2]), [1500, 3000, 6000])
  assert.equal(nextDelayMs(err('GIST_CONFLICT'), 5), 48_000, '1500×2^5')
  assert.equal(nextDelayMs(err('GIST_CONFLICT'), 6), 60_000, '封顶 60s，不会无限翻倍')
  assert.deepEqual(waits(err('RATE_LIMITED'), [0, 1, 3]), [5000, 10_000, 40_000])
  assert.equal(nextDelayMs(err('RATE_LIMITED'), 4), 60_000)
})

test('R3：服务端给了 Retry-After 就听它的（但仍封顶）', () => {
  assert.equal(nextDelayMs(err('RATE_LIMITED', { retryAfterMs: 12_000 }), 0), 12_000)
  assert.equal(nextDelayMs(err('RATE_LIMITED', { retryAfterMs: 120_000 }), 0), 60_000)
  assert.equal(nextDelayMs({ status: 'busy', reason: 'held-by-other' }, 0), 1500, '没有 retryAfterMs 就走默认')
})

test('R4：409 两次后成功 -> 总共跑 3 次、等了 1.5s 再 3s', async () => {
  const slept = []
  const results = [err('GIST_CONFLICT'), err('GIST_CONFLICT'), { status: 'synced', changed: true }]
  const retried = []
  const loop = createRetryLoop({
    run: async () => results.shift(),
    sleep: fastSleep,
    tries: 6,
    onRetry: ({ waitMs, attempt }) => {
      slept.push(waitMs)
      retried.push(attempt)
    },
  })
  const r = await loop()
  assert.equal(r.status, 'synced')
  assert.deepEqual(slept, [1500, 3000])
  assert.deepEqual(retried, [0, 1])
})

test('R5：一直 409 就到次数上限为止，返回最后一次的错误（不假装成功）', async () => {
  const slept = []
  let calls = 0
  const loop = createRetryLoop({
    run: async () => {
      calls++
      return err('GIST_CONFLICT')
    },
    sleep: async (ms) => slept.push(ms),
    tries: 3,
  })
  const r = await loop()
  assert.equal(calls, 3)
  assert.deepEqual(slept, [1500, 3000], '第 3 次是最后一次，不再等')
  assert.equal(r.status, 'error')
  assert.equal(r.error.code, 'GIST_CONFLICT')
})

test('R6：不该重试的错误一次就返回（422 不浪费配额）', async () => {
  let calls = 0
  const slept = []
  const loop = createRetryLoop({
    run: async () => {
      calls++
      return err('VALIDATION_FAILED')
    },
    sleep: async (ms) => slept.push(ms),
    tries: 6,
  })
  const r = await loop()
  assert.equal(calls, 1)
  assert.deepEqual(slept, [])
  assert.equal(r.error.code, 'VALIDATION_FAILED')
})

test('R7：别人握着租约时也重试，且最终能等到对方放开', async () => {
  const results = [
    { status: 'busy', reason: 'held-by-other', holder: { owner: 'device-b' } },
    { status: 'synced', changed: false },
  ]
  const slept = []
  const loop = createRetryLoop({ run: async () => results.shift(), sleep: async (ms) => slept.push(ms), tries: 4 })
  const r = await loop()
  assert.equal(r.status, 'synced')
  assert.deepEqual(slept, [1500])
})

test('R8：端到端——fake 后端连抛两次 409 后一次同步成功，本地改动没丢', async () => {
  const backend = createFakeBackend()
  const sync = createSync({ adapter: createLoroAdapter(11), backend, owner: 'device-a', confirmMs: 10, sleep: noSleep })
  sync.adapter.doc.getMap('ledger').set('k1', { title: '要推上去的一条' })
  sync.adapter.doc.commit()

  // 前两次提交写（快照 + 租约的那次 PATCH）抛 409，第三次才让它过
  backend.failNextWrites({ code: 'GIST_CONFLICT', times: 2, message: 'Conflict' })

  const slept = []
  const loop = createRetryLoop({
    run: async () => {
      try {
        return await sync.syncOnce()
      } catch (e) {
        return { status: 'error', error: e }
      }
    },
    sleep: async (ms) => slept.push(ms),
    tries: 4,
  })
  const r = await loop()

  assert.equal(r.status, 'synced')
  assert.deepEqual(slept, [1500, 3000], '按 409 的退避曲线等了两轮')
  assert.equal(sync.adapter.size(), 1, '本地改动仍在')
  assert.equal(sync.adapter.state().ledger.k1.title, '要推上去的一条')
  assert.equal(sync.status.lastError, null, '成功后错误被清掉')
  assert.equal(sync.status.conflicts, 0, '409 已被重试消化，不计入冲突')
  // 租约已释放：后端里 lease.json 不应再指向本设备
  const lease = backend.snapshot()['lease.json']
  if (lease) assert.notEqual(JSON.parse(lease.content).owner, 'device-a')
})

test('R9：端到端——403 限流带 Retry-After 时按服务端说的等', async () => {
  const backend = createFakeBackend()
  const sync = createSync({ adapter: createLoroAdapter(12), backend, owner: 'device-a', confirmMs: 10, sleep: noSleep })
  sync.adapter.doc.getMap('ledger').set('k1', { title: '限流后重试的一条' })
  sync.adapter.doc.commit()
  backend.failNextWrites({ code: 'RATE_LIMITED', times: 1, retryAfterMs: 12_000, message: 'API rate limit exceeded' })

  const slept = []
  const loop = createRetryLoop({
    run: async () => {
      try {
        return await sync.syncOnce()
      } catch (e) {
        return { status: 'error', error: e }
      }
    },
    sleep: async (ms) => slept.push(ms),
    tries: 3,
  })
  const r = await loop()
  assert.equal(r.status, 'synced')
  assert.deepEqual(slept, [12_000])
})
