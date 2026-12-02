// 类型面自检：只用「别人装进自己项目后」会写的那几行，确认 exports.types 真的能解析。
// 这个文件不跑（noEmit），只让 tsc 编译；`npm run types:check` 在 CI 里当门禁。
// 放 tools/ 不放 test/：`node --test test/` 会把目录里所有文件当测试执行，这个带 start() 的样例会把跑测挂住。
import {
  createSync,
  createYjsAdapter,
  createLoroAdapter,
  createFileBackend,
  createRepoBackend,
  createGistBackend,
  getOrCreatePeerId,
  createOutbox,
  createTabLink,
  createRetryLoop,
  shouldRetry,
  normalizeEngineName,
} from 'local-sync'

const { peerId } = getOrCreatePeerId()
const adapter = createYjsAdapter(peerId)
const backend = createFileBackend({ dir: './snap' })
const sync = createSync({ adapter, backend, owner: 'device-a' })

const result = await sync.syncOnce()
if (result.status === 'synced') {
  const bytes: number = result.bytes
  console.log('synced', bytes, result.sha, result.fastPath)
} else if (result.status === 'busy') {
  console.log('busy', result.reason, result.holder)
} else if (result.status === 'error') {
  console.error(result.error.message)
}

sync.start({ intervalMs: 60_000, onResult: (r) => console.log(r.status) })

const repo = createRepoBackend({ owner: 'o', repo: 'r', token: 't', basePath: 'snap' })
const gist = createGistBackend({ gistId: 'g1', token: 't' })
console.log(repo.kind, repo.hasCas, gist.kind, gist.hasCas)

const loro = createLoroAdapter(peerId)
console.log(normalizeEngineName('LORO'), loro.size())

const outbox = createOutbox()
outbox.add('edit', { subject: 'k' })
console.log(outbox.size(), outbox.span())

const tabs = createTabLink({ channelName: 'demo' })
tabs.onSnapshot((bytes) => console.log(bytes.length))
console.log(tabs.isLeader(), tabs.peers())

const loop = createRetryLoop({
  run: () => sync.syncOnce(),
  sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
  tries: 3,
  onRetry: ({ attempt, waitMs }) => console.log(attempt, waitMs),
})
await loop()
console.log(shouldRetry(result))

