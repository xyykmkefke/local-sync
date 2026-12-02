// <sync-status> Web Component：零框架依赖，只读 createSync().status。
// 用法：const el = document.querySelector('sync-status'); el.bind(sync)
import { deriveView } from './syncStatusView.js'

const CSS = `
:host{--ok:#16a34a;--busy:#2563eb;--wait:#d97706;--bad:#dc2626;--ink:#0f172a;--muted:#64748b;--line:#e2e8f0;--bg:#ffffff;
  display:block;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
  color:var(--ink);contain:content}
.card{background:var(--bg);border:1px solid var(--line);border-radius:14px;padding:14px 16px;box-shadow:0 1px 2px rgba(15,23,42,.04)}
.head{display:flex;align-items:center;gap:10px;min-width:0}
.pill{display:inline-flex;align-items:center;gap:6px;border-radius:999px;padding:3px 10px;font-weight:600;font-size:12px;
  background:color-mix(in srgb,var(--tone) 12%,white);color:var(--tone);border:1px solid color-mix(in srgb,var(--tone) 28%,white);white-space:nowrap}
.pill.ok{--tone:var(--ok)}.pill.busy{--tone:var(--busy)}.pill.wait{--tone:var(--wait)}.pill.bad{--tone:var(--bad)}.pill.idle{--tone:var(--muted)}
.dot{width:7px;height:7px;border-radius:50%;background:var(--tone)}
.title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.title:empty{display:none}
.owner{margin-left:auto;color:var(--muted);font-size:12px;white-space:nowrap}
.hint{margin-top:8px;font-size:12px;border-radius:8px;padding:6px 8px;word-break:break-word}
.hint.bad{color:var(--bad);background:color-mix(in srgb,var(--bad) 8%,white);border:1px solid color-mix(in srgb,var(--bad) 22%,white)}
.hint.wait{color:var(--wait);background:color-mix(in srgb,var(--wait) 10%,white);border:1px solid color-mix(in srgb,var(--wait) 26%,white)}
.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:12px}
.cell{border:1px solid var(--line);border-radius:10px;padding:8px 10px;background:#fcfdff;min-width:0}
.cell .k{font-size:11px;color:var(--muted);letter-spacing:.02em}
.cell .v{font-size:18px;font-weight:650;line-height:1.25;font-variant-numeric:tabular-nums}
.cell.local .v{color:var(--busy)}.cell.remote .v{color:#7c3aed}.cell.merged .v{color:var(--ok)}.cell.bad .v{color:var(--bad)}
.meta{display:flex;flex-wrap:wrap;gap:4px 14px;margin-top:10px;color:var(--muted);font-size:12px}
.meta span b{color:var(--ink);font-weight:600;font-variant-numeric:tabular-nums}
:host([compact]) .grid{display:none}:host([compact]) .meta{margin-top:6px}
@media (max-width:420px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
`

export class SyncStatusElement extends HTMLElement {
  static get observedAttributes() { return ['heading'] }

  #status = {}
  #timer = null
  #root
  #lastKey = ''

  constructor() {
    super()
    this.#root = this.attachShadow({ mode: 'open' })
    this.#root.innerHTML = `<style>${CSS}</style><div class="card" part="card">
      <div class="head">
        <span class="pill idle" role="status" aria-live="polite"><span class="dot"></span><span class="lbl">还没同步过</span></span>
        <span class="title"></span>
        <span class="owner"></span>
      </div>
      <div class="hint" hidden></div>
      <div class="grid"></div>
      <div class="meta"></div>
    </div>`
  }

  get status() { return this.#status }

  set status(v) {
    this.#status = v && typeof v === 'object' ? v : {}
    this.#render()
  }

  /** 直接绑定一个 createSync 返回的对象，跟随其 status 变化 */
  bind(sync, { intervalMs = 800 } = {}) {
    this.unbind()
    if (!sync?.status) throw new Error('bind 需要 createSync() 的返回值')
    this.status = sync.status
    this.#timer = setInterval(() => (this.status = sync.status), intervalMs)
    return this
  }

  unbind() {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = null
    return this
  }

  disconnectedCallback() { this.unbind() }

  connectedCallback() { this.#render(true) }

  attributeChangedCallback() { this.#render(true) }

  update(status) { this.status = status; return this }

  #render(force = false) {
    if (!this.#root) return
    const view = deriveView(this.#status)
    // 只重绘变化的字段，避免每 800ms 全量重建导致闪烁
    const key = JSON.stringify([view.tone, view.label, view.hint, view.items, view.meta, this.getAttribute('heading')])
    if (!force && key === this.#lastKey) return
    this.#lastKey = key

    const pill = this.#root.querySelector('.pill')
    pill.className = `pill ${view.tone}`
    pill.querySelector('.lbl').textContent = view.label
    this.#root.querySelector('.title').textContent = this.getAttribute('heading') || ''
    this.#root.querySelector('.owner').textContent = this.#status.owner || ''

    const hint = this.#root.querySelector('.hint')
    hint.textContent = view.hint || ''
    hint.className = `hint ${view.hintTone === 'wait' ? 'wait' : 'bad'}`
    hint.hidden = !view.hint

    const grid = this.#root.querySelector('.grid')
    grid.innerHTML = view.items
      .map(
        (it) =>
          `<div class="cell ${it.tone}" data-key="${it.key}"><div class="k">${it.label}</div><div class="v">${it.value}</div></div>`,
      )
      .join('')

    this.#root.querySelector('.meta').innerHTML = view.meta
      .map((m) => `<span data-key="${m.key}">${m.label} <b>${escapeHtml(String(m.value))}</b></span>`)
      .join('')
  }
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

export function defineSyncStatus(tag = 'sync-status') {
  if (!customElements.get(tag)) customElements.define(tag, SyncStatusElement)
  return tag
}
