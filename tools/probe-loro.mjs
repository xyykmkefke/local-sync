// M0 探针 2：Loro 快照/增量/版本/时间旅行（API 按其 d.ts 实名调用）
import { LoroDoc } from 'loro-crdt'

const out = []
const log = (k, v) => { out.push([k, v]); console.log(String(k).padEnd(36), v) }
const kb = (n) => (n / 1024).toFixed(1) + ' KB'
const snap = (doc) => JSON.stringify([...doc.getMap('ledger').entries()].sort())
const full = (doc) => doc.export({ mode: 'snapshot' })
const has = (doc, k) => doc.getMap('ledger').get(k) !== undefined
const count = (doc) => [...doc.getMap('ledger').entries()].length

// 1. 基线 500 条
const seed = new LoroDoc(); seed.setPeerId(1n)
const m = seed.getMap('ledger')
for (let i = 0; i < 500; i++) m.set('item-' + i, { title: '记录 ' + i, amount: i })
seed.commit()
const seedSnap = full(seed)
log('基线：全量 snapshot 体积', kb(seedSnap.length))

// 2. 两客户端并发改
const A = new LoroDoc(); A.setPeerId(2n); A.import(seedSnap)
const B = new LoroDoc(); B.setPeerId(3n); B.import(seedSnap)
const vvA = A.oplogVersion(); const vvB = B.oplogVersion()

A.getMap('ledger').set('item-0', { title: 'A 改的', amount: 1 })
A.getMap('ledger').set('new-by-A', { title: 'A 新增' }); A.commit()
B.getMap('ledger').set('item-0', { title: 'B 改的', amount: 2 })
B.getMap('ledger').delete('item-1')
B.getMap('ledger').set('new-by-B', { title: 'B 新增' }); B.commit()

const deltaA = A.export({ mode: 'update', from: vvB })
const deltaB = B.export({ mode: 'update', from: vvA })
log('并发增量体积（A→B / B→A）', kb(deltaA.length) + ' / ' + kb(deltaB.length))
A.import(deltaB); B.import(deltaA)
log('并发修改后是否收敛', snap(A) === snap(B))
log('同 key 并发写谁赢', JSON.stringify(A.getMap('ledger').get('item-0')))
log('删除是否复活', (has(A,'item-1') ? '复活（异常）' : '不复活'))
log('双方新增是否都在', JSON.stringify([has(A,'new-by-A'), has(A,'new-by-B')]))

// 3. 幂等
const before = snap(A)
for (let i = 0; i < 5; i++) A.import(deltaB)
log('重复 import 同一增量×5 状态不变', snap(A) === before)
log('重复 import 后 snapshot 体积', kb(full(A).length))

// 4. 冷启动陷阱：空库只收增量
const C0 = new LoroDoc(); C0.setPeerId(4n)
let importErr = '无报错'
try { C0.import(deltaA) } catch (e) { importErr = e.message }
log('空库只收增量 → 条目数（基线 500）', count(C0))
log('空库只收增量 → 异常', importErr)
log('空库只收增量 → 全量体积', kb(full(C0).length))
// 4b. 正确路径
const C = new LoroDoc(); C.setPeerId(4n); C.import(seedSnap); C.import(deltaA)
log('基线+增量 后条目数', count(C))

// 5. 时间旅行
try {
  const f0 = A.frontiers()
  log('frontiers() 形态', JSON.stringify(f0).slice(0, 90))
  A.checkout(vvA ? [{ peer: '2', counter: 0 }] : [])
  log('checkout 旧版本后 item-0', JSON.stringify(A.getMap('ledger').get('item-0')))
  A.checkout(f0)
  log('checkout 回最新后 item-0', JSON.stringify(A.getMap('ledger').get('item-0')))
} catch (e) { log('时间旅行失败', e.message) }

// 6. 体积随规模
for (const n of [500, 2000]) {
  const D = new LoroDoc(); D.setPeerId(5n)
  const L = D.getMap('ledger')
  for (let i = 0; i < n; i++) L.set('k' + i, { title: 't' + i, amount: i })
  D.commit()
  const f = full(D).length
  const emptyVV = new LoroDoc().oplogVersion()
  const dl = D.export({ mode: 'update', from: emptyVV }).length
  log(`账本 ${n} 条：全量 snapshot / 空版本增量`, kb(f) + ' / ' + kb(dl))
}

// 7. 版本向量可读性（判断"远端比我新"）
try {
  const vv = A.oplogVersion()
  log('oplogVersion 类型', vv.constructor.name)
  log('版本向量内容', JSON.stringify([...vv.toJSON().entries()]).slice(0, 120))
  log('version() 与 oplogVersion() 是否同一物', JSON.stringify(A.version().toJSON()) === JSON.stringify(vv.toJSON()) ? '一致' : '不同')
} catch (e) { log('版本向量读取失败', e.message) }

// 8. 文本并发
const T1 = new LoroDoc(); T1.setPeerId(6n)
T1.getText('t').insert(0, '他说：预算超了'); T1.commit()
const T2 = new LoroDoc(); T2.setPeerId(7n); T2.import(full(T1))
T2.getText('t').insert(0, '客户说：排期要提前'); T2.commit()
T1.import(T2.export({ mode: 'update', from: T1.oplogVersion() }))
log('文本并发插入结果', JSON.stringify(T1.getText('t').toString()))
log('乐观更新成本（内存态）', 'A/B 直接改内存，import 后才收敛；需自行监听 subscribe')

console.log('\nJSON:' + JSON.stringify(out))

