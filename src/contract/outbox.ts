import type {
  Id,
  Instant,
  OutboxRecord,
  SyncAck,
  SyncBatch,
  Workspace,
  SenderLease,
  RecordRef,
} from '../types/planner.js'

const ref = (r: RecordRef) => JSON.stringify([r.store, r.id])
function requireValue(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason)
}
function time(at: Instant) {
  const value = Date.parse(at)
  requireValue(Number.isFinite(value) && new Date(value).toISOString() === at, 'Invalid UTC instant')
  return value
}

/** Pure dispatch decision after shape validation, in a transaction holding the current lease.
 * Only a foreground authorisation check may clear an auth hold. No networking here. */
export function dispatchable(
  record: OutboxRecord,
  ws: Workspace,
  lease: SenderLease,
  at: Instant,
  authOwner: Id | null,
  acknowledged: ReadonlySet<Id>,
  uploaded: ReadonlySet<Id>,
): boolean {
  const batch = record.batch
  requireValue(
    ws.id === ws.ownerId &&
      ws.ownerId === record.ownerId &&
      ws.deviceId === batch.deviceId &&
      batch.ownerId === ws.ownerId &&
      record.id === batch.opId &&
      lease.ownerId === ws.ownerId &&
      !record.deletedAt &&
      !ws.deletedAt,
    'Foreign or deleted operation',
  )
  requireValue(
    Number.isSafeInteger(record.sequence) && record.sequence > 0 && record.sequence < ws.nextSequence,
    'Bad order',
  )
  const now = time(at)
  if (
    ws.mode !== 'linked' ||
    !ws.syncEnabled ||
    ws.access !== 'ready' ||
    authOwner !== ws.ownerId ||
    lease.deletedAt ||
    time(lease.expiresAt) <= now ||
    !['pending', 'retry'].includes(record.state) ||
    (record.nextAttemptAt && time(record.nextAttemptAt) > now)
  )
    return false
  if (
    record.dependencies.some((id) => !acknowledged.has(id)) ||
    batch.requiredMediaIds.some((id) => !uploaded.has(id))
  )
    return false
  const seen = new Set<string>()
  requireValue(batch.changes.length > 0, 'Empty batch')
  for (const change of batch.changes) {
    const id = ref({ store: change.store, id: change.row.id })
    requireValue(
      !seen.has(id) &&
        change.row.ownerId === ws.ownerId &&
        change.row.lastOpId === batch.opId &&
        (change.intent === 'tombstone') === (change.row.deletedAt !== null),
      'Duplicate, foreign or invalid change',
    )
    seen.add(id)
    if (change.base.kind === 'after') return false
    requireValue(
      Number.isSafeInteger(change.base.serverRevision) && change.base.serverRevision >= 0,
      'Bad base',
    )
  }
  return true
}

/** One version per changed logical record. A late response cannot clear a newer claim. */
export function validateAck(batch: SyncBatch, ack: SyncAck): void {
  requireValue(ack.ownerId === batch.ownerId && ack.opId === batch.opId, 'Unexpected acknowledgement')
  time(ack.serverTime)
  const expected = new Map<string, number>()
  for (const c of batch.changes) {
    requireValue(c.row.ownerId === batch.ownerId && c.base.kind === 'known', 'Unresolved batch')
    const key = ref({ store: c.store, id: c.row.id })
    requireValue(!expected.has(key), 'Duplicate change')
    expected.set(key, c.base.serverRevision + 1)
  }
  for (const r of ack.revisions) {
    const key = ref(r)
    requireValue(
      Number.isSafeInteger(r.serverRevision) &&
        r.serverRevision > 0 &&
        expected.get(key) === r.serverRevision,
      'Unexpected revision',
    )
    expected.delete(key)
  }
  requireValue(!expected.size && batch.changes.length > 0, 'Incomplete acknowledgement')
}

export function retryAt(failedAt: Instant, consecutiveFailures: number, randomUnit: number): Instant {
  requireValue(
    Number.isSafeInteger(consecutiveFailures) &&
      consecutiveFailures >= 1 &&
      randomUnit >= 0 &&
      randomUnit <= 1,
    'Bad backoff input',
  )
  const maxMs = Math.min(300000, 2000 * 2 ** Math.min(8, consecutiveFailures - 1))
  return new Date(time(failedAt) + Math.round(maxMs * (0.5 + 0.5 * randomUnit))).toISOString()
}
