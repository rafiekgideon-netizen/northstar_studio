import type { Session } from '@/session/model'
import type { DateKey, DatedTiming, EntryFields, Occurrence, Pillar, MonthKey } from '@/types/planner'
import { dayNumber, plannerDate, mondayWeekday, occupiedMinutes, focusElapsedMs } from '@/contract/calendar'
import { replayGoal } from '@/contract/goal'
import { fields } from '@/features/today/calendar'
import { markers } from '@/features/budget/selectors'
import { prettyDate } from '@/ui/format'

export const order: Pillar[] = ['lais', 'trading', 'family', 'fitness', 'dayJob', 'budget']
export const dates = Array.from({ length: 365 }, (_, n) => plannerDate(n))
export const week = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
export const months = 'January February March April May June July August September October November December'
  .split(' ')
  .map((name, i) => {
    const key = ('2027-' + String(i + 1).padStart(2, '0')) as MonthKey
    const days = dates.filter((d) => d.startsWith(key))
    return { name, key, i, days, first: days[0], last: days.at(-1)!, offset: mondayWeekday(days[0]) - 1 }
  })
export type Period = (typeof months)[number]
export function monthOf(d: DateKey) {
  return months[Number(d.slice(5, 7)) - 1]
}
export function jump(d: DateKey, to: number) {
  const { days, last } = months[to]
  return days[Number(d.slice(-2)) - 1] ?? last
}
export const numeral = (date: DateKey) => Number(date.slice(-2))
export const fmtRange = (a: DateKey, b: DateKey) => prettyDate(a) + (a === b ? '' : ' – ' + prettyDate(b))
export function cutoff(s: Session, period: Period) {
  if (s.phase === 'preview' || s.today < period.first) return null
  return replayGoal(s.data.goalResults, s.ownerId, s.today < period.last ? s.today : period.last)
}
export type Filters = { only: Pillar | ''; hideRoutines: boolean }
export type Marker = ReturnType<typeof markers>[number]
export type Item = {
  id: string
  title: string
  pillar: Pillar
  start: DateKey
  end: DateKey
  minute: number
  done: boolean
} & ({ type: 'event'; o: Occurrence; f: EntryFields; routine: boolean } | { type: 'marker'; mark: Marker })
export function buildIndex(s: Session) {
  const templates = new Map(
    s.data.entries.filter((e) => e.ownerId === s.ownerId && !e.deletedAt).map((e) => [e.id, e]),
  )
  const work: Item[] = []
  let unscheduled = 0,
    done = 0
  const busy = new Map<DateKey, DatedTiming[]>()
  const byPillar = Object.fromEntries(order.map((k) => [k, 0])) as Record<Pillar, number>
  const byDay = new Map<DateKey, Partial<Record<Pillar, DatedTiming[]>>>()
  for (const o of s.data.occurrences) {
    if (o.ownerId !== s.ownerId || o.deletedAt || !['open', 'completed'].includes(o.status)) continue
    const base = templates.get(o.entryId)
    if (!base) continue
    if (o.status === 'completed') done++
    if (!o.startDate || !o.endDate || o.timing.kind === 'undated') {
      if (o.status === 'open') unscheduled++
      continue
    }
    const f = o.override ?? base
    const t = o.timing
    work.push({
      type: 'event',
      o,
      f,
      id: o.id,
      title: f.title,
      pillar: f.pillar,
      start: o.startDate,
      end: o.endDate,
      minute: t.kind === 'timed' ? t.startMinute : -1,
      done: o.status === 'completed',
      routine: f.kind === 'routine' || Boolean(base.repeat),
    })
    if (t.kind === 'allDay' && !f.busy) {
      if (!o.mergedIntoId && o.status === 'open' && f.kind === 'task') unscheduled++
      continue
    }
    const stop = dayNumber(o.endDate)
    for (let i = dayNumber(o.startDate); i <= stop; i++) {
      const day = dates[i]
      if (f.busy) {
        const list = busy.get(day) ?? []
        list.push(t)
        busy.set(day, list)
      }
      const plans: Partial<Record<Pillar, DatedTiming[]>> = byDay.get(day) ?? {}
      const per = (plans[f.pillar] ??= [])
      per.push(t)
      byDay.set(day, plans)
    }
  }
  const occupied = new Map([...busy].map(([day, items]) => [day, occupiedMinutes(day, items)]))
  let planned = 0
  const daily = new Map<DateKey, number>()
  for (const [day, parts] of byDay) {
    for (const k of order) if (parts[k]) byPillar[k] += occupiedMinutes(day, parts[k]!)
    const minutes = occupiedMinutes(day, Object.values(parts).flat())
    daily.set(day, minutes)
    planned += minutes
  }
  const facts = markers(s).map((mark): Item => ({
    type: 'marker',
    mark,
    id: mark.id,
    title: mark.label,
    pillar: 'budget',
    start: mark.date,
    end: mark.date,
    minute: mark.minute ?? -1,
    done: mark.settled,
  }))
  return {
    items: [...work, ...facts].sort(
      (a, b) => a.start.localeCompare(b.start) || a.minute - b.minute || a.id.localeCompare(b.id),
    ),
    done,
    unscheduled,
    occupied,
    daily,
    planned,
    byPillar,
    scheduled: work.length,
  }
}
export function visibleIndex(snapshot: ReturnType<typeof buildIndex>, filters: Filters) {
  const items = snapshot.items.filter(
    (t) =>
      (!filters.only || t.pillar === filters.only) &&
      !(filters.hideRoutines && t.type === 'event' && t.routine),
  )
  const days = new Map<DateKey, Item[]>()
  for (const t of items) {
    const stop = dayNumber(t.end)
    for (let i = dayNumber(t.start); i <= stop; i++) {
      const list = days.get(dates[i]) ?? []
      list.push(t)
      days.set(dates[i], list)
    }
  }
  // Continuing timed events start at midnight on this part of the span.
  for (const [d, list] of days) {
    const at = (t: Item) => (t.minute < 0 ? -1 : t.start < d ? 0 : t.minute)
    list.sort((a, b) => at(a) - at(b))
  }
  return { items, days }
}
export type VisibleIndex = ReturnType<typeof visibleIndex>
/** Stable first-fit interval partition. Touching the same civil day requires another row. */
export function lanes(items: Item[]) {
  const ends: DateKey[] = []
  const rows = items.map((item) => {
    let lane = ends.findIndex((end) => end < item.start)
    if (lane < 0) lane = ends.length
    ends[lane] = item.end
    return { item, lane }
  })
  return { height: Math.max(1, ends.length), rows }
}
export function focusMinutes(s: Session) {
  const start = Date.parse('2027-01-01T00:00:00+02:00'),
    end = Date.parse('2028-01-01T00:00:00+02:00')
  let ms = 0
  for (const session of s.data.focusSessions) {
    if (session.deletedAt || session.ownerId !== s.ownerId) continue
    let left = focusElapsedMs(session, s.now)
    for (const span of session.intervals) {
      const from = Date.parse(span.start),
        to = Math.min(Date.parse(span.end ?? s.now), from + left)
      ms += Math.max(0, Math.min(end, to) - Math.max(start, from))
      left -= to - from
    }
  }
  return Math.floor(ms / 60000)
}
export function shifted(t: DatedTiming, days: number, resize = false): DatedTiming {
  const start = dayNumber(t.startDate) + (resize ? 0 : days)
  const midnight = t.kind === 'timed' && t.endMinute === 0
  const end = dayNumber(t.endDate) + days - (midnight ? 1 : 0)
  const startDate = plannerDate(start),
    endDate = plannerDate(end)
  if (end < start) throw new Error('The end must follow the start.')
  if (t.kind === 'allDay') return { kind: 'allDay', startDate, endDate }
  const endMinute = midnight ? 1440 : t.endMinute
  if (end === start && endMinute <= t.startMinute) throw new Error('Keep a positive duration.')
  return { ...t, startDate, endDate, endMinute }
}
export function flagged(s: Session, o: Occurrence): EntryFields {
  const f = fields(s, o)
  if (f.kind !== 'task' || o.status !== 'open') throw new Error('Choose an open task.')
  if (!f.action) return { ...f, pillar: 'lais', action: 'other' }
  // Restore classification only, preserving text, time and later user edits.
  const base = s.data.entries.find((e) => e.id === o.entryId)!
  const prev = s.data.entryHistory.findLast(
    (h) =>
      h.occurrenceId === o.id && h.before && !(h.before.override ?? base).action && h.after.override?.action,
  )
  return { ...f, pillar: prev?.before?.override?.pillar ?? (prev ? base.pillar : 'lais'), action: null }
}
