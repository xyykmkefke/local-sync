// 包入口：只导出「别人真的要用的那一层」。
//
// 用法（也是包安装后的最小验证路径）：
//
//   import { createSync, createLoroAdapter, createFileBackend } from 'local-sync'
//   const doc = createLoroAdapter(peerId)                 // 或 createYjsAdapter（不需要 wasm）
//   const sync = createSync({ adapter: doc, backend: createFileBackend({ dir }), owner: '本机' })
//   await sync.syncOnce()                                 // 读远端 → 合并 → 写回，失败会返回状态而不是静默
//
// 门禁与实测结论看仓库里的 docs/；这里刻意不导出内部小工具（指纹、lease 细节等），
// 那些是 createSync 的实现细节，导出去只会让人以为可以单独用。

// 同步引擎
export { createSync } from './createSync.js'

// 文档适配器：Yjs（默认，纯 JS 无 wasm）与 Loro（wasm 4.2MB，模板化数据更小、有版本向量回滚）
export { LoroAdapter, createLoroAdapter, randomPeerId } from './doc/loro.js'
export { YjsAdapter, createYjsAdapter, randomYjsPeerId } from './doc/yjs.js'

// 后端：用户自己的 Gist / Git 仓库 / 本地文件 / 内存（测试与演示）
export { createGistBackend } from './backends/gist.js'
export { createRepoBackend } from './backends/repo.js'
export { createFileBackend } from './backends/file.js'
export { MemoryBackend } from './backends/memory.js'
export { createFakeBackend } from './backends/fake.js'

// 重试与标签页协作：真网络里最容易出错的两段，抽出来是因为调用方必须能自己决定重试节奏
export { RETRYABLE, shouldRetry, nextDelayMs, createRetryLoop } from './retry.js'
export { createTabLink } from './tabs.js'

// 设备身份：peerId 必须每设备唯一且持久化，否则会撞 "Every op id should be unique"
export { getOrCreatePeerId, resetPeerId, PEER_ID_KEY, PEER_ID_MIN, PEER_ID_MAX } from './deviceId.js'

// 引擎选型（纯函数）：换引擎 = 换一套独立的数据空间，key 必须跟着分开
export { ENGINES, normalizeEngineName, engineSpec, docKeyFor, cloudPrefixFor, resolveEngineName, DEFAULT_ENGINE, LEGACY_LORO_DOC_KEY } from './engineSelect.js'

// 待推队列：离线期间攒改动、回网按序补推；库不替你接管网络，但给你「谁还没推上去」的账本
export { createOutbox } from './outbox.js'

// 一次性迁移：把「整块 JSON 覆盖写」的旧数据搬进来
export { normalizeItem, readItems, importRows } from './migrate.js'
