## 改了什么

<!-- 一句话说清；涉及公开面 / 请求数 / 界面文案的，点名文件与章节 -->

## 为什么

<!-- 问题、取舍、被否决的替代方案 -->

## 怎么验的

<!-- 贴命令与关键输出，界面改动贴截图（token 打码） -->

- [ ] `npm test`
- [ ] `npm run types:check`（改了 `src/` 导出或 `types/`）
- [ ] `npm run smoke:pack`（改了 `package.json` 的 `exports` / `files` / `types`）
- [ ] `npm run scan:public`
- [ ] 界面改动：Playwright 截图 + 看图核对
