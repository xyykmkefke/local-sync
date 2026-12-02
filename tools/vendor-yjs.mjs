// 把 yjs 的 ESM 构建 vendor 进 app/：yjs.mjs 里的 `lib0/*` 是裸模块名，浏览器解析不了，
// 所以这里做两件事：① 把裸名改写成相对路径 ② 按 import 闭包只复制真正用到的 lib0 模块。
// 运行：node tools/vendor-yjs.mjs [--check]
//   --check 只校验目标目录是否已与 node_modules 一致（CI / 验收用），不写文件。
import { readFile, writeFile, mkdir, copyFile, access } from 'node:fs/promises'
import { dirname, join, relative, posix } from 'node:path'

const ROOT = process.cwd()
const LIB0_SRC = join(ROOT, 'node_modules', 'lib0')
const YJS_SRC = join(ROOT, 'node_modules', 'yjs', 'dist', 'yjs.mjs')
const OUT = join(ROOT, 'app', 'vendor', 'yjs')
const CHECK = process.argv.includes('--check')

const BARE = /from 'lib0\/([^']+)'/g
const REL = /from '\.\/([^']+)'/g

async function exists(p) { try { await access(p); return true } catch { return false } }

// lib0 内部也有裸名引用（random.js → 'lib0/webcrypto'）。浏览器解析不了裸名，
// 所以每个被复制进去的模块都要按它自己的目录位置改写成相对路径。
function rewriteLib0Source(txt, modPosix) {
  return txt.replace(BARE, (_, m) => {
    const dep = m.replace(/\.js$/, '')
    let rel = posix.relative(posix.dirname(modPosix) === '.' ? '' : posix.dirname(modPosix), dep)
    if (!rel.startsWith('.')) rel = './' + rel
    return `from '${rel}.js'`
  })
}

async function main() {
  const raw = await readFile(YJS_SRC, 'utf8')
  // yjs 里的裸名统一指到 vendor/yjs/lib0/ 下
  const yjsOut = raw.replace(BARE, (_, m) => `from './lib0/${m.replace(/\.js$/, '')}.js'`)

  // 闭包：从 yjs 用到的 lib0 模块出发，沿相对 import 走
  // 注意 mod 一律用 posix 形式（'prng/Xorshift32'），Windows 的反斜杠会让 posix.normalize 失效
  const queue = [...raw.matchAll(BARE)].map((m) => m[1].replace(/\.js$/, ''))
  const seen = new Set()
  const plan = [] // [srcPath, relOut, rewrittenText]
  while (queue.length) {
    const mod = queue.shift()
    if (seen.has(mod)) continue
    seen.add(mod)
    const srcPath = join(LIB0_SRC, ...mod.split('/')) + '.js'
    if (!(await exists(srcPath))) throw new Error(`lib0 模块缺失：${mod}.js（yjs 引用了它）`)
    const relOut = posix.join('lib0', `${mod}.js`)
    const srcTxt = await readFile(srcPath, 'utf8')
    plan.push([srcPath, relOut, rewriteLib0Source(srcTxt, mod)])
    for (const m of srcTxt.matchAll(BARE)) {
      const dep = m[1].replace(/\.js$/, '')
      if (!seen.has(dep)) queue.push(dep)
    }
    for (const m of srcTxt.matchAll(REL)) {
      // './prng/Xoroshiro128plus.js' → 'prng/Xoroshiro128plus'（相对当前模块所在目录）
      const dep = m[1].replace(/\.js$/, '')
      const normalized = posix.normalize(posix.join(posix.dirname(mod), dep))
      if (!seen.has(normalized)) queue.push(normalized)
    }
  }

  if (CHECK) {
    const bad = []
    for (const [srcPath, relOut, expect] of plan) {
      const dst = join(OUT, relOut)
      if (!(await exists(dst))) { bad.push(`${relOut}（缺）`); continue }
      if ((await readFile(dst, 'utf8')) !== expect) bad.push(`${relOut}（内容不一致）`)
    }
    const yjsDst = join(OUT, 'yjs.mjs')
    if (!(await exists(yjsDst))) bad.push('yjs.mjs（缺）')
    else if ((await readFile(yjsDst, 'utf8')) !== yjsOut) bad.push('yjs.mjs（内容不一致）')
    if (bad.length) { console.error('vendor 与 node_modules 不一致：\n' + bad.join('\n')); process.exit(1) }
    console.log(`vendor 校验通过：yjs.mjs + ${plan.length} 个 lib0 模块`)
    return
  }

  await mkdir(join(OUT, 'lib0'), { recursive: true })
  await writeFile(join(OUT, 'yjs.mjs'), yjsOut, 'utf8')
  let bytes = Buffer.byteLength(yjsOut)
  for (const [, relOut, text] of plan) {
    const dst = join(OUT, relOut)
    await mkdir(dirname(dst), { recursive: true })
    await writeFile(dst, text, 'utf8')
    bytes += Buffer.byteLength(text)
  }
  // lib0 的子模块会 import './x.js'，路径都相对自己在 lib0/ 下，结构保持一致即可
  console.log(`已 vendor：yjs.mjs + ${plan.length} 个 lib0 模块，共 ${(bytes / 1024).toFixed(1)} KB`)
  console.log(`目录：${relative(ROOT, OUT)}`)
}

main().catch((e) => { console.error(e.message); process.exit(1) })
