import { Ajv } from 'ajv'
import schema from '../../schemas/batch-v1.json' with { type: 'json' }
import ackSchema from '../../schemas/ack-v1.json' with { type: 'json' }
import pageSchema from '../../schemas/pull-v1.json' with { type: 'json' }
import extension from './extension-v2.json' with { type: 'json' }
import { createSession, validate } from '../../src/session/repository'
import { dayNumber } from '../../src/contract/calendar'
import type {
  BoardMedia,
  CashReversal,
  ContentStore,
  DateKey,
  PlannerSettings,
  Reallocation,
  Row,
  SyncAck,
  SyncBatch,
} from '../../src/types/planner'
import { canonical, check, dictionary, fields, Problem } from './core'
import type { Extension } from './extension'
import type { Ledger } from '../../src/features/budget/model'
import { validateRestoreLedger } from './snapshot'

export type Store = ContentStore | 'plannerExtensions'
export type DataRow = Row & Record<string, unknown>
export type Change = {
  store: Store
  row: DataRow
  base: { kind: 'known'; serverRevision: number }
  intent: 'put' | 'tombstone'
}
export type Batch = Omit<SyncBatch, 'protocol' | 'changes'> & {
  protocol: 1 | 2
  snapshot?: true
  changes: Change[]
}
export type Ack = Omit<SyncAck, 'revisions'> & {
  revisions: { store: Store; id: string; serverRevision: number }[]
}
export type Saved = { store: Store; row: DataRow }
export type Group = { opId: string; changes: { record: Saved; serverRevision: number }[] }
const ajv = new Ajv({ strict: true, allowUnionTypes: true })
const validBatch = ajv.compile(schema)
const validAck = ajv.compile(ackSchema)
const validPage = ajv.compile(pageSchema)
const validExtension = ajv.compile<Extension>(extension)
// BudgetEdit.before/after use a union. Validate the specific table before
// accepting first-link history so an otherwise valid row cannot be relabelled.
const journalTypes = {
  budgetMonths: 'BudgetMonth',
  incomePlans: 'IncomePlan',
  incomeReceipts: 'IncomeReceipt',
  budgetCategories: 'BudgetCategory',
  allocations: 'Allocation',
  billRules: 'BillRule',
  bills: 'Bill',
  expenses: 'Expense',
  refunds: 'Refund',
  reserveSnapshots: 'ReserveSnapshot',
  reserveTransfers: 'ReserveTransfer',
  runwayScenarios: 'RunwayScenario',
  extras: 'CashEvent',
} satisfies Record<keyof Ledger, keyof typeof extension.definitions>
const journalSchema = new Map(
  Object.entries(journalTypes).map(
    ([table, name]) =>
      [table, ajv.compile({ definitions: extension.definitions, $ref: '#/definitions/' + name })] as const,
  ),
)

const validMeta = ajv.compile<BoardMedia>({
  definitions: schema.definitions,
  $ref: '#/definitions/BoardMedia',
})
export function validateMedia(value: unknown, owner: string): asserts value is BoardMedia {
  check(validMeta(value))
  check(value.ownerId === owner, 403, 'denied')
  check(!value.deletedAt && /^[\w-]{1,256}$/.test(value.id) && value.revision > 0)
  walk(value, owner)
}
function walk(v: unknown, owner: string, depth = 0, key = '') {
  check(depth <= 32)
  if (typeof v === 'number')
    check(
      Number.isFinite(v) &&
        (['cx', 'cy', 'width', 'height', 'focalX', 'focalY', 'zoom'].includes(key) ||
          Number.isSafeInteger(v)),
    )
  if (typeof v === 'string') {
    check(v.length <= 65536 && !v.includes('\u0000'))
    if (key === 'ownerId') check(v === owner, 403, 'denied')
    if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)) {
      check(Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v)
    }
  }
  if (v === null || typeof v !== 'object') return
  for (const [k, child] of Object.entries(v)) {
    check(k.length <= 256 && !k.includes('\u0000') && !['__proto__', 'constructor', 'prototype'].includes(k))
    walk(child, owner, depth + 1, k)
  }
}
export function parseBatch(input: unknown, owner: string): Batch {
  dictionary(input)
  check(input.ownerId === owner, 403, 'denied')
  check(input.protocol === 1 || input.protocol === 2)
  check(Array.isArray(input.changes) && input.changes.length > 0 && input.changes.length <= 4096)
  check(typeof input.deviceId === 'string' && /^[\w-]{1,96}$/.test(input.deviceId))
  check(
    Array.isArray(input.requiredMediaIds) &&
      input.requiredMediaIds.length <= 4096 &&
      new Set(input.requiredMediaIds).size === input.requiredMediaIds.length,
  )
  const { snapshot, ...rest } = input
  check(snapshot === undefined || (input.protocol === 2 && snapshot === true))
  walk(input, owner)
  const keys = new Set<string>()
  const normal = input.changes.filter((change: unknown) => {
    dictionary(change)
    const r = change.row
    dictionary(r)
    check(Number.isSafeInteger(r.revision) && Number(r.revision) > 0 && r.ownerId === owner)
    check(
      (snapshot || r.lastOpId === input.opId) && (change.intent === 'tombstone') === (r.deletedAt !== null),
    )
    const key = JSON.stringify([change.store, r.id])
    check(!keys.has(key))
    keys.add(key)
    if (change.store !== 'plannerExtensions') return true
    fields(change, 'store row base intent')
    dictionary(change.base)
    fields(change.base, 'kind serverRevision')
    check(
      input.protocol === 2 &&
        validExtension(r) &&
        !r.deletedAt &&
        change.intent === 'put' &&
        change.base.kind === 'known' &&
        Number.isSafeInteger(change.base.serverRevision) &&
        Number(change.base.serverRevision) >= 0,
    )
    return false
  })
  // The v1 envelope and every original change are accepted only through the locked validator.
  const v1 = { ...rest, protocol: 1, changes: normal }
  if (normal.length) check(validBatch(v1))
  else {
    fields(rest, 'protocol ownerId deviceId opId changes requiredMediaIds')
    check(
      typeof rest.opId === 'string' &&
        /^[\w:-]{1,256}$/.test(rest.opId) &&
        input.requiredMediaIds.length === 0,
    )
  }
  return input as unknown as Batch
}
export function checkAck(ack: Ack) {
  check(
    ack.revisions.length > 0 &&
      ack.revisions.every((r) => Number.isSafeInteger(r.serverRevision) && r.serverRevision > 0),
    500,
    'ack',
  )
  check(
    validAck({ ...ack, revisions: ack.revisions.filter((r) => r.store !== 'plannerExtensions') }),
    500,
    'ack',
  )
}
export function checkPage(page: { ownerId: string; batches: Group[] }) {
  for (const group of page.batches) {
    check(group.changes.length > 0 && group.changes.length <= 4096, 500, 'page')
    for (const { record, serverRevision } of group.changes) {
      check(
        record.row.ownerId === page.ownerId && Number.isSafeInteger(serverRevision) && serverRevision > 0,
        500,
        'page',
      )
      if (record.store === 'plannerExtensions') check(validExtension(record.row), 500, 'page')
    }
  }
  const batches = page.batches.map((b) => ({
    ...b,
    changes: b.changes.filter((c) => c.record.store !== 'plannerExtensions'),
  }))
  check(validPage({ ...page, batches }), 500, 'page')
}
export const key = (a: string, b: string) => JSON.stringify([a, b])
const references: Record<string, Store> = {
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
export const immutable = new Set([
  'approvals',
  'goalResults',
  'entryHistory',
  'targetRevisions',
  'cashReversals',
  'reallocations',
  'seedReceipts',
])
// Snapshot writes can carry historical operation IDs. They must still retain
// every acknowledged journal entry and the evidence supporting each receipt.
export function preserveEvidence(old: DataRow, row: DataRow) {
  const earlier = old as unknown as Extension
  const later = row as unknown as Extension
  if (earlier.id === 'finance' && later.id === 'finance') {
    for (const field of ['history', 'labelHistory'] as const) {
      const recorded = earlier.value[field]
      check(canonical(recorded) === canonical(later.value[field].slice(0, recorded.length)), 409, 'immutable')
    }
    const retained = new Set(later.value.extras.map((r) => r.id))
    check(
      earlier.value.extras.every((r) => retained.has(r.id)),
      409,
      'immutable',
    )
  }
  if (earlier.id === 'imports' && later.id === 'imports') {
    const retained = new Map(later.value.receipts.map((r) => [r.id, r]))
    for (const evidence of earlier.value.receipts) {
      const current = retained.get(evidence.id)
      check(
        current &&
          (!evidence.reversedAt || current.reversedAt === evidence.reversedAt) &&
          canonical({ ...current, reversedAt: evidence.reversedAt }) === canonical(evidence),
        409,
        'immutable',
      )
    }
  }
}
export function edges({ store, row }: Saved) {
  const result: { store: Store; id: string }[] = []
  for (const [field, target] of Object.entries(references)) {
    const value = row[field]
    if (typeof value === 'string') result.push({ store: target, id: value })
  }
  if (store === 'plannerExtensions') {
    const extension = row as unknown as Extension
    if (extension.id === 'finance') {
      const extras = new Set(extension.value.extras.map((r) => r.id))
      const edits = new Set<string>()
      for (const entry of extension.value.history) {
        const identity = JSON.stringify([entry.table, entry.id, entry.opId])
        const isFact = journalSchema.get(entry.table)
        check(
          !edits.has(identity) &&
            isFact &&
            isFact(entry.after) &&
            entry.after.id === entry.id &&
            entry.after.updatedAt === entry.at &&
            entry.after.lastOpId === entry.opId &&
            entry.after.revision === (entry.before?.revision ?? 0) + 1 &&
            entry.after.createdAt === (entry.before?.createdAt ?? entry.at) &&
            (!entry.before || (entry.before.id === entry.id && isFact(entry.before))),
          422,
          'history',
        )
        edits.add(identity)
        if (entry.table === 'extras') check(extras.has(entry.id), 422, 'history')
        else result.push({ store: entry.table, id: entry.id })
      }
      for (const cash of extension.value.extras)
        if (cash.planId) result.push({ store: 'incomePlans', id: cash.planId })
    }
    if (extension.id === 'imports') {
      for (const receipt of extension.value.receipts) {
        for (const fact of receipt.evidence) {
          if (fact.planId) result.push({ store: 'incomePlans', id: fact.planId })
          if (fact.categoryId) result.push({ store: 'budgetCategories', id: fact.categoryId })
        }
      }
    }
    if (extension.id === 'reviewPlans') {
      for (const [period, plan] of Object.entries(extension.value)) {
        check(/^(week|month)2027-/.test(period) && plan.priority.length <= 3)
        dayNumber(period.replace(/^(week|month)/, '') as DateKey)
        if (plan.recovery) dayNumber(plan.recovery)
        for (const item of plan.priority) {
          dayNumber(item.date)
          check(Number.isSafeInteger(item.minute) && item.minute >= 0 && item.minute < 1440)
        }
      }
    }
  }
  if (store === 'occurrences') check(row.id !== row.mergedIntoId, 422, 'dependency')
  if (store === 'entryHistory') {
    for (const image of [row.before, row.after]) {
      if (!image) continue
      dictionary(image)
      check(image.entryId === row.entryId, 422, 'dependency')
      if (typeof image.mergedIntoId === 'string')
        result.push({ store: 'occurrences', id: image.mergedIntoId })
    }
  }
  if (store === 'goalResults' && row.kind === 'correct' && row.replacement) {
    const audit = (row.replacement as { auditOccurrenceId?: string }).auditOccurrenceId
    if (audit) result.push({ store: 'occurrences', id: audit })
  }
  if (store === 'reviews') {
    const priorities =
      (row.approved as { summary: { nextPriorityOccurrenceIds?: string[] } } | null)?.summary
        .nextPriorityOccurrenceIds ?? []
    for (const id of priorities) result.push({ store: 'occurrences', id })
  }
  if (store === 'settings') {
    const value = row as unknown as PlannerSettings
    check(
      value.id === value.ownerId &&
        value.outboundMinute >= 0 &&
        value.outboundMinute < 1440 &&
        value.suggestedMinutes > 0 &&
        value.heavyMinutes > 0 &&
        value.protectedWindow.start <= value.protectedWindow.end &&
        (value.capacityMinutes === null || value.capacityMinutes >= 0) &&
        value.workWindows?.every(
          (w) => w.startMinute >= 0 && w.startMinute < w.endMinute && w.endMinute <= 1440,
        ) !== false,
      422,
      'settings',
    )
  }
  if (store === 'cashReversals') {
    const change = row as unknown as CashReversal
    check(
      !change.deletedAt &&
        change.sourceRevision > 0 &&
        change.reason.trim() &&
        change.before.id === change.sourceId &&
        change.before.revision === change.sourceRevision &&
        (!change.after ||
          (change.after.id === change.sourceId && change.after.revision === change.sourceRevision + 1)),
      422,
      'history',
    )
    result.push({ store: change.source, id: change.sourceId })
  }
  if (store === 'reallocations') {
    const change = row as unknown as Reallocation
    check(
      !change.deletedAt &&
        change.reason.trim() &&
        change.amountCents > 0 &&
        change.sourceBefore >= change.amountCents &&
        change.destinationBefore >= 0 &&
        Number.isSafeInteger(change.destinationBefore + change.amountCents) &&
        (change.sourceCategoryId !== change.destinationCategoryId ||
          change.sourceMonth !== change.destinationMonth),
      422,
      'history',
    )
  }
  if (store === 'approvals') {
    const selected = row.selectedKeys as string[]
    check(/^[a-f0-9]{64}$/.test(String(row.reviewedDigest)))
    check(selected.length > 0 && selected.length <= 100 && selected.length === new Set(selected).size)
    const changes = row.changes as { store: Store; id: string }[]
    check(
      !row.deletedAt &&
        changes.length > 0 &&
        changes.length <= 4096 &&
        !changes.some((r) => r.store === 'approvals') &&
        new Set(changes.map((r) => key(r.store, r.id))).size === changes.length,
      422,
      'approval',
    )
    result.push(...changes)
  }
  return result
}
function project(rows: Map<string, Saved>, batch: Batch, at: string) {
  try {
    const s = createSession(at, false, batch.ownerId)
    s.opId = batch.opId
    for (const table of Object.values(s.data)) table.length = 0
    for (const record of rows.values()) {
      const { store, row } = record
      if (store === 'plannerExtensions') {
        check(['finance', 'imports', 'layouts', 'capacity', 'reviewPlans'].includes(row.id))
        Object.assign(s, { [row.id]: row.value })
      } else if (Object.hasOwn(s.data, store)) {
        const list = s.data[store as keyof typeof s.data] as Row[]
        list.push(row)
      }
      for (const ref of edges(record)) check(rows.has(key(ref.store, ref.id)), 422, 'dependency')
    }
    // A planner never gains a salary slot or second seed just by connecting an account.
    const settings = rows.get(key('settings', batch.ownerId))?.row
    const receipt = rows.get(key('seedReceipts', batch.ownerId + ':seed:1'))?.row
    check(
      settings &&
        !settings.deletedAt &&
        receipt &&
        !receipt.deletedAt &&
        receipt.version === 1 &&
        receipt.pack === 'planner-2027',
      422,
      'seed',
    )
    const installed = receipt.installedIds as string[]
    const baseline = new Set([
      batch.ownerId,
      ...Array.from({ length: 13 }, (_, i) => batch.ownerId + ':category:' + i).filter((id) =>
        rows.has(key('budgetCategories', id)),
      ),
      ...s.data.monthlyTargets.map((r) => r.id),
    ])
    check(
      baseline.size === 26 &&
        installed.length === 26 &&
        new Set(installed).size === 26 &&
        installed.every((id) => baseline.has(id)),
      422,
      'seed',
    )
    const identities = new Set([...rows.values()].map((record) => record.row.id))
    for (const { store, row } of rows.values()) {
      if (store === 'seedReceipts') {
        const ids = row.installedIds as string[]
        check(
          ids.length > 0 && new Set(ids).size === ids.length && ids.every((id) => identities.has(id)),
          422,
          'seed',
        )
      }
    }
    if (batch.protocol === 2)
      for (const id of ['finance', 'imports', 'layouts', 'capacity', 'reviewPlans'])
        check(rows.has(key('plannerExtensions', id)), 422, 'extension')
    s.data.monthlyTargets.sort((a, b) => a.month.localeCompare(b.month))
    s.data.targetRevisions.sort((a, b) => a.resultingRevision - b.resultingRevision)
    validate(s)
    return s
  } catch (e) {
    if (e instanceof Problem) throw e
    throw new Problem(422, 'graph')
  }
}

export function validateGraph(
  rows: Map<string, Saved>,
  batch: Batch,
  at: string,
  before?: Map<string, Saved>,
) {
  const next = project(rows, batch, at)
  if (!before) return
  if (batch.snapshot) {
    // Legacy workspaces may predate the five extension keys. Their ordinary
    // rows still form the authoritative baseline for a populated restore.
    const previous = project(before, { ...batch, protocol: 1 }, at)
    validateRestoreLedger(previous, next)
    return
  }
  const previous = project(before, batch, at)
  const approvals = batch.changes.filter((c) => c.store === 'approvals')
  check(approvals.length <= 1)
  if (approvals.length === 1) {
    const approved = edges(approvals[0])
      .map((r) => key(r.store, r.id))
      .sort()
    const written = batch.changes
      .filter((c) => c.store !== 'approvals' && c.store !== 'plannerExtensions')
      .map((r) => key(r.store, r.row.id))
      .sort()
    check(written.length && JSON.stringify(approved) === JSON.stringify(written), 422, 'approval')
  }
  try {
    // The journal is stamped at the offline command time. Current-day eligibility was checked above.
    const journal =
      next.finance.history.slice(previous.finance.history.length)[0] ??
      next.finance.labelHistory.slice(previous.finance.labelHistory.length)[0]
    if (journal) next.now = journal.at
    validate(next, previous)
  } catch {
    throw new Problem(422, 'history')
  }
}
