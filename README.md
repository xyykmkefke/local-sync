# local-sync

> **已封存（2026-12-18）**：本仓库不再维护、不接受功能改动；内容保留供查阅与复用。封存原因与复用提示见 [STATUS.md](STATUS.md)；解封须先在工作区 `TODO.md` 封存登记表登记原因。

[![ci](https://github.com/xyykmkefke/local-sync/actions/workflows/ci.yml/badge.svg)](https://github.com/xyykmkefke/local-sync/actions/workflows/ci.yml) [![pages](https://github.com/xyykmkefke/local-sync/actions/workflows/pages.yml/badge.svg)](https://github.com/xyykmkefke/local-sync/actions/workflows/pages.yml) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) [![node](https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg)](package.json)

[English README（简版）](./README.en.md)

## 1. 用途

把 Yjs / Loro 文档同步到**用户自己的** GitHub Gist、Git 仓库或本地文件，不需要自建服务器、不需要第三方账号、不造 CRDT 算法。一句话：给本地优先 PWA 补上「让 CRDT 真正跑在用户自己存储上」的那一层。

**当前无 E2EE（端到端加密）**：数据以**明文**存放在用户自己的 Gist / Git 仓库 / 本地文件中，库不做客户端加密、不管理密钥；安全性依赖存储侧的访问控制（私有仓库 / secret gist、最小 scope 的 token）与 token 不外泄，详见 `SECURITY.md`。如需静态加密，由调用方在上游自行处理。

**在线调试台**：<https://xyykmkefke.github.io/local-sync/app/>（GitHub Pages，只有 app/ 与 src/；纯前端、无后端，填的 Gist / 仓库 token 只存在你自己的浏览器里）。本地怎么起见 §4.4。

> **边界（选型前必读）**：Gist 后端无 CAS，只支持单写者；多写者请用 Git 仓库后端（有 CAS，见 §4.7）。

## 2. 状态

**进行中 · M0/M1/M2/M3 已落地**（2026-12-01，2026-12-03 收尾）。状态与阻塞项见 `STATUS.md`；M0 实测数据见 `docs/M0-验证结果.md`；租约协议见 `docs/M1-租约协议.md`；分片与状态面板见 `docs/M2-分片与状态面板.md`；演示应用与迁移见 `docs/M3-调试台与迁移.md`、`docs/M3-迁移指南.md`。

这里的每条结论都尽量配一个可重跑的命令或断言，而不是只写在文档里。CI 在 GitHub 上跑两个系统（Linux + Windows，见上方徽章）：149 项单测 × 2，另一个 job 专门验 `npm pack` 出来的 tarball 能装进空目录并跑通两种引擎——Windows 那组不是凑数，本仓一批坑（动态 `import()` 不认裸路径、`spawnSync` 走 shell 时含空格路径被截断）只在 Windows 上才暴露。许可 MIT（见 `LICENSE`）。仓库已于 2026-12-02 转为 **public**：匿名 `git clone` 与 raw README（200）都验过，历史里的 token/私有 gist 引用也逐棵提交扫过（只剩占位符与测试夹具）。

## 3. 依赖与运行环境

- Node.js ≥ 20（开发与探针），本机实测 v22.23.2。
- 运行时依赖：`loro-crdt@1.19.1`（默认）、`yjs@13.6.33`（备选）。
- 浏览器探针需要本机安装 Microsoft Edge（走 `channel: 'msedge'`，不额外下载 chromium）。
- 网络：Gist 探针需要 `gh` 已登录且 token 含 `gist` scope。

## 4. 运行方式

```bash
npm install

# 服务端半边：CRDT 增量与幂等
npm run probe:yjs
npm run probe:loro

# 浏览器半边：wasm 加载 / IndexedDB 持久化 / 双标签页 BroadcastChannel
npm run probe:browser

# M1：双设备交替同步演示（不需要网络）
npm run demo

# M1：真实 Gist 冒烟（需要 token 与 gist id）
#   PowerShell: $env:GITHUB_TOKEN = (gh auth token); $env:GIST_ID = '<id>'; npm run smoke:gist
npm run smoke:gist

# M2：真实 Gist 分片冒烟（强制多分片 + 1MB 单文件验 raw 兜底，会清理探针 gist）
npm run smoke:chunk

# M2：状态面板截图（Edge 无头，产物在 docs/img/）
npm run shot:status

# M3：同步调试台（PWA）。起服务后用 Edge 手动开两个标签页看
npm run app            # → http://127.0.0.1:5173/app/index.html
# M3：双标签页自动验收（真操作、真截图、真断言）
npm run shot:console
# M3：浏览器直连真 Gist 的双设备验收（临时 gist，跑完即删）
#   PowerShell: $env:GITHUB_TOKEN = (gh auth token); npm run shot:console:gist
npm run shot:console:gist

npm test
# 发布面自检：npm pack → 装进全新临时项目 → 只 import 包名跑一遍（不需要发布到 registry）
npm run smoke:pack
```

## 4.0 怎么装进你自己的项目

**没有发到 npm，也不要 `npm i local-sync`**：registry 上的 [`local-sync`](https://www.npmjs.com/package/local-sync) 是别人的包（`levithomason/local-sync` 2.0.5，一个无关的浏览器本地存储库）。`package.json` 里的 `"private": true` 是有意的——挡住误发布，也提醒「这个名字在这里只作包内标识」。三条能用的路：

```bash
npm i github:xyykmkefke/local-sync          # ① 直接指向仓库（已 public，匿名可装）
npm pack && npm i ./local-sync-0.0.1.tgz    # ② 用本仓打出的 tarball
npm i /path/to/local-sync                   # ③ 本地路径（npm 建软链，会复用本仓库的 node_modules）
```

三条装的都是**同一个包内名 `local-sync`**，所以源码里的 `import ... from 'local-sync'` 照旧成立；区别只在于来源。真要发 npm 得先改名（比如 `local-sync-crdt`），那是另一次决定。

② 有实测：`npm run smoke:pack` 就是「`npm pack` → 空目录 `npm i` tarball → 只 `import 'local-sync'` → 两种引擎各跑一次文件后端往返」。③ 也在本机一个空项目里验过（同样只 import 包名，两种引擎各往返一次）。① 没在本机跑过，是按 npm 的 git 依赖语法写的。

包里只有 `src`、`types` 与 `README.md`（**50 KB / 38 文件**）：4.2 MB 的 wasm、截图、`tools/` 都不进包，`test/public-surface.test.mjs` 盯着白名单别把内部件漏出去。

### 4.0a TypeScript

类型声明是**手写的**（`types/index.d.ts` + 每个子路径一个薄文件），不是 `tsc --allowJs` 生成：那样参数全是 `any`，等于没写。每个 `exports` 子路径都带 `types`，所以子路径 import 在 TS 项目里也有类型：

```ts
import { createSync, type SyncResult } from 'local-sync'   // SyncResult = SyncOk | SyncBusy | SyncError | SyncSkipped
import { createOutbox } from 'local-sync/outbox'
```

三道门盯着它别和 `src/` 漂开：① `npm run types:check`——`strict` 编译 `tools/types-smoke.ts`（一份真用法样例，不是空文件）；② `npm run smoke:pack` 的第 ⑥ 步——**装进临时项目之后**再用 tsc 编译一段 `import 'local-sync'`（仓库里 self-reference 和 `node_modules` 解析不是一条路）；③ `test/types-surface.test.mjs` 比对 `src/index.js` 的每个导出在 `.d.ts` 里都有同名声明，子路径只许转出根声明里存在的符号。

一个如实标注的边界：`MemoryBackend` **不是** `SnapshotBackend`（它的 `read()` 不收文件名，只做单文件读写 + 写后校验），类型里没硬套接口，别把它直接喂给 `createSync`。声明也只是「够用」：`doc` 是 `unknown`（Loro/Yjs 的具体类型要靠各自的 `@types` 或包自带声明），没有比运行时更细。
## 4.1 接入示例（三行）

```js
import { createSync, createLoroAdapter, createGistBackend, getOrCreatePeerId } from 'local-sync'

const backend = createGistBackend({ gistId, token })                       // 或 createFileBackend({ dir })
const { peerId } = getOrCreatePeerId()                                     // 每台设备唯一、落 localStorage
const sync = createSync({ adapter: createLoroAdapter(peerId), backend, owner: 'device-a' })
await sync.syncOnce()                                                      // 或 sync.start({ intervalMs: 60000 })
```

无 CAS 后端（Gist / 文件 / 本地存储）的语义：**拿租约 → 拉远端并合并 → 写回合并结果 → 读回逐字节校验 → 释放租约**。有 CAS 的仓库后端省掉首尾两步（见 §4.7）。拿不到租约时完全不写（本地改动留在本地），写后校验不符即抛 `READBACK_MISMATCH` 而不是静默成功。同步期间自动续租（TTL/3 一次心跳），提交那一刻暂停心跳避免 `lease.json` 的 baseSha 打架；心跳发现被顶掉则抛 `LEASE_LOST` 并放弃写入。

上面这几行不是「照文档写的」，是**装进一个全新项目后真跑过的**：`npm run smoke:pack` 会 `npm pack` → 建临时目录 → `npm i` 那个 tarball → 只 `import 'local-sync'` 跑两种引擎的文件后端往返。第一次跑就抓出真问题：`LoroAdapter` 有 `doc.commit()`，而 `YjsAdapter` 的 `doc` 是 `Y.Doc`、没有这个方法，于是「换引擎」的代码在第二家上直接 `TypeError: A.doc.commit is not a function`。现在两个适配器都提供 `commit()`（Loro 真提交、Yjs 空实现），调用方不用分叉。

包发布面：tarball **50 KB / 38 个文件**（`files` 白名单只有 `src`、`types` 与 `README.md`——4.2 MB wasm、截图、tools 都不进包），`exports` 映射覆盖 `local-sync`、`local-sync/doc/{loro,yjs}`、`local-sync/backends/{gist,repo,file,memory,fake}`、`local-sync/{retry,tabs,deviceId,engine,outbox,migrate}`，每个子路径都带 `types`。这两件事各有单测盯着（`test/public-surface.test.mjs`），免得改了目录结构、装出去才发现 import 不到。

⚠️ **`devicePeerId` 必须按设备唯一并持久化**：用 `getOrCreatePeerId()`（`src/deviceId.js`，落 `localStorage`，脏值/越界值自动重生成，storage 不可用时降级为不持久化并标 `persisted:false`）。Loro 的硬约束是「同一 peerId 不能在两处产生新操作」：写死 `peerId=1` 的 PWA，一旦某个设备离线先改再导入远端快照，就会抛 `Every op id should be unique. ID 0@1 has been used`；每次启动随机则会历史分叉。这条已固化为测试（`test/peerId.test.mjs`、`test/deviceId.test.mjs`）。

**想自己管「哪几条还没推上去」**：用 `createOutbox`（`local-sync/outbox`）。库不接管网络，但给你一本账。

```js
import { createOutbox } from 'local-sync/outbox'
const outbox = createOutbox({ storage: localStorage, key: 'myapp:outbox' })
outbox.add('加了一条')                       // 每次本地改动入队
const r = await sync.syncOnce()
if (r.status === 'synced') outbox.ack(outbox.size())   // 成功才 ack；busy/error 就留着
```

协议与已知残留窗口见 `docs/M1-租约协议.md`。

### 4.1a 失败要重试，但别乱重试

`syncOnce()` 只返回结果（`synced` / `busy` / `error`），**不替你重试**——重试节奏应该由调用方按自己的体验决定。策略放在 `src/retry.js`，是纯函数，可以直接用：

```js
import { createRetryLoop } from './src/retry.js'

const loop = createRetryLoop({
  run: () => sync.syncOnce(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  tries: 6,                       // 409 用 1.5s→3s→6s…，403 用 5s→10s…，都封顶 60s
  onRetry: ({ result, waitMs }) => console.log('退避', waitMs),
})
await loop()
```

只有 `RATE_LIMITED`（403 secondary 限流）、`GIST_CONFLICT`（409 并发写）、`LEASE_LOST`、`busy·held-by-other` 会重试；422、读回不符、peerId 冲突一次就返回，重试只会白烧配额。这条已固化为 `test/retry.test.mjs`（9 项，含用 fake 后端预埋 409/403 的端到端用例）。

### 4.2 大快照自动分片

快照 base64 超过 `chunkChars`（默认 300,000 字符）时自动切片，并写 `sync.manifest.json` 作为提交点；读取按 manifest 拼回并做整档 SHA256 校验。低于阈值仍走单文件 `sync.loro.b64`，历史数据可直接读。

```js
createSync({ adapter, backend, owner: 'device-a', chunkChars: 300_000 })
```

Gist 的硬约束（内容 ≥ 约 1MB 会被截断）是这层的起因。默认阈值把每个远端文件压在截断线之下；超过截断线的历史文件走 `raw_url` 兜底，失败时报 `RAW_FETCH_FAILED`。

**两个默认值不一样，是有意的**：库默认 `chunkChars: 300_000`（给 1MB 截断线留约 3 倍余量）；调试台 `app/app.js` 默认 `CHUNK_CHARS = 50_000`，因为演示希望「随手写几万字就能看到分片」，否则得先凑到 30 万字符才触发。`?chunk=N` 可覆盖，**N ≤ 1000 会被忽略**（回落 50k，防止手滑写个 10 把每片切成渣）。

### 4.3 同步状态面板

```html
<sync-status heading="设备 A"></sync-status>
<script type="module">
  import { defineSyncStatus } from './src/ui/sync-status.js'
  defineSyncStatus()
  document.querySelector('sync-status').bind(sync)
</script>
```

零框架 Web Component，只读 `sync.status`：显示已同步 / 合并中 / 别的设备在写 / 同步失败，本地改动、远端改动、已合并、冲突四格计数，以及存储方式、快照大小、请求数、上次同步时间。截图见 `docs/img/status-gallery.png`，细节见 `docs/M2-分片与状态面板.md`。

⚠️ 那四格计数是**打开页面以来的累计次数**，不是「还有几条待同步」。

### 4.4 同步调试台（M3）

`app/` 是一个可安装的 PWA：清单 CRUD、同步状态面板、后端切换（localStorage 当「云」/ 真 Gist / 真 Git 仓库）、日志。**断网也能打开并继续编辑**，改动进待推队列、回网按序补齐。两个标签页各写几条就能看着它们收敛——一条走 BroadcastChannel（零往返），一条走完整同步引擎。默认引擎是 **Yjs**（不带 wasm，见 §4.5），`?engine=loro` 切到 Loro。

线上版（GitHub Pages）就是同一个 `app/`：<https://xyykmkefke.github.io/local-sync/app/>，`npm run shot:pages` 会验「起来了 / 同步成功 / 断网还能重开」。

```bash
npm run app             # http://127.0.0.1:5173/app/index.html
npm run shot:pages      # 线上验收：SW 接管 + 同步 + 断网重载，截图 docs/img/pages-demo*.png
npm run shot:console    # Edge 双标签页 + 断网重开 + 回网补同步，自动截图并断言
npm run shot:console:queue  # 断网写 3 条 → 队列攒 3 条 → 回网自动补齐 → 队列归零
npm run shot:console:quota  # 把 localStorage 填满 → 加大记录 → 面板红字警告 → 清空间后恢复
npm run shot:console:repo   # 建临时私有仓库 → 在界面里填表连上 → 真同步一次 → 截图 → 删仓库
npm run probe:sw        # 逐条验证 sw.js 的 SHELL 列表是否都取得到
```

**仓库后端在界面上也能连**：侧栏切到「用 Git 仓库」，填 owner / repo / 分支 / 快照目录（basePath，可留空）/ token 即可，连上后面板会直接写「后端 Git 仓库 · CAS 写前校验 · 免租约」，并按新口径显示「请求数 3、1 个 commit」（本地和远端都没动时是 2）。token 和其他后端一样只存本机 localStorage，输入框是密码型；建议用只勾了 Contents 读写权限的 fine-grained token。截图见 `docs/img/console-repo-cas.png`（脚本自建临时私有仓库、跑完删掉，远端真出现快照文件、且**没有** `lease.json` 才判绿）。

**离线改动不悬空**：每次本地改动都进待推队列（`src/outbox.js`，按引擎分开存 `local-sync:outbox:<engine>`）。断网时一次请求都不发（以前是每次编辑都打一轮退避），面板显示「待推 N 条」；回网自动按序补推，成功才 ack，失败保留队列并按 5→10→20→40→60 秒退避自己再试——不依赖「用户再编辑一次」。这里说的「按序」不是一条一次请求：CRDT 快照本身包含全部本地状态，逐条推只会把同一份快照重复 PATCH，白烧配额，所以一次成功推送 ack 掉它覆盖到的整批。

**存不下的时候要说出来**：快照写进 `localStorage` 失败（多数是配额满，Chromium 系约 5MB 字符）时不再静默——`sync.status.localPersist = 'failed'`，面板红字「本地快照写不进 localStorage（约 N KB）：刷新可能丢未同步的改动」，恢复后自动清掉。离线优先的应用里，静默失败等于「刷新一下，没同步的都在内存里蒸发了」。

调试台支持两个 URL 参数：`?auto=0` 关掉自动同步（验收脚本用，避免悄悄烧掉 gist 配额）、`?chunk=20000` 调分片阈值（用来强制走进分片模式）。日志里会打印当前阈值，面板上有「分片 + manifest」标记。

四个接入时最容易踩的点（都已固化成测试或写进文档）：

- **同一设备的多个标签页不能共用 peerId**：会话级用 `getOrCreatePeerId({ storage: sessionStorage, key: 'local-sync:tabPeerId' })`，否则广播快照必撞 `Every op id should be unique`。撞上之后的逃生口是「重置本地文档」按钮（清快照 + 换 peerId）。
- **浏览器端要用 `loro-crdt/web` 构建，不能用 `browser` 构建**：`browser/` 用同步 XHR 加载 4.2MB wasm，Service Worker 拦不到同步请求，断网时页面能开、应用起不来。`web/` 用 `fetch` + `instantiateStreaming`，app 里 vendor 在 `app/vendor/loro-web/`。
- **`LoroMap.get(key)` 返回的是值快照，不是可写的子 map**：`map.get(k).set(...)` 会报 `cur.set is not a function`，要改字段就整条 `map.set(k, {...})`。
- **Gist 写路径必须能退避**：并发 PATCH 会 409（`GIST_CONFLICT`），短期高频写会撞 secondary 限流 403（`RATE_LIMITED`，`/rate_limit` 却显示配额充足）。`syncOnce` 只返回状态，重试策略在调用方（调试台里是指数退避，次数会显示在面板「退避」一栏）。
- **能分片就别赌 raw**：浏览器读 `raw_url` 本身没 CORS 问题（响应头是 `ACAO:*`），但大响应在某些网络路径上会被 HTTP/2 卡住（本机实测 2.4MB 默认超时、`--disable-http2` 下 1.09s 读完）。默认 `chunkChars=300_000` 把每个远端文件压在 Gist 截断线以下，比依赖 raw 更稳。

### 4.5 引擎选型：默认 Yjs，Loro 按场景选

Loro 的浏览器构建要加载 4.2MB wasm；Yjs 是纯 JS（vendor 后约 448 KB）。**调试台与库的推荐默认都是 Yjs**，切换只需换一个适配器：

```js
import { createYjsAdapter } from 'local-sync/doc/yjs'
const adapter = createYjsAdapter(peerId)   // 同一套 apply/snapshot/version/deltaSince/state/size
```

同步层一行都不用改：`createSync` 只认这 6 个方法。两种实现跑同一套契约测试（`test/adapter-contract.test.mjs`，9 项）。

**体积这件事，我之前给过一个错结论，这里改掉**：早期我说「Loro 快照约是 Yjs 的 0.4–0.6 倍」，那是用**低熵语料**（`第 i 条`、重复片段）量的——Loro 的 snapshot 带压缩，重复内容自然小。换成三档语料重测（`npm run measure:engine`，完整表在 `docs/引擎体积实测-2026-12-02.md`）：

| 语料（500 条） | Loro | Yjs | Yjs/Loro |
|---|---|---|---|
| 高熵（随机 id / base64 片段，60 字符） | 73,118 B | 44,832 B | **0.61**（Yjs 更小） |
| 自然语言（词汇重复、句子不同，60 字符） | 83,858 B | 86,053 B | **1.03**（基本持平） |
| 低熵（模板化，60 字符） | 15,012 B | 62,832 B | **4.19**（Loro 更小） |

所以选引擎别再按「谁体积小」一刀切，按场景：

- **笔记 / 待办 / 自然语言（多数情况）→ Yjs**：体积基本持平，还省掉 4.2MB wasm。
- **大量 id、token、已压缩数据 → Yjs**：高熵内容它反而小 25–46%。
- **模板化数据（报表、导出、固定字段）→ Loro**：压缩能把体积压到 Yjs 的 1/2–1/12。
- **需要版本向量 / `frontiers()` 回滚 / 可读历史 → Loro**：这是功能差异，不是体积问题。

**最靠谱的做法是量你自己的语料**：改 `tools/measure-engine-size.mjs` 顶部的 `RECORDS`/`CHARS` 和你自己的 `make()`，跑 `npm run measure:engine` 一分钟出数，别拿我的数字替你决定。

**浏览器里已经真跑过**：默认就是 Yjs（不带参数打开，`window.__app.engine === 'yjs'`、`wasmRequests: 0`）。想看 Loro 加 `?engine=loro`，或点标题栏的「引擎」标签切换（选择记在 `local-sync:engine`，之后一直生效）。切换后 `app/app.js` 用动态 import 只加载对应引擎，所以 Yjs 模式下那 4.2MB wasm 一次都不会被请求（验收脚本 `tools/shot-console-yjs.mjs` 断言 `wasmRequests: 0`，不满足就以非 0 退出）。离线也验过：断网重开照样进得去、写得进。

换默认不会把老用户的文档弄丢，解析顺序是：`?engine=` → 上次点过的选择 → **本地已有 Loro 快照就用 Loro** → 默认 Yjs。第三档是刻意的：直接从 Loro 默认切到 Yjs，浏览器里躺着的 `local-sync:doc` 就不再被读，界面会空掉、看起来像「笔记没了」。这条有浏览器探针（`npm run probe:engine`）逐场景断言，包括「塞一份旧 Loro 快照进去，打开后仍是 loro 且那 1 条被恢复出来」。

```bash
npm run shot:console:yjs   # 双标签 + 本地「云」+ 刷新 + 断网重开，全程数 wasm 请求
npm run measure:engine     # 三档语料 × 四档条数 × 三档长度，量快照字节
npm run vendor:yjs         # 重新生成 app/vendor/yjs（改了依赖才需要；--check 只校验）
```

两个容易踩的点：

- **两家引擎的字节互不兼容**，所以不只是「换个 import」：本地快照 key（`local-sync:doc` vs `local-sync:doc:yjs`）与本地「云」的前缀都按引擎分开，换引擎等于换一套独立数据，原来的内容不会丢、但也不互通。
- **Yjs 的 ESM 构建带裸模块名**（`import ... from 'lib0/array'`），浏览器解析不了。`tools/vendor-yjs.mjs` 会把裸名改写成相对路径、并按 import 闭包只复制真正用到的 35 个 lib0 模块（合计 448 KB）。`npm test` 里有一条会跑 `--check`，vendor 一旦与 `node_modules` 不一致就红；还有一条会比对 `sw.js` 的预缓存清单，漏一个文件断网就打不开。

注意两边都有「同一 peerId 不能在两处产生新操作」的硬约束，迁移时不要把设备 id 复制到第二个地方。

Gist 后端探针（会创建一个 secret gist，用完可删）：

```bash
pwsh tools/gist/probe-gist.ps1
```

## 4.6 公开前自检

这个仓库的验证过程大量依赖本机（浏览器截图、`gh` 登录态、私有参考目录），一路写下来容易把「只对本机成立」的东西留在文档和脚本里：真实 token、私有 gist id、`C:\Users\...` 绝对路径、指向未入库目录的死链。

```bash
npm run scan:public
```

它只扫 git 已跟踪的文本文件（图片与二进制跳过），命中四类规则就逐条打印「哪一行、为什么不该出现、该换成什么」，并以非 0 退出——CI 的两个系统都会先跑这道门，`npm test` 里还有一条同样的仓库级断言。规则本身在 `tools/scan-public.mjs` 顶部，加规则只需往 `RULES` 里加一项（带 `why` 和 `fix`，别只写正则）。

## 4.7 Git 仓库后端（写侧有真 CAS）

Gist 的硬伤是写侧没有 compare-and-swap（`If-Match` 实测 400），双写只能靠租约 + 读回兜住。把同一份快照放进自己的私有仓库，Contents API 的 `sha` 就是真正的前置条件：文件已存在却不带 `sha` 回 422、带过期 `sha` 回 409，冲突当场变成 `VERSION_CONFLICT`，而不是「两边都以为写成功了」。

```js
import { createSync, createYjsAdapter, createRepoBackend } from 'local-sync'

const backend = createRepoBackend({
  owner: '你的账号', repo: 'notes-sync', branch: 'main',
  token,                 // 需要 repo scope
  basePath: 'snap',      // 可选：快照放子目录，别和源码混一起
})
const sync = createSync({ adapter: createYjsAdapter(peerId), backend, owner: '本机' })
await sync.syncOnce()
```

**有 CAS 的后端不写租约**（收尾二十一）：互斥就是写入自带的 `sha`——读到版本 A、写的时候别人已经写了 B，当场 409，重读、合并、再写一次（最多重试 2 次）。所以一次写同步只要 **3 个请求、1 个 commit**（`GET manifest` → `GET 快照` → `PUT 快照`）；本地没动、远端也没动是 **2 个 GET**；拉到别人的改动并落地是 5 个（2 读 + 3 写）。无 CAS 后端（Gist / 文件 / 本地存储）仍走租约 + 读回，那套不变。多文件仍做不到原子提交，靠「manifest 最后写」当提交点。Contents API 单文件硬顶 1MB，后端在 700k 字符处先报 `REPO_CHUNK_TOO_BIG`。所以选型不是「谁更好」，而是按写者数量走：单写者小快照用 Gist 省一个请求，多写者要硬保证用仓库。

写后校验不额外花请求：Contents API 回的 `content.sha` 是 **git blob 的 SHA-1**（`sha1("blob <字节数>\0" + 内容)`），本地算一遍比对，不一致就报 `READBACK_MISMATCH`——截断、代理改写、服务端异常都会在这里现形，而不是等下次读到坏数据。

`npm run probe:repo` 会建一个临时私有仓库、在真网络上验三条：「已存在不带 sha 被拒」「过期 sha 被拒」「冲突后内容没被覆盖」，再让两台设备经真 `createSync` 收敛，跑完删掉仓库。实测与限制见 `docs/Git仓库后端-2026-12-02.md`。

不想写代码也能试：调试台侧栏「用 Git 仓库」填表即可连上，面板显示「Git 仓库 · CAS 写前校验 · 免租约」；`npm run shot:console:repo` 会自动建临时仓库、走界面填表、真同步一次、断言远端有快照且没有 `lease.json`，然后删仓库，截图 `docs/img/console-repo-cas.png`。

## 4.8 该选哪个后端（不自动切）

**默认不按「写者数量」自动切换**，原因有三条，都是结构性的：库看不见真实写者数（只能从租约冲突事后推断）；换后端等于换数据落点，没有通用迁移路径，抖动一次就是「东西不见了」；「写者多」也不等于「必须 CAS」，多设备低频编辑时租约 + 读回已经够。所以能力位交给调用方，判据是固定的：

| 场景 | 选哪个 | 依据 |
|---|---|---|
| 一台设备，或多人但不同时编辑 | Gist | 一次同步 4–5 请求（无变更 4、有变更 5），多文件一次 PATCH 原子，租约够用 |
| 多设备可能同时写、不能接受任何丢更新 | 仓库后端 | `sha` 前置条件（409/422）+ 写后 blob sha 校验；写同步 3 请求 / 1 个 commit，本机与远端都没动 2 请求，且不写租约文件 |
| 已有私有仓库、不想再建 gist | 仓库后端 | 快照放 `basePath` 子目录，与源码共存 |
| 单机、离线演示 | 文件后端 | 零网络 |

能力位是公开的：后端对象上有 `hasCas`（Gist/文件/浏览器本地存储为 `false`，仓库与内存为 `true`），`createSync().status` 里带 `backend` 与 `hasCas`，面板上直接写成「后端 浏览器本地存储 · 租约（无 CAS）」、仓库那边写成「CAS 写前校验 · 免租约」——用户不必翻文档才知道自己走的是哪套互斥。验收：`npm run shot:console:backend`（渲染后读 shadow DOM 断言这句话真的在面板上，截图 `docs/img/console-backend-cas.png`）。

### 4.8.1 多写者降级可见性（`degraded` / `warn`）

无 CAS 后端（Gist / 文件 / localStorage）检测到**多写者迹象**时，库不会自动切后端（原因见上），但会把「可能丢更新」显式说出来，绝不静默：

- `status.degraded`（boolean）+ `status.degradedReason`（string | null）：两个信号——① 一轮同步里 `status.conflicts` 增长；② 租约在短时间内于多个设备之间反复易主——命中任一即置 `true`，并在 5 分钟窗口内保持（窗口内即便某轮同步成功也不悄悄收回）。
- `syncOnce()` 的返回体在该状态下带 `warn`（字段名固定为 `warn`）：

```js
const r = await sync.syncOnce()
if (r.warn) {
  // r.warn = {
  //   code: 'DEGRADED_MULTI_WRITER',
  //   message: '本轮同步出现写冲突（conflicts 增长）。当前后端无 CAS，可能丢更新，建议改用 Git 仓库后端'
  // }
  console.warn(r.warn.code, r.warn.message)
}
```

- CAS 后端（Git 仓库）`degraded` 恒为 `false`、永不附 `warn`；单写者路径的返回形状与成功语义一字不变——**旧调用方不读新字段也照常工作**。
- 面板（`<sync-status>` / `deriveView`）在 `degraded` 时显示红字「检测到多写者并发……当前后端无 CAS，可能丢更新，请改用 Git 仓库后端」。

### 4.8.2 结构化事件（可选）

默认关闭。若你想把「每一轮同步」落成一行可审计的 JSONL（例如与 agent-guard 的审计链拼成同一条时间线），传一个 `eventLog` 打开即可——**不传就是旧行为，一个文件都不会创建**：

```js
import { createSync, createYjsAdapter, createGistBackend } from 'local-sync'

const sync = createSync({
  adapter: createYjsAdapter(peerId),
  backend: createGistBackend({ gistId, token }),
  owner: 'device-a',
  eventLog: { enabled: true, path: './events.jsonl' }, // ← 唯一的新开关
})
await sync.syncOnce()
```

每次 `syncOnce` 结束后追加一行，字段对齐 `foundation-opt/charters/00-events-contract.md` 的最小共享契约：

```json
{"ts":"2026-12-12T09:15:03.004Z","actor":"device-a","action":"sync","target":"gist","result":"ok","prev_hash":"0000…0000","detail":{"status":"synced","changed":true,"bytes":2048},"hash":"0142a317…ac5c"}
{"ts":"2026-12-12T09:15:05.780Z","actor":"device-a","action":"sync","target":"gist","result":"busy","prev_hash":"0142a317…ac5c","detail":{"status":"busy","reason":"别人持租约"},"hash":"6edae0b5…e961"}
```

- 字段：`ts / actor(=owner) / action(='sync') / target(=后端 kind) / result(ok|busy|error|skipped)`，外加 `prev_hash / hash` 组成文件内哈希链；`detail` 是可选下钻信息。
- `result` 映射：`synced→ok`、`busy→busy`、`error→error`、`skipped→skipped`；冲突重试后仍成功记 `ok`，最终失败记 `error` 并带 `detail.code`。
- **best-effort**：事件写入失败**不影响同步主流程**，只把错误记在 `status.eventLog.lastError`；成功条数在 `status.eventLog.written`。关闭时 `status.eventLog.enabled === false`。
- 哈希复用本仓已有的 WebCrypto SHA-256（`src/fingerprint.js`），未新增任何加密依赖。

## 4.9 多写者长跑（soak）：并发不丢的时间证据

上面所有并发结论都来自秒级测试。要回答「连续跑一刻钟、断网反复来了又走，还丢不丢」，用 `npm run soak`：

```bash
npm run soak -- --seconds 900        # 3 个进程同时写，15 分钟
node --test test/soak-smoke.test.mjs # 12 秒版，CI 每次跑
```

它起三个**独立进程**写者，共享同一个文件后端目录，各写各的唯一条目；每个后端包一层，随机 2–11ms 延迟，并以约 2% 的操作概率进入 4–9 秒断网窗口（方法直接抛 `NETWORK_DOWN`）。跑完父进程走「stop → settle」协议强制三方收敛，再起一个全新「设备」只读一遍核对磁盘快照。

15 分钟基线（Windows 本机，seed 20261203）：**5082 条唯一写入、79 次注入断网，三方集合完全相同，新设备读全 5082 条**；快照涨到 285 KB，后半段自动进了分片模式。当晚再跑 30 分钟（seed 20261204）：**9993 条、167 次断网、快照 566 KB，同样三方一致、新设备读全**，成功/忙/失败的比例基本没变。完整数字、错误码拆分、三个踩坑与边界见 `docs/可靠性-多写者长跑-2026-12-03.md`。

夜间 CI：`.github/workflows/soak.yml`，每天 03:17 UTC 跑 10 分钟（也可手动派发传 `seconds`）；已手动派发跑绿一次（ubuntu、3771 条、三方一致）。**别把它当性能基准**——延迟是人为注入的，`busy` 比例取决于写者节奏；它证明的是「不丢」，不是「能扛多少写者」。

## 4.10 两个可直接跑的示例

文档里的三行接入，落到两个真能跑的最小工程（都带验收，不是贴代码片段）：

- `examples/node-cli/`：清单 CLI（文件后端、零 token）。`add / list / done / sync`，每次运行都是新进程——先拉、改本地、再推。测试真起三个子进程验证跨进程持久化。
- `examples/browser/`：一个页面，把 `localStorage` 当「云」，用 import map 让 `src/doc/yjs.js` 里的 `import 'yjs'` 解析到仓库内 vendor 的纯 JS 构建。`npm run shot:example` 用 Edge 真跑「加两条 → 同步 → 刷新后仍在」，截图 `docs/img/example-browser*.png`。

```bash
node examples/node-cli/index.mjs add "买牛奶"
node examples/node-cli/index.mjs list
npm run app            # 然后打开 /examples/browser/index.html
npm run shot:example   # 浏览器示例的真实验收（Edge）
```

两个示例都刻意不引框架、不打包；换后端只改一行（`createFileBackend` → `createGistBackend` / `createRepoBackend`）。

## 5. 参考来源

这个仓库不引用仓库外的文档——结论都落在 `docs/` 里，能跟着代码一起被 review：

- `docs/M0-验证结果.md` —— 两种引擎与 Gist 后端的一手实测（无 CAS、1MB 截断、体积对比），含 §6 复核对照表。
- `docs/引擎体积实测-2026-12-02.md` —— 三档语料 × 四档条数 × 三档长度的完整体积表与线性拟合，选型结论按它来。
- `docs/M3-调试台与迁移.md`、`docs/M3-迁移指南.md` —— 调试台、离线队列、配额可见性与迁移示例。
- `docs/可靠性-多写者长跑-2026-12-03.md` —— soak 的负载模型、15 分钟基线数字、错误码拆分与边界。

借鉴了什么：项目定位与门禁 G1–G9 来自立项阶段的方案；探针用例的设计与阈值来自 M0 实测；「只做 Git/Gist 后端、不做 WS 传输层」的范围边界来自对 Yjs/Loro/Automerge/Jazz/Triplit 的竞品调研。立项方案与调研原文是工作区私有材料，未入库，也不在本仓库的链接里出现。

## 6. 日期

创建 2026-12-01，最后更新 2026-12-03。









