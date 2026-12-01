// 探针：Gist 的一次 PATCH 写多文件，失败时到底是「整批回滚」还是「部分生效」？
// 结论决定 snapshotStore 能不能把 manifest 与分片合进同一次 PATCH（省 1~2 次往返）。
// 做法：临时建一个 secret gist，构造必然失败的混合请求，失败后回读看合法文件有没有被改。
import { randomUUID } from 'node:crypto'

const token = process.env.GITHUB_TOKEN
if (!token) throw new Error('需要 $env:GITHUB_TOKEN（gh auth token）')

const API = 'https://api.github.com'
const headers = {
  accept: 'application/vnd.github+json',
  authorization: `Bearer ${token}`,
  'x-github-api-version': '2022-11-28',
  'content-type': 'application/json',
}
const results = []
const t0 = Date.now()
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)

async function call(method, path, body) {
  const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* 非 JSON */ }
  return { status: res.status, ok: res.ok, json, text: text.slice(0, 300) }
}

const readFile = async (id, name) => {
  const g = await call('GET', `/gists/${id}`)
  const f = g.json?.files?.[name]
  return { content: f?.content ?? null, size: f?.size ?? null, revisions: g.json?.history?.length ?? null }
}

// ── 建临时 gist ──────────────────────────────────────────────────
const created = await call('POST', '/gists', {
  description: 'atomic-patch 探针（用完即删）',
  public: false,
  files: {
    'ok.txt': { content: 'ok-原值' },
    'ok2.txt': { content: 'ok2-原值' },
  },
})
if (!created.ok) throw new Error(`建 gist 失败 ${created.status} ${created.text}`)
const gistId = created.json.id
const gistUrl = created.json.html_url
log('临时 gist：', gistUrl)

const cases = []
async function scenario(name, body, expectFiles = ['ok.txt', 'ok2.txt']) {
  const before = Object.fromEntries(await Promise.all(expectFiles.map(async (n) => [n, (await readFile(gistId, n)).content])))
  const beforeRev = (await call('GET', `/gists/${gistId}`)).json?.history?.length ?? null
  const t = Date.now()
  const res = await call('PATCH', `/gists/${gistId}`, { files: body })
  const ms = Date.now() - t
  const after = Object.fromEntries(await Promise.all(expectFiles.map(async (n) => [n, (await readFile(gistId, n)).content])))
  const afterRev = (await call('GET', `/gists/${gistId}`)).json?.history?.length ?? null
  const changed = Object.fromEntries(expectFiles.map((n) => [n, before[n] !== after[n]]))
  // 只有「请求失败」才谈得上部分生效；200 的成功请求里没被点名的文件当然不变，那不叫部分应用
  const partial = res.status >= 400 && Object.values(changed).some(Boolean)
  const row = {
    name,
    status: res.status,
    message: res.json?.message ?? null,
    ms,
    changed,
    partialApplied: partial,
    revisions: { before: beforeRev, after: afterRev },
  }
  cases.push(row)
  log(name, `→ ${res.status}`, Object.keys(changed).filter((k) => changed[k]).length ? `已变: ${Object.entries(changed).filter(([, v]) => v).map(([k]) => k)}` : '全部未变', `${ms}ms`)
  return row
}

// ── 场景 1：合法文件 + 非法文件名（含斜杠）───────────────────────
await scenario('非法文件名(合法项在前)', { 'ok.txt': { content: '被改了吗-1' }, 'bad/name.txt': { content: 'x' } })
await scenario('非法文件名(合法项在后)', { 'bad/name2.txt': { content: 'x' }, 'ok.txt': { content: '被改了吗-2' } })

// ── 场景 2：合法文件 + 删除不存在的文件（我们真踩过 422）─────────
await scenario('删除不存在的文件', { 'ok.txt': { content: '被改了吗-3' }, 'nope.txt': null })

// ── 场景 3：合法文件 + 非字符串内容（类型错误）─────────────────
await scenario('内容类型非法', { 'ok.txt': { content: '被改了吗-4' }, 'ok2.txt': { content: 12345 } })

// ── 场景 4：合法文件 + 空文件名（另一种校验失败）──────────────────
await scenario('空文件名', { 'ok.txt': { content: '被改了吗-5' }, '': { content: 'y' } })

// ── 场景 5：成功的多文件写入，看是不是只产生一个 revision ────────
{
  const beforeRev = (await call('GET', `/gists/${gistId}`)).json?.history?.length ?? 0
  const t = Date.now()
  const files = { 'ok.txt': { content: '新值-A' }, 'ok2.txt': { content: '新值-B' } }
  for (let i = 0; i < 3; i++) files[`f${i}.txt`] = { content: `新文件 ${i}` }
  const res = await call('PATCH', `/gists/${gistId}`, { files })
  const ms = Date.now() - t
  const afterRev = (await call('GET', `/gists/${gistId}`)).json?.history?.length ?? 0
  const a = await readFile(gistId, 'ok.txt')
  const b = await readFile(gistId, 'ok2.txt')
  const row = {
    name: '五文件一次 PATCH（成功）',
    status: res.status,
    ms,
    applied: { ok: a.content === '新值-A', ok2: b.content === '新值-B' },
    revisionsAdded: afterRev - beforeRev,
  }
  cases.push(row)
  log(row.name, `→ ${res.status}`, JSON.stringify(row.applied), `新增 revision=${row.revisionsAdded}`, `${ms}ms`)
}

// ── 收尾：删掉临时 gist ───────────────────────────────────────────
const del = await call('DELETE', `/gists/${gistId}`)
log('删除临时 gist：', del.status)

const anyPartial = cases.some((c) => c.partialApplied)
const failedCases = cases.filter((c) => c.status >= 400)
const atomicOnFailure = failedCases.length > 0 && failedCases.every((c) => !c.partialApplied)
const successCase = cases.find((c) => c.name.includes('成功'))
console.log(
  JSON.stringify(
    {
      gistUrl,
      atomicOnFailure,
      anyPartial,
      failedCases: failedCases.length,
      revisionsAddedByOnePatch: successCase?.revisionsAdded ?? null,
      cases,
      seconds: Number(((Date.now() - t0) / 1000).toFixed(1)),
    },
    null,
    2,
  ),
)
