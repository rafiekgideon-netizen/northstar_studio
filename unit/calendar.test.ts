import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  availableSlots,
  beginFocus,
  currentFocus,
  dayEntries,
  draftTiming,
  elapsed,
  fields,
  momentumSummary,
  onTick,
  outstanding,
  removeEntry,
  ReviewRequired,
  saveEntry,
  setProtection,
  suggestTime,
  toggleEntry,
  triage,
  triageDate,
  undoCalendar,
  updateFocus,
  type EntryInput,
} from '@/features/today/calendar'
import { createSession, demoStart, MemoryRepository, type Change } from '@/session/repository'
import { replayGoal } from '@/contract/goal'
import type { DateKey } from '@/types/planner'

function setup(instant = demoStart, sample = false) {
  const db = new MemoryRepository(createSession(instant, sample))
  const apply = (fn: Change) => db.apply(db.prepare(fn)).opId
  return { db, apply, state: db.getSnapshot, tick: db.tick }
}
const day = '2027-05-05'
function pitch(date: DateKey, extra: Partial<EntryInput> = {}): EntryInput {
  return {
    title: 'Pitch to a local studio',
    kind: 'task',
    pillar: 'lais',
    heavy: false,
    busy: true,
    notes: '',
    timing: draftTiming(date, 1020, 25),
    action: 'pitch',
    ...extra,
  }
}

test('Sample includes all four momentum states. Checking, reopening and undo leave money and clients unchanged.', () => {
  const { apply, state } = setup(demoStart, true)
  const report = momentumSummary(state())
  assert.equal(report.days.length, 14)
  assert.deepEqual([report.credited, report.eligible, report.percent], [6, 8, 75])
  assert.equal(new Set(report.days.map((d) => d.outcome)).size, 4)
  const first = dayEntries(state())[0]!
  assert.equal(fields(state(), first).title, 'Audit a dental practice')
  const snapshot = () => replayGoal(state().data.goalResults, state().ownerId, day)
  const before = snapshot()
  const checked = apply((d) => toggleEntry(d, first))
  assert.deepEqual(snapshot(), before)
  assert.throws(() => apply((d) => toggleEntry(d, first)), /changed/)
  apply((d) => undoCalendar(d, checked))
  const refreshed = () => state().data.occurrences.find((o) => o.id === first.id)!
  assert.equal(refreshed().status, 'open')
  apply((d) => toggleEntry(d, refreshed()))
  apply((d) => toggleEntry(d, refreshed()))
  assert.equal(refreshed().status, 'open')
  assert.deepEqual(snapshot(), before)
})

test('A03 · one recurring pitch moves, completes and undoes without altering later slots or history', () => {
  const { apply, state } = setup()
  const original = pitch('2027-05-04', { commit: true, repeat: { weekdays: [2], until: '2027-05-25' } })
  apply((d) => saveEntry(d, original))
  const [first, ...later] = state().data.occurrences
  assert.equal(later.length, 3)
  assert.equal(state().data.commitments.length, 3)
  const move = apply((d) => triage(d, first!, 'today'))
  const moved = dayEntries(state())[0]!
  assert.equal(moved.id, first!.id)
  assert.equal(moved.originalDate, '2027-05-04')
  apply((d) => undoCalendar(d, move))
  assert.equal(outstanding(state())[0]?.id, first!.id)
  apply((d) => triage(d, outstanding(d)[0]!, 'today'))
  const complete = apply((d) => toggleEntry(d, dayEntries(d)[0]!))
  assert.equal(dayEntries(state())[0]!.status, 'completed')
  apply((d) => undoCalendar(d, complete))
  assert.equal(dayEntries(state())[0]!.status, 'open')
  assert.deepEqual(state().data.occurrences.slice(1), later)
  assert.equal(state().data.entryHistory.filter((h) => h.reversesHistoryId).length, 2)
  assert.throws(() => apply((d) => undoCalendar(d, move)), /changed/)
})

test('Scope uses original date, skips exceptions and finalised rows, and restores affected rows as one edit', () => {
  const { state, apply } = setup()
  apply((d) => saveEntry(d, pitch(day, { repeat: { weekdays: [3], until: '2027-06-02' } })))
  const rows = () => state().data.occurrences
  apply((d) => toggleEntry(d, rows()[0]!))
  apply((d) => saveEntry(d, pitch('2027-05-20', { title: 'One exception' }), rows()[2]))
  const exception = rows()[2]
  const batch = apply((d) =>
    saveEntry(d, pitch('2027-05-12', { title: 'Revised', scope: 'fromHere', commit: true }), rows()[1]),
  )
  assert.equal(state().data.commitments.length, 3)
  assert.deepEqual(rows()[2], exception)
  assert.equal(rows()[0]?.status, 'completed')
  assert.equal(fields(state(), rows()[4]!).title, 'Revised')
  apply((d) => undoCalendar(d, batch))
  assert.equal(state().data.commitments.filter((c) => !c.voidedAt).length, 0)
  assert.equal(fields(state(), rows()[4]!).title, 'Pitch to a local studio')
  const cancel = apply((d) => removeEntry(d, rows()[1]!, 'series'))
  assert.equal(rows().filter((o) => o.status === 'cancelled').length, 3)
  apply((d) => undoCalendar(d, cancel))
  assert.equal(rows().filter((o) => o.status === 'open').length, 4)
})

test('Protected Monday and busy Tuesday are skipped. Duplicate repeats need another day. Drop keeps commitments.', () => {
  const { apply, state, tick } = setup('2027-05-04T10:00:00.000Z')
  apply((d) =>
    saveEntry(d, pitch('2027-05-04', { repeat: { weekdays: [2, 4], until: '2027-05-06' }, commit: true })),
  )
  tick(demoStart)
  const missed = outstanding(state())[0]!
  assert.throws(() => apply((d) => triage(d, missed, 'tomorrow', true)), /already occupied/)
  apply((d) => setProtection(d, '2027-05-10', ['leave'], false))
  apply((d) => saveEntry(d, pitch('2027-05-11')))
  assert.equal(triageDate(state(), missed, 'nextWeek'), '2027-05-12')
  const promises = state().data.commitments
  const drop = apply((d) => triage(d, missed, 'drop'))
  assert.equal(outstanding(state()).length, 0)
  assert.deepEqual(state().data.commitments, promises)
  apply((d) => undoCalendar(d, drop))
  assert.equal(outstanding(state())[0]!.id, missed.id)
  apply((d) => triage(d, outstanding(d)[0]!, 'nextWeek'))
  assert.equal(dayEntries(state(), '2027-05-12')[0]?.id, missed.id)
  assert.deepEqual(state().data.commitments, promises)
})

test('Past clocks and collisions require consent, suggest the next free slot and respect family blocks', () => {
  const { apply, state } = setup(demoStart, true)
  const missed = outstanding(state())[0]!
  assert.throws(() => apply((d) => triage(d, missed, 'today')), /18:25/)
  apply((d) => triage(d, missed, 'today', true))
  assert.deepEqual(dayEntries(state()).find((o) => o.id === missed.id)!.timing, draftTiming(day, 1105, 15))
  const before = state()
  assert.throws(
    () => apply((d) => saveEntry(d, pitch(day, { timing: draftTiming(day, 1140, 50) }))),
    /Family dinner/,
  )
  assert.equal(state(), before)
  assert.equal(suggestTime(state()), 1235) // 20:35, after dinner and the trading journal
  assert.equal(suggestTime(state(), '2027-05-08'), null)
  assert.equal(availableSlots(state(), '2027-05-09'), 0)
})

test('Light windows and week boundaries never schedule into 2028, even on a multi-day drop', () => {
  const { apply, state, tick } = setup('2027-12-01T10:00:00.000Z')
  assert.equal(suggestTime(state(), '2027-12-14'), 1020)
  assert.equal(suggestTime(state(), '2027-12-15'), null)
  const input = pitch('2027-12-15', { timing: draftTiming('2027-12-15', 1020, 50) })
  assert.throws(() => apply((d) => saveEntry(d, input)), ReviewRequired)
  apply((d) => saveEntry(d, { ...input, approved: true }))
  assert.equal(state().data.occurrences[0]?.protectedOverrideAt, state().now)
  apply((d) =>
    saveEntry(
      d,
      pitch('2027-12-27', {
        timing: draftTiming('2027-12-27', 1020, 1465),
        approved: true,
      }),
    ),
  )
  tick('2027-12-31T09:00:00.000Z')
  const old = outstanding(state())[0]!
  assert.throws(() => apply((d) => triage(d, old, 'today')), /2027/)
  assert.throws(() => apply((d) => triage(d, old, 'tomorrow')), /2027/)
  assert.throws(() => apply((d) => triage(d, old, 'nextWeek')), /2027/)
  apply((d) => triage(d, old, 'drop'))
  assert.equal(outstanding(state()).length, 1)
  tick('2027-12-31T22:00:00.000Z')
  assert.equal(state().phase, 'review')
  assert.equal(momentumSummary(state()).days.at(-1)?.date, '2027-12-31')
  assert.equal(outstanding(state()).length, 0)
})

test('Preview has no automatic work. SAST rollover closes only an explicitly committed day.', () => {
  const { state, apply, tick } = setup('2026-12-19T18:00:00.000Z')
  assert.equal(state().phase, 'preview')
  assert.equal(suggestTime(state()), 1020)
  assert.equal(momentumSummary(state()).percent, null)
  assert.equal(state().data.commitments.length, 0)
  apply((d) => saveEntry(d, pitch('2027-01-01', { commit: true })))
  const first = state().data.occurrences[0]!
  assert.throws(() => apply((d) => toggleEntry(d, first)), /2027/)
  tick('2026-12-31T22:00:00.000Z')
  apply((d) => toggleEntry(d, first))
  assert.equal(momentumSummary(state()).percent, null)
  tick('2027-01-01T22:00:00.000Z')
  const result = onTick(state(), '2027-01-01')
  assert.deepEqual([result.credited, result.eligible, result.percent], [1, 1, 100])
  assert.equal(state().data.commitments.length, 1)
})

test('Focus interval recovery respects pause, cap, explicit finish and cancel without marking work done', () => {
  const { apply, state, tick } = setup()
  apply((d) => saveEntry(d, pitch(day)))
  const o = dayEntries(state())[0]!
  apply((d) => beginFocus(d, o, 25))
  assert.throws(() => apply((d) => beginFocus(d, o, 50)), /active/)
  assert.throws(() => apply((d) => toggleEntry(d, o)), /timer/)
  tick('2027-05-05T15:00:00.000Z')
  apply((d) => updateFocus(d, 'pause'))
  tick('2027-05-05T15:20:00.000Z')
  assert.equal(elapsed(state()), 300000)
  apply((d) => updateFocus(d, 'resume'))
  tick('2027-05-05T17:00:00.000Z')
  assert.equal(elapsed(state()), 1500000)
  apply((d) => updateFocus(d, 'finish'))
  assert.equal(state().data.focusSessions[0]?.intervals.at(-1)?.end, '2027-05-05T15:40:00.000Z')
  assert.equal(currentFocus(state()), undefined)
  assert.equal(dayEntries(state())[0]?.status, 'open')
  apply((d) => beginFocus(d, o, 50))
  apply((d) => updateFocus(d, 'cancel'))
  assert.equal(currentFocus(state()), undefined)
  assert.equal(dayEntries(state())[0]?.status, 'open')
})

test('Protected days require opt-in before work starts. Late completion keeps the original missed day.', () => {
  const { apply, state, tick } = setup('2027-05-07T14:00:00.000Z')
  apply((d) => saveEntry(d, pitch('2027-05-07', { commit: true })))
  tick('2027-05-08T13:00:00.000Z')
  assert.throws(() => apply((d) => triage(d, outstanding(d)[0]!, 'today')), ReviewRequired)
  apply((d) => triage(d, outstanding(d)[0]!, 'today', true))
  apply((d) => setProtection(d, '2027-05-08', ['recovery'], true))
  apply((d) => saveEntry(d, pitch('2027-05-08', { commit: true, approved: true }), dayEntries(d)[0]!))
  tick('2027-05-08T15:25:00.000Z')
  apply((d) => toggleEntry(d, dayEntries(d)[0]!))
  tick('2027-05-09T15:00:00.000Z')
  const summary = momentumSummary(state())
  assert.deepEqual(
    summary.days.slice(-2).map((d) => d.outcome),
    ['missed', 'credited'],
  )
  assert.throws(() => apply((d) => setProtection(d, '2027-05-08', [], false)), /closed day/)
})

test('Rejected mutations and corrupted projections never escape the draft', () => {
  const { apply, state } = setup()
  apply((d) => saveEntry(d, pitch(day)))
  const before = state()
  assert.throws(
    () =>
      apply((d) => {
        saveEntry(d, pitch('2027-05-06'))
        d.data.occurrences.at(-1)!.startDate = day
      }),
    /range/,
  )
  assert.equal(state(), before)
  const undo = apply((d) => saveEntry(d, pitch('2027-05-06', { commit: true })))
  apply((d) => undoCalendar(d, undo))
  assert.equal(dayEntries(state(), '2027-05-06').length, 0)
  assert.equal(state().data.commitments[0]?.voidReason, 'Undid the dated commitment.')
})
