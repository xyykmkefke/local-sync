// 三行接入的最小演示（不需要网络）：两台设备交替同步同一份账本。
import { createLoroAdapter } from '../src/doc/loro.js'
import { createFakeBackend } from '../src/backends/fake.js'
import { createSync } from '../src/createSync.js'

const backend = createFakeBackend({ latencyMs: 5 })
const fastSleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10)))

const phone = createSync({ adapter: createLoroAdapter(1), backend, owner: 'phone' })
const laptop = createSync({ adapter: createLoroAdapter(2), backend, owner: 'laptop', sleep: fastSleep })

phone.adapter.doc.getMap('ledger').set('coffee', { amount: 18, note: '手机记的一笔' })
phone.adapter.doc.commit()
console.log('phone 同步 →', await phone.syncOnce())

console.log('laptop 同步 →', await laptop.syncOnce())
laptop.adapter.doc.getMap('ledger').set('book', { amount: 59, note: '电脑记的一笔' })
laptop.adapter.doc.commit()
console.log('laptop 再同步 →', await laptop.syncOnce())

console.log('phone 再同步 →', await phone.syncOnce())
console.log('两端条目数一致：', phone.adapter.size() === laptop.adapter.size(), '=', phone.adapter.size())
console.log('两端状态一致：', JSON.stringify(phone.adapter.state()) === JSON.stringify(laptop.adapter.state()))
console.log('后端文件：', Object.keys(backend.snapshot()))
