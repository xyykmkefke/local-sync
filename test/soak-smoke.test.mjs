// soak 的常驻门禁：12 秒版，只验证「脚本能起、三方最终一致、磁盘快照完整」。
// 15 分钟基线是人工看数字的（npm run soak:15m），不适合塞进每次 CI。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runSoak } from '../tools/soak.mjs'

test('多写者 12 秒：三方收敛且新设备能读全', { timeout: 120_000 }, async () => {
  const r = await runSoak({ seconds: 12, writers: 3, seed: 7, opMs: 300, quiet: true })
  assert.equal(r.ok, true, JSON.stringify(r.converge))
  assert.ok(r.opsAdded > 20, `写入条数太少：${r.opsAdded}`)
  assert.equal(r.converge.allWritersSameSet, true)
  assert.equal(r.converge.allWritersHaveAll, true)
  assert.equal(r.durableReader.sameAsExpected, true)
  for (const w of r.perWriter) {
    assert.equal(w.finalKeys, r.opsAdded, `${w.owner} 最终只有 ${w.finalKeys} 条`)
  }
})
