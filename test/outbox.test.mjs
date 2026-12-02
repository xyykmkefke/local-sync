// 待推队列：可持久化、按序、坏数据能自愈。这段逻辑不碰 DOM / 不碰网络，所以在这里钉住。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createOutbox } from '../src/outbox.js'

// 最小 storage 替身：可选地坏掉（triggerOn 时 setItem 抛，模拟配额满）
function memStorage({ failSetAt = null } = {}) {
  const map = new Map()
  let sets = 0
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      sets++
      if (failSetAt !== null && sets === failSetAt) throw new Error('QuotaExceededError')
      map.set(k, v)
    },
    removeItem: (k) => map.delete(k),
    dump: () => Object.fromEntries(map),
  }
}

test('入队按顺序，size/peek/list 一致', () => {
  const box = createOutbox({ storage: memStorage(), now: (() => { let t = 1; return () => (t += 100) })() })
  assert.equal(box.size(), 0)
  const a = box.add('加了一条')
  const b = box.add('改了一条')
  const c = box.add('删了一条')
  assert.deepEqual(box.list().map((e) => e.kind), ['加了一条', '改了一条', '删了一条'])
  assert.equal(box.peek().id, a.id)
  assert.equal(box.size(), 3)
  assert.deepEqual(box.list().map((e) => e.id), [a.id, b.id, c.id])
  assert.deepEqual(box.span(), { first: a.at, last: c.at })
})

test('ack 只从队头清，顺序不乱；清完 span 归 null', () => {
  const box = createOutbox({ storage: memStorage() })
  box.add('1'); box.add('2'); box.add('3')
  const removed = box.ack(2)
  assert.equal(removed.length, 2)
  assert.deepEqual(box.list().map((e) => e.kind), ['3'])
  box.ack(99) // 超过长度也不能清出负数
  assert.equal(box.size(), 0)
  assert.equal(box.span(), null)
  assert.equal(box.peek(), null)
})

test('刷新后队列还在（持久化到 storage）', () => {
  const storage = memStorage()
  const first = createOutbox({ storage })
  first.add('离线时写的')
  first.add('离线时又写了一条')
  const again = createOutbox({ storage }) // 新实例 = 刷新页面
  assert.equal(again.size(), 2)
  assert.deepEqual(again.list().map((e) => e.kind), ['离线时写的', '离线时又写了一条'])
})

test('storage 里的坏数据不炸、也不被当成待推', () => {
  const storage = memStorage()
  storage.setItem('local-sync:outbox', '{不是 JSON')
  assert.equal(createOutbox({ storage }).size(), 0)

  storage.setItem('local-sync:outbox', JSON.stringify([{ id: 'q0-a' }, { at: 5 }, { id: 'q1-b', at: 9, kind: 'ok' }, null, 'x']))
  const box = createOutbox({ storage })
  assert.equal(box.size(), 1, '只有 id+at 都合法的条目留下')
  assert.equal(box.peek().kind, 'ok')
})

test('写不进 storage 时降级为内存队列：本次会话照样能推、不会重复推', () => {
  const storage = memStorage({ failSetAt: 1 })
  const box = createOutbox({ storage })
  box.add('第一条写不进去')
  assert.equal(box.size(), 1, '内存里仍有一条')
  assert.ok(box.peek().id)
  box.ack(1)
  assert.equal(box.size(), 0)
})

test('自定义 key：两套引擎/两个后端各自一队', () => {
  const storage = memStorage()
  const a = createOutbox({ storage, key: 'local-sync:outbox:loro' })
  const b = createOutbox({ storage, key: 'local-sync:outbox:yjs' })
  a.add('loro 的改动')
  assert.equal(b.size(), 0)
  b.add('yjs 的改动')
  assert.equal(a.size(), 1)
  assert.equal(b.size(), 1)
})
