// SHA-256 指纹：只用 WebCrypto，Node 22 与浏览器同一份代码。
export async function sha256Hex(bytes) {
  let buf
  if (typeof bytes === 'string') buf = new TextEncoder().encode(bytes)
  else buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buf)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
