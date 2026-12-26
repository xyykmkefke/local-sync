// 端到端加密（E2EE）单测：加解密往返、错误口令、向后兼容、落盘密文、端到端同步。
import assert from 'node:assert/strict'
import test from 'node:test'

import { encryptBytes, decryptBytes, isEncrypted, HEADER_LEN } from '../src/crypto.js'
import { createSnapshotStore, SINGLE_FILE } from '../src/snapshotStore.js'
import { createFakeBackend } from '../src/backends/fake.js'
import { createLoroAdapter } from '../src/doc/loro.js'
import { createSync } from '../src/createSync.js'
import { base64ToBytes } from '../src/base64.js'

// 单测用低迭代加速；解密端从信封自带的 iterations 读取，不受这里影响
const FAST_ITER = 1_000
const fastSleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5)))

const u8 = (s) => new TextEncoder().encode(s)
const arr = (x) => [...x]

test('crypto：加解密往返，明文一字不差', async () => {
  const plain = u8('本地优先同步 · 机密载荷 · 中文与 emoji 🔐')
  const env = await encryptBytes({ plaintext: plain, passphrase: 'correct horse', iterations: FAST_ITER })
  assert.ok(isEncrypted(env), '应识别为加密信封')
  assert.ok(env.length > plain.length, '密文应比明文长（含头部与 tag）')
  assert.equal(Buffer.from(env).includes(Buffer.from(plain)), false, '密文里不应出现明文')
  const back = await decryptBytes({ envelope: env, passphrase: 'correct horse' })
  assert.deepEqual(arr(back), arr(plain))
})

test('crypto：错误口令解密失败（DECRYPT_FAILED）', async () => {
  const plain = u8('secret payload')
  const env = await encryptBytes({ plaintext: plain, passphrase: 'right-pass', iterations: FAST_ITER })
  await assert.rejects(
    () => decryptBytes({ envelope: env, passphrase: 'wrong-pass' }),
    (e) => e.code === 'DECRYPT_FAILED',
  )
})

test('crypto：每次加密盐/IV 随机 → 同一明文两次密文不同（IV 不复用）', async () => {
  const plain = u8('same plaintext')
  const a = await encryptBytes({ plaintext: plain, passphrase: 'p', iterations: FAST_ITER })
  const b = await encryptBytes({ plaintext: plain, passphrase: 'p', iterations: FAST_ITER })
  assert.notDeepEqual(arr(a), arr(b), '两次密文应不同（随机盐+IV）')
  assert.deepEqual(arr(await decryptBytes({ envelope: a, passphrase: 'p' })), arr(plain))
  assert.deepEqual(arr(await decryptBytes({ envelope: b, passphrase: 'p' })), arr(plain))
})

test('crypto：信封自包含迭代次数，解密无需再传 iterations', async () => {
  const plain = u8('x')
  const env = await encryptBytes({ plaintext: plain, passphrase: 'p', iterations: 2_048 })
  const back = await decryptBytes({ envelope: env, passphrase: 'p' })
  assert.deepEqual(arr(back), arr(plain))
})

test('crypto：AAD 不符 → 解密失败（防跨场景挪用）', async () => {
  const plain = u8('x')
  const env = await encryptBytes({ plaintext: plain, passphrase: 'p', iterations: FAST_ITER, aad: 'ctx-a' })
  await assert.rejects(
    () => decryptBytes({ envelope: env, passphrase: 'p', aad: 'ctx-b' }),
    (e) => e.code === 'DECRYPT_FAILED',
  )
  assert.deepEqual(arr(await decryptBytes({ envelope: env, passphrase: 'p', aad: 'ctx-a' })), arr(plain))
})

test('crypto：isEncrypted 能区分信封与明文/短数据', () => {
  assert.equal(isEncrypted(u8('just some plain text that is longer than header')), false)
  assert.equal(isEncrypted(new Uint8Array(0)), false)
  assert.equal(isEncrypted(new Uint8Array(HEADER_LEN)), false, '长度够但 magic 不对应判明文')
})

test('crypto：passphrase 为空 → 加密抛错', async () => {
  await assert.rejects(() =>
    encryptBytes({ plaintext: new Uint8Array([1, 2, 3]), passphrase: '', iterations: FAST_ITER }),
  )
})

test('store：启用加密后落盘确实是密文（base64 解码为信封，不含原文），读回还原', async () => {
  const backend = createFakeBackend()
  const store = createSnapshotStore({ backend, chunkChars: 1_000_000, encrypt: { passphrase: 'pass-1', iterations: FAST_ITER } })
  const plain = u8('一段需要保密的中文载荷 '.repeat(10))
  const w = await store.write(plain)
  assert.equal(w.mode, 'single')

  const storedBytes = base64ToBytes(backend.snapshot()[SINGLE_FILE].content)
  assert.ok(isEncrypted(storedBytes), '落盘应是加密信封')
  assert.equal(Buffer.from(storedBytes).includes(Buffer.from(plain)), false, '密文不应包含原文')

  const r = await store.read()
  assert.equal(r.sha, w.sha, '读回 sha（明文指纹）应与写入一致')
  assert.deepEqual(arr(r.bytes), arr(plain))
})

test('store：默认不加密 → 落盘就是明文 base64，可与旧版数据互通', async () => {
  const backend = createFakeBackend()
  const store = createSnapshotStore({ backend, chunkChars: 1_000_000 }) // 不传 encrypt
  const plain = u8('plaintext snapshot body')
  const w = await store.write(plain)
  const storedBytes = base64ToBytes(backend.snapshot()[SINGLE_FILE].content)
  assert.equal(isEncrypted(storedBytes), false, '默认关闭时不应加密')
  assert.deepEqual(arr(storedBytes), arr(plain), '默认关闭时落盘就是原文')
  const r = await store.read()
  assert.deepEqual(arr(r.bytes), arr(plain))
  assert.equal(r.sha, w.sha)
})

test('store：启用加密后仍能读旧明文快照（向后兼容 / 平滑迁移）', async () => {
  const backend = createFakeBackend()
  const plain = u8('legacy plaintext snapshot')
  await createSnapshotStore({ backend, chunkChars: 1_000_000 }).write(plain) // 先落一份明文
  const encStore = createSnapshotStore({ backend, chunkChars: 1_000_000, encrypt: { passphrase: 'p', iterations: FAST_ITER } })
  const r = await encStore.read()
  assert.deepEqual(arr(r.bytes), arr(plain), '加密模式应能原样读出旧明文，而不是报错')
})

test('createSync：默认不加密，status.encrypted=false，落盘为明文', async () => {
  const backend = createFakeBackend()
  const a = createSync({ adapter: createLoroAdapter(1), backend, owner: 'a', confirmMs: 5, sleep: fastSleep })
  assert.equal(a.status.encrypted, false)
  a.adapter.doc.getMap('ledger').set('k', { title: 'x' })
  a.adapter.doc.commit()
  await a.syncOnce()
  const storedBytes = base64ToBytes(backend.snapshot()[SINGLE_FILE].content)
  assert.equal(isEncrypted(storedBytes), false, '默认关闭落盘应为明文')
})

test('createSync：启用加密后另一端用同口令能解出并合并，落盘为密文', async () => {
  const backend = createFakeBackend()
  const a = createSync({
    adapter: createLoroAdapter(1),
    backend,
    owner: 'device-a',
    confirmMs: 5,
    sleep: fastSleep,
    encrypt: { passphrase: 'shared-secret', iterations: FAST_ITER },
  })
  a.adapter.doc.getMap('ledger').set('k', { title: '机密条目' })
  a.adapter.doc.commit()
  const ra = await a.syncOnce()
  assert.equal(ra.status, 'synced')
  assert.equal(a.status.encrypted, true)

  const storedBytes = base64ToBytes(backend.snapshot()[SINGLE_FILE].content)
  assert.ok(isEncrypted(storedBytes), '启用加密后落盘应是密文')

  const b = createSync({
    adapter: createLoroAdapter(2),
    backend,
    owner: 'device-b',
    confirmMs: 5,
    sleep: fastSleep,
    encrypt: { passphrase: 'shared-secret', iterations: FAST_ITER },
  })
  const rb = await b.syncOnce()
  assert.equal(rb.status, 'synced')
  assert.ok(b.adapter.doc.getMap('ledger').get('k'), '应能读到 A 写入的条目')
  assert.deepEqual(a.adapter.state(), b.adapter.state())
})

test('createSync：错误口令 → 读回解密失败，同步报错而非静默', async () => {
  const backend = createFakeBackend()
  const a = createSync({
    adapter: createLoroAdapter(1),
    backend,
    owner: 'a',
    confirmMs: 5,
    sleep: fastSleep,
    encrypt: { passphrase: 'right', iterations: FAST_ITER },
  })
  a.adapter.doc.getMap('ledger').set('k', { title: 'x' })
  a.adapter.doc.commit()
  await a.syncOnce()

  const b = createSync({
    adapter: createLoroAdapter(2),
    backend,
    owner: 'b',
    confirmMs: 5,
    sleep: fastSleep,
    encrypt: { passphrase: 'wrong', iterations: FAST_ITER },
  })
  const rb = await b.syncOnce()
  assert.equal(rb.status, 'error')
  assert.equal(rb.error.code, 'DECRYPT_FAILED')
})
test('store：加密 + 分片模式也能正确解密还原（分片按密文 base64 切分）', async () => {
  const backend = createFakeBackend()
  const store = createSnapshotStore({ backend, chunkChars: 200, encrypt: { passphrase: 'p', iterations: FAST_ITER } })
  const plain = u8('分片加密载荷 '.repeat(200)) // 远大于阈值，必然走分片
  const w = await store.write(plain)
  assert.equal(w.mode, 'chunked', '大快照应走分片路径')

  const parts = Object.keys(backend.snapshot()).filter((n) => n.includes('.part-'))
  assert.ok(parts.length > 1, `分片数应 >1，实际 ${parts.length}`)
  // 每片本身不是完整信封，但拼回整段应是信封
  const joined = base64ToBytes(
    Object.keys(backend.snapshot())
      .filter((n) => n.startsWith('sync.') && n.includes('.part-'))
      .sort()
      .map((n) => backend.snapshot()[n].content)
      .join(''),
  )
  assert.ok(isEncrypted(joined), '分片拼回后应是加密信封')

  const r = await store.read()
  assert.deepEqual(arr(r.bytes), arr(plain), '分片加密读回应还原明文')
  assert.equal(r.sha, w.sha)
})