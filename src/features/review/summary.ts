import { dayNumber, plannerDate, mondayWeekday } from '@/contract/calendar'
import type { Session } from '@/session/model'
import type { DateKey, ReviewPeriod } from '@/types/planner'
import {
  activeProtection,
  dayEntries,
  draftTiming,
  fields,
  saveEntry,
  setProtection,
  suggestTime,
} from '../today/calendar'
import { activeBudgetMonth, byMonth, markers, summary, monthlyRows, weeklyRows } from '../budget/selectors'
import { money, prettyDate } from '@/ui/format'

export type Period = { start: DateKey; end: DateKey; period: ReviewPeriod }
type Candidate = { date: DateKey; minute: number; title: string }
export type ReviewPlan = { recovery: DateKey | null; priority: Candidate[] }
export function periodFacts(s: Session, p: Period) {
  const days = Array.from({ length: dayNumber(p.end) - dayNumber(p.start) + 1 }, (_, i) =>
    plannerDate(dayNumber(p.start) + i),
  )
  const protectedDays = days.filter((day) => activeProtection(s, day))
  const from = Date.parse(p.start + 'T00:00:00+02:00'),
    to = Date.parse(p.end + 'T00:00:00+02:00') + 86400000
  const ms = s.data.focusSessions
    .filter((f) => !f.deletedAt)
    .flatMap((f) => f.intervals)
    .reduce(
      (n, interval) =>
        n +
        Math.max(
          0,
          Math.min(to, Date.parse(interval.end ?? s.now)) - Math.max(from, Date.parse(interval.start)),
        ),
      0,
    )
  const keys = [...new Set(days.map(activeBudgetMonth))]
  const budgets = keys.map((key) => summary(s, key))
  const bills = markers(s).filter((m) => m.date >= p.start && m.date <= p.end && m.kind === 'bill')
  const data = keys.flatMap((key) =>
    p.period === 'month'
      ? monthlyRows(s, key)
      : weeklyRows(
          s,
          days.find((d) => byMonth(d) === key) ?? days[0],
        ),
  )
  const deficits = data
    .filter((r) => r.left < 0)
    .map(
      (r) =>
        r.category.label +
        ' · ' +
        money(-r.left) +
        ' over' +
        (r.shareDelta === null ? '' : ' · ' + r.shareDelta.toFixed(1) + ' pp from planned share'),
    )
  const forecast = budgets.flatMap(({ forecast }) =>
    forecast.firstShortfall ? [forecast.firstShortfall] : [],
  )
  const planned = data.reduce((n, r) => n + r.planned, 0),
    spent = data.reduce((n, r) => n + r.spent, 0)
  return {
    protectedDays,
    focus: Math.floor(ms / 60000),
    bills,
    deficits,
    forecast,
    planned,
    spent,
    unknown: budgets.some((b) => b.cash === null),
    hasPlan: data.some((r) => r.allocation),
  }
}

export function openings(s: Session, next: Period) {
  const available: Omit<Candidate, 'title'>[] = []
  const rest: DateKey[] = []
  if (s.phase !== 'review')
    for (let n = dayNumber(next.start); n <= dayNumber(next.end); n++) {
      const date = plannerDate(n)
      if (date < s.today || activeProtection(s, date)) continue
      if (!dayEntries(s, date).some((o) => fields(s, o).busy || fields(s, o).action)) rest.push(date)
      if (mondayWeekday(date) > 5) continue
      const minute = suggestTime(s, date)
      if (minute !== null && minute <= 1200) available.push({ date, minute })
    }
  return { available, rest }
}

export function applyPlan(s: Session, p: Period, plan: ReviewPlan, ids: readonly string[], approve: boolean) {
  const { available, rest } = openings(s, p)
  if (
    ids.length + plan.priority.length > 3 ||
    new Set(plan.priority.map((a) => a.date)).size !== plan.priority.length
  )
    throw new Error('Choose up to three different priorities.')
  if (plan.recovery && !rest.includes(plan.recovery))
    throw new Error('That recovery day now has a commitment. Choose another date.')
  const selected = [...ids]
  for (const { date, title, minute } of plan.priority) {
    if (!title.trim() || title.length > 140) throw new Error('Name the priority or remove the empty slot.')
    if (date === plan.recovery || !available.some((a) => a.date === date && a.minute === minute))
      throw new Error('The opening on ' + prettyDate(date) + ' changed. Remove it and choose a free slot.')
    if (approve) {
      saveEntry(s, {
        title: title.trim(),
        pillar: 'lais',
        kind: 'task',
        notes: '',
        busy: true,
        heavy: false,
        action: 'other',
        timing: draftTiming(date, minute, 25),
        commit: true,
      })
      selected.push(s.data.occurrences.at(-1)!.id)
    }
  }
  if (approve && plan.recovery) setProtection(s, plan.recovery, ['recovery'], false)
  return selected
}
