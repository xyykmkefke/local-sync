// M0 探针 1：Yjs 增量捕获 / 幂等 / 收敛 / 体积
import * as Y from 'yjs'

const out = []
const log = (k, v) => { out.push([k, v]); console.log(String(k).padEnd(34), v) }
const kb = (n) => (n / 1024).toFixed(1) + ' KB'
const snap = (doc) => JSON.stringify([...doc.getMap('ledger').entries()].sort())
const svBytes = (doc) => Y.encodeStateVector(doc)
const full = (doc) => Y.encodeStateAsUpdate(doc)
const delta = (doc, sv) => Y.encodeStateAsUpdate(doc, sv)

// --- 1. 基线：造一份 500 条记录的账本 ---
const A = new Y.Doc({ guid: 'probe' })
const B = new Y.Doc({ guid: 'probe' })
const seed = new Y.Doc({ guid: 'probe' })
const ledger = seed.getMap('ledger')
for (let i = 0; i < 500; i++) {
  ledger.set('item-' + i, { title: '记录 ' + i, amount: i, createdAt: 1700000000000 + i })
}
const seedUpdate = full(seed)
Y.applyUpdate(A, seedUpdate)
Y.applyUpdate(B, seedUpdate)
log('基线：全量 update 体积', kb(seedUpdate.byteLength))
log('基线：A/B 是否收敛', snap(A) === snap(B))

// --- 2. 并发修改后互相同步 ---
const svA0 = svBytes(A)
const gA = A.getMap('ledger')
const gB = B.getMap('ledger')
gA.set('item-0', { title: 'A 改的', amount: 1, createdAt: 1700000000000 })
gA.set('new-by-A', { title: 'A 新增', amount: 7 })
gB.set('item-0', { title: 'B 改的', amount: 2, createdAt: 1700000000000 })
gB.delete('item-1')
gB.set('new-by-B', { title: 'B 新增', amount: 9 })

const aDelta = delta(A, svBytes(B))
const bDelta = delta(B, svBytes(A))
Y.applyUpdate(B, aDelta)
Y.applyUpdate(A, bDelta)
log('并发增量体积（A→B / B→A）', kb(aDelta.byteLength) + ' / ' + kb(bDelta.byteLength))
log('并发修改后是否收敛', snap(A) === snap(B))
const g = A.getMap('ledger')
log('同 key 并发写谁赢', JSON.stringify(g.get('item-0')))
log('B 的删除是否保留', !g.has('item-1') ? '已删除（不复活）' : '被复活')
log('双方新增是否都在', JSON.stringify([g.has('new-by-A'), g.has('new-by-B')]))

// --- 3. 幂等：同一条 update 重复应用 5 次 ---
const before = full(A).byteLength
const beforeSnap = snap(A)
for (let i = 0; i < 5; i++) Y.applyUpdate(A, aDelta)
log('重复应用同一 update×5 后状态不变', snap(A) === beforeSnap)
log('重复应用后体积膨胀', kb(before) + ' → ' + kb(full(A).byteLength))

// --- 4. 离线期改动：单独记录事件流，做投递实验 ---
const D = new Y.Doc({ guid: 'probe' })
Y.applyUpdate(D, seedUpdate)
const chunks = []
D.on('update', (u) => chunks.push(u))
D.getMap('ledger').set('late-1', { title: '离线期改动 1' })
D.getMap('ledger').set('late-2', { title: '离线期改动 2' })
D.getMap('ledger').delete('item-2')
log('离线期产生 update 条数', chunks.length)

// 4a. 冷启动陷阱：空库只投增量
const C0 = new Y.Doc({ guid: 'probe' })
for (const u of chunks) Y.applyUpdate(C0, u)
log('空库只收增量 → 条目数（基线 500 条应保留）', C0.getMap('ledger').size)
log('空库只收增量 → 全量体积', kb(full(C0).byteLength))

// 4b. 正确路径：先喂基线快照，再乱序 + 每条重复投递 2 次
const C = new Y.Doc({ guid: 'probe' })
Y.applyUpdate(C, seedUpdate)
for (const u of [...chunks].reverse()) { Y.applyUpdate(C, u); Y.applyUpdate(C, u) }
log('基线+乱序+重复投递 后与源文档一致', snap(C) === snap(D))
log('C 的合并后体积', kb(full(C).byteLength))

// --- 5. 文本冲突（CRDT 与 Map 不同的语义面） ---
const T1 = new Y.Doc(); const T2 = new Y.Doc()
Y.applyUpdate(T2, full(T1))
const txt1 = T1.getText('t'); const txt2 = T2.getText('t')
txt1.insert(0, '他说：预算超了')
txt2.insert(0, '客户说：排期要提前')
Y.applyUpdate(T1, delta(T2, svBytes(T1)))
Y.applyUpdate(T2, delta(T1, svBytes(T2)))
log('文本并发插入结果', JSON.stringify(T1.getText('t').toString()))
log('文本两边一致', T1.getText('t').toString() === T2.getText('t').toString())

// --- 6. 全量快照 vs 增量：账本规模对传输量的影响 ---
for (const n of [500, 2000]) {
  const D = new Y.Doc(); const L = D.getMap('ledger')
  for (let i = 0; i < n; i++) L.set('k' + i, { title: 't' + i, amount: i })
  const f = full(D).byteLength
  const dl = delta(D, new Y.Doc().__proto__ ? Y.encodeStateVector(new Y.Doc()) : null)
  log(`账本 ${n} 条：全量 / 空库增量`, kb(f) + ' / ' + kb(dl.byteLength))
}

// --- 7. 变更归属：能不能回答"谁改了什么" ---
log('Yjs 是否自带作者元数据', '否：update 只有 peer/clientID，无业务作者字段')
log('能否做逐条变更审计', '需自建：before/after 快照 diff（Yjs 无内置事件级历史）')

// 输出 JSON 给后续引用
console.log('\nJSON:' + JSON.stringify(out))
