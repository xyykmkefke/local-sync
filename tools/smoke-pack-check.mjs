// 干净项目自检：这个文件会被复制进一个**临时目录**运行，只允许 import 包名 'local-sync'。
// 目的：证明「别人 npm i 之后照 README 能跑」，而不是「本仓库里能跑」（本仓库 src/ 与测试同源，
// 很容易掩盖发布面缺失——真实踩过：没有 exports 映射、两种适配器的 commit() 不对称）。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import * as api from 'local-sync'

const steps = []
const ok = (k, v) => { steps.push({ k, v }); console.log(`[ok] ${k}: ${v === true ? 'true' : JSON.stringify(v)}`) }

// ① 公开面
const REQUIRED = ['createSync', 'createLoroAdapter', 'createYjsAdapter', 'createGistBackend', 'createFileBackend',
  'MemoryBackend', 'createFakeBackend', 'createTabLink', 'createRetryLoop', 'getOrCreatePeerId', 'docKeyFor']
for (const k of REQUIRED) assert.equal(typeof api[k], 'function', `包入口缺少导出：${k}`)
ok('公开面', `${Object.keys(api).length} 个符号，必需的 ${REQUIRED.length} 个齐全`)

// ② 两种引擎各做一次真实的文件后端往返（不用网络、不用 token）
async function roundTrip(kind, dir) {
  const { createSync, createFileBackend } = api
  const create = kind === 'yjs' ? api.createYjsAdapter : api.createLoroAdapter
  const A = create(101)
  const B = create(202)
  const sA = createSync({ adapter: A, backend: createFileBackend({ dir }), owner: 'A' })
  const sB = createSync({ adapter: B, backend: createFileBackend({ dir }), owner: 'B' })

  A.doc.getMap('ledger').set('a1', { text: 'A 写的第一条', at: 1 })
  A.commit() // 两个适配器都提供 commit()：Loro 真提交，Yjs 空实现
  const r1 = await sA.syncOnce()
  assert.equal(r1.status, 'synced', `${kind}：A 首次同步应 synced，实际 ${r1.status}/${r1.reason ?? ''}`)
  const r2 = await sB.syncOnce()
  assert.equal(r2.status, 'synced', `${kind}：B 首次同步应 synced，实际 ${r2.status}`)
  const bSeesA = [...B.doc.getMap('ledger').keys()]
  assert.deepEqual(bSeesA, ['a1'], `${kind}：B 没读到 A 的条目`)

  B.doc.getMap('ledger').set('b1', { text: 'B 加的第二条', at: 2 })
  B.commit()
  const r3 = await sB.syncOnce()
  assert.equal(r3.status, 'synced', `${kind}：B 写回应 synced`)
  const r4 = await sA.syncOnce()
  assert.equal(r4.status, 'synced', `${kind}：A 回读应 synced`)
  const aSeesB = [...A.doc.getMap('ledger').keys()].sort()
  assert.deepEqual(aSeesB, ['a1', 'b1'], `${kind}：A 没读到 B 的条目`)

  ok(`${kind} 文件后端往返`, { A首次同步: r1.status, B读到: bSeesA, B写回: r3.status, A最终看到: aSeesB })
  return { A, sA }
}

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-pack-'))
const loro = await roundTrip('loro', path.join(base, 'loro'))
const yjs = await roundTrip('yjs', path.join(base, 'yjs'))

// ③ 两种引擎都快照可写可读（体积比不在这里断言：倍率随语料重复度变，
//    模板化语料能到 Loro 的 1/2–1/12，自然语言两家持平，用 `npm run measure:engine` 看全表）
for (const [label, { A }] of [['loro', loro], ['yjs', yjs]]) {
  for (let i = 0; i < 200; i++) A.doc.getMap('ledger').set(`seed-${i}`, { text: `第 ${i} 条示例记录，内容长度接近真实待办`, at: i })
  A.commit()
}
const sizes = { loro: loro.A.snapshot().length, yjs: yjs.A.snapshot().length }
assert.ok(sizes.loro > 0 && sizes.yjs > 0)
assert.equal(loro.A.size(), 202, 'loro 应含 200 条种子 + 往返各 1 条')
assert.equal(yjs.A.size(), 202, 'yjs 应含 200 条种子 + 往返各 1 条')
ok('200 条快照可写可读（体积仅记录，别当倍率结论）', sizes)

// ④ 重试策略：不碰网络，用假时钟验证「限流会退避、冲突不重试」
let attempts = 0
const loop = api.createRetryLoop({
  run: async () => {
    attempts++
    if (attempts < 3) return { status: 'error', error: { code: 'RATE_LIMITED', retryAfterMs: 10 } }
    return { status: 'synced' }
  },
  sleep: async () => {},
})
const final = await loop()
assert.equal(final.status, 'synced')
assert.equal(attempts, 3)
assert.equal(api.shouldRetry({ status: 'error', error: { code: 'GIST_CONFLICT' } }), true)
assert.equal(api.shouldRetry({ status: 'error', error: { code: 'VERSION_CONFLICT' } }), false)
assert.equal(api.nextDelayMs({ error: { code: 'RATE_LIMITED' } }, 0), 5000)
ok('重试策略', { 尝试: attempts, 最终: final.status })

// ⑤ 引擎 key 隔离（换引擎不能读到另一家的字节）
assert.notEqual(api.docKeyFor('loro'), api.docKeyFor('yjs'))
assert.notEqual(api.cloudPrefixFor('loro'), api.cloudPrefixFor('yjs'))
assert.equal(api.engineSpec('yjs').needsWasm, false)
ok('引擎 key 隔离', { loro: api.docKeyFor('loro'), yjs: api.docKeyFor('yjs') })

// ⑥ 类型面：装上之后 exports.types 指向的文件必须真在包里，且 tsc 能照它编译一段真实用法
const pkgDir = path.join(process.cwd(), 'node_modules', 'local-sync')
const installed = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
assert.equal(typeof installed.types, 'string', 'package.json 缺顶层 types')
const dangling = []
for (const [subpath, target] of Object.entries(installed.exports)) {
  if (subpath === './package.json') continue
  assert.equal(typeof target, 'object', `${subpath} 的 exports 应该是 {types, import, default}`)
  for (const rel of [target.types, target.import]) {
    if (!fs.existsSync(path.join(pkgDir, rel))) dangling.push(`${subpath} → ${rel}`)
  }
}
assert.deepEqual(dangling, [], `exports 指向的文件在包里不存在：${dangling.join('，')}`)

const tsc = process.env.LS_TSC
assert.ok(tsc && fs.existsSync(tsc), '没拿到本仓库的 tsc 路径（LS_TSC）')
fs.writeFileSync(path.join(process.cwd(), 'type-probe.ts'), [
  "import { createSync, createYjsAdapter, createFileBackend, createRepoBackend, shouldRetry, nextDelayMs } from 'local-sync'",
  "import { createTabLink } from 'local-sync/tabs'",
  "import type { SyncResult } from 'local-sync'",
  'async function main() {',
  '  const sync = createSync({ adapter: createYjsAdapter(7), backend: createFileBackend({ dir: "./snap" }), owner: "me" })',
  '  const r: SyncResult = await sync.syncOnce()',
  '  if (r.status === "synced") console.log(r.bytes, r.sha)',
  '  else if (r.status === "error") console.error(r.error.message)',
  '  sync.start({ intervalMs: 60_000, onResult: (x) => console.log(x.status) })',
  '  const repo = createRepoBackend({ owner: "o", repo: "r", token: "t" })',
  '  console.log(repo.hasCas, createTabLink({ channelName: "t" }).peers(), shouldRetry(r), nextDelayMs(r, 0))',
  '}',
  'void main()',
  '',
].join('\n'))
const tscRun = spawnSync(process.execPath, [tsc, '--noEmit', '--strict', '--target', 'es2022', '--module', 'nodenext',
  '--moduleResolution', 'nodenext', '--lib', 'es2022,dom', '--skipLibCheck', 'type-probe.ts'], { encoding: 'utf8' })
assert.equal(tscRun.status, 0, `tsc 按装上的包编译失败：\n${tscRun.stdout}\n${tscRun.stderr}`)
ok('类型面', { 顶层types: installed.types, 子路径: Object.keys(installed.exports).length, tsc: '0 error' })

fs.rmSync(base, { recursive: true, force: true })
console.log(`SMOKE_RESULT ${JSON.stringify({ ok: true, steps: steps.length })}`)
