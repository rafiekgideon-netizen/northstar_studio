import test from 'node:test'
import assert from 'node:assert/strict'
import { createSession, MemoryRepository, demoStart } from '@/session/repository'
import type { DateKey, DatedTiming } from '@/types/planner'
import {
  buildIndex,
  visibleIndex,
  shifted,
  flagged,
  months,
  dates,
  lanes,
  cutoff,
  focusMinutes,
  jump,
} from '@/features/plan/indexing'
import { parseMilestones, addMilestones } from '@/features/plan/milestones'
import {
  saveEntry,
  toggleEntry,
  fields,
  undoCalendar,
  ReviewRequired,
  beginFocus,
  updateFocus,
} from '@/features/today/calendar'

const personal = () => createSession(demoStart)
const input = {
  title: 'Conference',
  kind: 'task',
  notes: '',
  busy: true,
  heavy: false,
  pillar: 'family',
  action: null,
} as const
const all = { only: '', hideRoutines: false } as const
const view = (s: ReturnType<typeof createSession>) => visibleIndex(buildIndex(s), all)
const span: DatedTiming = { kind: 'allDay', startDate: '2027-04-30', endDate: '2027-05-02' }

test('Plan · civil keys, reporting cutoffs and month clamps across all 365 days', () => {
  assert.deepEqual(
    months.flatMap((m) => m.days),
    dates,
  )
  assert.equal(new Set(dates).size, 365)
  assert.deepEqual(
    months.map((m) => m.days.length),
    [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31],
  )
  assert.equal(months[0].offset, 4)
  assert.equal(jump('2027-01-31', 1), '2027-02-28')
  const s = createSession(demoStart, true)
  assert.deepEqual(
    months.slice(0, 6).map((m) => cutoff(s, m)?.mrrCents),
    [500000, 500000, 900000, 1250000, 1250000, undefined],
  )
  assert.equal(cutoff(s, months[4])?.asOf, s.today)
  assert.equal(cutoff(createSession('2026-12-31T21:59:59.000Z'), months[0]), null)
  assert.equal(cutoff(createSession('2027-12-31T22:00:00.000Z'), months[11])?.asOf, '2027-12-31')
})
test('Plan · one stable exception across two months and one Undo without changing goal facts', () => {
  const repo = new MemoryRepository(personal())
  const apply = (fn: Parameters<typeof repo.prepare>[0]) => repo.apply(repo.prepare(fn))
  const item = () => repo.getSnapshot().data.occurrences[0]
  apply((d) => saveEntry(d, { ...input, timing: span, repeat: { weekdays: [5], until: '2027-05-14' } }))
  apply((d) => saveEntry(d, { ...input, timing: span, title: 'Family trip' }, item()))
  const before = item()
  assert.equal(before.exception, true)
  const moved = apply((d) => saveEntry(d, { ...fields(d, before), timing: shifted(span, 1) }, before))
  const movedView = view(repo.getSnapshot())
  assert.equal(movedView.days.get('2027-04-30'), undefined)
  for (const d of ['2027-05-01', '2027-05-02', '2027-05-03'] as const)
    assert.deepEqual(
      movedView.days.get(d)?.map((x) => x.id),
      [before.id],
    )
  assert.equal(movedView.items.filter((t) => t.id === before.id).length, 1)
  assert.equal(moved.feedback, 'neutral')
  assert.equal(moved.oldCents, moved.newCents)
  apply((d) => undoCalendar(d, moved.opId))
  assert.equal(item().id, before.id)
  assert.equal(item().exception, true)
  assert.deepEqual(item().timing, span)
  assert.equal(fields(repo.getSnapshot(), item()).title, 'Family trip')
  assert.equal(view(repo.getSnapshot()).days.get('2027-04-30')?.length, 1)
  assert.equal(view(repo.getSnapshot()).days.get('2027-05-03'), undefined)
  assert.deepEqual(repo.getSnapshot().data.goalResults, [])
})
test('Plan · canonical midnight, year boundaries and resize durations', () => {
  const t: DatedTiming = {
    kind: 'timed',
    startDate: '2027-04-30',
    startMinute: 1380,
    endDate: '2027-05-01',
    endMinute: 0,
  }
  assert.deepEqual(shifted(t, 1), { ...t, startDate: '2027-05-01', endDate: '2027-05-01', endMinute: 1440 })
  assert.deepEqual(shifted(span, 1, true), { ...span, endDate: '2027-05-03' })
  assert.throws(() => shifted(t, -1, true))
  assert.throws(() => shifted({ ...t, endMinute: 30 }, -1, true))
  assert.throws(() => shifted(span, -120))
  assert.throws(() => shifted(span, 246, true))
  assert.throws(() => shifted(span, -3, true))
})
test('Plan · busy time union, hidden routines, one completion and actual timer intervals', () => {
  const s = personal()
  const t: DatedTiming = {
    kind: 'timed',
    startDate: '2027-05-04',
    startMinute: 1380,
    endDate: '2027-05-05',
    endMinute: 60,
  }
  saveEntry(s, { ...input, timing: t })
  saveEntry(s, {
    ...input,
    pillar: 'dayJob',
    timing: { ...t, startDate: '2027-05-05', startMinute: 30, endMinute: 100 },
    kind: 'routine',
    approved: true,
  })
  const index = buildIndex(s)
  assert.equal(index.planned, 160)
  assert.equal(index.byPillar.family, 120)
  assert.equal(index.byPillar.dayJob, 70)
  assert.equal(index.occupied.get('2027-05-04'), 60)
  assert.equal(index.occupied.get('2027-05-05'), 100)
  assert.equal(lanes(index.items).height, 2)
  assert.equal(visibleIndex(index, { ...all, hideRoutines: true }).days.get(s.today)?.length, 1)
  assert.throws(
    () =>
      saveEntry(s, { ...input, timing: { ...t, startDate: '2027-05-05', startMinute: 60, endMinute: 90 } }),
    ReviewRequired,
  )
  const o = s.data.occurrences[0]
  beginFocus(s, o, 25)
  s.now = '2027-05-05T15:08:00.000Z'
  updateFocus(s, 'pause')
  s.now = '2027-05-05T15:18:00.000Z'
  updateFocus(s, 'finish')
  toggleEntry(s, o)
  assert.equal(buildIndex(s).done, 1)
  assert.equal(focusMinutes(s), 13)
})
test('Plan · classify as LAIS and restore prior pillar without recording any result or commitment', () => {
  const s = personal()
  const timing: DatedTiming = { kind: 'allDay', startDate: s.today, endDate: s.today }
  saveEntry(s, { ...input, timing, busy: false })
  assert.equal(buildIndex(s).unscheduled, 1)
  const toggle = () => {
    const o = s.data.occurrences[0]
    saveEntry(s, { ...flagged(s, o), timing }, o)
    return fields(s, s.data.occurrences[0])
  }
  assert.equal(toggle().action, 'other')
  assert.equal(s.data.occurrences[0].status, 'open')
  assert.equal(toggle().pillar, 'family')
  assert.deepEqual(s.data.commitments, [])
  assert.deepEqual(s.data.goalResults, [])
})
test('Plan · financial markers use original IDs and family dates need a valid explicit import', () => {
  const s = personal()
  assert.equal(s.data.entries.length, 0)
  const demo = createSession(demoStart, true)
  const read = view(demo)
  assert.equal(read.days.get('2027-07-30')?.[0].title, 'Family birthday')
  for (const [day, rowId] of [
    [
      '2027-05-25',
      demo.data.incomePlans.find((p) => p.month === '2027-05' && p.source === 'ownerSalary')!.id,
    ],
    ['2027-05-07', demo.data.bills.find((b) => b.dueDate === '2027-05-07')!.id],
  ] as [DateKey, string][]) {
    assert.equal(read.days.get(day)?.find((t) => t.type === 'marker')?.id, rowId)
  }
  assert.throws(() => parseMilestones('2027-02-29 Birthday'))
  const rows = parseMilestones('2027-01-08 Birthday\n2027-06-15 Celebration')
  assert.throws(() => addMilestones(s, [...rows, rows[0]]))
  assert.equal(s.data.entries.length, 0)
  addMilestones(s, rows)
  assert.equal(s.data.entries.length, 2)
  assert.throws(() => addMilestones(s, rows))
  assert.equal(buildIndex(s).planned, 0)
})
