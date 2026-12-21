import { dayNumber, mondayWeekday, plannerDate, occupiedMinutes } from '@/contract/calendar'
import { replayGoal } from '@/contract/goal'
import { weeks, endDate } from '@/features/goal/targets'
import { activeProtection, dayEntries, draftTiming, fields, suggestTime } from '@/features/today/calendar'
import { money, deviceTimeZone } from '@/ui/format'
import type { Session } from '@/session/model'
import type {
  DateKey,
  MonthKey,
  ProposedChange,
  ActionSuggestion,
  ProposalEnvelope,
  Occurrence,
} from '@/types/planner'
import { parseCents } from '../budget/selectors'

export const change = (key: string, reason: string, action: ActionSuggestion): ProposedChange => ({
  key,
  reason,
  action,
  dependsOn: [],
})
export function target(s: Session, month = s.date.slice(0, 7) as MonthKey) {
  const t = s.data.monthlyTargets.find((t) => t.month === month && !t.deletedAt && t.ownerId === s.ownerId)
  if (!t) throw Error('Choose a month in 2027.')
  return t
}
export function gaps(s: Session) {
  const t = target(s)
  const date = endDate(t.month) < s.today ? endDate(t.month) : s.today
  const actual = replayGoal(s.data.goalResults, s.ownerId, date)
  return {
    mrr: Math.max(0, t.mrrCents - actual.mrrCents),
    clients: Math.max(0, t.clients - actual.activeClients),
    actual,
    t,
  }
}
export function dailyMinutes(s: Session, day: DateKey) {
  return occupiedMinutes(
    day,
    dayEntries(s, day)
      .filter((o) => fields(s, o).busy)
      .map((o) => o.timing),
  )
}
export function auditCount(s: Session, day: DateKey) {
  return dayEntries(s, day).filter((o) => fields(s, o).action === 'audit').length
}
export function openings(s: Session) {
  const result: { date: DateKey; minute: number; minutes: number }[] = []
  const month = target(s).month
  for (let i = dayNumber((month + '-01') as DateKey); i <= dayNumber(endDate(month)); i++) {
    const date = plannerDate(i)
    const minute = suggestTime(s, date)
    if (
      minute === null ||
      activeProtection(s, date) ||
      s.capacity === 0 ||
      (s.capacity !== null && auditCount(s, date) >= s.capacity)
    )
      continue
    result.push({ date, minute, minutes: dailyMinutes(s, date) })
  }
  return result
}
export function unavailable(s: Session) {
  if (s.capacity === 0)
    return 'Daily capacity is zero. Change your limit in Goal or schedule a task manually.'
  if (s.phase === 'review' || endDate(target(s).month) < s.today)
    return 'This month has closed. Choose a future month.'
  return 'No free 25-minute weekday blocks fit after 17:00. Check your capacity and existing work, choose another month or schedule manually. Protected dates stay clear.'
}
export function generate(
  s: Session,
  theme = target(s).theme,
  priority = target(s).priority,
): ProposalEnvelope {
  const { mrr, clients, t } = gaps(s)
  const options = openings(s)
  const changes: ProposedChange[] = []
  if (theme.trim() !== t.theme || priority.trim() !== t.priority) {
    if (!theme.trim() || !priority.trim())
      throw Error(
        'To change the brief, enter both theme and priority. Leave the originals for schedule suggestions only.',
      )
    changes.push(
      change('brief', 'Save the edited month brief. Targets and checkpoints stay unchanged.', {
        kind: 'month',
        month: t.month,
        theme: theme.trim(),
        priority: priority.trim(),
        checkpoints: t.checkpoints,
      }),
    )
  }
  for (const [i, week] of weeks(t.month).entries()) {
    const cp = t.checkpoints.find((c) => week.start <= c.date && c.date <= week.end)
    const days = options.filter((o) => o.date >= week.start && o.date <= week.end)
    const planned = s.data.occurrences.filter(
      (o) =>
        !o.deletedAt &&
        o.startDate &&
        o.startDate >= week.start &&
        o.startDate <= week.end &&
        (o.status === 'open' || o.status === 'completed') &&
        fields(s, o).action === 'audit',
    ).length
    const quota = cp?.plannedAudits
    const count = quota == null ? 1 : Math.min(quota - planned, days.length)
    for (let n = 0; n < count; n++) {
      const { date, minute } = days[n] ?? {}
      if (!date) continue
      const followUp = quota == null && !clients && mrr > 0
      const intent = followUp
        ? 'Pitch an expansion'
        : !clients && !mrr && quota == null
          ? 'Review client retention'
          : 'Audit a prospect'
      const focus = cp?.label || priority.trim() || theme.trim()
      const title = (intent + (focus ? ' · ' + focus : '')).slice(0, 140)
      if (dayEntries(s, date).some((o) => fields(s, o).title === title)) continue
      const reason = [
        theme.trim(),
        cp?.label,
        quota != null ? `${planned} of ${quota} weekly audits scheduled` : priority.trim(),
        `Gap of ${money(mrr)} and ${clients} ${clients === 1 ? 'client' : 'clients'}`,
      ]
        .filter(Boolean)
        .join(' · ')
        .slice(0, 500)
      changes.push(
        change(`w${i + 1}-${n + 1}`, reason, {
          kind: 'entry',
          title,
          action: followUp ? 'pitch' : !clients && !mrr && quota == null ? 'other' : 'audit',
          timing: draftTiming(date, minute, 25),
          pillar: 'lais',
          repeat: null,
        }),
      )
    }
  }
  if (!changes.some((c) => c.action.kind === 'entry'))
    throw Error(
      options.length
        ? 'No additional blocks are due for the remaining checkpoints. Edit the checkpoint plan in Goal or schedule manually.'
        : unavailable(s),
    )
  return { version: 1, changes }
}

/** Whitelist only derived planning data. No free-form fields or bank objects cross this boundary. */
export function prompt(s: Session) {
  const { mrr, clients, t } = gaps(s)
  const days = openings(s)
  const first = days[0]
  return JSON.stringify(
    {
      task: 'Return only JSON matching the reply shape. Suggest one 25-minute LAIS prospect audit per available week. Never invent a slot, approval or result. Use distinct alphanumeric keys. Up to 100 changes and 64 KiB. If no slots fit, explain why instead.',
      month: t.month,
      reference: s.date,
      timezone: deviceTimeZone(),
      remainingMRRCents: mrr,
      remainingClients: clients,
      dailyAuditLimit: s.capacity,
      weeklyCheckpoints: t.checkpoints.map((c) => ({ date: c.date, plannedAudits: c.plannedAudits })),
      available: days.map((d) => ({ date: d.date, startMinute: d.minute, occupiedMinutes: d.minutes })),
      reply: {
        version: 1,
        changes: [
          change('a1', 'Why this slot fits', {
            kind: 'entry',
            title: 'Audit an enquiry flow',
            action: 'audit',
            timing: first ? draftTiming(first.date, first.minute, 25) : { kind: 'undated' },
            pillar: 'lais',
            repeat: null,
          }),
        ],
      },
    },
    null,
    2,
  )
}
export function candidates(s: Session, needle = '') {
  const terms = needle
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length > 2)
  const open = s.data.occurrences.filter(
    (o) => o.status === 'open' && !o.deletedAt && o.ownerId === s.ownerId && o.startDate,
  )
  const rank = (o: Occurrence) => Math.abs(dayNumber(o.startDate!) - dayNumber(s.date))
  const exact = open.filter((o) => fields(s, o).title.toLowerCase() === needle.trim().toLowerCase())
  if (exact.length) return exact.sort((a, b) => rank(a) - rank(b))
  return open
    .filter((o) => !terms.length || terms.some((w) => fields(s, o).title.toLowerCase().includes(w)))
    .sort((a, b) => rank(a) - rank(b))
}
export const sample = 'Log R650 Checkers groceries and move dental clinic pitch to Thu 5pm'
const weekdays = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
function parseWhen(ds: string, ts: string, reference: DateKey) {
  let date = reference
  const day = ds.toLowerCase()
  if (day.startsWith('2027-')) {
    date = day as DateKey
    dayNumber(date)
  } else if (day === 'tomorrow') date = plannerDate(dayNumber(reference) + 1)
  else if (day !== 'today') {
    if (
      !/^(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)$/.test(
        day,
      )
    )
      throw Error('Use a weekday, tomorrow or a date in 2027.')
    const offset = weekdays.indexOf(day.slice(0, 3))

    date = plannerDate(dayNumber(reference) + ((offset + 8 - mondayWeekday(reference)) % 7))
  }
  const m = ts
    .toLowerCase()
    .replaceAll(' ', '')
    .match(/^(\d{1,2})(?::([0-5]\d))?(am|pm)?$/)
  if (!m || Number(m[1]) > 23 || (m[3] && (Number(m[1]) === 0 || Number(m[1]) > 12)))
    throw Error('Use a time like 5pm or 17:00.')
  const hr = Number(m[1])
  return { date, minute: (m[3] ? (hr % 12) + (m[3] === 'pm' ? 12 : 0) : hr) * 60 + Number(m[2] || 0) }
}
export function interpret(s: Session, text: string): ProposalEnvelope {
  const categories = s.data.budgetCategories.filter((c) => !c.deletedAt && !c.archived)
  const find = (value: string) =>
    categories.find((c) => c.label.toLowerCase() === value.toLowerCase().trim())?.id ?? 'choose'
  const changes = text
    .trim()
    .split(/\s+and\s+(?=move |log |add |transfer |reallocate )/i)
    .map((part, index) => {
      const key = 'c' + index
      const expense = part.match(/^(?:log|spent|spend)\s+R?\s*([\d,.]+(?:\s+[\d,.]+)*)\s+(?:at\s+)?(.+)$/i)
      if (expense) {
        const tail = expense[2].trim(),
          cat = categories
            .slice()
            .sort((a, b) => b.label.length - a.label.length)
            .find((c) => (' ' + tail.toLowerCase()).endsWith(' ' + c.label.toLowerCase()))
        return change(key, 'Post one household expense on the selected day.', {
          kind: 'expense',
          date: s.date,
          categoryId: cat?.id ?? 'choose',
          merchant: (cat ? tail.slice(0, -cat.label.length) : tail).trim() || null,
          amountCents: parseCents(expense[1]),
        })
      }
      const transfer = part.match(
        /^(?:transfer|reallocate|move)\s+R\s*([\d,.]+(?:\s+[\d,.]+)*)\s+from (.+?) to (.+)$/i,
      )
      if (transfer)
        return change(key, 'Adjust this month’s plan. No cash moves.', {
          kind: 'transferPlan',
          month: target(s).month,
          amountCents: parseCents(transfer[1]),
          fromCategoryId: find(transfer[2]),
          toCategoryId: find(transfer[3]),
        })
      const task = part.match(
        /^(move|add|schedule) (.+?) (?:to |on )?(\S+) (?:at )?(\d{1,2}(?::\d\d)?\s*(?:am|pm)?)$/i,
      )
      if (task) {
        const { date, minute } = parseWhen(task[3], task[4], s.date)
        if (task[1].toLowerCase() === 'move') {
          const matches = candidates(s, task[2])
          return change(key, `Match “${task[2]}”. Move this occurrence only.`, {
            kind: 'move',
            occurrenceId: matches.length === 1 ? matches[0].id : 'choose',
            toDate: date,
            startMinute: minute,
          })
        }
        return change(key, 'One 25-minute work block.', {
          kind: 'entry',
          title: task[2],
          pillar: 'lais',
          action: /audit/i.test(task[2]) ? 'audit' : 'other',
          timing: draftTiming(date, minute, 25),
          repeat: null,
        })
      }
      throw Error(
        'Try “Add audit tomorrow 5pm”, “Move audit to Thu 5pm” or “Log R650 Checkers groceries”. For other entries, use Quick capture.',
      )
    })
  return { version: 1, changes }
}
