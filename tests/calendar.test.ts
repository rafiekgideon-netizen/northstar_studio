import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { DateKey, Row } from '../src/types/planner.js'
import type {
  Commitment,
  DayProtection,
  Entry,
  EntryHistory,
  FocusSession,
  Occurrence,
} from '../src/types/planner.js'
import {
  completeOccurrence,
  dayNumber,
  expandEntry,
  focusElapsedMs,
  isLightDay,
  mondayWeekday,
  momentum,
  moveOccurrence,
  occurrenceSnapshot,
  occupiedMinutes,
  plannerDate,
  plannerPhase,
  seriesEditScope,
  undoOccurrence,
} from '../src/contract/calendar.js'

const createdAt = '2026-12-01T06:30:00.000Z'
const row = (id: string): Row => ({
  id,
  ownerId: 'calendar-test',
  revision: 1,
  lastOpId: 'create-' + id,
  createdAt,
  updatedAt: createdAt,
  deletedAt: null,
})
const e: Entry = {
  ...row('series'),
  kind: 'task',
  title: 'Example pitch',
  notes: '',
  pillar: 'lais',
  action: 'pitch',
  busy: true,
  heavy: false,
  timing: {
    kind: 'timed',
    startDate: '2027-01-04',
    startMinute: 1020,
    endDate: '2027-01-04',
    endMinute: 1045,
  },
  repeat: { weekdays: [1], until: '2027-01-25' },
}
function instances(entry: Entry): Occurrence[] {
  return expandEntry(entry).map((p, i) => ({
    ...row('occ-' + i),
    ...p,
    status: 'open',
    completedAt: null,
    mergedIntoId: null,
  }))
}
const monday = instances(e)[0]!
const command = {
  entryId: e.id,
  occurrenceId: monday.id,
  expectedRevision: 1,
  toDate: '2027-01-05' as const,
  startMinute: null,
}

test('A01 · 365 unique SAST days with a Monday-first week and exact year transitions', () => {
  const days = Array.from({ length: 365 }, (_, i) => plannerDate(i))
  assert.equal(new Set(days).size, 365)
  assert.ok(days.every((date, i) => dayNumber(date) === i))
  assert.equal(mondayWeekday(days[0]!), 5)
  assert.equal(mondayWeekday(days[364]!), 5)
  assert.equal(days.filter((s) => s.startsWith('2027-02')).length, 28)
  assert.equal(plannerPhase('2026-12-31T21:59:59.999Z'), 'preview')
  assert.equal(plannerPhase('2026-12-31T22:00:00.000Z'), 'active')
  assert.equal(plannerPhase('2027-12-31T22:00:00.000Z'), 'review')
  assert.throws(() => dayNumber('2027-02-29'))
  assert.throws(() => plannerDate(365))
  assert.equal(isLightDay('2027-12-14'), false)
  assert.equal(isLightDay('2027-12-15'), true)
})

test('A03 · one weekly occurrence moves, completes and reopens while future slots stay unchanged', () => {
  const rows = instances(e)
  assert.deepEqual(
    rows.map((r) => r.startDate),
    ['2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25'],
  )
  const moved = moveOccurrence(monday, command)
  assert.equal(moved.originalDate, '2027-01-04')
  assert.equal(moved.startDate, '2027-01-05')
  assert.equal(moved.id, monday.id)
  assert.equal(moved.timing.kind === 'timed' && moved.timing.startMinute, 1020)
  assert.throws(() => moveOccurrence(moved, { ...command, expectedRevision: 3 }))
  const done = completeOccurrence({ ...moved, revision: 2 }, e, '2027-01-05T15:15:00.000Z')
  assert.throws(() => moveOccurrence(done, { ...command, expectedRevision: 2 }))
  assert.throws(() => completeOccurrence(done, e, '2027-01-05T15:15:00.000Z'))
  const changes = seriesEditScope(rows[1]!, 'series', [
    done,
    rows[1]!,
    { ...rows[2]!, exception: true },
    rows[3]!,
  ])
  assert.deepEqual(
    changes.map((r) => r.startDate),
    ['2027-01-11', '2027-01-25'],
  )
  const before = occurrenceSnapshot(moved)
  const history: EntryHistory = {
    ...row('complete'),
    entryId: e.id,
    occurrenceId: moved.id,
    occurrenceRevision: 3,
    scope: 'one',
    kind: 'complete',
    effectiveAt: done.completedAt!,
    reversesHistoryId: null,
    reason: null,
    triage: null,
    before,
    after: occurrenceSnapshot(done),
  }
  const reopened = undoOccurrence({ ...done, revision: 3 }, history)
  assert.equal(reopened.status, 'open')
  assert.equal(reopened.startDate, '2027-01-05')
  assert.equal(reopened.completedAt, null)
  assert.throws(() => undoOccurrence({ ...done, revision: 4 }, history))
  assert.throws(() => undoOccurrence({ ...done, revision: 3, ownerId: 'another' }, history))
  assert.equal(rows[0]!.startDate, '2027-01-04')
})

test('One all-day span survives month changes, midnight cutoffs and union clipping', () => {
  const span = instances({
    ...e,
    repeat: null,
    timing: { kind: 'allDay', startDate: '2027-04-30', endDate: '2027-05-02' },
  })[0]!
  const shifted = moveOccurrence(span, { ...command, toDate: '2027-05-01' })
  assert.deepEqual(shifted.timing, { kind: 'allDay', startDate: '2027-05-01', endDate: '2027-05-03' })
  const changed = { ...shifted, revision: 2 }
  const undo = undoOccurrence(changed, {
    ...row('span-move'),
    entryId: e.id,
    occurrenceId: changed.id,
    occurrenceRevision: 2,
    scope: 'one',
    kind: 'move',
    effectiveAt: createdAt,
    reversesHistoryId: null,
    reason: null,
    triage: null,
    before: occurrenceSnapshot(span),
    after: occurrenceSnapshot(changed),
  })
  assert.deepEqual(undo.timing, span.timing)
  assert.equal(undo.revision, 2)
  assert.throws(() => moveOccurrence(span, { ...command, toDate: '2027-12-30' }))
  const overnight = instances({
    ...e,
    repeat: null,
    timing: {
      kind: 'timed',
      startDate: '2027-04-30',
      startMinute: 1380,
      endDate: '2027-05-01',
      endMinute: 0,
    },
  })[0]!
  assert.equal(overnight.endDate, '2027-04-30')
  assert.equal(occupiedMinutes('2027-05-01', [overnight.timing]), 0)
  assert.equal(
    occupiedMinutes('2027-04-30', [
      overnight.timing,
      overnight.timing,
      { kind: 'timed', startDate: '2027-04-30', startMinute: 1350, endDate: '2027-04-30', endMinute: 1390 },
    ]),
    90,
  )
  assert.throws(() => expandEntry({ ...e, repeat: { weekdays: [1, 1], until: '2027-02-01' } }))
})

test('Momentum uses closed dates, preserves missed commitments and checks the time of protected-day opt-in', () => {
  const commitment = (date: DateKey): Commitment => ({
    ...row('c-' + date),
    date,
    occurrenceId: monday.id,
    action: 'pitch',
    committedAt: createdAt,
    basis: 'planned',
    voidedAt: null,
    voidReason: null,
  })
  const date = '2027-01-09'
  const moved = moveOccurrence(monday, { ...command, toDate: date })
  const done = completeOccurrence(moved, e, '2027-01-09T15:25:00.000Z')
  const policy: DayProtection = {
    ...row('policy'),
    date,
    reasons: [],
    historicalLight: null,
    countForMomentumAt: '2027-01-09T15:30:00.000Z',
    note: null,
  }
  const data = {
    asOf: '2027-01-17T12:00:00.000Z',
    ownerId: e.ownerId,
    occurrences: [done],
    commitments: [commitment('2027-01-04'), commitment(date)],
    protections: [policy],
    focus: [],
  }
  const report = momentum(data)
  assert.equal(report.days.length, 14)
  assert.equal(report.days.at(-1)?.date, '2027-01-16')
  assert.equal(report.eligible, 1)
  assert.equal(report.credited, 0)
  assert.equal(momentum({ ...data, protections: [{ ...policy, countForMomentumAt: createdAt }] }).percent, 50)
  assert.equal(momentum({ ...data, commitments: [] }).percent, null)
  assert.throws(() => momentum({ ...data, ownerId: 'wrong' }))
})

test('Paused time is excluded and restored timers stop at the selected duration', () => {
  const session: FocusSession = {
    ...row('timer'),
    occurrenceId: monday.id,
    startedAt: '2027-01-04T15:00:00.000Z',
    intervals: [
      { start: '2027-01-04T15:00:00.000Z', end: '2027-01-04T15:05:00.000Z' },
      { start: '2027-01-04T15:20:00.000Z', end: null },
    ],
    state: 'running',
    durationMinutes: 25,
    endedAt: null,
  }
  assert.equal(focusElapsedMs(session, '2027-01-04T15:25:00.000Z'), 600_000)
  assert.equal(focusElapsedMs(session, '2027-01-04T16:30:00.000Z'), 1_500_000)
  assert.equal(monday.status, 'open')
})
