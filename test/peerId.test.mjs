// peerId 是 Loro 的硬约束：复用会直接抛错，必须按设备唯一并持久化。
import assert from 'node:assert/strict'
import test from 'node:test'

import { createLoroAdapter, randomPeerId } from '../src/doc/loro.js'

test('peerId：本地先写、再导入同 peerId 的快照 → Loro 必然抛错（离线先改的常见顺序）', () => {
  const a = createLoroAdapter(9)
  a.doc.getMap('ledger').set('k1', { v: 1 })
  a.doc.commit()
  const snap = a.snapshot()

  const b = createLoroAdapter(9) // 复用同样的 peerId，模拟「写死 peerId=1」的 PWA
  b.doc.getMap('ledger').set('from-b', { v: 2 }) // 离线先写：本地已产生 0@9
  b.doc.commit()

  let threw = null
  try {
    b.apply(snap) // 远端快照里也有 0@9 → 撞车
    b.snapshot()
  } catch (e) {
    threw = e
  }
  assert.ok(threw, '复用 peerId 且本地先写时，导入同 peer 的快照必然冲突')
  assert.match(String(threw.message ?? threw), /has been used|PeerID|peerid/i)
})

test('peerId：换一个唯一 peerId 就能正常合并', () => {
  const a = createLoroAdapter(9)
  a.doc.getMap('ledger').set('k1', { v: 1 })
  a.doc.commit()
  const b = createLoroAdapter(randomPeerId())
  b.apply(a.snapshot())
  b.doc.getMap('ledger').set('k2', { v: 2 })
  b.doc.commit()
  assert.equal(b.size(), 2)
})

test('peerId：越界值直接拒绝，不留给 Loro 抛底层字符串', () => {
  assert.throws(() => createLoroAdapter(0), /peerId/)
  assert.throws(() => createLoroAdapter(2 ** 32), /peerId/)
  assert.throws(() => createLoroAdapter(-1), /peerId/)
})

test('peerId：默认随机，两次构造不重复（防止所有设备都是同一个 id）', () => {
  const ids = new Set()
  for (let i = 0; i < 200; i++) ids.add(randomPeerId())
  assert.ok(ids.size > 195, `200 次随机只有 ${ids.size} 个不同值`)
  assert.ok(randomPeerId() < 2 ** 32)
})
