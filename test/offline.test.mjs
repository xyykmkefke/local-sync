// 门禁 G6（离线可用）：断网时照常写本地，恢复后补同步，且不丢东西
import assert from 'node:assert/strict'
import test from 'node:test'

import { createLoroAdapter } from '../src/doc/loro.js'
import { createFakeBackend } from '../src/backends/fake.js'
import { createSync } from '../src/createSync.js'
import { readItems } from '../src/migrate.js'

const fastSleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5)))

/** 给后端加一个「网络开关」：断开时所有调用都抛 NETWORK_DOWN（模拟真断网，不是超时） */
function withNetworkSwitch(inner) {
  let online = true
  const guard = (fn) =>
    async (...args) => {
      if (!online) {
        const err = new Error('network down')
        err.code = 'NETWORK_DOWN'
        throw err
      }
      return fn(...args)
    }
  return {
    kind: inner.kind,
    atomicMultiWrite: inner.atomicMultiWrite,
    stats: { requests: 0 },
    read: guard(inner.read.bind(inner)),
    write: guard(inner.write.bind(inner)),
    writeMany: guard(inner.writeMany.bind(inner)),
    list: guard(inner.list.bind(inner)),
    remove: guard(inner.remove.bind(inner)),
    beginPass() {},
    endPass() {},
    setOnline(v) { online = v },
    get online() { return online },
    inner,
  }
}

test('G6 断网时可写，恢复后一次同步补齐（本地改动不丢）', async () => {
  const cloud = createFakeBackend()
  const net = withNetworkSwitch(cloud)
  const a = createSync({ adapter: createLoroAdapter(11), backend: net, owner: 'a', confirmMs: 5, sleep: fastSleep })
  const map = a.adapter.doc.getMap('items')
  map.set('i1', { text: '断网前写的', at: 1 })
  a.adapter.doc.commit()
  const r0 = await a.syncOnce()
  assert.equal(r0.status, 'synced')

  net.setOnline(false)
  map.set('i2', { text: '断网时写的', at: 2 })
  a.adapter.doc.commit()
  const r1 = await a.syncOnce()
  assert.equal(r1.status, 'error', '断网必须如实报错，不能假装成功')
  assert.equal(r1.stage, 'acquire')
  assert.equal(readItems(a.adapter.doc).length, 2, '本地两条都在')

  net.setOnline(true)
  const r2 = await a.syncOnce()
  assert.equal(r2.status, 'synced')
  assert.equal(r2.changed, true)

  // 另一台设备拿到的必须是两条，不能只有断网前那条
  const b = createSync({ adapter: createLoroAdapter(12), backend: cloud, owner: 'b', confirmMs: 5, sleep: fastSleep })
  const r3 = await b.syncOnce()
  assert.equal(r3.status, 'synced')
  const texts = readItems(b.adapter.doc).map((i) => i.text).sort()
  assert.deepEqual(texts, ['断网前写的', '断网时写的'])
})

test('G6 断网期间不碰远端：云端内容保持断网前的样子', async () => {
  const cloud = createFakeBackend()
  const net = withNetworkSwitch(cloud)
  const a = createSync({ adapter: createLoroAdapter(21), backend: net, owner: 'a', confirmMs: 5, sleep: fastSleep })
  a.adapter.doc.getMap('items').set('i1', { text: 'v1', at: 1 })
  a.adapter.doc.commit()
  await a.syncOnce()
  const before = JSON.stringify(cloud.snapshot())

  net.setOnline(false)
  a.adapter.doc.getMap('items').set('i2', { text: 'v2', at: 2 })
  a.adapter.doc.commit()
  await a.syncOnce()
  assert.equal(JSON.stringify(cloud.snapshot()), before, '断网时远端一个字节都不该变')
})
