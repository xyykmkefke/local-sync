// 发布面：包入口导出了什么、exports 映射指向的文件是否真的存在。
// 这两件事仓库内测试天然看不到（大家都 import '../src/...'），却是「别人 npm i 之后能不能用」的全部。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as api from '../src/index.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('包入口导出必需符号', () => {
  const required = [
    'createSync', 'createLoroAdapter', 'createYjsAdapter',
    'createGistBackend', 'createRepoBackend', 'createFileBackend', 'MemoryBackend', 'createFakeBackend',
    'createRetryLoop', 'shouldRetry', 'nextDelayMs',
    'createTabLink', 'getOrCreatePeerId', 'docKeyFor', 'cloudPrefixFor', 'importRows',
    'resolveEngineName', 'createOutbox',
  ]
  for (const k of required) assert.ok(k in api, `包入口缺少 ${k}`)
  assert.equal(typeof api.createSync, 'function')
  // 内部细节不该外泄：调用方拿不到 lease / fingerprint，避免被当成稳定 API
  assert.ok(!('sha256Hex' in api), 'sha256Hex 不该出现在公开面')
})

test('exports 映射与实际文件一致，且每个子路径都能解析', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.ok(pkg.exports, 'package.json 缺 exports（装进别的项目会 import 失败）')
  for (const [sub, target] of Object.entries(pkg.exports)) {
    // 根入口与子路径都是 { types, import, default }：JS 走 import，类型走 types
    const entry = typeof target === 'string' ? { import: target } : target
    const file = path.join(ROOT, entry.import)
    assert.ok(fs.existsSync(file), `exports["${sub}"] → ${entry.import} 不存在`)
    if (sub !== './package.json') {
      assert.ok(entry.types, `exports["${sub}"] 缺 types：没 ts 声明的子路径在 TS 项目里是 any`)
      assert.ok(fs.existsSync(path.join(ROOT, entry.types)), `exports["${sub}"] → ${entry.types} 不存在`)
    }
  }
  // 根入口必须能真的 import 进来（而不是只有文件存在）。Windows 上动态 import 只认 file:// URL
  const rootEntry = typeof pkg.exports['.'] === 'string' ? pkg.exports['.'] : pkg.exports['.'].import
  const root = await import(pathToFileURL(path.join(ROOT, rootEntry)).href)
  assert.equal(typeof root.createSync, 'function')
})

test('files 白名单只放 src、types、README 与 CHANGELOG（别把 4.2MB wasm 和截图塞进包里）', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.deepEqual(pkg.files.sort(), ['CHANGELOG.md', 'README.md', 'src', 'types'])
  for (const banned of ['app', 'docs', 'tools', 'test', 'demo', 'node_modules']) {
    assert.ok(!pkg.files.includes(banned), `files 里不该有 ${banned}`)
  }
})

test('许可：根目录有 LICENSE，package.json 声明 MIT（LICENSE 会被 npm 自动打进包）', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.license, 'MIT', 'package.json 必须声明 license，否则别人法律上不能用')
  const license = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8')
  assert.match(license, /MIT License/, 'LICENSE 正文要是 MIT')
  assert.match(license, /Copyright \(c\) 2026/, 'LICENSE 要写明年份与版权人')
})

