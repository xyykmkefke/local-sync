import { test } from 'node:test'
import assert from 'node:assert/strict'

import { scanText, scanRepo } from '../tools/scan-public.mjs'

const hit = (text) => scanText(text, 'docs/sample.md')

test('公开前自检：真 token / 私有 gist id / 本机绝对路径 / 私有参考目录都能抓到', () => {
  const token = hit('const t = "ghp_' + 'a'.repeat(36) + '"')
  assert.equal(token.length, 1)
  assert.equal(token[0].rule, 'token')
  assert.equal(token[0].line, 1)

  assert.equal(hit('gist ' + 'b9c27b07fb0a37960d4bfa79b951727a')[0].rule, 'gist-id')
  assert.equal(hit('$dir = "C:\\Users\\ASUS\\Desktop\\x"')[0].rule, 'home-path')
  // 文档里用省略号指代「某个家目录」不算命中，否则讲这条规则的文档自己会红
  assert.deepEqual(hit('扫 `C:\\Users\\...` 这类绝对路径'), [])
  assert.equal(hit('见 `../参考/立项方案.md`')[0].rule, 'private-ref')
  // 一行多处只报一条，不刷屏
  assert.equal(hit('ghp_' + 'b'.repeat(36) + ' 与 ../参考/x.md').length, 1)
})

test('公开前自检：占位符、40 位提交 sha、普通相对路径不算命中', () => {
  assert.deepEqual(hit('<label>GitHub token<input placeholder="ghp_… / github_pat_…">'), [])
  assert.deepEqual(hit('commit 4951e7a0123456789abcdef0123456789abcdef 已推送'), [])
  assert.deepEqual(hit('node tools/probe-sw-shell.mjs && docs/M0-验证结果.md'), [])
})

test('公开前自检：仓库当前 0 处可疑内容（纳入 npm test 就是门禁）', () => {
  const { files, issues } = scanRepo()
  assert.ok(files > 150, `已跟踪文件数异常：${files}`)
  assert.deepEqual(
    issues,
    [],
    '入库文件里出现不该外泄的内容：\n' + issues.map((i) => `${i.file}:${i.line} [${i.rule}] ${i.excerpt}`).join('\n'),
  )
})
