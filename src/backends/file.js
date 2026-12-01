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
    async read(name) {
      try {
        const content = await fs.readFile(file(name), 'utf8')
        return { content, sha: await contentSha(content) }
      } catch (e) {
        if (e.code === 'ENOENT') return null
        throw e
      }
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
      await fs.mkdir(dir, { recursive: true })
      const tmp = file(name + '.tmp-' + process.pid)
      await fs.writeFile(tmp, content, 'utf8')
      await fs.rename(tmp, file(name)) // 原子替换，避免读到半截文件
      return { sha: await contentSha(content) }
    },
  }
}
