# CONTRIBUTING

这个库的卖点是「别人装得进、断网也可靠」，所以**改代码的门槛不在写法，而在证据**：凡是结论都要有能重跑的命令或截图，不接受「应该可以」。

## 环境

- Node ≥ 20（CI 跑 20 / 22 / 24 × ubuntu + windows）。
- 不需要构建步骤：源码就是发布的 ESM，`import` 直接跑。
- 演示页里 Loro 走 4.2 MB 的 wasm（`app/vendor/loro-web/`），Yjs 走 448 KB 脚本（`app/vendor/yjs/`）。两者都已在仓库里，不要改成 CDN。

```bash
npm ci
npm test            # 134 项
npm run types:check # 手写 .d.ts 与 src 是否漂移
npm run smoke:pack  # npm pack → 装进临时项目 → 只 import 包名跑两种引擎 + tsc 编译
npm run scan:public # 公开前自检：真 token / 私有 gist id / 本机绝对路径
```

打开调试台（本地静态服务，别用 `file://`，Service Worker 与 `import` 都要 http）：

```bash
npm run app         # 打印地址后手动打开；或 npx serve app 之类
```

界面的改动必须**渲染 → 截图 → 看图 → 修**：仓库里的验收脚本用 Playwright + 本机 Edge（`CHANNEL=msedge`），例如 `npm run shot:console`、`shot:console:repo`、`shot:console:yjs`。截图进 `docs/img/` 前先确认 token 框是掩码。

## 提交前

1. `npm test` 全绿；改了公开面再加 `npm run types:check`。
2. 改了 `package.json` 的 `exports` / `files` / `types`，跑 `npm run smoke:pack`。
3. 跑 `npm run scan:public`：不许出现真 token、私有 gist id、`C:\Users\...` 这类本机路径。
4. 提交信息用 `type(scope): 一句话`（type 取 `feat` / `fix` / `docs` / `test` / `perf` / `chore`），正文写「为什么」和实测数字。

## 代码约定

- 纯 ESM、零运行时依赖（`loro-crdt` / `yjs` 只在需要时由调用方或 vendor 提供）。
- 注释解释**为什么**（尤其是取舍与踩过的坑），不复述代码。
- 新增后端：实现 `read/write`（可选 `list/remove/writeMany`），如实声明 `hasCas` / `atomicMultiWrite`；没有服务端前置条件的后端**不要**谎报 `hasCas`，否则别人的更新会被静默覆盖。
- 新增引擎：适配器方法名与 `DocAdapter` 对齐；快照字节要能被 `apply` 回来；加一条「换引擎不串数据」的测试。
- 请求数是公开承诺：改后端读写路径必须同时更新 `README §4.7`、`docs/Git仓库后端-*.md` 与对应测试里的序列断言。

## Issue / PR

- 报 bug 请附：Node 版本、浏览器、后端类型（Gist / 仓库 / 文件）、`syncOnce` 返回的 `status` 与 `code`、复现命令。**不要贴 token**，截图先打码。
- 安全相关问题不要开公开 issue，见 `SECURITY.md`。
- PR 描述里写清「改了什么 / 为什么 / 怎么验的」，界面改动附截图。
