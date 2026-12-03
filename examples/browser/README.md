# 浏览器最小示例

一个不打包、不引框架的页面：清单写本地，`localStorage` 当「云」，同步走仓库里的真代码。

```bash
npm run app
# 打开 http://127.0.0.1:5173/examples/browser/index.html
```

关键只有三行：

```js
import { createSync } from '../../src/createSync.js'
import { createYjsAdapter } from '../../src/doc/yjs.js'
import { createLocalStorageBackend } from '../../app/localBackend.js'
```

页面顶部的 **import map** 把 `yjs` 指向 `app/vendor/yjs/yjs.mjs`——`src/doc/yjs.js` 写的是 `import * as Y from 'yjs'`，不映射的话浏览器解析不到裸标识符。

两点边界：

- 这个示例只开单标签页，所以 peerId 随机生成即可；**多标签页必须各自不同的 peerId**（见 `src/deviceId.js` / `sessionStorage`），否则会撞 `Every op id should be unique`。
- 本地文档不落盘：刷新后先 `syncOnce()` 从「云」拉回来。要离线也能编辑，走 `app/` 里那套（本地快照 + outbox）。

验收：`npm run shot:example`（Edge 真跑、截图 `docs/img/example-browser*.png`）。
