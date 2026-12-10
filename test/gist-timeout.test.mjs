// Gist 后端除了 raw 下载，get/patch/删除请求也必须有超时边界：
// 网络挂起时请求要能失败并把错误交给上层，而不是无限等待或被吞成成功。
import assert from 'node:assert/strict'
import test from 'node:test'

import { createGistBackend } from '../src/backends/gist.js'
import { createRetryLoop, shouldRetry } from '../src/retry.js'

function fakeGithub({ files = {}, abortAll = false } = {}) {
  const calls = []
  const respond = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  })
  const view = () => ({
    id: 'g1',
    files: Object.fromEntries(
      Object.entries(files).map(([name, content]) => [name, { content, size: content.length, truncated: false }]),
    ),
    history: [{ version: 'v1' }],
  })
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init })
    if (abortAll) {
      const err = new Error('The operation was aborted due to timeout')
      err.name = 'AbortError'
      throw err
    }
    const method = (init.method || 'GET').toUpperCase()
    if (method === 'PATCH') {
      const body = JSON.parse(init.body)
      for (const [name, f] of Object.entries(body.files)) {
        if (f === null) delete files[name]
        else files[name] = f.content
      }
      return respond(200, view())
    }
    if (method === 'GET') return respond(200, view())
    return respond(404, { message: 'not found' })
  }
  return { fetchImpl, calls }
}

test('Gist API 的 GET/PATCH/删除请求都带 AbortSignal 超时', async () => {
  const api = fakeGithub({ files: { 'a.json': '{}' } })
  const backend = createGistBackend({ gistId: 'g1', token: 't', fetchImpl: api.fetchImpl, apiBase: 'https://fake' })

  const first = await backend.read('a.json')
  await backend.write('a.json', '{"x":1}', { baseSha: first.sha })
  await backend.remove(['a.json'])

  assert.ok(api.calls.length >= 3, `至少应有 3 次 API 请求，实际 ${api.calls.length}`)
  for (const { url, init } of api.calls) {
    assert.ok(init.signal instanceof AbortSignal, `${init.method || 'GET'} ${url} 缺少超时 signal`)
  }
})

test('mock fetchImpl 不处理 signal 字段时请求不崩', async () => {
  // 签名只解构 method，signal 被忽略，模拟第三方/旧 mock 不认 signal
  const fetchImpl = async (url, { method = 'GET' } = {}) => {
    assert.equal(method, 'GET')
    return { ok: true, status: 200, json: async () => ({ id: 'g1', files: {}, history: [] }) }
  }
  const backend = createGistBackend({ gistId: 'g1', token: 't', fetchImpl, apiBase: 'https://fake' })
  assert.deepEqual(await backend.list(), [])
})

test('超时 abort 抛错不被吞成成功，上层重试逻辑能识别为 error', async () => {
  const api = fakeGithub({ files: { 'a.json': '{}' }, abortAll: true })
  const backend = createGistBackend({ gistId: 'g1', token: 't', fetchImpl: api.fetchImpl, apiBase: 'https://fake' })

  await assert.rejects(() => backend.read('a.json'), (err) => err.name === 'AbortError')

  const run = async () => {
    try {
      await backend.read('a.json')
      return { status: 'ok' }
    } catch (error) {
      return { status: 'error', error }
    }
  }
  const result = await createRetryLoop({ run, sleep: async () => {} })()
  assert.equal(result.status, 'error')
  assert.equal(result.error.name, 'AbortError')
  assert.equal(shouldRetry(result), false, 'abort 不是可重试错误，应作为 error 上抛而不是当成成功')
})