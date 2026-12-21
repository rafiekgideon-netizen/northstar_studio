/** Pure reference rules over validated, owner-scoped records. No writes or system clock. */
import type { Cents, DateKey, MonthKey, Row } from '../types/planner.js'
import type {
  Allocation,
  Bill,
  BudgetMonth,
  BudgetTables,
  EnvelopePortion,
  Expense,
  IncomePlan,
  IncomeReceipt,
  Refund,
  ReserveSnapshot,
  ReserveTransfer,
  RunwayEstimate,
  RunwayScenario,
} from '../types/planner.js'

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new RangeError(reason)
}
function integer(value: number, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): number {
  check(Number.isSafeInteger(value) && value >= min && value <= max, 'Unsafe or invalid integer')
  return value
}
function total(amounts: readonly Cents[]): Cents {
  return integer(Number(amounts.reduce((sum, value) => sum + BigInt(integer(value)), 0n)))
}
function daysIn(month: MonthKey): number {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month)
  check(match, 'Invalid planning month')
  return new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate()
}
export function budgetDate(month: MonthKey, nominalDay: number): DateKey {
  const day = Math.min(integer(nominalDay, 1, 31), daysIn(month))
  return `${month}-${String(day).padStart(2, '0')}` as DateKey
}
function validDay(date: DateKey): void {
  check(
    /^\d{4}-\d\d-\d\d$/.test(date) &&
      budgetDate(date.slice(0, 7) as MonthKey, Number(date.slice(-2))) === date,
    'Invalid date',
  )
}
function homogeneous(rows: readonly Row[]): void {
  const ids = new Set<string>()
  for (const row of rows) {
    check(
      row.ownerId && row.ownerId === rows[0]?.ownerId && row.deletedAt === null,
      'Wrong owner or tombstone',
    )
    check(row.id && !ids.has(row.id), 'Missing or duplicate row ID')
    ids.add(row.id)
  }
}
function posted(rows: readonly (Row & { date: DateKey; amountCents: Cents })[]): void {
  homogeneous(rows)
  for (const row of rows) {
    validDay(row.date)
    integer(row.amountCents, 1)
  }
}

export function validateExpenseLinks(expenses: readonly Expense[], refunds: readonly Refund[]): void {
  posted([...expenses, ...refunds])
  const bills = new Set<string>()
  const balances = new Map<string, { date: DateKey; amount: number }>()
  for (const e of expenses) {
    check(e.categoryId, 'Expense needs a category')
    if (e.billId !== null) {
      check(e.billId && !bills.has(e.billId), 'Invalid or duplicate bill payment')
      bills.add(e.billId)
    }
    balances.set(e.id, { date: e.date, amount: e.amountCents })
  }
  for (const r of refunds) {
    const original = balances.get(r.expenseId)
    check(
      original && original.date <= r.date && original.amount >= r.amountCents,
      'Refund exceeds or precedes linked expense',
    )
    original.amount -= r.amountCents
  }
}

/** Exact largest remainders. The denominator is common to all portions of a month. */
export function budgetPortions(month: MonthKey, amountCents: Cents) {
  const n = daysIn(month)
  const amount = BigInt(integer(amountCents, 0))
  const shares = []
  const mondayOffset = (new Date(Date.UTC(2027, Number(month.slice(5)) - 1, 1)).getUTCDay() + 6) % 7
  let left = amountCents
  for (let day = 1; day <= n;) {
    const days = Math.min(n - day + 1, day === 1 ? 7 - mondayOffset : 7)
    const numerator = amount * BigInt(days)
    const baseCents = Number(numerator / BigInt(n))
    shares.push({
      start: budgetDate(month, day),
      end: budgetDate(month, day + days - 1),
      days,
      baseCents,
      remainder: Number(numerator % BigInt(n)),
    })
    left -= baseCents
    day += days
  }
  for (const share of [...shares].sort(
    (a, b) => b.remainder - a.remainder || a.start.localeCompare(b.start),
  )) {
    if (!left) break
    share.baseCents++
    left--
  }
  return shares.map(({ start, end, days, baseCents }) => ({ start, end, days, baseCents }))
}

/** Include all linked refunds received by the cut-off, even in a later month. */
export function budgetEnvelopes(
  allocation: Allocation,
  expenses: readonly Expense[],
  refunds: readonly Refund[],
): EnvelopePortion[] {
  homogeneous([allocation, ...expenses, ...refunds])
  validateExpenseLinks(expenses, refunds)
  const parts = budgetPortions(allocation.month, allocation.amountCents)
  const keys = new Set(parts.slice(0, -1).map((p) => p.end))
  for (const [date, flag] of Object.entries(allocation.rolloverOverrides)) {
    check(keys.has(date as DateKey) && typeof flag === 'boolean', 'Invalid rollover boundary')
  }
  check(typeof allocation.rollover === 'boolean', 'Invalid rollover option')
  let carry = 0
  const reversed = new Map<string, number>()
  for (const r of refunds) reversed.set(r.expenseId, (reversed.get(r.expenseId) ?? 0) + r.amountCents)
  return parts.map((p, i) => {
    const netSpentCents = total(
      expenses
        .filter((e) => e.categoryId === allocation.categoryId && e.date >= p.start && e.date <= p.end)
        .map((e) => e.amountCents - (reversed.get(e.id) ?? 0)),
    )
    const inboundCents = carry
    const remainingCents = total([p.baseCents, inboundCents, -netSpentCents])
    const rolls = allocation.rolloverOverrides[p.end] ?? allocation.rollover
    const final = i === parts.length - 1
    carry = !final && (remainingCents < 0 || rolls) ? remainingCents : 0
    return {
      ...p,
      inboundCents,
      netSpentCents,
      remainingCents,
      parkedCents: !final && !rolls ? Math.max(remainingCents, 0) : 0,
      carryOutCents: carry,
    }
  })
}

export function budgetPlan(
  month: BudgetMonth,
  plans: readonly IncomePlan[],
  allocations: readonly Allocation[],
) {
  homogeneous([month, ...plans, ...allocations])
  daysIn(month.month)
  check(
    [...plans, ...allocations].every((x) => x.month === month.month),
    'Mixed budget months',
  )
  check(new Set(allocations.map((x) => x.categoryId)).size === allocations.length, 'Duplicate category')
  check(new Set(plans.map((x) => x.source)).size === plans.length, 'Duplicate income source')
  const allocatedCents = total(
    allocations.map((a) => {
      if (a.essentialCents !== null) integer(a.essentialCents, 0, a.amountCents)
      return integer(a.amountCents, 0)
    }),
  )
  const sources = ['ownerSalary', 'partnerSalary', ...(month.drawEnabled ? ['laisDraw'] : [])]
  const missing: string[] = []
  const amounts: number[] = []
  for (const source of sources) {
    const amount = plans.find((p) => p.source === source)?.expectedCents
    if (amount == null) missing.push(source)
    else amounts.push(integer(amount, 0))
  }
  const plannedCents = missing.length ? null : total(amounts)
  return {
    missing,
    plannedCents,
    allocatedCents,
    unallocatedCents: plannedCents === null ? null : plannedCents - allocatedCents,
  }
}

function reserveDelta(t: ReserveTransfer): number {
  check(t.direction === 'toReserve' || t.direction === 'fromReserve', 'Unknown reserve direction')
  return t.direction === 'toReserve' ? t.amountCents : -t.amountCents
}

/** Inputs cover the cash reporting period only. Validate linked originals before slicing by receipt date. */
export function availableCash(
  openingCents: Cents | null,
  receipts: readonly IncomeReceipt[],
  expenses: readonly Expense[],
  refunds: readonly Refund[],
  transfers: readonly ReserveTransfer[],
): Cents | null {
  posted([...receipts, ...expenses, ...refunds, ...transfers])
  check(new Set(receipts.map((x) => x.planId)).size === receipts.length, 'Duplicate receipt')
  validateExpenseLinks(expenses, [])
  return openingCents === null
    ? null
    : total([
        openingCents,
        ...receipts.map((r) => r.amountCents),
        ...expenses.map((e) => -e.amountCents),
        ...refunds.map((r) => r.amountCents),
        ...transfers.map((t) => -reserveDelta(t)),
      ])
}

function validateReserveLinks(transfers: readonly ReserveTransfer[]): void {
  const byId = new Map(transfers.map((t) => [t.id, t]))
  const seen = new Set<string>()
  for (const t of transfers) {
    if (t.reversesId === null) continue
    const original = byId.get(t.reversesId)
    check(
      original &&
        !seen.has(original.id) &&
        original.reversesId === null &&
        t.date >= original.date &&
        reserveDelta(t) === -reserveDelta(original),
      'Invalid transfer reversal',
    )
    seen.add(original.id)
  }
}

export function reserveBalance(
  snapshot: ReserveSnapshot | null,
  transfers: readonly ReserveTransfer[],
  asOf: DateKey,
) {
  validDay(asOf)
  if (!snapshot) return null
  homogeneous([snapshot, ...transfers])
  posted(transfers)
  validDay(snapshot.date)
  check(snapshot.date <= asOf, 'Future snapshot')
  validateReserveLinks(transfers)
  return integer(
    total([
      integer(snapshot.amountCents, 0),
      ...transfers.filter((t) => t.date >= snapshot.date && t.date <= asOf).map(reserveDelta),
    ]),
    0,
  )
}

export function freedomRunway(
  month: BudgetMonth,
  scenario: RunwayScenario,
  reserves: Cents | null,
  allocations: readonly Allocation[],
  plans: readonly IncomePlan[],
) {
  homogeneous([month, scenario, ...allocations, ...plans])
  budgetPlan(month, plans, allocations)
  check(scenario.month === month.month, 'Wrong scenario month')
  const missing: string[] = []
  if (reserves === null) missing.push('liquid reserve balance and date')
  else integer(reserves, 0)
  if (!month.essentialsReviewed) missing.push('essential cost review')
  const salary = plans.find((p) => p.source === 'partnerSalary' && p.recurringConfirmed)?.expectedCents
  if (salary == null) missing.push('confirmed recurring partner salary')
  for (const a of allocations)
    if (a.essentialCents === null) missing.push(`essential amount for ${a.categoryId}`)
  const essential = total(allocations.map((a) => a.essentialCents ?? 0))
  function estimate(draw: Cents): RunwayEstimate {
    if (missing.length || reserves === null || salary == null) return { state: 'incomplete', missing }
    const gap = essential - total([salary, draw])
    if (gap <= 0) return { state: 'covered', shortfallCents: 0 }
    const tenths = (BigInt(reserves) * 10n + BigInt(gap) / 2n) / BigInt(gap)
    return { state: 'months', shortfallCents: gap, months: integer(Number(tenths), 0) / 10 }
  }
  return {
    withoutDraw: estimate(0),
    selected: estimate(scenario.draw.mode === 'sustainable' ? integer(scenario.draw.netCents, 0) : 0),
  }
}

/**
 * Forecast over the supplied unresolved horizon, including past-due items.
 * Pass every linked settlement, including items settled early or in a different month.
 */
export function householdForecast(
  openingActual: Cents | null,
  plans: readonly IncomePlan[],
  bills: readonly Bill[],
  receipts: readonly IncomeReceipt[],
  expenses: readonly Expense[],
) {
  homogeneous([...plans, ...bills, ...receipts, ...expenses])
  posted(receipts)
  validateExpenseLinks(expenses, [])
  const received = new Set(receipts.map((r) => r.planId))
  check(received.size === receipts.length, 'Duplicate receipt')
  const paid = new Set(expenses.map((e) => e.billId))
  const incomplete: string[] = []
  const items: { id: string; date: DateKey; minute: number; delta: Cents }[] = []
  for (const b of bills) {
    if (paid.has(b.id)) continue
    if (b.dueDate === null) {
      incomplete.push(b.id)
      continue
    }
    validDay(b.dueDate)
    items.push({
      id: b.id,
      date: b.dueDate,
      minute: integer(b.minuteOfDay ?? 0, 0, 1439),
      delta: -integer(b.amountCents, 1),
    })
  }
  for (const p of plans) {
    if (received.has(p.id)) continue
    const date = p.overrideDate ?? (p.nominalDay === null ? null : budgetDate(p.month, p.nominalDay))
    if (p.expectedCents === null || date === null) {
      incomplete.push(p.id)
      continue
    }
    validDay(date)
    items.push({
      id: p.id,
      date,
      minute: integer(p.minuteOfDay ?? 1439, 0, 1439),
      delta: integer(p.expectedCents, 0),
    })
  }
  items.sort(
    (a, b) =>
      a.date.localeCompare(b.date) || a.minute - b.minute || a.delta - b.delta || a.id.localeCompare(b.id),
  )
  let projectedCents = openingActual === null ? null : integer(openingActual)
  let firstShortfall: { date: DateKey | 'opening'; amountCents: number } | null =
    projectedCents !== null && projectedCents < 0 ? { date: 'opening', amountCents: -projectedCents } : null
  for (const item of items) {
    if (projectedCents === null) break
    projectedCents = total([projectedCents, item.delta])
    if (projectedCents < 0 && !firstShortfall)
      firstShortfall = { date: item.date, amountCents: -projectedCents }
  }
  return { projectedCents, firstShortfall, incomplete, items, excludesUnmodelledSpend: true as const }
}

/** Pure what-if amount. No reserve contribution exists until a transfer posts. */
export function budgetSurplus(
  openingCents: Cents | null,
  receipts: readonly IncomeReceipt[],
  expenses: readonly Expense[],
  refunds: readonly Refund[],
  transfers: readonly ReserveTransfer[],
  earmarkedCents: Cents,
  unpaidCents: Cents,
) {
  const cash = availableCash(openingCents, receipts, expenses, refunds, transfers)
  const realisedCents = total([
    ...receipts.map((r) => r.amountCents),
    ...expenses.map((e) => -e.amountCents),
    ...refunds.map((r) => r.amountCents),
  ])
  const reversed = new Set(transfers.map((t) => t.reversesId))
  const moved = total(
    transfers
      .filter((t) => t.direction === 'toReserve' && !reversed.has(t.id) && t.reversesId === null)
      .map((t) => t.amountCents),
  )
  const held = total([integer(earmarkedCents, 0), integer(unpaidCents, 0)])
  const canSaveCents =
    cash === null ? null : Math.max(0, total([Math.min(cash, total([realisedCents, -moved])), -held]))
  return { realisedCents, canSaveCents }
}

export function portionBurn(portion: EnvelopePortion, closedDays: number, closedSpendCents: Cents) {
  const days = integer(portion.days, 1, 7)
  const elapsed = integer(closedDays, 0, days)
  const spent = integer(closedSpendCents, 0)
  const allowance = total([portion.baseCents, portion.inboundCents])
  const elapsedAllowanceCents = Number((BigInt(Math.max(0, allowance)) * BigInt(elapsed)) / BigInt(days))
  return {
    overspent: portion.remainingCents < 0,
    unbudgeted: portion.baseCents === 0 && portion.netSpentCents > 0,
    elapsedAllowanceCents,
    projectedOverrun:
      elapsed >= 2 &&
      elapsed < days &&
      portion.baseCents > 0 &&
      allowance > 0 &&
      spent > elapsedAllowanceCents,
  }
}

type BudgetGraph = { [K in keyof BudgetTables]: readonly BudgetTables[K][] }

/** Validate the full active graph after decoding and before accepting a transaction or import. */
export function assertBudgetGraph(owner: string, graph: BudgetGraph): void {
  const rows: Row[] = Object.values(graph).flat()
  homogeneous(rows)
  check(owner && rows.every((row) => row.ownerId === owner), 'Foreign budget row')
  const {
    budgetMonths,
    incomePlans,
    incomeReceipts,
    budgetCategories,
    allocations,
    billRules,
    bills,
    expenses,
    refunds,
    reserveSnapshots,
    reserveTransfers,
    runwayScenarios,
  } = graph
  validateExpenseLinks(expenses, refunds)
  posted([...incomeReceipts, ...reserveTransfers])
  const months = new Set(budgetMonths.map((m) => m.month))
  const categories = new Map(budgetCategories.map((c) => [c.id, c]))
  const recurring = new Map(billRules.map((b) => [b.id, b]))
  const datedBills = new Map(bills.map((b) => [b.id, b]))
  const plans = new Set(incomePlans.map((p) => p.id))
  check(months.size === budgetMonths.length, 'Duplicate budget month')
  check(new Set(incomeReceipts.map((r) => r.planId)).size === incomeReceipts.length, 'Duplicate receipt')
  for (const r of incomeReceipts) check(plans.has(r.planId), 'Missing income plan')
  for (const m of budgetMonths) {
    if (m.openingCashCents !== null) integer(m.openingCashCents)
    integer(m.earmarkedCents, 0)
    const plan = budgetPlan(
      m,
      incomePlans.filter((p) => p.month === m.month),
      allocations.filter((a) => a.month === m.month),
    )
    check(!m.drawEnabled || !plan.missing.includes('laisDraw'), 'Enabled draw needs an explicit amount')
  }
  for (const p of incomePlans) {
    check(months.has(p.month), 'Missing plan month')
    check(['ownerSalary', 'partnerSalary', 'laisDraw'].includes(p.source), 'Invalid source')
    if (p.nominalDay !== null) integer(p.nominalDay, 1, 31)
    if (p.overrideDate !== null) validDay(p.overrideDate)
    if (p.minuteOfDay !== null) integer(p.minuteOfDay, 0, 1439)
    if (p.expectedCents !== null) integer(p.expectedCents, 0)
  }
  for (const a of allocations) {
    const c = categories.get(a.categoryId)
    check(months.has(a.month) && c, 'Missing allocation month or category')
    if (c.group === 'variable') budgetEnvelopes(a, [], [])
    else
      check(a.rollover === false && !Object.keys(a.rolloverOverrides).length, 'Only variable spending rolls')
  }
  for (const rule of billRules) {
    daysIn(rule.firstMonth)
    daysIn(rule.lastMonth)
    check(rule.firstMonth <= rule.lastMonth && categories.has(rule.categoryId), 'Invalid bill rule')
    integer(rule.nominalDay, 1, 31)
    integer(rule.amountCents, 1)
    if (rule.minuteOfDay !== null) integer(rule.minuteOfDay, 0, 1439)
  }
  const seen = new Set<string>()
  for (const bill of bills) {
    daysIn(bill.month)
    check(categories.has(bill.categoryId), 'Unknown bill category')
    if (bill.dueDate !== null) validDay(bill.dueDate)
    if (bill.minuteOfDay !== null) integer(bill.minuteOfDay, 0, 1439)
    integer(bill.amountCents, 1)
    if (bill.ruleId === null) continue
    const rule = recurring.get(bill.ruleId)
    const key = JSON.stringify([bill.ruleId, bill.month])
    check(
      rule && rule.firstMonth <= bill.month && bill.month <= rule.lastMonth && !seen.has(key),
      'Unmatched or duplicate recurring bill',
    )
    seen.add(key)
  }
  for (const e of expenses) {
    check(categories.has(e.categoryId), 'Unknown expense category')
    if (e.billId !== null) check(datedBills.get(e.billId)?.categoryId === e.categoryId, 'Unmatched bill')
  }
  for (const t of reserveTransfers) {
    reserveDelta(t)
    if (t.categoryId !== null)
      check(categories.get(t.categoryId)?.group === 'debtSavings', 'Missing savings goal')
  }
  check(
    new Set(reserveSnapshots.map((s) => s.date)).size === reserveSnapshots.length,
    'Duplicate reserve snapshot',
  )
  for (const snapshot of reserveSnapshots) {
    validDay(snapshot.date)
    integer(snapshot.amountCents, 0)
  }
  validateReserveLinks(reserveTransfers)
  for (const s of runwayScenarios) {
    check(months.has(s.month), 'Missing scenario month')
    check(s.draw.mode === 'sustainable' || s.draw.mode === 'exclude', 'Unknown scenario draw')
    if (s.draw.mode === 'sustainable') integer(s.draw.netCents, 0)
  }
}

/** A match is a review signal. Independent purchases can share all visible fields. */
export function expenseCandidates(candidate: Expense, peers: readonly Expense[]) {
  const normal = (s: string | null) =>
    (s ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-ZA')
  posted([candidate])
  check(
    peers.every((p) => p.ownerId === candidate.ownerId),
    'Cross-owner comparison',
  )
  return peers
    .filter(
      (p) =>
        p.id !== candidate.id &&
        p.deletedAt === null &&
        ((candidate.billId !== null && p.billId === candidate.billId) ||
          (p.date === candidate.date &&
            p.amountCents === candidate.amountCents &&
            (p.categoryId === candidate.categoryId ||
              (!!normal(p.merchant) && normal(p.merchant) === normal(candidate.merchant))))),
    )
    .map((p) => p.id)
}
