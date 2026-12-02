// 引擎选型：Loro（wasm，模板化/低熵数据压得更小）还是 Yjs（纯 JS，无 wasm）。
//
// 为什么要单独一个模块：这两套引擎的**二进制互不兼容**（Loro snapshot ≠ Yjs update），
// 一旦同一份「云」里混进两种格式，apply 会抛 DOC_IMPORT_FAILED。所以引擎名不只决定 import，
// 还决定本地快照 key、本地「云」的 key 前缀——换引擎等于换一套独立的数据空间。
// 这段是纯函数，浏览器和 Node 都能跑，解析顺序与 key 命名都有单测兜住。
//
// 默认为什么是 Yjs：三档语料实测（docs/引擎体积实测-2026-12-02.md）显示自然语言笔记两家
// 体积基本持平（1.02–1.07 倍），而 Yjs 省掉 4.2 MB wasm。Loro 只在模板化数据（2–12 倍）
// 或需要版本向量回滚时更值得选，那两种场景由调用方显式指定。
export const DEFAULT_ENGINE = 'yjs'

export const ENGINES = {
  loro: { name: 'loro', label: 'Loro（wasm 4.2 MB，模板化数据更小）', short: 'loro', needsWasm: true },
  yjs: { name: 'yjs', label: 'Yjs（纯 JS，无 wasm）', short: 'yjs', needsWasm: false },
}

/** Loro 的历史 key：换默认引擎不能动它，否则老用户的文档会「消失」 */
export const LEGACY_LORO_DOC_KEY = 'local-sync:doc'

function normalizeFallback(fallback) {
  const s = String(fallback ?? '').trim().toLowerCase()
  return ENGINES[s] ? s : DEFAULT_ENGINE
}

/** 只认这两个值；认不出来（空、拼错、大小写混写）就回落到 fallback（默认 DEFAULT_ENGINE） */
export function normalizeEngineName(raw, fallback = DEFAULT_ENGINE) {
  const s = String(raw ?? '').trim().toLowerCase()
  return ENGINES[s] ? s : normalizeFallback(fallback)
}

export function engineSpec(name) {
  return ENGINES[normalizeEngineName(name)]
}

/**
 * 解析「这次该用哪个引擎」，顺序固定，别在别处另写一套：
 * ① `?engine=` 显式指定（验收脚本、分享链接用，必须能压过记住的选择）
 * ② 上次点标签栏记住的选择（`local-sync:engine`）
 * ③ 本地已经有 Loro 快照（`local-sync:doc` 非空）→ 继续用 Loro：
 *    默认改成 Yjs 之后，老用户浏览器里躺着一份 Loro 文档；直接按新默认进 Yjs 会看到空界面，
 *    像「笔记丢了」（其实没丢，只是换了一套空间）。这一步就是为了别让老用户先撞上这个惊吓。
 * ④ 都没有 → DEFAULT_ENGINE（Yjs）
 */
export function resolveEngineName({ param, stored, hasLoroSnapshot = false, fallback = DEFAULT_ENGINE } = {}) {
  for (const raw of [param, stored]) {
    const s = String(raw ?? '').trim().toLowerCase()
    if (ENGINES[s]) return s
  }
  return hasLoroSnapshot ? 'loro' : normalizeFallback(fallback)
}

/**
 * 本地快照 key。loro 保持老 key（`local-sync:doc`）不动——已经存过的文档不会因为这次改动失效；
 * yjs 用带后缀的新 key，两种格式各占一格，互不覆盖。
 */
export function docKeyFor(name) {
  return normalizeEngineName(name) === 'yjs' ? 'local-sync:doc:yjs' : LEGACY_LORO_DOC_KEY
}

/** 演示用「云」的 key 前缀：同浏览器里两套引擎的远端数据必须分开，否则 A 的字节会灌进 B */
export function cloudPrefixFor(name) {
  return `local-sync:file:${normalizeEngineName(name)}:`
}
