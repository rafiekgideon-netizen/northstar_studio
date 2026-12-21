import { Dexie } from 'dexie'
import { makeRow, schemaV1, type PlannerDatabase } from '@/db/planner-db'
import { createSession, validate } from '@/session/repository'
import { extensionKeys, requireWorkspace, utc, type Store } from '@/session/durable-data'
import { identity, type Records } from '@/session/model'
import { replayGoal } from '@/contract/goal'
import { expenseCandidates } from '@/contract/budget'
import { summary } from '@/features/budget/selectors'
import { localDate } from '@/ui/format'
import type { BackupRows, BoardBlob, Row } from '@/types/planner'
import { disposable, temporaryId } from './temporary'
import {
  MAX_BYTES,
  base64,
  canonical,
  decode,
  expectSafe,
  fingerprint,
  type MediaFiles,
  type Portable,
  sha,
  stores,
  validateMedia,
} from './codec'
import type { BackupV2, ExtensionRow } from './format'

const ext = 'plannerExtensions'
export async function readPortable(db: PlannerDatabase, verifying = false) {
  const owner = db.workspace.ownerId
  const state = await db.transaction('r', db.tables, async () => {
    const ws = await requireWorkspace(db, false)
    expectSafe(
      ws.access === 'ready' || ws.access === 'review' || (verifying && ws.access === 'restoring'),
      'Sign in or finish recovery before continuing.',
    )
    const rows = Object.fromEntries(
      await Promise.all(stores.map(async (k) => [k, await db.store(k).toArray()])),
    ) as BackupRows
    const extensions = await db.table<ExtensionRow, string>(ext).toArray()
    const files = await db.boardBlobs.toArray()
    const pending = (await db.outbox.toArray()).filter(
      (q) => !['superseded', 'acknowledged'].includes(q.state),
    ).length
    return { ws, rows, extensions, files, pending }
  })
  const { rows, extensions, files, ws, pending } = state
  const backup: BackupV2 = {
    format: 'northstar-27',
    version: 2,
    sourceOwner: owner,
    createdAt: utc(),
    snapshotId: identity(),
    counts: counts(rows),
    rows,
    extensions,
    assets: [],
    missingMediaIds: [],
    completeness: 'complete',
    contentSha256: '',
  }
  const blobs = new Map(files.filter((f) => !f.deletedAt && f.ownerId === owner).map((f) => [f.id, f.bytes]))
  let encoded = 0
  for (const m of rows.boardMedia) {
    if (m.deletedAt) continue
    const b = blobs.get(m.id)
    if (!b || b.size !== m.byteLength || b.type !== m.mime || (await sha(b)) !== m.sha256) {
      backup.missingMediaIds.push(m.id)
      backup.completeness = 'partial'
    } else {
      encoded += 4 * Math.ceil(b.size / 3)
      expectSafe(
        encoded < MAX_BYTES,
        'The photos exceed the 96 MiB portable limit. Keep this device copy intact.',
      )
      backup.assets.push({ mediaId: m.id, sha256: m.sha256, base64: await base64(b) })
    }
  }
  backup.contentSha256 = await fingerprint(backup)
  return { backup, revision: ws.revision, pending }
}
function counts(rows: BackupRows) {
  return Object.fromEntries(stores.map((k) => [k, rows[k].length])) as BackupV2['counts']
}
export async function exportBackup(db: PlannerDatabase) {
  expectSafe(db.workspace.purpose === 'planner', 'Only your personal planner can be exported.')
  const { backup } = await readPortable(db)
  // Schema-check exports, too. Never emit an unusable or open-ended document.
  const json = JSON.stringify(backup)
  await decode(json)
  return {
    json,
    partial: backup.completeness === 'partial',
    missing: backup.missingMediaIds.length,
    missingMediaIds: backup.missingMediaIds,
    name:
      'NORTHSTAR_27_' +
      localDate(backup.createdAt) +
      '_' +
      backup.completeness +
      '_v2.json',
  }
}

function upgrade(old: Portable): BackupV2 {
  if (old.version === 2) return old
  const s = createSession(old.createdAt, false, old.sourceOwner)
  const labels = old.rows.settings[0].incomeLabels
  if (labels.ownerSalary) s.finance.labels.ownerSalary = labels.ownerSalary
  if (labels.partnerSalary) s.finance.labels.partnerSalary = labels.partnerSalary
  for (const k of ['incomePlans', 'budgetMonths', 'runwayScenarios'] as const) {
    const existing = new Set(old.rows[k].map((r) => r.id))
    for (const r of s.data[k]) if (!existing.has(r.id)) (old.rows[k] as Row[]).push(r)
  }
  const extensions = extensionKeys.map((id) => ({
    ...makeRow(s.ownerId, id, s.now, 'migration-v1'),
    id,
    value: s[id],
  })) as ExtensionRow[]
  return { ...old, counts: counts(old.rows), version: 2, extensions }
}

// Stable owner-pair namespaces make repeated imports compare against the
// same rows. Never replace text inside notes, labels, references or captions.
export async function rekey(data: BackupV2, owner: string, linked = true) {
  const source = data.sourceOwner
  if (source === owner) return data
  const fixed = new Set([source, source + ':seed:1', source + ':seed:2'])
  const initial = createSession(data.createdAt, false, source)
  for (const rows of Object.values(initial.data)) for (const r of rows) fixed.add(r.id)
  const ids = new Set<string>()
  const idKey = (key: string) => /^(?:id|.*Id|.*Ids|choices)$/.test(key) && key !== 'rowId'
  const walk = (x: unknown, key: string, transform: (id: string) => string): unknown => {
    if (typeof x === 'string' && idKey(key)) return transform(x)
    if (Array.isArray(x)) return x.map((item) => walk(item, key, transform))
    if (x && typeof x === 'object')
      return Object.fromEntries(Object.entries(x).map(([k, value]) => [k, walk(value, k, transform)]))
    return x
  }
  walk(data, '', (id) => {
    ids.add(id)
    return id
  })
  const mapping = new Map<string, string>()
  for (const id of ids) {
    if (fixed.has(id) && (id === source || id.startsWith(source + ':')))
      mapping.set(id, owner + id.slice(source.length))
    else mapping.set(id, 'import_' + (await sha(canonical([source, owner, id]))))
  }
  const copy = walk(data, '', (id) => mapping.get(id)!) as BackupV2
  copy.extensions.forEach((r, index) => {
    r.id = data.extensions[index].id
  })
  copy.rows.boardMedia.forEach((m) => {
    m.privatePath = linked ? owner + '/' + m.id + (m.mime === 'image/webp' ? '.webp' : '.jpg') : null
  })
  copy.sourceOwner = owner
  copy.contentSha256 = await fingerprint(copy)
  return copy
}
export function totals(data: BackupV2) {
  const s = createSession(utc(), false, data.sourceOwner)
  const keys = Object.keys(s.data) as (keyof Records)[]
  s.data = Object.fromEntries(keys.map((k) => [k, [...data.rows[k]]])) as Records
  s.data.monthlyTargets.sort((a, b) => a.month.localeCompare(b.month))
  s.data.targetRevisions.sort((a, b) => a.resultingRevision - b.resultingRevision)
  for (const x of data.extensions) Object.assign(s, { [x.id]: x.value })
  validate(s)
  return {
    goal: replayGoal(s.data.goalResults, s.ownerId, '2027-12-31'),
    cash: s.data.budgetMonths
      .map((m) => ({ month: m.month, cash: summary(s, m.month).cash }))
      .sort((a, b) => a.month.localeCompare(b.month)),
  }
}
export async function inspect(json: string, signal?: AbortSignal) {
  const data = upgrade(await decode(json))
  data.contentSha256 = await fingerprint(data)
  const media = await validateMedia(data, signal)
  signal?.throwIfAborted()
  // Enforce the same natural keys used by the active planner using an
  // isolated, synthetic database name. No owner or device record is opened.
  const stage = new Dexie('northstar27:staging:local:' + temporaryId())
  stage.version(1).stores({ ...schemaV1, plannerExtensions: 'id,ownerId' })
  return disposable(stage, async () => {
    await stage.transaction('rw', stage.tables, async () => {
      for (const k of stores) await stage.table(k).bulkAdd(data.rows[k])
      await stage.table(ext).bulkAdd(data.extensions)
      await stage.table('boardBlobs').bulkAdd(media.full)
      await stage.table('boardThumbnails').bulkAdd(media.thumbs)
    })
    for (const k of stores)
      expectSafe((await stage.table(k).count()) === data.counts[k], 'Staging count changed.')
    for (const f of media.full) {
      const saved: BoardBlob = await stage.table('boardBlobs').get(f.id)
      expectSafe(
        saved?.bytes && (await sha(saved.bytes)) === (await sha(f.bytes)),
        'Staging photo check failed.',
      )
    }
    const sums = totals(data)
    return { data, media, sums }
  })
}
export type Preview = {
  owner: string
  revision: number
  incomingOwner: string
  createdAt: string
  pending: number
  added: number
  same: number
  differences: number
  retained: number
  missing: number
  photos: number
  groups: Record<string, number>
  conflicts: Record<string, number>
  changes: { store: Store; id: string }[]
  sealed: string
  reviewed: string
  data: BackupV2
  files: MediaFiles
  sums: ReturnType<typeof totals>
  preferBackup: boolean
}
// Bind the approval to the complete review (including the original owner)
// and to the exact generated thumbnails and image bytes. Blob payloads
// disappear during JSON serialisation, so hash them separately.
export async function reviewDigest(plan: Omit<Preview, 'reviewed'>) {
  const digests: string[] = []
  for (const f of [...plan.files.full, ...plan.files.thumbs]) digests.push(await sha(f.bytes))
  return sha(
    canonical({
      ...plan,
      data: plan.sealed,
      reviewed: null,
      digests,
      files: [plan.files.full, plan.files.thumbs].map((items) =>
        items.map((item) => ({ ...item, bytes: [item.bytes.type, item.bytes.size] })),
      ),
    }),
  )
}
function asMap(list: Row[]) {
  return new Map(list.map((r) => [r.id, r]))
}
function business(r: Row) {
  const fact = { ...r } as Partial<Row>
  delete fact.createdAt
  delete fact.updatedAt
  delete fact.lastOpId
  delete fact.revision
  return canonical(fact)
}
// Merge extension contents per record. A single edited salary label must
// never prevent the safe addition of unrelated posting receipts or history.
function combine<T>(first: T[], second: T[], identity: (r: T) => string) {
  const seen = new Set(first.map(identity))
  return [...first, ...second.filter((r) => !seen.has(identity(r)))]
}
function combined(local: ExtensionRow, other: ExtensionRow, prefer: boolean): ExtensionRow {
  const [a, b] = prefer ? [other, local] : [local, other]
  if (a.id === 'finance' && b.id === 'finance') {
    const history = combine(
      local.id === 'finance' ? local.value.history : [],
      other.id === 'finance' ? other.value.history : [],
      (h) => canonical([h.opId, h.table, h.id]),
    )
    const labelHistory = combine(
      local.id === 'finance' ? local.value.labelHistory : [],
      other.id === 'finance' ? other.value.labelHistory : [],
      (h) => canonical([h.opId, h.source]),
    )
    return {
      ...a,
      value: {
        history,
        labelHistory,
        labels: a.value.labels,
        extras: combine(a.value.extras, b.value.extras, (r) => r.id),
      },
    }
  }
  if (a.id === 'imports' && b.id === 'imports') {
    const chosen = new Map(a.value.receipts.map((r) => [r.id, r]))
    const additions = b.value.receipts.filter((x) => !chosen.has(x.id))
    if (prefer) {
      // Preferring editable fields cannot re-post a reversal or substitute
      // different evidence under an already accepted statement operation.
      for (const receipt of b.value.receipts) {
        const next = chosen.get(receipt.id)
        if (!next) continue
        expectSafe(
          !receipt.reversedAt || next.reversedAt === receipt.reversedAt,
          'This copy would reopen a reversed statement. Keep the version on this device.',
        )
        expectSafe(
          canonical(receipt) === canonical({ ...next, reversedAt: receipt.reversedAt }),
          'Statement evidence differs. Keep the version on this device.',
        )
      }
    }
    const extraIds = new Set(additions.flatMap((r) => r.evidence.map((e) => e.transactionId)))
    return {
      ...a,
      value: {
        receipts: [...a.value.receipts, ...additions],
        choices: [...a.value.choices, ...b.value.choices.filter((id) => extraIds.has(id))],
      },
    }
  }
  if (a.id === 'layouts' && b.id === 'layouts') return { ...a, value: { ...b.value, ...a.value } }
  if (a.id === 'reviewPlans' && b.id === 'reviewPlans') return { ...a, value: { ...b.value, ...a.value } }
  return a
}
export async function previewRestore(
  db: PlannerDatabase,
  json: string,
  preferBackup = false,
  signal?: AbortSignal,
): Promise<Preview> {
  const source = await inspect(json, signal)
  signal?.throwIfAborted()
  const { backup: local, revision, pending } = await readPortable(db)
  expectSafe(
    !preferBackup || (!pending && db.workspace.mode === 'local'),
    'Pending or linked records cannot be replaced.',
  )
  const owner = local.sourceOwner
  const incoming = await rekey(source.data, owner, db.workspace.mode === 'linked')
  // A restored file can assign a different ID to a purchase which is
  // already present here. Apply the same duplicate test as manual entry
  // before importing any part of its journal, statement or refund.
  const savedIds = new Set(local.rows.expenses.map((r) => r.id))
  const byDate = new Map<string, typeof local.rows.expenses>()
  const paid = new Set<string>()
  const key = (r: (typeof local.rows.expenses)[number]) => r.date + ':' + r.amountCents
  for (const expense of local.rows.expenses) {
    if (expense.deletedAt) continue
    if (expense.billId) paid.add(expense.billId)
    const peers = byDate.get(key(expense)) ?? []
    peers.push(expense)
    byDate.set(key(expense), peers)
  }
  for (const expense of incoming.rows.expenses) {
    if (expense.deletedAt || savedIds.has(expense.id)) continue
    expectSafe(
      (!expense.billId || !paid.has(expense.billId)) &&
        !expenseCandidates(expense, byDate.get(key(expense)) ?? []).length,
      'A purchase in this backup may already be recorded. Compare Budget with the source planner before importing.',
    )
  }
  const data = structuredClone(local)
  const changes: Preview['changes'] = []
  const groups: Record<string, number> = {}
  const conflicts: Record<string, number> = {}
  let added = 0,
    same = 0,
    differences = 0,
    retained = 0
  function merge(k: Store, a: Row[], b: Row[]) {
    const current = asMap(a)
    const foreign = asMap(b)
    retained += a.filter((r) => !foreign.has(r.id)).length
    for (let item of b) {
      const old = current.get(item.id)
      if (old) {
        // A target can return to its original levels after an edit and undo.
        // Its revision still has to match the full immutable change trail.
        const longerTrail = k === 'monthlyTargets' && item.revision > old.revision
        if (business(old) === business(item) && !longerTrail) {
          same++
          continue
        }
        differences++
        conflicts[k] = (conflicts[k] ?? 0) + 1
        const untouched = old.revision === 1 && [owner + ':seed:1', owner + ':seed:2'].includes(old.lastOpId)
        // Never overwrite immutable receipts or replace an asset under the same key.
        if (
          [
            'approvals',
            'seedReceipts',
            'cashReversals',
            'reallocations',
            'boardMedia',
            'entryHistory',
            'targetRevisions',
            'goalResults',
          ].includes(k)
        )
          continue
        if (k === ext) {
          item = combined(old as ExtensionRow, item as ExtensionRow, preferBackup || untouched)
          if (business(item) === business(old)) continue
        } else if (!preferBackup && !untouched) continue
        // A snapshot push must update the existing cloud identity without
        // regressing its revision. Retain the historical operation reference.
        if (db.workspace.mode === 'linked') {
          item = {
            ...item,
            createdAt: old.createdAt,
            updatedAt: data.createdAt,
            revision: Math.max(item.revision, old.revision + 1),
          }
        }
      } else added++
      current.set(item.id, item)
      changes.push({ store: k, id: item.id })
      groups[k] = (groups[k] ?? 0) + 1
    }
    return Array.from(current.values())
  }
  for (const k of stores) {
    const rows = merge(k, local.rows[k], incoming.rows[k])
    ;(data.rows[k] as Row[]) = rows
  }
  data.extensions = merge(ext, local.extensions, incoming.extensions) as ExtensionRow[]
  const assets = new Map(local.assets.map((a) => [a.mediaId, a]))
  let photos = 0
  for (const a of incoming.assets) {
    if (
      !assets.has(a.mediaId) &&
      data.rows.boardMedia.some((m) => m.id === a.mediaId && !m.deletedAt && m.sha256 === a.sha256)
    ) {
      assets.set(a.mediaId, a)
      photos++
    }
  }
  data.assets = [...assets.values()]
  data.missingMediaIds = data.rows.boardMedia
    .filter((m) => !m.deletedAt && !assets.has(m.id))
    .map((m) => m.id)
  data.completeness = data.missingMediaIds.length ? 'partial' : 'complete'
  data.counts = counts(data.rows)
  data.contentSha256 = await fingerprint(data)
  const checked = await inspect(JSON.stringify(data), signal)
  const plan = {
    owner,
    revision,
    incomingOwner: source.data.sourceOwner,
    createdAt: source.data.createdAt,
    pending,
    added,
    same,
    differences,
    retained,
    missing: data.missingMediaIds.length,
    photos,
    groups,
    conflicts,
    changes,
    data,
    files: checked.media,
    sums: checked.sums,
    preferBackup,
    sealed: data.contentSha256,
  }
  return { ...plan, reviewed: await reviewDigest(plan) }
}
