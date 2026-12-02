// 引擎选型的纯函数 + vendor 一致性：这两件事坏掉的后果都是「数据灌进错的地方」或「离线打不开」，
// 而且只在浏览器里才看得出来，所以在这里用 Node 先钉住。
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { normalizeEngineName, engineSpec, docKeyFor, cloudPrefixFor, ENGINES } from '../src/engineSelect.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('引擎名归一：只认 yjs，其余全部回落 loro', () => {
  assert.equal(normalizeEngineName('yjs'), 'yjs')
  assert.equal(normalizeEngineName('YJS'), 'yjs')
  assert.equal(normalizeEngineName('  Yjs '), 'yjs')
  assert.equal(normalizeEngineName('loro'), 'loro')
  assert.equal(normalizeEngineName(''), 'loro')
  assert.equal(normalizeEngineName(null), 'loro')
  assert.equal(normalizeEngineName('ybjs'), 'loro') // 拼错不猜，宁可回默认
})

test('规格表：loro 需要 wasm，yjs 不需要', () => {
  assert.equal(engineSpec('loro').needsWasm, true)
  assert.equal(engineSpec('yjs').needsWasm, false)
  assert.equal(engineSpec('yjs').label.includes('wasm'), true) // 文案本身要写清代价，别让人误解
  assert.deepEqual(Object.keys(ENGINES).sort(), ['loro', 'yjs'])
})

test('本地快照 key：loro 沿用老 key，yjs 另起一格', () => {
  assert.equal(docKeyFor('loro'), 'local-sync:doc')
  assert.equal(docKeyFor('yjs'), 'local-sync:doc:yjs')
  assert.notEqual(docKeyFor('loro'), docKeyFor('yjs'))
})

test('本地「云」前缀按引擎分开：同浏览器两套引擎不能共用一个桶', () => {
  assert.notEqual(cloudPrefixFor('loro'), cloudPrefixFor('yjs'))
  assert.ok(cloudPrefixFor('yjs').includes('yjs'))
})

test('vendor 的 yjs + lib0 与 node_modules 一致（离线能不能打开就看它）', () => {
  const r = spawnSync(process.execPath, ['tools/vendor-yjs.mjs', '--check'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr || r.stdout)
  assert.match(r.stdout, /vendor 校验通过/)
})

test('sw.js 的预缓存清单覆盖 vendor/yjs 下所有文件（漏一个就断网打不开）', () => {
  const dir = path.join(ROOT, 'app', 'vendor', 'yjs')
  const files = []
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else files.push('./vendor/yjs/' + path.relative(dir, p).split(path.sep).join('/'))
    }
  }
  walk(dir)
  const sw = fs.readFileSync(path.join(ROOT, 'app', 'sw.js'), 'utf8')
  const missing = files.filter((f) => !sw.includes(`'${f}'`))
  assert.deepEqual(missing, [], `sw.js 少缓存了：${missing.join(', ')}`)
  assert.ok(files.length > 30)
})
