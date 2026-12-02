// 类型面：手写的 .d.ts 会不会和 src/ 漂移。
// 声明是手写的（自动生成为纯 any 等于没写），所以必须有一道「名字对得上」的机械检查，
// 否则哪天 src 加了个导出、types 忘了写，TS 用户那边就是 undefined，没人发现。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as api from '../src/index.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const dts = fs.readFileSync(path.join(ROOT, 'types', 'index.d.ts'), 'utf8')

test('src/index.js 的每个导出在 types/index.d.ts 里都有同名声明', () => {
  const missing = Object.keys(api).filter((name) => !new RegExp(`\\b${name}\\b`).test(dts))
  assert.deepEqual(missing, [], `types/index.d.ts 漏了：${missing.join('、')}`)
})

test('tsconfig.types.json 覆盖 types-smoke.ts，且严格模式', () => {
  const tsconfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.types.json'), 'utf8'))
  assert.equal(tsconfig.compilerOptions.strict, true, '类型门禁必须 strict，否则 any 会一路漏过去')
  assert.ok(tsconfig.files.some((f) => f.endsWith('types-smoke.ts')), '要编译一份真实用法样例，不能只编译空文件')
  assert.ok(fs.existsSync(path.join(ROOT, 'tools', 'types-smoke.ts')), 'tools/types-smoke.ts 不存在')
})

test('每个子路径的 .d.ts 只转出根声明里存在的符号', () => {
  // 运行时导出 + 纯类型符号（后者的 value 在 src 里根本没有，只在 .d.ts 里存在）
  const declared = new Set(Object.keys(api))
  for (const m of dts.matchAll(/export (?:declare )?(?:interface|type|class|function|const|enum) (\w+)/g)) declared.add(m[1])
  for (const [sub, entry] of Object.entries(pkg.exports)) {
    if (sub === './package.json' || sub === '.') continue  // 根入口就是 types/index.d.ts 本身，不是转出文件
    const file = path.join(ROOT, entry.types)
    assert.ok(fs.existsSync(file), `${sub} → ${entry.types} 不存在`)
    const body = fs.readFileSync(file, 'utf8')
    const names = [...body.matchAll(/export (?:type )?\{([^}]+)\}/g)]
      .flatMap((m) => m[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop()))
      .filter(Boolean)
    assert.ok(names.length > 0, `${sub} 的 d.ts 没有任何 export`)
    for (const name of names) {
      assert.ok(declared.has(name), `${sub} 转出了不存在的符号 ${name}（src/index.js 里没有）`)
      assert.ok(new RegExp(`\\b${name}\\b`).test(dts), `${sub} 转出的 ${name} 没在 types/index.d.ts 里声明`)
    }
  }
})

test('CI 里跑类型门禁（否则这道门只在本机存在）', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')
  assert.match(ci, /types:check/, 'ci.yml 没有 types:check 步骤')
})



