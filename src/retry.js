// 重试策略：哪些结果值得再试、每次等多久。
// 单独抽出来是因为它是「真网络」场景里最容易出错的一段：
// Gist 的 409（并发写冲突）和 403（secondary 限流）都必须退避，
// 而 422 / READBACK_MISMATCH 这类是代码或数据的问题，重试只会把错误拖长。
export const RETRYABLE = new Set(['RATE_LIMITED', 'GIST_CONFLICT', 'LEASE_LOST'])

/** 这个结果值不值得再试一次 */
export function shouldRetry(result) {
  if (!result) return false
  // 别的设备/标签页正握着租约：不是错误，等它释放即可
  if (result.status === 'busy' && result.reason === 'held-by-other') return true
  if (result.status === 'error' && RETRYABLE.has(result.error?.code)) return true
  return false
}

/**
 * 下一次重试前等多久：
 * - 服务端给了 Retry-After（retryAfterMs）就照它来
 * - 限流（RATE_LIMITED）的起始等待更长（5s），因为 GitHub 的 secondary 限流
 *   是按「内容创建频率」算的，1.5s 一次猛试只会把窗口越撑越长
 * - 其余按 2^i 指数退避，封顶 60s
 */
export function nextDelayMs(result, attempt, { baseMs = 1500, rateBaseMs = 5000, capMs = 60_000 } = {}) {
  const told = result?.error?.retryAfterMs
  if (typeof told === 'number' && told > 0) return Math.min(told, capMs)
  const base = result?.error?.code === 'RATE_LIMITED' ? rateBaseMs : baseMs
  return Math.min(base * 2 ** attempt, capMs)
}

/**
 * 反复调用 run() 直到成功或不该再试。
 * run 返回 { status, reason?, error? }；onRetry({result, waitMs, attempt}) 便于打日志。
 */
export function createRetryLoop({ run, sleep, tries = 6, onRetry, ...opts } = {}) {
  if (typeof run !== 'function') throw new Error('createRetryLoop: 需要 run')
  if (typeof sleep !== 'function') throw new Error('createRetryLoop: 需要 sleep')
  return async function loop() {
    let last = null
    for (let attempt = 0; attempt < tries; attempt++) {
      last = await run()
      if (!shouldRetry(last) || attempt === tries - 1) return last
      const waitMs = nextDelayMs(last, attempt, opts)
      if (onRetry) onRetry({ result: last, waitMs, attempt })
      await sleep(waitMs)
    }
    return last
  }
}
