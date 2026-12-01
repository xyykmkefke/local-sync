// M2：请求数红线。用假的 GitHub API 数一数一次同步到底发了几次请求。
import assert from 'node:assert/strict'
import test from 'node:test'

import { createLoroAdapter } from '../src/doc/loro.js'
import { createGistBackend } from '../src/backends/gist.js'
import { createSync } from '../src/createSync.js'

const fastSleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10)))

function fakeGithub({ truncateEcho = false } = {}) {
  const state = { files: {}, history: [] }
  const calls = { get: 0, patch: 0, other: 0, total: 0 }
  const view = () => ({
    id: 'g1',
    files: Object.fromEntries(Object.entries(state.files).map(([k, v]) => [k, { content: v, size: v.length, truncated: false }])),
    history: state.history.map((v) => ({ version: v })),
  })
  const respond = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  })

  const fetchImpl = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase()
    calls.total++
    if (method === 'GET' && /\/gists\/g1$/.test(url)) {
      calls.get++
      return respond(200, view())
    }
    if (method === 'PATCH' && /\/gists\/g1$/.test(url)) {
      calls.patch++
      const body = JSON.parse(init.body)
      for (const [name, f] of Object.entries(body.files)) {
        state.files[name] = truncateEcho && name.endsWith('.b64') ? f.content.slice(0, 40) : f.content
      }
      state.history.push('v' + state.history.length)
      return respond(200, view())
    }
    calls.other++
    return respond(404, { message: 'not found' })
  }
  return { fetchImpl, calls, state }
}

test('M2 请求数：一次有变更的同步 ≤ 5 次请求（旧版是 13）', async () => {
  const api = fakeGithub()
  const backend = createGistBackend({ gistId: 'g1', token: 't', fetchImpl: api.fetchImpl, apiBase: 'https://fake' })
  const sync = createSync({ adapter: createLoroAdapter(1), backend, owner: 'dev-a', confirmMs: 5, sleep: fastSleep })

  sync.adapter.doc.getMap('ledger').set('k', { title: 'x' })
  sync.adapter.doc.commit()
  const r = await sync.syncOnce()
  assert.equal(r.status, 'synced')
  assert.ok(api.calls.total <= 5, `实际 ${api.calls.total} 次（get=${api.calls.get} patch=${api.calls.patch}）`)
  assert.ok(api.calls.get <= 2, 'GET 不应超过 2 次（首读 + 租约确认）')
})

test('M2 请求数：无变更的同步 ≤ 4 次请求', async () => {
  const api = fakeGithub()
  const backend = createGistBackend({ gistId: 'g1', token: 't', fetchImpl: api.fetchImpl, apiBase: 'https://fake' })
  const sync = createSync({ adapter: createLoroAdapter(1), backend, owner: 'dev-a', confirmMs: 5, sleep: fastSleep })
  sync.adapter.doc.getMap('ledger').set('k', { title: 'x' })
  sync.adapter.doc.commit()
  await sync.syncOnce()

  api.calls.total = 0; api.calls.get = 0; api.calls.patch = 0
  const r = await sync.syncOnce()
  assert.equal(r.status, 'synced')
  assert.equal(r.changed, false)
  assert.ok(api.calls.total <= 4, `实际 ${api.calls.total} 次（get=${api.calls.get} patch=${api.calls.patch}）`)
})

test('M2 正确性：一次同步后远端状态与本地一致（缓存没把数据读丢）', async () => {
  const api = fakeGithub()
  const backend = createGistBackend({ gistId: 'g1', token: 't', fetchImpl: api.fetchImpl, apiBase: 'https://fake' })
  const a = createSync({ adapter: createLoroAdapter(1), backend, owner: 'a', confirmMs: 5, sleep: fastSleep })
  a.adapter.doc.getMap('ledger').set('k1', { title: '一' })
  a.adapter.doc.commit()
  await a.syncOnce()

  // 另一个后端实例（模拟另一台设备，无共享缓存）
  const backend2 = createGistBackend({ gistId: 'g1', token: 't', fetchImpl: api.fetchImpl, apiBase: 'https://fake' })
  const b = createSync({ adapter: createLoroAdapter(2), backend: backend2, owner: 'b', confirmMs: 5, sleep: fastSleep })
  await b.syncOnce()
  assert.equal(b.adapter.size(), 1)
  b.adapter.doc.getMap('ledger').set('k2', { title: '二' })
  b.adapter.doc.commit()
  await b.syncOnce()
  await a.syncOnce()
  assert.deepEqual(a.adapter.state(), b.adapter.state())
  assert.equal(a.adapter.size(), 2)
})

test('M2 回显校验：PATCH 回显被截断 → READBACK_MISMATCH', async () => {
  const api = fakeGithub({ truncateEcho: true })
  const backend = createGistBackend({ gistId: 'g1', token: 't', fetchImpl: api.fetchImpl, apiBase: 'https://fake' })
  const sync = createSync({ adapter: createLoroAdapter(1), backend, owner: 'a', confirmMs: 5, sleep: fastSleep })
  sync.adapter.doc.getMap('ledger').set('k', { title: 'x' })
  sync.adapter.doc.commit()
  const r = await sync.syncOnce()
  assert.equal(r.status, 'error')
  assert.equal(r.error.code, 'READBACK_MISMATCH')
  assert.equal(sync.status.conflicts, 1)
})
