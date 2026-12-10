// Gist 后端（M2 版）：一次同步只花 3–5 次请求。
// 手段：① 单次 GET 拉全部文件并缓存成「一个 pass」，pass 内所有 read 共享同一次请求；
//       ② PATCH 的响应本身就是权威回显，直接拿它做写后校验，省掉一次 GET；
//       ③ 快照与租约合并成一次多文件 PATCH。
// 已知约束（见 ../../docs/M1-租约协议.md）：无 CAS、≥1MB 截断、秒级往返。
import { contentSha } from '../lease.js'

const API = 'https://api.github.com'
// 单次 Gist API 请求的超时预算：网络挂起时必须能失败，交给上层重试逻辑判断，而不是无限等待。
const REQUEST_TIMEOUT_MS = 30_000
// raw 直链用于下载大文件，给更长的预算。
const RAW_TIMEOUT_MS = 60_000

export function createGistBackend({ gistId, token, fetchImpl = globalThis.fetch, apiBase = API } = {}) {
  if (!gistId) throw new Error('createGistBackend: 需要 gistId')
  if (!token) throw new Error('createGistBackend: 需要 token（含 gist scope）')

  let cache = null // Map<name, {content, sha, revision, size}>
  let cachedRevision = null
  const stats = { requests: 0, gets: 0, patches: 0, raw: 0, writeManyCalls: 0 }

  async function request(path, init = {}) {
    stats.requests++
    const requestInit = {
      ...init,
      // 调用方显式传入的 signal 优先；否则补默认超时。放在 ...init 之后才能覆盖 undefined。
      signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.headers || {}),
      },
    }
    const res = await fetchImpl(apiBase + path, requestInit)
    stats[init.method === 'PATCH' ? 'patches' : 'gets']++
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      const err = new Error(`gist api ${res.status}: ${body.slice(0, 200)}`)
      err.status = res.status
      // 实测：连续 PATCH（尤其是两个标签页/两台设备同时跑）会撞 GitHub 的 secondary 限流，
      // 回 403 且体里写 "API rate limit exceeded"，但 /rate_limit 的 core 配额明明还是满的。
      // 这种错误只能退避重试，当成普通失败去重试会把请求打得更密。
      if (res.status === 403 || res.status === 429) {
        err.code = 'RATE_LIMITED'
        err.retryAfterMs = Number(res.headers.get('retry-after') ?? 0) * 1000 || null
      } else if (res.status === 409) {
        // 实测：与另一个写请求撞上时可能回 409（gist 底层是 git 仓库，并发 PATCH 会冲突）
        err.code = 'GIST_CONFLICT'
      }
      throw err
    }
    return res.json()
  }

  /** 拉一次 gist 的元数据填满 cache；fresh 强制绕过缓存（租约确认必须用） */
  async function load({ fresh = false } = {}) {
    if (cache && !fresh) return cache
    const g = await request(`/gists/${gistId}`)
    cachedRevision = g.history?.[0]?.version ?? null
    cache = new Map()
    for (const [name, f] of Object.entries(g.files || {})) {
      if (f.truncated) {
        // G8：content ≥ 约 1MB 会被截断，必须走 raw_url 拿全量。
        // 这里只登记「需要补全」，不立刻下载：否则一个超大文件会让 list()/remove() 也卡死（真踩过）。
        cache.set(name, { content: null, sha: null, pendingRaw: f.raw_url, revision: cachedRevision, size: f.size ?? null, truncated: true })
        continue
      }
      const content = f.content ?? ''
      cache.set(name, { content, sha: await contentSha(content), revision: cachedRevision, size: f.size ?? null, truncated: false })
    }
    return cache
  }

  /** 把 pendingRaw 的条目补成真实内容（只在下游真的要内容时才付这个代价） */
  async function hydrate(name, hit) {
    if (!hit?.pendingRaw) return hit
    hit.content = await readRaw(hit.pendingRaw, name)
    hit.sha = await contentSha(hit.content)
    hit.pendingRaw = null
    return hit
  }

  async function readRaw(url, name) {
    let last = null
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        stats.raw++
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(RAW_TIMEOUT_MS) })
        if (res.ok) return await res.text()
        last = new Error(`raw ${res.status}`)
      } catch (e) {
        last = e
      }
    }
    const err = new Error(`raw 读取失败（${name}，重试 2 次）：${last?.message ?? last}`)
    err.code = 'RAW_FETCH_FAILED'
    err.file = name
    throw err
  }

  function memoFromGist(g) {
    const next = new Map()
    for (const [name, f] of Object.entries(g.files || {})) {
      next.set(name, {
        content: f.content ?? '',
        sha: null,
        revision: g.history?.[0]?.version ?? null,
        size: f.size ?? null,
        truncated: !!f.truncated,
        rawUrl: f.raw_url ?? null,
      })
    }
    return next
  }

  async function read(name, { fresh = false } = {}) {
    const files = await load({ fresh })
    const hit = files.get(name)
    if (!hit) return null
    await hydrate(name, hit)
    if (!hit.sha) hit.sha = await contentSha(hit.content)
    return { content: hit.content, sha: hit.sha, revision: hit.revision, size: hit.size }
  }

  /** 多文件一次写入：baseSha 全部校验通过才发 PATCH，写后用响应回显逐字节校验 */
  async function writeMany(entries) {
    if (!entries?.length) return {}
    stats.writeManyCalls++
    const files = await load()
    for (const e of entries) {
      const cur = files.get(e.name)
      if (cur && !cur.sha && e.baseSha) await hydrate(e.name, cur) // 只有要比对指纹时才下载大文件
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
    // 用回显刷新缓存（后续读不再发请求）；回显被截断的条目只登记 raw 地址，不缓存残缺内容
    for (const [name, v] of echoed) {
      if (v.truncated) {
        const t = { content: null, sha: null, pendingRaw: v.rawUrl, revision: v.revision, size: v.size, truncated: true }
        if (cache) cache.set(name, t)
        else echoed.set(name, t)
        continue
      }
      v.sha = await contentSha(v.content)
      const old = cache?.get(name)
      if (old) {
        old.content = v.content
        old.sha = v.sha
        old.revision = v.revision
        old.pendingRaw = null
      } else if (cache) {
        cache.set(name, v)
      }
    }
    cachedRevision = g.history?.[0]?.version ?? cachedRevision
    return Object.fromEntries(
      entries.map((e) => [e.name, { sha: echoed.get(e.name)?.sha ?? null, revision: echoed.get(e.name)?.revision ?? null }]),
    )
  }

  return {
    kind: 'gist',
    gistId,
    // 写侧没有 compare-and-swap（If-Match 实测 400）——双写只能靠租约 + 读回
    hasCas: false,
    stats,
    // 探针实测（tools/gist-atomic-probe.mjs）：一次 PATCH 写多文件只产生 1 个 revision，
    // 4 类校验失败全部零副作用（文件未变、revision 未增）。据此允许分片与 manifest 合并提交。
    atomicMultiWrite: true,
    beginPass() { cache = null },
    endPass() { cache = null },
    read,
    writeMany,
    write(name, content, opts = {}) {
      return writeMany([{ name, content, baseSha: opts.baseSha ?? null }]).then((r) => r[name])
    },
    /** 强制刷新一次（供外部诊断用） */
    refresh() { return load({ fresh: true }) },

    /** 当前 gist 里的文件名列表（清理旧分片用） */
    async list() {
      const files = await load()
      return [...files.keys()]
    },

    /** 删除文件：PATCH 里把内容置 null 即可 */
    async remove(names) {
      if (!names?.length) return
      // 不存在的文件名会让 PATCH 整体 422，所以先按当前文件清单筛一遍
      const files = await load()
      const targets = names.filter((n) => files.has(n))
      if (!targets.length) return
      const body = { files: Object.fromEntries(targets.map((n) => [n, null])) }
      stats.requests++
      stats.patches++
      const deleteInit = {
        method: 'PATCH',
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'x-github-api-version': '2022-11-28',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }
      const res = await fetchImpl(apiBase + `/gists/${gistId}`, deleteInit)
      if (!res.ok) throw new Error(`gist 删除失败 ${res.status}`)
      await res.json().catch(() => null)
      for (const n of targets) cache?.delete(n)
    },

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
