// Git 仓库后端（GitHub Contents API）：把同一套快照放进用户自己的私有仓库。
//
// 为什么在 Gist 之外还要它：Gist 写侧没有 compare-and-swap（实测 `If-Match` 回 400），
// 双写只能靠租约 + 读回兜住，残余窗口是客观存在的（见 docs/M1-租约协议.md）。
// Contents API 的 `sha` 是**真的前置条件**：文件已存在时不带 sha 回 422、带过期 sha 回 409。
// 也就是说这一个后端把「双方都以为持有」的窗口从协议层挤掉了：createSync 对 hasCas 后端直接不写 lease.json，互斥 = 写入自带的 baseSha，冲突当场 409 → 重读合并再写一次（最多 2 次重试）。
//
// 已知代价（都写进 docs/Git仓库后端-2026-12-02.md）：
//   - 一次同步要 2 次请求/文件（读 + 写），Gist 是 1 次 PATCH 合批；小文件场景明显更贵；
//   - Contents API 单文件上限 1MB（base64 后更大），所以大快照仍走分片，单片必须 < 700KB 左右；
//   - 写入非原子：分片先写、manifest 最后写，靠顺序做提交点（snapshotStore 的非原子路径）。

import { contentSha } from '../lease.js'
import { bytesToBase64, base64ToBytes } from '../base64.js'

const API = 'https://api.github.com'
// Contents API 对单文件有 1MB 硬上限；留出 base64 膨胀（4/3）与 JSON 包装的余量
const MAX_CHARS = 700_000

function encodeText(text) {
  return bytesToBase64(new TextEncoder().encode(text))
}

function decodeText(b64) {
  // Contents API 会把 base64 按 60 字符折行返回
  return new TextDecoder().decode(base64ToBytes(b64.replace(/\n/g, '')))
}

/**
 * Git blob 的 SHA-1：`sha1("blob <字节数>\0" + 内容)`。
 * Contents API 返回的 `content.sha` 就是这个值——所以它能当「远端确实存了这份字节」的凭据，
 * 不需要再发一次 GET 去比对。用 WebCrypto（Node 与浏览器都有），不引依赖。
 */
export async function gitBlobSha(content) {
  const bytes = new TextEncoder().encode(content)
  const header = new TextEncoder().encode(`blob ${bytes.length}\0`)
  const all = new Uint8Array(header.length + bytes.length)
  all.set(header, 0)
  all.set(bytes, header.length)
  const digest = await crypto.subtle.digest('SHA-1', all)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function createRepoBackend({
  owner,
  repo,
  branch = 'master',
  token,
  basePath = '',
  fetchImpl = globalThis.fetch,
  apiBase = API,
  commitMessage = 'local-sync: 同步快照',
} = {}) {
  if (!owner) throw new Error('createRepoBackend: 需要 owner')
  if (!repo) throw new Error('createRepoBackend: 需要 repo')
  if (!token) throw new Error('createRepoBackend: 需要 token（含 repo scope）')

  const prefix = basePath.replace(/^\/+|\/+$/g, '')
  const pathOf = (name) => (prefix ? `${prefix}/${name}` : name)
  const stats = { requests: 0, gets: 0, puts: 0, deletes: 0, commits: 0 }
  // 一次同步（pass）内的读缓存：租约在 acquire / prepareCommit / release 各读一次，
  // 同一个文件读三遍纯属浪费配额。pass 结束时整份丢掉，跨同步不共享。
  let cache = null
  const remember = (name, hit) => {
    if (cache) cache.set(name, hit)
  }

  async function request(path, { method = 'GET', body } = {}) {
    stats.requests++
    const res = await fetchImpl(apiBase + path, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    if (method === 'PUT') stats.puts++
    else if (method === 'DELETE') stats.deletes++
    else stats.gets++

    if (res.status === 404 && method === 'GET') return { notFound: true }
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      const err = new Error(`repo api ${res.status}: ${text.slice(0, 200)}`)
      err.status = res.status
      if (res.status === 409) {
        // 带 sha 但远端已经不是那版：这是 CAS 真正生效的地方
        err.code = 'VERSION_CONFLICT'
      } else if (res.status === 422) {
        // 文件已存在却没带 sha（或反之）——同样算版本冲突，不要当成普通 4xx 重试
        err.code = 'VERSION_CONFLICT'
      } else if (res.status === 403 || res.status === 429) {
        err.code = 'RATE_LIMITED'
        err.retryAfterMs = Number(res.headers.get('retry-after') ?? 0) * 1000 || null
      }
      throw err
    }
    return { data: await res.json().catch(() => null) }
  }

  /** 读一个文件：返回 {content, sha, size}；不存在回 null。fresh=true 绕过 pass 缓存 */
  async function read(name, { fresh = false } = {}) {
    if (!fresh && cache?.has(name)) return cache.get(name)
    const r = await request(`/repos/${owner}/${repo}/contents/${pathOf(name)}?ref=${encodeURIComponent(branch)}`)
    if (r.notFound) {
      remember(name, null)
      return null
    }
    const f = r.data
    if (f?.encoding !== 'base64' || typeof f.content !== 'string') {
      // 超过 1MB 的文件 Contents API 不给 base64 正文（encoding 会是 none）
      const err = new Error(`文件太大，Contents API 读不出正文：${name}`)
      err.code = 'REPO_FILE_TOO_BIG'
      err.file = name
      throw err
    }
    const content = decodeText(f.content)
    const hit = { content, sha: f.sha, size: f.size ?? content.length }
    remember(name, hit)
    return hit
  }

  /** 写一个文件：带 sha 就是 CAS；返回 {sha, commit} */
  async function write(name, content, { baseSha = null } = {}) {
    if (content.length > MAX_CHARS) {
      const err = new Error(`单文件 ${content.length} 字符超过 Contents API 上限，请调小 chunkChars`)
      err.code = 'REPO_CHUNK_TOO_BIG'
      err.file = name
      throw err
    }
    const body = { message: `${commitMessage} ${name}`, content: encodeText(content), branch }
    if (baseSha) body.sha = baseSha
    let r
    try {
      r = await request(`/repos/${owner}/${repo}/contents/${pathOf(name)}`, { method: 'PUT', body })
    } catch (e) {
      // 分片名带内容指纹，同一内容重写时文件已存在；此时没有 baseSha 会被判 422。
      // 内容一致说明「这版本来就写成了」，按幂等成功处理，而不是报冲突。
      if (e.code === 'VERSION_CONFLICT' && !baseSha) {
        const cur = await read(name, { fresh: true }) // 刚撞 422，缓存可能已经过时
        if (cur && cur.content === content) {
          remember(name, cur)
          return { sha: cur.sha, commit: null, idempotent: true }
        }
      }
      throw e
    }
    stats.commits++
    const echoed = r.data?.content?.sha ?? null
    // 写后校验：GitHub 回的 blob sha 是它按收到的字节算出来的；和本地算的对不上，
    // 说明内容被改写/截断（或者中间有代理动手），必须报出来而不是当成功。
    const expected = await gitBlobSha(content)
    if (!echoed || echoed !== expected) {
      const err = new Error(`read-back mismatch: ${name}`)
      err.code = 'READBACK_MISMATCH'
      err.file = name
      err.expected = expected
      err.actual = echoed
      throw err
    }
    // 写成功即更新 pass 缓存：同一次同步里后续的读（读回、续租）不必再发 GET
    remember(name, { content, sha: echoed, size: content.length })
    return { sha: echoed, commit: r.data?.commit?.sha ?? null }
  }

  async function remove(names) {
    if (!names?.length) return
    for (const name of names) {
      const cur = await read(name, { fresh: true }) // 删除必须拿远端当前 sha
      if (!cur) continue
      // 删除必须带 sha：文件已被别人改过就让它冲突，而不是无条件抹掉
      await request(`/repos/${owner}/${repo}/contents/${pathOf(name)}`, {
        method: 'DELETE',
        body: { message: `${commitMessage} 删除 ${name}`, sha: cur.sha, branch },
      })
      stats.commits++
      if (cache) cache.delete(name)
    }
  }

  async function list() {
    const p = prefix ? `/repos/${owner}/${repo}/contents/${prefix}?ref=${encodeURIComponent(branch)}` : `/repos/${owner}/${repo}/contents?ref=${encodeURIComponent(branch)}`
    const r = await request(p)
    if (r.notFound) return []
    const data = r.data
    // 根目录返回数组；单文件路径返回对象
    if (!Array.isArray(data)) return []
    return data.filter((x) => x.type === 'file').map((x) => x.name)
  }

  return {
    kind: 'repo',
    owner,
    repo,
    branch,
    stats,
    // Contents API 的 sha 是真前置条件：写前声明 base sha，对不上直接 409/422
    hasCas: true,
    // 每个文件一个 commit，做不到「一次多文件原子提交」——快照层会走「manifest 最后写」的路径
    atomicMultiWrite: false,
    limits: { maxChars: MAX_CHARS },
    read,
    write,
    // pass 内读缓存：createSync 每次同步开始/结束各调一次
    beginPass() {
      cache = new Map()
    },
    endPass() {
      cache = null
    },
    async writeMany(entries) {
      if (!entries?.length) return {}
      const out = {}
      // 顺序写：manifest 永远在最后（调用方已经排好序），前一步失败就整体失败
      for (const e of entries) {
        out[e.name] = await write(e.name, e.content, { baseSha: e.baseSha ?? null })
      }
      return out
    },
    remove,
    list,
    async revision(name) {
      const cur = await read(name)
      return cur ? { sha: cur.sha, contentSha: await contentSha(cur.content) } : null
    },
    async history() {
      return []
    },
  }
}

