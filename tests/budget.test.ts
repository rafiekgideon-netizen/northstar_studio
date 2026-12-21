import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { DateKey, MonthKey, Row } from '../src/types/planner.js'
import type {
  Allocation,
  Bill,
  BudgetMonth,
  Expense,
  IncomePlan,
  IncomeReceipt,
  Refund,
  ReserveSnapshot,
  ReserveTransfer,
  RunwayScenario,
} from '../src/types/planner.js'
import {
  assertBudgetGraph,
  expenseCandidates,
  availableCash,
  budgetDate,
  budgetEnvelopes,
  budgetPlan,
  budgetPortions,
  budgetSurplus,
  freedomRunway,
  householdForecast,
  portionBurn,
  reserveBalance,
  validateExpenseLinks,
} from '../src/contract/budget.js'

function row(id: string): Row {
  const now = '2027-05-01T10:00:00.000Z'
  return {
    id,
    ownerId: 'synthetic-owner',
    revision: 1,
    createdAt: now,
    updatedAt: now,
    lastOpId: 'fixture-' + id,
    deletedAt: null,
  }
}
const month: BudgetMonth = {
  ...row('month'),
  month: '2027-05',
  openingCashCents: 100000,
  earmarkedCents: 0,
  drawEnabled: false,
  essentialsReviewed: true,
}
const groceries: Allocation = {
  ...row('food'),
  categoryId: 'groceries',
  month: '2027-05',
  amountCents: 310000,
  essentialCents: 250000,
  rollover: true,
  rolloverOverrides: {},
}
const expense = (amountCents: number, date: DateKey = '2027-05-01'): Expense => ({
  ...row('purchase'),
  date,
  amountCents,
  categoryId: 'groceries',
  billId: null,
  merchant: null,
  note: null,
})
const salary: IncomePlan = {
  ...row('partner'),
  source: 'partnerSalary',
  month: '2027-05',
  nominalDay: 3,
  overrideDate: null,
  minuteOfDay: null,
  expectedCents: 1000000,
  recurringConfirmed: true,
}
const scenario: RunwayScenario = {
  ...row('comparison'),
  month: '2027-05',
  label: 'Synthetic what-if',
  draw: { mode: 'sustainable', netCents: 200000 },
}

test('All 365 SAST dates partition once and cents reconcile, including six-part months and equal remainders', () => {
  const dates = new Set<string>()
  for (let i = 1; i <= 12; ++i) {
    const m: MonthKey = `2027-${String(i).padStart(2, '0')}`
    const parts = budgetPortions(m, 100003)
    assert.equal(parts.length, i === 2 ? 4 : [5, 8].includes(i) ? 6 : 5)
    assert.equal(
      parts.reduce((s, p) => s + p.baseCents, 0),
      100003,
    )
    for (const p of parts) {
      if (p.start.slice(-2) !== '01') assert.equal(new Date(p.start).getUTCDay(), 1)
      for (let d = Number(p.start.slice(-2)); d <= Number(p.end.slice(-2)); d++) {
        const stamp = budgetDate(m, d)
        assert.ok(!dates.has(stamp))
        dates.add(stamp)
      }
    }
  }
  assert.equal(dates.size, 365)
  assert.deepEqual(
    budgetPortions('2027-05', 310000).map((p) => p.baseCents),
    [20000, 70000, 70000, 70000, 70000, 10000],
  )
  assert.deepEqual(
    budgetPortions('2027-08', 31).map((p) => p.days),
    [1, 7, 7, 7, 7, 2],
  )
  assert.deepEqual(
    budgetPortions('2027-02', 2).map((p) => p.baseCents),
    [1, 1, 0, 0],
  )
  assert.equal(budgetDate('2027-02', 31), '2027-02-28')
  assert.equal(budgetDate('2027-03', 31), '2027-03-31')
  assert.throws(() => budgetPortions('2027-13', 1))
  assert.throws(() => budgetPortions('2027-05', 1.01))
})

test('Positive carry, parked funds and mandatory deficit carry reconcile with monthly totals', () => {
  for (const rollover of [true, false]) {
    const portions = budgetEnvelopes({ ...groceries, rollover }, [expense(15000)], [])
    assert.equal(portions[1]?.remainingCents, rollover ? 75000 : 70000)
    assert.equal(portions[0]?.parkedCents, rollover ? 0 : 5000)
    assert.equal(portions.reduce((s, p) => s + p.parkedCents, 0) + portions.at(-1)!.remainingCents, 295000)
    assert.equal(portions.at(-1)?.carryOutCents, 0)
    assert.equal(budgetEnvelopes({ ...groceries, rollover }, [expense(23000)], [])[1]?.remainingCents, 67000)
  }
  assert.throws(() => budgetEnvelopes({ ...groceries, rolloverOverrides: { '2027-05-31': true } }, [], []))
})

test('A05. A June refund affects June cash and May spend, never June spend or a second posting', () => {
  const purchase = expense(9500, '2027-05-31')
  const refund: Refund = { ...row('credit'), date: '2027-06-02', expenseId: purchase.id, amountCents: 5000 }
  const may = () => budgetEnvelopes(groceries, [purchase], [refund])
  assert.equal(may().at(-1)?.netSpentCents, 4500)
  assert.deepEqual(may(), may())
  assert.equal(availableCash(0, [], [], [refund], []), 5000)
  const june = budgetEnvelopes({ ...groceries, month: '2027-06' }, [purchase], [refund])
  assert.equal(june[0]?.netSpentCents, 0)
  assert.throws(() => validateExpenseLinks([purchase], [refund, refund]))
  assert.throws(() => validateExpenseLinks([purchase], [refund, { ...refund, id: 'second' }]))
  assert.throws(() => validateExpenseLinks([purchase], [{ ...refund, date: '2027-05-30' }]))
  assert.throws(() => validateExpenseLinks([purchase], [{ ...refund, ownerId: 'other' }]))
  assert.throws(() => validateExpenseLinks([expense(0)], []))
  assert.throws(() => validateExpenseLinks([expense(1, '2027-02-29')], []))
})

test('Unknown salary or opening is distinct from zero, optional draw needs an amount', () => {
  const first: IncomePlan = { ...salary, id: 'primary', source: 'ownerSalary', expectedCents: 0 }
  assert.equal(budgetPlan(month, [salary], []).plannedCents, null)
  assert.equal(budgetPlan(month, [salary, first], [groceries]).unallocatedCents, 690000)
  assert.deepEqual(budgetPlan({ ...month, drawEnabled: true }, [salary, first], []).missing, ['laisDraw'])
  assert.equal(availableCash(null, [], [], [], []), null)
  assert.equal(availableCash(0, [], [], [], []), 0)
})

test('Forecast catches temporary shortfalls, respects same-day order and omits settled occurrences', () => {
  const pay: IncomePlan = { ...salary, expectedCents: 200000 }
  const bill: Bill = {
    ...row('bill'),
    ruleId: null,
    categoryId: 'groceries',
    month: '2027-05',
    label: 'Synthetic',
    dueDate: '2027-05-02',
    minuteOfDay: null,
    amountCents: 130000,
    overridden: false,
  }
  const result = householdForecast(100000, [pay], [bill], [], [])
  assert.deepEqual(result.firstShortfall, { date: '2027-05-02', amountCents: 30000 })
  assert.equal(result.projectedCents, 170000)
  assert.equal(
    householdForecast(100000, [{ ...pay, nominalDay: 2 }], [bill], [], []).firstShortfall?.amountCents,
    30000,
  )
  const receipt: IncomeReceipt = {
    ...row('receipt'),
    planId: pay.id,
    amountCents: 200000,
    date: '2027-05-03',
  }
  const paid = { ...expense(130000), billId: bill.id }
  assert.equal(householdForecast(170000, [pay], [bill], [receipt], [paid]).items.length, 0)
  assert.throws(() =>
    householdForecast(170000, [pay], [bill], [receipt], [paid, { ...paid, id: 'duplicate' }]),
  )
})

test('Runway uses reviewed essentials and confirmed retained income. Transfers affect cash and reserves once', () => {
  const costs = [{ ...groceries, amountCents: 1900000, essentialCents: 1800000 }]
  const base: ReserveSnapshot = { ...row('liquid'), date: '2027-05-01', amountCents: 3000000 }
  const t: ReserveTransfer = {
    ...row('save'),
    date: '2027-05-04',
    amountCents: 300000,
    categoryId: null,
    direction: 'toReserve',
    reversesId: null,
  }
  const coverage = (amount: number | null) => freedomRunway(month, scenario, amount, costs, [salary])
  assert.deepEqual(coverage(base.amountCents), {
    withoutDraw: { state: 'months', shortfallCents: 800000, months: 3.8 },
    selected: { state: 'months', shortfallCents: 600000, months: 5 },
  })
  const balance = reserveBalance(base, [t], '2027-05-05')
  assert.equal(balance, 3300000)
  assert.deepEqual(coverage(balance).selected, { state: 'months', shortfallCents: 600000, months: 5.5 })
  assert.equal(availableCash(350000, [], [], [], [t]), 50000)
  assert.equal(coverage(null).selected.state, 'incomplete')
  assert.equal(freedomRunway(month, scenario, 0, [groceries], [salary]).selected.state, 'covered')
  assert.throws(() =>
    freedomRunway(month, scenario, 0, [groceries, { ...groceries, id: 'duplicate' }], [salary]),
  )
  const pay: IncomeReceipt = { ...row('paid'), planId: salary.id, date: '2027-05-03', amountCents: 1000000 }
  assert.deepEqual(budgetSurplus(0, [pay], [], [], [t], 100000, 200000), {
    realisedCents: 1000000,
    canSaveCents: 400000,
  })
})

test('Early burn warnings require closed days and positive budget, overspending remains immediate', () => {
  const portion = budgetEnvelopes({ ...groceries, rollover: false }, [expense(42000, '2027-05-03')], [])[1]!
  assert.equal(portionBurn(portion, 1, 42000).projectedOverrun, false)
  assert.equal(portionBurn(portion, 2, 42000).projectedOverrun, true)
  const empty = budgetEnvelopes({ ...groceries, amountCents: 0 }, [expense(1)], [])[0]!
  assert.equal(portionBurn(empty, 0, 0).unbudgeted, true)
  assert.equal(portionBurn(empty, 0, 0).overspent, true)
})

test('Full active graph checks references, detects cross-owner input and separates suspected duplicates from replay', () => {
  const original = expense(2000)
  const graph = {
    budgetMonths: [month],
    budgetCategories: [
      { ...row('groceries'), group: 'variable' as const, archived: false, label: 'Synthetic food' },
    ],
    incomePlans: [salary],
    incomeReceipts: [],
    allocations: [groceries],
    billRules: [],
    bills: [],
    expenses: [original],
    refunds: [],
    reserveSnapshots: [],
    reserveTransfers: [],
    runwayScenarios: [scenario],
  }
  assert.doesNotThrow(() => assertBudgetGraph(month.ownerId, graph))
  assert.throws(() => assertBudgetGraph('different', graph))
  assert.throws(() => assertBudgetGraph(month.ownerId, { ...graph, budgetCategories: [] }))
  assert.throws(() =>
    assertBudgetGraph(month.ownerId, { ...graph, expenses: [{ ...original, billId: 'absent' }] }),
  )
  assert.throws(() =>
    assertBudgetGraph(month.ownerId, { ...graph, budgetMonths: [{ ...month, drawEnabled: true }] }),
  )
  assert.deepEqual(expenseCandidates(original, [original, { ...original, id: 'second' }]), ['second'])
  assert.throws(() => expenseCandidates(original, [{ ...original, ownerId: 'other' }]))
})

test('A reserve reversal restores both balances and cannot be applied twice', () => {
  const base: ReserveSnapshot = { ...row('start'), date: '2027-05-01', amountCents: 500 }
  const t: ReserveTransfer = {
    ...row('toReserve'),
    categoryId: null,
    direction: 'toReserve',
    date: '2027-05-02',
    amountCents: 200,
    reversesId: null,
  }
  const back: ReserveTransfer = {
    ...t,
    id: 'back',
    direction: 'fromReserve',
    reversesId: t.id,
    date: '2027-05-03',
  }
  assert.equal(reserveBalance(base, [t, back], '2027-05-02'), 700)
  assert.equal(reserveBalance(base, [t, back], '2027-05-03'), 500)
  assert.equal(availableCash(1000, [], [], [], [t, back]), 1000)
  assert.throws(() => reserveBalance(base, [t, back, { ...back, id: 'again' }], '2027-05-03'))
})
