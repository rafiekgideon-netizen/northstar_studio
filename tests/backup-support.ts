/** Synthetic contract harness. No UI, production restore, credentials or image decoder. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Ajv } from 'ajv'
import { contentSchema, ownerCheck, type PlannerDatabase } from '../src/db/planner-db.js'
import { validateBoardItem, validateBoardMedia, validateBoardPhotoLink } from '../src/contract/board.js'
import type { BackupV1, BackupRows, ContentStore } from '../src/types/planner.js'

const ajv = new Ajv({ strict: true, allowUnionTypes: true })
const matchesSchema = ajv.compile<BackupV1>(JSON.parse(readFileSync('schemas/backup-v1.json', 'utf8')))
export const stores = Object.keys(contentSchema) as ContentStore[]

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256')
    .update(typeof data === 'string' ? Buffer.from(data, 'utf8') : data)
    .digest('hex')
}

/** Compact JSON, recursively sorted object keys, unchanged array order. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number') assert.ok(Number.isFinite(value))
    const encoded = JSON.stringify(value)
    assert.ok(encoded !== undefined)
    return encoded
  }
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  const obj = value as Record<string, unknown>
  return (
    '{' +
    Object.keys(obj)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + canonical(obj[k]))
      .join(',') +
    '}'
  )
}

export function fingerprint({ contentSha256: _digest, ...content }: BackupV1): string {
  return sha256(canonical(content))
}

export async function fixtureExport(db: PlannerDatabase, createdAt: string): Promise<BackupV1> {
  const sourceOwner = db.workspace.ownerId
  const snapshot = await db.transaction(
    'r',
    [...stores.map((k) => db.store(k)), db.boardBlobs, db.workspaces],
    async () => {
      await db.assertReady(sourceOwner)
      const records = await Promise.all(
        stores.map(
          async (k) => [k, await db.store(k).where('ownerId').equals(sourceOwner).toArray()] as const,
        ),
      )
      return {
        rows: Object.fromEntries(records) as BackupRows,
        blobs: await db.boardBlobs.where('ownerId').equals(sourceOwner).toArray(),
      }
    },
  )
  // Reading a Blob is asynchronous outside the IndexedDB transaction.
  const { rows, blobs } = snapshot
  const backup: BackupV1 = {
    format: 'northstar-27',
    version: 1,
    sourceOwner,
    snapshotId: 'fixture-snapshot',
    createdAt,
    rows,
    counts: Object.fromEntries(stores.map((k) => [k, rows[k].length])) as BackupV1['counts'],
    assets: [],
    missingMediaIds: [],
    completeness: 'complete',
    contentSha256: '',
  }
  for (const media of rows.boardMedia) {
    if (media.deletedAt !== null) continue
    const blob = blobs.find((b) => b.id === media.id && b.deletedAt === null)
    if (!blob) {
      backup.missingMediaIds.push(media.id)
      backup.completeness = 'partial'
      continue
    }
    assert.equal(blob.bytes.type, media.mime)
    const bytes = Buffer.from(await blob.bytes.arrayBuffer())
    backup.assets.push({ mediaId: media.id, base64: bytes.toString('base64'), sha256: sha256(bytes) })
  }
  backup.contentSha256 = fingerprint(backup)
  return backup
}

/** Representative shape, ownership, inventory, byte integrity and Board graph checks. */
export function inspectFixture(json: string, expectedOwner: string): BackupV1 {
  const b: unknown = JSON.parse(json)
  if (!matchesSchema(b)) throw new Error('Backup schema: ' + ajv.errorsText(matchesSchema.errors))
  ownerCheck(b.sourceOwner, expectedOwner)
  assert.equal(b.contentSha256, fingerprint(b), 'Content digest')
  for (const store of stores) {
    const rows: BackupRows[ContentStore] = b.rows[store]
    assert.equal(rows.length, b.counts[store], 'Count for ' + store)
    const seen = new Set<string>()
    for (const row of rows) {
      ownerCheck(row.ownerId, expectedOwner)
      assert.ok(!seen.has(row.id), 'Duplicate row in ' + store)
      seen.add(row.id)
    }
  }
  const media = new Map(b.rows.boardMedia.map((m) => [m.id, m]))
  for (const m of media.values()) validateBoardMedia(m)
  for (const item of b.rows.boardItems) {
    validateBoardItem(item)
    if (item.kind !== 'photo' || item.deletedAt !== null) continue
    const source = media.get(item.mediaId)
    assert.ok(source, 'Missing media reference')
    validateBoardPhotoLink(item, source)
  }
  const outstanding = new Set(b.rows.boardMedia.filter((m) => m.deletedAt === null).map((m) => m.id))
  for (const asset of b.assets) {
    assert.ok(outstanding.delete(asset.mediaId), 'Duplicate or unexpected asset')
    const m = media.get(asset.mediaId)
    assert.ok(m)
    const bytes = Buffer.from(asset.base64, 'base64')
    assert.equal(bytes.toString('base64'), asset.base64, 'Invalid base64')
    assert.equal(bytes.length, m.byteLength, 'Media length')
    assert.equal(sha256(bytes), asset.sha256, 'Asset digest')
    assert.equal(asset.sha256, m.sha256, 'Metadata digest')
  }
  assert.deepEqual([...b.missingMediaIds].sort(), [...outstanding].sort(), 'Missing media inventory')
  assert.equal(b.completeness, outstanding.size ? 'partial' : 'complete', 'Completeness flag')
  return b
}
