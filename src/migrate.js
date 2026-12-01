// 迁移工具：把「旧应用的整块 JSON / 字符串数组」搬进 Loro 的 map。
// 门禁 G5（版本兼容）：旧数据必须能被新版本读出来，不能只是「新写的好看」。

/** 单条旧数据 → 统一形状。旧版很多应用把条目存成裸字符串，这里给它们补上 id/text/at。 */
export function normalizeItem(value, id) {
  if (value == null) return null
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return { id, text: String(value), at: null, legacy: true }
  }
  if (typeof value !== 'object') return null
  const text = value.text ?? value.title ?? value.content ?? value.value ?? ''
  return {
    id: value.id ?? id,
    text: typeof text === 'string' ? text : String(text ?? ''),
    at: typeof value.at === 'number' ? value.at : (typeof value.createdAt === 'number' ? value.createdAt : null),
    legacy: !('text' in value),
  }
}

/** 从文档的 map 里读出全部条目，旧形状也认（不迁移也能先显示） */
export function readItems(doc, { mapName = 'items' } = {}) {
  const map = doc.getMap(mapName)
  const out = []
  for (const [id, raw] of map.entries()) {
    const v = typeof raw?.toJSON === 'function' ? raw.toJSON() : raw
    const item = normalizeItem(v, id)
    if (item) out.push(item)
  }
  return out
}

/**
 * 把旧应用的数组导入 map。
 * rows 可以是 [{id,text,at}]、[字符串]、或 {id: text} 形式的对象。
 * 幂等：同 id 第二次导入只是覆盖，不会变成两条。
 */
export function importRows(doc, rows, { mapName = 'items', idPrefix = 'old', commit = true } = {}) {
  const map = doc.getMap(mapName)
  const list = Array.isArray(rows) ? rows : Object.entries(rows ?? {}).map(([k, v]) => (typeof v === 'object' && v ? { id: k, ...v } : { id: k, text: v }))
  let imported = 0
  let skipped = 0
  for (let i = 0; i < list.length; i++) {
    const r = list[i]
    const id = String((typeof r === 'object' && r?.id) ?? `${idPrefix}-${i}`)
    const item = normalizeItem(typeof r === 'object' ? { ...r, id } : r, id)
    if (!item || !item.text) {
      skipped++
      continue
    }
    const cur = map.get(id)
    if (cur !== undefined && cur !== null) {
      // LoroMap.get 返回的是值快照（普通对象），不是可再编辑的子 map，
      // 所以改字段只能整条重设；已有 at 保留下来，避免重导入把时间刷成现在。
      const prev = typeof cur?.toJSON === 'function' ? cur.toJSON() : cur
      map.set(id, { text: item.text, at: prev?.at ?? item.at ?? Date.now() })
      imported++
      continue
    }
    map.set(id, { text: item.text, at: item.at ?? Date.now() })
    imported++
  }
  if (commit) doc.commit()
  return { imported, skipped, total: list.length }
}
