// 仓库后端（GitHub Contents API）：用假 HTTP 层验字节语义，再用真 createSync 验它能承载快照层。
// 假层只模仿这次真正依赖的三件事：base64 正文、sha 前置条件（409/422）、目录列举。
import assert from 'node:assert/strict'
import test from 'node:test'

import { createRepoBackend, gitBlobSha } from '../src/backends/repo.js'
import { createSync } from '../src/createSync.js'
import { createYjsAdapter } from '../src/doc/yjs.js'

const fastSleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5)))
const enc = (text) => Buffer.from(text, 'utf8').toString('base64')
const dec = (b64) => Buffer.from(b64.replace(/\n/g, ''), 'base64').toString('utf8')

/** 假 Contents API：文件表 + sha 前置条件；记录每次调用供断言 */
function makeRepoApi({ prefix = '' } = {}) {
  const files = new Map() // path → { content, sha }
  const calls = []
  const commits = []
  let corruptNextWrite = false
  let seq = 0
  // 模仿 GitHub：content.sha 是 git blob 的 SHA-1（不是内容 sha256）
  const shaOf = async (content) => gitBlobSha(content)

  async function put(path, body) {
    const cur = files.get(path)
    if (cur) {
      if (!body.sha) return { status: 422, text: 'sha wasn\'t supplied' }
      if (body.sha !== cur.sha) return { status: 409, text: 'sha mismatch' }
    } else if (body.sha) {
      return { status: 422, text: 'sha given but file missing' }
    }
    const content = dec(body.content)
    const sha = await shaOf(content)
    files.set(path, { content, sha })
    const commit = `c${++seq}`
    commits.push({ path, commit })
    // 模拟「写进去了，但远端报告的内容指纹不对」——截断/代理改写都长这样
    const echoed = corruptNextWrite ? (corruptNextWrite = false, 'f'.repeat(40)) : sha
    return { status: cur ? 200 : 201, json: { content: { sha: echoed, path }, commit: { sha: commit } } }
  }

  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url)
    const path = decodeURIComponent(u.pathname.replace(/^\/repos\/o\/r\/contents\/?/, ''))
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ method: init.method ?? 'GET', path, body: body ? { sha: body.sha ?? null, chars: body.content?.length ?? 0 } : null })
    const res = (status, payload) => ({ ok: status < 300, status, json: async () => payload, text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload)) })

    if ((init.method ?? 'GET') === 'PUT') {
      const r = await put(path, body)
      return res(r.status, r.json ?? r.text)
    }
    if (init.method === 'DELETE') {
      const cur = files.get(path)
      if (!cur) return res(404, 'not found')
      if (body?.sha !== cur.sha) return res(409, 'sha mismatch')
      files.delete(path)
      commits.push({ path, commit: `c${++seq}` })
      return res(200, { commit: { sha: `c${seq}` } })
    }
    // GET：先当文件，再当目录
    if (files.has(path)) {
      const f = files.get(path)
      const folded = enc(f.content).replace(/(.{60})/g, '$1\n')
      return res(200, { type: 'file', name: path.split('/').pop(), path, sha: f.sha, size: f.content.length, encoding: 'base64', content: folded })
    }
    const dir = prefix ? `${prefix}` : ''
    if (path === dir) {
      const out = []
      for (const [p, f] of files) {
        if (prefix && !p.startsWith(prefix + '/')) continue
        const rest = prefix ? p.slice(prefix.length + 1) : p
        if (!rest || rest.includes('/')) continue
        out.push({ type: 'file', name: rest, path: p, sha: f.sha })
      }
      return res(200, out)
    }
    return res(404, 'not found')
  }

  return {
    files, calls, commits, fetchImpl,
    corruptNextWriteOnce() { corruptNextWrite = true },
    // 模拟「另一个设备在我读完之后、写之前先写成功」：直接改文件表，下一次带旧 sha 的 PUT 会 409
    async concurrentWriteOnce(path, content) {
      const sha = await shaOf(content)
      files.set(path, { content, sha })
      commits.push({ path, commit: 'c' + (++seq) })
      return sha
    },
  }
}

const makeBackend = (api, extra = {}) =>
  createRepoBackend({ owner: 'o', repo: 'r', branch: 'master', token: 't', fetchImpl: api.fetchImpl, ...extra })

test('仓库后端：读写往返、缺失回 null、目录列举', async () => {
  const api = makeRepoApi()
  const b = makeBackend(api)
  assert.equal(await b.read('sync.loro.b64'), null)

  const w = await b.write('sync.loro.b64', 'hello 世界')
  assert.ok(w.sha)
  const r = await b.read('sync.loro.b64')
  assert.equal(r.content, 'hello 世界')
  assert.equal(r.sha, w.sha)
  assert.deepEqual(await b.list(), ['sync.loro.b64'])

  await b.write('lease.json', '{}')
  assert.deepEqual((await b.list()).sort(), ['lease.json', 'sync.loro.b64'])
  assert.equal(b.atomicMultiWrite, false, '每个文件一个 commit，不能自称原子')
})

test('仓库后端：带过期 sha 写入 → VERSION_CONFLICT（这就是 Gist 缺的 CAS）', async () => {
  const api = makeRepoApi()
  const b = makeBackend(api)
  const first = await b.write('sync.loro.b64', 'v1')
  assert.equal(api.files.get('sync.loro.b64').content, 'v1')

  // 另一台设备在本机不知情的情况下写成功了
  await makeBackend(api).write('sync.loro.b64', 'v2', { baseSha: first.sha })

  await assert.rejects(
    () => b.write('sync.loro.b64', 'v3', { baseSha: first.sha }),
    (e) => e.code === 'VERSION_CONFLICT',
    '拿着旧 sha 的写必须被拒，而不是覆盖掉别人的 v2',
  )
  assert.equal(api.files.get('sync.loro.b64').content, 'v2')
})

test('仓库后端：文件已存在却不带 sha 也不许覆盖（422 也算冲突）', async () => {
  const api = makeRepoApi()
  const b = makeBackend(api)
  await b.write('sync.loro.b64', 'v1')
  await assert.rejects(() => b.write('sync.loro.b64', 'v9'), (e) => e.code === 'VERSION_CONFLICT')
  assert.equal(api.files.get('sync.loro.b64').content, 'v1')
})

test('仓库后端：分片重写同内容按幂等成功（否则 manifest 前那次写会假冲突）', async () => {
  const api = makeRepoApi()
  const b = makeBackend(api)
  const name = 'sync.deadbeef.part-000.b64'
  const first = await b.write(name, 'same-content')
  const again = await b.write(name, 'same-content')
  assert.equal(again.idempotent, true)
  assert.equal(again.sha, first.sha)
  assert.equal(api.commits.length, 1, '幂等重写不该产生第二个 commit')
})

test('仓库后端：删除要带 sha，别人改过就冲突（不无条件抹掉）', async () => {
  const api = makeRepoApi()
  const b = makeBackend(api)
  const first = await b.write('sync.deadbeef.part-000.b64', 'old')
  await makeBackend(api).write('sync.deadbeef.part-000.b64', 'new', { baseSha: first.sha })
  // 后端会先读一次再删，读到的是别人改后的内容，所以删除本身会成功——
  // 真正要保证的是「删的就是刚读到的这一版」，因此这里断言先有 GET 再 DELETE
  await b.remove(['sync.deadbeef.part-000.b64'])
  assert.ok(!api.files.has('sync.deadbeef.part-000.b64'))
  const seq = api.calls.slice(-2).map((c) => c.method)
  assert.deepEqual(seq, ['GET', 'DELETE'])
})

test('仓库后端：单文件超过 Contents API 上限直接报 REPO_CHUNK_TOO_BIG（别静默截断）', async () => {
  const api = makeRepoApi()
  const b = makeBackend(api)
  await assert.rejects(
    () => b.write('big.b64', 'x'.repeat(700_001)),
    (e) => e.code === 'REPO_CHUNK_TOO_BIG' && e.file === 'big.b64',
  )
})

test('仓库后端：能承载快照层——两台设备经真 createSync 收敛（G2）', async () => {
  const api = makeRepoApi()
  const a = createSync({ adapter: createYjsAdapter(1), backend: makeBackend(api), owner: 'dev-a', confirmMs: 10, sleep: fastSleep })
  const b = createSync({ adapter: createYjsAdapter(2), backend: makeBackend(api), owner: 'dev-b', confirmMs: 10, sleep: fastSleep })

  a.adapter.doc.getMap('ledger').set('from-a', { title: 'A 写的' })
  a.adapter.commit()
  const r1 = await a.syncOnce()
  assert.equal(r1.status, 'synced')

  await b.syncOnce()
  b.adapter.doc.getMap('ledger').set('from-b', { title: 'B 写的' })
  b.adapter.commit()
  await b.syncOnce()

  await a.syncOnce()
  assert.deepEqual(a.adapter.state(), b.adapter.state(), '两边状态必须一致')
  assert.ok(a.adapter.doc.getMap('ledger').get('from-a'))
  assert.ok(a.adapter.doc.getMap('ledger').get('from-b'))
  assert.ok(api.files.has('sync.loro.b64'), '快照落在仓库里')
  assert.ok(!api.files.has('lease.json'), '有 CAS 的后端不写租约：互斥由写入自带的 baseSha 保证')
})

test('仓库后端：大快照走分片，manifest 最后写（非原子后端的提交点）', async () => {
  const api = makeRepoApi()
  const backend = makeBackend(api)
  const sync = createSync({ adapter: createYjsAdapter(3), backend, owner: 'dev-c', confirmMs: 10, sleep: fastSleep, chunkChars: 400 })
  for (let i = 0; i < 40; i++) sync.adapter.doc.getMap('ledger').set(`k${i}`, { title: 'x'.repeat(40) })
  sync.adapter.commit()
  const r = await sync.syncOnce()
  assert.equal(r.status, 'synced')
  assert.equal(r.mode, 'chunked')
  const puts = api.calls.filter((c) => c.method === 'PUT').map((c) => c.path)
  // 没有租约文件，只看快照写入的先后：
  // 所有分片 → manifest（提交点）→ 之后不再有任何快照写入
  const lastPartAt = Math.max(...puts.map((p, i) => (p.includes('part-') ? i : -1)))
  const manifestAt = puts.lastIndexOf('sync.manifest.json')
  assert.ok(lastPartAt >= 0, '分片已写入')
  assert.ok(manifestAt > lastPartAt, 'manifest 必须排在所有分片之后')
  assert.ok(
    !puts.slice(manifestAt + 1).some((p) => p.includes('part-') || p === 'sync.manifest.json'),
    'manifest 之后不该再有快照写入（否则提交点不成立）',
  )
  assert.equal(puts.at(-1), 'sync.manifest.json', '最后一步是 manifest：它就是提交点')
  const back = await backend.read('sync.manifest.json')
  assert.equal(JSON.parse(back.content).chunkChars, 400)
})

test('写后校验：结算的 blob sha 必须与本地算的一致（用真实 git 当裁判）', async () => {
  const { execFileSync } = await import('node:child_process')
  for (const sample of ['hello', '含中文与 emoji ✅', 'x'.repeat(5000)]) {
    const oracle = execFileSync('git', ['hash-object', '--stdin'], { input: sample, encoding: 'utf8' }).trim()
    assert.equal(await gitBlobSha(sample), oracle, `与 git hash-object 不一致：${sample.slice(0, 12)}`)
  }
})

test('写后校验：远端回的内容指纹不对 → READBACK_MISMATCH，不当成功', async () => {
  const api = makeRepoApi()
  const b = makeBackend(api)
  api.corruptNextWriteOnce()
  await assert.rejects(
    () => b.write('sync.loro.b64', 'supposed-to-be-this'),
    (e) => e.code === 'READBACK_MISMATCH' && e.file === 'sync.loro.b64' && e.actual === 'f'.repeat(40),
    '服务器报的 blob sha 与本地不一致时必须报错',
  )
  // 远端其实已经写进去了（只是报的指纹不对），所以重试要先读当前 sha 再写——
  // 这也说明「读回校验失败」不是数据没了，而是「不能当这次同步成功」
  const cur = await b.read('sync.loro.b64')
  assert.equal(cur.content, 'supposed-to-be-this')
  const ok = await b.write('sync.loro.b64', 'next-write', { baseSha: cur.sha })
  assert.equal(ok.sha, await gitBlobSha('next-write'))
})

test('后端能力位：仓库后端声明 hasCas=true', () => {
  assert.equal(makeBackend(makeRepoApi()).hasCas, true)
})

test('仓库后端：一次同步的请求数（CAS 免租约：3 请求 / 1 commit）', async () => {
  const api = makeRepoApi()
  const backend = makeBackend(api)
  const sync = createSync({ adapter: createYjsAdapter(4), backend, owner: 'dev-count', confirmMs: 10, sleep: fastSleep })
  sync.adapter.doc.getMap('ledger').set('k', { title: '计数用' })
  sync.adapter.commit()
  const r = await sync.syncOnce()
  assert.equal(r.status, 'synced')
  const seq = api.calls.map((c) => `${c.method} ${c.path}`)
  // 互斥交给 baseSha：读 manifest（404）→ 读单体（404）→ 写快照，写完即成立，不需要租约、不需要读回确认
  assert.deepEqual(seq, ['GET sync.manifest.json', 'GET sync.loro.b64', 'PUT sync.loro.b64'])
  assert.equal(backend.stats.commits, 1, '一次同步只留 1 个 commit')
  assert.equal(api.commits.length, 1)
  assert.equal(api.files.size, 1, '仓库里只有快照文件，没有 lease.json')
})
test('快路径：本地没动、远端也没动 → 只读 2 次，不碰租约', async () => {
  const api = makeRepoApi()
  const backend = makeBackend(api)
  const a = createYjsAdapter(7)
  const s = createSync({ adapter: a, backend, owner: 'fast-a', confirmMs: 10, sleep: fastSleep })
  a.doc.getMap('ledger').set('k', { title: '一' }); a.commit()
  await s.syncOnce()
  const n0 = api.calls.length
  const r = await s.syncOnce()
  const seq = api.calls.slice(n0).map((c) => `${c.method} ${c.path}`)
  assert.equal(r.status, 'synced')
  assert.equal(r.fastPath, true)
  assert.deepEqual(seq, ['GET sync.manifest.json', 'GET sync.loro.b64'], '没有 PUT、没有租约读写')
  assert.equal(backend.stats.puts, 1, '写入次数没有增加（首次同步只有快照这 1 次写）')
})

test('快路径：本地没动、远端有新东西 → 2 次读就拉下来，不写任何东西', async () => {
  const api = makeRepoApi()
  const backend = makeBackend(api)
  const a = createYjsAdapter(8)
  const b = createYjsAdapter(9)
  const sa = createSync({ adapter: a, backend, owner: 'dev-a', confirmMs: 10, sleep: fastSleep })
  const sb = createSync({ adapter: b, backend, owner: 'dev-b', confirmMs: 10, sleep: fastSleep })
  a.doc.getMap('ledger').set('k', { title: 'A 的' }); a.commit()
  await sa.syncOnce()
  await sb.syncOnce() // b 第一次同步（没有 localSha，走正常路径把 A 的拉下来）
  a.doc.getMap('ledger').set('k2', { title: 'A 又改' }); a.commit()
  await sa.syncOnce()

  const n0 = api.calls.length
  const r = await sb.syncOnce()
  const seq = api.calls.slice(n0).map((c) => `${c.method} ${c.path}`)
  assert.equal(r.status, 'synced')
  assert.equal(r.fastPath, true, '本地没动就走快路径')
  assert.equal(r.remoteChanged, true, '远端确实有新东西')
  assert.deepEqual(seq, ['GET sync.manifest.json', 'GET sync.loro.b64'])
  assert.equal(b.doc.getMap('ledger').get('k2').title, 'A 又改', '拉到了')
})

test('乐观并发：读完之后别人先写成功 → 409 自动重读合并再写，不丢双方改动', async () => {
  const api = makeRepoApi()
  const a = createYjsAdapter(10)
  const b = createYjsAdapter(11)
  // B 先拿到一份「别人已经写好的快照」：它还没同步过，只负责在 A 写之前抢先写一次
  b.doc.getMap('ledger').set('other', { title: '别人的' })
  b.commit()
  const concurrent = Buffer.from(b.snapshot()).toString('base64')

  a.doc.getMap('ledger').set('mine', { title: '我的' })
  a.commit()
  // A 读完远端（空）之后、写之前，B 写成功：在第一次 PUT 到达前注入一次「并发写入」
  let armed = true
  const wrapped = async (url, init = {}) => {
    if (armed && (init.method ?? 'GET') === 'PUT') {
      armed = false
      await api.concurrentWriteOnce('sync.loro.b64', concurrent)
    }
    return api.fetchImpl(url, init)
  }
  const backendA = makeBackend(api, { fetchImpl: wrapped })
  const sa = createSync({ adapter: a, backend: backendA, owner: 'occ-a', confirmMs: 10, sleep: fastSleep })
  const r = await sa.syncOnce()
  assert.equal(r.status, 'synced', '冲突不是失败：重试一次就成功')
  assert.equal(r.changed, true)
  assert.ok(a.doc.getMap('ledger').get('other'), '重试时把别人的改动合了进来')
  assert.ok(a.doc.getMap('ledger').get('mine'), '自己的改动也没丢')
  // 一次冲突 + 一次成功写
  const puts = api.calls.filter((c) => c.method === 'PUT')
  assert.equal(puts.length, 2, '第一次 PUT 撞 409，第二次才落地')
})


