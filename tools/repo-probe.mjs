// 真仓库探针：拿一个临时私有仓库，验「Contents API 的 sha 是不是真 CAS」，
// 再让 createSync 在真网络上跑一轮，最后把仓库删掉。
//
// 要验的三件事（都不是读文档能确定的）：
//   1. 文件已存在时，不带 sha 的 PUT 是否被拒（422）——否则「先写后读回」的兜底没意义；
//   2. 带过期 sha 的 PUT 是否被拒（409）——这是 Gist 缺的那道前置条件；
//   3. 快照层能不能在真仓库上跑通（读 → 合并 → 写 → 读回），以及一次同步花几次请求。
//
// 用法：pwsh -c "$env:GITHUB_TOKEN = (gh auth token); node tools/repo-probe.mjs"
// 需要 gh 已登录（repo scope）；删除仓库需要 delete_repo scope，缺了会留下临时仓库并打印名字。

import { execFileSync } from 'node:child_process'
import { createRepoBackend, gitBlobSha } from '../src/backends/repo.js'
import { createSync } from '../src/createSync.js'
import { createYjsAdapter } from '../src/doc/yjs.js'

const token = process.env.GITHUB_TOKEN
if (!token) {
  console.error('缺 GITHUB_TOKEN：先跑 $env:GITHUB_TOKEN = (gh auth token)')
  process.exit(2)
}

const user = execFileSync('gh', ['api', 'user', '--jq', '.login'], { encoding: 'utf8' }).trim()
const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)
const name = `local-sync-probe-${stamp}`

const log = (...a) => console.log(...a)
const out = { repo: null, steps: {}, verdict: {} }

function gh(args, { allowFail = false } = {}) {
  try {
    return execFileSync('gh', args, { encoding: 'utf8' }).trim()
  } catch (e) {
    if (allowFail) return null
    throw e
  }
}

/** 给探针用的小工具：只关心 code，不抛 */
async function grab(promise) {
  try {
    return { ok: true, value: await promise }
  } catch (e) {
    return { ok: false, code: e.code ?? null, status: e.status ?? null, message: e.message }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

try {
  log(`建临时私有仓库 ${user}/${name} …`)
  gh(['repo', 'create', `${user}/${name}`, '--private', '--add-readme', '--description', 'local-sync 探针（可删）'])
  const branch = gh(['api', `repos/${user}/${name}`, '--jq', '.default_branch'])
  out.repo = { full: `${user}/${name}`, branch }
  log(`  默认分支 ${branch}`)

  const backend = createRepoBackend({ owner: user, repo: name, branch, token })

  // 1. 缺文件 → null
  out.steps.readMissing = await backend.read('sync.loro.b64')
  log(`读不存在的文件 → ${out.steps.readMissing}`)

  // 2. 首次写
  const first = await backend.write('sync.loro.b64', 'probe-v1')
  out.steps.firstWrite = first
  out.steps.blobShaMatches = first.sha === (await gitBlobSha('probe-v1'))
  log(`首次写入 sha=${first.sha}（与本地 git blob sha 一致：${out.steps.blobShaMatches}）`)

  // 3. 不带 sha 覆盖已存在文件
  const noSha = await grab(backend.write('sync.loro.b64', 'probe-no-sha'))
  out.steps.overwriteWithoutSha = { code: noSha.code ?? null, rejected: !noSha.ok }
  log(`已存在却不带 sha → ${noSha.ok ? '居然写成了（危险）' : `被拒 code=${noSha.code} status=${noSha.status}`}`)

  // 4. 过期 sha（模拟另一台设备已经写过一版）
  const other = createRepoBackend({ owner: user, repo: name, branch, token })
  const second = await other.write('sync.loro.b64', 'probe-v2', { baseSha: first.sha })
  out.steps.otherDeviceWrite = second
  const stale = await grab(backend.write('sync.loro.b64', 'probe-v3', { baseSha: first.sha }))
  out.steps.staleShaWrite = { code: stale.code ?? null, rejected: !stale.ok }
  log(`过期 sha 写入 → ${stale.ok ? '居然写成了（危险）' : `被拒 code=${stale.code}`}`)

  // 5. 现在远端应当还是 v2
  const now = await backend.read('sync.loro.b64')
  out.steps.contentAfterConflict = now.content
  log(`冲突后远端内容 = ${now.content}`)

  // 6. 快照层真跑：两台设备、真网络
  const adapterA = createYjsAdapter(11)
  const adapterB = createYjsAdapter(12)
  const backendA = createRepoBackend({ owner: user, repo: name, branch, token, basePath: 'snap' })
  const backendB = createRepoBackend({ owner: user, repo: name, branch, token, basePath: 'snap' })
  const syncA = createSync({ adapter: adapterA, backend: backendA, owner: 'probe-a', confirmMs: 50, sleep })
  const syncB = createSync({ adapter: adapterB, backend: backendB, owner: 'probe-b', confirmMs: 50, sleep })

  adapterA.doc.getMap('ledger').set('from-a', { title: 'A 写的' })
  adapterA.commit()
  const ra = await syncA.syncOnce()
  out.steps.syncA = { status: ra.status, changed: ra.changed, requests: syncA.status.requests }

  const rb0 = await syncB.syncOnce()
  out.steps.syncBPull = { status: rb0.status, remoteChanges: rb0.remoteChanges, requests: syncB.status.requests }
  adapterB.doc.getMap('ledger').set('from-b', { title: 'B 写的' })
  adapterB.commit()
  const rb = await syncB.syncOnce()
  out.steps.syncB = { status: rb.status, changed: rb.changed, requests: syncB.status.requests }

  const ra2 = await syncA.syncOnce()
  out.steps.syncAAgain = { status: ra2.status, requests: syncA.status.requests }
  out.steps.converged = JSON.stringify(adapterA.state()) === JSON.stringify(adapterB.state())
  out.steps.itemsOnBoth = {
    a: Object.keys(adapterA.state().items ?? adapterA.state() ?? {}).length,
    hasFromA: !!adapterA.doc.getMap('ledger').get('from-a'),
    hasFromB: !!adapterA.doc.getMap('ledger').get('from-b'),
  }
  log(`两台设备收敛：${out.steps.converged}`)
  out.steps.backendStats = { a: { ...backendA.stats }, b: { ...backendB.stats } }
  log(`请求数（累计）：A ${JSON.stringify(backendA.stats)}`)
  log(`请求数（累计）：B ${JSON.stringify(backendB.stats)}`)

  // 7. 目录与删除
  const listed = await backend.list()
  out.steps.list = listed
  await backend.remove(['sync.loro.b64'])
  out.steps.removed = (await backend.read('sync.loro.b64')) === null
  log(`仓库根目录：${listed.join(', ')}；删除后读回 null：${out.steps.removed}`)
} catch (e) {
  out.error = { message: e.message, code: e.code ?? null, status: e.status ?? null }
  log(`探针中途失败：${e.message}`)
} finally {
  // 不管成功失败都尝试删临时仓库；删不掉就打印名字（别把垃圾留在账号里）
  const deleted = gh(['repo', 'delete', `${user}/${name}`, '--yes'], { allowFail: true })
  out.cleanup = deleted === null ? `删除失败，请手动删 ${user}/${name}` : '已删除'
  log(`清理：${out.cleanup}`)
}

const v = {
  blobShaMatches: out.steps.blobShaMatches === true,
  overwriteWithoutShaRejected: out.steps.overwriteWithoutSha?.rejected === true,
  staleShaRejected: out.steps.staleShaWrite?.rejected === true,
  contentSurvivedConflict: out.steps.contentAfterConflict === 'probe-v2',
  converged: out.steps.converged === true,
  bothWritesVisible: out.steps.itemsOnBoth?.hasFromA === true && out.steps.itemsOnBoth?.hasFromB === true,
  removed: out.steps.removed === true,
  noError: !out.error,
}
out.verdict = { ...v, ok: Object.values(v).every(Boolean) }
console.log(JSON.stringify(out, null, 2))
process.exitCode = out.verdict.ok ? 0 : 1
