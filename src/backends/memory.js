// 内存后端：把「后端」抽象压到最小，用来验证门禁 G1/G3/G9，不涉及任何网络。
// 真实后端（Gist/Git/文件）只要实现同一组方法即可替换。
import { sha256Hex } from '../fingerprint.js'

export class MemoryBackend {
  #content = null
  #sha = null
  history = []
  // 单文件、检查与写在同一个同步段里完成，不存在中间窗口
  hasCas = true

  /** 读取当前快照，返回 {content, sha}；空后端返回 null */
  async read() {
    return this.#content ? { content: this.#content, sha: this.#sha } : null
  }

  /**
   * 写入：必须声明 baseSha（读到的 sha，空后端传 null）。
   * 与当前 sha 不符即判冲突并抛错 —— 这是 Gist 无 CAS 的工程补偿（G9）。
   */
  async write(content, { baseSha = null } = {}) {
    if (this.#sha !== baseSha) {
      const err = new Error('base version mismatch')
      err.code = 'VERSION_CONFLICT'
      err.expected = this.#sha
      err.actual = baseSha
      throw err
    }
    const sha = await sha256Hex(content)
    this.#content = content
    this.#sha = sha
    this.history.push(sha)
    return sha
  }

  /** 写入后读回比对：内容 sha 与预期不符即判失败（截断/被覆盖都会在这里暴露） */
  async verify(expectedSha) {
    const now = await this.read()
    if (!now) return { ok: false, reason: 'empty' }
    return { ok: now.sha === expectedSha, sha: now.sha }
  }
}
