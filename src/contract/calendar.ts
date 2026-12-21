import type { DateKey, Instant, OwnerId, Weekday } from '../types/planner.js'
import type {
  Commitment,
  DayProtection,
  Entry,
  EntryFields,
  EntryHistory,
  EntryTiming,
  FocusSession,
  MomentumDay,
  MomentumSummary,
  MoveOccurrence,
  Occurrence,
  OccurrencePlan,
  OccurrenceSnapshot,
  SeriesScope,
} from '../types/planner.js'

const DAY = 86_400_000
const YEAR = Date.UTC(2027, 0, 1)
function localOffsetMs(ms: number): number {
  return -new Date(ms).getTimezoneOffset() * 60_000
}
function check(value: unknown, reason: string): asserts value {
  if (!value) throw new RangeError(reason)
}
function timestamp(instant: Instant): number {
  const ms = Date.parse(instant)
  check(Number.isFinite(ms), 'Expected canonical UTC instant')
  return ms
}
export function dayNumber(day: DateKey): number {
  const ms = Date.parse(day + 'T00:00:00.000Z')
  check(
    /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day,
    'Invalid planner date',
  )
  return (ms - YEAR) / DAY
}
const START_2027_SAST = Date.parse('2026-12-31T22:00:00.000Z')
const END_2027_SAST = Date.parse('2027-12-31T22:00:00.000Z')
export function plannerDate(index: number): DateKey {
  check(Number.isInteger(index) && index >= 0 && index < 365, 'Dates must stay within 2027.')
  return new Date(YEAR + index * DAY).toISOString().slice(0, 10) as DateKey
}
function localDay(instant: Instant): number {
  const ms = timestamp(instant)
  return Math.floor((ms + localOffsetMs(ms) - YEAR) / DAY)
}
export function plannerPhase(at: Instant): 'preview' | 'active' | 'review' {
  const ms = timestamp(at)
  return ms < START_2027_SAST ? 'preview' : ms >= END_2027_SAST ? 'review' : 'active'
}
export function mondayWeekday(day: DateKey): Weekday {
  return ((((dayNumber(day) + 4) % 7) + 7) % 7 + 1) as Weekday
}
type CalendarPolicy = {
  lightWeekdays: readonly Weekday[]
  protectedWindow: { start: DateKey; end: DateKey }
}
export function isLightDay(day: DateKey, settings?: CalendarPolicy): boolean {
  const weekday = mondayWeekday(day)
  if (!settings) return weekday > 5 || day >= '2027-12-15'
  const { start, end } = settings.protectedWindow
  check(dayNumber(start) <= dayNumber(end), 'Invalid protection window')
  return settings.lightWeekdays.includes(weekday) || (day >= start && day <= end)
}
/** Half-open minute offsets for interval arithmetic. All-day end is inclusive in storage. */
function range(t: EntryTiming): [number, number] | null {
  if (t.kind === 'undated') return null
  const a = dayNumber(t.startDate) * 1440
  const b = dayNumber(t.endDate) * 1440
  if (t.kind === 'allDay') {
    check(a <= b, 'Reversed all-day range')
    return [a, b + 1440]
  }
  check(
    t.kind === 'timed' &&
      Number.isInteger(t.startMinute) &&
      Number.isInteger(t.endMinute) &&
      t.startMinute >= 0 &&
      t.startMinute < 1440 &&
      t.endMinute >= 0 &&
      t.endMinute <= 1440 &&
      a + t.startMinute < b + t.endMinute,
    'Invalid timed range',
  )
  return [a + t.startMinute, b + t.endMinute]
}
function planDates(timing: EntryTiming): Pick<OccurrencePlan, 'timing' | 'startDate' | 'endDate'> {
  const r = range(timing)
  return {
    timing,
    startDate: r ? plannerDate(Math.floor(r[0] / 1440)) : null,
    endDate: r ? plannerDate(Math.floor((r[1] - 1) / 1440)) : null,
  }
}
function reposition(timing: EntryTiming, date: DateKey, minute: number | null): EntryTiming {
  const r = range(timing)
  check(r, 'Undated capture requires a duration or an all-day assignment')
  const start = dayNumber(date)
  if (timing.kind === 'allDay') {
    check(minute === null, 'All-day move cannot set a clock time')
    return { kind: 'allDay', startDate: date, endDate: plannerDate(start + (r[1] - r[0]) / 1440 - 1) }
  }
  check(timing.kind === 'timed', 'Unknown timing')
  const startMinute = minute ?? timing.startMinute
  const end = start * 1440 + startMinute + r[1] - r[0]
  const endDay = Math.floor((end - 1) / 1440)
  return {
    kind: 'timed',
    startDate: date,
    startMinute,
    endDate: plannerDate(endDay),
    endMinute: end - 1440 * endDay,
  }
}
/** Materialise once on create. Persist an independent ID for every returned plan. */
export function expandEntry(entry: Entry): OccurrencePlan[] {
  check(!entry.deletedAt && entry.title.trim().length > 0, 'Missing or removed entry')
  check(
    entry.action === null || (entry.pillar === 'lais' && entry.kind === 'task'),
    'Invalid LAIS classification',
  )
  const p = planDates(entry.timing)
  const build = (t: EntryTiming): OccurrencePlan => {
    const dates = planDates(t)
    return {
      ...dates,
      originalDate: dates.startDate,
      entryId: entry.id,
      exception: false,
      override: null,
      protectedOverrideAt: null,
    }
  }
  if (!entry.repeat) return [build(entry.timing)]
  const { weekdays, until } = entry.repeat
  check(
    p.startDate &&
      new Set(weekdays).size === weekdays.length &&
      weekdays.length > 0 &&
      weekdays.every((d) => Number.isInteger(d) && d >= 1 && d <= 7),
    'Invalid weekly rule',
  )
  const last = dayNumber(until)
  const plans: OccurrencePlan[] = []
  for (let n = dayNumber(p.startDate); n <= last; n++) {
    const day = plannerDate(n)
    if (weekdays.includes(mondayWeekday(day))) plans.push(build(reposition(entry.timing, day, null)))
  }
  check(plans.length, 'Weekly rule produces no occurrences')
  return plans
}
/** Pure preview. The owner transaction validates conflicts and assigns fresh Row stamps. */
export function moveOccurrence(o: Occurrence, cmd: MoveOccurrence): Occurrence {
  check(
    !o.deletedAt &&
      o.status === 'open' &&
      o.id === cmd.occurrenceId &&
      o.entryId === cmd.entryId &&
      o.revision === cmd.expectedRevision,
    'Missing, closed or stale occurrence',
  )
  const timing = reposition(o.timing, cmd.toDate, cmd.startMinute)
  return { ...o, ...planDates(timing), exception: true, protectedOverrideAt: null }
}
export function completeOccurrence(o: Occurrence, fields: EntryFields, at: Instant): Occurrence {
  check(!o.deletedAt && o.status === 'open' && plannerPhase(at) === 'active', 'Cannot complete occurrence')
  const { title, notes, pillar, kind, action, heavy, busy } = o.override ?? fields
  return {
    ...o,
    status: 'completed',
    completedAt: at,
    mergedIntoId: null,
    override: { title, notes, pillar, kind, action, heavy, busy },
  }
}
/** Compute only the occupied union. Include busy routines even when visually filtered. */
export function occupiedMinutes(day: DateKey, busy: readonly EntryTiming[]): number {
  const start = dayNumber(day) * 1440
  const intervals = busy
    .map(range)
    .filter((r) => r !== null)
    .sort((a, b) => a[0] - b[0])
  let end = start,
    total = 0
  for (const [a, b] of intervals) {
    if (a >= start + 1440) break
    const next = Math.min(b, start + 1440)
    total += Math.max(0, next - Math.max(a, end))
    end = Math.max(end, next)
  }
  return total
}

export interface MomentumInput {
  ownerId: OwnerId
  asOf: Instant
  commitments: readonly Commitment[]
  occurrences: readonly Occurrence[]
  protections: readonly DayProtection[]
  focus: readonly FocusSession[]
  policy?: CalendarPolicy
}
/** Current historical truth over the latest closed planner dates, after explicit corrections. */
export function momentum(input: MomentumInput): MomentumSummary {
  const { ownerId, asOf, commitments, occurrences, protections, focus } = input
  const stop = Math.max(0, Math.min(365, localDay(asOf)))
  const days: MomentumDay[] = []
  const active = (row: { ownerId: OwnerId; deletedAt: Instant | null }) => {
    check(row.ownerId === ownerId, 'Calendar owner mismatch')
    return row.deletedAt === null
  }
  const byDate = new Map(protections.filter(active).map((p) => [p.date, p]))
  const promises = commitments.filter(active).filter((c) => !c.voidedAt)
  const done = occurrences.filter(active).filter((o) => o.status === 'completed')
  const sessions = focus.filter(active)
  for (let n = Math.max(0, stop - 14); n < stop; n++) {
    const date = plannerDate(n)
    const policy = byDate.get(date)
    const reasons: string[] = (policy?.historicalLight ?? isLightDay(date, input.policy)) ? ['light'] : []
    if (policy) reasons.push(...policy.reasons)
    const scheduled = promises.filter((c) => c.date === date)
    for (const c of scheduled) {
      const day = localDay(c.committedAt)
      check(c.basis === 'planned' ? day < n : day === n, 'Commitment created on wrong day')
    }
    const ids = new Set(scheduled.map((c) => c.occurrenceId))
    const wins = done.filter((o) => o.completedAt && localDay(o.completedAt) === n && ids.has(o.id))
    const dayEndUtc = YEAR + (n + 1) * DAY
    const firstWork = Math.min(
      dayEndUtc - localOffsetMs(dayEndUtc),
      ...wins.map((o) => timestamp(o.completedAt!)),
      ...sessions
        .filter((s) => ids.has(s.occurrenceId) && localDay(s.startedAt) === n)
        .map((s) => timestamp(s.startedAt)),
    )
    const blocked =
      reasons.length > 0 && (!policy?.countForMomentumAt || timestamp(policy.countForMomentumAt) >= firstWork)
    const success = wins.some((o) =>
      scheduled.some((c) => c.occurrenceId === o.id && timestamp(c.committedAt) <= timestamp(o.completedAt!)),
    )
    const outcome = blocked ? 'protected' : !ids.size ? 'uncommitted' : success ? 'credited' : 'missed'
    days.push({ date, outcome, reasons })
  }
  const credited = days.filter((d) => d.outcome === 'credited').length
  const eligible = credited + days.filter((d) => d.outcome === 'missed').length
  return {
    ownerId,
    days,
    credited,
    eligible,
    percent: eligible ? Math.round((100 * credited) / eligible) : null,
  }
}

/** Select existing open slots for bulk edits without rewriting exceptional slots. */
export function seriesEditScope(
  anchor: Occurrence,
  scope: SeriesScope,
  rows: readonly Occurrence[],
): Occurrence[] {
  check(anchor.status === 'open' && !anchor.deletedAt, 'Closed anchor')
  if (scope === 'one') return [anchor]
  const start = anchor.originalDate
  check(start && (scope === 'series' || scope === 'fromHere'), 'Invalid series anchor')
  return rows.filter((o) => {
    check(o.ownerId === anchor.ownerId && o.entryId === anchor.entryId, 'Mixed series')
    return (
      !o.deletedAt &&
      !o.exception &&
      o.status === 'open' &&
      o.originalDate !== null &&
      (scope === 'series' || o.originalDate >= start)
    )
  })
}
export function occurrenceSnapshot(o: OccurrenceSnapshot): OccurrenceSnapshot {
  const { entryId, originalDate, timing, exception, override, protectedOverrideAt } = o
  const plan = { entryId, originalDate, ...planDates(timing), exception, override, protectedOverrideAt }
  if (o.status === 'completed')
    return { ...plan, status: 'completed', completedAt: o.completedAt, mergedIntoId: null }
  if (o.status === 'merged')
    return { ...plan, status: 'merged', mergedIntoId: o.mergedIntoId, completedAt: null }
  return { ...plan, status: o.status, completedAt: null, mergedIntoId: null }
}
export function undoOccurrence(current: Occurrence, h: EntryHistory): Occurrence {
  check(
    h.before &&
      h.ownerId === current.ownerId &&
      !h.deletedAt &&
      !current.deletedAt &&
      h.occurrenceId === current.id &&
      h.occurrenceRevision === current.revision &&
      h.entryId === current.entryId &&
      h.before.entryId === current.entryId &&
      h.before.originalDate === current.originalDate,
    'Cannot undo this version',
  )
  return { ...current, ...occurrenceSnapshot(h.before) }
}
/** Current elapsed focus time. Schedule durations and task checkboxes do not contribute. */
export function focusElapsedMs(session: FocusSession, now: Instant): number {
  const stop = timestamp(now)
  const parts = session.intervals
  check(
    (session.durationMinutes === 25 || session.durationMinutes === 50) &&
      parts[0]?.start === session.startedAt,
    'Invalid focus start',
  )
  check(
    (session.state === 'finished' || session.state === 'cancelled') === (session.endedAt !== null),
    'Invalid focus end',
  )
  const cap = session.endedAt === null ? stop : timestamp(session.endedAt)
  check(cap <= stop, 'Future end')
  let previousEnd = 0
  let sum = 0
  for (const [i, part] of parts.entries()) {
    check(
      (part.end === null) === (i === parts.length - 1 && session.state === 'running'),
      'Unexpected open interval',
    )
    const start = timestamp(part.start)
    const end = part.end === null ? stop : timestamp(part.end)
    check(previousEnd <= start && start <= end && end <= cap, 'Invalid focus intervals')
    previousEnd = end
    sum += end - start
  }
  return Math.min(sum, session.durationMinutes * 60_000)
}
