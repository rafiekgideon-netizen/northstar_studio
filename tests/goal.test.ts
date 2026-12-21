import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertGoalLinks, estimatePace, goalRack, replayGoal, seedTargets } from '../src/contract/goal.js'
import type { DateKey, Row } from '../src/types/planner.js'
import type { AgreementEvent, GoalResult, ResultCorrection, ResultIdentity } from '../src/types/planner.js'

const owner = 'fixture-A'
const now = '2027-04-12T08:00:00.000Z'
const stamp = (id: string) =>
  ({
    id,
    ownerId: owner,
    revision: 1,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    lastOpId: 'op-' + id,
  }) satisfies Row
const base = (
  id: string,
  agreementId = 'A',
  clientId = 'one',
  date: DateKey = '2027-01-05',
): ResultIdentity => ({ ...stamp(id), agreementId, clientId, date, sequence: 1 })
const first = {
  ...base('start'),
  kind: 'activate',
  signedConfirmed: true,
  paymentConfirmed: true,
  signedOn: '2027-01-02',
  firstPaidOn: '2027-01-05',
  rateCents: 750000,
  auditOccurrenceId: 'audit-1',
} satisfies AgreementEvent
const second = {
  ...first,
  ...base('second', 'B', 'two'),
  rateCents: 250000,
  auditOccurrenceId: null,
} satisfies AgreementEvent
const renew = { ...base('renew', 'A', 'one', '2027-02-05'), kind: 'renew' } satisfies AgreementEvent
const churn = { ...base('end', 'A', 'one', '2027-03-01'), kind: 'churn' } satisfies AgreementEvent
const replay = (facts: GoalResult[], at: DateKey = '2027-12-31') => replayGoal(facts, owner, at)

test('Goal · signed and paid date gates the fractional rack and paired clients', () => {
  assert.equal(replay([first], '2027-01-04').mrrCents, 0)
  const actual = replay([first, first], '2027-01-05')
  assert.equal(actual.mrrCents, 750000)
  assert.equal(actual.activeClients, 1)
  assert.deepEqual(goalRack(actual), {
    revenueBays: 1.5,
    clientMarkers: 1,
    overdriveCents: 0,
    mrrMet: false,
    clientsMet: false,
  })
  assert.equal(replay([first, { ...second, clientId: 'one' }]).activeClients, 1)
  assert.equal(replay([first, { ...second, clientId: 'one' }, churn]).activeClients, 1)
  assert.deepEqual(goalRack({ ...actual, mrrCents: 5200000, activeClients: 9 }), {
    revenueBays: 10,
    clientMarkers: 9,
    overdriveCents: 200000,
    mrrMet: true,
    clientsMet: false,
  })
})

test('A04 · unordered events, renewal, churn, reactivation and redelivery', () => {
  const history = [churn, second, first, renew, churn]
  assert.deepEqual(replay(history, '2027-02-28'), {
    asOf: '2027-02-28',
    mrrCents: 1000000,
    activeClients: 2,
    activeAgreementIds: ['A', 'B'],
  })
  assert.deepEqual(replay(history, '2027-03-01'), {
    asOf: '2027-03-01',
    mrrCents: 250000,
    activeClients: 1,
    activeAgreementIds: ['B'],
  })
  const back: GoalResult = {
    ...first,
    ...base('back', 'A', 'one', '2027-04-01'),
    firstPaidOn: '2027-04-01',
    kind: 'reactivate',
    auditOccurrenceId: null,
  }
  assert.equal(replay([...history, back]).mrrCents, 1000000)
  assert.throws(() => replay([...history, { ...churn, id: 'repeat', sequence: 2 }]), /inactive churn/)
})

test('Goal · signed changes replace a rate and corrected history survives replay', () => {
  const change = {
    ...base('rate', 'A', 'one', '2027-02-11'),
    kind: 'rateChange',
    rateCents: 900000,
    replacementConfirmed: true,
    increasePaidOn: '2027-02-11',
  } satisfies AgreementEvent
  const fix = {
    ...base('fix', 'A', 'one', '2027-02-11'),
    kind: 'correct',
    originalResultId: change.id,
    reason: 'Amount correction',
    previousCorrectionId: null,
    replacement: {
      kind: 'rateChange',
      rateCents: 850000,
      replacementConfirmed: true,
      increasePaidOn: '2027-02-11',
    },
  } satisfies ResultCorrection
  const voidChange: ResultCorrection = {
    ...fix,
    ...stamp('void'),
    reason: 'Void amended change',
    previousCorrectionId: fix.id,
    replacement: null,
  }
  assert.equal(replay([first, change]).mrrCents, 900000)
  assert.equal(replay([fix, first, change]).mrrCents, 850000)
  assert.equal(replay([voidChange, fix, first, change]).mrrCents, 750000)
  assert.equal(replay([fix, first, change, churn]).mrrCents, 0)
  assert.throws(() => replay([fix, first]), /orphan/)
  assert.throws(() => replay([fix, first, change, { ...fix, id: 'fork' }]), /competing/)
  assert.throws(() => replay([first, { ...change, increasePaidOn: null }]), /unpaid increase/)
})

test('Goal · reject invalid or cross-owner facts, ambiguous ordering and independent duplicates', () => {
  assert.throws(() => replay([{ ...first, ownerId: 'fixture-B' }]), /foreign/)
  assert.throws(() => replay([{ ...first, firstPaidOn: '2027-01-06' }]), /premature/)
  assert.throws(() => replay([{ ...first, date: '2027-02-29' }]), /invalid day/)
  assert.throws(() => replay([{ ...first, rateCents: 1.1 }]), /invalid rate/)
  assert.throws(() => replay([first, { ...first, rateCents: 700000 }]), /conflicting/)
  assert.throws(() => replay([first, { ...first, id: 'other', sequence: 2 }]), /duplicate activation/)
  assert.throws(() => replay([first, { ...churn, date: first.date }]), /ambiguous/)
  const agreement = { ...stamp('A'), reference: '001', clientId: 'one' }
  const client = { ...stamp('one'), displayName: 'Synthetic' }
  assertGoalLinks(first, client, agreement, owner)
  assert.throws(
    () => assertGoalLinks(first, client, { ...agreement, ownerId: 'fixture-B' }, owner),
    /foreign/,
  )
})

test('Targets · cumulative baselines and fixed checkpoints are independent of edits', () => {
  const targets = seedTargets(owner, now, 'seed')
  assert.deepEqual(
    targets.map((t) => t.clients),
    [1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10],
  )
  assert.equal(new Set(targets.map((t) => t.month)).size, 12)
  assert.deepEqual(
    targets.filter((t) => t.locked).map((t) => t.month),
    ['2027-01', '2027-02', '2027-03', '2027-11', '2027-12'],
  )
  const april = targets[3]!
  april.mrrCents = 0
  assert.equal(april.baseline.mrrCents, 1500000)
  assert.equal(targets.at(-1)?.theme, 'Hold & Protect')
  assert.deepEqual(
    targets.map((t) => t.id),
    seedTargets(owner, now, 'repeat').map((t) => t.id),
  )
})

test('Pace · 40 mature audits with two linked wins suggest 60 for the next three wins', () => {
  const results = Array.from({ length: 7 }, (_, i): GoalResult => ({
    ...first,
    ...base('win-' + i, 'agreement-' + i, 'client-' + i),
    rateCents: 500000,
    auditOccurrenceId: i < 2 ? 'audit-' + i : null,
  }))
  const completedAudits = Array.from({ length: 40 }, (_, i) => ({
    ownerId: owner,
    occurrenceId: 'audit-' + i,
    completedOn: '2027-01-01' as const,
  }))
  const input = {
    ownerId: owner,
    cutoff: '2027-03-01',
    deadline: '2027-12-31',
    target: { mrrCents: 5000000, clients: 10 },
    results,
    completedAudits,
    eligibleDates: ['2027-03-02', '2027-04-02'],
    availableAuditSlots: 40,
  } as const
  const pace = estimatePace(input)
  assert.equal(pace.estimatedWins, 3)
  assert.equal(pace.suggestedAudits, 60)
  assert.equal(pace.unservedAudits, 20)
  assert.equal(pace.monthlyRequirementCents, 750000)
  assert.equal(
    estimatePace({ ...input, completedAudits: completedAudits.slice(0, 19) }).suggestedAudits,
    null,
  )
  assert.equal(estimatePace({ ...input, eligibleDates: [] }).status, 'noCapacity')
  assert.throws(() => estimatePace({ ...input, eligibleDates: ['2027-12-17'] }), /protected/)
  assert.equal(estimatePace({ ...input, cutoff: '2027-05-03', eligibleDates: [] }).audited, 0)
})
