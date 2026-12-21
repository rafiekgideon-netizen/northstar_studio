import { Dexie } from 'dexie'
import { makeRow, ownerCheck } from '@/db/planner-db'
import { retryAt, validateAck } from '@/contract/outbox'
import type { SyncAck, SyncBatch, Row, SenderLease, Workspace, BoardMedia } from '@/types/planner'
import { identity } from './model'
import { withRenewal, statusOf, ResponseFailure, requestSignal } from './durable-auth'
import type { DurableRepository } from './durable'
import {
  check,
  guardRecord,
  changedKeys,
  relatedKeys,
  utc,
  sha,
  canon,
  queue,
  unsent,
  heads,
  disputes,
  readSession,
  requireWorkspace,
  portableStores,
  invalidatePreview,
  ref,
  type Queued,
  type RecordValue,
  type Dispute,
  type Head,
  type DurableDatabase,
} from './durable-data'

export type SyncStatus = {
  pending: number
  conflicts: number
  lastSync: string | null
  state: 'local' | 'auth' | 'conflict' | 'pending' | 'synced' | 'offline'
  groups: string[]
}
type Pull = {
  ownerId: string
  after: string | null
  next: string
  hasMore: boolean
  batches: { opId: string; changes: { record: RecordValue; serverRevision: number }[] }[]
}
const locked: SyncStatus = { pending: 0, conflicts: 0, lastSync: null, state: 'auth', groups: [] }
const label = (store: string) => store === 'plannerExtensions'
  ? 'planner details'
  : store.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()

async function pendingRows(db: DurableDatabase) {
  return unsent(db).sortBy('sequence')
}
export async function syncStatus(repo: DurableRepository): Promise<SyncStatus> {
  if (!repo.active) return locked
  const db = repo.db
  return db.transaction('r', [db.workspaces, db.outbox, db.conflicts], async () => {
    const ws = await requireWorkspace(db, false)
    if (ws.access === 'signedOut') return locked
    const outbox = await pendingRows(db)
    const open = await disputes(db)
      .toCollection()
      .filter((r) => !r.resolutionOpId)
      .toArray()
    const pending = outbox.length
    const conflicts = open.length + outbox.filter((r) => r.state === 'conflict').length
    const state: SyncStatus['state'] =
      ws.mode === 'local'
        ? 'local'
        : ws.access !== 'ready' || conflicts
          ? 'conflict'
          : outbox.some((r) => r.state === 'auth')
            ? 'auth'
            : globalThis.navigator?.onLine === false
              ? 'offline'
              : pending || !ws.lastPullAt
                ? 'pending'
                : 'synced'
    const groups = outbox.map((q) => {
      const kinds = Array.from(
        new Set(q.batch.changes.map((c) => label(c.store))),
      )
      return (
        'Change ' +
        q.sequence +
        ' · ' +
        (q.batch.snapshot ? 'Planner copy' : kinds.join(', ')) +
        ' · ' +
        (q.state === 'conflict' ? 'Needs review' : q.state === 'retry' ? 'Retry due' : q.state)
      )
    })
    const blocked = Array.from(new Set(open.map((x) => label(x.store))))
    if (blocked.length) groups.push('Both versions kept for review · ' + blocked.join(', '))
    if (ws.access === 'review') groups.push('Review restored changes before sending them.')
    return { state, pending, conflicts, groups, lastSync: ws.lastPullAt }
  })
}

async function request<T>(repo: DurableRepository, body?: object): Promise<T> {
  return withRenewal(repo, async () => {
    const response = await fetch('/api/planner' + (body ? '' : '?action=account'), {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: requestSignal(repo),
      headers: body ? { 'Content-Type': 'application/json', 'X-Northstar': '1' } : { 'X-Northstar': '1' },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!response.ok) throw new ResponseFailure(response.status)
    if (!response.headers.get('content-type')?.includes('application/json')) throw new ResponseFailure(401)
    const payload = await response.json()
    if (!repo.active || payload.ownerId !== repo.db.workspace.ownerId) throw new ResponseFailure(403)
    return payload as T
  })
}
const expiry = () => new Date(Date.now() + 30000).toISOString()
async function acquire(repo: DurableRepository) {
  const db = repo.db
  return db.transaction('rw', [db.workspaces, db.senderLeases], async () => {
    const ws = await requireWorkspace(db, false)
    if (!repo.active || ws.access !== 'ready' || ws.mode !== 'linked' || !ws.syncEnabled) return null
    const old = await db.senderLeases.get(ws.ownerId)
    if (old && old.expiresAt > utc()) return null
    const holderId = identity()
    const lease: SenderLease = {
      ...makeRow(ws.ownerId, ws.ownerId, utc(), holderId),
      holderId,
      epoch: (old?.epoch ?? 0) + 1,
      expiresAt: expiry(),
    }
    await db.senderLeases.put(lease)
    return lease
  })
}
async function fenced(repo: DurableRepository, lease: SenderLease): Promise<Workspace> {
  const ws = await requireWorkspace(repo.db)
  const current = await repo.db.senderLeases.get(ws.ownerId)
  check(
    repo.active &&
      ws.mode === 'linked' &&
      ws.syncEnabled &&
      current &&
      current.ownerId === ws.ownerId &&
      current.holderId === lease.holderId &&
      current.epoch === lease.epoch &&
      current.expiresAt > utc(),
    'Another tab took over delivery.',
  )
  return ws
}
async function heartbeat(repo: DurableRepository, lease: SenderLease, finish = false) {
  const db = repo.db
  if (!repo.active) return
  await db.transaction('rw', [db.senderLeases, db.workspaces], async () => {
    const ws = await fenced(repo, lease)
    await db.senderLeases.update(ws.ownerId, { expiresAt: finish ? utc() : expiry() })
  })
}

async function claim(repo: DurableRepository, lease: SenderLease, retry: boolean) {
  const db = repo.db
  return db.transaction('rw', [db.workspaces, db.senderLeases, db.outbox, db.remoteHeads], async () => {
    const ws = await fenced(repo, lease)
    const entries = await pendingRows(db)
    for (const q of entries) {
      const b = q.batch
      check(
        q.ownerId === ws.ownerId &&
          b.ownerId === ws.ownerId &&
          b.deviceId === ws.deviceId &&
          b.opId === q.id &&
          b.changes.length &&
          q.sequence > 0 &&
          q.sequence < ws.nextSequence &&
          !q.deletedAt,
        'Invalid pending change.',
      )
      if (q.state === 'conflict' || q.leaseEpoch === lease.epoch) continue
      if (q.nextAttemptAt && q.nextAttemptAt > utc() && !retry) continue
      const required = await queue(db).bulkGet(q.dependencies)
      if (required.some((item) => item?.state !== 'acknowledged' || item.ownerId !== ws.ownerId)) continue
      check(
        (await Dexie.waitFor(sha(canon(b)))) === q.digest,
        'Pending change failed integrity verification.',
      )
      let updated = false
      for (const c of b.changes) {
        ownerCheck(c.row.ownerId, ws.ownerId)
        check(
          portableStores.includes(c.store) &&
            (b.snapshot || c.row.lastOpId === q.id) &&
            (c.intent === 'tombstone') === (c.row.deletedAt !== null),
          'Invalid queued record.',
        )
        if (c.base.kind === 'after') {
          const head = await heads(db).get(ref(c.store, c.row.id))
          check(
            !q.attempts && head && head.lastRemoteOpId === c.base.opId && head.serverRevision > 0,
            'The prior change was not confirmed.',
          )
          c.base = { kind: 'known', serverRevision: head.serverRevision }
          updated = true
        }
      }
      if (updated) q.digest = await Dexie.waitFor(sha(canon(b)))
      q.leaseEpoch = lease.epoch
      q.attempts++
      q.state = 'sending'
      q.nextAttemptAt = null
      await queue(db).put(q)
      return q
    }
    return null
  })
}
async function checkClaim(repo: DurableRepository, lease: SenderLease, claimed: Queued) {
  const ws = await fenced(repo, lease)
  const q = await queue(repo.db).get(claimed.id)
  check(
    q &&
      q.ownerId === ws.ownerId &&
      q.id === claimed.batch.opId &&
      q.state === 'sending' &&
      q.leaseEpoch === lease.epoch &&
      q.digest === claimed.digest &&
      canon(q.batch) === canon(claimed.batch),
    'The delivery is no longer current.',
  )
  return q
}

async function acknowledge(repo: DurableRepository, lease: SenderLease, claimed: Queued, ack: SyncAck) {
  // The locked v1 verifier compares owner, op, complete record set and every exact
  // server revision. V2 only extends the list of store names it traverses.
  validateAck(claimed.batch as unknown as SyncBatch, ack)
  const hashes = await Promise.all(claimed.batch.changes.map((c) => sha(canon(c.row))))
  const db = repo.db
  await db.transaction('rw', db.tables, async () => {
    const q = await checkClaim(repo, lease, claimed)
    const at = utc()
    const all = await heads(db).bulkGet(q.batch.changes.map((c) => ref(c.store, c.row.id)))
    for (const [i, c] of q.batch.changes.entries()) {
      const head = all[i]
      check(
        head &&
          head.ownerId === q.ownerId &&
          c.base.kind === 'known' &&
          c.base.serverRevision === head.serverRevision,
        'The delivery heads changed.',
      )
      head.serverRevision++
      head.localRevisionAtAck = c.row.revision
      head.lastDigest = hashes[i]
      head.lastRemoteOpId = q.id
      head.updatedAt = at
      if (head.pendingTailId === q.id) head.pendingTailId = null
    }
    await heads(db).bulkPut(all as Head[])
    for (const id of q.batch.requiredMediaIds)
      if ((await db.boardTransfers.get(id))?.operationId === q.id)
        await db.boardTransfers.update(id, { state: 'complete', failure: null, acknowledgedAt: at })
    await queue(db).put({
      ...q,
      state: 'acknowledged',
      lastFailure: null,
      acknowledgedAt: at,
      leaseEpoch: null,
    })
    await db.workspaces.update(q.ownerId, { lastAckAt: at })
  })
}

async function failed(repo: DurableRepository, lease: SenderLease, claimed: Queued, error: unknown) {
  const code = statusOf(error)
  const db = repo.db
  await db.transaction('rw', db.tables, async () => {
    const q = await checkClaim(repo, lease, claimed)
    const auth = code === 401 || code === 403
    const conflict = [400, 409, 413, 415, 422].includes(code)
    q.state = auth ? 'auth' : conflict ? 'conflict' : 'retry'
    q.lastFailure = auth
      ? 'auth'
      : code === 409
        ? 'stale'
        : conflict
          ? 'validation'
          : q.batch.requiredMediaIds.length
            ? 'media'
            : 'network'
    q.nextAttemptAt = q.state === 'retry' ? retryAt(utc(), q.attempts, Math.random()) : null
    for (const id of q.batch.requiredMediaIds) {
      if ((await db.boardTransfers.get(id))?.operationId !== q.id) continue
      await db.boardTransfers.update(id, {
        state: 'failed',
        failure: auth ? 'auth' : conflict ? 'conflict' : 'offline',
      })
    }
    await queue(db).put(q)
  })
}
async function transfer(repo: DurableRepository, lease: SenderLease, q: Queued) {
  const db = repo.db
  for (const id of q.batch.requiredMediaIds) {
    const { uploadMedia } = await import('../../backend/client/media')
    // A subsequent edit may already have tombstoned the live row. The
    // earlier upload must still use its own verified metadata and bytes.
    const frozen = q.batch.changes.find((c) => c.store === 'boardMedia' && c.row.id === id)
    const meta = frozen ? (frozen.row as BoardMedia) : await db.readOwned(q.ownerId, 'boardMedia', id)
    const blob = await db.readOwned(q.ownerId, 'boardBlobs', id)
    check(
      meta &&
        !meta.deletedAt &&
        meta.ownerId === q.ownerId &&
        blob &&
        (await sha(blob.bytes)) === meta.sha256,
      'Waiting for a verified copy of this photo.',
    )
    await fenced(repo, lease)
    await withRenewal(repo, () => uploadMedia(meta, blob.bytes, requestSignal(repo, 120_000)))
  }
  await fenced(repo, lease)
  const ack = await request<SyncAck>(repo, { action: 'push', batch: q.batch })
  await acknowledge(repo, lease, q, ack)
}

const financial = new Set([
  'budgetMonths',
  'incomePlans',
  'incomeReceipts',
  'budgetCategories',
  'allocations',
  'billRules',
  'bills',
  'expenses',
  'refunds',
  'reserveSnapshots',
  'reserveTransfers',
  'runwayScenarios',
  'clients',
  'agreements',
  'goalResults',
  'monthlyTargets',
  'targetRevisions',
  'cashReversals',
  'reallocations',
])
// Two devices can independently mint different UUIDs for the same business
// key. Detect conflicts before a unique index throws and strands the cursor.
// Only unconfirmed changes participate. Completed, deliberate transactions
// from another device are still delivered exactly as approved.
function businessKeys(db: DurableDatabase, { store, row }: RecordValue) {
  const keys: string[] = []
  for (const index of db.table(store).schema.indexes) {
    if (!index.unique || !index.keyPath) continue
    const value: unknown = Dexie.getByKeyPath(row, index.keyPath)
    if (value == null || (Array.isArray(value) && value.some((v) => v == null))) continue
    keys.push(JSON.stringify([store, index.name, value]))
  }
  if (store === 'agreements' && 'reference' in row && typeof row.reference === 'string')
    keys.push(
      JSON.stringify([
        store,
        'reference',
        row.reference
          .normalize('NFKC')
          .toUpperCase()
          .replace(/[^\p{Letter}\p{Number}]/gu, ''),
      ]),
    )
  if (store === 'goalResults' && 'agreementId' in row)
    keys.push(JSON.stringify([store, 'agreement', row.agreementId]))
  return keys
}

async function reviewIndex(db: DurableDatabase) {
  const held = new Set<string>()
  const remember = (v: RecordValue) => {
    for (const key of changedKeys(v)) held.add(key)
  }
  for (const d of await disputes(db)
    .filter((d) => !d.resolutionOpId)
    .toArray()) {
    if (d.remote) remember(d.remote)
    if (d.local) remember(d.local)
  }
  const pending = new Map<string, { row: Row; opId: string }>()
  for (const q of await pendingRows(db)) {
    for (const change of q.batch.changes) {
      if (q.state === 'conflict') remember(change)
      for (const key of businessKeys(db, change)) pending.set(key, { row: change.row, opId: q.id })
    }
  }
  return {
    remember,
    blocked: (v: RecordValue) => Array.from(relatedKeys(v)).some((k) => held.has(k)),
    duplicate(v: RecordValue) {
      for (const key of businessKeys(db, v)) {
        const candidate = pending.get(key)
        if (candidate && candidate.row.id !== v.row.id) return candidate
      }
    },
  }
}

async function receive(repo: DurableRepository, lease: SenderLease, page: Pull): Promise<boolean> {
  const db = repo.db,
    owner = db.workspace.ownerId
  check(
    page.ownerId === owner &&
      typeof page.next === 'string' &&
      page.next &&
      typeof page.hasMore === 'boolean' &&
      Array.isArray(page.batches) &&
      page.batches.length <= 32 &&
      (!page.hasMore || page.next !== page.after),
    'Invalid delivery page.',
  )
  const digests = new Map<Row, string>()
  for (const b of page.batches) {
    check(
      /^[\w:-]{1,256}$/.test(b.opId) &&
        Array.isArray(b.changes) &&
        b.changes.length > 0 &&
        b.changes.length <= 4096,
      'Invalid change group.',
    )
    const seen = new Set<string>()
    for (const {
      record: { store, row },
      serverRevision,
    } of b.changes) {
      const key = ref(store, row.id)
      check(
        portableStores.includes(store) &&
          row.ownerId === owner &&
          /^[\w:-]{1,256}$/.test(row.id) &&
          Number.isSafeInteger(serverRevision) &&
          serverRevision > 0 &&
          Number.isSafeInteger(row.revision) &&
          row.revision > 0 &&
          !seen.has(key),
        'Invalid, foreign or repeated change.',
      )
      guardRecord({ store, row }, owner)
      seen.add(key)
      digests.set(row, await sha(canon(row)))
    }
  }
  return db.transaction('rw', db.tables, async () => {
    const ws = await fenced(repo, lease)
    check(ws.pullCursor === page.after, 'The cursor moved in another tab.')
    let changed = false
    const review = await reviewIndex(db)
    for (const b of page.batches) {
      const updated: {
        record: RecordValue
        serverRevision: number
        prior?: Head
        match?: { row: Row; opId: string }
      }[] = []
      let overlap = false
      for (const { record, serverRevision } of b.changes) {
        const { store, row } = record
        const prior = await heads(db).get(ref(store, row.id))
        if (prior && serverRevision <= prior.serverRevision) {
          if (serverRevision === prior.serverRevision) {
            // Some v1 devices retained only the prior acknowledgement identity.
            if (
              !prior.lastDigest &&
              prior.lastRemoteOpId === b.opId &&
              prior.localRevisionAtAck === row.revision
            ) {
              await heads(db).put({ ...prior, lastDigest: digests.get(row) })
            } else
              check(
                prior.lastRemoteOpId === b.opId && prior.lastDigest === digests.get(row),
                'Changed replay.',
              )
          }
          continue
        }
        const match = prior?.pendingTailId ? undefined : review.duplicate(record)
        if (
          match ||
          review.blocked(record) ||
          prior?.pendingTailId ||
          serverRevision !== (prior?.serverRevision ?? 0) + 1 ||
          (await disputes(db)
            .where('[ownerId+store+recordId]')
            .equals([owner, store, row.id])
            .filter((r) => !r.resolutionOpId)
            .count())
        )
          overlap = true
        updated.push({ record, serverRevision, prior, match })
      }
      const now = utc()
      if (!updated.length) continue
      if (overlap) {
        for (const { record, serverRevision, prior, match } of updated) {
          review.remember(record)
          const { store, row } = record
          const disputed = await disputes(db)
            .where('[ownerId+store+recordId]')
            .equals([owner, store, row.id])
            .filter((v) => v.remoteRevision === serverRevision && !v.resolutionOpId)
            .first()
          if (disputed) {
            check(
              disputed.lastOpId === b.opId && canon(disputed.remote) === canon(record),
              'Changed conflict replay.',
            )
            continue
          }
          const local = match?.row ?? (await db.table<Row, string>(store).get(row.id))
          const localOperationId = match?.opId ?? prior?.pendingTailId ?? null
          const money =
            financial.has(store) || (store === 'plannerExtensions' && ['finance', 'imports'].includes(row.id))
          const conflict: Dispute = {
            ...makeRow(owner, identity(), now, b.opId),
            store,
            recordId: row.id,
            localOperationId,
            local: local ? { store, row: local } : null,
            remote: record,
            remoteRevision: serverRevision,
            cause: match
              ? 'duplicate'
              : money
                ? 'finance'
                : row.deletedAt || local?.deletedAt
                  ? 'deleteEdit'
                  : 'sameField',
            resolutionOpId: null,
          }
          await disputes(db).add(conflict)
          if (localOperationId)
            await queue(db).update(localOperationId, {
              state: 'conflict',
              lastFailure: match ? 'duplicate' : 'stale',
            })
        }
        continue
      }
      for (const {
        record: { store, row },
        serverRevision,
      } of updated) {
        await db.table<Row, string>(store).put(row)
        await heads(db).put({
          ...makeRow(owner, ref(store, row.id), now, b.opId),
          store,
          recordId: row.id,
          serverRevision,
          localRevisionAtAck: row.revision,
          lastRemoteOpId: b.opId,
          lastDigest: digests.get(row),
          pendingTailId: null,
        })
      }
      await invalidatePreview(
        db,
        updated.map((change) => change.record),
      )
      const receipt = await db.commits.get(b.opId)
      check(!receipt, 'A local operation reused this identifier.')
      await db.commits.add({
        ...makeRow(owner, b.opId, now, b.opId),
        source: 'pull',
        requestDigest: await Dexie.waitFor(sha(canon(b))),
        changes: [],
        reversesId: null,
      })
      ws.lastOpId = b.opId
      ws.revision++
      ws.updatedAt = now
      changed = true
    }
    ws.pullCursor = page.next
    if (!page.hasMore) ws.lastPullAt = utc()
    await db.workspaces.put(ws)
    if (changed) await readSession(db)
    return changed
  })
}

async function pull(repo: DurableRepository, lease: SenderLease) {
  const db = repo.db
  let rescanned = false
  for (;;) {
    const ws = await fenced(repo, lease)
    let page: Pull
    try {
      page = await request<Pull>(repo, { action: 'pull', after: ws.pullCursor })
    } catch (e) {
      if (statusOf(e) !== 410 || !ws.pullCursor || rescanned) throw e
      await db.transaction('rw', [db.workspaces, db.senderLeases], async () => {
        const current = await fenced(repo, lease)
        check(current.pullCursor === ws.pullCursor, 'Pull changed in another window.')
        await db.workspaces.update(ws.ownerId, { pullCursor: null })
      })
      rescanned = true
      continue
    }
    if (await receive(repo, lease, page)) await repo.refresh()
    if (!page.hasMore) break
  }
}

// The worker may wake a foreground client, never unlock an account on its own.
export async function syncNow(repo: DurableRepository, retry = false): Promise<SyncStatus> {
  if (!repo.active) return locked
  if (repo.db.workspace.mode === 'local' || globalThis.navigator?.onLine === false) return syncStatus(repo)
  const lease = await acquire(repo)
  if (!lease) {
    // The lease elects a writer. It cannot stand in for a session check on
    // another tab or delay a revocation after a suspended sender disappears.
    try {
      await request<{ ownerId: string }>(repo)
    } catch (error) {
      if (!repo.active) return locked
      if ([401, 403].includes(statusOf(error))) {
        await repo.lock()
        return locked
      }
      const current = await syncStatus(repo)
      return current.state === 'conflict' ? current : { ...current, state: 'offline' }
    }
    return syncStatus(repo)
  }
  const timer = setInterval(() => {
    void heartbeat(repo, lease).catch(() => undefined)
  }, 10000)
  let offline = false
  try {
    await request<{ ownerId: string }>(repo)
    for (;;) {
      const q = await claim(repo, lease, retry)
      if (!q) break
      try {
        await transfer(repo, lease, q)
      } catch (e) {
        if (!repo.active) return locked
        await failed(repo, lease, q, e)
        if ([400, 409, 413, 415, 422].includes(statusOf(e))) continue
        throw e
      }
    }
    // Do not mistake the echo of a lost response for another device's write.
    const pending = await pendingRows(repo.db)
    if (!pending.some((q) => q.state === 'retry' || q.state === 'sending')) await pull(repo, lease)
  } catch (e) {
    if (!repo.active) return locked
    if ([401, 403].includes(statusOf(e))) {
      await repo.lock()
      return locked
    }
    offline = true
  } finally {
    clearInterval(timer)
    await heartbeat(repo, lease, true).catch(() => undefined)
  }
  const status = await syncStatus(repo)
  return offline && status.state !== 'conflict' ? { ...status, state: 'offline' } : status
}
