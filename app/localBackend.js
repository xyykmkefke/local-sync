// 演示用「本地存储后端」：把 localStorage 当远端。同一浏览器两个标签页共用一个"云"，
// 于是能真的看到「一个标签页写、另一个标签页通过同步引擎拉回来」，而不是只靠 BroadcastChannel。
import { contentSha } from '../src/lease.js'

export function createLocalStorageBackend({ prefix = 'local-sync:file:', storage = localStorage } = {}) {
  const key = (name) => prefix + name
  const readRaw = (name) => {
    const v = storage.getItem(key(name))
    return v ? JSON.parse(v) : null
  }
  const api = {
    kind: 'localStorage',
    atomicMultiWrite: false, // 逐键写，不是原子的 → 走 manifest 提交点那套
    // 两个标签页各自「读 → 比 sha → 写」，中间没有锁；localStorage 本身不提供 CAS
    hasCas: false,
    async read(name) {
      const hit = readRaw(name)
      return hit ? { content: hit.content, sha: hit.sha } : null
    },
    async write(name, content, { baseSha = null } = {}) {
      const cur = readRaw(name)
      if ((cur?.sha ?? null) !== (baseSha ?? null)) {
        const err = new Error(`base version mismatch: ${name}`)
        err.code = 'VERSION_CONFLICT'
        throw err
      }
      const sha = await contentSha(content)
      storage.setItem(key(name), JSON.stringify({ content, sha }))
      return { sha }
    },
    async writeMany(entries) {
      // 与真实后端一致：先全部校验，再逐条写
      for (const e of entries) {
        const cur = readRaw(e.name)
        if ((cur?.sha ?? null) !== (e.baseSha ?? null)) {
          const err = new Error(`base version mismatch: ${e.name}`)
          err.code = 'VERSION_CONFLICT'
          throw err
        }
      }
      const out = {}
      for (const e of entries) {
        const sha = await contentSha(e.content)
        storage.setItem(key(e.name), JSON.stringify({ content: e.content, sha }))
        out[e.name] = { sha }
      }
      return out
    },
    beginPass() {},
    endPass() {},
    async list() {
      const names = []
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i)
        if (k?.startsWith(prefix)) names.push(k.slice(prefix.length))
      }
      return names
    },
    async remove(names) {
      for (const n of names) storage.removeItem(key(n))
    },
    /** 演示用：清空这个「云」 */
    async clear() {
      for (const n of await api.list()) storage.removeItem(key(n))
    },
  }
  return api
}
