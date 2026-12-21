import {
  availableCash,
  budgetDate,
  budgetEnvelopes,
  budgetPlan,
  budgetSurplus,
  freedomRunway,
  householdForecast,
  portionBurn,
  reserveBalance,
} from '@/contract/budget'
import { dayNumber } from '@/contract/calendar'
import type { Session } from '@/session/model'
import type {
  Allocation,
  BudgetCategory,
  DateKey,
  IncomePlan,
  IncomeReceipt,
  IncomeSource,
  MonthKey,
  Row,
} from '@/types/planner'
import type { BudgetData } from './model'

// Manual amounts run through a decimal grammar before converting to integer
// cents. Grouping must be consistent. Never round an extra fractional digit.
export function parseCents(text: string, negative = false): number {
  const input = text.trim().replace(/\s+/gu, ' ').replace(/^R\s*/i, '')
  const amount = input.replace(/^-/, '')
  if (!negative && input.startsWith('-')) throw new Error('Enter a non-negative amount.')
  const parts = /^(\d+|\d{1,3}(?: \d{3})+|\d{1,3}(?:,\d{3})+|\d{1,3}(?:\.\d{3})+)(?:([.,])(\d{1,2}))?$/.exec(
    amount,
  )
  if (
    !parts ||
    (parts[2] && parts[1].includes(parts[2])) ||
    (parts[1].includes('.') && parts[2] !== ',') ||
    amount.length > 32
  )
    throw new Error('Enter a rand amount with up to two decimal places.')
  const cents = Number(parts[1].replace(/[ ,.]/g, '') + (parts[3] ?? '').padEnd(2, '0'))
  if (!Number.isSafeInteger(cents)) throw new Error('Amount exceeds the allowed range.')
  return input.startsWith('-') && cents ? -cents : cents
}

export function byMonth(date: DateKey): MonthKey {
  return date.slice(0, 7) as MonthKey
}
export function activeBudgetMonth(date: DateKey): MonthKey {
  const month = byMonth(date)
  if (month < '2027-01') return '2027-01'
  if (month > '2027-12') return '2027-12'
  return month
}
export function payday(plan: IncomePlan): DateKey | null {
  return plan.overrideDate ?? (plan.nominalDay === null ? null : budgetDate(plan.month, plan.nominalDay))
}

const active = (r: Row) => r.deletedAt === null
export function graph(s: Session): BudgetData {
  const d = s.data
  return {
    budgetMonths: d.budgetMonths.filter(active),
    incomePlans: d.incomePlans.filter(active),
    incomeReceipts: d.incomeReceipts.filter(active),
    budgetCategories: d.budgetCategories.filter(active),
    allocations: d.allocations.filter(active),
    billRules: d.billRules.filter(active),
    bills: d.bills.filter(active),
    expenses: d.expenses.filter(active),
    refunds: d.refunds.filter(active),
    reserveSnapshots: d.reserveSnapshots.filter(active),
    reserveTransfers: d.reserveTransfers.filter(active),
    runwayScenarios: d.runwayScenarios.filter(active),
  }
}

function sum(values: number[]): number {
  const cents = Number(values.reduce((v, n) => v + BigInt(n), 0n))
  if (!Number.isSafeInteger(cents)) throw new Error('Combined amounts exceed the safe cent range.')
  return cents
}
const total = (rows: { amountCents: number }[]) => sum(rows.map((r) => r.amountCents))
function participant(g: BudgetData, p: IncomePlan) {
  return p.source !== 'laisDraw' || g.budgetMonths.some((m) => m.month === p.month && m.drawEnabled)
}

export type Marker = {
  id: string
  kind: 'bill' | 'income'
  label: string
  date: DateKey
  amountCents: number | null
  settled: boolean
  minute: number | null
  month: MonthKey
}
export function markers(s: Session): Marker[] {
  const g = graph(s)
  const results: Marker[] = []
  // Preserve the expected calendar slot, but once settled show the actual
  // amount. Use the booked date for an otherwise undated occurrence.
  const paid = new Map(g.expenses.map((e) => [e.billId, e]))
  for (const b of g.bills) {
    const payment = paid.get(b.id)
    const date = b.dueDate ?? payment?.date
    if (date)
      results.push({
        id: b.id,
        kind: 'bill',
        date,
        month: b.month,
        label: b.label,
        amountCents: payment?.amountCents ?? b.amountCents,
        minute: b.minuteOfDay,
        settled: paid.has(b.id),
      })
  }
  const received = new Map(g.incomeReceipts.map((r) => [r.planId, r]))
  for (const p of g.incomePlans) {
    const receipt = received.get(p.id)
    const date = payday(p) ?? receipt?.date
    if (!date || (!participant(g, p) && !receipt)) continue
    const additional = s.finance.extras.filter((t) => active(t) && t.planId === p.id)
    results.push({
      id: p.id,
      kind: 'income',
      date,
      month: p.month,
      label: s.finance.labels[p.source],
      amountCents: receipt ? total([receipt, ...additional]) : p.expectedCents,
      minute: p.minuteOfDay,
      settled: received.has(p.id),
    })
  }
  const timed = (m: Marker) => m.minute ?? (m.kind === 'bill' ? 0 : 1439)
  return results.sort(
    (a, b) => a.date.localeCompare(b.date) || timed(a) - timed(b) || a.kind.localeCompare(b.kind),
  )
}

export interface Transaction {
  id: string
  table: 'expenses' | 'refunds' | 'incomeReceipts' | 'reserveTransfers' | 'extras'
  kind: 'expense' | 'refund' | 'income' | 'reserve' | 'internal'
  date: DateKey
  amountCents: number
  delta: number
  merchant: string
  note: string | null
  categoryId: string | null
  source: IncomeSource | null
  billId: string | null
  planId: string | null
  revision: number
}
export function transactions(s: Session): Transaction[] {
  const g = graph(s)
  const tx: Transaction[] = []
  const fromPlan = new Map(g.incomePlans.map((p) => [p.id, p.source]))
  const names = new Map(g.budgetCategories.map((c) => [c.id, c.label]))
  const originals = new Map(g.expenses.map((e) => [e.id, e]))
  function base(r: { id: string; date: DateKey; amountCents: number; revision: number }) {
    const { id, date, amountCents, revision } = r
    return {
      id,
      date,
      amountCents,
      revision,
      delta: amountCents,
      source: null,
      billId: null,
      planId: null,
      categoryId: null,
      note: null,
    }
  }
  for (const e of g.expenses)
    tx.push({
      ...base(e),
      table: 'expenses',
      kind: 'expense',
      delta: -e.amountCents,
      merchant: e.merchant || names.get(e.categoryId) || 'Expense',
      note: e.note,
      categoryId: e.categoryId,
      billId: e.billId,
    })
  for (const r of g.refunds) {
    const e = originals.get(r.expenseId)!
    tx.push({
      ...base(r),
      table: 'refunds',
      kind: 'refund',
      categoryId: e.categoryId,
      merchant: e.merchant || names.get(e.categoryId) || 'Refund',
      billId: e.billId,
    })
  }
  for (const r of g.incomeReceipts) {
    const source = fromPlan.get(r.planId)!
    tx.push({
      ...base(r),
      table: 'incomeReceipts',
      kind: 'income',
      source,
      planId: r.planId,
      merchant: s.finance.labels[source],
    })
  }
  for (const t of g.reserveTransfers) {
    const to = t.direction === 'toReserve'
    tx.push({
      ...base(t),
      table: 'reserveTransfers',
      kind: 'reserve',
      delta: to ? -t.amountCents : t.amountCents,
      merchant: (t.reversesId ? 'Reversal · ' : '') + (to ? 'To reserve' : 'From reserve'),
      categoryId: t.categoryId,
    })
  }
  for (const t of s.finance.extras.filter(active)) {
    const internal = t.kind === 'internal'
    tx.push({
      ...base(t),
      table: 'extras',
      kind: internal ? 'internal' : 'income',
      delta: internal ? 0 : t.amountCents,
      merchant: t.merchant,
      note: t.note,
      source: t.planId ? (fromPlan.get(t.planId) ?? null) : null,
      planId: t.planId,
    })
  }
  return tx.reverse().sort((a, b) => b.date.localeCompare(a.date))
}

// A zero-valued projection allows unbudgeted spending to follow the same
// deficit rule without creating any allocation in the ledger.
function envelope(g: BudgetData, category: BudgetCategory, month: MonthKey, allocation?: Allocation | null) {
  const input: Allocation = allocation ?? {
    ...category,
    id: 'projection:' + category.id,
    month,
    categoryId: category.id,
    amountCents: 0,
    essentialCents: null,
    rollover: false,
    rolloverOverrides: {},
  }
  return budgetEnvelopes(input, g.expenses, g.refunds)
}
export function portions(s: Session, categoryId: string, month: MonthKey) {
  const g = graph(s)
  const category = g.budgetCategories.find((c) => c.id === categoryId)
  if (!category || category.group !== 'variable') throw new Error('Choose a variable category.')
  return envelope(
    g,
    category,
    month,
    g.allocations.find((a) => a.categoryId === categoryId && a.month === month),
  )
}
function withShares<T extends { category: BudgetCategory; planned: number; spent: number }>(rows: T[]) {
  const variable = rows.filter((r) => r.category.group === 'variable')
  const planned = sum(variable.map((r) => Math.max(0, r.planned)))
  const spent = sum(variable.map((r) => r.spent))
  return rows.map((r) => ({
    ...r,
    shareDelta:
      r.category.group === 'variable' && planned > 0 && spent > 0 && r.planned >= 0
        ? 100 * (r.spent / spent - r.planned / planned)
        : null,
  }))
}

function netSpending(g: BudgetData, start: DateKey, end: DateKey) {
  const credits = new Map<string, number>()
  for (const r of g.refunds) credits.set(r.expenseId, (credits.get(r.expenseId) ?? 0) + r.amountCents)
  const byCategory = new Map<string, number>()
  for (const e of g.expenses) {
    if (e.date < start || e.date > end) continue
    byCategory.set(
      e.categoryId,
      sum([byCategory.get(e.categoryId) ?? 0, e.amountCents, -(credits.get(e.id) ?? 0)]),
    )
  }
  return byCategory
}
export function monthlyRows(s: Session, month: MonthKey) {
  const g = graph(s)
  const spend = netSpending(g, budgetDate(month, 1), budgetDate(month, 31))
  const allocated = new Map(g.allocations.filter((a) => a.month === month).map((a) => [a.categoryId, a]))
  return withShares(
    g.budgetCategories
      .filter((c) => !c.archived || allocated.has(c.id) || spend.has(c.id))
      .map((category) => {
        const allocation = allocated.get(category.id) ?? null
        const planned = allocation?.amountCents ?? 0
        const spent = spend.get(category.id) ?? 0
        return { category, allocation, planned, spent, left: planned - spent }
      }),
  )
}

export function weeklyRows(s: Session, date: DateKey = s.date) {
  dayNumber(date)
  const month = byMonth(date)
  const g = graph(s)
  const rows = monthlyRows(s, month).filter(
    (r) => r.category.group === 'variable' && (r.allocation || r.spent > 0),
  )
  const closed: BudgetData = { ...g, expenses: g.expenses.filter((e) => e.date < s.today) }
  return withShares(
    rows.map(({ category, allocation }) => {
      const list = envelope(g, category, month, allocation)
      const portion =
        list.find((p) => p.start <= date && date <= p.end) ??
        (date < list[0].start ? list[0] : list[list.length - 1])
      const planned = sum([portion.baseCents, portion.inboundCents])
      const spent = portion.netSpentCents
      const closedDays = Math.max(0, Math.min(portion.days, dayNumber(s.today) - dayNumber(portion.start)))
      const closedSpend = netSpending(closed, portion.start, portion.end).get(category.id) ?? 0
      const burn = portionBurn(portion, closedDays, closedSpend)
      return {
        category,
        allocation,
        portion,
        planned,
        spent,
        left: portion.remainingCents,
        burn,
        varianceCents: spent - planned,
      }
    }),
  )
}
export function weekly(s: Session, date: DateKey = s.date) {
  const rows = weeklyRows(s, date)
  if (!rows.length) return null
  const { start, end } = rows[0].portion
  const planned = sum(rows.map((r) => r.planned)),
    spent = sum(rows.map((r) => r.spent))
  return { start, end, planned, spent, left: sum([planned, -spent]) }
}

export function summary(s: Session, key: MonthKey = activeBudgetMonth(s.date)) {
  const g = graph(s)
  const month = g.budgetMonths.find((m) => m.month === key)
  const scenario = g.runwayScenarios.find((r) => r.month === key)
  if (!month || !scenario) throw new Error('Budget month unavailable.')
  const plans = g.incomePlans.filter((p) => p.month === key)
  const allocations = g.allocations.filter((a) => a.month === key)
  const plan = budgetPlan(month, plans, allocations)
  const period = (r: { date: DateKey }) => byMonth(r.date) === key
  const end = budgetDate(key, 31)
  const cutoff = end < s.today ? end : s.today
  const expenses = g.expenses.filter(period)
  const refunds = g.refunds.filter(period)
  const transfers = g.reserveTransfers.filter(period)
  // Projection-only keys keep dated supplemental credits distinct in the
  // one-receipt selector. No new income plan or forecast is ever written.
  const receipts: IncomeReceipt[] = [
    ...g.incomeReceipts.filter(period),
    ...s.finance.extras
      .filter((t) => active(t) && period(t) && t.kind !== 'internal')
      .map((t) => ({ ...t, planId: 'cash-event:' + t.id })),
  ]
  const cash = availableCash(month.openingCashCents, receipts, expenses, refunds, transfers)
  const paid = new Set(g.expenses.map((e) => e.billId))
  // Overridden occurrences follow the effective date. Past unpaid bills carry
  // forward, including undated commitments, while old salary guesses do not.
  const bills = g.bills
    .filter((b) => {
      const due = b.dueDate ? byMonth(b.dueDate) : b.month
      return due === key || (due < key && !paid.has(b.id))
    })
    .sort((a, b) => (a.dueDate ?? 'z').localeCompare(b.dueDate ?? 'z'))
  const outstanding = bills.filter((b) => !paid.has(b.id))
  const unpaid = total(outstanding)
  const forecasts = g.incomePlans.filter((p) => {
    const date = payday(p)
    return (date ? byMonth(date) : p.month) === key && participant(g, p)
  })
  const forecast = householdForecast(cash, forecasts, bills, g.incomeReceipts, g.expenses)
  const surplus = budgetSurplus(
    month.openingCashCents,
    receipts,
    expenses,
    refunds,
    transfers,
    month.earmarkedCents,
    unpaid,
  )
  const snapshot =
    g.reserveSnapshots.filter((r) => r.date <= cutoff).sort((a, b) => b.date.localeCompare(a.date))[0] ?? null
  const reserves = reserveBalance(snapshot, g.reserveTransfers, cutoff)
  const essentials = sum(allocations.map((a) => a.essentialCents ?? 0))
  const runway = freedomRunway(month, scenario, reserves, allocations, plans)
  return {
    month,
    plans,
    allocations,
    scenario,
    plan,
    cash,
    forecast,
    surplus,
    runway,
    reserves,
    essentials,
    unpaid,
    received: total(receipts),
    spent: total(expenses),
    refunded: total(refunds),
    transferred: sum(transfers.map((t) => (t.direction === 'toReserve' ? t.amountCents : -t.amountCents))),
    bills,
    outstanding,
  }
}

export function runwayPreview(s: Session, key: MonthKey, contributionCents: number) {
  const { month, scenario, reserves, surplus, allocations, plans } = summary(s, key)
  if (
    !Number.isSafeInteger(contributionCents) ||
    contributionCents <= 0 ||
    surplus.canSaveCents === null ||
    contributionCents > surplus.canSaveCents
  )
    throw new Error('Choose a positive amount within realised, available surplus.')
  return freedomRunway(
    month,
    scenario,
    reserves === null ? null : sum([reserves, contributionCents]),
    allocations,
    plans,
  )
}
