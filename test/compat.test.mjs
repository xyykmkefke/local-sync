// 门禁 G5（版本兼容）：旧数据能被新版本读出来
import assert from 'node:assert/strict'
import test from 'node:test'

import { createLoroAdapter } from '../src/doc/loro.js'
import { createFakeBackend } from '../src/backends/fake.js'
import { createSnapshotStore, SINGLE_FILE, MANIFEST_FILE } from '../src/snapshotStore.js'
import { bytesToBase64 } from '../src/base64.js'
import { readItems, importRows, normalizeItem } from '../src/migrate.js'
import { contentSha } from '../src/lease.js'

test('G5 旧版单文件快照（没有 manifest）仍能被新 store 读出并应用', async () => {
  const backend = createFakeBackend()
  const a = createLoroAdapter(1)
  a.doc.getMap('items').set('i1', { text: '旧版数据', at: 1 })
  a.doc.commit()
  const bytes = a.snapshot()
  const b64 = bytesToBase64(bytes)
  // 模拟 M1/M2 早期布局：只有 sync.loro.b64，没有 manifest
  await backend.write(SINGLE_FILE, b64, { baseSha: null })

  const store = createSnapshotStore({ backend })
  const remote = await store.read()
  assert.ok(remote, '旧格式必须读得出来')
  assert.equal(remote.mode, 'single')
  assert.deepEqual([...remote.bytes], [...bytes], '字节应完全一致')

  const b = createLoroAdapter(2).apply(remote.bytes)
  assert.equal(readItems(b.doc).length, 1)
  assert.equal(readItems(b.doc)[0].text, '旧版数据')
})

test('G5 新版本写完之后，旧文件会被清掉（不然读侧还走旧路径）', async () => {
  const backend = createFakeBackend()
  const a = createLoroAdapter(3)
  a.doc.getMap('items').set('i1', { text: 'x'.repeat(50), at: 1 })
  a.doc.commit()
  await backend.write(SINGLE_FILE, bytesToBase64(a.snapshot()), { baseSha: null })

  const store = createSnapshotStore({ backend, chunkChars: 20 }) // 强制分片
  await store.write(a.snapshot(), { rev: await contentSha(bytesToBase64(a.snapshot())) })
  const names = Object.keys(backend.snapshot())
  assert.ok(names.includes(MANIFEST_FILE))
  assert.ok(!names.includes(SINGLE_FILE), '切到分片后必须删掉旧单文件')
})

test('G5 旧文档里的裸字符串条目也能读（normalizeItem 兜底）', () => {
  const doc = createLoroAdapter(4)
  doc.doc.getMap('items').set('s1', '一条字符串')
  doc.doc.commit()
  const items = readItems(doc.doc)
  assert.equal(items.length, 1)
  assert.equal(items[0].text, '一条字符串')
  assert.equal(items[0].legacy, true, '应标记为旧形状')

  assert.deepEqual(normalizeItem({ title: '只有 title' }, 'x'), { id: 'x', text: '只有 title', at: null, legacy: true })
  assert.deepEqual(normalizeItem({ text: '正规', at: 10 }, 'y'), { id: 'y', text: '正规', at: 10, legacy: false })
  assert.equal(normalizeItem(null, 'z'), null)
})

test('G5 旧应用的整体 JSON 导入 map：条数对、幂等、重导入不产生重复', () => {
  const doc = createLoroAdapter(5)
  const rows = [
    { id: 'a', text: '第一条', at: 100 },
    { id: 'b', title: '第二条' },
    '裸字符串第三条',
  ]
  const r1 = importRows(doc.doc, rows)
  assert.equal(r1.imported, 3)
  assert.equal(readItems(doc.doc).length, 3)

  const r2 = importRows(doc.doc, rows)
  assert.equal(r2.imported, 3)
  assert.equal(readItems(doc.doc).length, 3, '重复导入不能变成 6 条')

  // 对象形式的旧数据（{id: text}）
  const r3 = importRows(doc.doc, { c: '对象键当 id' })
  assert.equal(r3.imported, 1)
  assert.equal(readItems(doc.doc).length, 4)
})
