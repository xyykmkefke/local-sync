# SECURITY

## 加密状态：无 E2EE

**当前没有端到端加密**。文档内容以**明文**存放在用户自己的 Gist / Git 仓库 / 本地文件中，库本身不做任何加密、不管理密钥；安全性完全依赖存储侧的访问控制（私有仓库 / secret gist、最小 scope 的 token）与 token 不外泄。若需要静态加密，应由调用方在写入前自行加密（库层仅保留未来可选的 `encrypt` 钩子设想，尚未实现）。

## 这个库碰到什么敏感数据

- **GitHub token**：由调用方传入（`createGistBackend({ token })` / `createRepoBackend({ token })`）。库本身不持久化、不上报、不写日志；演示页把它放在 `localStorage` 的 `local-sync:repo` / `local-sync:gist` 里，只在本机浏览器。
- **文档内容**：只发往调用方指定的 Gist / 仓库 / 本地目录，没有中转服务。
- **peerId**：设备本地随机数，不含设备指纹。

建议用只勾 `Contents`（或 gist scope）的 fine-grained token，别用全权限 classic token。`scan:public` 会在提交前扫真 token 与本机路径，但它是最后一道网，不是第一道。

## 报告漏洞

请用 GitHub 的私密漏洞报告（仓库页 **Security → Advisories → Report a vulnerability**），不要开公开 issue，也不要在 issue 里贴 token / gist id / 复现用的真实仓库地址。

能加快处理的信息：受影响版本（`git rev-parse HEAD`）、后端类型、复现步骤、影响（读到别人的数据 / 覆盖别人的快照 / token 泄露 / XSS）、你希望公开的时间点。

## 范围

- 在范围内：快照读回校验绕过、租约被顶掉后仍写入、CAS 冲突处理丢数据、Service Worker 缓存投毒、演示页 XSS、token 出现在构建产物或截图里。
- 不在范围内：GitHub 自身限流与可用性、调用方自己把 token 提交进仓库、用户自建后端实现的问题。

## 已知边界（不算漏洞，但要知道）

- 无 CAS 后端（Gist / 文件）的互斥靠租约，租约过期窗口内理论上可能有双写；写后读回校验会抛 `READBACK_MISMATCH`，不会静默成功。
- 分片模式在极端并发下可能留孤儿分片（不参与 manifest 提交点）。
- iOS Safari 的存储配额与驱逐行为未在真机验证。
