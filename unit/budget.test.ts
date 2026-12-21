import assert from 'node:assert/strict'
import test from 'node:test'
import { MemoryRepository, createSession, demoStart, type Change } from '../src/session/repository'
import {
  addCategory,
  reallocate,
  saveBudget,
  setLabel,
  undoBudget,
  validateBudget,
  voidBudget,
} from '../src/features/budget/commands'
import {
  graph,
  markers,
  monthlyRows,
  parseCents,
  payday,
  portions,
  runwayPreview,
  summary,
  transactions,
  weekly,
  weeklyRows,
} from '../src/features/budget/selectors'
import type { DateKey, MonthKey } from '../src/types/planner'
import type { Session } from '../src/session/model'

const may = '2027-05',
  june = '2027-06'
function harness(demo = true) {
  const repo = new MemoryRepository(createSession(demoStart, demo))
  const commit = (change: Change) => repo.apply(repo.prepare(change))
  return { repo, read: repo.getSnapshot, commit }
}
function category(s: Session, name = 'Groceries') {
  return graph(s).budgetCategories.find((c) => c.label === name)!
}
function allowance(s: Session, name = 'Groceries') {
  return graph(s).allocations.find((a) => a.categoryId === category(s, name).id)!
}
function purchase(s: Session, amountCents = 65000, date: DateKey = '2027-05-05', distinct = false) {
  return saveBudget(
    s,
    'expenses',
    { date, categoryId: category(s).id, amountCents, note: null, merchant: 'Checkers', billId: null },
    undefined,
    distinct,
  )
}
function opening(s: Session, month: MonthKey, openingCashCents: number) {
  const old = summary(s, month).month
  saveBudget(s, 'budgetMonths', { ...old, openingCashCents }, old.id)
}

test('ZAR cents preserve exact decimal precision and reject malformed input', () => {
  for (const text of ['R1 234,05', '1,234.05', '1234,05', '1.234,05', 'R 1 234.05'])
    assert.equal(parseCents(text), 123405)
  assert.equal(parseCents('-10.5', true), -1050)
  assert.equal(parseCents('0'), 0)
  for (const invalid of [
    '-3',
    '1.234',
    '1.2333',
    '10,00.50',
    '1,234,56',
    '2e2',
    '',
    'three',
    '99999999999999999',
  ])
    assert.throws(() => parseCents(invalid))
})

test('private slots start neutral and unknown, distinguish explicit zero from missing and support label undo', () => {
  const { read, commit } = harness(false)
  assert.equal(summary(read()).cash, null)
  assert.equal(summary(read()).plan.plannedCents, null)
  assert.equal(weekly(read()), null)
  assert.equal(graph(read()).incomePlans.length, 36)
  assert.deepEqual(Object.values(read().finance.labels), ['Salary 1', 'Salary 2', 'LAIS draw'])
  const change = commit((d) => {
    opening(d, may, 0)
    setLabel(d, 'ownerSalary', 'Income A')
    for (const plan of summary(d).plans.filter((p) => p.source !== 'laisDraw'))
      saveBudget(d, 'incomePlans', { ...plan, expectedCents: 0 }, plan.id)
  })
  assert.equal(summary(read()).cash, 0)
  assert.equal(summary(read()).plan.plannedCents, 0)
  assert.equal(read().finance.labels.ownerSalary, 'Income A')
  commit((d) => undoBudget(d, change.opId))
  assert.equal(summary(read()).cash, null)
  assert.equal(read().finance.labels.ownerSalary, 'Salary 1')
  assert.throws(() => commit((d) => setLabel(d, 'partnerSalary', 'Salary 1')))
})

test('sample weekly roll-up and corrections derive from facts, never from goal events', () => {
  const { repo, read, commit } = harness()
  const initial = read()
  const g = category(initial)
  assert.deepEqual(weekly(initial), {
    start: '2027-05-03',
    end: '2027-05-09',
    planned: 200000,
    spent: 76000,
    left: 124000,
  })
  assert.equal(weeklyRows(initial).find((r) => r.category.label === 'Fuel')?.portion.inboundCents, 4000)
  assert.deepEqual(
    portions(initial, g.id, may).map((p) => p.baseCents),
    [20000, 70000, 70000, 70000, 70000, 10000],
  )
  const c = repo.prepare((d) => {
    purchase(d)
  })
  assert.equal(repo.apply(c).status, 'committed')
  assert.equal(repo.apply(c).status, 'duplicate')
  assert.equal(weekly(read())!.left, 59000)
  assert.equal(weeklyRows(read()).find((r) => r.category.id === g.id)?.left, 5000)
  assert.equal(80000 - weekly(read())!.left, 21000)
  assert.deepEqual(read().data.goalResults, initial.data.goalResults)
  const charge = graph(read()).expenses.at(-1)!
  assert.throws(
    () =>
      commit((d) => {
        purchase(d)
      }),
    /duplicate/,
  )
  assert.equal(weekly(read())!.left, 59000)
  const edit = commit((d) => saveBudget(d, 'expenses', { ...charge, amountCents: 60000 }, charge.id))
  assert.equal(weekly(read())!.left, 64000)
  assert.throws(() => commit((d) => undoBudget(d, c.opId)), /changed/)
  assert.throws(() => commit((d) => saveBudget(d, 'expenses', charge, charge.id)), /changed/)
  commit((d) => undoBudget(d, edit.opId))
  assert.equal(weekly(read())!.left, 59000)
  const pair = commit((d) => purchase(d, 65000, '2027-05-05', true))
  assert.equal(weekly(read())!.left, -6000)
  commit((d) => undoBudget(d, pair.opId))
  assert.equal(weekly(read())!.left, 59000)
  commit((d) => voidBudget(d, 'expenses', charge.id))
  assert.equal(weekly(read())!.left, 124000)
  assert.ok(read().finance.history.some((h) => h.before?.id === charge.id && h.after.deletedAt))
})

test('positive carry, boundary overrides, deficit carry and final month cutoff', () => {
  for (const [spent, roll, carry, parked] of [
    [15000, true, 5000, 0],
    [15000, false, 0, 5000],
    [23000, false, -3000, 0],
    [23000, true, -3000, 0],
  ] as const) {
    const { read, commit } = harness()
    const a = allowance(read())
    commit((d) => {
      saveBudget(d, 'allocations', { ...a, rollover: !roll, rolloverOverrides: { '2027-05-02': roll } }, a.id)
      purchase(d, spent, '2027-05-01')
    })
    const p = portions(read(), a.categoryId, may)
    assert.equal(p[0].parkedCents, parked)
    assert.equal(p[1].baseCents + p[1].inboundCents, 70000 + carry)
    assert.equal(p.at(-1)!.carryOutCents, 0)
    assert.equal(p.reduce((total, x) => total + x.parkedCents, 0) + p.at(-1)!.remainingCents, 310000 - spent)
    assert.equal(portions(read(), a.categoryId, june)[0].inboundCents, 0)
  }
})

test('first-day deficits are actuals, burn needs two closed days and no allocation is manufactured', () => {
  const { read, commit, repo } = harness(false)
  commit((d) => purchase(d, 12500, '2027-05-04'))
  const r = weeklyRows(read())[0]
  assert.equal(r.allocation, null)
  assert.equal(r.shareDelta, null)
  assert.ok(r.burn.overspent && r.burn.unbudgeted && !r.burn.projectedOverrun)
  commit((d) =>
    saveBudget(d, 'allocations', {
      month: may,
      categoryId: r.category.id,
      amountCents: 100000,
      rollover: false,
      rolloverOverrides: {},
      essentialCents: 0,
    }),
  )
  assert.ok(weeklyRows(read())[0].burn.projectedOverrun)
  repo.tick('2027-05-04T16:00:00.000Z')
  assert.equal(weeklyRows(read())[0].burn.projectedOverrun, false)
})

test('late refund credits the receipt month and adjusts the original category once, retaining all links', () => {
  const { read, commit, repo } = harness(false)
  commit((d) => {
    opening(d, may, 100000)
    purchase(d)
  })
  const expenseId = graph(read()).expenses[0].id
  repo.tick('2027-06-06T12:00:00.000Z')
  commit((d) => {
    opening(d, june, 35000)
    saveBudget(d, 'refunds', { expenseId, date: '2027-06-03', amountCents: 20000 })
  })
  assert.equal(summary(read(), may).cash, 35000)
  assert.equal(summary(read(), june).cash, 55000)
  assert.equal(monthlyRows(read(), may).find((r) => r.category.label === 'Groceries')?.spent, 45000)
  assert.equal(portions(read(), category(read()).id, may)[1].netSpentCents, 45000)
  assert.equal(weekly(read(), '2027-06-03'), null)
  const before = read()
  assert.throws(
    () => commit((d) => saveBudget(d, 'refunds', { expenseId, date: '2027-06-05', amountCents: 45001 })),
    /Refund/,
  )
  assert.throws(
    () => commit((d) => saveBudget(d, 'refunds', { expenseId, date: '2027-05-01', amountCents: 1 })),
    /Refund/,
  )
  assert.throws(() => commit((d) => voidBudget(d, 'expenses', expenseId)), /refund/)
  assert.equal(read(), before)
})

test('split pay, separate other income, draw and internal paired movement stay outside the Goal ledger', () => {
  const { read, commit } = harness(false)
  const [owner, , draw] = summary(read()).plans
  const extra = {
    date: '2027-05-03' as const,
    amountCents: 20000,
    merchant: 'Other payment',
    note: null,
    planId: null,
    pairRef: null,
  }
  const primary = { date: '2027-05-01' as const, planId: owner.id, amountCents: 100000 }
  assert.throws(
    () => commit((d) => saveBudget(d, 'incomeReceipts', { ...primary, planId: draw.id })),
    /Enable/,
  )
  assert.throws(
    () => commit((d) => saveBudget(d, 'extras', { ...extra, kind: 'split', planId: owner.id })),
    /settlement/,
  )
  commit((d) => {
    opening(d, may, 0)
    saveBudget(d, 'incomeReceipts', primary)
    saveBudget(d, 'extras', { ...extra, kind: 'split', planId: owner.id })
    saveBudget(d, 'extras', { ...extra, kind: 'other' })
    saveBudget(d, 'extras', { ...extra, kind: 'internal', pairRef: 'pair-test' })
  })
  assert.equal(summary(read()).cash, 140000)
  assert.equal(summary(read()).surplus.realisedCents, 140000)
  assert.equal(summary(read()).plan.plannedCents, null)
  assert.equal(transactions(read()).find((t) => t.kind === 'internal')?.delta, 0)
  assert.throws(() => commit((d) => saveBudget(d, 'incomeReceipts', primary)), /settled/)
  assert.throws(
    () => commit((d) => saveBudget(d, 'extras', { ...extra, kind: 'internal', pairRef: 'pair-test' })),
    /pair/,
  )
  assert.throws(
    () =>
      commit((d) =>
        saveBudget(d, 'extras', { ...extra, kind: 'split', planId: owner.id, date: primary.date }),
      ),
    /Combine/,
  )
  assert.throws(
    () => commit((d) => voidBudget(d, 'incomeReceipts', graph(d).incomeReceipts[0].id)),
    /settlement/,
  )
  commit((d) => {
    saveBudget(d, 'incomePlans', { ...draw, expectedCents: 50000 }, draw.id)
    const before = summary(d).month
    saveBudget(d, 'budgetMonths', { ...before, drawEnabled: true }, before.id)
    saveBudget(d, 'incomeReceipts', { ...primary, planId: draw.id, amountCents: 40000 })
  })
  commit((d) => {
    const before = summary(d).month
    saveBudget(d, 'budgetMonths', { ...before, drawEnabled: false }, before.id)
  })
  assert.equal(summary(read()).cash, 180000)
  assert.equal(read().data.goalResults.length, 0)
})

test('forecast clamping, fixed nominal bill identity, payment across months and first shortfall', () => {
  const { read, commit } = harness(false)
  const fixed = category(read(), 'Insurance')
  const rule = {
    categoryId: fixed.id,
    label: 'Insurance',
    amountCents: 20000,
    firstMonth: '2027-01' as const,
    lastMonth: '2027-05' as const,
    nominalDay: 31,
    minuteOfDay: null,
  }
  commit((d) => {
    opening(d, may, 10000)
    saveBudget(d, 'billRules', rule)
    const jan = summary(d, '2027-01').plans[0]
    saveBudget(d, 'incomePlans', { ...jan, nominalDay: 31 }, jan.id)
  })
  assert.equal(payday(summary(read(), '2027-02').plans[0]), '2027-02-28')
  assert.equal(payday(summary(read(), '2027-03').plans[0]), '2027-03-31')
  const bills = graph(read()).bills
  assert.equal(bills[1].dueDate, '2027-02-28')
  assert.equal(bills[2].dueDate, '2027-03-31')
  const april = bills[3]
  commit((d) => {
    saveBudget(d, 'bills', { ...april, dueDate: '2027-05-02' }, april.id)
    saveBudget(d, 'expenses', {
      amountCents: 19000,
      date: '2027-05-01',
      merchant: null,
      note: null,
      categoryId: fixed.id,
      billId: bills[0].id,
    })
  })
  const series = graph(read()).billRules[0]
  commit((d) => saveBudget(d, 'billRules', { ...series, amountCents: 30000 }, series.id))
  const list = graph(read()).bills
  assert.equal(list[0].amountCents, 20000)
  assert.equal(list[3].amountCents, 20000)
  assert.equal(list[3].id, april.id)
  assert.equal(list[4].amountCents, 30000)
  assert.ok(markers(read()).some((m) => m.id === april.id && m.date === '2027-05-02'))
  assert.ok(markers(read()).some((m) => m.id === bills[0].id && m.settled))
  assert.equal(summary(read()).unpaid, 110000)
  assert.equal(summary(read()).cash, -9000)
  assert.equal(summary(read()).forecast.firstShortfall?.date, 'opening')
  assert.throws(
    () =>
      commit((d) =>
        saveBudget(
          d,
          'expenses',
          { ...graph(d).expenses[0], id: undefined, date: '2027-05-05' },
          undefined,
          true,
        ),
      ),
    /paid/,
  )
})

test('same-day forecast applies untimed debit first and clears resolved items exactly once', () => {
  const { read, commit } = harness(false)
  commit((d) => {
    opening(d, may, 10000)
    const owner = summary(d).plans[0]
    saveBudget(d, 'incomePlans', { ...owner, nominalDay: 5, expectedCents: 50000 }, owner.id)
    saveBudget(d, 'bills', {
      categoryId: category(d).id,
      label: 'Groceries',
      ruleId: null,
      month: may,
      dueDate: d.today,
      amountCents: 20000,
      minuteOfDay: null,
      overridden: false,
    })
  })
  assert.deepEqual(summary(read()).forecast.firstShortfall, { date: read().date, amountCents: 10000 })
  assert.equal(summary(read()).forecast.projectedCents, 40000)
  commit((d) =>
    saveBudget(d, 'incomeReceipts', { planId: summary(d).plans[0].id, date: d.today, amountCents: 42000 }),
  )
  assert.equal(summary(read()).forecast.projectedCents, 32000)
  assert.equal(summary(read()).forecast.firstShortfall, null)
})

test('reserve contribution, no-draw comparison, reversible cash movement and surplus cap', () => {
  const { read, commit } = harness()
  const initial = summary(read())
  assert.deepEqual(initial.runway.withoutDraw, { state: 'months', shortfallCents: 800000, months: 3.8 })
  assert.equal(initial.surplus.canSaveCents, null)
  commit((d) => {
    opening(d, may, 0)
    saveBudget(
      d,
      'runwayScenarios',
      { ...initial.scenario, draw: { mode: 'sustainable', netCents: 200000 } },
      initial.scenario.id,
    )
    saveBudget(d, 'incomeReceipts', { planId: initial.plans[0].id, date: d.today, amountCents: 1820000 })
  })
  assert.deepEqual(summary(read()).runway.selected, { state: 'months', shortfallCents: 600000, months: 5 })
  assert.equal(summary(read()).surplus.canSaveCents, 1820000 - 88000 - 130000)
  const before = read()
  assert.deepEqual(runwayPreview(before, may, 300000).selected, {
    state: 'months',
    shortfallCents: 600000,
    months: 5.5,
  })
  assert.equal(read(), before)
  assert.throws(() => runwayPreview(before, may, 2000000), /surplus/)
  const transfer = {
    amountCents: 300000,
    date: read().today,
    direction: 'toReserve' as const,
    categoryId: null,
    reversesId: null,
  }
  commit((d) => saveBudget(d, 'reserveTransfers', transfer))
  const moved = summary(read())
  assert.deepEqual(moved.runway.selected, { state: 'months', shortfallCents: 600000, months: 5.5 })
  assert.equal(moved.surplus.canSaveCents, 1820000 - 88000 - 130000 - 300000)
  const reverse = {
    ...transfer,
    reversesId: graph(read()).reserveTransfers[0].id,
    direction: 'fromReserve' as const,
  }
  commit((d) => saveBudget(d, 'reserveTransfers', reverse))
  assert.throws(() => commit((d) => saveBudget(d, 'reserveTransfers', reverse)), /reversed/)
  assert.equal(summary(read()).cash, summary(before).cash)
  assert.equal(summary(read()).reserves, summary(before).reserves)
  assert.equal(summary(read()).surplus.canSaveCents, summary(before).surplus.canSaveCents)
})

test('cross-month reallocation with same-operation category creation is atomic and reversible', () => {
  const { read, commit } = harness()
  const old = allowance(read())
  const op = commit((d) => {
    const c = addCategory(d, 'Pet care')
    const target = saveBudget(d, 'allocations', {
      categoryId: c.id,
      month: june,
      amountCents: 0,
      essentialCents: 0,
      rollover: false,
      rolloverOverrides: {},
    })
    reallocate(d, old.id, target.id, 10000)
  })
  assert.equal(summary(read()).month.essentialsReviewed, false)
  assert.equal(allowance(read()).amountCents, 300000)
  assert.equal(summary(read(), june).plan.allocatedCents, 10000)
  const target = summary(read(), june).allocations[0]
  assert.equal(target.revision, 1)
  assert.equal(read().finance.history.filter((h) => h.opId === op.opId && h.id === target.id).length, 1)
  commit((d) => undoBudget(d, op.opId))
  assert.equal(summary(read()).month.essentialsReviewed, true)
  assert.equal(allowance(read()).amountCents, 310000)
  assert.equal(summary(read(), june).plan.allocatedCents, 0)
})

test('strict validation, stale drafts, explicit zero, tombstone revival and future protections', () => {
  const { read, commit } = harness(false)
  assert.throws(() => commit((d) => purchase(d, 1, '2027-05-06')), /Future/)
  assert.throws(() => commit((d) => purchase(d, 1, '2027-02-29')))
  assert.throws(() => commit((d) => purchase(d, 0)))
  assert.throws(() => commit((d) => purchase(d, Number.MAX_SAFE_INTEGER + 1)))
  const foreign = structuredClone(read())
  foreign.data.budgetCategories[0].ownerId = 'other'
  assert.throws(() => validateBudget(foreign), /owner/)
  const corrupt = structuredClone(read())
  Object.assign(corrupt.data.budgetMonths[0], { unapproved: 'x' })
  assert.throws(() => validateBudget(corrupt), /Unexpected/)
  const op = commit((d) =>
    saveBudget(d, 'incomeReceipts', { planId: summary(d).plans[0].id, amountCents: 100, date: d.today }),
  )
  const original = graph(read()).incomeReceipts[0]
  commit((d) => undoBudget(d, op.opId))
  assert.equal(summary(read()).received, 0)
  commit((d) =>
    saveBudget(d, 'incomeReceipts', { planId: summary(d).plans[0].id, amountCents: 101, date: d.today }),
  )
  assert.equal(graph(read()).incomeReceipts[0].id, original.id)
  assert.equal(graph(read()).incomeReceipts[0].revision, 3)
  assert.equal(summary(read()).received, 101)
})

test('session extensions and previous revisions are protected against unrecorded writes', () => {
  const { read, commit } = harness(false)
  const op = commit((d) =>
    saveBudget(d, 'extras', {
      kind: 'other',
      date: d.today,
      merchant: 'Once-off',
      amountCents: 3500,
      planId: null,
      pairRef: null,
      note: null,
    }),
  )
  const before = read()
  assert.throws(
    () =>
      commit((d) => {
        d.finance.extras[0].amountCents++
      }),
    /evidence/,
  )
  assert.throws(
    () =>
      commit((d) => {
        d.finance.extras.pop()
      }),
    /erased/,
  )
  assert.throws(
    () =>
      commit((d) => {
        d.finance.history[0].after.lastOpId = 'replacement'
      }),
    /overwritten/,
  )
  assert.throws(
    () =>
      commit((d) => {
        d.finance.labels.ownerSalary = 'Unreviewed'
      }),
    /recorded/,
  )
  assert.equal(read(), before)
  commit((d) => undoBudget(d, op.opId))
  assert.equal(summary(read()).received, 0)
  assert.equal(read().finance.extras[0].revision, 2)
})

test('skipping a recurring bill persists across rule edits while neighbouring bills follow the rule', () => {
  const { read, commit } = harness(false)
  commit((d) =>
    saveBudget(d, 'billRules', {
      label: 'Weekly home service',
      firstMonth: '2027-03',
      lastMonth: '2027-05',
      categoryId: category(d).id,
      nominalDay: 30,
      minuteOfDay: null,
      amountCents: 7500,
    }),
  )
  const march = graph(read()).bills[0]
  const april = graph(read()).bills[1]
  const rule = graph(read()).billRules[0]
  commit((d) => voidBudget(d, 'bills', april.id))
  commit((d) => saveBudget(d, 'billRules', { ...rule, amountCents: 8200 }, rule.id))
  const g = graph(read())
  assert.equal(g.bills.length, 2)
  assert.equal(g.bills[0].id, march.id)
  assert.ok(g.bills.every((b) => b.amountCents === 8200 && b.month !== '2027-04'))
  assert.equal(summary(read()).unpaid, 16400)
})

test('salary and two purchases reconcile to the exact closing cash with no change to signed-and-paid results', () => {
  const { read, commit } = harness(false)
  commit((d) => {
    opening(d, may, 1000000)
    saveBudget(d, 'incomeReceipts', { date: d.today, planId: summary(d).plans[0].id, amountCents: 1820000 })
    purchase(d)
    saveBudget(d, 'expenses', {
      date: d.today,
      amountCents: 32000,
      categoryId: category(d, 'Fuel').id,
      merchant: 'Fuel',
      billId: null,
      note: null,
    })
  })
  assert.equal(summary(read()).cash, 2723000)
  assert.equal(read().data.goalResults.length, 0)
})

test('correcting a salary recipient moves its calendar marker with no duplicate cash and respects draw consent', () => {
  const { read, commit } = harness(false)
  const [owner, partner, draw] = summary(read()).plans
  commit((d) => saveBudget(d, 'incomeReceipts', { date: d.today, planId: owner.id, amountCents: 1520000 }))
  const receipt = graph(read()).incomeReceipts[0]
  assert.equal(markers(read()).find((m) => m.id === owner.id)?.amountCents, 1520000)
  commit((d) => saveBudget(d, 'incomeReceipts', { ...receipt, planId: partner.id }, receipt.id))
  assert.equal(summary(read()).received, 1520000)
  assert.equal(
    markers(read()).find((m) => m.id === owner.id),
    undefined,
  )
  assert.equal(markers(read()).find((m) => m.id === partner.id)?.settled, true)
  assert.throws(
    () =>
      commit((d) =>
        saveBudget(d, 'incomeReceipts', { ...graph(d).incomeReceipts[0], planId: draw.id }, receipt.id),
      ),
    /Enable/,
  )
  commit((d) =>
    saveBudget(d, 'extras', {
      kind: 'split',
      planId: partner.id,
      pairRef: null,
      merchant: 'End of month',
      date: '2027-05-04',
      amountCents: 300000,
      note: null,
    }),
  )
  assert.equal(markers(read()).find((m) => m.id === partner.id)?.amountCents, 1820000)
  assert.equal(summary(read()).received, 1820000)
})
