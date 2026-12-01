// 多标签页：本地广播 + 单一队长（否则同 owner 的两个标签页会把远端快照互相盖）
import assert from 'node:assert/strict'
import test from 'node:test'

import { createTabLink } from '../src/tabs.js'
import { createFakeBackend } from '../src/backends/fake.js'
import { createLoroAdapter } from '../src/doc/loro.js'
import { createSync } from '../src/createSync.js'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const fastSleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5)))

test('多标签页：两个标签页互相看得见，队长只有一个且确定', async () => {
  const name = 'test-ch-' + Date.now()
  const a = createTabLink({ channelName: name, tabId: 'aaa', heartbeatMs: 200, staleMs: 900 }).start()
  const b = createTabLink({ channelName: name, tabId: 'bbb', heartbeatMs: 200, staleMs: 900 }).start()

  await wait(300)
  assert.deepEqual(a.peers().sort(), ['aaa', 'bbb'], '两边都该看见彼此')
  assert.equal(a.isLeader(), true, 'tabId 小的当队长')
  assert.equal(b.isLeader(), false)

  a.stop()
  b.stop()
})

test('多标签页：队长退出后，另一个自动接班', async () => {
  const name = 'test-ch-' + Date.now()
  const a = createTabLink({ channelName: name, tabId: 'aaa', heartbeatMs: 150, staleMs: 500 }).start()
  const b = createTabLink({ channelName: name, tabId: 'bbb', heartbeatMs: 150, staleMs: 500 }).start()
  let changed = null
  b.onLeaderChange((e) => { changed = e })
  await wait(250)
  assert.equal(b.isLeader(), false)

  a.stop()
  await wait(800)
  assert.equal(b.isLeader(), true, '队长退出后 b 必须接班')
  assert.ok(changed && changed.leader === 'bbb')
  b.stop()
})

test('多标签页：快照通过广播到达，另一页能直接 apply', async () => {
  const name = 'test-ch-' + Date.now()
  const a = createTabLink({ channelName: name, tabId: 'aaa', heartbeatMs: 200, staleMs: 900 }).start()
  const b = createTabLink({ channelName: name, tabId: 'bbb', heartbeatMs: 200, staleMs: 900 }).start()
  const docB = createLoroAdapter(2)
  const received = []
  b.onSnapshot(({ bytes, from }) => {
    docB.apply(bytes)
    received.push(from)
  })
  await wait(250)

  const docA = createLoroAdapter(1)
  docA.doc.getMap('ledger').set('from-a', { title: 'A 写的' })
  docA.doc.commit()
  a.broadcastSnapshot(docA.snapshot())

  await wait(200)
  assert.deepEqual(received, ['aaa'])
  assert.ok(docB.doc.getMap('ledger').get('from-a'), 'B 应收到 A 的改动')
  a.stop()
  b.stop()
})

test('多标签页：只有队长跑远端同步，非队长被跳过（不抢租约）', async () => {
  const name = 'test-ch-' + Date.now()
  const backend = createFakeBackend()
  const a = createTabLink({ channelName: name, tabId: 'aaa', heartbeatMs: 200, staleMs: 900 }).start()
  const b = createTabLink({ channelName: name, tabId: 'bbb', heartbeatMs: 200, staleMs: 900 }).start()
  await wait(300)

  const syncA = createSync({ adapter: createLoroAdapter(1), backend, owner: '同设备', confirmMs: 5, sleep: fastSleep })
  const syncB = createSync({ adapter: createLoroAdapter(2), backend, owner: '同设备', confirmMs: 5, sleep: fastSleep })
  syncA.adapter.doc.getMap('ledger').set('k', { title: '一' })
  syncA.adapter.doc.commit()

  const ra = await a.runIfLeader(() => syncA.syncOnce())
  const rb = await b.runIfLeader(() => syncB.syncOnce())
  assert.equal(ra.status, 'synced')
  assert.equal(rb.status, 'skipped')
  assert.equal(rb.reason, 'not-leader')
  assert.equal(rb.leader, 'aaa')

  a.stop()
  b.stop()
})
