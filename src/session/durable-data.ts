import { Dexie, type Table } from 'dexie'
import { PlannerDatabase, makeRow, contentSchema, ownerCheck, type WorkspaceKey } from '@/db/planner-db'
import { createSession, validate } from './repository'
import { validateExtensions, validateContentRows } from '@/features/recovery/codec'
import type { ExtensionRow } from '@/features/recovery/format'
import { identity, type Session, type Records } from './model'
import type {
  ContentStore,
  Instant,
  Row,
  Workspace,
  OutboxRecord,
  RemoteBase,
  RemoteHead,
  Conflict,
} from '@/types/planner'

export const extensionKeys = ['finance', 'imports', 'layouts', 'capacity', 'reviewPlans'] as const
export type ExtensionKey = (typeof extensionKeys)[number]
export type Extension = Row & { id: ExtensionKey; value: Session[ExtensionKey] }
export function guardExtensions(rows: Extension[], owner: string) {
  validateExtensions(rows as ExtensionRow[], owner)
}
export type Preferences = { theme: 'dark' | 'light'; haptics: boolean }
type StoredPreferences = Preferences & { id: string; ownerId: string }
export type Store = ContentStore | 'plannerExtensions'
export type RecordValue = { store: Store; row: Row }
// The portable schemas are closed. Check fields before storing local writes,
// replicated rows, a quarantined version or an initial snapshot for upload.
export function guardRecord({ store, row }: RecordValue, owner: string) {
  if (store === 'plannerExtensions') return guardExtensions([row as Extension], owner)
  validateContentRows(store, [row], owner)
  if (store === 'approvals') {
    const record = row as Records['approvals'][number]
    check(
      /^[0-9a-f]{64}$/.test(record.reviewedDigest) &&
        record.selectedKeys.length > 0 &&
        record.selectedKeys.length <= 100 &&
        new Set(record.selectedKeys).size === record.selectedKeys.length,
      'Invalid approval receipt.',
    )
  }
}
export type Mutation = RecordValue & { base: RemoteBase; intent: 'tombstone' | 'put' }
export type Batch = {
  protocol: 1 | 2
  ownerId: string
  opId: string
  deviceId: string
  snapshot?: true
  changes: Mutation[]
  requiredMediaIds: string[]
}
export type Queued = Omit<OutboxRecord, 'batch'> & { batch: Batch; digest: string }
export type Head = Omit<RemoteHead, 'store'> & { store: Store; lastDigest?: string }
export type Dispute = Omit<Conflict, 'store' | 'local' | 'remote'> & {
  store: Store
  local: RecordValue | null
  remote: RecordValue | null
}
export const utc = () => new Date().toISOString()
export function check(yes: unknown, why: string): asserts yes {
  if (!yes) throw new Error(why)
}
export function equal(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b)
}
export async function sha(value: string | Blob) {
  const data = typeof value === 'string' ? new TextEncoder().encode(value) : await value.arrayBuffer()
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  return Array.from(hash, (v) => v.toString(16).padStart(2, '0')).join('')
}
export function canon(value: unknown): string {
  return JSON.stringify(value, (_, v) => {
    if (v && typeof v === 'object' && !Array.isArray(v))
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((key) => [key, v[key]]),
      )
    return v
  })
}
export const portableStores = [...Object.keys(contentSchema), 'plannerExtensions'] as Store[]
export const ref = (store: Store, id: string) => store + ':' + id
export const queue = (db: PlannerDatabase) => db.table<Queued, string>('outbox')
// Acknowledged batches remain as receipts. Do not reopen their payloads on
// every foreground refresh or while looking for a seed dependency.
export function unsent(db: PlannerDatabase) {
  const owner = db.workspace.ownerId
  const states = ['pending', 'sending', 'retry', 'auth', 'conflict']
  return queue(db)
    .where('[ownerId+state+sequence]')
    .inAnyRange(
      states.map((state) => [
        [owner, state, 1],
        [owner, state, Number.MAX_SAFE_INTEGER],
      ]),
      { includeLowers: true, includeUppers: true },
    )
}
export const heads = (db: PlannerDatabase) => db.table<Head, string>('remoteHeads')
export const disputes = (db: PlannerDatabase) => db.table<Dispute, string>('conflicts')
export const extensions = (db: PlannerDatabase) => db.table<Extension, string>('plannerExtensions')
export const preferences = (db: PlannerDatabase) => db.table<StoredPreferences, string>('devicePreferences')

export async function requireWorkspace(db: PlannerDatabase, ready = true): Promise<Workspace> {
  const { ownerId, mode, deviceId } = db.workspace
  const ws = await db.workspaces.get(ownerId)
  check(
    ws &&
      ws.ownerId === ownerId &&
      ws.mode === mode &&
      ws.deviceId === deviceId &&
      ws.id === ownerId &&
      Number.isSafeInteger(ws.revision) &&
      ws.revision > 0 &&
      Number.isSafeInteger(ws.nextSequence) &&
      ws.nextSequence > 0 &&
      ws.seedVersion === 1 &&
      !ws.deletedAt,
    'Wrong workspace or device. Check your backup.',
  )
  if (ready) check(ws.access === 'ready', 'Workspace on hold. Finish recovery or sign in again.')
  return ws
}

// A predecessor client has no stored transfer digest. Preserve even a partially
// sent request verbatim, including its v1 protocol and operation identity.
async function upgradeDelivery(db: PlannerDatabase) {
  const owner = db.workspace.ownerId
  const queued = await db.outbox.toArray()
  for (const item of queued) {
    check(
      item.ownerId === owner &&
        item.batch.ownerId === owner &&
        item.batch.opId === item.id &&
        item.batch.deviceId === db.workspace.deviceId &&
        item.batch.protocol === 1 &&
        item.batch.changes.every((c) => c.row.ownerId === owner),
      'Invalid predecessor delivery.',
    )
    await queue(db).put({ ...item, digest: await Dexie.waitFor(sha(canon(item.batch))) })
  }
  for (const head of await db.remoteHeads.toArray()) {
    check(head.ownerId === owner && portableStores.includes(head.store), 'Invalid predecessor head.')
    const id = ref(head.store, head.recordId)
    const value = await db.table<Row, string>(head.store).get(head.recordId)
    const acked = queued
      .find((item) => item.id === head.lastRemoteOpId && item.state === 'acknowledged')
      ?.batch.changes.find((c) => c.store === head.store && c.row.id === head.recordId)?.row
    const prior = acked ?? (value?.revision === head.localRevisionAtAck ? value : undefined)
    if (head.id !== id) {
      check(!(await db.remoteHeads.get(id)), 'Duplicate predecessor head.')
      await db.remoteHeads.delete(head.id)
    }
    await heads(db).put({
      ...head,
      id,
      lastDigest: prior ? await Dexie.waitFor(sha(canon(prior))) : undefined,
    })
  }
}

async function seedV2(db: PlannerDatabase, fresh: boolean, now: string) {
  if (db.workspace.purpose === 'staging') return
  const { ownerId } = db.workspace
  let haptics = false
  const initial = createSession(now, false, ownerId)
  const opId = ownerId + ':seed:2'
  if (!fresh) {
    await requireWorkspace(db, false)
    const receipt = await db.seedReceipts.get(ownerId + ':seed:1')
    check(
      receipt?.pack === 'planner-2027' && receipt.ownerId === ownerId && !receipt.deletedAt,
      'Missing original seed receipt. Upgrade stopped.',
    )
    // A v1 installation may contain real edits. Only fill absent baseline identities.
    check(
      (await db.monthlyTargets.count()) === 12 && (await db.budgetCategories.count()) >= 13,
      'Incomplete original seed. Upgrade stopped.',
    )
    const settings = await db.settings.get(ownerId)
    check(settings?.ownerId === ownerId, 'Missing settings. Upgrade stopped.')
    const installed = new Set([
      ownerId,
      ...(await db.monthlyTargets.toCollection().primaryKeys()),
      ...(await db.budgetCategories.toCollection().primaryKeys()),
    ])
    check(
      receipt.version === 1 &&
        receipt.installedIds.length === 26 &&
        new Set(receipt.installedIds).size === 26 &&
        receipt.installedIds.every((id) => installed.has(id)),
      'Incomplete v1 seeds. Upgrade stopped.',
    )
    await upgradeDelivery(db)
    haptics = settings.haptics
    const { ownerSalary, partnerSalary } = settings.incomeLabels
    if (ownerSalary) initial.finance.labels.ownerSalary = ownerSalary
    if (partnerSalary) initial.finance.labels.partnerSalary = partnerSalary
  }
  for (const store of ['budgetMonths', 'incomePlans', 'runwayScenarios'] as const) {
    const table = db.table<Row, string>(store)
    const rows = initial.data[store]
    const existing = fresh ? [] : await table.bulkGet(rows.map((r) => r.id))
    const additions = rows.filter((_, index) => !existing[index]).map((r) => ({ ...r, lastOpId: opId }))
    if (additions.length) await table.bulkAdd(additions)
  }
  await extensions(db).bulkAdd(
    extensionKeys.map((id) => ({
      ...makeRow(ownerId, id, now, opId),
      id,
      value: initial[id],
    })),
  )
  await preferences(db).add({ id: ownerId, ownerId, theme: 'dark', haptics })
  if (!fresh) await readSession(db, now)
}

// v1's schema, indexes, per-owner hooks and creation transaction are retained intact.
export class DurableDatabase extends PlannerDatabase {
  declare plannerExtensions: Table<Extension, string>
  declare devicePreferences: Table<StoredPreferences, string>
  constructor(key: WorkspaceKey, clock: () => Instant = utc) {
    super(key, clock)
    this.version(2)
      .stores({ plannerExtensions: 'id,ownerId', devicePreferences: 'id,&ownerId' })
      .upgrade(() => seedV2(this, false, clock()))
    this.on('populate', () => seedV2(this, true, clock()))
    // Dexie rebuilds table handles after stores(). Bind all v2 hooks to the frozen workspace.
    for (const { name: store } of this.tables) {
      const table = this.table<{ ownerId: string }, string>(store)
      table.hook('creating', (_, value) => ownerCheck(value.ownerId, this.workspace.ownerId))
      table.hook('updating', (changes, _, old) => {
        ownerCheck(old.ownerId, this.workspace.ownerId)
        if ('ownerId' in changes && changes.ownerId !== this.workspace.ownerId)
          throw new Error('Cannot change workspace owner')
      })
    }
  }
}

export async function readSession(db: PlannerDatabase, now = utc()): Promise<Session> {
  const ws = await requireWorkspace(db, false)
  const s = createSession(now, false, ws.ownerId)
  const keys = Object.keys(s.data) as (keyof Records)[]
  const rows = await Promise.all(keys.map((store) => db.table<Row, string>(store).toArray()))
  s.data = Object.fromEntries(keys.map((key, index) => [key, rows[index]])) as Records
  // IndexedDB orders by primary key. Domain selectors expect chronological revision chains.
  s.data.monthlyTargets.sort((a, b) => a.month.localeCompare(b.month))
  s.data.targetRevisions.sort((a, b) => a.resultingRevision - b.resultingRevision)
  s.data.budgetCategories.sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id, 'en', { numeric: true }),
  )
  s.data.budgetMonths.sort((a, b) => a.month.localeCompare(b.month))
  s.data.entryHistory.sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.occurrenceRevision - b.occurrenceRevision,
  )
  const values = await extensions(db).toArray()
  check(values.length === extensionKeys.length, 'Incomplete planner extensions.')
  guardExtensions(values, ws.ownerId)
  for (const key of extensionKeys) {
    const x = values.find((r) => r.id === key)
    check(
      x && x.ownerId === ws.ownerId && !x.deletedAt && Number.isSafeInteger(x.revision) && x.revision > 0,
      'Missing planner detail. Restore a verified backup.',
    )
    Object.assign(s, { [key]: x.value })
  }
  for (const r of s.data.approvals)
    check(/^[0-9a-f]{64}$/.test(r.reviewedDigest), 'Invalid approval receipt.')
  s.revision = ws.revision - 1
  s.opId = ws.lastOpId
  validate(s)
  // The correction editor finds the last amendment in display order. Rebuild
  // the already-validated chains by predecessor, never by UUID or device time.
  const facts = s.data.goalResults
  if (facts.some((r) => r.kind === 'correct')) {
    const successor = new Map<string, (typeof facts)[number]>()
    for (const r of facts)
      if (r.kind === 'correct') successor.set(r.previousCorrectionId ?? r.originalResultId, r)
    const ordered: typeof facts = []
    for (const r of facts) {
      if (r.kind === 'correct') continue
      ordered.push(r)
      for (let next = successor.get(r.id); next; next = successor.get(next.id)) ordered.push(next)
    }
    check(ordered.length === facts.length, 'Invalid correction history.')
    s.data.goalResults = ordered
  }
  return s
}

export async function allRecords(db: PlannerDatabase) {
  return (
    await Promise.all(
      portableStores.map(async (store) =>
        (await db.table<Row, string>(store).toArray()).map((row) => ({ store, row })),
      ),
    )
  ).flat()
}

// Record IDs alone do not order separate commands. A new renewal has a new
// ID but still needs the original paid agreement and its earlier events.
const targets: Record<string, Store> = {
  entryId: 'entries',
  occurrenceId: 'occurrences',
  mergedIntoId: 'occurrences',
  reversesHistoryId: 'entryHistory',
  clientId: 'clients',
  agreementId: 'agreements',
  originalResultId: 'goalResults',
  previousCorrectionId: 'goalResults',
  targetId: 'monthlyTargets',
  auditOccurrenceId: 'occurrences',
  planId: 'incomePlans',
  billId: 'bills',
  ruleId: 'billRules',
  expenseId: 'expenses',
  categoryId: 'budgetCategories',
  sourceCategoryId: 'budgetCategories',
  destinationCategoryId: 'budgetCategories',
  preferredCategoryId: 'budgetCategories',
  mediaId: 'boardMedia',
  reversesId: 'reserveTransfers',
}

export function relatedKeys({ store, row }: RecordValue) {
  const keys = new Set<string>()
  const fields = row as Row & Record<string, unknown>
  for (const [field, target] of Object.entries(targets)) {
    const id = fields[field]
    if (typeof id === 'string') keys.add(ref(target, id))
  }
  if (store === 'goalResults') {
    const fact = row as Records['goalResults'][number]
    keys.add('agreement-history:' + fact.agreementId)
    if (
      fact.kind === 'correct' &&
      fact.replacement &&
      'auditOccurrenceId' in fact.replacement &&
      fact.replacement.auditOccurrenceId
    )
      keys.add(ref('occurrences', fact.replacement.auditOccurrenceId))
  }
  if (store === 'cashReversals' && typeof fields.sourceId === 'string')
    keys.add(ref(fields.source as Store, fields.sourceId))
  if (store === 'approvals')
    for (const change of (row as Records['approvals'][number]).changes) keys.add(ref(change.store, change.id))
  if (store === 'reviews')
    for (const id of (row as Records['reviews'][number]).approved?.summary.nextPriorityOccurrenceIds ?? [])
      keys.add(ref('occurrences', id))
  return keys
}

export function changedKeys({ store, row }: RecordValue) {
  const keys = [ref(store, row.id)]
  if (store === 'goalResults' && 'agreementId' in row) keys.push('agreement-history:' + row.agreementId)
  return keys
}

// Called only inside the local command or restore transaction. The batch has its own
// digest. Only still-unsent predecessor references can be resolved into server bases.
export async function enqueue(
  db: PlannerDatabase,
  ws: Workspace,
  opId: string,
  records: RecordValue[],
  snapshot = false,
) {
  if (ws.mode !== 'linked' || !ws.syncEnabled) return
  const first = !(await heads(db).get(ref('plannerExtensions', 'finance')))
  if (first) {
    records = await allRecords(db)
    snapshot = true
  }
  const next: Head[] = []
  const refs = records.map(({ store, row }) => ref(store, row.id))
  const prior = await heads(db).bulkGet(refs)
  const changes: Mutation[] = []
  const deps = new Set<string>()
  if (ws.nextSequence > 1) {
    const reads = new Set(refs)
    for (const record of records) for (const key of relatedKeys(record)) reads.add(key)
    // A server-side conflict can arrive before the matching pull page. Refuse
    // dependent edits even in that interval and keep unrelated work moving.
    for (const q of await unsent(db).toArray()) {
      const related = q.batch.changes.some((change) => changedKeys(change).some((k) => reads.has(k)))
      check(!related || q.state !== 'conflict', 'This change depends on a record that needs review.')
      if (first || q.batch.snapshot || related) deps.add(q.id)
    }
  }
  const now = utc()
  const pending = new Map<string, Queued>()
  const hashes = snapshot ? await Dexie.waitFor(Promise.all(records.map(({ row }) => sha(canon(row))))) : []
  for (const [index, { store, row }] of records.entries()) {
    ownerCheck(row.ownerId, ws.ownerId)
    const old = prior[index]
    const tail = old?.pendingTailId
    if (tail) {
      if (!pending.has(tail)) {
        const queued = await queue(db).get(tail)
        check(queued && queued.ownerId === ws.ownerId, 'Missing predecessor')
        pending.set(tail, queued)
      }
      const existing = pending.get(tail)!.batch.changes.find((c) => c.store === store && c.row.id === row.id)
      if (snapshot && existing && canon(existing.row) === canon(row)) continue
      deps.add(tail)
    } else if (snapshot && old?.lastDigest === hashes[index]) continue
    changes.push({
      store,
      row,
      intent: row.deletedAt === null ? 'put' : 'tombstone',
      base: tail
        ? { kind: 'after', opId: tail }
        : { kind: 'known', serverRevision: old?.serverRevision ?? 0 },
    })
    next.push({
      ...makeRow(ws.ownerId, refs[index], now, opId),
      store,
      recordId: row.id,
      serverRevision: old?.serverRevision ?? 0,
      localRevisionAtAck: old?.localRevisionAtAck ?? 0,
      lastRemoteOpId: old?.lastRemoteOpId ?? 'initial',
      pendingTailId: opId,
      lastDigest: old?.lastDigest,
    })
  }
  if (!changes.length) return
  if (snapshot) for (const change of changes) guardRecord(change, ws.ownerId)
  const requiredMediaIds = changes
    .filter((c) => c.store === 'boardMedia' && c.intent === 'put')
    .map((c) => c.row.id)
  const batch: Batch = {
    protocol: 2,
    ownerId: ws.ownerId,
    opId,
    deviceId: ws.deviceId,
    changes,
    requiredMediaIds,
    ...(snapshot ? { snapshot: true as const } : {}),
  }
  const digest = await Dexie.waitFor(sha(canon(batch)))
  await heads(db).bulkPut(next)
  await queue(db).add({
    ...makeRow(ws.ownerId, opId, now, opId),
    sequence: ws.nextSequence++,
    batch,
    digest,
    dependencies: [...deps],
    state: 'pending',
    attempts: 0,
    leaseEpoch: null,
    nextAttemptAt: null,
    lastFailure: null,
    acknowledgedAt: null,
  })
  for (const id of requiredMediaIds) {
    await db.boardTransfers.put({
      ...makeRow(ws.ownerId, id, now, opId),
      direction: 'upload',
      operationId: opId,
      state: 'pending',
      failure: null,
      acknowledgedAt: null,
    })
  }
}

// Serialise first access across tabs. No identity credentials are written here.
export async function installation() {
  const registry = new Dexie('northstar27:installation')
  registry.version(1).stores({ ids: 'id' })
  const ids = registry.table<{ id: string; ownerId: string; deviceId: string }, string>('ids')
  try {
    return await registry.transaction('rw', ids, async () => {
      const existing = await ids.get('profile')
      if (existing) {
        check(
          existing.ownerId !== existing.deviceId &&
            /^[a-zA-Z0-9_-]{1,96}$/.test(existing.ownerId) &&
            /^[a-zA-Z0-9_-]{1,96}$/.test(existing.deviceId),
          'Invalid installation identity',
        )
        return existing
      }
      const key = { id: 'profile', ownerId: identity(), deviceId: identity() }
      await ids.add(key)
      return key
    })
  } finally {
    registry.close()
  }
}

// Month currently draws a live composite. Remove stale caches created by any
// earlier client in the same transaction as a placement or byte change.
export async function invalidatePreview(db: PlannerDatabase, records: RecordValue[], assetId?: string) {
  const months = new Set<string>()
  const assets = new Set(assetId ? [assetId] : [])
  for (const { store, row } of records) {
    if (store === 'boardItems' && 'month' in row) months.add(String(row.month))
    if (store === 'boardMedia') assets.add(row.id)
  }
  for (const id of assets) {
    const placements = await db.boardItems
      .where('[ownerId+mediaId]')
      .equals([db.workspace.ownerId, id])
      .toArray()
    for (const item of placements) months.add(item.month)
  }
  for (const month of months)
    await db.boardPreviews.where('[ownerId+month]').equals([db.workspace.ownerId, month]).delete()
}
