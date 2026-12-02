// 公开前自检：已入库的文件里不许出现「只对本机成立」或「不该外泄」的东西。
//
// 为什么要有它：这个仓库的验证过程大量依赖本机（窗口截图、gh 登录态、私有快照目录），
// 一路写下来很容易把「真实 token / 私有 gist id / C:\Users\... 绝对路径 / 私有的
// 参考/ 目录」留在文档和脚本里。这些内容一旦公开，读者拿到的是跑不起来的代码，
// 而作者泄的是自己的账号线索。靠人肉 review 漏一次就够了，所以让 CI 每次扫。

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

// 每个规则：怎么命中 + 为什么不该出现 + 该换成什么
export const RULES = [
  {
    id: 'token',
    re: /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
    why: '真实 GitHub token 入库等于把账号交出去',
    fix: '改成运行时取（gh auth token），示例用占位 ghp_…',
  },
  {
    id: 'gist-id',
    re: /\b[0-9a-f]{32}\b/,
    why: 'gist id 会把读者指到作者的私有快照',
    fix: '脱敏成 b9c2…727a，或写 <gist-id>',
  },
  {
    id: 'home-path',
    // 必须跟出一个真实路径段；`C:\Users\...` 这种文档里用省略号指代写法的不算，
    // 否则「说明这条规则」的文档本身会被判红
    re: /(?:[A-Za-z]:\\Users\\|\/Users\/|\/home\/)(?!(?:\.\.\.|…))[^\\/\s"'`]+/,
    why: '本机绝对路径：别人 clone 下来跑不了，还顺带暴露用户名',
    fix: '改成仓库相对路径（相对脚本用 $PSScriptRoot / import.meta.url）',
  },
  {
    id: 'private-ref',
    re: /参考\//,
    why: '`参考/` 是工作区私有目录，不入库，公开后是死链',
    fix: '改指 docs/ 下已入库的实测文档',
  },
]

// 这两个文件本身就要写这些「像秘密」的样本，放行
export const ALLOWED = new Set(['tools/scan-public.mjs', 'test/scan-public.test.mjs'])

/** 扫一段文本，返回命中项（行号从 1 起，摘录用 ★ 标出命中处） */
export function scanText(text, file = '<text>') {
  if (ALLOWED.has(file)) return []
  const issues = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    for (const rule of RULES) {
      const m = rule.re.exec(line)
      if (!m) continue
      const hit = m[0]
      const at = line.indexOf(hit)
      issues.push({
        file,
        line: i + 1,
        rule: rule.id,
        why: rule.why,
        fix: rule.fix,
        excerpt: line.slice(Math.max(0, at - 24), at) + '★' + hit + line.slice(at + hit.length, at + hit.length + 12),
      })
      break // 一行只报第一条，避免同一处被多条规则刷屏
    }
  }
  return issues
}

/** 扫整个仓库（只扫 git 已跟踪的文本文件；图片/二进制跳过） */
export function scanRepo(cwd = REPO_ROOT) {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
  const issues = []
  for (const file of files) {
    let text
    try {
      text = readFileSync(join(cwd, file), 'utf8')
    } catch {
      continue // 读不了的（二进制/软链）跳过
    }
    if (text.includes('\0')) continue
    issues.push(...scanText(text, file))
  }
  return { files: files.length, issues }
}

function main() {
  const { files, issues } = scanRepo()
  if (!issues.length) {
    console.log(`公开前自检：${files} 个已跟踪文件，0 处可疑内容`)
    return
  }
  console.log(`公开前自检：${files} 个已跟踪文件，${issues.length} 处可疑内容\n`)
  for (const it of issues) {
    console.log(`${it.file}:${it.line}  [${it.rule}]  ${it.excerpt}`)
    console.log(`  ↳ 为什么：${it.why}`)
    console.log(`  ↳ 怎么改：${it.fix}`)
  }
  process.exitCode = 1
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
