// P0-3：local-sync 结构化事件发射（可选，默认关闭）。
// 目标：不改默认同步行为，只增加「每轮落一行 JSONL 本地活动事件」的开关；
// 写入 best-effort，失败只记 status.eventLog.lastError，绝不影响同步主流程。
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createLoroAdapter } from '../src/doc/loro.js'
import { createFakeBackend } from '../src/backends/fake.js'
import { createSync } from '../src/createSync.js'
import { LEASE_FILE } from '../src/lease.js'

const noSleep = () => new Promise((r) => setTimeout(r, 5))

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'local-sync-events-'))
}

function readLines(file) {
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

function make(backend, owner, extra = {}, peerId = 1) {
  return createSync({ adapter: createLoroAdapter(peerId), backend, owner, confirmMs: 10, sleep: noSleep, ...extra })
}

function seed(sync, key) {
  sync.adapter.doc.getMap('ledger').set(key, { title: key })
  sync.adapter.doc.commit()
}

test('E1：默认关闭（不传 eventLog）→ 不创建文件，status.eventLog.enabled=false，返回体无 eventLog', async () => {
  const backend = createFakeBackend()
  const sync = make(backend, 'device-a')
  seed(sync, 'k1')
  const r = await sync.syncOnce()
  assert.equal(r.status, 'synced')
  assert.equal(sync.status.eventLog.enabled, false)
  assert.equal(sync.status.eventLog.path, null)
  assert.equal('eventLog' in r, false, '返回体不该因内部开关多出字段')

  // 传了 eventLog 但 enabled=false 也不写文件（旧行为不变）
  const file = path.join(tmpDir(), 'events.jsonl')
  const sync2 = make(backend, 'device-b', { eventLog: { enabled: false, path: file } }, 2)
  seed(sync2, 'k2')
  const r2 = await sync2.syncOnce()
  assert.equal(r2.status, 'synced')
  assert.equal(sync2.status.eventLog.enabled, false)
  assert.equal(fs.existsSync(file), false, '关闭时不允许创建任何文件')
})

test('E2：开启后写 JSONL，字段齐全且符合契约', async () => {
  const file = path.join(tmpDir(), 'events.jsonl')
  const backend = createFakeBackend()
  const sync = make(backend, 'device-a', { eventLog: { enabled: true, path: file } })
  seed(sync, 'k1')
  const r = await sync.syncOnce()
  assert.equal(r.status, 'synced')

  const rows = readLines(file)
  assert.equal(rows.length, 1)
  const e = rows[0]
  for (const k of ['ts', 'actor', 'action', 'target', 'result', 'prev_hash', 'hash']) {
    assert.ok(k in e, `事件缺契约字段 ${k}`)
  }
  assert.equal(e.actor, 'device-a')
  assert.equal(e.action, 'sync')
  assert.equal(e.target, 'fake')
  assert.equal(e.result, 'ok')
  assert.match(e.hash, /^[0-9a-f]{64}$/)
  assert.equal(e.prev_hash, '0'.repeat(64), '首行 prev_hash 指向创世')
  assert.equal(sync.status.eventLog.enabled, true)
  assert.equal(sync.status.eventLog.written, 1)
  assert.equal(sync.status.eventLog.lastError, null)
})

test('E3：多轮/失败轮都落盘，prev_hash 与上一行 hash 成链，result 如实反映状态', async () => {
  const file = path.join(tmpDir(), 'events.jsonl')
  const backend = createFakeBackend()
  const sync = make(backend, 'device-a', { eventLog: { enabled: true, path: file } })

  seed(sync, 'k1')
  await sync.syncOnce()
  seed(sync, 'k2')
  await sync.syncOnce()

  // 制造一轮 busy：伪造一个长期持有租约的写者
  const snap = backend.snapshot()
  const leaseContent = JSON.stringify({ owner: 'device-x', nonce: 'n', expiresAt: 9e15, snapshotSha: null })
  await backend.write(LEASE_FILE, leaseContent, { baseSha: snap[LEASE_FILE]?.sha ?? null })
  const busy = await sync.syncOnce()
  assert.equal(busy.status, 'busy')

  const rows = readLines(file)
  assert.equal(rows.length, 3)
  assert.equal(rows[1].prev_hash, rows[0].hash, '第二行接第一行的 hash')
  assert.equal(rows[2].prev_hash, rows[1].hash, '第三行接第二行的 hash')
  assert.equal(rows[0].result, 'ok')
  assert.equal(rows[1].result, 'ok')
  assert.equal(rows[2].result, 'busy')
  assert.equal(rows[2].detail.status, 'busy')
})

test('E4：写入失败不阻断同步（best-effort，记录 lastError）', async () => {
  const dir = tmpDir() // 把目录本身当文件路径 → appendFileSync 必然失败
  const backend = createFakeBackend()
  const sync = make(backend, 'device-a', { eventLog: { enabled: true, path: dir } })
  seed(sync, 'k1')

  const r = await sync.syncOnce()
  assert.equal(r.status, 'synced', '事件写入失败绝不能影响同步结果')
  assert.ok(backend.snapshot()['snapshot.json'] || backend.snapshot()[LEASE_FILE] !== undefined, '同步确实落了盘')
  assert.ok(sync.status.eventLog.lastError, '写入失败必须记录 lastError')
  assert.equal(sync.status.eventLog.written, 0)

  // 失败后恢复：换一个可写路径的新实例照常工作（说明失败不会污染后续）
  const okFile = path.join(tmpDir(), 'events.jsonl')
  const sync2 = make(backend, 'device-b', { eventLog: { enabled: true, path: okFile } }, 2)
  seed(sync2, 'k2')
  const r2 = await sync2.syncOnce()
  assert.equal(r2.status, 'synced')
  assert.equal(readLines(okFile).length, 1)
})