import sharp from 'sharp'
import { validateBoardMedia } from '../../src/contract/board'
import { check, fields, hash, Problem, uuid, type Locked } from './core'
import { validateMedia } from './validation'

export interface PrivateStorage {
  get: (key: string) => Promise<ArrayBuffer | null>
  set: (key: string, data: ArrayBuffer, verifiedRepair?: boolean) => Promise<void>
  remove: (key: string) => Promise<void>
}
interface Stored {
  media_id: string
  transfer_id: string
  state: 'staged' | 'verified' | 'removing'
  byte_length: number
  mime: string
  width_px: number
  height_px: number
  sha256: string
  chunks: Record<string, string>
}
const size = 512 * 1024
const count = (r: Stored) => Math.ceil(r.byte_length / size)
// Storage RLS uses a space/owner prefix. The object suffix conceals the
// media identity, digest and SQL transfer ID. Never log request paths.
const location = (tx: Locked, r: Stored, index: number) =>
  hash([tx.space, tx.owner, r.transfer_id].join('/')) + '/' + index
const length = (r: Stored, index: number) => Math.min(r.byte_length - index * size, size)
const info = (r: Stored) => ({
  transfer: r.transfer_id,
  ready: r.state === 'verified',
  chunkSize: size,
  parts: r.chunks,
})
const safeId = (x: unknown) => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,256}$/.test(x)
async function find(tx: Locked, id: unknown) {
  check(safeId(id))
  const row = await tx.client.query<Stored>(
    `SELECT * FROM ns27.planner_media
    WHERE space=$1 AND owner_id=$2 AND media_id=$3`,
    [tx.space, tx.owner, id],
  )
  check(row.rowCount === 1, 404, 'missing')
  return row.rows[0]
}

async function verify(r: Stored, body: Buffer) {
  check(body.byteLength === r.byte_length && hash(body) === r.sha256, 422, 'integrity')
  try {
    const image = sharp(body, { limitInputPixels: 1600 * 1600, failOn: 'warning' })
    const meta = await image.metadata()
    check(
      'image/' + meta.format === r.mime &&
        meta.width === r.width_px &&
        meta.height === r.height_px &&
        !meta.exif &&
        !meta.iptc &&
        !meta.xmp &&
        (meta.pages ?? 1) === 1,
    )
    await image.raw().toBuffer()
  } catch {
    throw new Problem(422, 'image')
  }
}
async function retrieve(tx: Locked, store: PrivateStorage, r: Stored, index: number) {
  const part = await store.get(location(tx, r, index))
  check(
    part && part.byteLength === length(r, index) && hash(new Uint8Array(part)) === r.chunks[index],
    503,
    'missing',
  )
  return Buffer.from(part)
}
// Blob storage and the SQL receipt cannot be committed together. Strongly
// re-read the recorded chunks so a failed cleanup, interrupted replacement
// or lost object cannot leave an uploader skipping the same missing bytes.
async function resumable(tx: Locked, store: PrivateStorage, r: Stored) {
  const parts: Record<string, string> = {}
  for (let offset = 0; offset < count(r); offset += 4) {
    const indexes = Array.from({ length: Math.min(4, count(r) - offset) }, (_, j) => offset + j)
    await Promise.all(
      indexes.map(async (index) => {
        if (!r.chunks[index]) return
        const bytes = await store.get(location(tx, r, index))
        if (bytes && bytes.byteLength === length(r, index) && hash(new Uint8Array(bytes)) === r.chunks[index])
          parts[index] = r.chunks[index]
      }),
    )
  }
  return { ...info(r), parts, ready: r.state === 'verified' && Object.keys(parts).length === count(r) }
}
export async function media(tx: Locked, store: PrivateStorage, body: Record<string, unknown>) {
  const { space, owner, client } = tx
  const { action, id, transfer } = body
  if (action === 'mediaList') {
    fields(body, 'action')
    const rows = await client.query(
      `SELECT m.media_id as id,m.sha256,m.byte_length AS "byteLength"
      FROM ns27.planner_media m JOIN ns27.planner_records r
        ON m.space=r.space AND m.owner_id=r.owner_id AND m.media_id=r.record_id
      WHERE m.space=$1 AND m.owner_id=$2 AND m.state='verified' AND r.store_name='boardMedia'
        AND NOT r.tombstone ORDER BY m.media_id LIMIT 4096`,
      [space, owner],
    )
    return { media: rows.rows }
  }
  if (action === 'mediaStart') {
    fields(body, 'action meta')
    const m = body.meta
    validateMedia(m, owner)
    try {
      validateBoardMedia(m)
    } catch {
      throw new Problem(422, 'metadata')
    }
    await client.query(
      `INSERT INTO ns27.planner_media(space,owner_id,media_id,sha256,mime,width_px,height_px,byte_length)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
      [space, owner, m.id, m.sha256, m.mime, m.widthPx, m.heightPx, m.byteLength],
    )
    const r = await find(tx, m.id)
    // Replacing bytes creates a new media identity. Existing placements retain their original hash.
    check(
      r.state !== 'removing' &&
        r.sha256 === m.sha256 &&
        r.mime === m.mime &&
        r.byte_length === m.byteLength &&
        r.width_px === m.widthPx &&
        r.height_px === m.heightPx,
      409,
      'media',
    )
    return resumable(tx, store, r)
  }
  const r = await find(tx, id)
  const identity = [space, owner, id]
  if (action === 'mediaRead') {
    fields(body, 'action id sha256 index')
    const i = body.index
    check(typeof i === 'number' && Number.isSafeInteger(i) && i >= 0 && i < count(r))
    check(r.state === 'verified' && body.sha256 === r.sha256, 404, 'missing')
    const attached = await client.query(
      `SELECT 1 FROM ns27.planner_records WHERE space=$1 AND owner_id=$2
      AND store_name='boardMedia' AND record_id=$3 AND NOT tombstone`,
      identity,
    )
    check(attached.rowCount === 1, 404, 'missing')
    const part = await retrieve(tx, store, r, i)
    return { bytes: part.toString('base64'), sha256: r.chunks[i], parts: count(r) }
  }
  check(typeof transfer === 'string' && uuid.test(transfer) && r.transfer_id === transfer, 404, 'missing')
  if (action === 'mediaAbandon') {
    fields(body, 'action id transfer')
    // Reclamation is restricted to incomplete transfers. Never destroy a committed asset while a
    // device, undo frame or rollback image may depend on it. Deleting absent chunks is idempotent.
    check(r.state === 'staged', 409, 'pinned')
    const refs = await client.query(
      `SELECT 1 FROM ns27.planner_records WHERE space=$1 AND owner_id=$2
      AND store_name='boardMedia' AND record_id=$3`,
      identity,
    )
    check(!refs.rowCount, 409, 'pinned')
    for (let i = 0; i < count(r); i++) await store.remove(location(tx, r, i))
    await client.query(
      'DELETE FROM ns27.planner_media WHERE space=$1 AND owner_id=$2 AND media_id=$3',
      identity,
    )
    return { removed: true }
  }
  if (action === 'mediaChunk') {
    fields(body, 'action id transfer index bytes sha256')
    const { index, bytes, sha256 } = body
    check(typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 && index < count(r))
    // Repair can re-send a missing verified chunk but cannot substitute bytes.
    check(r.state === 'staged' || (r.state === 'verified' && r.chunks[index] === sha256), 409, 'pinned')
    check(typeof bytes === 'string' && bytes.length <= 4 * Math.ceil(size / 3))
    const b = Buffer.from(bytes, 'base64')
    check(
      b.length === length(r, index) && b.toString('base64') === bytes && hash(b) === sha256,
      422,
      'integrity',
    )
    // Bytes precede their SQL receipt. A lost response resends the same chunk under the same key.
    await store.set(location(tx, r, index), Uint8Array.from(b).buffer, r.state === 'verified')
    if (r.state === 'verified') return { index, sha256 }
    await client.query(
      `UPDATE ns27.planner_media SET chunks=chunks||$4::jsonb,updated_at=clock_timestamp()
      WHERE space=$1 AND owner_id=$2 AND media_id=$3`,
      [...identity, JSON.stringify({ [index]: sha256 })],
    )
    return { index, sha256 }
  }
  check(action === 'mediaFinish')
  fields(body, 'action id transfer')
  check(r.state !== 'removing' && Object.keys(r.chunks).length === count(r), 409, 'incomplete')
  const parts: Buffer[] = []
  for (let i = 0; i < count(r); i += 4) {
    const group = Array.from({ length: Math.min(4, count(r) - i) }, (_, j) => retrieve(tx, store, r, i + j))
    parts.push(...(await Promise.all(group)))
  }
  await verify(r, Buffer.concat(parts))
  if (r.state === 'verified') return info(r)
  await client.query(
    `UPDATE ns27.planner_media SET state='verified',updated_at=clock_timestamp()
    WHERE space=$1 AND owner_id=$2 AND media_id=$3`,
    identity,
  )
  return { ...info(r), ready: true }
}
