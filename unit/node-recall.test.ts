import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSession, demoStart } from '@/session/repository'
import { saveBudget } from '@/features/budget/commands'
import { answer, ask, isQuestion } from '@/features/copilot/recall'

const sample = () => createSession(demoStart, true)
const groceries = (s: ReturnType<typeof sample>) =>
  saveBudget(s, 'expenses', {
    merchant: 'Checkers',
    date: '2027-05-05',
    categoryId: s.data.budgetCategories.find((c) => c.label === 'Groceries')!.id,
    amountCents: 65000,
    note: null,
    billId: null,
  })

test('Purchase questions model the weekly balance and current unpaid bills without posting anything', () => {
  const s = sample()
  const item = groceries(s)
  const text = 'Can I spend another R800?'
  const before = structuredClone(s)
  assert.ok(isQuestion(text))
  const query = ask(s, text, null)
  assert.equal(query.kind, 'scenario')
  const result = answer(s, query, [])
  assert.equal(result.title, 'R210 over the envelope')
  assert.match(result.facts.join(' '), /R2 000 − R760 − R650 = R590 left/)
  assert.match(result.facts.join(' '), /Insurance · R1 300 due Friday 7 May/)
  assert.match(result.cashLine, /Month cash · unknown/)
  assert.deepEqual(s, before)
  const bill = s.data.bills[0]
  saveBudget(s, 'expenses', {
    date: s.date,
    note: null,
    billId: bill.id,
    categoryId: bill.categoryId,
    merchant: bill.label,
    amountCents: bill.amountCents,
  })
  const settled = answer(s, query, [])
  assert.doesNotMatch(settled.facts.join(' '), /Insurance/)
  assert.equal(settled.title, result.title)
  saveBudget(s, 'refunds', { expenseId: item.id, amountCents: 5000, date: item.date })
  const revised = answer(s, query, [])
  assert.match(revised.facts.join(' '), /R2 000 − R760 − R600 = R640 left/)
  assert.equal(revised.title, 'R160 over the envelope')
})

test('Missing purchases stay unknown, corrected and fully refunded purchases retain evidence', () => {
  const s = sample()
  const original = groceries(s)
  const monthly = ask(s, 'How much did we spend at Checkers this month?', null)
  const prior = ask(s, 'What about last month?', monthly)
  const unknown = answer(s, prior, [])
  assert.equal(unknown.scope, 'checkers')
  assert.match(unknown.period, /1 Apr – 30 Apr 2027/)
  assert.equal(unknown.title, 'Spending unknown')
  assert.match(unknown.missing.join(' '), /no transactions for that period/)
  assert.deepEqual(unknown.facts, [])
  assert.equal(unknown.cashLine, '')
  assert.deepEqual(unknown.estimates, [])
  assert.doesNotMatch(unknown.missing.join(' '), /affordability|forecast/)
  saveBudget(s, 'expenses', { ...original, amountCents: 60000 }, original.id)
  const corrected = answer(s, monthly, [])
  assert.equal(corrected.title, 'R600 net spending')
  assert.deepEqual(corrected.evidence.map((t) => t.id), [original.id])
  saveBudget(s, 'refunds', { expenseId: original.id, amountCents: 60000, date: original.date })
  const refunded = answer(s, monthly, [])
  assert.equal(refunded.title, 'R0 net spending')
  assert.equal(refunded.evidence.length, 2)
})

test('A missing amount asks for clarification while a malformed amount needs a correction', () => {
  const s = sample()
  assert.match(ask(s, 'Can I spend more?', null).issue, /How much/)
  for (const value of ['R0', 'R-10', 'R99999999999', 'R10.9999']) {
    const invalid = ask(s, 'Can I spend ' + value + '?', null)
    assert.ok(invalid.invalidAmount)
    assert.equal(invalid.amount, null)
  }
  assert.equal(ask(s, 'Can I spend R513,20?', null).amount, 51320)
  assert.equal(ask(s, 'How much did I spend at Checkers?', null).kind, 'spend')
})
