# CHANGELOG

版本号是包内标识（`package.json` 里 `private: true`，不发布到 npm）；下面按日期记**能做出来的变化**，每条都能在仓库里找到对应提交与测试。

## [0.1.0] - 2026-12-03

阶段性收尾版本，也是第一个「别人拿去能跑起来」的形态。相对 0.0.1 没有改协议、没有加后端，只补了**可复现的可靠性证据**和**上手入口**。

### 新增
- **多写者长跑**：`npm run soak`（3 个独立进程写者 + 注入延迟与断网），跑完强制收敛并用全新设备只读核对。15 分钟 5082 条、30 分钟 9993 条，两次都三方逐键一致、新设备读全；linux 夜间、每天 03:17 UTC 的 `soak.yml` 也在跑。数字与边界见 `docs/可靠性-多写者长跑-2026-12-03.md`。
- **两个可跑示例**：`examples/node-cli/`（清单 CLI，文件后端、零 token，`add/list/done/sync`，每次新进程先拉后推）与 `examples/browser/`（单页、零打包，import map 把 `yjs` 指到仓库内 vendor 构建）。都有真实验收脚本：`test/examples.test.mjs` 起三个子进程验持久化，`npm run shot:example` 用 Edge 跑「加两条 → 同步 → 刷新后仍在」并出截图。
- **英文入口**：`README.en.md`（安装三条路、三行用法、后端判据表、soak 数字、示例、安全/许可），中文版标为 canonical 并互链。

### 修复
- Node 24 + Windows 上 `node --test` 不退出：soak 收摊只 `kill()` 不等 `exit`，父进程带着未关闭的子进程与管道句柄。改为 kill 后 `await exit`（5 秒兜底）并销毁 stdout/stderr。

### 口径
- 测试 134 → **136** 项（新增 soak 12 秒门禁 + 示例 CLI）；`scan:public` 229 个已跟踪文件 0 处。
- 仍未验证：iOS Safari 真机的 localStorage 配额与 7 天驱逐（文档里照实标「未验证」）；soak 只覆盖文件后端与同机多进程。

## [0.0.1] - 2026-12-03

首个公开版本（仓库 public，走 `npm i github:xyykmkefke/local-sync` / tarball / 本地路径三条安装路，`npm i local-sync` 装到的是别人的包）。

### 同步内核
- 单文件与分片快照（`sync.manifest.json` 作提交点、整档 SHA-256 校验、旧分片与跨模式残留自动清理），大快照按 `chunkChars` 自动切分。
- 无 CAS 后端（Gist / 文件 / localStorage）：拿租约 → 拉取合并 → 写回 → 读回逐字节校验 → 释放；续租 TTL/3 一次心跳，提交前 `quiet()` 暂停，察觉被顶掉抛 `LEASE_LOST`。
- 有 CAS 后端（Git 仓库）：整个跳过租约，写入自带 `baseSha`；撞 409 自动重读远端、合并、再写（最多 2 次，40/80 ms 退避），两次都撞才抛错、本地改动留本地。
- 只读快路径：本地快照指纹没变时，2 个 GET 判断「远端也没变就结束」，不等则合并，纯拉不写回。

### 后端与能力位
- Gist（`atomicMultiWrite: true`，一次 PATCH 多文件单 revision）、Git 仓库 Contents API（`hasCas: true`）、本地文件、内存、假后端（可注入延迟 / 是否 honor `baseSha`）。
- 能力位 `hasCas` / `atomicMultiWrite` 由后端自报，面板与文档都按它显示「CAS 写前校验 · 免租约」/「租约（无 CAS）」。

### 文档与引擎
- 默认 Yjs（无 wasm、体积小），`?engine=loro` 或存量快照可切 Loro；两套适配器方法名对齐（`apply/snapshot/commit/version/deltaSince/state/size`），换引擎不用分叉调用方代码。
- 引擎 key 隔离（`local-sync:doc` / `local-sync:doc:yjs`），切换引擎不会互相覆盖。
- `getOrCreatePeerId()` 按设备持久化 peerId（脏值重生成、storage 不可用降级并标 `persisted:false`）。

### 发布面
- `exports` 覆盖 15 个子路径，每个子路径带 `types`；`types/` 手写声明：TS 项目里每个子路径都有类型，不用 `any` 兜。
- `files` 白名单只有 `src`、`types`、`README.md`（tarball 50 KB / 38 文件）。
- 三道门：`types:check`（strict 编译真实用法样例）、`smoke:pack`（打包 → 装进临时项目 → 只 import 包名 → 两引擎往返 + tsc 再编译）、`scan:public`（token / 私有 gist / 本机绝对路径自检）。

### 演示与测试
- 浏览器同步调试台（PWA、可离线、Service Worker 预缓存应用外壳），支持 Gist / 仓库 / 本地存储三种后端、双标签页广播、待推队列、配额提示。
- 136 项测试；CI 在 ubuntu + windows、Node 20 / 22 / 24 上跑。
- 在线调试台：https://xyykmkefke.github.io/local-sync/app/

### 可靠性（2026-12-03）

- 新增多写者长跑 `npm run soak`：3 个独立进程写者 + 注入延迟 / 断网窗口，跑完强制收敛并用新设备只读核对；15 分钟基线 5082 条、30 分钟 9993 条，两次都三方一致且新设备读全。数字与边界见 `docs/可靠性-多写者长跑-2026-12-03.md`。
- `test/soak-smoke.test.mjs` 12 秒版进 `npm test`（134 → 136 项）；`.github/workflows/soak.yml` 每天 03:17 UTC 跑 10 分钟，手动派发一次在 ubuntu 上跑绿（3771 条、三方一致）。
- 修掉 Node 24 + Windows 上的挂起：收摊时等子进程 `exit` 并销毁管道，否则 `node --test` 跑完不退出。

### 维护（2026-12-03）

- dependabot 的 4 个 PR 全部收掉：`actions/checkout` 5→7、`actions/upload-pages-artifact` 3→5、`actions/deploy-pages` 4→5、`typescript` 5.6.3→**7.0.2**。
- TS 7 不是「CI 绿了就算」：先在本地单独验 `types:check`（0 error）、134 项测试、`smoke:pack`（含在临时项目里用 TS 7 编译 `import 'local-sync'`）才合。
- 合并后 CI（ubuntu/windows × Node 20/22/24 六个 test + pack）7 job 全绿；Pages 用 v5 动作重新发布成功，站点复验 `verdict.ok=true`。
### 已知边界
- 没有发布到 npm；包名 `local-sync` 在 registry 上属于别人。
- 并发写者多时，CAS 后端会多花一轮「读 → 合并 → 写」；分片仍可能留孤儿分片。
- iOS Safari 的 localStorage / 配额行为未在真机验证。





