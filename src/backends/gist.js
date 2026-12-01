// Gist 后端（M2 版）：一次同步只花 3–5 次请求。
// 手段：① 单次 GET 拉全部文件并缓存成「一个 pass」，pass 内所有 read 共享同一次请求；
//       ② PATCH 的响应本身就是权威回显，直接拿它做写后校验，省掉一次 GET；
//       ③ 快照与租约合并成一次多文件 PATCH。
// 已知约束（见 ../../docs/M1-租约协议.md）：无 CAS、≥1MB 截断、秒级往返。
import { contentSha } from '../lease.js'

const API = 'https://api.github.com'

export function createGistBackend({ gistId, token, fetchImpl = globalThis.fetch, apiBase = API } = {}) {
  if (!gistId) throw new Error('createGistBackend: 需要 gistId')
  if (!token) throw new Error('createGistBackend: 需要 token（含 gist scope）')

  let cache = null // Map<name, {content, sha, revision, size}>
  let cachedRevision = null
  const stats = { requests: 0, gets: 0, patches: 0, raw: 0, writeManyCalls: 0 }

  async function request(path, init = {}) {
    stats.requests++
    const res = await fetchImpl(apiBase + path, {
      ...init,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.headers || {}),
      },
    })
    stats[init.method === 'PATCH' ? 'patches' : 'gets']++
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      const err = new Error(`gist api ${res.status}: ${body.slice(0, 200)}`)
      err.status = res.status
      throw err
    }
    return res.json()
  }

  /** 拉一次 gist，填满 cache；fresh 强制绕过缓存（租约确认必须用） */
  async function load({ fresh = false } = {}) {
    if (cache && !fresh) return cache
    const g = await request(`/gists/${gistId}`)
    cachedRevision = g.history?.[0]?.version ?? null
    cache = new Map()
    for (const [name, f] of Object.entries(g.files || {})) {
      let content = f.content ?? ''
      if (f.truncated) {
        // G8：content 超过约 0.9MB 会被截断，必须走 raw_url 拿全量
        const raw = await fetchImpl(f.raw_url)
        stats.raw++
        if (!raw.ok) throw new Error(`raw 读取失败 ${raw.status}`)
        content = await raw.text()
      }
      cache.set(name, { content, sha: await contentSha(content), revision: cachedRevision, size: f.size ?? null })
    }
    return cache
  }

  function memoFromGist(g) {
    const next = new Map()
    for (const [name, f] of Object.entries(g.files || {})) {
      const content = f.content ?? ''
      next.set(name, { content, sha: null, revision: g.history?.[0]?.version ?? null, size: f.size ?? null })
    }
    return next
  }

  async function read(name, { fresh = false } = {}) {
    const files = await load({ fresh })
    const hit = files.get(name)
    if (!hit) return null
    const sha = hit.sha ?? (hit.sha = await contentSha(hit.content))
    return { content: hit.content, sha, revision: hit.revision, size: hit.size }
  }

  /** 多文件一次写入：baseSha 全部校验通过才发 PATCH，写后用响应回显逐字节校验 */
  async function writeMany(entries) {
    if (!entries?.length) return {}
    stats.writeManyCalls++
    const files = await load()
    for (const e of entries) {
      const cur = files.get(e.name)
      if ((cur?.sha ?? null) !== (e.baseSha ?? null)) {
        const err = new Error(`base version mismatch: ${e.name}`)
        err.code = 'VERSION_CONFLICT'
        err.file = e.name
        err.expected = cur?.sha ?? null
        err.actual = e.baseSha ?? null
        throw err
      }
    }

    const body = { files: Object.fromEntries(entries.map((e) => [e.name, { content: e.content }])) }
    const g = await request(`/gists/${gistId}`, { method: 'PATCH', body: JSON.stringify(body) })

    // 回显校验：不等就是被覆盖/截断，必须报错而不是当成功
    const echoed = memoFromGist(g)
    for (const e of entries) {
      const back = echoed.get(e.name)
      if (!back || back.content !== e.content) {
        const err = new Error(`read-back mismatch: ${e.name}`)
        err.code = 'READBACK_MISMATCH'
        err.file = e.name
        throw err
      }
    }
    // 用回显刷新缓存（后续读不再发请求）
    for (const [name, v] of echoed) {
      v.sha = await contentSha(v.content)
      const old = cache?.get(name)
      if (old) {
        old.content = v.content
        old.sha = v.sha
        old.revision = v.revision
      } else if (cache) {
        cache.set(name, v)
      }
    }
    cachedRevision = g.history?.[0]?.version ?? cachedRevision
    return Object.fromEntries(entries.map((e) => [e.name, { sha: echoed.get(e.name).sha, revision: echoed.get(e.name).revision }]))
  }

  return {
    kind: 'gist',
    gistId,
    stats,
    beginPass() { cache = null },
    endPass() { cache = null },
    read,
    writeMany,
    write(name, content, opts = {}) {
      return writeMany([{ name, content, baseSha: opts.baseSha ?? null }]).then((r) => r[name])
    },
    /** 强制刷新一次（供外部诊断用） */
    refresh() { return load({ fresh: true }) },

    async history(limit = 5) {
      const g = await request(`/gists/${gistId}`)
      return (g.history || []).slice(0, limit)
    },
    async readRevision(revision, name) {
      const g = await request(`/gists/${gistId}/${revision}`)
      return g?.files?.[name]?.content ?? null
    },
  }
}
