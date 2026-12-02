// 引擎选型：Loro（wasm，快照小）还是 Yjs（纯 JS，快照大）。
//
// 为什么要单独一个模块：这两套引擎的**二进制互不兼容**（Loro snapshot ≠ Yjs update），
// 一旦同一份「云」里混进两种格式，apply 会抛 DOC_IMPORT_FAILED。所以引擎名不只决定 import，
// 还决定本地快照 key、本地「云」的 key 前缀——换引擎等于换一套独立的数据空间。
// 这段是纯函数，浏览器和 Node 都能跑，尺寸/命名这类判断有单测兜住。
export const ENGINES = {
  loro: { name: 'loro', label: 'Loro（wasm 4.2 MB）', short: 'loro', needsWasm: true },
  yjs: { name: 'yjs', label: 'Yjs（纯 JS，无 wasm）', short: 'yjs', needsWasm: false },
}

/** 只认这两个值，其余（含空、拼错、大小写混写）一律回落到 loro */
export function normalizeEngineName(raw) {
  const s = String(raw ?? '').trim().toLowerCase()
  return s === 'yjs' ? 'yjs' : 'loro'
}

export function engineSpec(name) {
  return ENGINES[normalizeEngineName(name)]
}

/**
 * 本地快照 key。loro 保持老 key（`local-sync:doc`）不动——已经存过的文档不会因为这次改动失效；
 * yjs 用带后缀的新 key，两种格式各占一格，互不覆盖。
 */
export function docKeyFor(name) {
  return normalizeEngineName(name) === 'yjs' ? 'local-sync:doc:yjs' : 'local-sync:doc'
}

/** 演示用「云」的 key 前缀：同浏览器里两套引擎的远端数据必须分开，否则 A 的字节会灌进 B */
export function cloudPrefixFor(name) {
  return `local-sync:file:${normalizeEngineName(name)}:`
}
