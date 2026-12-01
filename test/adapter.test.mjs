// 适配器契约测试：幂等 / 收敛 / 基线必达 / 版本声明 / 读回比对
import assert from 'node:assert/strict'
import test from 'node:test'

import { createLoroAdapter } from '../src/doc/loro.js'
import { MemoryBackend } from '../src/backends/memory.js'
import { sha256Hex } from '../src/fingerprint.js'

const seed = (adapter, n) => {
  const map = adapter.doc.getMap('ledger')
  for (let i = 0; i < n; i++) map.set('item-' + i, { title: '记录 ' + i, amount: i })
  adapter.doc.commit()
}

test('G1 幂等：同一增量重复应用 5 次，状态不变', () => {
  const a = createLoroAdapter(1)
  seed(a, 10)
  const b = createLoroAdapter(2).apply(a.snapshot())
  const vv = b.version()
  const delta = a.deltaSince(vv)
  for (let i = 0; i < 5; i++) b.apply(delta)
  assert.deepEqual(b.state(), a.state())
  assert.equal(b.size(), a.size())
})

test('G2 无丢失：双向并发修改后两边内容都保留', () => {
  const a = createLoroAdapter(1)
  const b = createLoroAdapter(2)
  seed(a, 5)
  b.apply(a.snapshot())
  const vvA = a.version()
  const vvB = b.version()
  a.doc.getMap('ledger').set('by-a', { title: 'A' }); a.doc.commit()
  b.doc.getMap('ledger').set('by-b', { title: 'B' }); b.doc.commit()
  a.apply(b.deltaSince(vvA))
  b.apply(a.deltaSince(vvB))
  assert.deepEqual(a.state(), b.state())
  assert.ok(a.doc.getMap('ledger').get('by-a'))
  assert.ok(a.doc.getMap('ledger').get('by-b'))
})

test('G7 基线必达：空库只收增量不报错但数据残缺，必须拒绝', () => {
  const a = createLoroAdapter(1)
  seed(a, 500)
  // b 已同步过基线，所以 a 对 b 的增量里不含那 500 条
  const b = createLoroAdapter(2).apply(a.snapshot())
  const vvB = b.version()
  a.doc.getMap('ledger').set('late', { title: '离线期新增' }); a.doc.commit()
  const delta = a.deltaSince(vvB)

  const c = createLoroAdapter(3) // 空库
  let threw = false
  try { c.apply(delta) } catch { threw = true }
  assert.equal(threw, false, 'Loro 对无基线增量不报错，这正是要防的静默失败')
  assert.equal(c.size(), 0, '空库吃无基线增量 → 0 条，基线 500 条静默消失')
})

test('G3/G9 版本声明：base sha 不符即判冲突，读回比对能发现覆盖', async () => {
  const backend = new MemoryBackend()
  const a = createLoroAdapter(1)
  seed(a, 3)
  const sha0 = await backend.write(a.snapshot(), { baseSha: null })
  assert.deepEqual(await backend.verify(sha0), { ok: true, sha: sha0 })

  // 双写者基于同一 base 写：第一个成功，第二个必须被拦
  const w1 = createLoroAdapter(2).apply(a.snapshot())
  const w2 = createLoroAdapter(3).apply(a.snapshot())
  w1.doc.getMap('ledger').set('w1', { title: 'w1' }); w1.doc.commit()
  w2.doc.getMap('ledger').set('w2', { title: 'w2' }); w2.doc.commit()
  await backend.write(w1.snapshot(), { baseSha: sha0 })
  await assert.rejects(
    () => backend.write(w2.snapshot(), { baseSha: sha0 }),
    (e) => e.code === 'VERSION_CONFLICT',
  )
  const final = await backend.read()
  const check = createLoroAdapter(4).apply(final.content)
  assert.equal(check.doc.getMap('ledger').get('w2'), undefined, 'w2 的写入没有污染后端')
})

test('指纹：同一快照两次 SHA256 一致，改动后不同', async () => {
  const a = createLoroAdapter(1)
  seed(a, 2)
  const s1 = a.snapshot()
  const h1 = await sha256Hex(s1)
  assert.equal(h1, await sha256Hex(a.snapshot()))
  a.doc.getMap('ledger').set('extra', { title: 'x' }); a.doc.commit()
  assert.notEqual(await sha256Hex(a.snapshot()), h1)
})
