import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { openPlanner, makeRow } from '../src/db/planner-db.js'
import type { BackupV1, BoardMedia, BoardPhoto, OutboxRecord } from '../src/types/planner.js'
import { fingerprint, fixtureExport, inspectFixture, sha256, stores } from './backup-support.js'

const ownerId = 'backup-fixture'
const deviceId = 'device-synthetic'
const now = '2027-05-05T15:00:00.000Z'
const op = 'pending-edit'
const base = (id: string) => makeRow(ownerId, id, now, op)
// Synthetic WebP byte fixture. These tests exercise transport fidelity, not decoding.
const bytes = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64')
const media: BoardMedia = {
  ...base('file-1'),
  widthPx: 1,
  heightPx: 1,
  mime: 'image/webp',
  privatePath: ownerId + '/file-1.webp',
  byteLength: bytes.byteLength,
  sha256: sha256(bytes),
}
const photo: BoardPhoto = {
  ...base('item-1'),
  month: '2027-05',
  kind: 'photo',
  mediaId: media.id,
  alt: 'Synthetic café • May',
  frame: { cx: 0.5, cy: 0.4, width: 0.6, height: 0.6 },
  rotationDeg: 17,
  layer: 0,
  crop: { focalX: 0.2, focalY: 0.1, zoom: 1.5 },
}
const pending: OutboxRecord = {
  ...base(op),
  sequence: 1,
  dependencies: [],
  state: 'pending',
  attempts: 0,
  nextAttemptAt: null,
  leaseEpoch: null,
  lastFailure: null,
  acknowledgedAt: null,
  batch: {
    protocol: 1,
    ownerId,
    deviceId,
    opId: op,
    requiredMediaIds: [media.id],
    changes: [
      { store: 'boardMedia', row: media, intent: 'put', base: { kind: 'known', serverRevision: 0 } },
      { store: 'boardItems', row: photo, intent: 'put', base: { kind: 'known', serverRevision: 0 } },
    ],
  },
}

async function source(t: TestContext) {
  const db = await openPlanner({ purpose: 'diagnostics', ownerId, deviceId, mode: 'linked' }, () => now)
  t.after(async () => {
    await db.delete()
  })
  await db.transaction(
    'rw',
    [db.workspaces, db.boardItems, db.boardMedia, db.boardBlobs, db.outbox],
    async () => {
      await db.workspaces.update(ownerId, { syncEnabled: true, nextSequence: 2 })
      await db.boardMedia.add(media)
      await db.boardItems.add(photo)
      await db.boardBlobs.add({ ...base(media.id), bytes: new Blob([bytes], { type: media.mime }) })
      await db.outbox.add(pending)
    },
  )
  return db
}

function reseal(b: BackupV1) {
  b.contentSha256 = fingerprint(b)
  return JSON.stringify(b)
}

test('Backup • complete JSON round-trip restores all portable stores and exact bytes in empty staging', async (t) => {
  const db = await source(t)
  const exported = await fixtureExport(db, now)
  const b = inspectFixture(JSON.stringify(exported), ownerId)
  assert.deepEqual(b, exported)
  assert.equal(b.completeness, 'complete')
  assert.equal(b.counts.monthlyTargets, 12)
  assert.equal(b.counts.boardItems, 1)
  assert.deepEqual(b.missingMediaIds, [])
  assert.deepEqual(Object.keys(b.rows).sort(), [...stores].sort())
  assert.ok(!('outbox' in b.rows) && !('boardBlobs' in b.rows) && !('workspaces' in b.rows))
  const target = await openPlanner({ purpose: 'staging', ownerId, deviceId, mode: 'linked' }, () => now)
  t.after(async () => {
    await target.delete()
  })
  const asset = b.assets[0]
  assert.ok(asset)
  const blob = new Blob([Buffer.from(asset.base64, 'base64')], { type: media.mime })
  await target.transaction('rw', [...stores.map((k) => target.store(k)), target.boardBlobs], async () => {
    for (const k of stores) await target.store(k).bulkAdd(b.rows[k])
    await target.boardBlobs.add({ ...base(asset.mediaId), bytes: blob })
  })
  for (const k of stores) assert.deepEqual(await target.store(k).toArray(), b.rows[k], k)
  const restored = await target.boardBlobs.get(media.id)
  assert.ok(restored)
  assert.deepEqual(Buffer.from(await restored.bytes.arrayBuffer()), bytes)
  assert.deepEqual(await target.boardItems.get(photo.id), photo)
  assert.equal(await target.outbox.count(), 0)
  assert.deepEqual(await db.outbox.get(op), pending)
})

test('Backup • partial export explicitly lists every missing file and keeps its placement', async (t) => {
  const db = await source(t)
  await db.boardBlobs.delete(media.id)
  const b = inspectFixture(JSON.stringify(await fixtureExport(db, now)), ownerId)
  assert.equal(b.completeness, 'partial')
  assert.deepEqual(b.assets, [])
  assert.deepEqual(b.missingMediaIds, [media.id])
  assert.deepEqual(b.rows.boardItems, [photo])
  assert.throws(() => inspectFixture(reseal({ ...b, completeness: 'complete' }), ownerId), /Completeness/)
  assert.throws(() => inspectFixture(reseal({ ...b, missingMediaIds: [] }), ownerId), /inventory/)
})

test('Backup • schema, identity and integrity failures are rejected before any write', async (t) => {
  const db = await source(t)
  const b = await fixtureExport(db, now)
  const encoded = JSON.stringify(b)
  assert.throws(() => inspectFixture(encoded.slice(0, -1), ownerId), SyntaxError)
  assert.throws(() => inspectFixture(encoded, 'wrong-owner'), /owner mismatch/)
  assert.throws(() => inspectFixture(encoded.replace('café', 'cafe'), ownerId), /Content digest/)
  assert.throws(() => inspectFixture(JSON.stringify({ ...b, version: 2 }), ownerId), /Backup schema/)
  const invalid = (change: (copy: BackupV1) => void, reason: RegExp) => {
    const copy = structuredClone(b)
    change(copy)
    assert.throws(() => inspectFixture(reseal(copy), ownerId), reason)
  }
  invalid((copy) => {
    Object.assign(copy.rows, { outbox: [pending] })
  }, /Backup schema/)
  invalid((copy) => {
    Object.assign(copy.rows.boardItems[0]!, { outbox: pending })
  }, /Backup schema/)
  invalid((copy) => {
    copy.rows.boardItems[0]!.ownerId = 'another-owner'
  }, /owner mismatch/)
  invalid((copy) => {
    copy.rows.boardItems.push(photo)
    copy.counts.boardItems++
  }, /Duplicate row/)
  invalid((copy) => {
    copy.counts.boardItems++
  }, /Count for boardItems/)
  invalid((copy) => {
    copy.rows.boardItems[0] = { ...photo, mediaId: 'absent' }
  }, /Missing media reference/)
  invalid((copy) => {
    copy.assets.push(copy.assets[0]!)
  }, /Duplicate or unexpected asset/)
  invalid((copy) => {
    copy.assets[0]!.base64 += '!'
  }, /Invalid base64/)
  invalid((copy) => {
    copy.assets[0]!.base64 = Buffer.alloc(bytes.length).toString('base64')
  }, /Asset digest/)
  assert.deepEqual(await fixtureExport(db, now), b)
  assert.deepEqual(await db.outbox.get(op), pending)
})

test('Backup • injected restore failure rolls back board, bytes, workspace and pending work', async (t) => {
  const db = await source(t)
  const original = await fixtureExport(db, now)
  const before = await db.assertReady(ownerId)
  const candidate = structuredClone(original)
  candidate.rows.boardItems[0] = { ...photo, rotationDeg: 19, revision: 2, lastOpId: 'restore-2' }
  const checked = inspectFixture(reseal(candidate), ownerId)
  await assert.rejects(
    db.transaction('rw', [db.workspaces, db.boardItems, db.boardBlobs, db.outbox], async () => {
      await db.workspaces.update(ownerId, { access: 'restoring' })
      await db.boardItems.put(checked.rows.boardItems[0]!)
      // Simulate a failure after even local pending state has been touched.
      await db.outbox.update(op, { state: 'conflict' })
      await db.boardBlobs.delete(media.id)
      throw new Error('Injected restore fault')
    }),
    /Injected restore fault/,
  )
  db.close()
  await db.open()
  assert.deepEqual(await db.assertReady(ownerId), before)
  assert.deepEqual(await db.outbox.toArray(), [pending])
  assert.deepEqual(await fixtureExport(db, now), original)
})
