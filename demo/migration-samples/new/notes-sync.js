// 新写法（对照用）：同样「备忘录 + 同步到 Gist」，换成 local-sync 的三行接入。
// 合并不是这里做的——createSync 会先把远端合并进本地文档再写回，所以「两边同时改」也不会整块丢。
import { createSync } from '../../../src/createSync.js'
import { createGistBackend } from '../../../src/backends/gist.js'
import { getOrCreatePeerId } from '../../../src/deviceId.js'
import { createLoroAdapter } from '../../../src/doc/loro.js'

export function createNotesSync({ gistId, token, fetchImpl }) {
  const { peerId } = getOrCreatePeerId()
  const adapter = createLoroAdapter(peerId)
  const backend = createGistBackend({ gistId, token, fetchImpl })
  const sync = createSync({ adapter, backend, owner: 'notes' })

  // 业务代码只剩「怎么读、怎么写」；同步语义全在库里
  return {
    add(text) {
      adapter.doc.getMap('notes').set(crypto.randomUUID(), { text, at: Date.now() })
      adapter.doc.commit()
    },
    list() {
      return [...adapter.doc.getMap('notes').entries()].map(([id, v]) => ({ id, ...(v?.toJSON?.() ?? v) }))
    },
    sync: () => sync.syncOnce(),
    status: sync.status,
  }
}
