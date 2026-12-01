// Uint8Array ↔ base64：Gist 文件是文本，CRDT 快照是二进制，读写两边都要转。
export function bytesToBase64(bytes) {
  const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  if (typeof Buffer !== 'undefined') return Buffer.from(src).toString('base64')
  let bin = ''
  for (let i = 0; i < src.length; i++) bin += String.fromCharCode(src[i])
  return btoa(bin)
}

export function base64ToBytes(b64) {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'))
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}
