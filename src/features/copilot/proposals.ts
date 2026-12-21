import matches from '@/generated/proposal.js'
import { approvedSubset, parseProposal } from '@/contract/review'
import { dayNumber, moveOccurrence, mondayWeekday, plannerDate } from '@/contract/calendar'
import { identity, row, type Session, type Records } from '@/session/model'
import { activeProtection, fields, saveEntry, undoCalendar } from '@/features/today/calendar'
import { reviseTarget, getPlan, endDate } from '@/features/goal/targets'
import { reallocate, saveBudget, undoBudget } from '../budget/commands'
import { byMonth, summary, weekly, weeklyRows, monthlyRows } from '../budget/selectors'
import { money, clock, fullDate, localTime, timeZoneLabel } from '@/ui/format'
import type {
  ActionSuggestion,
  ApprovedCommand,
  ContentStore,
  DateKey,
  EntryTiming,
  LocalRead,
  ProposalEnvelope,
  RecordRef,
  ReviewDraft,
  Row,
} from '@/types/planner'
import { dailyMinutes, auditCount, target } from './planning'

function check(ok: unknown, msg: string): asserts ok {
  if (!ok) throw Error(msg)
}
export function message(e: unknown) {
  if (e instanceof SyntaxError) return 'Check the JSON quotes and brackets. Paste only the reply object.'
  if (e instanceof Error && e.message === 'Invalid proposal shape')
    return 'Invalid proposal shape. Use version 1, 1–100 changes and only the fields in the example. Approval fields are forbidden.'
  // Only the dedicated calendar editor can override an overlap.
  if (e instanceof Error && e.message.startsWith('Overlaps '))
    return e.message.replace('Choose another time or confirm the overlap.', 'Choose another time and review again.')
  return e instanceof Error ? e.message : 'Could not review these changes.'
}
export function parse(raw: string) {
  const proposal = parseProposal(raw, matches)
  for (const { action: a } of proposal.changes) {
    if (a.kind === 'entry' && a.timing.kind === 'timed') dayNumber(a.timing.endDate)
    if (a.kind === 'month' || a.kind === 'transferPlan') dayNumber((a.month + '-01') as DateKey)
  }
  return proposal
}
export interface Pending extends ReviewDraft {
  revision: number
  operationId: string
  today: DateKey
  phase: Session['phase']
}
function read(s: Session, a: ActionSuggestion) {
  const refs: LocalRead[] = []
  function include(store: keyof Records, ...rows: (Row | undefined)[]) {
    for (const r of rows)
      if (r) refs.push({ ref: { store: store as ContentStore, id: r.id }, expectedRevision: r.revision })
  }
  if (a.kind === 'move') {
    const o = s.data.occurrences.find((o) => o.id === a.occurrenceId)
    include('occurrences', o)
    include(
      'entries',
      s.data.entries.find((e) => e.id === o?.entryId),
    )
  }
  if (a.kind === 'expense' || a.kind === 'transferPlan') {
    const ids = a.kind === 'expense' ? [a.categoryId] : [a.fromCategoryId, a.toCategoryId]
    const month = a.kind === 'expense' ? a.date.slice(0, 7) : a.month
    include('budgetCategories', ...s.data.budgetCategories.filter((c) => ids.includes(c.id)))
    include(
      'allocations',
      ...s.data.allocations.filter((c) => ids.includes(c.categoryId) && c.month === month),
    )
  }
  if (a.kind === 'month') include('monthlyTargets', target(s, a.month))
  if (a.kind === 'review')
    include(
      'reviews',
      s.data.reviews.find((r) => r.period === a.period && r.startDate === a.startDate),
    )
  return refs
}
export function preparePilot(
  s: Session,
  proposal: ProposalEnvelope,
  source: Pending['source'] = 'local',
  operationId = identity(),
): Pending {
  const checked = parse(JSON.stringify(proposal))
  return {
    proposal: checked,
    source,
    operationId,
    ownerId: s.ownerId,
    referenceDate: s.date,
    revision: s.revision,
    today: s.today,
    phase: s.phase,
    unresolved: checked.changes
      .filter(
        ({ action: a }) =>
          a.kind === 'result' ||
          (a.kind === 'move' && a.occurrenceId === 'choose') ||
          (a.kind === 'expense' && a.categoryId === 'choose'),
      )
      .map((c) => c.key),
    readSet: checked.changes.map((c) => ({ key: c.key, records: read(s, c.action) })),
  }
}
const digest = (p: Pending, keys: string[]) => JSON.stringify([p, keys])
export function approve(p: Pending, keys: string[], s: Session): ApprovedCommand {
  return {
    operationId: p.operationId,
    ownerId: s.ownerId,
    selectedKeys: [...keys],
    approvedAt: s.now,
    reviewedDigest: digest(p, keys),
    approvalChecks: [],
  }
}
export function fresh(s: Session, p: Pending) {
  return (
    s.ownerId === p.ownerId &&
    s.revision === p.revision &&
    p.referenceDate === s.date &&
    p.today === s.today &&
    p.phase === s.phase
  )
}
export function duration(t: EntryTiming) {
  if (t.kind !== 'timed') return 0
  return (dayNumber(t.endDate) - dayNumber(t.startDate)) * 1440 + t.endMinute - t.startMinute
}
export function when(t: EntryTiming) {
  if (t.kind === 'undated') return 'No date'
  return (
    fullDate(t.startDate) +
    (t.endDate === t.startDate ? '' : ' – ' + fullDate(t.endDate)) +
    (t.kind === 'timed' ? ` · ${clock(t.startMinute)} ${timeZoneLabel()} · ${duration(t)} min` : ' · all day')
  )
}
export function occurrence(s: Session, id: string) {
  return s.data.occurrences.find(
    (o) => o.id === id && !o.deletedAt && o.status === 'open' && o.ownerId === s.ownerId,
  )
}
function book(s: Session, a: Extract<ActionSuggestion, { kind: 'move' | 'entry' }>) {
  const old = a.kind === 'move' ? occurrence(s, a.occurrenceId) : undefined
  if (a.kind === 'move') check(old, 'Which occurrence should move? Choose one below.')
  check(!old || old.lastOpId !== s.opId, 'This occurrence already has a change in the group.')
  const t =
    a.kind === 'entry'
      ? a.timing
      : moveOccurrence(old!, {
          entryId: old!.entryId,
          occurrenceId: a.occurrenceId,
          expectedRevision: old!.revision,
          toDate: a.toDate,
          startMinute: a.startMinute,
        }).timing
  check(t.kind !== 'undated', 'Choose a dated block using Quick capture.')
  check(!old || when(t) !== when(old.timing), 'The original slot is unchanged.')
  const item =
    a.kind === 'entry'
      ? {
          title: a.title,
          pillar: a.pillar,
          action: a.action,
          busy: true,
          notes: '',
          heavy: false,
          kind: 'task' as const,
        }
      : fields(s, old!)
  const before = dailyMinutes(s, t.startDate)
  const offset = s.data.entryHistory.length
  saveEntry(s, { ...item, timing: t, scope: 'one', repeat: a.kind === 'entry' ? a.repeat : null }, old)
  const updated = s.data.entryHistory.slice(offset)
  const details = updated.map((h) => {
    const o = occurrence(s, h.occurrenceId)
    check(o && o.timing.kind !== 'undated', 'An occurrence could not be scheduled.')
    const slot = o.timing
    check(slot.startDate >= s.today, 'Choose a future slot.')
    if (slot.kind === 'timed' && slot.startDate === s.today && s.phase === 'active')
      check(clock(slot.startMinute) >= localTime(s.now), 'This start time has passed. Choose a later slot.')
    if (item.pillar === 'lais') {
      check(
        slot.kind === 'timed' && slot.startMinute >= 1020 && slot.endDate === slot.startDate,
        'Keep GP Tyres hours clear. Choose a same-day block after 17:00.',
      )
      check(!activeProtection(s, slot.startDate), 'Protected day. Choose another date.')
      if (item.action === 'audit' && s.capacity !== null)
        check(
          auditCount(s, slot.startDate) <= s.capacity,
          'Daily audit capacity reached. Choose another date.',
        )
    }
    return when(slot) + ' · ' + dailyMinutes(s, slot.startDate) + ' min busy'
  })
  return {
    title: item.title,
    before: (old ? when(old.timing) : 'New entry') + ' · ' + before + ' min on destination day',
    after: details.join('\n'),
  }
}
type Impact = { title: string; before: string; after: string }
function applyOne(s: Session, a: ActionSuggestion): Impact {
  switch (a.kind) {
    case 'result':
      throw Error('Open Log result to confirm a signed agreement and first payment separately.')
    case 'entry':
    case 'move':
      return book(s, a)
    case 'expense': {
      check(s.phase !== 'preview' && a.date <= s.today, 'Log this expense once it has happened.')
      const c = s.data.budgetCategories.find((c) => c.id === a.categoryId && !c.archived && !c.deletedAt)
      check(c, 'Which category should be charged?')
      const balance = () => {
        const portion = weeklyRows(s, a.date).find((r) => r.category.id === c?.id)
        const funds = weekly(s, a.date)
        const cash = summary(s, byMonth(a.date)).cash
        const category = portion ?? monthlyRows(s, byMonth(a.date)).find((r) => r.category.id === c?.id)
        return [
          c?.label +
            ' ' +
            (category
              ? money(category.left) + (category.planned === 0 ? ' (unbudgeted)' : '')
              : 'unbudgeted'),
          funds ? 'Week ' + money(funds.left) : 'No weekly plan',
          ...(cash === null ? [] : ['Cash ' + money(cash)]),
        ].join(' · ')
      }
      const before = balance()
      saveBudget(s, 'expenses', {
        date: a.date,
        merchant: a.merchant,
        amountCents: a.amountCents,
        categoryId: a.categoryId,
        billId: null,
        note: null,
      })
      return { title: (a.merchant || c.label) + ' · ' + money(a.amountCents), before, after: balance() }
    }
    case 'transferPlan': {
      const rows = monthlyRows(s, a.month)
      const from = rows.find((r) => r.category.id === a.fromCategoryId)
      const to = rows.find((r) => r.category.id === a.toCategoryId)
      check(from?.allocation && to?.allocation, 'Choose two existing allocations in this month.')
      check(
        from.allocation.lastOpId !== s.opId && to.allocation.lastOpId !== s.opId,
        'Select only one change per allocation.',
      )
      const balance = () => {
        const cats = monthlyRows(s, a.month).filter((r) =>
          [a.fromCategoryId, a.toCategoryId].includes(r.category.id),
        )
        const plan = summary(s, a.month)
        return cats
          .map((r) => {
            const due = plan.outstanding
              .filter((b) => b.categoryId === r.category.id)
              .reduce((n, b) => n + b.amountCents, 0)
            return (
              r.category.label + ' ' + money(r.planned) + ' · ' + money(r.left - due) + ' after open bills'
            )
          })
          .concat('Bills outstanding ' + money(plan.unpaid))
          .join('\n')
      }
      const before = balance()
      reallocate(s, from.allocation.id, to.allocation.id, a.amountCents)
      return { title: 'Reallocate ' + money(a.amountCents) + ' · ' + a.month, before, after: balance() }
    }
    case 'month': {
      const t = target(s, a.month)
      check(t.lastOpId !== s.opId, 'One brief per month.')
      const before = getPlan(t)
      const describe = (v: typeof before) =>
        [
          v.theme || 'No theme',
          v.priority || 'No priority',
          ...v.checkpoints.map((c) =>
            [
              c.date,
              c.label,
              c.plannedAudits === null ? 'No audit target' : c.plannedAudits + ' audits',
              c.expected ? money(c.expected.mrrCents) + ' / ' + c.expected.clients + ' clients' : '',
            ]
              .filter(Boolean)
              .join(' · '),
          ),
        ].join('\n')
      reviseTarget(
        s,
        t,
        { ...before, theme: a.theme, priority: a.priority, checkpoints: a.checkpoints },
        'manual',
        'Approved month brief from Co-Pilot',
      )
      return { title: 'Month brief · ' + a.month, before: describe(before), after: describe(t) }
    }
    case 'review': {
      const start = a.startDate
      const month = byMonth(start)
      check(
        a.period === 'week' ? start === '2027-01-01' || mondayWeekday(start) === 1 : start.endsWith('-01'),
        'Use the first date of a month or a Monday-start week.',
      )
      const prior = s.data.reviews.find((r) => r.period === a.period && r.startDate === start && !r.deletedAt)
      check(
        !prior?.approved && !prior?.draft,
        'A review exists. Open Review to edit it without replacing your work.',
      )
      const end =
        a.period === 'month'
          ? endDate(month)
          : plannerDate(Math.min(364, dayNumber(start) + 7 - mondayWeekday(start)))
      check(start <= s.today, 'This review period has not started.')
      check(a.summary.length <= 800, 'Keep the draft wins within 800 characters.')
      if (prior)
        Object.assign(prior, {
          revision: prior.revision + 1,
          lastOpId: s.opId,
          draft: { wins: a.summary },
          updatedAt: s.now,
        })
      else
        s.data.reviews.push({
          ...row(s),
          period: a.period,
          startDate: start,
          endDate: end,
          draft: { wins: a.summary },
          approved: null,
        })
      return { title: 'Draft ' + a.period + ' review · ' + start, before: 'No draft', after: a.summary }
    }
  }
}
export function impacts(s: Session, p: Pending, selected: string[]) {
  const working = structuredClone(s)
  working.opId = p.operationId
  let current = working
  return p.proposal.changes.map((change) => {
    const checked = selected.includes(change.key)
    try {
      const trial = structuredClone(current)
      const impact = applyOne(trial, change.action)
      const missing = change.dependsOn.filter((k) => !selected.includes(k))
      if (checked) current = trial
      return { change, impact, error: missing.length ? 'Also select ' + missing.join(', ') : '' }
    } catch (e) {
      return { change, impact: null, error: message(e) }
    }
  })
}
/** Validate the selected changes on a draft before one atomic commit. */
export function post(d: Session, p: Pending, a: ApprovedCommand, signal?: AbortSignal) {
  check(!signal?.aborted, 'This review was closed. Start a new preview.')
  check(
    fresh({ ...d, revision: d.revision - 1 }, p) &&
      p.operationId === a.operationId &&
      d.opId === a.operationId,
    'Context has changed. Refresh and review again.',
  )
  check(!d.data.approvals.some((r) => r.lastOpId === a.operationId), 'This operation is already recorded.')
  check(a.selectedKeys.length, 'Choose at least one change.')
  const current = preparePilot(d, p.proposal, p.source, p.operationId)
  check(
    JSON.stringify(current.readSet) === JSON.stringify(p.readSet),
    'A record changed. Refresh and review again.',
  )
  const selected = approvedSubset(p, a, digest(p, a.selectedKeys), d.today)
  for (const { action } of selected) applyOne(d, action)
  const changes: RecordRef[] = []
  for (const [store, records] of Object.entries(d.data)) {
    for (const r of records as Row[])
      if (r.lastOpId === d.opId) changes.push({ store: store as ContentStore, id: r.id })
  }
  d.data.approvals.push({
    ...row(d),
    source: p.source,
    selectedKeys: [...a.selectedKeys],
    approvedAt: d.now,
    reviewedDigest: a.reviewedDigest,
    changes,
  })
}
export function undoPilot(d: Session, opId: string) {
  for (const r of d.data.reviews.filter((r) => r.lastOpId === opId)) {
    check(!r.approved, 'The review has been approved.')
    Object.assign(r, { revision: r.revision + 1, lastOpId: d.opId, draft: null, updatedAt: d.now })
  }
  if (d.data.entryHistory.some((h) => h.lastOpId === opId)) undoCalendar(d, opId)
  if (d.finance.history.some((h) => h.opId === opId)) undoBudget(d, opId)
  for (const r of d.data.targetRevisions.filter((h) => h.lastOpId === opId)) {
    const t = target(d, r.month)
    check(t.lastOpId === opId && r.before, 'The month brief has changed.')
    reviseTarget(d, t, r.before, 'restore', 'Undo approved month brief')
  }
}
