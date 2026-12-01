// 量化：一次同步到底几次请求（用假 GitHub API 计数，不联网）
import { createLoroAdapter } from '../src/doc/loro.js'
import { createGistBackend } from '../src/backends/gist.js'
import { createSync } from '../src/createSync.js'

function fakeGithub({ latencyMs = 0 } = {}) {
  const state = { files: {}, history: [] }
  const calls = { get: 0, patch: 0, total: 0 }
  const view = () => ({
    id: 'g1',
    files: Object.fromEntries(Object.entries(state.files).map(([k, v]) => [k, { content: v, size: v.length, truncated: false }])),
    history: state.history.map((v) => ({ version: v })),
  })
  const wait = () => (latencyMs ? new Promise((r) => setTimeout(r, latencyMs)) : Promise.resolve())
  const fetchImpl = async (url, init = {}) => {
    await wait()
    const method = (init.method || 'GET').toUpperCase()
    calls.total++
    if (method === 'GET' && /\/gists\/g1$/.test(url)) {
      calls.get++
      return { ok: true, status: 200, json: async () => view(), text: async () => '' }
    }
    if (method === 'PATCH' && /\/gists\/g1$/.test(url)) {
      calls.patch++
      const body = JSON.parse(init.body)
      for (const [n, f] of Object.entries(body.files)) state.files[n] = f.content
      state.history.push('v' + state.history.length)
      return { ok: true, status: 200, json: async () => view(), text: async () => '' }
    }
    calls.total--
    return { ok: false, status: 404, json: async () => ({}), text: async () => 'not found' }
  }
  return { fetchImpl, calls, state }
}

const api = fakeGithub({ latencyMs: 1200 }) // 模拟真实 Gist 的 1.2s 往返
const backend = createGistBackend({ gistId: 'g1', token: 't', fetchImpl: api.fetchImpl, apiBase: 'https://fake' })
const sync = createSync({ adapter: createLoroAdapter(1), backend, owner: 'dev-a', confirmMs: 250 })

sync.adapter.doc.getMap('ledger').set('coffee', { amount: 18 })
sync.adapter.doc.commit()
const t0 = Date.now()
const r = await sync.syncOnce()
console.log('有变更同步', r.status, '请求数', api.calls.total, `(GET ${api.calls.get} / PATCH ${api.calls.patch})`, '耗时', Date.now() - t0, 'ms')

api.calls.total = 0; api.calls.get = 0; api.calls.patch = 0
const t1 = Date.now()
const r2 = await sync.syncOnce()
console.log('无变更同步', r2.status, 'changed=' + r2.changed, '请求数', api.calls.total, `(GET ${api.calls.get} / PATCH ${api.calls.patch})`, '耗时', Date.now() - t1, 'ms')
