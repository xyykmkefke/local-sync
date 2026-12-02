// 量「同样的数据，两家引擎各占多少字节」，给 chooseEngine 的估算系数找依据。
//
// 两个必踩的坑，这里都避开了：
// ① 文本必须**高熵**。第一版用重复的中英混排片段，Loro 直接把它压成每条约 30 字节，
//    而 Yjs 不压缩、每条约 350 字节 —— 得出「11 倍」这种只在可压缩文本上成立的比例。
//    真数据是随机的，所以这里用种子确定但高熵的字符流，并同时保留可压缩文本做对照。
// ② 固定开销（文件头/版本向量）在条数少时占比很大（50 条时 41 B/条 vs 2000 条时 27 B/条），
//    所以既要拟合「每条多少字节」，也要拟合一个常数项。
import { createLoroAdapter } from '../src/doc/loro.js'
import { createYjsAdapter as createYjs } from '../src/doc/yjs.js'

const RECORDS = [50, 200, 500, 2000]
const CHARS = [20, 60, 200]
const COLS = ['mode', 'chars', 'records', 'loroBytes', 'yjsBytes', 'ratio', 'loroPerRecord', 'yjsPerRecord']

// 确定性高熵文本：xorshift32 + base62，同一种子每次结果一致
function randomText(seed, chars) {
  const ALPHA = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  let s = seed * 2654435761 % 4294967296
  let out = ''
  for (let i = 0; i < chars; i++) {
    s ^= s << 13; s >>>= 0
    s ^= s >> 17; s >>>= 0
    s ^= s << 5; s >>>= 0
    out += ALPHA[s % ALPHA.length]
  }
  return out
}
function patternText(seed, chars) {
  const base = '任务项内容 ABCDEFG 0123456789 中文混排 '
  let s = ''
  let i = seed
  while (s.length < chars) { s += base[(i * 7) % base.length]; i++ }
  return s.slice(0, chars)
}
// 自然语言近似：从一份常用词里按种子拼句子——每条都不一样，但词汇大量重复
// （这就是真实笔记的样子：句子不同、用词高度重合。上一版直接重复同一句，把 Loro 的压缩率读成了 17 倍）
const VOCAB = ['今天', '同步', '会议', '记录', '待办', '笔记', '地铁', '离线', '用户', '问题',
  '版本', '冲突', '请求', '缓存', '分片', '租约', '设备', '标签页', '浏览器', '后端',
  'we', 'need', 'to', 'check', 'the', 'sync', 'state', 'before', 'writing', 'any',
  '把手', '数据', '合并', '回滚', '快照', '导出', '导入', '校验', '失败', '重试',
  '内容', '长度', '真实', '样例', '文档', '页面', '状态', '面板', '日志', '截图']
function proseText(seed, chars) {
  let s = seed * 2654435761 % 4294967296
  let out = ''
  while (out.length < chars) {
    s ^= s << 13; s >>>= 0
    s ^= s >> 17; s >>>= 0
    s ^= s << 5; s >>>= 0
    out += VOCAB[s % VOCAB.length]
  }
  return out.slice(0, chars)
}

const rows = []
for (const [mode, make] of [['random', randomText], ['prose', proseText], ['pattern', patternText]]) {
  for (const chars of CHARS) {
    for (const records of RECORDS) {
      const L = createLoroAdapter(11)
      const Y = createYjs(22)
      for (let i = 0; i < records; i++) {
        const v = { text: make(i + 1, chars), at: i }
        L.doc.getMap('ledger').set(`r${i}`, v)
        Y.doc.getMap('ledger').set(`r${i}`, v)
      }
      L.commit()
      const lb = L.snapshot().length
      const yb = Y.snapshot().length
      rows.push({
        mode, chars, records,
        loroBytes: lb, yjsBytes: yb,
        ratio: Number((yb / lb).toFixed(2)),
        loroPerRecord: Number((lb / records).toFixed(1)),
        yjsPerRecord: Number((yb / records).toFixed(1)),
      })
    }
  }
}

console.log([COLS.join('\t'), ...rows.map((r) => COLS.map((c) => r[c]).join('\t'))].join('\n'))

// 先用「高熵」这份做最小二乘：loroBytes ≈ a + b·records + c·records·chars
function fit(getY) {
  const X = rows.map((r) => [1, r.records, r.records * r.chars])
  const y = rows.map(getY)
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
  const B = [0, 0, 0]
  for (let i = 0; i < X.length; i++) {
    for (let j = 0; j < 3; j++) {
      B[j] += X[i][j] * y[i]
      for (let k = 0; k < 3; k++) A[j][k] += X[i][j] * X[i][k]
    }
  }
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
    - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
    + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
  const D = det(A)
  const solve = (col) => {
    const M = A.map((r, i) => r.map((v, j) => (j === col ? B[i] : v)))
    return det(M) / D
  }
  return { a: solve(0), b: solve(1), c: solve(2) }
}

const randomRows = rows.filter((r) => r.mode === 'random')
const fitLoro = fit((r) => r.loroBytes)
const fitYjs = fit((r) => r.yjsBytes)
console.log(`\nLoro 拟合（全部样本）：bytes ≈ ${fitLoro.a.toFixed(0)} + ${fitLoro.b.toFixed(1)}·records + ${fitLoro.c.toFixed(2)}·records·chars`)
console.log(`Yjs  拟合（全部样本）：bytes ≈ ${fitYjs.a.toFixed(0)} + ${fitYjs.b.toFixed(1)}·records + ${fitYjs.c.toFixed(2)}·records·chars`)

const rr = randomRows.map((r) => r.ratio)
console.log(`\n高熵文本倍率：${Math.min(...rr)}–${Math.max(...rr)}（均值 ${(rr.reduce((a, b) => a + b, 0) / rr.length).toFixed(2)}）`)
const pr = randomRows.map((r) => r.loroPerRecord)
console.log(`高熵文本 Loro 每条：${Math.min(...pr)}–${Math.max(...pr)} 字节`)
const yr = randomRows.map((r) => r.yjsPerRecord)
console.log(`高熵文本 Yjs 每条：${Math.min(...yr)}–${Math.max(...yr)} 字节`)
