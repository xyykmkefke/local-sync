- 状态:已归档（2026-12-18 封存）
- 创建日期:2026-12-01
- 最后更新:2026-12-18
- 一句话说明:把 Loro/Yjs 文档同步到用户自有 Gist/Git/文件的后端层，不依赖自建服务器。
- 当前测试数:149 项（`npm test`，Windows/Node 24：149 通过 / 0 失败 / 0 跳过；下方阶段记录里的历史数字仅作版本叙事）
- 归档原因(仅已归档时填):foundation-opt 专项 7/7 收尾，v0.1.0（封存点 `21f9525`）；多写者显式降级、事件契约、CI 挂 check:release 已交付；真 Gist 双设备 / iOS Safari 需外部条件。注意：当前无 E2EE，明文存用户自有存储。

## 阶段

- **M0 可行性验证：✅ 完成（2026-12-01）**
  - 服务端半边：Yjs/Loro 增量、幂等、体积、回滚；Gist 读写/竞态/截断/限流/延迟。
  - 浏览器半边：wasm 4.0 MB 本地加载 6 ms、IndexedDB 500/2000 条 3–5 ms 可完整重建、双标签页 BroadcastChannel 双向收敛（不经过服务器）、断网可写。
  - 结论：无止损触发；数据见 `docs/M0-验证结果.md`。
- **M1 最小内核：核心完成（2026-12-01）**
  - 已落地：单写者租约（`src/lease.js`）、`createSync` 门面（`src/createSync.js`）、快照 base64 存取（`src/base64.js`）、Gist 与本地文件两个后端（`src/backends/gist.js` / `file.js`）。
  - 已验证：24 项测试全过；本地双设备演示一致；**真实 Gist 冒烟通过**。
- **M2 请求优化：完成（2026-12-01）**
  - pass 缓存 + PATCH 回显校验 + 快照/租约合并单次多文件 PATCH。
  - 实测：有变更同步 **5 次请求**、无变更 **4 次**；真实 Gist 单次同步 **21s → 5.98s**（3.5 倍）。
  - 附带修掉一个真 bug：peerId 复用会触发 Loro `Every op id should be unique`（详见 `test/peerId.test.mjs` 与 README 接入示例的告警）。
- **M2 共享件：完成（2026-12-01）**
  - 分片（第 2 项）：`src/snapshotStore.js` 单文件 / 分片自动切换，`sync.manifest.json` 作提交点，整档 SHA256 校验，旧分片与跨模式残留自动清理。
  - 顺带修掉两个真问题：raw fallback 在大文件上会 socket 断/超时（现重试 2 次 + `RAW_FETCH_FAILED`）；旧实现一次性补齐所有截断文件，会把整口 gist 卡到 `list()`/`remove()` 都做不了（现改懒加载，`test/gist-raw.test.mjs` 锁死）。
  - 面板（第 3 项）：`src/ui/sync-status.js`（Web Component，Shadow DOM，零依赖）+ `src/ui/syncStatusView.js`（纯函数视图模型）；`status` 新增 `localChanges/remoteChanges/merges/holder/last`。
  - 验收：6 个真实情景截图（`docs/img/`，含分片、忙、peerId 撞车），溢出与控制台报错为 0；看图修掉头部重复、忙态不点名、提示条配色三处。
  - 测试：当时 **40 项全过**（现为 51，见下）。细节见 `docs/M2-分片与状态面板.md`。
- **M2 收尾：完成（2026-12-01）**
  - 租约续期接入 `syncOnce`：默认 TTL/3 心跳续租，提交前 `quiet()` 暂停（避开同一文件 baseSha 冲突），心跳察觉被顶掉即抛 `LEASE_LOST` 不写。
  - peerId 持久化：`src/deviceId.js` `getOrCreatePeerId()`（localStorage、脏值重生成、storage 不可用降级并标 `persisted:false`）。
  - 原子性探针 + 合并写：`tools/gist-atomic-probe.mjs` 实测「一次 PATCH 写多文件只产生 1 个 revision」「4 类校验失败零副作用」→ `createGistBackend` 声明 `atomicMultiWrite: true`，`snapshotStore` 把分片 + manifest + 租约合并成一次写，分片同步 **7 → 6 次请求**；不支持该能力的后端仍走两段式。
  - 测试：**53 项全过**（新增续租 5、设备 id 6、合并写 2）。
- **M3 演示应用：主体完成（2026-12-01）**
  - 同步调试台 PWA（`app/`）：清单 CRUD、`<sync-status>` 面板、后端切换（localStorage「云」/ 真 Gist）、日志、清空本地云；manifest + sw.js + 512 PNG 图标。
  - 三条通道各司其职：BroadcastChannel（同设备标签页零往返）、localStorage 后端（完整引擎）、Gist（真实网络）。
  - 双标签验收（`npm run shot:console`，真操作 + 截图 + 断言）：peerId 不同、双向收敛 3 条、同步后刷新可恢复、console 0 报错。
  - 看图修 4 处；顺手修 2 个真 bug：`LoroMap.get()` 返回值快照不能 `.set()`（编辑会抛 `cur.set is not a function`）、Gist 并发写 409 / secondary 限流 403 需要退避（新增 `GIST_CONFLICT` / `RATE_LIMITED` 错误码 + 指数退避）。
  - 迁移指南 `docs/M3-迁移指南.md`；门禁 G5/G6 补测试（`test/compat.test.mjs`、`test/offline.test.mjs`）；测试累计 **63 项全过**。
  - 未完成：浏览器 + 真 Gist 的**并发双设备**跑绿（409/403 限流窗口未过，见 `docs/M3-调试台与迁移.md` §4/§7）。
- **M3 收尾（真离线可用）：完成（2026-12-02）**
  - 根因找到：`loro-crdt` 的 `browser/` 构建用**同步 XHR** 取 wasm，Service Worker 拦不到同步请求 → 断网时页面开、应用起不来（`pageerror` 报 XHR send 失败、`__app` undefined）。改用 `loro-crdt/web/`（fetch + `instantiateStreaming`）vendor 到 `app/vendor/loro-web/`。
  - 本地快照持久化（`local-sync:doc`，base64）：刷新/断网重开先恢复再同步，顺手解决「刷新后文档变空 + 同 peerId 撞 op id」；新增「重置本地文档」逃生口。
  - SW v4：`ignoreSearch`、逐条 `cache.add` + `allSettled`（`addAll` 一 404 全回滚）、wasm 不进预缓存改后台补。
  - 验收：`npm run shot:console` 新增「断网仍能打开」「回网自动补同步（4 条都在、`synced`）」「队长唯一」三项断言，全绿、`errors: []`；新截图 `docs/img/console-offline.png`。
  - 真 Gist 双设备终于跑绿（限流窗口过去后）：A 同步 499 字节 → B 首次拉取拿到两条（含 emoji）→ B 加一条推上去 → A 回来看到三条，gist 上 `README.md`/`lease.json`/`sync.loro.b64`、11 个 revision、0 报错；截图 `console-gist-{a,b,a-after}.png` 入库。
  - 看图抓到「断言对、界面错」：测试钩子 `rawSync()` 直接调 `syncOnce()` 绕过了 `render()`，清单显示 2 条而断言返回 3 条；钩子改为与真实点按钮同路径（持久化 + 刷面板 + 重渲染）。
  - token 输入框改 `type=password`（截图/旁人不再看到明文），SW 升 v5。
- **M3 收尾二（把并发错误变成确定性测试）：完成（2026-12-02）**
  - 重试策略从 `app.js` 抽成 `src/retry.js`（`shouldRetry` / `nextDelayMs` / `createRetryLoop`），app 改为调它，行为不变。
  - `createFakeBackend` 加 `failNextWrites({ code, times, retryAfterMs })`：不用真网络就能复现 409（并发写冲突）与 403（secondary 限流 + Retry-After）。
  - 新增 `test/retry.test.mjs` **9 项**：可重试集合、退避曲线与封顶、听 `Retry-After`、两次 409 后成功、打满次数不假成功、422 不重试、等别人释放租约、端到端 409 后不丢本地改动且租约已释放、端到端 403 按 12s 等。全量 **72 项全过**。
  - 门禁对照 G9 补上这套测试；SW 升 v6（`.retry.js` 进 SHELL）。
- **M3 收尾三（PWA 缓存收敛）：完成（2026-12-02）**
  - 去掉 stale-while-revalidate：断网重载不再留一串 `ERR_ABORTED`、4.2MB wasm 也不再每次打开都重下；更新机制改为「改逻辑换 `VERSION`，`activate` 整份换新」，SW v7。
  - 离线探针改成「真写一条再读回」验证可用（`离线可写（wasm 真跑起来）: {"ok":true,"items":[...]}`），并把 wasm 的 `ERR_ABORTED` 标为已知无害。
  - `npm run probe:sw`（SHELL 30 条逐条可达）、`npm run probe:offline`、`npm run shot:console` 三项全绿。
- **M3 收尾四（长方案一轮：G8 / 分片 / 可观测性 / Yjs / 迁移数字）：完成（2026-12-02）**
  - **G8 浏览器侧**：fixture 造 2.4MB 被截断的快照（第一版用重复字符压缩到 8.4KB 没到截断线，换随机字符才对），浏览器只读验通——`rawCalls: 1`、900,012 字符尾标记对得上。途中查出真原因不是 CORS（`ACAO:*`），是本机到该 CDN 的 **HTTP/2 大响应会挂**（`curl` 0.98s vs Edge 默认超时，`--disable-http2` 下 1.09s）。结论落成「能分片就别赌 raw」。
  - **浏览器分片**：`?chunk=20000` → 9 个 part + manifest、4 revision，设备 A `chunked`、设备 B 独立上下文读回 60,013 字符（尾标记校验），0 报错；截图 `console-gist-chunked.png`。超长文本列表截断显示，不再撑破布局。
  - **可观测性**：面板新增「退避」一栏；限流失败提示变成「已退避 3 次、共等 14 秒」；无错误但让过也照实说。视图模型单测 7 → 10 项。
  - **Yjs 轻量路径**：`src/doc/yjs.js` + `test/adapter-contract.test.mjs`（Loro/Yjs 各 4 项 + 体积对比 1 项）；当时的体积数字（500 条 **Loro 14,337 B vs Yjs 23,786 B**）后来证明只对低熵语料成立，见收尾八的更正。
  - **迁移数字**：`demo/migration-samples/` 两份同功能实现，`tools/count-migration.mjs` 可复算：**63 行 → 21 行（少 42 行，−67%）**，并写明「省的是应用侧、库本身 1421 行」与「旧写法会丢数据」两个边界。
  - 测试 **72 → 84 项全过**；新增 4 个验收脚本（`shot-console-big` / `shot-console-chunk` / `probe-raw-bisect` / `probe-raw-proxy`）。
- **M3 收尾五（Yjs 引擎在浏览器里真跑通）：完成（2026-12-02）**
  - 调试台支持 `?engine=yjs`（标题栏「引擎 yjs」可点切换，选择记在 `local-sync:engine`）；`app.js` 用动态 import 选引擎，**yjs 模式下 4.2MB wasm 一次都不请求**（脚本统计 `wasmRequests: 0`）。**（收尾十：默认已改成 yjs，改成 `?engine=loro` 才加载 Loro。）**
  - 引擎还决定本地快照 key 与本地「云」前缀（`src/engineSelect.js`，纯函数 + 4 项单测）——两家字节不兼容，换引擎等于换一套独立数据。
  - Yjs 的 ESM 带裸模块名，`tools/vendor-yjs.mjs` 改写成相对路径 + 按 import 闭包只复制 35 个 lib0 模块（**448 KB**）。踩了两坑：lib0 内部的 `'lib0/webcrypto'` 一开始没改；SW 预缓存清单漏了后加的 `webcrypto.js`（在线正常、断网 404）。
  - 新增两条防回归单测：vendor 与 `node_modules` 一致性（`--check`）、`sw.js` 清单覆盖 vendor 下所有文件。
  - 验收 `npm run shot:console:yjs`：双标签收敛、队长唯一、同步 199 B、刷新恢复、**断网重开能开也能写**、0 报错；截图 `console-yjs.png` / `console-yjs-offline.png`。
  - 顺手删掉 SW 里「activate 后台补 4.2MB wasm」——页面打开时 Loro 的 `init()` 已经取过并进缓存，那段是纯重复下载，对 yjs 用户更是浪费。测试 **84 → 90 项全过**；`shot:console`（Loro 路径）、`probe:sw`（66 条全可达）同步回归绿。
- **M3 收尾六（发布面：装进干净项目能跑）：完成（2026-12-02）**
  - 首次做「脱离本仓库」的验证：`npm run smoke:pack` = `npm pack` → 临时目录 `npm i` 那个 tarball → 只 `import 'local-sync'` 跑两种引擎的文件后端往返。**第一次跑就红了**：`A.doc.commit is not a function` —— `LoroAdapter` 有 `doc.commit()`，`YjsAdapter` 的 `doc` 是 `Y.Doc` 没有，README 的「换引擎」写法在第二家上必炸。修法是两个适配器都提供 `commit()`（Loro 真提交 / Yjs 空实现）。
  - 补发布面：`src/index.js`（29 个导出，只放「调用方真的要用的」，`sha256Hex` 这类内部件不外泄）、`package.json` 的 `exports` 映射（12 个子路径）、`files` 白名单（只有 `src` + `README.md`）。tarball 从 4.8 MB / 154 文件降到 **31 KB / 21 文件**。
  - 新增 `test/public-surface.test.mjs` 3 项（导出齐全且不泄内部件、exports 每个目标真实存在且根入口能 import、files 白名单不含 app/docs/tools/test/demo）。测试 **90 → 93 项全过**。
  - 小坑：Windows 上动态 `import()` 不认裸绝对路径，必须 `pathToFileURL`；`spawnSync` 走 `shell` 时路径带空格（本仓库就在 `git sample` 下）要把参数自己加引号，否则 `tar` 把路径按空格截断。
- **M3 收尾八（更正体积结论：结论取决于语料重复度）：完成（2026-12-02）**
  - 起因：我一直在用**低熵语料**（`第 i 条`、重复中英混排）量快照体积，把「Loro 约 0.4–0.6 倍」当成通用结论写进 README。和 P1 造大文件时 `'x'.repeat(76万)` 被压成 6.3KB 是同一个错。
  - 新增 `npm run measure:engine`（`tools/measure-engine-size.mjs`）：三档语料（高熵随机 / 词汇重复的自然语言 / 模板化）× 四档条数 × 三档长度，确定性种子可复现，输出全表 + 最小二乘系数。
  - 实测（500 条 × 每条 60 字符）：高熵 **Loro 73,118 / Yjs 44,832（0.61）**、自然语言 **83,858 / 86,053（1.03）**、模板 **15,012 / 62,832（4.19）**。即：真实笔记类内容两家基本持平，而 Yjs 还省掉 4.2MB wasm——**之前「用体积换 wasm」的说法站不住**。
  - 选型规则改成按场景：自然语言/高熵 → Yjs；模板化数据、需要版本向量与回滚 → Loro；拿不准就量自己的语料（改 tool 顶部两行）。
  - 固化：`test/adapter-contract.test.mjs` 的体积对比改成「低熵 + 高熵两条语料」同时输出（低熵 Loro 15,395 / Yjs 37,286；高熵 73,656 / 48,396），谁更小可以随语料翻转但两家都必须产出非空快照；新增 `docs/引擎体积实测-2026-12-02.md`；README §4.5、M0 §1/§6、本文件旧断言全部改口径。测试仍 93 项全过。
- **M3 收尾九（别人装得进：从零克隆 + CI 双系统）：完成（2026-12-02）**
  - 先做了一件此前一直没做的事：**从远端零状态克隆**（`gh repo clone` 到临时目录，162 个文件、无 `node_modules`）→ `npm install`（6 个包 / 5 秒）→ `npm test`（93/93）→ `npm run smoke:pack`（6 步全绿）。此前只验过「本仓 pack 出来的 tarball」，没验过「别人 clone 下来能不能跑」，这次补上。
  - 另一个空项目里验了本地路径安装（`npm i /path/to/local-sync` → 只 `import 'local-sync'` → loro/yjs 各跑一次文件后端往返，均 `synced`）。
  - 新增 `.github/workflows/ci.yml`：`test` job 在 **ubuntu + windows** 各跑一遍 `npm test`（Windows 那组专门兜本仓踩过的 `pathToFileURL`、`spawnSync` 引号这类坑），`pack` job 跑 `smoke:pack` + `measure:engine`（体积表只进日志、不做门禁——倍率随语料变，卡阈值等于把错误结论写死）。首次运行 3 个 job 全绿：ubuntu 17s / windows 42s / pack 12s。首跑带出 `actions/checkout@v4` 的 Node 20 弃用注解，升级到 v5 后消失。
  - `smoke:pack` 里原来那步「200 条快照体积 6,362 vs 17,814（2.8×）」是低熵语料，印在冒烟输出里等于继续传播错结论；改成「两种引擎都快照可写可读（各 202 条），体积仅记录」，并断言条数。
- **M3 收尾十（默认引擎换成 Yjs，且换默认不弄丢老用户的文档）：完成（2026-12-02）**
  - 依据是收尾八的数据：笔记类语料两家体积持平（1.02–1.07），而 Yjs 省掉 4.2MB wasm。于是把默认从 Loro 改成 Yjs——**但换默认本身是个有破坏性的动作**：老用户浏览器里躺着 `local-sync:doc`（Loro 快照），新默认一上就不再读它，界面空掉、像是「笔记没了」（数据其实没丢，只是换了一套空间）。
  - 解析逻辑抽成纯函数 `resolveEngineName`（`src/engineSelect.js`，四档顺序）：`?engine=` → 上次点过的选择（`local-sync:engine`） → **本地已有 Loro 快照就用 Loro** → 默认 Yjs。同时导出 `DEFAULT_ENGINE` 与 `LEGACY_LORO_DOC_KEY`（后者就是 `local-sync:doc`，名字写死提醒后来者别改），`normalizeEngineName` 的回落目标从 Loro 改成默认值（显式传 `fallback` 可保住旧行为）。
  - 新增浏览器探针 `npm run probe:engine`（`tools/probe-default-engine.mjs`）：四个场景各开一个全新上下文，断言 `window.__app.engine`——① 无参数 → yjs ② `?engine=loro` → loro ③ 塞一份**真实的旧 Loro 快照**进 `local-sync:doc` → loro 且那 1 条被 `restoreDoc()` 恢复出来 ④ 有旧快照但点过「yjs」 → yjs。四场景全过、零报错。
  - `shot:console:yjs` 改成走**默认路径**（不再显式带 `?engine=yjs`），并把结论做成硬判据（默认是 yjs / 零 wasm 请求 / 无报错 / 断网能开能写 / 刷新不丢条数，任一不满足即非 0 退出），不再只打一份报告。其余四个跑 Loro 路径的验收脚本（`shot:console` / `-big` / `-chunk` / `-gist`）全部显式钉上 `?engine=loro`，否则换默认后它们会静默变成在测 Yjs。
  - 截图重跑：`console-yjs.png`（标题栏「引擎 yjs」、日志「Yjs（纯 JS，无 wasm）」）、`console-tab1.png`（「引擎 loro」，新文案「Loro（wasm 4.2 MB，模板化数据更小）」）。测试 93 → **96 项全过**（引擎解析 4 条新用例）。
- **M3 收尾十一（离线期间的待推队列：攒得住、按序推、失败能续）：完成（2026-12-02）**
  - 之前的「回网补一次」全是隐式的：每次编辑都触发同步（离线时每回都要把 6 轮退避打完），面板看不出「还有几条没推」，推送失败也只能等下一次人为触发。现在改成显式队列 `src/outbox.js`（`createOutbox`，已导出，子路径 `local-sync/outbox`）：`add` / `list` / `peek` / `ack(n)` / `clear` / `span`，按引擎分 key（`local-sync:outbox:<engine>`），坏 JSON 与 storage 写失败都自愈（降级为内存队列）。单测 6 项。
  - 调试台改成 `drain()`：断网时一次请求都不发、只把「离线 N 条已排队」写进日志；有网时一次 `syncOnce` 的快照已含全部本地状态，成功就 ack 整批（**不逐条推**——逐条等于把同一份快照重复 PATCH，白烧 secondary 限流配额）；`busy`/`error` 一律不 ack，队列留着按 5→10→20→40→60s 退避自己再排一轮。手动「同步一次」与 8 秒轮询走 `forceDrain()`（队列空也要跑，否则拉不到远端新改动）。
  - 可观测：`sync.status.pending` / `pendingSince`，面板多一列「待推」，队列非空时给一句「N 条改动在队列里等推送」；报错时错误优先，不被这句盖掉（拿掉视图里 hint 的覆盖顺序）。
  - 验收 `npm run shot:console:queue`（`tools/shot-console-offline-queue.mjs`，硬判据非 0 退出）：断网写 3 条 → `pending: 3`、队列 kind 是三条「加了一条」、`last.at` 与开局一致（证明一次同步都没发起）、面板显示「待推 3 条」；回网 → 自动补齐、`pending: 0`、日志「回网补齐：3 条待推改动已按序推上去」、本地「云」2 key / 583 B；刷新后队列仍 0、3 条都在。截图 `console-offline-queue.png`、`console-offline-queue-after.png`。
  - 踩坑与防回归：新增 `src/outbox.js` 忘了加进 `sw.js` 的 SHELL，**在线正常、断网整个应用起不来**（`window.__app` 直接不存在，`shot:console:yjs` 的断网步骤当场变红）。新增 `test/sw-shell.test.mjs`：从 `app/app.js` 顺着相对 import 走完整张图，逐个对 SHELL，漏一个就红；SW 版本升 v10（SHELL 67 条，`probe:sw` 全可达）。测试 96 → **106 项全过**。
- **M3 收尾十二（本地配额满了必须喊出来）：完成（2026-12-02）**
  - 起因：`persistDoc()` 原来把 `QuotaExceededError` 整个吞掉，注释写「存不下就算了，不影响内存里的文档」。这在离线优先的应用里是错的——改动只在内存里，一刷新就没了，而界面还显示一切正常。
  - 改法：写失败记 `sync.status.localPersist = 'failed'` + `localPersistBytes`，日志只写一次（不刷屏），面板红字「本地快照写不进 localStorage（约 N KB）：刷新可能丢未同步的改动，先让它同步成功」；写成功后清回 `ok` 并补「本地快照又能存下了」。视图优先级：同步错误 > 配额警告 > 「N 条等推送」。
  - 验收 `npm run shot:console:quota`（硬判据）：填满 localStorage（51 条 × 100KB = 5,222,400 字符后抛 `QuotaExceededError`）→ 加 1.2MB 随机记录（Yjs 不压缩，快照 base64 后 1,600,076 字符）→ 写入失败、`localPersist: failed`、面板红字出现、待推 1 条仍在；清空间 + 重新持久化 → `ok`、日志「又能存下了」、1.2MB 文档落盘。截图 `console-quota.png` / `console-quota-after.png`。
  - 断言本身的坑：面板是 shadow DOM，`document.body.innerText` 读不到 `.hint`，第一版 `panelWarns` 假阴性；改成从 `shadowRoot` 取，同时把收尾十一那个面板断言也一并修正。
  - 口径备注：Chromium 系 `localStorage` 上限约 5MB（按字符），iOS Safari 更紧且私密模式直接抛——所以这条警告在真机比桌面更常触发；真机仍没测，只是把「失败必须可见」钉住了。测试 106 → **108 项全过**（视图新增配额用例 + 提示条红/黄分级）。顺带把提示条配色分开了：以前只要是提示就染红，连「3 条在队列里等推送」也红得像故障；现在只有同步错误与配额写失败是红，排队/让路是黄。
- **M3 收尾十三（公开前自检：别把自己的账号和死人路径一起公开）：完成（2026-12-02）**
  - 起因：这仓库的验证大量依赖本机（截图、`gh` 登录态、私有参考目录），写下来必然把「只对本机成立」的东西留在文档里。首跑扫描器就抓到 **9 处**：4 处指向工作区私有参考目录的死链（README §5、STATUS、M0、`tools/gist/README.md`）、1 处私有 gist id 明文（M2）、3 个探针脚本里写死本机家目录绝对路径（`C:\Users\…` 开头那种）——公开后别人 clone 下来直接跑不了。
  - 改法：新增 `tools/scan-public.mjs`（`npm run scan:public`）——只扫 `git ls-files` 的文本文件，四条规则（真实 token / 32 位 gist id / 家目录绝对路径 / 私有参考目录死链），每条都带 `why` 与 `fix` 一起打印，命中即非 0 退出；`tools/scan-public.mjs` 与测试文件自身放行（它们必须写样本）。修法不是加豁免，是把内容换掉：README §5 改成只列 `docs/` 里的文档、gist id 脱敏成 `b9c2…727a`、三个 `.ps1` 探针改成 `$PSScriptRoot` 相对路径并把产物落在已 gitignore 的 `.probe-m0/`。
  - 顺带补齐「可公开」的另外两件硬要求：`LICENSE`（MIT，此前仓库没有许可，别人法律上不能用）+ `package.json` 加 `license: MIT`（`files` 白名单不用动：npm 会把根目录 `LICENSE` 自动打进包，实测 22→23 个文件）。
  - 门禁化：`npm run scan:public` 进 CI 两个系统的 `test` job（跑在 `npm test` 之前），`test/scan-public.test.mjs` 3 项（能抓到四类样本 / 占位符与 40 位 sha 不误报 / 仓库当前 0 处），测试 108 → **111 项全过**。
  - 顺带纠掉 README §2 里还写着的「93 项单测」（已漂了三轮），改成 111 并补一句许可。
- **M3 收尾十四（把「Git 仓库」后端真做出来：写侧拿到 CAS）：完成（2026-12-02）**
  - 起因是两件事撞在一起：README 从第一天就写「Gist / Git 仓库 / 本地文件」，但仓库里只有 Gist、文件、内存三个后端，**「仓库」一直是空话**；同时 Gist 写侧无 CAS（`If-Match` 实测 400），双写只能靠租约 + 读回，残余窗口写在 M1 文档里「客观存在」。
  - 新增 `src/backends/repo.js`（`createRepoBackend`，GitHub Contents API）：`read` / `write` / `writeMany`（顺序写）/ `remove` / `list`，带 `basePath` 子目录、`fetchImpl`/`apiBase` 可注入；导出 `local-sync/backends/repo` 与包根符号。
  - 关键语义**不是读文档定的**，是 `npm run probe:repo` 在真实临时仓库上跑出来的：文件已存在却不带 `sha` → **422 `VERSION_CONFLICT`**；带过期 `sha` → **409 `VERSION_CONFLICT`**；冲突后远端仍是对方那版（`probe-v2` 没被覆盖）；两台设备经真 `createSync` 双向收敛、`state()` 一致。也就是说这个后端把「双方都以为持有」从协议层挤掉了，不再靠事后读回发现。
  - 代价如实记：一次同步 **9 个请求**（6 GET + 3 PUT，含租约读写与读回；累计两轮 18）——收尾十七已实测降到 6（两轮 11），见下；每文件一个 commit → `atomicMultiWrite: false`，快照层自动走「分片逐个写、manifest 最后写当提交点」；Contents API 单文件硬顶 1MB，后端在 700k 字符处先报 `REPO_CHUNK_TOO_BIG`，不让 GitHub 静默失败。
  - 两个必要的实现细节：分片名带内容指纹，同一内容重写时文件已存在、不带 sha 会被判 422 → 读回比对一致就按幂等成功（否则 manifest 之前那次写会假冲突）；删除先 GET 拿当前 sha 再带 sha DELETE，不会无条件抹掉别人的版本。
  - 验收：`test/repoBackend.test.mjs` 8 项（假 Contents API 验 409/422/幂等/删除/超大拦截 + 真 `createSync` 两设备收敛 + 分片提交点顺序），测试 111 → **120 项全过**；真仓库探针 `probe:repo` 的 `verdict.ok = true` 且临时仓库已删。文档新增 `docs/Git仓库后端-2026-12-02.md`，README 加 §4.7（含取舍表：Gist 省请求、仓库给 CAS），门禁 G9 改口径。
- **M3 收尾十五（仓库后端补写后校验：用 git blob sha 当凭据，零额外请求）：完成（2026-12-02）**
  - 缺口：Gist 后端的「写后读回」是靠 PATCH 响应回显做的，仓库后端当时只看了 HTTP 200 和返回的 `content.sha`——等于「服务器说写好了就算写好」。G3 门禁在它身上是空的。
  - 改法：Contents API 回的 `content.sha` 是 **git blob 的 SHA-1**（`sha1("blob <字节数>\0" + 内容)`）。后端导出 `gitBlobSha()`（WebCrypto 算，不引依赖），每次写入后用本地内容算一遍比对，不一致抛 `READBACK_MISMATCH` 并带 `expected` / `actual`。**不额外发 GET**，所以当时请求数仍是 9（收尾十七后整体是 6）。
  - 两道裁判：单测里拿真 `git hash-object --stdin` 当 oracle（含中文与 emoji、5000 字符长文三种样本）；假服务端故意回一个错 sha 时断言抛错。真仓库探针也加了这一条：首次写入返回 `dd7d2cd3c20587a62aed0d8ac8d45e29739a7935`，与本地算的一致（`blobShaMatches: true`）。
  - 一个诚实的行为细节：校验失败时远端其实**已经写进去了**（只是报的指纹不对），所以重试要先读当前 sha 再写——这条也进了单测，避免把「校验失败」误当成「数据没了」。
  - 测试 120 → **122 项全过**；`probe:repo` 的 `verdict.ok = true`（含 `blobShaMatches`）且临时仓库已删；门禁 G3 补上仓库后端这一路。
- **M3 收尾十六（后端能力位 + 面板写明有无 CAS + 选后端的判据）：完成（2026-12-02）**
  - 决策：**默认不按写者数量自动切后端**。理由三条都是结构性的——库看不见真实写者数（只能从租约冲突事后推断）；换后端等于换数据落点，没有通用迁移路径，抖动一次就是「东西不见了」；「写者多」也不等于「必须 CAS」（多设备低频时租约 + 读回够用）。这与之前撤掉「按体积自动选引擎」是同一个判断：不可验证的启发式不放进默认行为。
  - 落地三件（都不改默认行为）：① 后端对象加 `hasCas` 能力位（gist/file/localStorage `false`，repo/memory `true`；fake 跟着 `honorBaseSha`），`createSync().status` 带出 `backend` 与 `hasCas`；② 面板把能力位写成一句人话「后端 浏览器本地存储 · 租约（无 CAS）」/「后端 Git 仓库 · CAS 写前校验」，未知后端显示「—」不编名字；③ README §4.8 放固定判据表（单设备/低频 → Gist；多设备同时写、不能丢更新 → 仓库；已有私有仓库 → 仓库；单机演示 → 文件）。
  - 验收 `npm run shot:console:backend`：真渲染后进 shadow DOM 读 `.meta [data-key="backend"]`，断言含「浏览器本地存储」「无 CAS」「租约」，`verdict.ok = true`，截图 `docs/img/console-backend-cas.png`（默认后端那行确实在面板上，不是只在文档里）。
  - 测试 122 → **124 项全过**（视图能力位 1 项、仓库 `hasCas` 1 项）；`scan:public` 0 处。顺带修掉 M3 §7 里一条过时的「离线队列没做」——收尾十一已完成，之前忘划掉。
  - 口径备注：`file` / `localStorage` 标 `false` 不是保守起见，而是它们「先校验 baseSha 再写」属于 check-then-write，两个进程/两个标签页仍可能同时通过；`memory` 标 `true` 是因为单文件检查与写在同一同步段完成。
- **M3 收尾二十八（阶段性收尾：打 v0.1.0）：完成（2026-12-03）**
  - 判定：功能面不缺（协议、三种后端、双引擎、136 项门禁、长跑证据、两个示例、中英 README、在线调试台都已落地且可复验），缺的只是「阶段边界」标记与两处会误导人的过期内容。
  - 版本 0.0.1 → **0.1.0**（`package.json` + `package-lock`）。0.0.1 是「内核能跑」，0.1.0 是「别人拿去能跑起来」：差别就是 soak 的可靠性证据、两个零 token 示例、英文入口。CHANGELOG 补 `[0.1.0]` 段。
  - `docs/下一阶段-长方案.md` 顶部加归档说明：P1–P5 全部完成、基线从 72 项变 136 项，保留原文只作决策记录，不再按它排期。
  - 收尾体检：本地与远端 `e3da7f6` 一致、工作区干净；`npm test` 136/0、`types:check` 0 error、`scan:public` 229 文件 0 处、`smoke:pack` 7 步 ok；工作区 `check_conventions.py` 74 PASS / 3 FAIL（3 个 FAIL 全在别的主题：GitHub主页、原作星系、生成艺术，本主题 0 FAIL）。
  - 明确没做：iOS 真机配额/驱逐（用户暂停，文档照实标「未验证」）、仓库后端长跑、带 token 的示例、发布 npm、WS 传输层。
  - 未解决的外部项：`github.com:443` 间歇不可达，收尾期间用 Contents API 重放提交，网络恢复后 `git fetch + reset --hard` 已把本地 ref 对齐（tree 始终为 `a78f642`）。
- **M3 收尾二十七（示例工程 + 英文 README）：完成（2026-12-03）**
  - 缺口：README 有三行接入，但没有一个「照抄就能跑」的工程；仓库也没英文入口，非中文读者只能看代码。
  - `examples/node-cli/`：清单 CLI（文件后端、零 token），`add / list / done / sync`；每次运行新进程 → 先拉、改本地、再推。`test/examples.test.mjs` 真起三个子进程验证跨进程持久化，全量 135 → **136 项**。
  - `examples/browser/`：单页最小示例，`localStorage` 当云；HTML 里一个 import map 把 `yjs` 指向 `app/vendor/yjs/yjs.mjs`，于是 `src/doc/yjs.js` 的裸导入在浏览器里也能解析——不用打包。验收 `npm run shot:example`：Edge 真跑「加两条 → synced → 刷新后拉回 2 条」，`pageErrors: []`，`ok: true`；截图 `docs/img/example-browser.png` 与 `-after-reload.png`，均看图核对。
  - 首次跑抓到一个 404 控制台报错（缺 favicon），加 `data:` 空图标后 0 报错——示例也不该容忍噪声。
  - `README.en.md`：英文简版（安装三条路、三行用法、后端判据表、soak 数字、示例与安全/许可），中文 README 标为 canonical，两页互链。
  - `package.json` 加 `example:node` / `shot:example`。
  - CI 上抓到一个只在 Node 24 + Windows 出现的挂起：soak 收摊只 `child.kill()` 不等 `exit`，父进程带着未关闭的 ChildProcess/管道句柄，`node --test` 跑完测试后不退出（job 挂了 20 分钟仍 in_progress）。改成 kill 后等 `exit`（5 秒兜底）并销毁 stdout/stderr，取消旧 run 重跑，7 job 全绿。
- **M3 收尾二十六（多写者长跑 soak）：完成（2026-12-03）**
  - 缺口：并发证据全是秒级的（单次 409、40/80ms 退避、租约抢一次），能证明「逻辑上不丢」，证明不了「连续跑一刻钟、断网反复来了又走、快照涨到 285 KB 进分片」之后还不丢。
  - 做法 `tools/soak.mjs`：3 个**独立进程**写者共享一个文件后端目录，各写唯一条目（`w<i>-<序号>`）；后端包一层注入 2–11ms 延迟与 4–9 秒断网窗口（抛 `NETWORK_DOWN`）。刻意不用 Gist/仓库后端——一刻钟几百次 PUT 只会撞限流，测到的是 GitHub 的限流器。收尾走「stop → 等手上同步结束 → settle 到总数」协议，再起新设备只读核对。
  - 15 分钟基线（seed 20261203）：**5082 条唯一写入、79 次注入断网，三方条目集逐键相同，新设备读全 5082 条**；同步结果 45.6% 成功 / 28.7% 忙 / 25.8% 失败（失败几乎全是注入断网，改动留本地下一轮补）；失败细分 `NETWORK_DOWN 1177`、`VERSION_CONFLICT 108`、`READBACK_MISMATCH 18`、`EPERM 7`。快照 285 KB，后半段自动进 `chunked`。
  - 当晚再跑 30 分钟（seed 20261204）：**9993 条、167 次断网、快照 566 KB，同样三方一致、新设备读全 9993 条**；成功 42.1% / 忙 30.3% / 失败 27.6%，比例与 15 分钟那轮基本一致。条目数近似线性增长，没出现「跑久了才开始丢」。
  - 三个坑（都修在脚本里）：① 写者原先 `sleep(90s)` 后自己 `exit(0)`，父进程到点只看到 `ERR_IPC_CHANNEL_CLOSED`——现在常驻等指令 + `disconnect` 兜底；② stop 与 in-flight 同步相撞时 `syncOnce` 一直回 `skipped`，收敛循环 45 秒空转 2100 万轮——现在 stop 先等循环真结束；③ 文件后端临时名带 pid，同进程多实例抢同一临时文件出 `EPERM`——这条决定了必须一写者一进程。
  - 门禁：`test/soak-smoke.test.mjs`（12 秒版）进 `npm test`，全量 134 → **135 项**；夜间 `.github/workflows/soak.yml`（每天 03:17 UTC，10 分钟，可手动传 `seconds`）。手动派发一次在 ubuntu-latest / Node 22 上跑绿（run `47026149112`）：3771 条、三方一致、新设备读全、`single` 模式、`ok: true`。
  - 边界：只测文件后端与 Windows 本机；故障是注入的，不含 DNS/代理/TLS/半包；三进程同机，无网络分区，租约 30 秒过期路径未被逼到；不是性能基准。
- **M3 收尾二十五（依赖升级收口）：完成（2026-12-03）**
  - dependabot 一次开了 4 个 PR（checkout 5→7、upload-pages-artifact 3→5、deploy-pages 4→5、typescript 5.6.3→7.0.2）。actions 三个属小风险，TS 7 是原生重写，不能「PR 绿了就算」——它的 check 当时根本没跑起来（`gh pr checks` 为空），所以先本地验。
  - TS 7 本地验证：`npm ci` 后 `tsc --version` = 7.0.2；`types:check` 0 error（`strict` + `NodeNext` 编译 `tools/types-smoke.ts`）；`npm test` 134/134；`smoke:pack` 7 步绿（发布面第 ⑥ 步就是用 TS 7 在临时项目里编译 `import 'local-sync'`）。全绿后才合。
  - 合并方式：`gh pr merge --merge --delete-branch` 逐个收（保留 dependabot 原提交），远端 `bcdc1f4 → 8d169f9`（四个 merge commit：`422d6ee` / `891e947` / `c640a08` / `8d169f9`）。
  - 结果：CI 7 job 全绿（`checkout@7` 在 ubuntu + windows 都真跑了），`pack` 绿；Pages 用 `upload-pages-artifact@5` + `deploy-pages@5` 重新发布成功；本地 `shot:pages` 复验 `verdict.ok=true`（SW 接管、同步 synced、断网重载能起、0 pageErrors）。
  - 中间三个 merge 触发的 pages 运行被 `concurrency: pages` 取消（`completed/cancelled`），属预期；最终 `8d169f9` 的 pages 成功。
  - 文档：CHANGELOG 加「维护（2026-12-03）」段；重跑截图与仓库里的已提交版仅 peerId/时间不同，已 `git checkout -- docs/img` 还原，避免无意义二进制噪声。- **M3 收尾二十四（把「公开项目该有的」补齐：Pages 在线调试台 / CI 20-22-24 / 社区文件）：完成（2026-12-03）**
  - 之前「完备度审计」剩的四项缺口，能做的三项这轮全落地；iOS 真机配额仍然只能标「未验」。
  - **在线调试台**：`POST /repos/{owner}/{repo}/pages` 设 `build_type=workflow`，新增 `.github/workflows/pages.yml`——只组装 `app/` + `src/`（兄弟目录，`app.js` 的 `../src/...` 才成立）+ `pages/index.html` 根跳转，不用 branch 直发整仓（否则 `docs/`、`tools/`、`test/` 会出现在站点根）。站点 <https://xyykmkefke.github.io/local-sync/app/> 首次部署成功。
  - **线上验收**（`npm run shot:pages`，本机 Edge）：`window.__app` 存在、引擎标签 `引擎 yjs`、`navigator.serviceWorker.controller` 非空、`add + syncOnce → synced` 且面板 `.card` 含「已同步」、断网 `reload()` 后仍能起来、`pageErrors` 为空 → `verdict.ok=true`；截图 `docs/img/pages-demo.png`（在线同步后，快照 64 B、日志「sync: synced（有改动）」）与 `docs/img/pages-demo-offline.png`（头部「离线」、条目仍在、日志「改动照常写本地并进队列」），两张都看图核对过。
  - 坑：① 面板断言取 `shadowRoot.textContent` 会把 `<style>` 的 CSS 一起吐出来（误以为文案都在）；改取 `.card` 的 `innerText`。② 首次打开时 SW 还在 `activating`（缓存已写 64 条），此时 `controller` 为 null，立刻断网重载直接 `ERR_INTERNET_DISCONNECTED`；必须先 `await navigator.serviceWorker.ready` 再等 `controller`。
  - **CI 矩阵**：`node: [22]` → `[20, 22, 24]`（README 写 ≥20，就得真在 20 上跑过）。首个含新矩阵的运行 7 个 job 全绿：`test (ubuntu/windows × 20/22/24)` 6 个 + `pack`。
  - **社区文件**：`CHANGELOG.md`（0.0.1 首版，按内核/后端/引擎/发布面/演示分组）、`CONTRIBUTING.md`（环境、四道命令、界面必须截图验收、后端不得谎报 `hasCas`、请求数是公开承诺）、`SECURITY.md`（token 只在调用方与浏览器、私密报告入口、范围与已知边界）、`CODE_OF_CONDUCT.md`（Contributor Covenant 2.1）、`.github/PULL_REQUEST_TEMPLATE.md`、issue 表单（bug / feature，均写明「不要贴 token」，config 关掉空白 issue 并指向私密报告）、`.github/dependabot.yml`（npm + actions 每周，分组）。YAML 用 PyYAML 逐份 `safe_load` 验过。
  - README：加 pages / license / node 徽章、在线调试台入口与两张验收截图、`CHANGELOG` / `CONTRIBUTING` / `SECURITY` 链接；§4.4 补线上版与 `shot:pages`。文档 `docs/Pages-在线调试台-2026-12-03.md` 记发布结构、验收四条、三个坑与边界。
  - 提交 `ff2a1fd`（已 push），CI 与 pages 均绿；`scan:public` 201 个已跟踪文件 0 处可疑；测试仍 134 项。
  - 边界：站点只有 `app/` + `src/`，演示数据只进访客自己的浏览器；离线靠 SW 缓存（`ls-console-v11`），清缓存即失效；iOS 真机配额仍未验。- **M3 收尾二十三（类型面：手写 .d.ts + 装进项目后真编译）：完成（2026-12-03）**
  - 缺口：全仓没有一处 `.d.ts`，任何 TS 项目 `import 'local-sync'` 拿到的都是 `any`——比缺字段更糟，因为它是静默的。
  - 做法：`types/index.d.ts` **手写**（不是 `tsc --allowJs --declaration`：自动生成的参数全 `any`，等于没写），对着 `src/` 的真实返回形状抄：`createSync`/`SyncHandle`/`SyncStatus`/`SnapshotBackend`/`DocAdapter`/三后端 options/`Outbox`/`TabLink`/`RetryResultLike`/`PeerIdResult`/`LedgerItem`；再给 13 个子路径各一个薄 `.d.ts` 只做 `export {} / export type {}` 转出。`package.json` 的 15 个 `exports` 子路径从 `"./src/..."` 改写成 `{ types, import, default }`，加顶层 `types`，`files` 加 `types`。
  - 门禁三道：① `npm run types:check`（`tsconfig.types.json`，`strict` + `NodeNext` + `noEmit`，编译 `tools/types-smoke.ts` 这份真用法样例）；② `smoke:pack` 新增第 ⑥ 步——`npm pack` 装进临时项目后，用**本仓库的 tsc** 编译临时目录里 `import 'local-sync'` 的样例，并核对包里每个 `exports` 指向的 `types`/`import` 文件真的存在（仓库内 self-reference 与 `node_modules` 解析不是一条路，这一步才证明「别人装得进」）；③ `test/types-surface.test.mjs` 4 项——运行时导出名 vs 声明名、子路径只转出根声明里存在的符号、tsconfig 必须 strict、CI 里有 `types:check` 步骤。
  - 结果：`tsc` 0 error，`smoke:pack` 由 6 步变 **7 步**（`类型面: {"顶层types":"./types/index.d.ts","子路径":15,"tsc":"0 error"}`），全量 **130 → 134 项**全过；tarball **49.3 KB / 38 文件**（原 31 KB / 21）。`typescript@5.6` 只是 devDependency，运行时不依赖 TS。
  - 踩到一个真坑：样例最初放 `test/types-smoke.ts`，`node --test` 会把 `test/` 下**所有文件**当测试执行，那份样例里有 `sync.start({intervalMs:60000})`，跑测直接挂住不退出（本机两次 10 分钟超时）。移到 `tools/` 并写清原因。`npx tsc` 报的三个错也都修在声明里：`peerId` 允许 `bigint`（Loro）、`RetryResultLike.error` 收 `Error`（`SyncResult` 要能直接喂给 `shouldRetry`）、`MemoryBackend` 不再硬套 `SnapshotBackend` 接口。
  - 边界：声明只写「够用」——`doc` 仍是 `unknown`，泛型只到 `TDoc`；手写必然可能与实现漂移，靠第 ③ 道名字比对兜住新增/改名，形状对不对只能靠样例覆盖（样例覆盖了 syncOnce 分支收窄、start、三后端构造、tabs、retry、outbox）。
- **M3 收尾二十二（仓库转 public）：完成（2026-12-02）**
  - 用户拍板转公开。转之前把**历史**也扫了一遍（不只工作区）：45 个提交逐棵树 `git grep` token 前缀（`ghp_` / `github_pat_` / `gho_` / `ghs_`）与家目录绝对路径，命中的只有占位符和测试夹具（`app/index.html` 的 `ghp_…` 输入框提示、`test/scan-public.test.mjs` 里合成的假 token），没有真 token；历史里的 gist 引用全是模板（`gist.github.com/$gid`、`api.github.com/gists/${gistId}`），没有真 id。
  - 唯一可能带 token 的旧截图也查了：`docs/img/console-repo-cas.png` 的首版（`c8f1d61`）导出到临时目录看图确认，token 框是掩码点，不是明文。
  - 动作：`PATCH /repos` 设 `private=false`、补 description 与 homepage；`PUT /topics` 打六个标签（crdt / yjs / loro / gist / offline-first / local-first）。
  - 验证：匿名 `api.github.com/repos/...` 返回 `"private": false` / `"visibility": "public"`；匿名取 raw README 得 200；`git -c credential.helper= clone --depth 1` 成功——说明不是靠本机凭据过的。没有改写任何历史。
  - `scan:public` 仍是 184 个已跟踪文件、0 处可疑；README §2 记下公开日期与验证方式。
- **M3 收尾二十一（有 CAS 就不需要租约：写 6 → 3 个请求、3 → 1 个 commit）：完成（2026-12-02）****
  - 缺口：收尾二十结尾记着「还剩一次同步 1 个 commit」，那时一次写留 3 个（占坑租约、快照、提交并释放）。原本以为只能改用 Git Trees/Commits API 自己拼 tree，但那要重写并发语义、分片与删除，代价大于收益。
  - 换角度：租约是给「写侧没有前置条件」的后端补的互斥；仓库后端的写入本身就带 `sha`——读到 A、写时别人已写 B，当场 409。服务端能当场判输赢，再维护 `lease.json` 就是重复劳动（还额外 2 次 PUT、2 个 commit、一套过期/续租）。于是 `createSync` 对 `hasCas` 后端整个跳过租约：不 acquire、不心跳、不 prepareCommit、不 release；撞 409 自动重读远端、合并、再写一次（最多重试 2 次，40 / 80ms 退避），两次都撞才抛错，本地改动仍留在本地。
  - 结果：首写 `GET manifest → GET 快照 → PUT 快照` = **3 请求 / 1 个 commit**；本机与远端都没动 **2 请求**；拉到别人改动并落地 **5**（快路径 2 + 落地 3，`apply` 后本地重编码字节与远端不同，要写一次归一）。无 CAS 后端（Gist / 文件 / localStorage）一行未改，仍走「租约 + 写后读回」。
  - 验收：`test/repoBackend.test.mjs` 15 项（新增「读完之后别人先写成功 → 409 自动重读合并再写，不丢双方改动」；请求序列断言从 6 条改 3 条、`commits=1`、远端无 `lease.json`），全量 127 → **130 项全过**。真仓库 `probe:repo`：`syncA 3`、`syncBPull 2`、`syncB 5`、`syncAAgain 5`，累计 A **5** / B **5**（原 18 → 11 → 8 → 5），`verdict.ok=true`、`list = [README.md, sync.loro.b64]`（没有 `lease.json`）、临时仓库已删。
  - 界面口径同步：面板改「后端 Git 仓库 · CAS 写前校验 · 免租约」、请求数 3；表单说明改「只写快照（不写租约，一次同步 1 个 commit）」；`shot:console:repo` 的远端断言改成「有快照且没有 `lease.json`」，分支模式跑一次 `verdict.ok=true`，截图 `docs/img/console-repo-cas.png` 重拍并看图核对（请求数 3、免租约、旧文案已清）。
  - 文档：README §2/§4.1/§4.4/§4.7/§4.8、`docs/Git仓库后端-2026-12-02.md` §3/§4/§5.2/新 §5.3/§6/§7、`docs/M3-调试台与迁移.md` §4.9/§4.10、`docs/门禁测试对照.md`（130 项、仓库后端 15 项）。
  - 边界：互斥从「文件锁」变「乐观并发」，并发写者多花一轮「读 → 合并 → 写」；分片「孤儿分片 + 旧 manifest」不变；旧仓库里遗留的 `lease.json` 现在没人读，可手动删（后端不再写它）。
- **M3 收尾二十（只读同步不再取租约：5 → 2 个请求）：完成（2026-12-02）**
  - 缺口：`syncOnce` 一上来先取租约，可「只拉不改」根本不写任何东西——租约白拿白放（2 写 + 1 释放）。上一轮已在 `docs/Git仓库后端` §5.1 末尾记下「本轮没做」，这轮补上。
  - 实现：`status.localSha` 记录上次同步结束时的本地指纹；`syncOnce` 先跑 `tryFastPath()`（只在 `backend.hasCas` 上启用）：本地没动过 → 先读远端 2 个 GET（不取租约）→ 本地==远端就直接结束；不等则 apply 远端，合并后一致（纯拉）也结束；其余情况丢弃预读、回落原流程，写同步仍是 6 个请求。
  - 为什么只给 CAS 后端：Gist 之类的后端拿预读的旧 rev 去写会盖掉别人的更新（没有服务端前置条件当场 409）；所以 Gist / 文件 / localStorage 后端行为一字未改。
  - 验收：`test/repoBackend.test.mjs` 新增 2 项直接断言请求序列——第二次无改动同步只有 `GET sync.manifest.json → GET sync.loro.b64`（`puts` 不增）；「A 改、B 只拉」`remoteChanged: true`、2 个 GET、B 真拿到新记录。测试 127 → **129 项全过**。真仓库 `probe:repo`：A 两轮累计 **8**（写 6 + 只拉 2，原 11），B 11（首次拉 5 + 写 6），`verdict.ok = true`、临时仓库已删。
  - 边界写进文档：首次同步（进程刚起、没有 localSha）仍走 6；预读在租约外，但 manifest 是提交点、分片名带内容指纹，读到的是整版本而非半成品；预读抛错就吞掉回落正常流程。文档：README §4.7/§4.8、`docs/Git仓库后端` §3/§4/§5.2/§6/§7、门禁测试数 129。
- **M3 收尾十九（续租 stop 的偶发窗口）：完成（2026-12-02）**
  - 起因是 CI 上 `续租：stop() 之后彻底不再写 lease.json` 偶发翻红（同一个树前一次跑是绿的）：`stop()` 只清了 `setInterval`，**已经在飞的那次续租**仍可能落地一次写，断言「立刻记录写入数」就撞上了。
  - 改法：`startAutoRenew().stop` 改成异步——置 `renewStopped`（定时器回调也会看它）、清定时器、`await` 进行中的续租；`createSync` 的 `finally` 由 `hb.stop()` 改为 `await hb.stop()`，保证释放租约前先没有续租在写。测试改为 `await hb.stop()` 后再记录写入数，语义从「stop 后不许有新写入」落到实现真能保证的那条。
  - 验证：本地 `leaseRenew` 连跑 6 次 0 失败，`npm test` 连跑 3 次 127/127；CI（ubuntu / windows / pack）绿。
- **M3 收尾十八（仓库后端能在界面上连：填表 → 真同步 → 面板写 CAS）：完成（2026-12-02）**
  - 缺口：README 讲「多写者换仓库」，但调试台的「后端」卡片只有「本地存储 / Gist」两个按钮，用户点不到仓库后端，只能自己写 Node 脚本。
  - 落地：侧栏加「用 Git 仓库」按钮与表单（owner / repo / 分支 / 快照目录 basePath / token），连接后照常 `buildSync`，侧栏名显示 `仓库 owner/repo`，日志写明「有 CAS / 无 CAS」；token 密码框、只存本机 localStorage，表单下方直说首次连接会写租约 + 快照、仓库会多出几个 commit、建议用只勾 Contents 权限的 fine-grained token。面板文案沿用能力位（`repo` → 「后端 Git 仓库 · CAS 写前校验」），请求数按收尾十七的新口径显示 6。
  - 验收 `npm run shot:console:repo`（新增）：`gh` 建临时私有仓库（auto_init / main）→ Edge 里点按钮填表 → `?auto=0` 下显式 `syncOnce()` → 断言 `backend='repo'`、`hasCas=true`、面板含「Git 仓库」「CAS 写前校验」、远端 `snap/` 下真有 `lease.json` 与 `sync.loro.b64` → 截图 `docs/img/console-repo-cas.png` → 删仓库。看图确认：标题「引擎 yjs」、面板「已同步 / 请求数 6 / 后端 Git 仓库 · CAS 写前校验」、表单五格填好、token 为掩码。
  - 踩坑：① 脚本把 `gh api repos <repo>` 写成分开的参数，`gh` 报 `accepts 1 arg(s)`；② 断言用了 `window.__app.status().status`——`status()` 里根本没有这个字段（是 syncOnce 的返回值才有），导致第一次跑明明同步成功却判红；③ 浏览器把「探测空 manifest」的 404 打进控制台，一开始算成页面错误，已按 404 过滤（这是仓库后端的正常探测）；④ 连跑会把建仓库撞上 GitHub secondary 限流（403），脚本加 30/60/90 秒退避；冷却 20 分钟仍 403，改走 `REPO_TARGET=xyykmkefke/local-sync` 分支模式（在已有仓库建 `demo-probe-<ts>` 临时分支，跑完删，refs 操作不受「内容创建」限流），一次 `verdict.ok=true`：面板「后端 Git 仓库 · CAS 写前校验」、请求数 6、远端 `snap/` 下 lease.json + sync.loro.b64，分支已删（`git/refs` 只剩 master）。
  - 文档：README §4.4（新增一条脚本 + 界面说明）、§4.7（补「不想写代码也能试」）、`docs/M3-调试台与迁移.md` §4.10、`docs/Git仓库后端-2026-12-02.md` §2。测试数不变（127；这是界面验收脚本，不进单测）。
- **M3 收尾十七（仓库后端请求数 9 → 6，顺手把 commit 从 4 降到 3）：完成（2026-12-02）**
  - 三个 9 里面有 3 个是重复劳动，逐个删：① 后端加 pass 内读缓存（`beginPass`/`endPass`，`read(name,{fresh})` 可绕过，`write`/`remove` 成功后更新），租约在 `acquire`/`prepareCommit` 各读一次同一份 `lease.json` → 合并成 1 次 GET；② `hasCas` 后端跳过 `acquire()` 的「等 `confirmMs` 再读回」——CAS 写入本身带 `baseSha`，抢输的一方当场 409，不存在「两边都以为拿到」，省 1 GET + 200ms；③ 释放并进提交那次写（`prepareCommit(sha,{releaseAfter:true})` 直接写「已释放」的租约），省 1 PUT 且少 1 个 commit；④ 单文件路径只在「上一版是分片」时才清理目录，省 1 次目录 GET（单→单是原地覆盖，没有可删的东西）。
  - 正确性没放宽：非 CAS 后端仍然写后读回确认（`test/lease.test.mjs` 加了反向用例钉死「这条不能顺手删」）；确认类读取（CAS 后读回、删除前取 sha）显式 `fresh:true` 不吃缓存；提交失败时 `markHeld` 不执行，`finally` 里的释放照旧补上。
  - 验收：`test/repoBackend.test.mjs` 直接断言请求序列 `GET lease → PUT lease → GET manifest(404) → GET 单文件 → PUT 单文件 → PUT lease` 与 `stats.commits = 3`；真仓库 `probe:repo` 首次写 6、无变更再同步 5，**两轮累计 11（原 18）**，`verdict.ok = true`、blob sha 仍一致、临时仓库已删。测试 124 → **127 项全过**。
  - 口径同步：README §4.7 / §4.8、`docs/Git仓库后端-2026-12-02.md` §3/§4/§5.1/§6 全部改成实测数字；顺带纠掉 README §4.8 里 Gist「2–3 请求」这句与 M1 实测（4–5）打架的旧话。
  - 没做的：无变更同步仍要 5 步（读租约、占位、读 manifest、读快照、释放），已记在 §5.1「还能再压」；要 1 commit 就得换 Git Trees/Commits API。
- **M3 收尾七（文档口径统一）：完成（2026-12-02）**
  - `docs/M0-验证结果.md` 加 §6「2026-12-02 复核」，把被后文推翻或补强的五条列成对照表（wasm「必须接受」→ Yjs 路径 0 次 wasm 请求；raw 未测 → 定位到 HTTP/2；500 条倍率 → 换语料倍率会变；并发未验证 → 顺序接力绿/严格并发仍只退避；发布面没想过 → `smoke:pack` 已跑）。
  - 纠正一处我先前写得过满的因果：M2 里「1.4MB raw 被对端掐断（`UND_ERR_SOCKET`）」与 M3 的「浏览器 HTTP/2 卡死」**是两个不同现象**，不能断言同因；能确定的只是「本机到该 CDN 的大响应不稳定，curl 却是 0.98s」。
  - 写清 `chunkChars` 两个默认值为什么不同（库 300k 压截断线 / 调试台 50k 为了演示早看到分片），以及 `?chunk=N` 只有 >1000 才生效。

## 阻塞项 / 待决

1. **双写丢库（Gist 侧已由租约兜住，残余窗口已知；仓库后端已把这个窗口去掉）**：Gist 写侧无 CAS（实测 `If-Match` 返回 400）。单写者租约 + 写后读回把「双方都以为持有」的窗口压到极小，但**在 Gist 上仍客观存在**（`test/lease.test.mjs` 有专门用例断言该窗口）。2026-12-02 收尾十四新增仓库后端（Contents API 的 `sha` 是真前置条件，409/422 实测），**多写者场景可以换后端直接拿 CAS**，代价是请求数多一点（当时 9 vs Gist 5；收尾十七后 6 vs 5，见 `docs/Git仓库后端-2026-12-02.md`）。**默认后端已定（收尾十六）：不按写者数量自动切**，默认仍是 Gist；把 `hasCas` 能力位交给调用方，面板写明「租约（无 CAS）」，README §4.8 给固定判据表。自动切换被否的理由是它不可验证且换后端等于换数据落点。
2. **wasm 4 MB：默认已切到 Yjs（2026-12-02 收尾十）**。库层 `src/doc/yjs.js` 与 Loro 跑同一套契约测试，应用层默认就是 Yjs：不带参数打开 `engine === 'yjs'`、`wasmRequests: 0`；`?engine=loro` 或点标签才加载 4.2MB wasm。**体积旧结论已更正**（收尾八）：真实语料下两家基本持平、高熵时 Yjs 更小，所以「用体积换 wasm」不成立，选型按场景走。**老数据不丢**：本地已有 Loro 快照时仍解析成 Loro（`resolveEngineName` 第三档），浏览器探针 `probe:engine` 逐场景验过。剩下没做的只是「按内容类型自动选」——那需要知道内容类型，演示台不知道，暂不做。
3. **≥1MB 分片：已解决（M2）**。快照超过 `chunkChars` 自动切片 + manifest 提交点，默认 300k 字符把每个远端文件压在截断线下；截断线以上的历史文件走 `raw_url`，失败时报 `RAW_FETCH_FAILED`。剩下的是 raw 本身的网络可靠性（1.4MB 实测被对端掐断），不是协议问题。**2026-12-02 补充**：浏览器侧 raw 的障碍查清是 HTTP/2 大响应在本机会挂，不是 CORS；策略定成「默认分片、raw 只当历史兜底」。
4. **范围守线**：只做 Git/Gist/文件后端；WS 传输层已被 Loro Protocol / y-websocket 覆盖，超出即拒。

## 复盘：下一阶段最值得做的一件事

按性价比排，下一阶段先做**「自动选引擎」不如先做「公开前的三件小事」**——因为引擎切换已经是可用的（人工切），而下面这三件不做，别人拿去用会当场踩：

1. ~~**`npm pack` 试装一遍**~~ —— **已完成（收尾六）**：`npm run smoke:pack` 会真的装进临时项目并跑两种引擎，当场抓到 `commit()` 不对称。这一条不再是待办，是回归项。
2. ~~**`STATUS.md` / `README` 的自相矛盾清理**~~ —— **已完成（收尾七）**：`docs/M0-验证结果.md` 新增 §6「2026-12-02 复核」，把被 M1–M3 推翻的五条列成对照表；M2 里「raw 被对端掐断」补上限定（Node 侧 `UND_ERR_SOCKET` 与浏览器侧 HTTP/2 是**不同现象**，不能断言同因）。
3. ~~**把 `?chunk` 默认值讲清**~~ —— **已完成（收尾七）**：README §4.2 与 M2 §1 都写明了「库 300k / 调试台 50k」是有意不同，`?chunk` 只有 >1000 才生效。

**下一个最值得做的**（按可验证性排序）：

1. ~~定默认引擎~~ —— **已完成（收尾十）**：默认 Yjs，`?engine=loro` 显式切；「按体积自动选」撤掉，因为体积倍率随语料从 0.54 到 11.9 变，而自动选需要先知道内容类型。现在这条是回归项（`npm run probe:engine`）。
2. ~~离线期间排队并按序全推~~ —— **已完成（收尾十一）**：改动入队 `src/outbox.js`，断网零请求、面板显示待推几条，回网按序补推、成功才 ack、失败按退避自续。现在这条也是回归项（`npm run shot:console:queue`）。

**再往后（收尾十三已做掉「可公开」这条）**：~~公开前的卫生检查~~ —— **已完成（收尾十三）**：`npm run scan:public` 扫 token / 私有 gist id / 家目录绝对路径 / 私有参考目录死链（首跑 9 处，全改掉而不是豁免），补 MIT `LICENSE`，两道门都进了 CI，现在是回归项。

排在后面的才是：真机移动浏览器实测（iOS Safari 的 wasm/配额是真空白）。**完全不打算做**：为 Gist 做强一致、WS 传输层、跨账号共享。

## 范围变更记录

- 2026-12-01：立项依据纠偏（「Loro 官方称网络层/持久化层为社区空白」查无原文），切口收窄为「用户自有 Git/Gist 当后端」。详见 `docs/M0-验证结果.md` 的复核对照表。

## 封存遗留项（2026-12-18 复核）

> 本节为封存时的真实遗留记录，供日后单独重启使用；封存仓不因这些项继续维护，也不设自动排期。

- **A 外部条件解封**：真 Gist 双设备并发、iOS Safari 真机配额/驱逐未验（需两台设备 + token）。
- **C 设计边界**：当前无 E2EE，明文存用户自有存储；Gist 强一致、WS 传输层、跨账号共享、npm 发布均明确不做。
