- 状态:进行中
- 创建日期:2026-12-01
- 最后更新:2026-12-01
- 一句话说明:把 Loro/Yjs 文档同步到用户自有 Gist/Git/文件的后端层，不依赖自建服务器。
- 归档原因(仅已归档时填):—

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
- 待收尾：租约续期接入、≥1MB 分片、同步状态可视化、peerId 持久化封装。详见 `docs/M1-租约协议.md` §6。

## 阻塞项 / 待决

1. **双写丢库**：Gist 写侧无 CAS（实测 `If-Match` 返回 400），双设备同时写会静默丢一整库。M1 前必须定下补偿方案（单写者租约 lock 文件 或 按 sha 分文件写）。`src/backends/memory.js` 已落地「base sha 不符即 VERSION_CONFLICT」的起点。
2. **wasm 4 MB 是必须接受的成本**：若目标含轻量 PWA，需要在 M1 给出 Yjs 轻量路径（无 wasm）作为可选。
3. **≥1MB 分片**：API content 截断至 921,600 字符，SHA256 校验只能走 `raw_url`。分片方案不能推到 M4。
4. **范围守线**：只做 Git/Gist/文件后端；WS 传输层已被 Loro Protocol / y-websocket 覆盖，超出即拒。

## 范围变更记录

- 2026-12-01：立项依据纠偏（「Loro 官方称网络层/持久化层为社区空白」查无原文），切口收窄为「用户自有 Git/Gist 当后端」。详见 `../参考/立项方案.md` §10。
