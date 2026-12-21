import { assertBudgetGraph, budgetDate, expenseCandidates } from '@/contract/budget'
import { dayNumber } from '@/contract/calendar'
import { row, type Session } from '@/session/model'
import type {
  Allocation,
  Bill,
  BillRule,
  BudgetCategory,
  BudgetGroup,
  DateKey,
  Expense,
  IncomePlan,
  IncomeSource,
  MonthKey,
  Row,
} from '@/types/planner'
import { incomeSources, type Ledger } from './model'
import { graph, markers, summary } from './selectors'

type Table = keyof Ledger
type RecordOf<K extends Table> = Ledger[K]
type Fields<K extends Table> = Omit<RecordOf<K>, keyof Row> & Partial<Row>

function check(test: unknown, why: string): asserts test {
  if (!test) throw new RangeError(why)
}
function records<K extends Table>(s: Session, table: K): RecordOf<K>[] {
  return (table === 'extras' ? s.finance.extras : s.data[table as Exclude<Table, 'extras'>]) as RecordOf<K>[]
}
function current<K extends Table>(s: Session, table: K, id: string) {
  const r = records(s, table).find((v) => v.id === id)
  check(r && r.deletedAt === null && r.ownerId === s.ownerId, 'That budget record is no longer available.')
  return r
}
function normal(label: string) {
  return label.trim().normalize('NFKC').replace(/\s+/g, ' ').toLocaleLowerCase('en-ZA')
}

type Guard = (v: unknown) => boolean
const label: Guard = (v) => typeof v === 'string' && !!v.trim() && v.length <= 256
const note: Guard = (v) => typeof v === 'string' && v.length <= 2048
const id: Guard = (v) => typeof v === 'string' && /^[\w:-]{1,256}$/.test(v)
const bool: Guard = (v) => typeof v === 'boolean'
const date: Guard = (v) => typeof v === 'string' && Number.isInteger(dayNumber(v as DateKey))
const month: Guard = (v) => typeof v === 'string' && /^2027-(0[1-9]|1[0-2])$/.test(v)
const instant: Guard = (v) =>
  typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v
const cents: Guard = (v) => Number.isSafeInteger(v)
const nonNegative: Guard = (v) => typeof v === 'number' && cents(v) && v >= 0
const positive: Guard = (v) => typeof v === 'number' && cents(v) && v > 0
const day: Guard = (v) => typeof v === 'number' && positive(v) && v <= 31
const minute: Guard = (v) => typeof v === 'number' && nonNegative(v) && v < 1440
const optional =
  (guard: Guard): Guard =>
  (v) =>
    v === null || guard(v)
const oneOf =
  (...values: string[]): Guard =>
  (v) =>
    typeof v === 'string' && values.includes(v)
const plain = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype
const metadata = {
  id,
  ownerId: id,
  createdAt: instant,
  updatedAt: instant,
  revision: positive,
  lastOpId: id,
  deletedAt: optional(instant),
}
const schema: Record<Table, Record<string, Guard>> = {
  budgetMonths: {
    month,
    openingCashCents: optional(cents),
    earmarkedCents: nonNegative,
    drawEnabled: bool,
    essentialsReviewed: bool,
  },
  incomePlans: {
    month,
    source: oneOf(...incomeSources),
    expectedCents: optional(nonNegative),
    recurringConfirmed: bool,
    nominalDay: optional(day),
    overrideDate: optional(date),
    minuteOfDay: optional(minute),
  },
  incomeReceipts: { planId: id, date, amountCents: positive },
  budgetCategories: { label, group: oneOf('fixedEssentials', 'debtSavings', 'variable'), archived: bool },
  allocations: {
    month,
    categoryId: id,
    amountCents: nonNegative,
    essentialCents: optional(nonNegative),
    rollover: bool,
    rolloverOverrides: (v) => plain(v) && Object.entries(v).every(([k, value]) => date(k) && bool(value)),
  },
  billRules: {
    categoryId: id,
    label,
    firstMonth: month,
    lastMonth: month,
    nominalDay: day,
    minuteOfDay: optional(minute),
    amountCents: positive,
  },
  bills: {
    month,
    label,
    categoryId: id,
    ruleId: optional(id),
    dueDate: optional(date),
    minuteOfDay: optional(minute),
    amountCents: positive,
    overridden: bool,
  },
  expenses: {
    date,
    categoryId: id,
    billId: optional(id),
    amountCents: positive,
    merchant: optional(note),
    note: optional(note),
  },
  refunds: { date, expenseId: id, amountCents: positive },
  reserveSnapshots: { date, amountCents: nonNegative },
  reserveTransfers: {
    date,
    amountCents: positive,
    categoryId: optional(id),
    direction: oneOf('toReserve', 'fromReserve'),
    reversesId: optional(id),
  },
  runwayScenarios: {
    month,
    label,
    draw: (v) =>
      plain(v) &&
      ((v.mode === 'exclude' && Object.keys(v).length === 1) ||
        (v.mode === 'sustainable' && Object.keys(v).length === 2 && nonNegative(v.netCents))),
  },
  extras: {
    kind: oneOf('other', 'split', 'internal'),
    date,
    amountCents: positive,
    merchant: label,
    note: optional(note),
    planId: optional(id),
    pairRef: optional(note),
  },
}
function decode(s: Session, t: Table, r: Ledger[Table]) {
  const guards: Record<string, Guard> = { ...metadata, ...schema[t] }
  check(Object.keys(r).length === Object.keys(guards).length, 'Unexpected fields in ' + t)
  for (const [key, valid] of Object.entries(guards))
    check(Object.hasOwn(r, key) && valid(Reflect.get(r, key)), 'Invalid ' + key + ' in ' + t + '.')
  check(r.ownerId === s.ownerId, 'Wrong budget owner.')
  if (!r.deletedAt && 'date' in r) {
    check(
      s.phase !== 'preview' && r.date <= s.today,
      'Future actuals cannot be posted. Choose a booked date or use the sample workspace.',
    )
  }
}

// Each reserved natural key stays unique through corrections, deletion and
// re-entry. An explicit null link has no key in the Stage 2 compound index.
function natural(table: Table, r: Ledger[Table]): string | null {
  const key: Partial<Record<Table, string[]>> = {
    budgetMonths: ['month'],
    incomePlans: ['month', 'source'],
    incomeReceipts: ['planId'],
    allocations: ['month', 'categoryId'],
    bills: ['ruleId', 'month'],
    expenses: ['billId'],
    reserveSnapshots: ['date'],
    reserveTransfers: ['reversesId'],
    runwayScenarios: ['month'],
  }
  const fields = key[table]
  if (!fields) return null
  const values = fields.map((f) => Reflect.get(r, f))
  return values.includes(null) ? null : JSON.stringify(values)
}

const tables = Object.keys(schema) as Table[]

// Audit entries are grouped by operation and record. Compare the complete
// write set before accepting the batch, including facts outside Session.data.
function validateWrites(s: Session, previous: Session) {
  const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  const old = previous.finance,
    next = s.finance
  check(
    eq(old.history, next.history.slice(0, old.history.length)) &&
      eq(old.labelHistory, next.labelHistory.slice(0, old.labelHistory.length)),
    'Budget history cannot be overwritten.',
  )
  const edits = next.history.slice(old.history.length)
  const changes = new Map(edits.map((e) => [e.id, e]))
  check(edits.length === changes.size, 'Repeated budget edit.')
  for (const table of tables) {
    const prior = new Map(records(previous, table).map((r) => [r.id, r]))
    for (const r of records(s, table)) {
      const before = prior.get(r.id)
      prior.delete(r.id)
      if (before && eq(before, r)) continue
      const e = changes.get(r.id)
      check(
        e &&
          e.table === table &&
          e.opId === s.opId &&
          e.at === s.now &&
          eq(e.before, before ?? null) &&
          eq(e.after, r),
        'Budget changes require before and after evidence.',
      )
      check(
        r.revision === (before?.revision ?? 0) + 1 &&
          r.lastOpId === s.opId &&
          r.updatedAt === s.now &&
          r.createdAt === (before?.createdAt ?? s.now),
        'Stale budget revision.',
      )
      changes.delete(r.id)
    }
    check(prior.size === 0, 'Budget rows cannot be erased.')
  }
  check(!changes.size, 'Unmatched budget evidence.')
  const labels = { ...old.labels }
  for (const e of next.labelHistory.slice(old.labelHistory.length)) {
    check(
      e.opId === s.opId &&
        e.at === s.now &&
        incomeSources.includes(e.source) &&
        labels[e.source] === e.before,
      'Stale label change.',
    )
    labels[e.source] = e.after
  }
  check(eq(labels, next.labels), 'Labels require a recorded change.')
}

export function validateBudget(s: Session, previous?: Session) {
  if (previous) validateWrites(s, previous)
  const seen = new Set<string>()
  for (const t of tables) {
    const reserved = new Set<string>()
    for (const r of records(s, t)) {
      decode(s, t, r)
      const key = natural(t, r)
      check(!seen.has(r.id), 'Duplicate budget identity.')
      seen.add(r.id)
      if (key !== null) {
        check(!reserved.has(key), 'That settlement or budget occurrence already exists.')
        reserved.add(key)
      }
    }
  }
  const g = graph(s)
  assertBudgetGraph(s.ownerId, g)
  const names = incomeSources.map((k) => s.finance.labels[k])
  check(
    names.every(label) && new Set(names.map(normal)).size === names.length,
    'Give each income source a different name.',
  )
  const categories = g.budgetCategories.filter((c) => !c.archived)
  check(
    new Set(categories.map((c) => normal(c.label))).size === categories.length,
    'An active category already has that name.',
  )
  for (const r of g.billRules) {
    for (const m of g.budgetMonths) {
      if (m.month < r.firstMonth || m.month > r.lastMonth) continue
      // A deliberately skipped occurrence retains its identity as an
      // overridden tombstone. Updating the rule must not recreate it.
      check(
        s.data.bills.some((b) => b.ruleId === r.id && b.month === m.month && (!b.deletedAt || b.overridden)),
        'Each recurring bill must have one occurrence per month.',
      )
    }
  }
  const pairs = new Set<string>()
  const splitDates = new Set<string>()
  for (const t of s.finance.extras.filter((x) => !x.deletedAt)) {
    check((t.kind === 'split') === (t.planId !== null), 'Only split pay can reference an income occurrence.')
    check((t.kind === 'internal') === (t.pairRef !== null), 'Internal transfers require both sides.')
    if (t.kind === 'split') {
      const primary = g.incomeReceipts.find((r) => r.planId === t.planId)
      check(primary, 'Split income needs its original settlement.')
      const key = JSON.stringify([t.planId, t.date])
      check(
        primary.date !== t.date && !splitDates.has(key),
        'Combine verified same-day salary lines in one settlement.',
      )
      splitDates.add(key)
    }
    if (t.pairRef !== null) {
      check(t.pairRef.trim() && !pairs.has(t.pairRef), 'Invalid or repeated internal transfer pair.')
      pairs.add(t.pairRef)
    }
  }
  markers(s) // Validate settlement totals even when parts fall in different cash periods.
  check(g.budgetMonths.length === 12, 'The 2027 budget must have twelve months.')
  for (const m of g.budgetMonths) {
    check(
      g.incomePlans.filter((p) => p.month === m.month).length === 3,
      'Keep both salary slots and the optional draw.',
    )
    // These checks include all supplemental dated receipts, reserve balances,
    // linked reversals and aggregate bounds before the draft becomes visible.
    summary(s, m.month)
  }
}

function write<K extends Table>(
  s: Session,
  table: K,
  before: RecordOf<K> | undefined,
  value: RecordOf<K>,
): RecordOf<K> {
  const list = records(s, table)
  const history = s.finance.history
  const edit = history.find((h) => h.opId === s.opId && h.table === table && h.id === value.id)
  const next = structuredClone({
    ...value,
    revision: before ? before.revision + (edit ? 0 : 1) : 1,
    lastOpId: s.opId,
    updatedAt: s.now,
  }) as RecordOf<K>
  decode(s, table, next)
  if (before) list[list.indexOf(before)] = next
  else list.push(next)
  if (edit) edit.after = structuredClone(next)
  else
    history.push({
      opId: s.opId,
      at: s.now,
      table,
      id: next.id,
      before: before ? structuredClone(before) : null,
      after: structuredClone(next),
    })
  return next
}

function resetReview(s: Session, month: MonthKey) {
  const before = s.data.budgetMonths.find((m) => m.month === month && !m.deletedAt)
  if (before?.essentialsReviewed) write(s, 'budgetMonths', before, { ...before, essentialsReviewed: false })
}

function materialise(s: Session, rule: BillRule) {
  const payments = new Set(s.data.expenses.filter((e) => !e.deletedAt).map((e) => e.billId))
  for (const { month } of s.data.budgetMonths) {
    const old = s.data.bills.find((b) => b.ruleId === rule.id && b.month === month)
    const protectedBill = old && !old.deletedAt && (old.overridden || payments.has(old.id))
    if (month < rule.firstMonth || month > rule.lastMonth) {
      check(!protectedBill, 'Keep settled and individually changed bills in the series.')
      if (old && !old.deletedAt) write(s, 'bills', old, { ...old, deletedAt: s.now })
      continue
    }
    if (protectedBill || old?.overridden) continue
    const value: Bill = {
      ...(old ?? row(s)),
      deletedAt: null,
      month,
      label: rule.label,
      categoryId: rule.categoryId,
      ruleId: rule.id,
      amountCents: rule.amountCents,
      dueDate: budgetDate(month, rule.nominalDay),
      minuteOfDay: rule.minuteOfDay,
      overridden: false,
    }
    if (!old || JSON.stringify(old) !== JSON.stringify(value)) write(s, 'bills', old, value)
  }
}

function copyPayday(s: Session, before: IncomePlan | undefined, plan: IncomePlan) {
  if (before?.nominalDay === plan.nominalDay || plan.nominalDay === null) return
  for (const next of s.data.incomePlans) {
    if (
      next.deletedAt ||
      next.month <= plan.month ||
      next.source !== plan.source ||
      next.overrideDate ||
      (next.nominalDay !== null && next.nominalDay !== before?.nominalDay) ||
      s.data.incomeReceipts.some((r) => !r.deletedAt && r.planId === next.id)
    )
      continue
    write(s, 'incomePlans', next, { ...next, nominalDay: plan.nominalDay })
  }
}
function checkDraw(s: Session, planId: string) {
  const plan = current(s, 'incomePlans', planId)
  if (plan.source === 'laisDraw')
    check(
      s.data.budgetMonths.some((m) => m.month === plan.month && m.drawEnabled),
      'Enable the LAIS draw for this occurrence before recording it.',
    )
}

// Writers apply only to the repository's disposable draft. Graph validation
// happens at the end, so dependent writes can be approved as a single operation.
export function saveBudget<K extends Table>(
  s: Session,
  table: K,
  fields: Fields<K>,
  id?: string,
  distinct = false,
): RecordOf<K> {
  check(Object.hasOwn(schema, table), 'Unknown budget table.')
  const payload = structuredClone(fields)
  if (payload.ownerId !== undefined) check(payload.ownerId === s.ownerId, 'Wrong budget owner.')
  check(!payload.deletedAt, 'Cannot save a deleted record.')
  for (const k of Object.keys(payload))
    check(Object.hasOwn(metadata, k) || Object.hasOwn(schema[table], k), 'Unexpected field ' + k + '.')
  const candidate = { ...payload, ...row(s) } as RecordOf<K>
  const key = natural(table, candidate)
  const matching = key === null ? undefined : records(s, table).find((r) => natural(table, r) === key)
  const old = id !== undefined ? current(s, table, id) : matching
  if (matching && id !== undefined) check(matching.id === id, 'That occurrence is already reserved.')
  if (matching && !matching.deletedAt && id === undefined) {
    check(
      table !== 'incomeReceipts',
      'That salary or draw is already settled. Correct the original receipt instead.',
    )
    check(table !== 'expenses', 'This bill is already paid.')
    check(table !== 'reserveTransfers', 'This transfer has already been reversed.')
  }
  if (payload.id !== undefined) check(payload.id === old?.id, 'Budget record identity changed.')
  if (payload.revision !== undefined)
    check(payload.revision === old?.revision, 'Budget record changed. Review the current version.')
  if (old) {
    if (['budgetMonths', 'allocations', 'incomePlans', 'runwayScenarios'].includes(table))
      check(natural(table, old) === key, 'This budget occurrence has a fixed identity.')
    Object.assign(candidate, { id: old.id, createdAt: old.createdAt })
  }
  if (table === 'expenses') {
    const e = candidate as Expense
    const peers = s.data.expenses
    check(
      !e.billId || !peers.some((p) => p.id !== e.id && !p.deletedAt && p.billId === e.billId),
      'This bill is already paid.',
    )
    if (!distinct && expenseCandidates(e, peers).length)
      throw new Error(
        'Possible duplicate purchase. Review the matching expense and confirm a separate transaction.',
      )
  }
  if (
    (table === 'extras' || table === 'incomeReceipts') &&
    'planId' in candidate &&
    candidate.planId &&
    (!old || old.deletedAt || !('planId' in old) || old.planId !== candidate.planId)
  )
    checkDraw(s, candidate.planId)
  if (table === 'bills' && old) {
    const b = candidate as Bill
    const prior = old as Bill
    check(
      b.month === prior.month && b.ruleId === prior.ruleId,
      'Bill date overrides must keep the original occurrence.',
    )
    if (b.ruleId) b.overridden = true
  }
  if ('categoryId' in candidate && candidate.categoryId) {
    const c = current(s, 'budgetCategories', candidate.categoryId)
    check(
      !c.archived || (old && 'categoryId' in old && old.categoryId === c.id),
      'Choose an active category.',
    )
  }
  const next = write(s, table, old, candidate)
  if (table === 'billRules') materialise(s, next as BillRule)
  if (table === 'incomePlans') copyPayday(s, old as IncomePlan | undefined, next as IncomePlan)
  if (table === 'allocations') {
    const before = old as Allocation | undefined
    const after = next as Allocation
    if (
      before?.amountCents !== after.amountCents ||
      before?.essentialCents !== after.essentialCents ||
      before?.deletedAt
    )
      resetReview(s, after.month)
  }
  return next
}

export function voidBudget(s: Session, table: Table, id: string) {
  check(
    !['budgetMonths', 'incomePlans', 'runwayScenarios'].includes(table),
    'Clear this plan’s inputs instead of removing the slot.',
  )
  const old = current(s, table, id)
  const g = graph(s)
  if (table === 'expenses')
    check(!g.refunds.some((r) => r.expenseId === id), 'Remove dependent refunds before voiding a purchase.')
  if (table === 'bills') {
    check(!g.expenses.some((r) => r.billId === id), 'This bill already has a payment.')
    const bill = old as Bill
    if (bill.ruleId) {
      write(s, 'bills', bill, { ...bill, overridden: true, deletedAt: s.now })
      return
    }
  }
  if (table === 'reserveTransfers')
    check(!g.reserveTransfers.some((t) => t.reversesId === id), 'This transfer has already been reversed.')
  if (table === 'billRules') {
    const bills = g.bills.filter((b) => b.ruleId === id)
    check(
      !bills.some((b) => b.overridden || g.expenses.some((e) => e.billId === b.id)),
      'Keep series with settled or overridden bills.',
    )
    for (const b of bills) write(s, 'bills', b, { ...b, deletedAt: s.now })
  }
  if (table === 'allocations') resetReview(s, (old as Allocation).month)
  write(s, table, old, { ...old, deletedAt: s.now })
}

export function addCategory(s: Session, label: string, group: BudgetGroup = 'variable'): BudgetCategory {
  return saveBudget(s, 'budgetCategories', { label: label.trim(), group, archived: false })
}
export function setLabel(s: Session, source: IncomeSource, value: string) {
  const next = value.trim()
  check(incomeSources.includes(source) && label(next), 'Choose a label for this source.')
  const before = s.finance.labels[source]
  if (before === next) return
  const prior = s.finance.labelHistory.find((h) => h.source === source && h.opId === s.opId)
  if (prior) prior.after = next
  else s.finance.labelHistory.push({ source, opId: s.opId, at: s.now, before, after: next })
  s.finance.labels[source] = next
}

export function reallocate(
  s: Session,
  fromAllocationId: string,
  toAllocationId: string,
  amountCents: number,
) {
  check(fromAllocationId !== toAllocationId, 'Select two different allocations.')
  const a = current(s, 'allocations', fromAllocationId)
  const b = current(s, 'allocations', toAllocationId)
  check(
    positive(amountCents) && amountCents <= a.amountCents,
    'Enter a positive amount within the source allocation.',
  )
  const left = a.amountCents - amountCents
  saveBudget(
    s,
    'allocations',
    {
      ...a,
      amountCents: left,
      essentialCents: a.essentialCents === null ? null : Math.min(a.essentialCents, left),
    },
    a.id,
  )
  saveBudget(s, 'allocations', { ...b, amountCents: b.amountCents + amountCents }, b.id)
}

export function undoBudget(s: Session, opId: string) {
  const edits = s.finance.history.filter((h) => h.opId === opId)
  const labels = s.finance.labelHistory.filter((h) => h.opId === opId)
  check(opId !== s.opId && (edits.length || labels.length), 'There is no earlier budget change to undo.')
  for (const edit of edits) {
    const now = records(s, edit.table).find((r) => r.id === edit.id)
    check(
      now && now.lastOpId === opId && now.revision === edit.after.revision,
      'This item has changed. Review it before reversing.',
    )
  }
  for (const edit of labels)
    check(
      s.finance.labelHistory.findLast((h) => h.source === edit.source)?.opId === opId,
      'Income label has since changed.',
    )
  for (const edit of edits.reverse()) {
    const now = records(s, edit.table).find((r) => r.id === edit.id)!
    write(s, edit.table, now, edit.before ?? { ...now, deletedAt: s.now })
  }
  for (const edit of labels) setLabel(s, edit.source, edit.before)
  validateBudget(s)
}
