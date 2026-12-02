# Gist 后端探针

三个脚本按顺序跑，用于复现实测结论（结论与数字见 `docs/M0-验证结果.md`；产物写在仓库根的 `.probe-m0/`，已 gitignore）：

| 脚本 | 做什么 | 会产生什么 |
|---|---|---|
| `probe-gist.ps1` | 建 secret gist → 读回 → 条件 GET(304) → PATCH → 过期 If-Match → 双写竞态 → 旧 sha 读取 → 大文件截断 → 限流头 | 一个新 secret gist（会打印 id）、`gist-*.json` 请求体 |
| `probe-gist-b.ps1` | 多文件部分更新、文件删除、raw_url 鉴权形态、SHA256 一致性 | 需要 `GIST_ID` |
| `probe-gist-c.ps1` | 1MB / 1.1MB / 1.6MB 三档截断阈值与 SHA256 后果 | 需要 `GIST_ID` |

用法：

```bash
pwsh tools/gist/probe-gist.ps1          # 记下打印出来的 gist id
$env:GIST_ID = '<上一步的 id>'
pwsh tools/gist/probe-gist-b.ps1
pwsh tools/gist/probe-gist-c.ps1
```

注意事项：

- 需要 `gh` 已登录且 token 含 `gist` scope。
- 脚本会写入真实 gist（secret，未公开），跑完可手工删除；这是"真的在测网络层"的必要成本。
- 每个 PATCH 都会在 gist history 里留一条版本，旧版本可按 sha 读回——这既是审计能力，也意味着**反复跑会在远端留下历史**。
