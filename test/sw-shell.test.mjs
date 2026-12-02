// 断网能不能打开，取决于 sw.js 的 SHELL 是否覆盖**整条 import 图**——
// 少一个模块，离线时就是 module fetch 失败、整个应用起不来（收尾十一踩过：新增 src/outbox.js
// 但忘了加进 SHELL，在线正常、断网 __app 直接不存在）。
// 这条测试从 app/index.html 的入口脚本出发，顺着相对 import 走完整张图，逐个对 SHELL。
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const APP = path.join(ROOT, 'app')

const swText = fs.readFileSync(path.join(APP, 'sw.js'), 'utf8')
const shell = new Set([...swText.matchAll(/^\s*'([^']+)',\s*$/gm)].map((m) => m[1]))

// 把某个文件里的相对依赖抓出来（静态 import / export from / 动态 import / 裸 import）
const DEPS = /(?:import\s[^'"]*?from\s*|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g

const resolveSpec = (fromFile, spec) => {
  if (!spec.startsWith('.')) return null
  const abs = path.resolve(path.dirname(fromFile), spec)
  if (!fs.existsSync(abs)) return abs // 交给下面报错用
  const st = fs.statSync(abs)
  if (st.isDirectory()) return path.join(abs, 'index.js')
  return abs
}

const entry = path.join(APP, 'app.js')
const seen = new Set()
const missing = []
const queue = [entry]

while (queue.length) {
  const file = queue.pop()
  if (seen.has(file)) continue
  seen.add(file)
  if (!fs.existsSync(file)) continue
  // vendor 里的第三方包不追（yjs 的内部 import 指向它自己包内结构，由 vendor --check 与
  // 「SHELL 覆盖 vendor/yjs 全量」那条测试负责；这里只保证我们自己的模块不漏）
  if (file.includes(`${path.sep}vendor${path.sep}`)) continue
  const text = fs.readFileSync(file, 'utf8')
  for (const m of text.matchAll(DEPS)) {
    const dep = resolveSpec(file, m[1])
    if (!dep) continue
    if (!fs.existsSync(dep)) {
      missing.push({ file: path.relative(ROOT, file), spec: m[1], reason: '文件不存在' })
      continue
    }
    queue.push(dep)
  }
}

// SHELL 里的路径是相对 app/ 写的（'./x' / '../src/x'）
const shellKey = (abs) => {
  const rel = path.relative(APP, abs).split(path.sep).join('/')
  return rel.startsWith('.') ? rel : './' + rel
}

const notCached = [...seen]
  .filter((abs) => !abs.endsWith('.html'))
  .map((abs) => ({ abs, key: shellKey(abs) }))
  .filter(({ key }) => !shell.has(key) && !shell.has(key.replace(/^\.\//, './')))

test('sw.js 的 SHELL 覆盖 app 的整条 import 图（漏一个就断网打不开）', () => {
  assert.deepEqual(missing, [], `这些 import 在磁盘上不存在：${JSON.stringify(missing)}`)
  assert.ok(seen.size > 10, `图太小，抓取逻辑可能坏了：${seen.size}`)
  assert.deepEqual(
    notCached.map((x) => path.relative(ROOT, x.abs).split(path.sep).join('/')),
    [],
    '这些模块没进 SHELL（离线会 404）',
  )
})
