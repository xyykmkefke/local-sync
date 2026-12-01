// 探：并发 PATCH 同一 gist 会不会 409 / 静默覆盖
// ⚠️ 这是少数会「打自己」的探针：并发 PATCH 会触发 GitHub 的 secondary 限流（403），
// 一次跑完可能要等十几分钟才恢复，所以不要连着刷。2026-12-01 实测结论见 docs/M3 §4。
const TOKEN = process.env.GITHUB_TOKEN
const API = 'https://api.github.com'
const gh = async (p, init = {}) => {
  const res = await fetch(API + p, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/vnd.github+json', 'user-agent': 'ls-probe', 'content-type': 'application/json' },
  })
  const t = await res.text()
  return { status: res.status, text: t }
}
const g = JSON.parse((await gh('/gists', { method: 'POST', body: JSON.stringify({ description: 'concurrency probe', public: false, files: { 'lease.json': { content: '{"owner":"init"}' } } }) })).text)

const patch = (owner) =>
  gh(`/gists/${g.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ files: { 'lease.json': { content: JSON.stringify({ owner, at: Date.now() }) } } }),
  })

// 1) 两个并发（不并发更多：GitHub 对同用户并发请求有 secondary 限流，8 并发会撞 403）
let rs = await Promise.all([patch('A'), patch('B')])
console.log('两并发:', rs.map((r) => r.status))
const bad = rs.filter((r) => r.status >= 400)
if (bad.length) console.log('失败体:', bad.map((r) => r.text.slice(0, 200)))
await new Promise((r) => setTimeout(r, 2000))

// 2) 同样 payload 重复写（串行）
rs = [(await patch('D')), await patch('D')]
console.log('同内容两次串行:', rs.map((r) => r.status))
await new Promise((r) => setTimeout(r, 1000))

const now = JSON.parse((await gh(`/gists/${g.id}`, {})).text)
console.log('最终 lease.json:', now.files['lease.json'].content)
console.log('revisions:', now.history.length)
await gh(`/gists/${g.id}`, { method: 'DELETE' })
console.log('deleted')
