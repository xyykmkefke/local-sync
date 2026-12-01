// 内存后端替身：默认「后写覆盖、无 CAS」，与 Gist 的真实语义一致，用来验租约。
import { contentSha } from '../lease.js'

export function createFakeBackend({ latencyMs = 0, honorBaseSha = false, atomicMultiWrite = false } = {}) {
  const files = new Map() // name → { content, sha }
  const wait = () => (latencyMs ? new Promise((r) => setTimeout(r, latencyMs)) : Promise.resolve())
  const writes = []
  const writeManyCalls = []

  return {
    kind: 'fake',
    atomicMultiWrite,
    writes,
    writeManyCalls,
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
    async writeMany(entries) {
      await wait()
      writeManyCalls.push(entries.map((e) => e.name))
      if (honorBaseSha) {
        for (const e of entries) {
          const cur = files.get(e.name)
          if ((cur?.sha ?? null) !== (e.baseSha ?? null)) {
            const err = new Error(`base version mismatch: ${e.name}`)
            err.code = 'VERSION_CONFLICT'
            throw err
          }
        }
      }
      const out = {}
      for (const e of entries) {
        const sha = await contentSha(e.content)
        files.set(e.name, { content: e.content, sha })
        writes.push({ name: e.name, sha, at: Date.now() })
        out[e.name] = { sha }
      }
      return out
    },
    beginPass() {},
    endPass() {},

    async list() {
      await wait()
      return [...files.keys()]
    },
    async remove(names) {
      await wait()
      for (const n of names) files.delete(n)
    },

    snapshot() {
      return Object.fromEntries(files)
    },
    _files: files,
  }
}
