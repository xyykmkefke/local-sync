// Gist 后端：两个文件 + 每次读全量。
//   sync.loro.b64  快照（base64）
//   lease.json     租约
// 已知约束（见 ../../docs/M1-租约协议.md）：无 CAS、≥1MB 截断、秒级往返。
import { contentSha } from '../lease.js'

const API = 'https://api.github.com'

export function createGistBackend({ gistId, token, fetchImpl = globalThis.fetch, apiBase = API } = {}) {
  if (!gistId) throw new Error('createGistBackend: 需要 gistId')
  if (!token) throw new Error('createGistBackend: 需要 token（含 gist scope）')

  async function api(path, init = {}) {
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
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      const err = new Error(`gist api ${res.status}: ${body.slice(0, 200)}`)
      err.status = res.status
      throw err
    }
    return res.json()
  }

  async function fetchGist() {
    return api(`/gists/${gistId}`)
  }

  return {
    kind: 'gist',
    gistId,

    async read(name) {
      const g = await fetchGist()
      const f = g?.files?.[name]
      if (!f) return null
      let text = f.content ?? ''
      // G8：content 超过约 0.9MB 会被截断，必须走 raw_url 拿全量
      if (f.truncated) {
        const raw = await fetchImpl(f.raw_url)
        if (!raw.ok) throw new Error(`raw 读取失败 ${raw.status}`)
        text = await raw.text()
      }
      return { content: text, sha: await contentSha(text), revision: g.history?.[0]?.version ?? null, size: f.size ?? null }
    },

    async write(name, content, { baseSha = null } = {}) {
      const cur = await this.read(name)
      if ((cur?.sha ?? null) !== baseSha) {
        const err = new Error('base version mismatch')
        err.code = 'VERSION_CONFLICT'
        err.expected = cur?.sha ?? null
        err.actual = baseSha
        throw err
      }
      await api(`/gists/${gistId}`, {
        method: 'PATCH',
        body: JSON.stringify({ files: { [name]: { content } } }),
      })
      const back = await this.read(name)
      if (!back) throw new Error('写后读回为空')
      return { sha: back.sha, revision: back.revision }
    },

    /** 历史版本，用于回滚与冲突展示 */
    async history(limit = 5) {
      const g = await fetchGist()
      return (g.history || []).slice(0, limit)
    },

    async readRevision(revision, name) {
      const g = await api(`/gists/${gistId}/${revision}`)
      return g?.files?.[name]?.content ?? null
    },
  }
}
