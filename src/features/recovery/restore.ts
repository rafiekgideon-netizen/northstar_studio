import { Dexie } from 'dexie'
import { makeRow, type PlannerDatabase } from '@/db/planner-db'
import { identity } from '@/session/model'
import {
  allRecords,
  canon,
  heads,
  queue,
  ref,
  portableStores,
  readSession,
  requireWorkspace,
  utc,
} from '@/session/durable-data'
import type { RecoveryPoint, Row, Workspace } from '@/types/planner'
import { base64, canonical, expectSafe, fingerprint, fromBase64, problem, sha, stores } from './codec'
import { totals, type Preview, readPortable, reviewDigest } from './portable'
import { exclusive } from './temporary'
import type { BackupV2 } from './format'

interface Checkpoint extends RecoveryPoint {
  expected: string
  initialRevision: number
  originalAccess: Workspace['access']
  differences: Record<string, number>
  pending: number
}
type Contents = Record<string, (Row & { bytes?: Blob })[]>
const points = (db: PlannerDatabase) => db.table<Checkpoint, string>('recoveryPoints')
const included = (db: PlannerDatabase) =>
  db.tables.filter((t) => t.name !== 'recoveryPoints').map((t) => t.name)
const order = (a: Row, b: Row) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
async function digest(b: BackupV2) {
  const rows = Object.fromEntries(stores.map((k) => [k, [...b.rows[k]].sort(order)]))
  const photos = b.assets.map((a) => [a.mediaId, a.sha256]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return sha(
    canonical([rows, [...b.extensions].sort(order), photos, [...b.missingMediaIds].sort(), totals(b)]),
  )
}
async function snapshot(db: PlannerDatabase) {
  const rows: Contents = {}
  for (const k of included(db)) rows[k] = await db.table(k).toArray()
  return rows
}
async function serialise(rows: Contents) {
  const data: Record<string, unknown[]> = {}
  for (const [k, items] of Object.entries(rows)) {
    data[k] = []
    for (const r of items) {
      data[k].push(
        r.bytes instanceof Blob ? { ...r, bytes: { mime: r.bytes.type, body: await base64(r.bytes) } } : r,
      )
    }
  }
  const image = new Blob([JSON.stringify(data)], { type: 'application/json' })
  return { image, sha256: await sha(image) }
}
async function unpack(db: PlannerDatabase, p: Checkpoint) {
  expectSafe(
    p.ownerId === db.workspace.ownerId && p.sha256 === (await sha(p.image)),
    'Rollback copy failed verification.',
  )
  const data = JSON.parse(await p.image.text())
  expectSafe(
    canonical(Object.keys(data).sort()) === canonical(included(db).sort()),
    'Rollback version does not match this planner.',
  )
  for (const k of included(db))
    for (const r of data[k]) {
      expectSafe(r.ownerId === p.ownerId, 'Unexpected backup owner.')
      if (['boardBlobs', 'boardThumbnails', 'boardPreviews'].includes(k))
        r.bytes = fromBase64(r.bytes.body, r.bytes.mime)
    }
  return data as Contents
}
async function writable(db: PlannerDatabase, p: Checkpoint) {
  const ws = await requireWorkspace(db, false)
  expectSafe(ws.access === 'restoring' && ws.lastOpId === p.id, 'Recovery changed. Reopen this workspace.')
  return ws
}
async function rollback(db: PlannerDatabase, p: Checkpoint, manual: boolean) {
  const before = await unpack(db, p)
  await db.transaction('rw', db.tables, async () => {
    const ws = await requireWorkspace(db, false)
    if (manual) {
      expectSafe(
        p.state === 'restored' &&
          ws.lastOpId === p.id &&
          ws.revision === p.initialRevision + 1 &&
          (ws.mode === 'linked' ? ws.access === 'review' : ws.access === 'ready'),
        'The planner has changed since this restore. Save a new backup first.',
      )
    } else {
      await writable(db, p)
      if (ws.revision === p.initialRevision && (await points(db).get(p.id))?.state === 'prepared') {
        // No content was committed. A second bulk write can itself exhaust
        // storage. Release the hold and leave the untouched rows in place.
        const previous = before.workspaces[0] as Workspace
        expectSafe(
          previous?.id === ws.id && previous.revision === ws.revision && previous.access === 'ready',
          'Invalid rollback workspace.',
        )
        await db.workspaces.put(previous)
        await points(db).update(p.id, { state: 'rolledBack' })
        return
      }
    }
    // Never restore a stale sender lease over a newer epoch or undo sign-out.
    for (const k of included(db)) {
      if (['senderLeases', 'devicePreferences'].includes(k)) continue
      await db.table(k).clear()
      if (before[k].length) await db.table(k).bulkAdd(before[k])
    }
    const previous = await requireWorkspace(db, false)
    await db.workspaces.put({
      ...previous,
      revision: ws.revision + 1,
      updatedAt: utc(),
      lastOpId: identity(),
    })
    await readSession(db)
    await points(db).update(p.id, { state: 'rolledBack' })
  })
}
// Mirror the enqueue predicate against this browser's last confirmed heads.
// Newer server edits are detected by the conditional write, never guessed here.
async function cloudPreview(db: PlannerDatabase) {
  const { rows, remote, pending, available } = await db.transaction('r', db.tables, async () => {
    const rows = await allRecords(db)
    const remote = await heads(db).bulkGet(rows.map((r) => ref(r.store, r.row.id)))
    const pending = new Map((await queue(db).toArray()).map((q) => [q.id, q]))
    const available = new Set(await db.boardBlobs.toCollection().primaryKeys())
    return { rows, remote, pending, available }
  })
  const counts = { newRecords: 0, updates: 0, removals: 0, alreadyQueued: 0, unchanged: 0, missingUploads: 0 }
  for (const [i, { store, row }] of rows.entries()) {
    const prior = remote[i]
    if (prior?.pendingTailId) {
      const delivery = pending.get(prior.pendingTailId)
      const previous = delivery?.batch.changes.find((r) => r.store === store && r.row.id === row.id)
      if (previous && canon(previous.row) === canon(row)) {
        counts.alreadyQueued++
        continue
      }
    } else if (prior?.lastDigest === (await sha(canon(row)))) {
      counts.unchanged++
      continue
    }
    if (row.deletedAt) counts.removals++
    else {
      if (store === 'boardMedia' && !available.has(row.id)) counts.missingUploads++
      if (prior?.serverRevision || prior?.pendingTailId) counts.updates++
      else counts.newRecords++
    }
  }
  return counts
}
export async function latestPoint(db: PlannerDatabase) {
  const ws = await requireWorkspace(db, false)
  if (!['ready', 'review'].includes(ws.access)) return null
  const p = await points(db).get(ws.lastOpId)
  if (p?.state !== 'restored' || ws.revision !== p.initialRevision + 1) return null
  return { ...p, cloud: ws.mode === 'linked' ? await cloudPreview(db) : null }
}
export async function manualRollback(db: PlannerDatabase, id: string) {
  return exclusive(db.name + '-restore', async () => {
    const p = await latestPoint(db)
    expectSafe(p && p.id === id, 'This rollback is no longer current.')
    await rollback(db, p, true)
  })
}

async function finish(db: PlannerDatabase, p: Checkpoint) {
  const { backup } = await readPortable(db, true)
  expectSafe((await digest(backup)) === p.expected, 'Stored rows, balances or photos changed.')
  await db.transaction('rw', db.tables, async () => {
    const ws = await writable(db, p)
    expectSafe(
      ws.revision === p.initialRevision + 1 && (await points(db).get(p.id))?.state === 'verifying',
      'Recovery verification changed.',
    )
    await readSession(db)
    await db.workspaces.update(p.ownerId, { access: ws.mode === 'linked' ? 'review' : 'ready' })
    await points(db).update(p.id, { state: 'restored' })
    // Retain just the latest safe before-image after verification.
    for (const prior of await points(db).toArray()) if (prior.id !== p.id) await points(db).delete(prior.id)
  })
}
export async function verifyInterrupted(db: PlannerDatabase) {
  await exclusive(db.name + '-restore', async () => {
    const ws = await requireWorkspace(db, false)
    if (ws.access !== 'restoring') return
    const p = await points(db).get(ws.lastOpId)
    expectSafe(p && p.ownerId === ws.ownerId, 'Missing recovery point. Keep the browser data for recovery.')
    if (p.state === 'verifying') {
      // Do not declare a recovered planner safe with a damaged before-image.
      await unpack(db, p)
      try {
        await finish(db, p)
        return
      } catch {
        /* A reader must see the prior state or the fully verified candidate. */
      }
    }
    await rollback(db, p, false)
  })
}

export async function applyRestore(
  db: PlannerDatabase,
  preview: Preview,
  options: {
    confirm: boolean
    importOwner?: string
    signal?: AbortSignal
  },
) {
  options.signal?.throwIfAborted()
  const plan = structuredClone(preview)
  expectSafe(
    options.confirm &&
      db.workspace.ownerId === plan.owner &&
      (plan.incomingOwner === plan.owner || options.importOwner === plan.incomingOwner),
    'Confirm the import for this workspace.',
  )
  expectSafe(
    plan.data.sourceOwner === plan.owner &&
      plan.sealed === (await fingerprint(plan.data)) &&
      plan.reviewed === (await reviewDigest(plan)),
    'Review the backup again.',
  )
  const { signal } = options
  return exclusive(db.name + '-restore', async () => {
    signal?.throwIfAborted()
    const before = await db.transaction('r', db.tables, async () => {
      const ws = await requireWorkspace(db)
      expectSafe(ws.revision === plan.revision, 'A newer change arrived. Review this file again.')
      return snapshot(db)
    })
    const { image, sha256 } = await serialise(before)
    const estimate = await globalThis.navigator?.storage?.estimate?.()
    if (estimate?.quota !== undefined && estimate.usage !== undefined)
      expectSafe(
        estimate.quota - estimate.usage > image.size + new Blob([JSON.stringify(plan.data)]).size,
        'Not enough room for a rollback copy. Free space and try again.',
      )
    const id = identity(),
      at = utc()
    const point: Checkpoint = {
      ...makeRow(plan.owner, id, at, id),
      state: 'prepared',
      includesPending: true,
      image,
      sha256,
      mediaIds: before.boardBlobs.map((b) => b.id),
      expected: await digest(plan.data),
      initialRevision: plan.revision,
      originalAccess: 'ready',
      differences: plan.groups,
      pending: plan.pending,
    }
    await db.transaction('rw', db.tables, async () => {
      const ws = await requireWorkspace(db)
      const current = await snapshot(db)
      expectSafe(
        ws.revision === plan.revision && (await Dexie.waitFor(serialise(current))).sha256 === sha256,
        'Your planner or pending work changed. Check this backup again.',
      )
      expectSafe(
        !current.outbox.some((row) => 'state' in row && row.state === 'sending'),
        'Wait for the current delivery to finish before restoring.',
      )
      signal?.throwIfAborted()
      expectSafe(
        !current.conflicts.some((row) => 'resolutionOpId' in row && !row.resolutionOpId),
        'Resolve current sync conflicts before importing a backup.',
      )
      await points(db).add(point)
      await db.workspaces.update(plan.owner, { access: 'restoring', lastOpId: id })
      for (const lease of await db.senderLeases.toArray()) {
        await db.senderLeases.update(lease.id, { epoch: lease.epoch + 1, expiresAt: at })
      }
    })
    try {
      const saved = await points(db).get(id)
      expectSafe(saved && saved.sha256 === sha256, 'Could not read the rollback copy.')
      await unpack(db, saved)
      signal?.throwIfAborted()
      await db.transaction('rw', db.tables, async () => {
        const ws = await writable(db, point)
        const op = makeRow(plan.owner, id, at, id)
        for (const k of portableStores) {
          const rows = k === 'plannerExtensions' ? plan.data.extensions : plan.data.rows[k]
          const selected = new Set(
            plan.changes.filter((change) => change.store === k).map((change) => change.id),
          )
          const changes = rows.filter((row) => selected.has(row.id))
          expectSafe(changes.length === selected.size, 'The reviewed changes no longer match this file.')
          if (changes.length) await db.table(k).bulkPut(changes)
        }
        await db.boardBlobs.bulkPut(plan.files.full)
        await db.boardThumbnails.bulkPut(plan.files.thumbs)
        await db.boardPreviews.clear()
        await db.commits.add({
          ...op,
          source: 'restore',
          requestDigest: plan.sealed,
          reversesId: null,
          changes: plan.changes
            .filter((c) => c.store !== 'plannerExtensions')
            .map((c) => ({ id: c.id, store: c.store as keyof typeof plan.data.rows })),
        })
        await db.workspaces.put({ ...ws, revision: ws.revision + 1, updatedAt: at })
        await readSession(db)
        await points(db).update(id, { state: 'verifying' })
        signal?.throwIfAborted()
      })
      await finish(db, point)
      return id
    } catch {
      await rollback(db, point, false)
      throw problem('Restore stopped. Your previous planner and pending work were recovered.')
    }
  })
}
