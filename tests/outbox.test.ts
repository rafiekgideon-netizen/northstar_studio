import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRow } from '../src/db/planner-db.js'
import type { OutboxRecord, SyncAck, Workspace, SenderLease } from '../src/types/planner.js'
import { dispatchable, retryAt, validateAck } from '../src/contract/outbox.js'

const at = '2027-06-01T15:00:00.000Z'
const base = makeRow('sample', 'op', at, 'op')
const ws: Workspace = {
  ...base,
  id: 'sample',
  deviceId: 'test',
  mode: 'linked',
  syncEnabled: true,
  access: 'ready',
  nextSequence: 2,
  seedVersion: 1,
  pullCursor: null,
  lastAckAt: null,
  lastPullAt: null,
}
const lease: SenderLease = {
  ...base,
  id: 'lease',
  holderId: 'tab',
  epoch: 2,
  expiresAt: '2027-06-01T15:00:30.000Z',
}
const q: OutboxRecord = {
  ...base,
  sequence: 1,
  dependencies: ['prior'],
  state: 'pending',
  attempts: 0,
  nextAttemptAt: null,
  leaseEpoch: null,
  lastFailure: null,
  acknowledgedAt: null,
  batch: {
    protocol: 1,
    deviceId: 'test',
    ownerId: 'sample',
    opId: 'op',
    requiredMediaIds: ['picture'],
    changes: [
      {
        store: 'boardItems',
        intent: 'put',
        base: { kind: 'known', serverRevision: 8 },
        row: {
          ...base,
          id: 'place',
          month: '2027-06',
          kind: 'photo',
          mediaId: 'picture',
          alt: 'Test',
          crop: { focalX: 0.5, focalY: 0.5, zoom: 1 },
          frame: { cx: 0.5, cy: 0.5, width: 0.4, height: 0.4 },
          layer: 0,
          rotationDeg: 17,
        },
      },
    ],
  },
}
const ack: SyncAck = {
  ownerId: 'sample',
  opId: 'op',
  serverTime: at,
  revisions: [{ store: 'boardItems', id: 'place', serverRevision: 9 }],
}
test('A07/A09 · pending intents wait for same owner, lease, media, ordering and retry time', () => {
  const deps = new Set(['prior']),
    files = new Set(['picture'])
  assert.ok(dispatchable(q, ws, lease, at, 'sample', deps, files))
  assert.equal(dispatchable(q, ws, lease, at, 'other', deps, files), false)
  assert.equal(dispatchable(q, ws, lease, at, null, deps, files), false)
  assert.equal(dispatchable(q, ws, lease, at, 'sample', deps, new Set()), false)
  assert.equal(dispatchable(q, ws, lease, at, 'sample', new Set(), files), false)
  assert.equal(dispatchable(q, ws, lease, lease.expiresAt, 'sample', deps, files), false)
  assert.equal(
    dispatchable(
      { ...q, state: 'retry', nextAttemptAt: retryAt(at, 1, 0) },
      ws,
      lease,
      at,
      'sample',
      deps,
      files,
    ),
    false,
  )
  assert.equal(retryAt(at, 999, 1), '2027-06-01T15:05:00.000Z')
  assert.equal(dispatchable({ ...q, state: 'acknowledged' }, ws, lease, at, 'sample', deps, files), false)
  assert.throws(() => dispatchable({ ...q, ownerId: 'foreign' }, ws, lease, at, 'sample', deps, files))
})
test('A07 · lost reply can reuse the same acknowledgement, partial and foreign replies fail', () => {
  validateAck(q.batch, ack)
  validateAck(q.batch, structuredClone(ack))
  assert.throws(() => validateAck(q.batch, { ...ack, ownerId: 'foreign' }))
  assert.throws(() => validateAck(q.batch, { ...ack, revisions: [] }))
  assert.throws(() => validateAck(q.batch, { ...ack, revisions: [...ack.revisions, ...ack.revisions] }))
  assert.throws(() =>
    validateAck(q.batch, { ...ack, revisions: [{ store: 'boardItems', id: 'place', serverRevision: 12 }] }),
  )
})
