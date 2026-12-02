// 发布面自检：npm pack → 装进一个全新临时项目 → 只 import 包名跑一遍。
//
// 为什么需要它：仓库内所有测试都是 import '../src/...'，天然绕过 package.json 的发布面
// （exports 映射、files 白名单、依赖声明）。这个脚本就是那道「别人 npm i 之后能不能跑」的门。
// 只用本地 tarball + npm 缓存，不需要发布到任何 registry。
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm'

// Windows 上 npm 是 .cmd，必须走 shell；而路径里带空格（本仓库就在 "git sample" 下），
// 走 shell 时参数要自己加引号，否则 tar 会把路径按空格截断。
function run(cmd, args, cwd, { shell = false, env } = {}) {
  const safe = shell ? args.map((a) => (a.includes(' ') ? `"${a}"` : a)) : args
  const r = spawnSync(cmd, safe, { cwd, encoding: 'utf8', shell, env: env ?? process.env })
  if (r.status !== 0) throw new Error(`${cmd} ${safe.join(' ')} 失败：\n${r.stdout}\n${r.stderr}`)
  return r.stdout.trim()
}

const tarballsBefore = new Set(fs.readdirSync(ROOT).filter((f) => f.endsWith('.tgz')))
for (const f of tarballsBefore) fs.unlinkSync(path.join(ROOT, f))

const packOut = run(NPM, ['pack', '--silent'], ROOT, { shell: true }).split('\n').filter(Boolean).pop()
const tgz = path.join(ROOT, packOut)
if (!fs.existsSync(tgz)) throw new Error(`pack 没产出 tarball：${packOut}`)

const sizeKb = (fs.statSync(tgz).size / 1024).toFixed(0)
const entries = run('tar', ['-tzf', tgz], ROOT).split('\n').filter(Boolean)
const fileCount = entries.length

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-pack-proj-'))
let result
try {
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'smoke-app', version: '1.0.0', private: true, type: 'module' }, null, 2))
  run(NPM, ['i', tgz, '--no-audit', '--no-fund', '--silent'], tmp, { shell: true })
  const installed = fs.readdirSync(path.join(tmp, 'node_modules')).filter((n) => !n.startsWith('.'))
  const check = path.join(ROOT, 'tools', 'smoke-pack-check.mjs')
  fs.copyFileSync(check, path.join(tmp, 'check.mjs'))
  // 类型面要拿「本仓库这份 tsc」去编译「临时项目里装上的包」，两边都得是真的：
  // 仓库里自己 import 'local-sync' 走的是 self-reference，和 node_modules 解析不是一条路。
  const stdout = run(process.execPath, ['check.mjs'], tmp, {
    shell: false,
    env: { ...process.env, LS_TSC: path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc') },
  })
  result = { ok: stdout.includes('SMOKE_RESULT {"ok":true'), installed, stdout }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.rmSync(tgz, { force: true })
}

console.log(JSON.stringify({
  tarball: { name: packOut, sizeKb: Number(sizeKb), entries: fileCount },
  install: { dir: '<临时目录已删除>', packages: result.installed },
  check: { ok: result.ok },
}, null, 2))
console.log('\n--- 干净项目里的输出 ---')
console.log(result.stdout)
if (!result.ok) process.exit(1)

