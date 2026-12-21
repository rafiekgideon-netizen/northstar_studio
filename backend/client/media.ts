// Same-origin authenticated transport only. The browser never receives a store key or credential.
import type { BoardMedia } from '../../src/types/planner'
import { validateBoardMedia } from '../../src/contract/board'

type Transfer = { ready: boolean; transfer: string; parts: Record<string, string>; chunkSize: number }
const chunkSize = 512 * 1024
async function call<T>(body: object, signal?: AbortSignal): Promise<T> {
  const r = await fetch('/api/planner', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-Northstar': '1' },
    body: JSON.stringify(body),
    signal,
  })
  if (!r.ok || !r.headers.get('content-type')?.includes('application/json'))
    throw Object.assign(new Error('Private media unavailable.'), { status: r.ok ? 401 : r.status })
  return (await r.json()) as T
}
async function digest(raw: ArrayBuffer) {
  const bytes = await crypto.subtle.digest('SHA-256', raw)
  return Array.from(new Uint8Array(bytes), (c) => c.toString(16).padStart(2, '0')).join('')
}
function base64(data: ArrayBuffer) {
  const b = new Uint8Array(data)
  let out = ''
  for (let p = 0; p < b.length; p += 16384) out += String.fromCharCode(...b.subarray(p, p + 16384))
  return btoa(out)
}
export async function uploadMedia(meta: BoardMedia, bytes: Blob, signal?: AbortSignal) {
  validateBoardMedia(meta)
  if (
    bytes.type !== meta.mime ||
    bytes.size !== meta.byteLength ||
    (await digest(await bytes.arrayBuffer())) !== meta.sha256
  )
    throw new Error('Check the original Board image.')
  const session = await call<Transfer>({ action: 'mediaStart', meta }, signal)
  if (session.ready) return
  if (session.chunkSize !== chunkSize) throw new Error('Unsupported transfer version.')
  const ref = { id: meta.id, transfer: session.transfer }
  for (let offset = 0, index = 0; offset < bytes.size; offset += chunkSize, index++) {
    const part = await bytes.slice(offset, offset + chunkSize).arrayBuffer()
    const sha256 = await digest(part)
    if (session.parts[index] === sha256) continue
    const ack = await call<{ index: number; sha256: string }>(
      { action: 'mediaChunk', ...ref, index, bytes: base64(part), sha256 },
      signal,
    )
    if (ack.index !== index || ack.sha256 !== sha256) throw new Error('Upload interrupted.')
  }
  const result = await call<Transfer>({ action: 'mediaFinish', ...ref }, signal)
  if (!result.ready || result.transfer !== session.transfer) throw new Error('Upload incomplete.')
}
export async function downloadMedia(meta: BoardMedia, signal?: AbortSignal): Promise<Blob> {
  validateBoardMedia(meta)
  const parts: ArrayBuffer[] = []
  const total = Math.ceil(meta.byteLength / chunkSize)
  for (let index = 0; index < total; index++) {
    const part = await call<{ bytes: string; sha256: string; parts: number }>(
      { action: 'mediaRead', id: meta.id, sha256: meta.sha256, index },
      signal,
    )
    const bytes = Uint8Array.from(atob(part.bytes), (c) => c.charCodeAt(0)).buffer
    if (part.parts !== total || bytes.byteLength > chunkSize || (await digest(bytes)) !== part.sha256)
      throw new Error('Download interrupted.')
    parts.push(bytes)
  }
  const blob = new Blob(parts, { type: meta.mime })
  if (blob.size !== meta.byteLength || (await digest(await blob.arrayBuffer())) !== meta.sha256)
    throw new Error('Download incomplete.')
  return blob
}
