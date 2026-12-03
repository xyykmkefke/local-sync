// 示例不能「写完就算」：这里真起子进程跑 CLI，验证跨进程持久化。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const CLI = path.resolve('examples/node-cli/index.mjs')

function run(args, dir) {
  return execFileSync(process.execPath, [CLI, ...args], {
    env: { ...process.env, LOCAL_SYNC_DIR: dir },
    encoding: 'utf8',
  })
}

test('Node CLI 示例：add 两个进程各加一条，第三个进程能读全', { timeout: 60_000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ls-example-'))
  try {
    const a = run(['add', '买牛奶'], dir)
    assert.match(a, /已添加/)
    const b = run(['add', '写周报'], dir)
    assert.match(b, /已添加/)

    const list = run(['list'], dir)
    assert.match(list, /买牛奶/)
    assert.match(list, /写周报/)
    assert.match(list, /synced/)

    // 单独一条 id 的路径：done 后能读回勾选状态
    const id = list.match(/• ([0-9a-z-]+)  买牛奶/)?.[1]
    assert.ok(id, `没从输出里找到 id：${list}`)
    run(['done', id], dir)
    const after = run(['list'], dir)
    assert.match(after, new RegExp(`✓ ${id}  买牛奶`))
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
