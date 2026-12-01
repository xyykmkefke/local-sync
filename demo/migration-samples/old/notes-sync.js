// 旧写法（对照用）：手写 Gist 同步，整块 JSON 覆盖，按 updatedAt 谁新用谁。
// 这份代码是「迁移前」的真实形态：没有 CRDT、没有合并、并发写会互相覆盖。
// 只用于对比行数，不参与运行。
const API = 'https://api.github.com'
const FILE = 'notes.json'

export function createNotesSync({ gistId, token, fetchImpl = fetch, storage = localStorage }) {
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' }
  const KEY = 'notes:local'

  function loadLocal() {
    try {
      const raw = storage.getItem(KEY)
      return raw ? JSON.parse(raw) : { notes: [], updatedAt: 0 }
    } catch {
      return { notes: [], updatedAt: 0 }
    }
  }

  function saveLocal(state) {
    storage.setItem(KEY, JSON.stringify(state))
  }

  async function readRemote() {
    const res = await fetchImpl(`${API}/gists/${gistId}`, { headers })
    if (!res.ok) throw new Error(`gist GET ${res.status}`)
    const g = await res.json()
    const f = g.files?.[FILE]
    if (!f?.content) return { notes: [], updatedAt: 0 }
    try {
      return JSON.parse(f.content)
    } catch {
      return { notes: [], updatedAt: 0 } // 内容坏了就当空的（旧写法的典型处理）
    }
  }

  async function writeRemote(state) {
    const body = JSON.stringify({ files: { [FILE]: { content: JSON.stringify(state) } } })
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetchImpl(`${API}/gists/${gistId}`, { method: 'PATCH', headers, body })
      if (res.ok) return
      if (res.status === 409 || res.status === 403) {
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
        continue
      }
      throw new Error(`gist PATCH ${res.status}`)
    }
    throw new Error('gist PATCH 连续失败')
  }

  return {
    add(text) {
      const s = loadLocal()
      s.notes.push({ id: crypto.randomUUID(), text, at: Date.now() })
      s.updatedAt = Date.now()
      saveLocal(s)
    },
    list() {
      return loadLocal().notes
    },
    async sync() {
      const local = loadLocal()
      const remote = await readRemote()
      // 「谁的时间戳新就用谁」——对方刚写的东西会被整块丢掉
      if ((local.updatedAt ?? 0) >= (remote.updatedAt ?? 0)) {
        if (local.updatedAt) await writeRemote(local)
      } else {
        saveLocal(remote)
      }
      return { notes: loadLocal().notes }
    },
  }
}
