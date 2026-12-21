import { test } from 'node:test'
import assert from 'node:assert/strict'
import { replayGoal, resolveGoalEvents } from '@/contract/goal'
import { createSession, demoStart, MemoryRepository } from '@/session/repository'
import { applyResult, currentDeals, prepareResult, resultForm, type ResultForm } from '@/features/goal/events'
import type { Session } from '@/session/model'

const snapshot = (s: Session) => {
  const v = replayGoal(s.data.goalResults, s.ownerId, s.today)
  return [v.mrrCents, v.activeClients]
}
const first = (s: Session, name = 'Demo A', rate = '7 500') => ({
  ...resultForm(s),
  clientName: name,
  rate,
  signed: true,
  paid: true,
})
function send(repo: MemoryRepository, input: ResultForm) {
  const form = repo.prepare(
    (d) => {
      applyResult(d, input)
    },
    { kind: input.kind === 'correct' ? 'neutral' : 'paid' },
  )
  return repo.apply(form)
}

test('Paid agreement requires signature, payment, a positive monthly rate and a valid date', () => {
  const s = createSession(demoStart, true)
  assert.deepEqual(snapshot(s), [1_250_000, 3])
  const input = first(s, 'New client', '5 000,00')
  for (const change of [
    { signed: false },
    { paid: false },
    { clientName: ' ' },
    { rate: '10.001' },
    { rate: '10000e5' },
    { rate: '10 0 0' },
    { rate: '0' },
    { rate: '-1' },
    { rate: '9999999999999999999999' },
    { signedOn: '2027-05-06' },
    { firstPaidOn: '2027-05-06' },
    { date: '2027-05-06' },
    { signedOn: '2027-02-29' },
    { owner: 'different' },
    { auditId: 'missing' },
    { clientName: 'alto dental' },
    { reference: ' la   001 ' },
    { reference: 'LA-002' },
  ]) {
    assert.throws(() => applyResult(s, { ...input, ...change }))
  }
  assert.deepEqual(snapshot(s), [1_250_000, 3])
  assert.equal(s.data.clients.length, 3)
  const repo = new MemoryRepository(s)
  const command = repo.prepare(
    (d) => {
      applyResult(d, input)
    },
    { kind: 'paid' },
  )
  assert.equal(repo.apply(command).feedback, 'paid')
  assert.equal(repo.apply(command).feedback, 'neutral')
  assert.deepEqual(snapshot(repo.getSnapshot()), [1_750_000, 4])
  assert.throws(() => send(repo, input), /changed/)
  const client = repo.getSnapshot().data.clients.at(-1)!
  const growth = { ...first(repo.getSnapshot(), '', '500.25'), clientId: client.id }
  assert.equal(send(repo, growth).feedback, 'paid')
  assert.deepEqual(snapshot(repo.getSnapshot()), [1_800_025, 4])
})

test('Effective replay with two agreements, explicit ordering, renewal, churn, reactivation and rate revisions', () => {
  const repo = new MemoryRepository(createSession(demoStart))
  const s = repo.getSnapshot
  send(repo, first(s()))
  send(repo, first(s(), 'Demo B', '2500'))
  const a = currentDeals(s())[0].id
  assert.deepEqual(snapshot(s()), [1_000_000, 2])
  const renewal = resultForm(s(), 'renew', a)
  assert.throws(() => send(repo, renewal), /order/)
  assert.throws(() => send(repo, { ...renewal, sequence: '1' }), /order/)
  assert.equal(send(repo, { ...renewal, sequence: '2' }).feedback, 'neutral')
  assert.deepEqual(snapshot(s()), [1_000_000, 2])
  assert.equal(send(repo, { ...resultForm(s(), 'churn', a), sequence: '3' }).feedback, 'neutral')
  assert.deepEqual(snapshot(s()), [250_000, 1])
  assert.throws(() => send(repo, { ...resultForm(s(), 'churn', a), sequence: '4' }), /inactive/)
  const rejoin = {
    ...resultForm(s(), 'reactivate', a),
    sequence: '4',
    rate: '6000',
    signed: true,
    paid: true,
  }
  assert.equal(send(repo, rejoin).feedback, 'paid')
  const increase = { ...resultForm(s(), 'rateChange', a), sequence: '5', rate: '9000', signed: true }
  assert.throws(() => send(repo, increase), /payment/)
  assert.equal(send(repo, { ...increase, paid: true }).feedback, 'paid')
  assert.deepEqual(snapshot(s()), [1_150_000, 2])
  assert.equal(
    send(repo, {
      ...resultForm(s(), 'rateChange', a),
      sequence: '6',
      rate: '7200',
      signed: true,
    }).feedback,
    'neutral',
  )
  assert.deepEqual(snapshot(s()), [970_000, 2])
})

test('Correction previews affect closed month ends, never win, keep the full audit trail and reject invalid downstream transitions', () => {
  const repo = new MemoryRepository(createSession(demoStart, true))
  const s = repo.getSnapshot
  const event = s().data.goalResults[0]
  const fix = { ...resultForm(s(), 'correct', event.id), signed: true, paid: true, rate: '6000' }
  assert.throws(() => send(repo, fix), /reason/)
  const f = { ...fix, reason: 'Check monthly amount' }
  const preview = prepareResult(s(), f)
  assert.equal(preview.changes.length, 5)
  assert.equal(preview.win, false)
  assert.deepEqual(snapshot(s()), [1_250_000, 3])
  assert.equal(send(repo, f).feedback, 'neutral')
  assert.deepEqual(snapshot(s()), [1_350_000, 3])
  const amended = {
    ...resultForm(s(), 'correct', event.id),
    rate: '4500',
    signed: true,
    paid: true,
    reason: 'Reconciliation',
  }
  send(repo, amended)
  assert.equal(resolveGoalEvents(s().data.goalResults, s().ownerId).length, 3)
  const change = s().data.goalResults.at(-1)!
  assert.ok(change.kind === 'correct' && change.previousCorrectionId === s().data.goalResults.at(-2)!.id)
  assert.equal(s().data.goalResults.length, 5)
  assert.deepEqual(snapshot(s()), [1_200_000, 3])
  send(repo, resultForm(s(), 'renew', event.agreementId))
  assert.throws(
    () =>
      send(repo, {
        ...resultForm(s(), 'correct', event.id),
        correction: 'void',
        reason: 'Incorrect client',
      }),
    /inactive renewal/,
  )
  assert.deepEqual(snapshot(s()), [1_200_000, 3])
})

test('Reassigning a client atomically voids and relogs the agreement without triggering a paid win', () => {
  const repo = new MemoryRepository(createSession(demoStart))
  send(repo, first(repo.getSnapshot()))
  const s = repo.getSnapshot()
  const f: ResultForm = {
    ...resultForm(s, 'correct', s.data.goalResults[0].id),
    correction: 'reassign',
    reason: 'Wrong client',
    paid: true,
    signed: true,
    rate: '8000',
    clientName: 'Correct identity',
  }
  assert.equal(send(repo, f).feedback, 'neutral')
  assert.deepEqual(snapshot(repo.getSnapshot()), [800_000, 1])
  const deals = currentDeals(repo.getSnapshot())
  assert.equal(deals.length, 2)
  assert.equal(deals[0].voided, true)
  assert.equal(deals[1].name, 'Correct identity')
  assert.equal(repo.getSnapshot().data.goalResults.length, 3)
})
