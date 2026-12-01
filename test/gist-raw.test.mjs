// G8：≥1MB 文件在 API 里是截断的。真踩到的坑：一次性把所有截断文件都下载补齐，
// 会让 list()/remove() 这种「只想知道有哪些文件」的操作也卡在大文件下载上（而且一旦下载失败就彻底卡死）。
import assert from 'node:assert/strict'
import test from 'node:test'

import { createGistBackend } from '../src/backends/gist.js'

function fakeGithub({ big = 'B'.repeat(1_050_000), rawFails = false } = {}) {
  const state = { files: { 'sync.loro.b64': big, 'lease.json': '{"owner":"a"}' } }
  const calls = { get: 0, patch: 0, raw: 0 }
  const respond = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  })
  const view = () => ({
    id: 'g1',
    files: Object.fromEntries(
      Object.entries(state.files).map(([name, content]) => [
        name,
        // 大文件按 GitHub 的真实语义：截断、给出 raw_url、size 如实
        content.length > 921_600
          ? { content: content.slice(0, 841_015), size: content.length, truncated: true, raw_url: `https://raw.fake/${name}` }
          : { content, size: content.length, truncated: false },
      ]),
    ),
    history: [{ version: 'v1' }],
  })

  const fetchImpl = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase()
    if (url.startsWith('https://raw.fake/')) {
      calls.raw++
      if (rawFails) return respond(500, 'raw down')
      return respond(200, big)
    }
    if (method === 'GET' && /\/gists\/g1$/.test(url)) {
      calls.get++
      return respond(200, view())
    }
    if (method === 'PATCH' && /\/gists\/g1$/.test(url)) {
      calls.patch++
      const body = JSON.parse(init.body)
      for (const [name, f] of Object.entries(body.files)) {
        if (f === null) delete state.files[name]
        else state.files[name] = f.content
      }
      return respond(200, view())
    }
    return respond(404, { message: 'not found' })
  }
  return { fetchImpl, calls, state }
}

test('G8 懒加载：list() 不下载大文件，只有真要内容时才走 raw', async () => {
  const api = fakeGithub()
  const backend = createGistBackend({ gistId: 'g1', token: 't', fetchImpl: api.fetchImpl, apiBase: 'https://fake' })

  const names = await backend.list()
  assert.deepEqual(names.sort(), ['lease.json', 'sync.loro.b64'])
  assert.equal(api.calls.raw, 0, 'list() 不该付 raw 下载的代价')

  const hit = await backend.read('sync.loro.b64')
  assert.equal(api.calls.raw, 1)
  assert.equal(hit.content.length, 1_050_000, '拿到的必须是全量而不是截断的 841,015')
  assert.equal(hit.size, 1_050_000)
})

test('G8 阻塞自愈：超大文件读不动时，仍然能把它删掉（否则这口 gist 就废了）', async () => {
  const api = fakeGithub({ rawFails: true })
  const backend = createGistBackend({ gistId: 'g1', token: 't', fetchImpl: api.fetchImpl, apiBase: 'https://fake' })

  assert.deepEqual((await backend.list()).sort(), ['lease.json', 'sync.loro.b64'])
  await backend.remove(['sync.loro.b64'])
  assert.deepEqual(await backend.list(), ['lease.json'])
  assert.equal(await backend.read('sync.loro.b64'), null)
})

test('G8 raw 失败 → RAW_FETCH_FAILED，不是糊里糊涂的成功', async () => {
  const api = fakeGithub({ rawFails: true })
  const backend = createGistBackend({ gistId: 'g1', token: 't', fetchImpl: api.fetchImpl, apiBase: 'https://fake' })
  await assert.rejects(() => backend.read('sync.loro.b64'), (e) => e.code === 'RAW_FETCH_FAILED')
})
