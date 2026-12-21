import { strict as assert } from 'node:assert'
import test from 'node:test'
import { createSession, demoStart, MemoryRepository } from '@/session/repository'
import { row } from '@/session/model'
import { plannerDate } from '@/contract/calendar'
import {
  applyForecast,
  getPlan,
  openings,
  pace,
  reforecast,
  reviseTarget,
  snapshots,
  undoForecast,
  validateTargets,
  weeks,
  type Openings,
} from '@/features/goal/targets'
import { setProtection } from '@/features/today/calendar'

test('month snapshots stop at today, keep future actuals unknown and show preview as planning only', () => {
  const s = createSession(demoStart, true)
  const months = snapshots(s)
  assert.deepEqual(
    months.slice(0, 5).map((m) => m.actual?.mrrCents),
    [500000, 500000, 900000, 1250000, 1250000],
  )
  assert.equal(months[4].actual?.asOf, s.today)
  assert.equal(months[4].partial, true)
  assert.ok(months.slice(5).every((m) => m.actual === null))
  assert.ok(snapshots(createSession('2026-12-20T18:00:00.000Z')).every((m) => !m.actual))
})

test('target edits retain a baseline, monthly priority and dated history, rejecting stale and duplicate weeks', () => {
  const repo = new MemoryRepository(createSession(demoStart, true))
  const originalResults = repo.getSnapshot().data.goalResults
  const may = repo.getSnapshot().data.monthlyTargets[4]
  assert.deepEqual(weeks(may.month)[0], { start: '2027-05-01', end: '2027-05-02' })
  assert.throws(
    () =>
      repo.prepare((s) =>
        reviseTarget(
          s,
          may,
          {
            ...getPlan(may),
            checkpoints: [may.checkpoints[0], { ...may.checkpoints[0], id: 'duplicate', date: '2027-05-03' }],
          },
          'manual',
          'Edit',
        ),
      ),
    /checkpoint per week/,
  )
  const edit = repo.prepare((s) =>
    reviseTarget(
      s,
      may,
      {
        ...getPlan(may),
        mrrCents: 2_200_000,
        priority: 'Follow up on audits',
        locked: true,
      },
      'manual',
      'Review May',
    ),
  )
  repo.apply(edit)
  const { monthlyTargets, targetRevisions } = repo.getSnapshot().data
  assert.equal(monthlyTargets[4].baseline.mrrCents, 2_000_000)
  assert.equal(monthlyTargets[4].mrrCents, 2_200_000)
  assert.equal(targetRevisions[0].approvedAt, demoStart)
  assert.equal(targetRevisions[0].before?.priority, may.priority)
  assert.equal(targetRevisions[0].after?.priority, 'Follow up on audits')
  assert.throws(() => repo.prepare((s) => reviseTarget(s, may, getPlan(may), 'manual', 'Retry')), /changed/)
  assert.deepEqual(repo.getSnapshot().data.goalResults, originalResults)
})

test('Q2–Q4 review preserves fixed levels, Q1, closed months and locks, with a reversible dated decision', () => {
  const s = createSession(demoStart, true)
  s.data.monthlyTargets[7].locked = true
  const repo = new MemoryRepository(s)
  const p = reforecast(s)
  assert.ok(p.proposals.length > 0)
  assert.ok(
    p.proposals.every((x) => !x.target.locked && x.target.month >= '2027-05' && x.target.month <= '2027-10'),
  )
  const before = s.data.monthlyTargets.map(getPlan)
  const op = repo.prepare((d) => applyForecast(d, p))
  repo.apply(op)
  assert.equal(repo.getSnapshot().data.targetRevisions.length, p.proposals.length)
  const undo = repo.prepare((d) => undoForecast(d, op.opId))
  repo.apply(undo)
  assert.deepEqual(repo.getSnapshot().data.monthlyTargets.map(getPlan), before)
  assert.equal(repo.getSnapshot().data.targetRevisions.length, 2 * p.proposals.length)
  assert.throws(() => repo.prepare((d) => undoForecast(d, op.opId)), /changed/)
  assert.ok(reforecast(s, new Map()).impossible.includes('2027-08'))
  setProtection(s, '2027-05-06', ['recovery'], false)
  assert.throws(() => applyForecast(s, p), /changed/)
})

test('thin-data pace with free dates, unknown capacity and month limits', () => {
  const s = createSession(demoStart, true)
  const days = openings(s)
  assert.ok(days.has(s.today))
  assert.ok(!days.has('2027-05-08') && !days.has('2027-12-15'))
  const { estimates } = pace(s, days)
  assert.deepEqual(
    estimates.map((e) => e.deadline),
    ['2027-11-30', '2027-12-31'],
  )
  assert.equal(estimates[1].monthlyRequirementCents, 468750)
  assert.equal(estimates[1].availableAuditSlots, null)
  assert.equal(estimates[1].suggestedAudits, null)
  assert.equal(pace(s, new Map()).estimates[0].status, 'noCapacity')
  s.capacity = 1.5
  assert.throws(() => validateTargets(s), /daily limit/)
})

test('40 mature audits, two linked wins, R35 000 / 7 and 20 days produce 60 audits, with block limits', () => {
  const s = createSession(demoStart)
  const free: Openings = new Map()
  for (const d of openings(s).keys()) {
    if (free.size === 20) break
    free.set(d, 4)
  }
  for (let i = 0; i < 40; i++) {
    const day = plannerDate(15 + i)
    s.data.occurrences.push({
      ...row(s, 'audit-' + i),
      startDate: day,
      endDate: day,
      originalDate: day,
      entryId: 'e' + i,
      protectedOverrideAt: null,
      exception: false,
      mergedIntoId: null,
      status: 'completed',
      completedAt: day + 'T14:00:00.000Z',
      timing: { kind: 'allDay', startDate: day, endDate: day },
      override: {
        title: 'Audit',
        notes: '',
        pillar: 'lais',
        kind: 'task',
        action: 'audit',
        heavy: false,
        busy: false,
      },
    })
  }
  for (let i = 0; i < 7; i++) {
    const day = plannerDate(20 + i)
    s.data.goalResults.push({
      ...row(s),
      deletedAt: null,
      sequence: 1,
      date: day,
      agreementId: 'agreement-' + i,
      clientId: 'client-' + i,
      kind: 'activate',
      rateCents: 500_000,
      firstPaidOn: day,
      signedOn: day,
      signedConfirmed: true,
      paymentConfirmed: true,
      auditOccurrenceId: i < 2 ? 'audit-' + i : null,
    })
  }
  const model = pace(s, free, 2)
  const year = model.estimates.at(-1)!
  assert.equal(model.missing, 5)
  assert.equal(model.median, 500000)
  assert.equal(year.suggestedAudits, 60)
  assert.ok(year.distribution.every((d) => d.audits === 3 && d.slots === 2))
  assert.equal(year.unservedAudits, 20)
  assert.equal(year.status, 'shortfall')
  assert.equal(pace(s, free, 3).estimates.at(-1)!.status, 'withinCapacity')
  assert.equal(pace(s, free, null).estimates.at(-1)!.status, 'capacityUnknown')
  s.data.occurrences.pop()
  assert.equal(pace(s, free, 3).estimates.at(-1)!.distribution.at(-1)!.audits, 2)
})
