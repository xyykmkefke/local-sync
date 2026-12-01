// 设备 peerId：唯一 + 持久化。用假 storage 验，不依赖浏览器。
import assert from 'node:assert/strict'
import test from 'node:test'

import { getOrCreatePeerId, resetPeerId, PEER_ID_KEY } from '../src/deviceId.js'

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  }
}

test('deviceId：第一次生成并落盘，第二次读回同一个值', () => {
  const storage = fakeStorage()
  const first = getOrCreatePeerId({ storage })
  assert.equal(first.created, true)
  assert.equal(first.persisted, true)
  assert.ok(first.peerId >= 1)

  const second = getOrCreatePeerId({ storage })
  assert.equal(second.created, false)
  assert.equal(second.peerId, first.peerId)
})

test('deviceId：两台设备拿到不同 id（不是写死的常量）', () => {
  const a = getOrCreatePeerId({ storage: fakeStorage() })
  const b = getOrCreatePeerId({ storage: fakeStorage() })
  assert.notEqual(a.peerId, b.peerId)
})

test('deviceId：存了脏值/越界值时重新生成，而不是把它塞给 Loro', () => {
  for (const bad of ['abc', '0', '-3', '4294967296', '', 'NaN']) {
    const storage = fakeStorage({ [PEER_ID_KEY]: bad })
    const r = getOrCreatePeerId({ storage })
    assert.ok(r.peerId >= 1 && r.peerId <= 0xffffffff, `坏值 ${bad} 没有被替换`)
    assert.equal(r.created, true)
  }
})

test('deviceId：storage 不可用（隐私模式）时仍给出可用 id，但标 persisted=false', () => {
  const r = getOrCreatePeerId({ storage: null })
  assert.ok(r.peerId >= 1)
  assert.equal(r.persisted, false)
  assert.equal(r.reason, 'storage-unavailable')
})

test('deviceId：storage 抛异常也不崩，降级为不持久化', () => {
  const throwing = {
    getItem() { throw Object.assign(new Error('denied'), { name: 'SecurityError' }) },
    setItem() { throw Object.assign(new Error('denied'), { name: 'SecurityError' }) },
    removeItem() { throw new Error('denied') },
  }
  const r = getOrCreatePeerId({ storage: throwing })
  assert.ok(r.peerId >= 1)
  assert.equal(r.persisted, false)
  assert.match(r.reason, /storage-read-failed|storage-write-failed/)
})

test('deviceId：reset 后生成新的 id', () => {
  const storage = fakeStorage()
  const first = getOrCreatePeerId({ storage })
  assert.equal(resetPeerId({ storage }).ok, true)
  const next = getOrCreatePeerId({ storage })
  assert.equal(next.created, true)
  assert.notEqual(next.peerId, first.peerId)
})
