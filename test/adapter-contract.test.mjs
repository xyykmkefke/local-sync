// 适配器契约：同一套断言分别跑 Loro 与 Yjs。
// 目的：证明「切 Yjs 只换适配器」不是口号——同步层看到的语义完全一致。
// 回滚（checkout/历史）是 Loro 独有的，单独在 adapter.test.mjs 里；这里只测两边都能做到的。
import assert from 'node:assert/strict'
import test from 'node:test'

import { createLoroAdapter } from '../src/doc/loro.js'
import { createYjsAdapter } from '../src/doc/yjs.js'

const IMPLS = [
  ['Loro', (id) => createLoroAdapter(id)],
  ['Yjs', (id) => createYjsAdapter(id)],
]

// 两个实现都是「doc.getMap(名字).set(key, 值)」，所以用例可以共用
const put = (adapter, key, value) => {
  adapter.doc.getMap('ledger').set(key, value)
  adapter.doc.commit?.() // Loro 需要 commit；Yjs 没有这个方法
}

for (const [name, make] of IMPLS) {
  test(`${name}：snapshot 往返后状态一致`, () => {
    const a = make(11)
    put(a, 'k1', { title: '第一条' })
    const bytes = a.snapshot()
    const b = make(22)
    b.apply(bytes)
    assert.deepEqual(b.state(), a.state())
    assert.equal(b.size(), 1)
  })

  test(`${name}：重复 apply 同一份快照是幂等的`, () => {
    const a = make(33)
    put(a, 'k1', { title: '一条' })
    const b = make(44)
    const snap = a.snapshot()
    b.apply(snap)
    const once = b.snapshot()
    b.apply(snap)
    b.apply(snap)
    assert.deepEqual(b.snapshot(), once, '重复投递不应改变内容')
    assert.equal(b.size(), 1)
  })

  test(`${name}：双向增量后收敛（G2 无丢失）`, () => {
    const a = make(55)
    const b = make(66)
    put(a, 'from-a', { title: 'A 写的' })
    b.apply(a.snapshot())
    put(b, 'from-b', { title: 'B 写的' })
    // 只把 b 相对 a 版本以来的增量发给 a
    a.apply(b.deltaSince(a.version()))
    assert.deepEqual(a.state(), b.state())
    assert.equal(a.size(), 2)
  })

  test(`${name}：deltaSince 只带新增部分，不带全历史`, () => {
    const a = make(77)
    const b = make(88)
    for (let i = 0; i < 50; i++) put(a, `k${i}`, { title: 'x'.repeat(40) })
    // 真实用法：对端先处在同一个版本，再要「此后新增的部分」
    const before = a.version()
    const baseSnap = a.snapshot()
    put(a, 'new', { title: '只有这一条是新的' })
    const delta = a.deltaSince(before)
    assert.ok(delta.length < a.snapshot().length, `增量应明显小于全量（${delta.length} vs ${a.snapshot().length}）`)
    b.apply(baseSnap)
    assert.equal(b.size(), 50)
    b.apply(delta)
    assert.equal(b.size(), 51, '增量应把新增那条带过去')
    assert.deepEqual(b.state(), a.state())
  })
}

test('对比：快照字节数取决于语料里的重复度（Loro 压缩，Yjs 不压缩）', () => {
  // 这份对比以前只喂一种语料（`第 i 条`，高度重复），于是得出「Loro 0.4–0.6 倍」，
  // 被当成通用结论写进了 README。真实数据里的重复度差别很大，所以两种语料都量：
  // ① 低熵（模板化、句式重复）② 高熵（每条都不同、接近自然语言熵的上限）
  const randomText = (seed, chars) => {
    const A = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    let s = (seed * 2654435761) % 4294967296
    let out = ''
    for (let i = 0; i < chars; i++) {
      s ^= s << 13; s >>>= 0
      s ^= s >> 17; s >>>= 0
      s ^= s << 5; s >>>= 0
      out += A[s % A.length]
    }
    return out
  }
  const corpora = {
    低熵: (i) => `第 ${i} 条待办，内容基本一样`,
    高熵: (i) => randomText(i + 1, 60),
  }
  const out = []
  for (const [label, make] of Object.entries(corpora)) {
    const bytes = (adapter) => {
      for (let i = 0; i < 500; i++) put(adapter, `k${i}`, { title: make(i), at: 1_760_000_000_000 + i })
      return adapter.snapshot().length
    }
    const loro = bytes(createLoroAdapter(99))
    const yjs = bytes(createYjsAdapter(98))
    out.push(`${label}: Loro ${loro} B / Yjs ${yjs} B（Yjs 是 ${(yjs / loro).toFixed(2)} 倍）`)
    assert.ok(loro > 0 && yjs > 0)
  }
  console.log('\n500 条快照，语料不同结论不同 —— ' + out.join('；'))
  // 两条语料下「谁更小」可以不同，但两家都必须产出非空快照
  assert.ok(out.length === 2)
})
