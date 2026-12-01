// 内存后端替身：默认「后写覆盖、无 CAS」，与 Gist 的真实语义一致，用来验租约。
import { contentSha } from '../lease.js'

export function createFakeBackend({ latencyMs = 0, honorBaseSha = false } = {}) {
  const files = new Map() // name → { content, sha }
  const wait = () => (latencyMs ? new Promise((r) => setTimeout(r, latencyMs)) : Promise.resolve())
  const writes = []

  return {
    kind: 'fake',
    writes,
    async read(name) {
      await wait()
      const f = files.get(name)
      return f ? { content: f.content, sha: f.sha } : null
    },
    async write(name, content, { baseSha = null } = {}) {
      await wait()
      const cur = files.get(name)
      if (honorBaseSha && (cur?.sha ?? null) !== baseSha) {
        const e = new Error('base version mismatch')
        e.code = 'VERSION_CONFLICT'
        throw e
      }
      const sha = await contentSha(content)
      files.set(name, { content, sha })
      writes.push({ name, sha, at: Date.now() })
      return { sha }
    },
    snapshot() {
      return Object.fromEntries(files)
    },
    _files: files,
  }
}
