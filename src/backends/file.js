// 本地文件后端：无 token 的替代路径，也是 M1 的 dogfood 目标（先跑通再谈 Gist）。
import fs from 'node:fs/promises'
import path from 'node:path'
import { contentSha } from '../lease.js'

export function createFileBackend({ dir } = {}) {
  if (!dir) throw new Error('createFileBackend: 需要 dir')
  const file = (name) => path.join(dir, name)

  return {
    kind: 'file',
    dir,
    // 「先校验 baseSha 再写」是检查后写，不是原子的：两个进程仍可能同时通过检查
    hasCas: false,
    async read(name) {
      try {
        const content = await fs.readFile(file(name), 'utf8')
        return { content, sha: await contentSha(content) }
      } catch (e) {
        if (e.code === 'ENOENT') return null
        throw e
      }
    },
    /** 多文件写入：先逐个校验 baseSha，再逐个原子替换，最后读回校验 */
    async writeMany(entries) {
      const out = {}
      for (const e of entries) {
        const cur = await this.read(e.name)
        if ((cur?.sha ?? null) !== (e.baseSha ?? null)) {
          const err = new Error(`base version mismatch: ${e.name}`)
          err.code = 'VERSION_CONFLICT'
          throw err
        }
      }
      await fs.mkdir(dir, { recursive: true })
      for (const e of entries) {
        const tmp = file(e.name + '.tmp-' + process.pid)
        await fs.writeFile(tmp, e.content, 'utf8')
        await fs.rename(tmp, file(e.name))
      }
      for (const e of entries) {
        const back = await this.read(e.name)
        if (!back || back.content !== e.content) {
          const err = new Error(`read-back mismatch: ${e.name}`)
          err.code = 'READBACK_MISMATCH'
          throw err
        }
        out[e.name] = { sha: back.sha }
      }
      return out
    },

    async list() {
      try {
        return await fs.readdir(dir)
      } catch (e) {
        if (e.code === 'ENOENT') return []
        throw e
      }
    },
    async remove(names) {
      for (const n of names) await fs.rm(file(n), { force: true })
    },

    beginPass() {},
    endPass() {},

    async write(name, content, { baseSha = null } = {}) {
      const cur = await this.read(name)
      if ((cur?.sha ?? null) !== baseSha) {
        const err = new Error('base version mismatch')
        err.code = 'VERSION_CONFLICT'
        err.expected = cur?.sha ?? null
        err.actual = baseSha
        throw err
      }
      await fs.mkdir(dir, { recursive: true })
      const tmp = file(name + '.tmp-' + process.pid)
      await fs.writeFile(tmp, content, 'utf8')
      await fs.rename(tmp, file(name)) // 原子替换，避免读到半截文件
      return { sha: await contentSha(content) }
    },
  }
}
