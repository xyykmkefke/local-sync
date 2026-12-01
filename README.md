# local-sync

## 1. 用途

把 Yjs / Loro 文档同步到**用户自己的** GitHub Gist、Git 仓库或本地文件，不需要自建服务器、不需要第三方账号、不造 CRDT 算法。一句话：给本地优先 PWA 补上「让 CRDT 真正跑在用户自己存储上」的那一层。

## 2. 状态

**进行中 · M0 已验证完成，M1 核心已落地**（2026-12-01）。状态与阻塞项见 `STATUS.md`；M0 实测数据见 `docs/M0-验证结果.md`；租约协议见 `docs/M1-租约协议.md`。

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

npm test
```

## 4.1 接入示例（三行）

```js
const backend = createGistBackend({ gistId, token })          // 或 createFileBackend({ dir })
const sync = createSync({ adapter: createLoroAdapter(devicePeerId), backend, owner: 'device-a' })
await sync.syncOnce()                                          // 或 sync.start({ intervalMs: 60000 })
```

语义：**拿租约 → 拉远端并合并 → 写回合并结果 → 读回逐字节校验 → 释放租约**。拿不到租约时完全不写（本地改动留在本地），写后校验不符即抛 `READBACK_MISMATCH` 而不是静默成功。

⚠️ **`devicePeerId` 必须按设备唯一并持久化**（`randomPeerId()` 生成后存 localStorage）。Loro 的硬约束是「同一 peerId 不能在两处产生新操作」：写死 `peerId=1` 的 PWA，一旦某个设备离线先改再导入远端快照，就会抛 `Every op id should be unique. ID 0@1 has been used`。这条已固化为测试（`test/peerId.test.mjs`）。

协议与已知残留窗口见 `docs/M1-租约协议.md`。

Gist 后端探针（会创建一个 secret gist，用完可删）：

```bash
pwsh tools/gist/probe-gist.ps1
```

## 5. 参考来源

本主题 `参考/` 下的素材（**只做参考，永不提交本仓库**）：

- `../参考/立项方案.md` —— 方向立项方案（v2，含 M0 实测纠偏与门禁）。
- `../参考/Gist与Yjs-Loro实测-2026-12-01.md` —— 本机一手实测：Gist 无 CAS、1MB 截断、Loro/Yjs 体积对比。
- `../参考/竞品与官方缺口调研-2026-12-01.md` —— Yjs/Loro/Automerge/Jazz/Triplit 在「免自建服务器后端」上的真实支持度。

借鉴了什么：项目定位与门禁 G1–G9 来自立项方案；探针用例的设计与阈值来自实测报告；「只做 Git/Gist 后端、不做 WS 传输层」的范围边界来自竞品调研结论。

## 6. 日期

创建 2026-12-01，最后更新 2026-12-01。
