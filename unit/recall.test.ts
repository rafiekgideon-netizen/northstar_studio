import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSession, demoStart, MemoryRepository } from '@/session/repository'
import { answer, ask, isQuestion, withAlias, previous } from '@/features/copilot/recall'
import { applyPlan, openings, periodFacts, type Period } from '@/features/review/summary'
import { saveBudget, voidBudget } from '@/features/budget/commands'
import { weekly } from '@/features/budget/selectors'
import { saveEntry, draftTiming } from '@/features/today/calendar'
const sample = () => createSession(demoStart, true)
const spend = (s: ReturnType<typeof sample>) =>
  saveBudget(s, 'expenses', {
    date: '2027-05-05',
    amountCents: 65000,
    merchant: 'Checkers 08',
    billId: null,
    note: null,
    categoryId: s.data.budgetCategories.find((c) => c.label === 'Groceries')!.id,
  })

test('Recall uses edited facts and earlier-month filters. A scenario never credits a future salary', () => {
  const s = sample(),
    item = spend(s)
  const first = ask(s, 'How much did we spend at Checkers this month?', null)
  assert.equal(first.merchant, 'checkers')
  const follow = ask(s, 'What about last month?', first)
  assert.equal(follow.month, '2027-04')
  assert.equal(follow.merchant, 'checkers')
  assert.equal(answer(s, follow, []).evidence.length, 0)
  assert.equal(previous(first)?.month, follow.month)
  const whatIf = ask(s, 'Can we afford R800 this week?', follow)
  const snapshot = structuredClone(s)
  assert.equal(answer(s, first, []).title, 'R650 net spending')
  let result = answer(s, whatIf, [])
  assert.equal(result.title, 'R210 over the envelope')
  assert.match(result.cashLine, /unknown/)
  assert.deepEqual(s, snapshot)
  saveBudget(s, 'expenses', { ...item, amountCents: 61000 }, item.id)
  assert.equal(answer(s, whatIf, []).title, 'R170 over the envelope')
  voidBudget(s, 'expenses', item.id)
  result = answer(s, whatIf, [])
  assert.equal(result.title, 'R440 would remain')
  assert.equal(weekly(s)?.left, 124000)
  assert.equal(isQuestion('Log R650 Checkers groceries and move dental clinic pitch to Thu 5pm'), false)
  assert.ok(isQuestion('Which salary arrived?'))
})
test('Merchant mappings and salary labels are scoped, unpaid insurance is subtracted exactly once', () => {
  const s = sample()
  spend(s)
  const a = withAlias([], 'Checkers 08', 'Market')
  const q = ask(s, 'How much did we spend at Market?', null)
  assert.equal(answer(s, q, a).evidence.length, 1)
  assert.equal(answer(s, q, []).evidence.length, 0)
  assert.throws(() => withAlias(a, 'Market', 'Market Two'))
  const salary = ask(s, 'Which salary arrived?', null)
  assert.equal(answer(s, salary, []).title, 'R0 received')
  const plan = s.data.incomePlans.find((p) => p.source === 'ownerSalary' && p.month === '2027-05')!
  saveBudget(s, 'incomeReceipts', { planId: plan.id, amountCents: 1820000, date: '2027-05-04' })
  assert.equal(answer(s, salary, []).title, 'R18 200 received')
  assert.equal(answer(s, ask(s, 'Which salary arrived for Salary 2?', null), []).title, 'R0 received')
  const bill = ask(s, 'What is left after insurance?', null)
  assert.equal(answer(s, bill, []).title, 'Balance unknown')
  const m = s.data.budgetMonths[4]
  saveBudget(s, 'budgetMonths', { ...m, openingCashCents: 0 }, m.id)
  const before = answer(s, bill, []).title
  assert.equal(before, 'R15 370 after bills')
  const b = s.data.bills[0]
  saveBudget(s, 'expenses', {
    date: '2027-05-05',
    billId: b.id,
    categoryId: b.categoryId,
    amountCents: b.amountCents,
    merchant: b.label,
    note: null,
  })
  assert.equal(answer(s, bill, []).title, before)
})
test('A review offers real openings. A competing appointment prevents approval and no draft changes the calendar', () => {
  const repo = new MemoryRepository(sample())
  const s = repo.getSnapshot()
  const next: Period = { period: 'week', start: '2027-05-10', end: '2027-05-16' }
  const { available, rest } = openings(s, next)
  const pick = available[0]!
  const recovery = rest.find((d) => d !== pick.date)!
  assert.ok(recovery)
  const plan = { priority: [{ ...pick, title: 'Confirm discovery session' }], recovery }
  const untouched = structuredClone(s)
  applyPlan(s, next, plan, [], false)
  assert.deepEqual(s, untouched)
  repo.apply(
    repo.prepare((d) => {
      applyPlan(d, next, plan, [], true)
    }),
  )
  const state = repo.getSnapshot()
  assert.equal(state.data.occurrences.length, s.data.occurrences.length + 1)
  assert.ok(periodFacts(state, next).protectedDays.includes(recovery))
  const changed = structuredClone(s)
  saveEntry(changed, {
    timing: draftTiming(pick.date, pick.minute, 25),
    title: 'Busy',
    kind: 'appointment',
    action: null,
    pillar: 'family',
    notes: '',
    busy: true,
    heavy: false,
  })
  assert.throws(() => applyPlan(changed, next, plan, [], true), /opening/)
  assert.equal(changed.data.dayProtections.length, s.data.dayProtections.length)
})
