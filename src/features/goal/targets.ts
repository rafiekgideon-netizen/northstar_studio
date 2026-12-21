import { dayNumber, mondayWeekday, plannerDate } from '@/contract/calendar'
import { estimatePace, replayGoal, resolveGoalEvents, seedTargets } from '@/contract/goal'
import { row, type Session } from '@/session/model'
import type {
  DateKey,
  MonthKey,
  MonthlyTarget,
  TargetLevels,
  TargetPlan,
  TargetRevision,
} from '@/types/planner'
import { availableSlots, fields } from '../today/calendar'
import { localDate } from '@/ui/format'

const dec: MonthKey = '2027-12'
export const endDate = (month: MonthKey) =>
  new Date(Date.UTC(2027, Number(month.slice(-2)), 0)).toISOString().slice(0, 10) as DateKey
export const sastDate = (instant: string) => localDate(instant) as DateKey
const fixed = (target: MonthlyTarget) => target.month < '2027-04' || target.month === dec || target.locked

/** Return the matching monthly target for a YYYY-MM or YYYY-MM-DD key, clamping outside the target year. */
export function targetForMonth(targets: readonly MonthlyTarget[], dateOrMonth: string): MonthlyTarget {
  check(targets.length > 0, 'At least one monthly target is required.')
  const month = dateOrMonth.slice(0, 7)
  const exact = targets.find((t) => t.month === month)
  if (exact) return exact
  return month < targets[0]!.month ? targets[0]! : targets[targets.length - 1]!
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

export function weeks(month: MonthKey) {
  const stop = dayNumber(endDate(month))
  const periods: Array<{ start: DateKey; end: DateKey }> = []
  let start = dayNumber(`${month}-01` as DateKey)
  while (start <= stop) {
    const d = plannerDate(start)
    const until = Math.min(stop, start + 7 - mondayWeekday(d))
    periods.push({ start: d, end: plannerDate(until) })
    start = until + 1
  }
  return periods
}

export function getPlan(t: TargetPlan): TargetPlan {
  const { mrrCents, clients, theme, priority, checkpoints, locked } = t
  return { mrrCents, clients, theme, priority, checkpoints: structuredClone(checkpoints), locked }
}

function checkLevels(target: TargetLevels, required = false) {
  const min = required ? 1 : 0
  check(
    [target.mrrCents, target.clients].every((v) => Number.isSafeInteger(v) && v >= min),
    required
      ? 'Both year-end targets must be positive.'
      : 'Enter a valid amount and a whole number of clients.',
  )
}

function checkPlan(month: MonthKey, target: TargetPlan) {
  checkLevels(target, month === dec)
  check(
    typeof target.locked === 'boolean' && ((month >= '2027-04' && month !== dec) || target.locked),
    'The opening quarter and December are fixed for forecasting.',
  )
  check(
    typeof target.theme === 'string' && typeof target.priority === 'string',
    'Check the theme and priority.',
  )
  const dates = weeks(month)
  const seen = new Set<number>()
  const ids = new Set<string>()
  for (const cp of target.checkpoints) {
    dayNumber(cp.date)
    const pos = dates.findIndex((w) => w.start <= cp.date && cp.date <= w.end)
    check(pos >= 0 && !seen.has(pos), 'Use one checkpoint per week in this month.')
    check(cp.id && !ids.has(cp.id) && cp.label.trim(), 'Each checkpoint needs a unique ID and a label.')
    check(
      cp.plannedAudits === null || (Number.isSafeInteger(cp.plannedAudits) && cp.plannedAudits >= 0),
      'Planned audits must be a whole number or blank.',
    )
    if (cp.expected !== null) checkLevels(cp.expected)
    seen.add(pos)
    ids.add(cp.id)
  }
}

const equal = (a: TargetPlan, b: TargetPlan) => JSON.stringify(getPlan(a)) === JSON.stringify(getPlan(b))

export function validateTargets(s: Session) {
  const baseline = seedTargets(s.ownerId, s.now, s.opId)
  const { monthlyTargets: targets, targetRevisions: history } = s.data
  check(
    s.capacity === null || (Number.isSafeInteger(s.capacity) && s.capacity >= 0 && s.capacity <= 100),
    'Enter a daily limit from 0 to 100, or clear the field for unknown capacity.',
  )
  check(targets.length === 12, 'All twelve monthly targets are required.')
  let count = 0
  baseline.forEach((b, i) => {
    const target = targets[i]
    check(
      target &&
        target.ownerId === s.ownerId &&
        target.month === b.month &&
        target.id === b.id &&
        target.deletedAt === null,
      'Invalid monthly target.',
    )
    check(
      target.baseline.clients === b.clients && target.baseline.mrrCents === b.mrrCents,
      'The original target must be preserved.',
    )
    checkPlan(target.month, target)
    const edits = history.filter((h) => h.targetId === target.id)
    check(edits.length + 1 === target.revision, 'A target revision is missing.')
    for (const [index, edit] of edits.entries()) {
      check(
        edit.ownerId === s.ownerId &&
          edit.month === b.month &&
          edit.resultingRevision === index + 2 &&
          edit.reason.trim() &&
          edit.before &&
          edit.after &&
          edit.deletedAt === null &&
          edit.approvedAt === edit.createdAt,
        'Invalid monthly target revision.',
      )
      const next = edits[index + 1]?.before ?? target
      check(equal(edit.after, next), 'The target revision trail has diverged.')
      count++
    }
  })
  check(count === history.length, 'Orphaned target revision.')
}

export function reviseTarget(
  s: Session,
  original: MonthlyTarget,
  plan: TargetPlan,
  source: TargetRevision['source'],
  reason: string,
) {
  const t = s.data.monthlyTargets.find((x) => x.id === original.id)
  check(
    t && t.ownerId === s.ownerId && original.ownerId === s.ownerId && t.revision === original.revision,
    'The target has changed. Reopen the editor to review it.',
  )
  check(reason.trim(), 'Please describe the change.')
  checkPlan(t.month, plan)
  check(!equal(t, plan), 'The target is unchanged.')
  if (source === 'approvedReforecast') {
    check(
      !fixed(t) && endDate(t.month) >= s.today && s.phase !== 'review',
      'A fixed or closed month cannot be recalibrated.',
    )
    check(
      equal(t, { ...plan, clients: t.clients, mrrCents: t.mrrCents }),
      'A reforecast may only change MRR and client targets.',
    )
  }
  s.data.targetRevisions.push({
    ...row(s),
    targetId: t.id,
    month: t.month,
    resultingRevision: t.revision + 1,
    source,
    approvedAt: s.now,
    reason: reason.trim(),
    before: getPlan(t),
    after: getPlan(plan),
    deletedAt: null,
  })
  Object.assign(t, getPlan(plan), { revision: t.revision + 1, lastOpId: s.opId, updatedAt: s.now })
}

/** Reversal appends new history to the complete operation. It never deletes an approval. */
export function undoForecast(s: Session, opId: string) {
  const revisions = s.data.targetRevisions.filter(
    (r) => r.lastOpId === opId && r.source === 'approvedReforecast',
  )
  check(revisions.length, 'The forecast decision is missing.')
  const originals = revisions.map((r) => {
    const t = s.data.monthlyTargets.find((m) => m.id === r.targetId)
    check(
      t &&
        t.revision === r.resultingRevision &&
        r.before &&
        endDate(t.month) >= s.today &&
        s.phase !== 'review',
      'A month has closed or changed since approval. Review the revision history before restoring.',
    )
    return { t, before: r.before }
  })
  for (const { t, before } of originals)
    reviseTarget(s, t, before, 'restore', 'Reversed the approved forecast')
}

export function snapshots(s: Session) {
  return s.data.monthlyTargets.map((target) => {
    const end = endDate(target.month)
    const cutoff = end < s.today ? end : s.today
    const actual =
      s.phase === 'preview' || target.month > s.today.slice(0, 7)
        ? null
        : replayGoal(s.data.goalResults, s.ownerId, cutoff)
    return { target, actual, partial: actual !== null && end > cutoff }
  })
}

export type Openings = Map<DateKey, number>
export function openings(s: Session): Openings {
  const map: Openings = new Map()
  if (s.phase === 'review') return map
  for (let i = dayNumber(s.today); i < 365; i++) {
    const date = plannerDate(i)
    const slots = availableSlots(s, date)
    if (slots > 0) map.set(date, slots)
  }
  return map
}

type Proposal = { target: MonthlyTarget; plan: TargetPlan }
export function reforecast(s: Session, free = openings(s)) {
  const actual = replayGoal(s.data.goalResults, s.ownerId, s.today)
  const remaining = s.data.monthlyTargets.filter((t) => s.phase !== 'review' && endDate(t.month) >= s.today)
  const proposals: Proposal[] = []
  const impossible: MonthKey[] = []
  let start = 0
  let base = { mrrCents: actual.mrrCents, clients: actual.activeClients }
  const dates = [...free.keys()]
  remaining.forEach((goal, i) => {
    if (!fixed(goal)) return
    const months = remaining.slice(start, i + 1)
    const counts = months.map((t) => dates.filter((d) => d.startsWith(t.month)).length)
    const total = counts.reduce((a, b) => a + b, 0)
    const deltaR = Math.max(0, goal.mrrCents - base.mrrCents)
    const deltaN = Math.max(0, goal.clients - base.clients)
    if (!total && (deltaR || deltaN)) impossible.push(goal.month)
    let covered = 0
    for (const [index, target] of months.entries()) {
      if (fixed(target) || !total) continue
      covered += counts[index]!
      const weighted = (v: number) => Number((BigInt(v) * BigInt(covered)) / BigInt(total))
      const plan = {
        ...getPlan(target),
        mrrCents: base.mrrCents + weighted(deltaR),
        clients: base.clients + weighted(deltaN),
      }
      if (!equal(target, plan)) proposals.push({ target, plan })
    }
    base = { mrrCents: base.mrrCents + deltaR, clients: base.clients + deltaN }
    start = i + 1
  })
  return { proposals, impossible, date: s.today }
}

export function applyForecast(s: Session, proposed: ReturnType<typeof reforecast>) {
  const refreshed = reforecast(s)
  check(
    JSON.stringify(refreshed) === JSON.stringify(proposed),
    'The forecast inputs have changed. Refresh the review.',
  )
  check(!refreshed.impossible.length && refreshed.proposals.length, 'No viable adjustment.')
  for (const p of refreshed.proposals) {
    reviseTarget(s, p.target, p.plan, 'approvedReforecast', 'Weighted by remaining eligible workdays')
  }
}

export function pace(s: Session, free = openings(s), capacity = s.capacity) {
  const audits = s.data.occurrences.flatMap((o) =>
    !o.deletedAt && o.completedAt && o.status === 'completed' && fields(s, o).action === 'audit'
      ? [{ occurrenceId: o.id, ownerId: o.ownerId, completedOn: sastDate(o.completedAt) }]
      : [],
  )
  const daysAgo = (age: number) => new Date(Date.parse(s.today) - age * 86400000).toISOString().slice(0, 10)
  const from = daysAgo(119),
    to = daysAgo(30)
  const mature = new Map(
    audits
      .filter((a) => a.completedOn >= from && a.completedOn <= to)
      .map((a) => [a.occurrenceId, a.completedOn]),
  )
  const seen = new Set<string>()
  const linked = new Map<string, number>()
  let missing = 0,
    late = 0,
    ineligible = 0,
    duplicates = 0
  for (const e of resolveGoalEvents(s.data.goalResults, s.ownerId)) {
    if (e.kind !== 'activate' || e.date > s.today) continue
    if (seen.has(e.clientId)) {
      duplicates++
      continue
    }
    seen.add(e.clientId)
    const id = e.auditOccurrenceId
    if (!id) {
      missing++
      continue
    }
    if (linked.has(id)) {
      duplicates++
      continue
    }
    const d = mature.get(id)
    if (!d) {
      ineligible++
      continue
    }
    const age = dayNumber(e.date) - dayNumber(d)
    if (age < 0 || age > 30) {
      late++
      continue
    }
    linked.set(id, e.rateCents)
  }
  const rates = [...linked.values()].sort((a, b) => a - b)
  const middle = Math.floor(rates.length / 2)
  const median =
    rates.length === 0 ? null : rates[middle]! / 2 + rates[middle - (rates.length % 2 === 0 ? 1 : 0)]! / 2
  const annual = s.data.monthlyTargets[11]!
  const checkpoint = s.data.monthlyTargets.find((t) => fixed(t) && endDate(t.month) >= s.today) ?? annual
  const estimates = (checkpoint === annual ? [annual] : [checkpoint, annual]).map((target) => {
    const deadline = endDate(target.month)
    const days = [...free].filter(([d]) => d <= deadline).sort(([a], [b]) => a.localeCompare(b))
    const availableAuditSlots =
      capacity === null ? null : days.reduce((sum, [, count]) => sum + Math.min(capacity, count), 0)
    const result = estimatePace({
      ownerId: s.ownerId,
      cutoff: s.today,
      deadline,
      target,
      results: s.data.goalResults,
      completedAudits: audits,
      eligibleDates: days.map(([d]) => d),
      availableAuditSlots,
    })
    const amount = result.suggestedAudits
    const distribution =
      amount === null
        ? []
        : days.map(([date, count], i) => ({
            date,
            audits: Math.floor(amount / days.length) + Number(i < amount % days.length),
            slots: capacity === null ? count : Math.min(count, capacity),
          }))
    return {
      ...result,
      target,
      distribution,
      months: new Set(days.map(([d]) => d.slice(0, 7))).size,
      blocks: days.reduce((sum, [, n]) => sum + n, 0),
    }
  })
  return { estimates, from, to, median, missing, late, ineligible, duplicates }
}
