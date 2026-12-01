// 数「迁移前后各多少行」，避免靠印象吹数字。
// 口径：去掉空行与以 // 开头的整行注释后，仍需要人写的代码行数。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const files = {
  旧写法: path.join(ROOT, 'demo/migration-samples/old/notes-sync.js'),
  新写法: path.join(ROOT, 'demo/migration-samples/new/notes-sync.js'),
}

function count(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
  let code = 0
  let comments = 0
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')) {
      comments++
      continue
    }
    code++
  }
  return { total: lines.length, code, comments }
}

const out = {}
for (const [k, f] of Object.entries(files)) out[k] = count(f)
out.对比 = {
  少写行数: out.旧写法.code - out.新写法.code,
  减少比例: `${Math.round((1 - out.新写法.code / out.旧写法.code) * 100)}%`,
}
console.log(JSON.stringify(out, null, 2))
