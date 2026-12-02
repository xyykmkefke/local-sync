// 调试台连真仓库的验收：建一个临时仓库（或临时分支）→ 在浏览器里填 owner/repo/token 连上去 →
// 同步一次 → 断言面板写出「后端 Git 仓库 · CAS 写前校验」、远端真有快照 → 截图 → 清理。
// 这张截图的意义：文档里说「仓库后端写侧有 CAS」，用户得能在界面上自己看见这句。
// token 走 gh auth token，只写进这个临时浏览器 profile 的 localStorage，截图里是密码框，不复述。
//
// 两种模式：
//   默认                 建临时私有仓库 local-sync-demo-<ts>，跑完删仓库
//   REPO_TARGET=o/r      在已有仓库上建临时分支跑（GitHub 建仓库会被 secondary 限流时用这个），跑完删分支
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'docs', 'img')
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
}

function serve() {
  return new Promise((res) => {
    const server = http.createServer((req, resp) => {
      const uri = decodeURIComponent(req.url.split('?')[0])
      let file = path.join(ROOT, uri)
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html')
      if (!fs.existsSync(file) && fs.existsSync(file + '.js')) file += '.js'
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        resp.writeHead(404).end('not found')
        return
      }
      resp.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' })
      fs.createReadStream(file).pipe(resp)
    })
    server.listen(0, '127.0.0.1', () => res({ server, port: server.address().port }))
  })
}

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' }).trim()

const token = process.env.GITHUB_TOKEN || gh('auth', 'token')
const owner = gh('api', 'user', '--jq', '.login')
const basePath = 'snap'
const target = process.env.REPO_TARGET
const useBranchMode = Boolean(target)
const name = useBranchMode ? target.split('/')[1] : 'local-sync-demo-' + Date.now()
const full = useBranchMode ? target : owner + '/' + name
const branch = useBranchMode ? 'demo-probe-' + Date.now() : 'main'

fs.mkdirSync(OUT, { recursive: true })
const report = { steps: [], errors: [], repo: full, branch, mode: useBranchMode ? 'branch' : 'repo' }

if (useBranchMode) {
  const masterSha = gh('api', 'repos/' + full + '/commits/' + (process.env.REPO_BASE_BRANCH || 'master'), '--jq', '.sha')
  gh('api', '-X', 'POST', 'repos/' + full + '/git/refs', '-f', 'ref=refs/heads/' + branch, '-f', 'sha=' + masterSha)
  console.log('在已有仓库 ' + full + ' 上建临时分支 ' + branch + '（不建新仓库，避开 secondary 限流）')
} else {
  console.log('建临时私有仓库 ' + full + ' …')
  const createArgs = ['api', '-X', 'POST', 'user/repos', '-f', 'name=' + name, '-F', 'private=true', '-F', 'auto_init=true', '-f', 'default_branch=main']
  for (let attempt = 1; ; attempt++) {
    try { gh(...createArgs); break } catch (e) {
      if (attempt >= 4) throw e
      const waitMs = 30_000 * attempt
      console.log('建仓库被限流（第 ' + attempt + ' 次），等 ' + (waitMs / 1000) + ' 秒再试…')
      await new Promise((r) => setTimeout(r, waitMs))
    }
  }
}

const { chromium } = await import('playwright')
const { server, port } = await serve()
const url = 'http://127.0.0.1:' + port + '/app/index.html?engine=yjs&auto=0'

let browser
let cleaned = false
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 900 }, deviceScaleFactor: 2 })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => report.errors.push(String(e).slice(0, 200)))
  // 仓库后端会探测空的 sync.manifest.json，浏览器把这次 404 打进控制台是预期的，不算页面错误
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 404/.test(m.text())) report.errors.push(m.text().slice(0, 200)) })

  await page.goto(url, { waitUntil: 'load' })
  await page.waitForFunction(() => window.__app?.ready === true, null, { timeout: 20000 })
  await page.evaluate(() => window.__app.add('调试台连真仓库：这条记录应该出现在远端快照里'))

  // 像人一样走界面：点「用 Git 仓库」→ 填表 → 点「连接这个仓库」
  await page.click('#useRepo')
  const boxVisible = await page.isVisible('#repoBox')
  await page.fill('#repoOwner', full.split('/')[0])
  await page.fill('#repoName', name)
  await page.fill('#repoBranch', branch)
  await page.fill('#repoBasePath', basePath)
  await page.fill('#repoToken', token)
  await page.click('#saveRepo')
  report.steps.push({ step: '表单可见并已填好', boxVisible })

  // 连接后 ?auto=0 不自动推，显式同步一次
  const synced = await page.evaluate(async () => {
    const r = await window.__app.syncOnce()
    const s = window.__app.status()
    return { status: r.status, backend: s.backend, hasCas: s.hasCas }
  })
  await page.waitForTimeout(600)

  const status = await page.evaluate(() => {
    const s = window.__app.status()
    return { backend: s.backend, hasCas: s.hasCas, mode: s.mode, requests: s.requests }
  })
  const panel = await page.evaluate(() => {
    const el = document.querySelector('sync-status')
    const root = el?.shadowRoot
    return {
      backend: root?.querySelector('.meta [data-key="backend"]')?.innerText ?? null,
      meta: root?.querySelector('.meta')?.innerText ?? null,
      hint: root?.querySelector('.hint')?.innerText ?? null,
    }
  })
  const header = await page.textContent('#backendName')
  const logText = await page.textContent('#log')

  report.steps.push({ step: '同步结果', ...synced })
  report.steps.push({ step: 'status', ...status })
  report.steps.push({ step: '面板', ...panel })
  report.steps.push({ step: '侧栏后端名', header })

  await page.screenshot({ path: path.join(OUT, 'console-repo-cas.png'), fullPage: false })

  // 远端核对：真有 lease.json 与快照文件，不是只改了界面
  const listing = gh('api', 'repos/' + full + '/contents/' + basePath + '?ref=' + branch, '--jq', '.[].name')
  const files = String(listing).split('\n').map((s) => s.trim()).filter(Boolean)
  report.steps.push({ step: '远端文件', files })
  report.remoteFiles = files
} finally {
  if (browser) await browser.close()
  server.close()
  try {
    if (useBranchMode) gh('api', '-X', 'DELETE', 'repos/' + full + '/git/refs/heads/' + branch)
    else gh('api', '-X', 'DELETE', 'repos/' + full)
    cleaned = true
  } catch (e) {
    report.deleteError = String(e).slice(0, 200)
  }
}

const syncedStep = report.steps.find((s) => s.step === '同步结果') ?? {}
const status = report.steps.find((s) => s.step === 'status') ?? {}
const panel = report.steps.find((s) => s.step === '面板') ?? {}
const backendLine = panel.backend ?? ''
const files = report.remoteFiles ?? []
const need = ['sync.loro.b64']
report.verdict = {
  connectedAsRepo: status.backend === 'repo',
  capabilityReported: status.hasCas === true,
  panelShowsRepo: /Git 仓库/.test(backendLine),
  panelShowsCas: /CAS/.test(backendLine) && /写前校验/.test(backendLine),
  synced: syncedStep.status === 'synced',
  remoteHasSnapshot: need.every((n) => files.indexOf(n) >= 0),
  noLeaseFile: files.indexOf('lease.json') < 0,
  cleanedAfterProbe: cleaned === true,
  noPageErrors: report.errors.length === 0,
  ok:
    status.backend === 'repo' &&
    status.hasCas === true &&
    /Git 仓库/.test(backendLine) &&
    /CAS/.test(backendLine) &&
    syncedStep.status === 'synced' &&
    need.every((n) => files.indexOf(n) >= 0) &&
    files.indexOf('lease.json') < 0 &&
    cleaned === true &&
    report.errors.length === 0,
}

console.log(JSON.stringify(report, null, 2))
if (!report.verdict.ok) process.exitCode = 1

