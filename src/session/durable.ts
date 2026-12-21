import { Dexie } from 'dexie'
import { withRenewal, statusOf, requestSignal } from './durable-auth'
import { makeRow, ownerCheck, type WorkspaceKey } from '@/db/planner-db'
import { validateBoardBytes, validateBoardViewport } from '@/contract/board'
import type { BoardViewport, Row, SavedRecord, RecordRef } from '@/types/planner'
import { identity, type Session, type Records } from './model'
import { MemoryRepository, type Change, type CommitOptions, type Prepared, type Receipt } from './repository'
import {
  DurableDatabase,
  readSession,
  utc,
  check,
  equal,
  extensionKeys,
  enqueue,
  installation,
  sha,
  canon,
  allRecords,
  unsent,
  disputes,
  preferences,
  invalidatePreview,
  guardExtensions,
  guardRecord,
  ref,
  requireWorkspace,
  type Preferences,
  type RecordValue,
  type Extension,
} from './durable-data'
export { DurableDatabase, readSession, type Extension, type Preferences } from './durable-data'

const msg = (e: unknown) => (e instanceof Error ? e : new Error('Could not refresh stored records.'))
type Diff = { records: RecordValue[]; before: SavedRecord[]; created: RecordRef[]; changes: RecordRef[] }
function diff(prev: Session, next: Session): Diff {
  const result: Diff = { records: [], before: [], created: [], changes: [] }
  for (const store of Object.keys(next.data) as (keyof Records)[]) {
    const prior = new Map<string, Row>(prev.data[store].map((row) => [row.id, row] as const))
    for (const row of next.data[store]) {
      const previous = prior.get(row.id)
      if (previous && previous.revision === row.revision) continue
      if (previous) result.before.push({ store, row: previous } as SavedRecord)
      else result.created.push({ store, id: row.id })
      result.changes.push({ store, id: row.id })
      result.records.push({ store, row })
    }
  }
  return result
}
async function recordExt(db: DurableDatabase, prev: Session, next: Session, records: RecordValue[]) {
  for (const id of extensionKeys) {
    if (equal(prev[id], next[id])) continue
    const prior = await db.plannerExtensions.get(id)
    check(
      prior && prior.ownerId === next.ownerId && equal(prev[id], prior.value),
      'Planner detail changed in another tab.',
    )
    const row: Extension = {
      ...prior,
      revision: prior.revision + 1,
      lastOpId: next.opId,
      updatedAt: next.now,
      value: next[id],
    }
    guardExtensions([row], next.ownerId)
    records.push({ store: 'plannerExtensions', row })
  }
}

// The personal adapter never publishes a draft. Validation is performed by the
// same domain writer used by the disposable sample. A failed transaction only
// discards this private candidate and any provisional transfer rows.
export class DurableRepository extends MemoryRepository {
  readonly db: DurableDatabase
  preferences: Preferences
  onLock?: () => void
  onError?: (error: Error) => void
  onExternalChange?: () => void
  readonly aborter = new AbortController()
  private channel?: BroadcastChannel
  private pending = false
  private writing?: import('dexie').Transaction
  private closed = false
  private waitingRefresh = false
  private sender = identity()
  constructor(db: DurableDatabase, initial: Session, prefs: Preferences) {
    super(initial)
    this.db = db
    this.preferences = prefs
    if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(db.name)
      this.channel.onmessage = ({ data }) => {
        if (data?.sender === this.sender) return
        if (data?.kind === 'lock') this.expire()
        if (data?.kind === 'change') void this.refresh(false).catch((e) => this.onError?.(msg(e)))
      }
    }
    db.on('versionchange', () => this.expire())
  }
  get active() {
    return !this.closed && !this.aborter.signal.aborted
  }
  private post(kind: 'change' | 'lock') {
    this.channel?.postMessage({ kind, sender: this.sender })
  }
  private expire() {
    if (this.closed) return
    this.close()
    this.onLock?.()
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.aborter.abort()
    this.writing?.abort()
    this.channel?.close()
    this.channel = undefined
    this.db.close()
  }
  async lock() {
    if (this.closed) return
    const db = this.db
    this.aborter.abort()
    this.writing?.abort()
    this.post('lock')
    // Start the lock transaction before notifying subscribers that may unmount.
    const lock = db.transaction('rw', [db.workspaces, db.senderLeases], async () => {
      const ws = await requireWorkspace(db, false)
      const lease = await db.senderLeases.get(ws.ownerId)
      if (lease) await db.senderLeases.update(ws.ownerId, { epoch: lease.epoch + 1, expiresAt: utc() })
      await db.workspaces.update(ws.ownerId, { access: 'signedOut' })
    })
    try {
      await lock
    } finally {
      this.expire()
    }
  }
  async refresh(broadcast = true) {
    if (!this.active) return
    if (this.pending) {
      this.waitingRefresh = true
      return
    }
    const db = this.db
    const prior = this.getSnapshot()
    const [session, prefs] = await db.transaction('r', db.tables, async () => {
      const ws = await requireWorkspace(db, false)
      if (ws.access === 'signedOut') return [null, null] as const
      check(ws.access !== 'restoring', 'A restore is in progress.')
      return [await readSession(db, prior.now), await db.devicePreferences.get(ws.ownerId)] as const
    })
    if (!this.active) return
    if (!session) {
      this.expire()
      return
    }
    if (this.pending || this.getSnapshot().revision !== prior.revision) {
      this.waitingRefresh = true
      return
    }
    if (prefs) this.preferences = { theme: prefs.theme, haptics: prefs.haptics }
    const { date, today, now, phase } = this.getSnapshot()
    this.replace({ ...session, date, today, now, phase })
    if (broadcast) this.post('change')
    this.onExternalChange?.()
  }
  override apply(): never {
    throw new Error('Use the durable transaction for a personal workspace.')
  }
  async commit(change: Change, options: CommitOptions = {}): Promise<Receipt> {
    check(this.active && !this.pending, 'Another change is already being saved.')
    return this.commitPrepared(this.prepare(change, options), options)
  }
  async commitPrepared(input: Prepared, options: CommitOptions = {}): Promise<Receipt> {
    check(this.active && !this.pending, 'Wait for the current change to finish.')
    this.pending = true
    const db = this.db,
      prev = this.getSnapshot()
    const guard = () => {
      check(this.active && !options.signal?.aborted, 'The workspace or review closed.')
      const now = this.getSnapshot()
      check(
        now.date === prev.date && now.today === prev.today && now.phase === prev.phase,
        'The selected day changed.',
      )
    }
    const cancel = () => this.writing?.abort()
    options.signal?.addEventListener('abort', cancel, { once: true })
    try {
      guard()
      const command = structuredClone(input),
        media = options.media && structuredClone(options.media)
      const { opId, next, ownerId } = command
      ownerCheck(ownerId, db.workspace.ownerId)
      check(
        !next.demo &&
          next.ownerId === ownerId &&
          command.digest === JSON.stringify([ownerId, opId, command.expectedRevision, command.kind, next]),
        'Invalid command digest.',
      )
      const requestDigest = await sha(command.digest)
      const duplicate: Receipt = { opId, status: 'duplicate', feedback: 'neutral', oldCents: 0, newCents: 0 }
      const prior = await db.readOwned(ownerId, 'commits', opId)
      if (prior) {
        check(prior.requestDigest === requestDigest, 'Operation already used for different inputs.')
        return duplicate
      }
      const receipt = new MemoryRepository(prev).apply(command)
      // V1 review code holds the exact transient selection until validation. Only
      // its non-reversible digest may enter IndexedDB, the outbox or an export.
      for (const record of next.data.approvals) {
        if (record.lastOpId === opId) record.reviewedDigest = await sha(record.reviewedDigest)
      }
      const { records, before, created, changes } = diff(prev, next)
      for (const change of records) guardRecord(change, ownerId)
      const approvals = next.data.approvals.filter((r) => r.lastOpId === opId)
      if (approvals.length) {
        const expected = changes
          .filter((r) => r.store !== 'approvals')
          .map((r) => ref(r.store, r.id))
          .sort()
        const selected = approvals[0].changes.map((r) => ref(r.store, r.id)).sort()
        check(
          approvals.length === 1 && expected.length && equal(expected, selected),
          'The approval does not match the records being changed.',
        )
      }
      if (media) {
        const meta = next.data.boardMedia.find((r) => r.id === media.full.id && r.lastOpId === opId)
        check(meta, 'Missing photo metadata.')
        validateBoardBytes(meta, media.full, media.thumbnail)
        check(meta.sha256 === (await sha(media.full.bytes)), 'The photo bytes changed before saving.')
      }
      check(
        !created.some(({ store, id }) => store === 'boardMedia' && id !== media?.full.id),
        'Save the picture and placement together.',
      )
      guard()
      const saved = await db.transaction('rw', db.tables, async (tx) => {
        this.writing = tx
        guard()
        const ws = await requireWorkspace(db)
        const old = await db.commits.get(opId)
        if (old) {
          check(old.requestDigest === requestDigest, 'Operation already used for different inputs.')
          return duplicate
        }
        check(
          ws.revision === command.expectedRevision + 1 && ws.lastOpId === prev.opId,
          'Changed in another tab. Reopen and review.',
        )
        // The workspace compare-and-set covers every read dependency. Also check
        // each changed record before applying a group to a reopened profile.
        const oldRows = await Promise.all(
          records.map(({ store, row }) => db.table<Row, string>(store).get(row.id)),
        )
        records.forEach(({ store, row }, i) => {
          const source = prev.data[store as keyof Records].find((r) => r.id === row.id)
          check(equal(oldRows[i], source), 'Record changed. Reopen and review.')
        })
        await recordExt(db, prev, next, records)
        check(records.length, 'Nothing changed.')
        if (ws.mode === 'linked' && (await db.conflicts.count())) {
          for (const { store, row } of records) {
            const disputed = await disputes(db)
              .where('[ownerId+store+recordId]')
              .equals([ownerId, store, row.id])
              .filter((v) => !v.resolutionOpId)
              .first()
            check(!disputed, 'This record needs review before it can change again.')
          }
        }
        for (const { store, row } of records) await db.table<Row, string>(store).put(row)
        await invalidatePreview(db, records)
        if (media) {
          await db.boardBlobs.add(media.full)
          await db.boardThumbnails.add(media.thumbnail)
        }
        const base = makeRow(ownerId, opId, next.now, opId)
        await db.commits.add({
          ...base,
          source: changes.some((c) => c.store === 'approvals') ? 'review' : 'manual',
          requestDigest,
          changes,
          reversesId: null,
        })
        if (options.undo)
          await db.undoFrames.add({
            ...base,
            operationId: opId,
            expiresAt: new Date(Date.parse(next.now) + 10000).toISOString(),
            before,
            created,
            requiredMediaIds: next.data.boardItems.flatMap((r) =>
              r.kind === 'photo' && r.lastOpId === opId ? [r.mediaId] : [],
            ),
          })
        await db.undoFrames
          .where('[ownerId+expiresAt]')
          .between([ownerId, ''], [ownerId, next.now], true, true)
          .delete()
        await enqueue(db, ws, opId, records)
        guard()
        await db.workspaces.put({ ...ws, lastOpId: opId, revision: ws.revision + 1, updatedAt: next.now })
        guard()
        return receipt
      })
      if (saved.status === 'duplicate') return saved
      if (!this.active) return duplicate
      const { date, today, now, phase } = this.getSnapshot()
      this.replace({ ...next, date, today, now, phase })
      this.post('change')
      if (next.revision === 1 && typeof navigator !== 'undefined' && navigator.storage?.persist)
        void navigator.storage.persist().catch(() => false)
      if (db.workspace.mode === 'linked' && typeof navigator !== 'undefined' && navigator.serviceWorker)
        void navigator.serviceWorker.ready
          .then((registration) => {
            const sync = (
              registration as ServiceWorkerRegistration & {
                sync?: { register: (tag: string) => Promise<void> }
              }
            ).sync
            return sync?.register('northstar-sync')
          })
          .catch(() => undefined)
      return saved
    } finally {
      this.writing = undefined
      this.pending = false
      options.signal?.removeEventListener('abort', cancel)
      if (this.waitingRefresh && this.active) {
        this.waitingRefresh = false
        void this.refresh(false).catch((e) => this.onError?.(msg(e)))
      }
    }
  }
  async savePreferences(prefs: Preferences) {
    const db = this.db
    check(
      this.active && ['dark', 'light'].includes(prefs.theme) && typeof prefs.haptics === 'boolean',
      'Invalid preferences.',
    )
    await db.transaction('rw', [db.workspaces, db.devicePreferences], async () => {
      const { ownerId } = await requireWorkspace(db)
      await preferences(db).put({ id: ownerId, ownerId, theme: prefs.theme, haptics: prefs.haptics })
    })
    this.preferences = { ...prefs }
    this.post('change')
  }
  async saveViewport(view: BoardViewport) {
    const db = this.db
    check(this.active && view.id === view.month, 'Invalid board month.')
    validateBoardViewport(view)
    await db.transaction('rw', [db.workspaces, db.boardViewports], async () => {
      await requireWorkspace(db)
      const old = await db.boardViewports.get(view.id)
      await db.boardViewports.put({
        ...view,
        revision: (old?.revision ?? 0) + 1,
        createdAt: old?.createdAt ?? view.createdAt,
      })
    })
  }
  async readMedia(id: string, thumbnail = false): Promise<Blob | null> {
    const db = this.db,
      { ownerId, mode } = db.workspace
    check(this.active, 'Workspace closed.')
    const meta = await db.readOwned(ownerId, 'boardMedia', id)
    if (!meta || meta.deletedAt) return null
    const thumb = thumbnail ? await db.readOwned(ownerId, 'boardThumbnails', id) : null
    if (thumb && thumb.sourceSha256 === meta.sha256) return thumb.bytes
    const local = await db.readOwned(ownerId, 'boardBlobs', id)
    let bytes = local?.bytes
    if (!bytes && mode === 'linked' && meta.privatePath) {
      const { downloadMedia } = await import('../../backend/client/media')
      try {
        bytes = await withRenewal(this, () => downloadMedia(meta, requestSignal(this, 120_000)))
      } catch (e) {
        if ([401, 403].includes(statusOf(e))) await this.lock()
        throw e
      }
    }
    if (!bytes) return null
    check((await sha(bytes)) === meta.sha256 && this.active, 'Photo verification failed.')
    if (local && !thumbnail) return bytes
    const { thumbnailFor } = await import('@/features/board/media')
    const small = await thumbnailFor(meta, bytes)
    const full = { ...makeRow(ownerId, id, utc(), meta.lastOpId), bytes }
    validateBoardBytes(meta, full, small)
    await db.transaction(
      'rw',
      [db.workspaces, db.boardMedia, db.boardBlobs, db.boardThumbnails, db.boardPreviews, db.boardItems],
      async () => {
        await requireWorkspace(db)
        check(this.active && equal(await db.boardMedia.get(id), meta), 'Photo changed.')
        await db.boardBlobs.put(full)
        await db.boardThumbnails.put(small)
        await invalidatePreview(db, [], id)
      },
    )
    return thumbnail ? small.bytes : bytes
  }
  async resumeSync() {
    const db = this.db
    await db.transaction('rw', db.tables, async () => {
      const ws = await requireWorkspace(db, false)
      check(this.active && ws.mode === 'linked' && ws.access === 'review', 'No pending restore review.')
      check(
        !(await db.conflicts
          .toCollection()
          .filter((r) => !r.resolutionOpId)
          .count()),
        'Resolve conflicting changes first.',
      )
      ws.access = 'ready'
      ws.syncEnabled = true
      const opId = identity()
      ws.revision++
      ws.lastOpId = opId
      await enqueue(db, ws, opId, await allRecords(db), true)
      await db.workspaces.put(ws)
    })
    await this.refresh()
  }
}

export async function openDurableKey(key: WorkspaceKey, unlock = false, blocked?: () => void, clock = utc) {
  check(
    !['sample', 'local'].includes(key.ownerId) && key.deviceId !== key.ownerId,
    'Invalid workspace identity.',
  )
  const db = new DurableDatabase(key, clock)
  try {
    if (blocked) db.on('blocked', blocked)
    if (key.mode === 'linked' && !unlock) check(await Dexie.exists(db.name), 'Please sign in online first.')
    await db.open()
    const current = await requireWorkspace(db, false)
    if (current.access === 'signedOut' && unlock) {
      await db.transaction('rw', [db.workspaces, db.recoveryPoints], async () => {
        const ws = await requireWorkspace(db, false)
        const point = await db.recoveryPoints.get(ws.lastOpId)
        if (
          point &&
          ['prepared', 'applying', 'verifying'].includes(point.state) &&
          ws.access === 'signedOut'
        ) {
          await db.workspaces.update(ws.ownerId, { access: 'restoring' })
          current.access = 'restoring'
        }
      })
    }
    if (current.access === 'restoring') {
      const { verifyInterrupted } = await import('@/features/recovery/restore')
      await verifyInterrupted(db)
    }
    const [session, prefs] = await db.transaction('rw', db.tables, async () => {
      const ws = await requireWorkspace(db, false)
      if (key.mode === 'linked' && unlock && (ws.access === 'signedOut' || !ws.syncEnabled)) {
        if (ws.access === 'signedOut') {
          const held = (await db.recoveryPoints.get(ws.lastOpId))?.state === 'restored'
          ws.access = held ? 'review' : 'ready'
        }
        ws.syncEnabled = true
        await db.workspaces.put(ws)
      }
      check(
        (ws.access === 'ready' || ws.access === 'review') && (key.mode !== 'linked' || ws.syncEnabled),
        'Please sign in to unlock this planner.',
      )
      const receipt = await db.seedReceipts.get(key.ownerId + ':seed:1')
      check(
        receipt &&
          !receipt.deletedAt &&
          receipt.ownerId === key.ownerId &&
          receipt.pack === 'planner-2027' &&
          receipt.version === 1 &&
          Array.isArray(receipt.installedIds),
        'Missing seed receipt. Keep this profile and check your backup.',
      )
      const settings = await db.settings.get(key.ownerId)
      check(
        settings && settings.ownerId === key.ownerId && !settings.deletedAt,
        'Missing workspace settings.',
      )
      const prefs = await db.devicePreferences.get(key.ownerId)
      check(
        prefs &&
          prefs.ownerId === key.ownerId &&
          typeof prefs.haptics === 'boolean' &&
          ['light', 'dark'].includes(prefs.theme),
        'Missing device preferences.',
      )
      const s = await readSession(db, clock())
      const installed = new Set([
        key.ownerId,
        ...s.data.budgetCategories.map((r) => r.id),
        ...s.data.monthlyTargets.map((r) => r.id),
      ])
      check(
        receipt.installedIds.length === 26 &&
          receipt.installedIds.every((id) => installed.has(id)) &&
          new Set(receipt.installedIds).size === 26,
        'Incomplete seed. No changes were made.',
      )
      return [s, prefs] as const
    })
    return new DurableRepository(db, session, { theme: prefs.theme, haptics: prefs.haptics })
  } catch (e) {
    db.close()
    throw e
  }
}
export async function openDurable(ownerId?: string, unlock = false, blocked?: () => void) {
  const profile = await installation()
  return openDurableKey(
    {
      ownerId: ownerId ?? profile.ownerId,
      deviceId: profile.deviceId,
      mode: ownerId === undefined ? 'local' : 'linked',
      purpose: 'planner',
    },
    unlock,
    blocked,
  )
}

export type LinkComparison = {
  localRows: number
  linkedRows: number
  duplicates: number
  differences: number
  pending: number
  canImport: boolean
  localRevision: number
  linkedRevision: number
  comparisonId: string
}
async function inspectWorkspace(repo: DurableRepository) {
  const db = repo.db
  return db.transaction('r', db.tables, async () => {
    const ws = await requireWorkspace(db)
    const rows = await allRecords(db)
    const pending = await unsent(db).count()
    return { ws, rows, pending, heads: await db.remoteHeads.count(), conflicts: await db.conflicts.count() }
  })
}
function visibleContent(record: RecordValue, owner: string) {
  return canon(
    JSON.parse(
      JSON.stringify(record, (k, v) => {
        if (['createdAt', 'updatedAt', 'lastOpId', 'ownerId', 'revision'].includes(k)) return
        const unscoped = (id: unknown) =>
          typeof id === 'string' && (id === owner || id.startsWith(owner + ':')) ? id.slice(owner.length) : id
        if (/^(?:id|.*Id)$/.test(k)) return unscoped(v)
        if (Array.isArray(v) && /^(?:.*Ids|choices)$/.test(k)) return v.map(unscoped)
        return v
      }),
    ),
  )
}
export async function compareLink(
  local: DurableRepository,
  linked: DurableRepository,
): Promise<LinkComparison> {
  const [a, b] = await Promise.all([inspectWorkspace(local), inspectWorkspace(linked)])
  check(
    local.active &&
      linked.active &&
      a.ws.mode === 'local' &&
      b.ws.mode === 'linked' &&
      b.ws.syncEnabled &&
      a.ws.ownerId !== b.ws.ownerId,
    'Choose separate local and account planners.',
  )
  const known = new Set(b.rows.map((r) => visibleContent(r, b.ws.ownerId)))
  const duplicates = a.rows.filter((r) => known.has(visibleContent(r, a.ws.ownerId))).length
  const pending = a.pending + b.pending
  const comparisonId = await sha(
    canon([a.ws.ownerId, a.ws.revision, b.ws.ownerId, b.ws.revision, a.rows, b.rows, pending]),
  )
  return {
    localRows: a.rows.length,
    linkedRows: b.rows.length,
    duplicates,
    differences: a.rows.length + b.rows.length - duplicates * 2,
    pending,
    localRevision: a.ws.revision,
    linkedRevision: b.ws.revision,
    comparisonId,
    canImport: !!b.ws.lastPullAt && b.ws.revision === 1 && b.heads === 0 && !pending && b.conflicts === 0,
  }
}
export async function importLocal(
  local: DurableRepository,
  linked: DurableRepository,
  reviewed: LinkComparison,
) {
  const { readPortable, rekey } = await import('@/features/recovery/portable')
  const checkPlan = await compareLink(local, linked)
  check(
    checkPlan.canImport && reviewed?.canImport && reviewed.comparisonId === checkPlan.comparisonId,
    'Review both planners again before copying.',
  )
  const source = await readPortable(local.db)
  check(
    source.revision === reviewed.localRevision && source.backup.completeness === 'complete',
    'The on-device contents changed or a photo is missing. Check again.',
  )
  const db = linked.db,
    owner = db.workspace.ownerId
  const { fromBase64, decode } = await import('@/features/recovery/codec')
  const copy = await decode(JSON.stringify(await rekey(source.backup, owner)))
  check(copy.version === 2 && copy.sourceOwner === owner, 'The planner copy is incomplete.')
  const { rows, extensions, assets } = copy
  const blobs = assets.map((a) => {
    const meta = rows.boardMedia.find((r) => r.id === a.mediaId)
    check(meta && meta.sha256 === a.sha256, 'Invalid image in the reviewed set.')
    return { ...makeRow(owner, meta.id, utc(), meta.lastOpId), bytes: fromBase64(a.base64, meta.mime) }
  })
  const op = identity()
  const digest = await sha(canon([rows, extensions]))
  check(
    (await requireWorkspace(local.db)).revision === source.revision,
    'Local planner changed. Review again.',
  )
  await db.transaction('rw', db.tables, async () => {
    const ws = await requireWorkspace(db)
    check(
      local.active &&
        linked.active &&
        ws.revision === reviewed.linkedRevision &&
        ws.mode === 'linked' &&
        !(await db.remoteHeads.count()) &&
        !(await db.outbox.count()),
      'Account changed. Review again.',
    )
    for (const [k, values] of Object.entries(rows)) {
      const table = db.table<Row, string>(k)
      await table.clear()
      if (values.length) await table.bulkAdd(values)
    }
    await db.plannerExtensions.bulkPut(extensions)
    await db.boardBlobs.bulkPut(blobs)
    await db.boardPreviews.clear()
    await readSession(db)
    await enqueue(db, ws, op, await allRecords(db), true)
    const now = utc()
    await db.commits.add({
      ...makeRow(owner, op, now, op),
      requestDigest: digest,
      source: 'restore',
      changes: [],
      reversesId: null,
    })
    await db.workspaces.put({ ...ws, revision: ws.revision + 1, lastOpId: op, updatedAt: now })
    check(local.active && linked.active, 'Workspace closed.')
  })
  await linked.refresh()
}
