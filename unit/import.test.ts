import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createSession, demoStart, MemoryRepository } from '@/session/repository'
import { type Session } from '@/session/model'
import { saveBudget } from '@/features/budget/commands'
import { graph, summary, transactions, weekly, weeklyRows } from '@/features/budget/selectors'
import type { ReviewItem, StatementBatch } from '@/features/budget/statements/imports'
import type { Extraction, ExtractedRow } from '@/features/budget/statements/parser'
import { startReview, changed, decide } from '@/features/budget/statements/review'
import { matchIndex } from '@/features/budget/statements/matches'
import {
  prepareReview,
  postStatement,
  previewReversal,
  reverseStatement,
} from '@/features/budget/statements/ledger'

const demo = () => new MemoryRepository(createSession(demoStart, true))
const debit: ExtractedRow = {
  id: 'p1l2',
  page: 1,
  line: 2,
  date: '2027-05-03',
  amountCents: 65000,
  direction: 'debit',
  merchant: 'Checkers',
  currency: 'ZAR',
  reference: 'ABC123456',
  balanceCents: null,
  excerpt: 'Never stored in the planner',
  ocr: false,
  warnings: [],
}
function doc(...inputs: Partial<ExtractedRow>[]): Extraction {
  const rows = inputs.map((r, i) => ({ ...debit, line: i + 2, id: 'p1l' + (i + 2), ...r }))
  return {
    fingerprint: 'synthetic-lab',
    period: 'May 2027',
    pages: 1,
    account: '••••4242',
    ocrPages: [],
    rows,
    openingCents: 1000000,
    closingCents:
      1000000 + rows.reduce((n, a) => n + (a.direction === 'credit' ? 1 : -1) * a.amountCents!, 0),
    currency: 'ZAR',
    printedCreditCents: null,
    printedDebitCents: null,
    warnings: [],
    columns: [],
    sample: [],
    mapping: { date: -1, amount: -1, merchant: -1, debit: -1, credit: -1, reference: -1, balance: -1 },
  }
}
function choose(s: Session, b: StatementBatch, n = 0, fields: Partial<ReviewItem> = {}) {
  const r = { ...b.items[n], ...fields }
  return decide(s, b, r, matchIndex(s, b)(r))
}
function post(repo: MemoryRepository, b: StatementBatch) {
  const approval = prepareReview(repo.getSnapshot(), b)
  const command = repo.prepare((d) => postStatement(d, b, approval), {
    opId: approval.opId,
    expectedRevision: approval.revision,
  })
  assert.equal(repo.apply(command).feedback, 'neutral')
  assert.equal(repo.apply(command).status, 'duplicate')
  return approval.opId
}
const salary = {
  direction: 'credit',
  merchant: 'Salary',
  amountCents: 1820000,
  date: '2027-05-02',
  reference: 'PAY123456',
} as const

test('Selective approval, no source retention, one effect per operation, no MRR and reviewed reversal', () => {
  const repo = demo(),
    s = repo.getSnapshot(),
    x = doc(salary, {}, { merchant: 'Fuel', amountCents: 32000, date: '2027-05-04' })
  assert.equal(x.closingCents, 2723000)
  const b = choose(s, startReview(s, x), 1)
  assert.equal(weekly(s)?.left, 124000)
  const a = prepareReview(s, b)
  assert.deepEqual(a.preview.cash, [{ month: '2027-05', before: null, after: null, delta: -65000 }])
  assert.equal(a.preview.envelopes[0].before, 70000)
  assert.equal(a.preview.envelopes[0].after, 5000)
  const id = post(repo, b),
    after = repo.getSnapshot()
  assert.equal(after.imports.receipts[0].unresolved, 2)
  assert.equal(weekly(after)?.left, 59000)
  assert.deepEqual(after.data.goalResults, s.data.goalResults)
  assert.equal(JSON.stringify(after).includes(debit.excerpt), false)
  assert.throws(() => prepareReview(after, b), /Already applied/)
  assert.throws(
    () => choose(after, startReview(after, x), 1, { distinct: true, reason: 'test' }),
    /Already imported/,
  )
  assert.equal(previewReversal(after, id).cash[0].delta, 65000)
  repo.apply(repo.prepare((d) => reverseStatement(d, id)))
  assert.equal(weekly(repo.getSnapshot())?.left, 124000)
  assert.throws(() => previewReversal(repo.getSnapshot(), id))
  post(repo, choose(repo.getSnapshot(), startReview(repo.getSnapshot(), x), 1))
  assert.equal(weekly(repo.getSnapshot())?.left, 59000)
})

test('An unexplained cent blocks a batch even when the problematic row is excluded. Unknown totals require a check.', () => {
  const s = demo().getSnapshot(),
    x = doc({}, salary)
  x.closingCents!++
  let b = choose(s, startReview(s, x))
  b = choose(s, b, 1, { kind: 'skip', reason: 'Exclude' })
  assert.throws(() => prepareReview(s, b), /Balances disagree/)
  b.extraction.closingCents = null
  assert.throws(() => prepareReview(s, b), /original statement/)
  b.acknowledge = true
  assert.equal(prepareReview(s, b).preview.skipped.length, 1)
})

test('Invalid sign, unknown name, non-ZAR, future and foreign year block approval. Corrected fields retain provenance.', () => {
  const s = demo().getSnapshot()
  for (const patch of [
    { direction: null },
    { merchant: '' },
    { currency: 'USD' },
    { date: '2027-05-06' },
    { date: '2026-12-31' },
  ]) {
    assert.throws(() => choose(s, startReview(s, doc(patch))))
  }
  const b = startReview(s, doc({ merchant: '' }))
  const corrected = changed(b, {
    ...b.items[0],
    item: { ...b.items[0].item, merchant: 'Checkers' },
    kind: 'expense',
    categoryId: s.ownerId + ':category:9',
  })
  const a = prepareReview(s, choose(s, corrected))
  assert.deepEqual(a.preview.evidence[0].correctionFields, ['merchant'])
})

test('Stale, cross-owner, changed-selection, changed-content and operation substitution all fail before any write', () => {
  const repo = demo(),
    s = repo.getSnapshot()
  const b = choose(s, startReview(s, doc({})))
  const a = prepareReview(s, b)
  for (const patch of [{ ownerId: 'wrong' }, { ids: [] }, { digest: 'changed' }, { opId: 'wrong' }]) {
    assert.throws(
      () => repo.prepare((d) => postStatement(d, b, { ...a, ...patch }), { opId: a.opId }),
      /expired/,
    )
  }
  const modified = structuredClone(b)
  modified.items[0].item.merchant = 'Modified'
  assert.throws(() => repo.prepare((d) => postStatement(d, modified, a), { opId: a.opId }), /expired/)
  repo.apply(
    repo.prepare((d) => {
      d.capacity = 42
    }),
  )
  assert.throws(() => repo.prepare((d) => postStatement(d, b, a), { opId: a.opId }), /expired/)
  assert.equal(repo.getSnapshot().imports.receipts.length, 0)
  assert.equal(weekly(repo.getSnapshot())?.left, 124000)
})

test('Manual link posts nothing and survives reversal. Same bank reference and account across statements cannot post twice.', () => {
  const repo = demo()
  repo.apply(
    repo.prepare((d) => {
      saveBudget(d, 'expenses', {
        date: '2027-05-03',
        amountCents: 65000,
        merchant: 'Checkers',
        categoryId: d.ownerId + ':category:9',
        billId: null,
        note: null,
      })
    }),
  )
  const s = repo.getSnapshot(),
    b = startReview(s, doc({}))
  const linkId = matchIndex(s, b)(b.items[0])[0].id
  assert.throws(() => choose(s, b), /duplicate/)
  const id = post(repo, choose(s, b, 0, { linkId })),
    after = repo.getSnapshot()
  assert.equal(weekly(after)?.left, 59000)
  assert.equal(after.imports.receipts[0].posted, 0)
  assert.equal(after.imports.receipts[0].linked, 1)
  const overlap = startReview(after, { ...doc({}), fingerprint: 'later' })
  assert.throws(() => choose(after, overlap, 0, { distinct: true, reason: 'second' }), /Already imported/)
  repo.apply(repo.prepare((d) => reverseStatement(d, id)))
  assert.ok(transactions(repo.getSnapshot()).some((t) => t.id === linkId))
})

test('Two legitimate identical purchases remain independently traceable with explicit separation evidence', () => {
  const repo = demo(),
    s = repo.getSnapshot()
  const first = startReview(s, doc({ reference: null }, { reference: null }))
  assert.throws(() => choose(s, first))
  const one = choose(s, first, 0, { distinct: true, reason: 'First receipt' })
  const both = choose(s, one, 1, { distinct: true, reason: 'Second receipt' })
  post(repo, both)
  assert.equal(graph(repo.getSnapshot()).expenses.filter((e) => e.merchant === 'Checkers').length, 2)
})

test('Verified salary on two dates creates one settlement plus one dated portion. Same-day lines share the settlement. Other income stays one-off.', () => {
  const repo = demo(),
    s = repo.getSnapshot()
  let b = startReview(
    s,
    doc(
      { ...salary, amountCents: 1000000 },
      { ...salary, amountCents: 500000 },
      { ...salary, date: '2027-05-05', amountCents: 320000 },
      { ...salary, amountCents: 39990, merchant: 'Prize' },
    ),
  )
  assert.throws(() => choose(s, b), /whose/)
  assert.throws(() => choose(s, b, 0, { owner: 'laisDraw' }), /Enable/)
  for (let n = 0; n < 3; n++) b = choose(s, b, n, { owner: 'ownerSalary', split: true })
  b = choose(s, b, 3, { kind: 'income', owner: 'other' })
  const id = post(repo, b),
    after = repo.getSnapshot()
  const receipts = graph(after).incomeReceipts
  assert.equal(receipts.length, 1)
  assert.equal(receipts[0].amountCents, 1500000)
  assert.equal(after.finance.extras.find((t) => t.kind === 'split')?.date, '2027-05-05')
  assert.equal(summary(after).received, 1859990)
  assert.deepEqual(after.data.incomePlans, s.data.incomePlans)
  assert.deepEqual(after.data.goalResults, s.data.goalResults)
  const more = startReview(after, { ...doc({ ...salary, amountCents: 4000 }), fingerprint: 'another' })
  assert.throws(
    () =>
      prepareReview(
        after,
        choose(after, more, 0, { owner: 'ownerSalary', split: true, distinct: true, reason: 'Late balance' }),
      ),
    /already settled/,
  )
  repo.apply(repo.prepare((d) => reverseStatement(d, id)))
  assert.equal(summary(repo.getSnapshot()).received, 0)
})

test('Paired transfer has no net cash impact. A reserve contribution affects cash and reserves once.', () => {
  const repo = demo(),
    s = repo.getSnapshot()
  let b = startReview(
    s,
    doc(
      { merchant: 'Transfer' },
      { merchant: 'Transfer', direction: 'credit' },
      { merchant: 'Transfer', amountCents: 22000 },
    ),
  )
  b = choose(s, b, 0, { transfer: 'internal', counterparty: 'Secondary', pairId: 'p1l3' })
  assert.throws(() => prepareReview(s, b), /both sides/)
  b = choose(s, b, 1, { transfer: 'internal', counterparty: 'Main', pairId: 'p1l2' })
  b = choose(s, b, 2, { transfer: 'toReserve', counterparty: 'Rainy day' })
  post(repo, b)
  const after = repo.getSnapshot()
  assert.equal(after.imports.receipts[0].cash[0].delta, -22000)
  assert.equal(summary(after).reserves, 3022000)
  assert.equal(summary(after).received, 0)
  assert.equal(weekly(after)?.left, 124000)
  assert.deepEqual(after.data.goalResults, s.data.goalResults)
})

test('June refund corrects May once. Over-refunds fail and dependency checks prevent reversing the purchase.', () => {
  const repo = demo(),
    s = repo.getSnapshot()
  const id = post(repo, choose(s, startReview(s, doc({}))))
  repo.tick('2027-06-06T14:55:00.000Z')
  const may = repo.getSnapshot(),
    expenseId = may.imports.receipts[0].evidence[0].transactionId
  const refund = {
    merchant: 'Checkers refund',
    date: '2027-06-03',
    direction: 'credit',
    amountCents: 40000,
  } as const
  const b = startReview(may, { ...doc(refund), fingerprint: 'june' })
  post(repo, choose(may, b, 0, { expenseId }))
  const current = repo.getSnapshot()
  assert.equal(summary(current, '2027-06').refunded, 40000)
  assert.equal(weeklyRows(current, '2027-05-03').find((i) => i.category.label === 'Groceries')?.left, 45000)
  assert.throws(() =>
    choose(
      current,
      startReview(current, { ...doc({ ...refund, amountCents: 30000 }), fingerprint: 'over' }),
      0,
      { expenseId },
    ),
  )
  assert.throws(() => previewReversal(current, id))
})

test('A session category suggestion is opt-in. It never approves another row and clears separately.', () => {
  const repo = demo(),
    s = repo.getSnapshot(),
    b = startReview(
      s,
      doc({ merchant: 'Synthetic Store' }, { merchant: 'Synthetic Store', amountCents: 54000 }),
    )
  const r: ReviewItem = { ...b.items[0], kind: 'expense', categoryId: s.ownerId + ':category:9' }
  const picked = decide(s, b, r, matchIndex(s, b)(r), true)
  assert.equal(picked.items[1].categoryId, r.categoryId)
  assert.equal(picked.items[1].decision, 'pending')
  assert.equal(picked.items[1].selected, false)
  post(repo, picked)
  const x = doc({ merchant: 'Synthetic Store', amountCents: 21000 })
  const later = startReview(repo.getSnapshot(), x)
  assert.equal(later.items[0].categoryId, r.categoryId)
  assert.equal(later.items[0].selected, false)
  repo.apply(
    repo.prepare((d) => {
      d.imports.choices = []
    }),
  )
  assert.equal(startReview(repo.getSnapshot(), x).items[0].categoryId, '')
  assert.equal(weekly(repo.getSnapshot())?.left, 59000)
})

test('Blanking a conflicting line cannot turn a failed reconciliation into an acknowledged unknown', () => {
  const s = demo().getSnapshot(),
    x = doc({}, salary)
  x.closingCents!++
  const b = choose(s, startReview(s, x))
  b.items[1].item.amountCents = null
  b.acknowledge = true
  assert.throws(() => prepareReview(s, b), /mismatch/)
})
