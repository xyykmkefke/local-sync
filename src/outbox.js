// 待推队列（outbox）：只记「本地有多少条改动还没推上去」以及它们的先后顺序，
// 不存文档内容——内容本来就在 CRDT 文档（和本地快照）里，推的是 snapshot。
//
// 为什么需要它：以前「离线写了几条 → 回网补一次」是隐式的（靠下一次触发顺手把快照推上去），
// 所以离线期间看不到「还有几条没推」，推送失败一次也只能等下一个人为触发。有了队列：
//   ① 离线时改动入队，面板能显示「待推 N 条」；
//   ② 回网后按入队顺序推送，成功才 ack，失败保留（顺序不乱、内容不丢）；
//   ③ 推送失败会自己按退避再试，不依赖「用户再编辑一次」。
//
// 注意「按序推送」不等于「一条一次请求」：CRDT 快照本身包含全部本地状态，
// 逐条推等于把同一份快照重复 PATCH N 次，只会白烧配额。所以一次成功的推送
// 就 ack 掉它覆盖到的整批条目，队列负责的是**可见性与失败续推**，不是传输粒度。
export function createOutbox({ storage = null, key = 'local-sync:outbox', now = Date.now, random = Math.random } = {}) {
  let entries = load()

  function load() {
    try {
      const raw = storage?.getItem(key)
      if (!raw) return []
      const arr = JSON.parse(raw)
      if (!Array.isArray(arr)) return []
      // 只认长得像记录的条目：坏数据宁可丢掉，也别让面板显示「待推 undefined 条」
      return arr.filter((e) => e && typeof e.id === 'string' && typeof e.at === 'number')
    } catch {
      return []
    }
  }

  function save() {
    try {
      storage?.setItem(key, JSON.stringify(entries))
    } catch {
      /* 存不下就只留内存里的队列：至少本次会话不会重复推 */
    }
  }

  return {
    /** 记一条本地改动（kind 只是给人看的，比如「加了一条」「改了一条」） */
    add(kind = 'change', meta = {}) {
      const entry = { id: `q${entries.length}-${now().toString(36)}${random().toString(36).slice(2, 5)}`, at: now(), kind, ...meta }
      entries.push(entry)
      save()
      return entry
    },
    list() {
      return entries.slice()
    },
    size() {
      return entries.length
    },
    peek() {
      return entries[0] ?? null
    },
    /** 按序确认前 n 条已推上去；返回被清掉的那批，便于日志写「补齐了几条」 */
    ack(n = entries.length) {
      const count = Math.max(0, Math.min(Number(n) || 0, entries.length))
      const removed = entries.splice(0, count)
      if (count) save()
      return removed
    },
    clear() {
      entries = []
      save()
    },
    /** 队首/队尾时间：面板可以回答「最早一条排队多久了」 */
    span() {
      if (!entries.length) return null
      return { first: entries[0].at, last: entries[entries.length - 1].at }
    },
  }
}
