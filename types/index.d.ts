// 公开 API 的类型声明。
// 手写而不是 tsc 生成：源码是纯 JS，自动生成出来的参数全是 any，等于没写。
// 这些形状对着 src/ 的实现抄，改了实现要一起改——`test/types.test.mjs` 会拿 tsc 编译一份真实用法样例。
// 发布面只在 `files: ["src","types","README.md"]` 与 package.json 的 exports.types 里。

export type Bytes = Uint8Array

export type SnapshotMode = 'single' | 'chunked'

/** 远端的一份文件：正文 + 内容指纹（Gist 用 sha256 前 16 位，仓库用 git blob SHA-1） */
export interface SnapshotRef {
  content: string
  sha: string
}

export interface BackendStats {
  requests: number
  gets: number
  puts: number
  deletes: number
  commits: number
}

export interface BackendWriteResult {
  sha: string
  commit?: string | null
  mode?: SnapshotMode
}

export interface BackendEntry {
  name: string
  content: string
  baseSha?: string | null
}

/**
 * 后端的最小契约。三种真实后端（Gist / Git 仓库 / 文件）与内存、假后端都实现这一组。
 * `hasCas` 是能力位：true 表示写入自带前置条件（冲突当场失败），createSync 会因此跳过租约。
 */
export interface SnapshotBackend {
  readonly kind?: string
  readonly hasCas: boolean
  readonly atomicMultiWrite?: boolean
  readonly stats?: BackendStats
  readonly limits?: { maxChars?: number }
  read(name?: string, opts?: { fresh?: boolean }): Promise<SnapshotRef | null>
  write(name: string, content: string, opts?: { baseSha?: string | null }): Promise<BackendWriteResult | string>
  writeMany?(entries: BackendEntry[]): Promise<Record<string, BackendWriteResult | string>>
  list?(): Promise<string[]>
  remove?(name: string, opts?: { sha?: string | null }): Promise<unknown>
  beginPass?(): void
  endPass?(): void
}

/** 文档适配器：Loro 与 Yjs 各一个，方法名刻意做成一样，换引擎不用分叉调用方代码 */
export interface DocAdapter<TDoc = unknown> {
  readonly peerId?: number | string | bigint
  readonly doc: TDoc
  snapshot(): Bytes
  apply(bytes: Bytes): void
  commit(): void
  state(): Record<string, unknown>
  version?(): Bytes
  deltaSince?(version: Bytes): Bytes
  size?(): number
}

/** 降级警告：无 CAS 后端检测到多写者迹象时挂到 syncOnce 结果上，绝不静默 */
export interface SyncWarning {
  code: string
  message: string
}

export interface SyncSummary {
  at: number
  result: 'synced' | 'busy' | 'error'
  code?: string | null
  message?: string
  reason?: string
  holder?: string | null
  localChanged?: boolean
  remoteChanged?: boolean
  changed?: boolean
  mode?: SnapshotMode | null
  bytes?: number
  fastPath?: boolean
}

export type SyncPhase = 'idle' | 'acquiring' | 'merging' | 'uploading' | 'busy' | 'error'

export interface SyncStatus {
  owner: string
  phase: SyncPhase
  mode: SnapshotMode | null
  lastSyncAt: number | null
  lastError: Error | null
  conflicts: number
  busySkips: number
  holder: { owner: string | null; expiresAt: number | null } | null
  bytes: number
  snapshotSha: string | null
  /** 上一次同步结束时的本地快照指纹：快路径靠它判断「本地后来动过没」 */
  localSha: string | null
  requests: number
  localChanges: number
  remoteChanges: number
  merges: number
  last: SyncSummary | null
  pending: number
  pendingSince: number | null
  backend: string
  hasCas: boolean
  /** 端到端加密是否启用（默认 false，落盘保持明文，与旧版完全一致） */
  encrypted: boolean
  /**
   * 降级可见性：仅无 CAS 后端在「conflicts 增长 / 租约短时间内反复易主」时转 true；
   * CAS 后端恒为 false。置 true 不会自动切后端，只是把「可能丢更新」显式暴露给调用方。
   */
  degraded: boolean
  degradedReason: string | null
  /** 互斥策略：cas = 写入自带 baseSha（不写租约）；lease = 租约 + 写后读回 */
  mutex: 'cas' | 'lease'
  /** 结构化事件（可选，P0-3）：默认 enabled=false；开启后每轮 syncOnce 追加一行 JSONL */
  eventLog: SyncEventLogStatus
}

export interface SyncEventLogStatus {
  enabled: boolean
  path: string | null
  /** 成功落盘的条数 */
  written: number
  /** 最近一次写入失败（best-effort，不影响同步主流程），无则为 null */
  lastError: Error | null
}

export interface SyncOk {
  status: 'synced'
  changed: boolean
  localChanged: boolean
  remoteChanged: boolean
  bytes: number
  sha: string | null
  mode: SnapshotMode | null
  fastPath?: boolean
  /** 无 CAS 后端检测到多写者迹象时出现；旧调用方不读它也不受影响 */
  warn?: SyncWarning
}

export interface SyncBusy {
  status: 'busy'
  reason: string
  holder?: string | null
  warn?: SyncWarning
}

export interface SyncError {
  status: 'error'
  stage: 'acquire' | 'sync'
  error: Error
  warn?: SyncWarning
}

export interface SyncSkipped {
  status: 'skipped'
  reason: string
}

export type SyncResult = SyncOk | SyncBusy | SyncError | SyncSkipped

export interface CreateSyncOptions {
  adapter: DocAdapter<any>
  backend: SnapshotBackend
  /** 设备标识（同一设备多个标签页共用），不是内容里的 peerId */
  owner: string
  ttlMs?: number
  confirmMs?: number
  retryBaseMs?: number
  chunkChars?: number
  sleep?: (ms: number) => Promise<unknown>
  now?: () => number
  /**
   * 可选端到端加密（E2EE）。默认不传 = 关闭：明文落盘、行为与旧版完全一致。
   * 传入后快照在后端落盘前用 AES-256-GCM 加密（PBKDF2 从口令派生 key），
   * 读回后解密；仍能读旧的明文快照以实现平滑迁移。两端须用同一 passphrase。
   */
  encrypt?: EncryptOptions
}

export interface EncryptOptions {
  /** 口令：PBKDF2-SHA256 派生 AES-256-GCM key。必填且非空。 */
  passphrase: string
  /** PBKDF2 迭代次数（默认 150000）。仅影响加密方；解密从信封自带读取，无需两端一致。 */
  iterations?: number
  /** GCM 附加认证数据（默认 'local-sync/e2ee/v1'）。加密解密两端必须一致，否则解密失败。 */
  aad?: string
}

export interface StartOptions {
  intervalMs?: number
  immediate?: boolean
  onResult?: (result: SyncResult) => void
}

export interface SyncHandle {
  syncOnce(): Promise<SyncResult>
  start(opts?: StartOptions): () => void
  stop(): void
  status: SyncStatus
  lease: unknown
  backend: SnapshotBackend
  adapter: DocAdapter<any>
  store: unknown
}

export function createSync(opts: CreateSyncOptions): SyncHandle

export class LoroAdapter<TDoc = unknown> implements DocAdapter<TDoc> {
  constructor(peerId?: number | bigint)
  readonly peerId: number | bigint
  readonly doc: TDoc
  snapshot(): Bytes
  apply(bytes: Bytes): void
  commit(): void
  state(): Record<string, unknown>
  version(): Bytes
  deltaSince(version: Bytes): Bytes
  size(): number
}

export class YjsAdapter<TDoc = unknown> implements DocAdapter<TDoc> {
  constructor(peerId?: number | string)
  readonly peerId: number | string
  readonly doc: TDoc
  snapshot(): Bytes
  apply(bytes: Bytes): void
  commit(): void
  state(): Record<string, unknown>
  version(): Bytes
  deltaSince(version: Bytes): Bytes
  size(): number
}

export function createLoroAdapter(peerId: number | bigint): LoroAdapter
export function createYjsAdapter(peerId: number | string): YjsAdapter
export function randomPeerId(): number
export function randomYjsPeerId(): number

export interface GistBackendOptions {
  gistId: string
  token: string
  fetchImpl?: typeof fetch
  apiBase?: string
}

export interface RepoBackendOptions {
  owner: string
  repo: string
  branch?: string
  token?: string
  basePath?: string
  fetchImpl?: typeof fetch
  apiBase?: string
}

export interface FileBackendOptions {
  dir: string
}

export interface FakeBackendOptions {
  latencyMs?: number
  honorBaseSha?: boolean
  atomicMultiWrite?: boolean
}

export interface GistBackend extends SnapshotBackend {
  readonly kind: 'gist'
  readonly gistId: string
  readonly atomicMultiWrite: true
  readonly hasCas: false
}

export interface RepoBackend extends SnapshotBackend {
  readonly kind: 'repo'
  readonly owner: string
  readonly repo: string
  readonly branch: string
  readonly atomicMultiWrite: false
  readonly hasCas: true
}

export interface FileBackend extends SnapshotBackend {
  readonly kind: 'file'
  readonly dir: string
  readonly hasCas: false
}

export interface FakeBackend extends SnapshotBackend {
  readonly kind: 'fake'
  readonly writes: unknown[]
  readonly writeManyCalls: string[][]
  /** 让接下来的 writeMany 失败 times 次（确定性复现 409/403/网络错误） */
  failNextWrites(opts?: { code?: string; times?: number; retryAfterMs?: number; message?: string }): void
}

export function createGistBackend(opts: GistBackendOptions): GistBackend
export function createRepoBackend(opts: RepoBackendOptions): RepoBackend
export function createFileBackend(opts: FileBackendOptions): FileBackend
export function createFakeBackend(opts?: FakeBackendOptions): FakeBackend

/** Git blob 的 SHA-1（`sha1("blob <len>\0" + content)`），Contents API 拿它当「字节确实存了」的凭据 */
export function gitBlobSha(content: string): Promise<string>

/**
 * 内存后端：只实现「单文件读 / 带 baseSha 写 / 写后校验」这三件，用来单独验租约与校验逻辑。
 * 注意它**不是** SnapshotBackend：方法与多文件命名约定不同（read 不收文件名），所以别直接喂给 createSync。
 */
export class MemoryBackend {
  readonly hasCas: true
  history: string[]
  read(): Promise<SnapshotRef | null>
  write(content: string, opts?: { baseSha?: string | null }): Promise<string>
  verify(expectedSha: string): Promise<{ ok: boolean; sha?: string; reason?: string }>
}

export interface RetryErrorLike {
  code?: string | null
  retryAfterMs?: number
}

export interface RetryResultLike {
  status?: string
  reason?: string
  /** 真实错误是 Error（可能带 code / retryAfterMs 附加字段），所以两者都收 */
  error?: RetryErrorLike | Error | null
}

export const RETRYABLE: Set<string>
export function shouldRetry(result: RetryResultLike | null | undefined): boolean
export function nextDelayMs(
  result: RetryResultLike | null | undefined,
  attempt: number,
  opts?: { baseMs?: number; rateBaseMs?: number; capMs?: number },
): number
export function createRetryLoop<T>(opts: {
  run: () => Promise<T>
  sleep: (ms: number) => Promise<unknown>
  tries?: number
  onRetry?: (info: { result: T; waitMs: number; attempt: number }) => void
  baseMs?: number
  rateBaseMs?: number
  capMs?: number
}): () => Promise<T>

export interface TabLinkOptions {
  channelName?: string
  channel?: BroadcastChannel
  tabId?: string
  heartbeatMs?: number
  staleMs?: number
  now?: () => number
}

export interface TabLink {
  tabId: string
  start(): void
  stop(): void
  isLeader(): boolean
  leader(): string
  peers(): string[]
  broadcastSnapshot(bytes: Bytes | ArrayLike<number>): void
  onSnapshot(cb: (bytes: Bytes) => void): () => void
  onLeaderChange(cb: (leader: string, isLeader: boolean) => void): () => void
  runIfLeader<T>(fn: () => Promise<T>): Promise<T | { status: 'skipped'; reason: string; leader: string }>
}

export function createTabLink(opts?: TabLinkOptions): TabLink

export interface PeerIdResult {
  peerId: number
  created: boolean
  persisted: boolean
  reason?: string
}

export const PEER_ID_KEY: string
export const PEER_ID_MIN: number
export const PEER_ID_MAX: number
export function getOrCreatePeerId(opts?: {
  storage?: Storage | null
  key?: string
  random?: () => number
}): PeerIdResult
export function resetPeerId(opts?: { storage?: Storage | null; key?: string }): { ok: boolean; reason?: string }

export const DEFAULT_ENGINE: 'yjs' | 'loro'
export const LEGACY_LORO_DOC_KEY: string
export const ENGINES: Record<'loro' | 'yjs', { name: string; label: string; short: string; needsWasm: boolean }>
export function normalizeEngineName(raw?: string | null, fallback?: string): 'loro' | 'yjs'
export function engineSpec(name?: string | null): { name: string; label: string; short: string; needsWasm: boolean }
export function resolveEngineName(opts?: {
  param?: string | null
  stored?: string | null
  hasLoroSnapshot?: boolean
  fallback?: string
}): 'loro' | 'yjs'
export function docKeyFor(name?: string | null): string
export function cloudPrefixFor(name?: string | null): string

export interface OutboxEntry {
  id: string
  at: number
  kind: string
  [key: string]: unknown
}

export interface Outbox {
  add(kind?: string, meta?: Record<string, unknown>): OutboxEntry
  list(): OutboxEntry[]
  size(): number
  peek(): OutboxEntry | null
  ack(n?: number): OutboxEntry[]
  clear(): void
  span(): { first: number; last: number } | null
}

export function createOutbox(opts?: {
  storage?: Storage | null
  key?: string
  now?: () => number
  random?: () => number
}): Outbox

export interface LedgerItem {
  id: string
  text?: string
  title?: string
  at?: string | number | null
  legacy?: boolean
  [key: string]: unknown
}

export function normalizeItem(value: unknown, id: string): LedgerItem | null
export function readItems(doc: unknown, opts?: { mapName?: string }): LedgerItem[]
export function importRows(
  doc: unknown,
  rows: unknown,
  opts?: { mapName?: string; idPrefix?: string; commit?: boolean },
): { imported: number; skipped: number; total: number }


