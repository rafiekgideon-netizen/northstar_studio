import type { Session } from '@/session/model'
import { clock, deviceTimeZone, formatLocalTimeFromIso, localTime, money, timeZoneLabel } from '@/ui/format'
import { dayEntries, fields, outstanding, activeProtection } from '@/features/today/calendar'
import { summary, weekly, markers } from '@/features/budget/selectors'
import { gaps } from './planning'
import { dayNumber, plannerDate } from '@/contract/calendar'
import type { LiveCalendarEvent, LiveGmailMessage } from '@/lib/workspace'
import type { EntryFields, Pillar } from '@/types/planner'

export interface NodeBriefSummary {
  overdueSummary: string
  meetingsSummary: string
  inboxSummary?: string
  revenueSummary: string
  budgetSummary?: string
  nextSteps: string[]
}

export interface NodeAIReply {
  kind: 'answer' | 'clarify'
  message: string
  followUps: string[]
  brief?: NodeBriefSummary
  latencyMs?: number
  model?: string
}

export interface LiveAISnapshotExtras {
  calendarEvents?: LiveCalendarEvent[]
  gmailMessages?: LiveGmailMessage[]
  preferences?: {
    tone: 'crisp' | 'coaching' | 'executive'
    depth: 'fast' | 'balanced'
    includeSections: {
      overdue: boolean
      calendar: boolean
      inbox: boolean
      revenue: boolean
      budget: boolean
    }
    customFocus: string
  }
}

export interface TriageTaskItem {
  title: string
  fromEmail: string
  subject: string
  pillar: Pillar
  kind: 'task' | 'appointment'
  urgency: 'high' | 'medium' | 'low'
  suggestedDate: string
  suggestedMinute: number
  reason: string
}

export interface QuickCaptureResult {
  kind: 'entry' | 'expense' | 'clarify'
  confidence: 'high' | 'medium' | 'low'
  message: string
  latencyMs: number
  entry?: {
    title: string
    pillar: Pillar
    entryKind: 'task' | 'appointment' | 'routine'
    action: 'none' | Exclude<EntryFields['action'], null>
    date: string
    allDay: boolean
    startMinute: number
    endMinute: number
    notes: string
  }
  expense?: {
    merchant: string
    amountCents: number
    categoryHint: string
    date: string
    note: string
  }
}

export interface ScheduleBlockSuggestion {
  title: string
  pillar: Pillar
  kind: 'task' | 'appointment'
  action: 'none' | Exclude<EntryFields['action'], null>
  startMinute: number
  endMinute: number
  reason: string
}

export interface BudgetInsightsResult {
  headline: string
  pacingStatus: 'on_track' | 'watch' | 'over'
  spendingSummary: string
  billPressure: string
  anomalies: { title: string; detail: string; severity: 'high' | 'medium' | 'low' }[]
  recommendations: string[]
  latencyMs: number
  model: string
}

export interface WeeklyCoachingResult {
  headline: string
  wins: string[]
  driftAlerts: string[]
  revenueCoaching: string
  nextWeekFocus: string[]
  followUps: string[]
  latencyMs: number
  model: string
}

const MEETING_KEYWORD_RE = /\b(client|meeting|call|demo|audit|pitch|discovery|check-in|sync|consultation|onboarding)\b/i

export function collectDailySignals(s: Session) {
  const overdue = outstanding(s).map((o) => {
    const f = fields(s, o)
    const dueDate = o.endDate ?? s.today
    const daysOverdue = Math.max(1, dayNumber(s.today) - dayNumber(dueDate))
    return {
      title: f.title,
      pillar: f.pillar,
      kind: f.kind,
      dueDate,
      daysOverdue,
    }
  })

  const startIdx = Math.max(0, Math.min(364, dayNumber(s.date)))
  const windowDates = Array.from({ length: 4 }, (_, i) => startIdx + i)
    .filter((i) => i >= 0 && i < 365)
    .map((i) => plannerDate(i))

  const clientMeetings = windowDates.flatMap((date) =>
    dayEntries(s, date)
      .filter((o) => {
        if (o.status !== 'open') return false
        const f = fields(s, o)
        return (
          f.kind === 'appointment' ||
          f.action === 'pitch' ||
          f.action === 'audit' ||
          MEETING_KEYWORD_RE.test(f.title)
        )
      })
      .map((o) => {
        const f = fields(s, o)
        const time =
          o.timing.kind === 'timed'
            ? `${clock(o.timing.startMinute)}–${clock(o.timing.endMinute)}`
            : 'All day'
        return {
          date,
          time,
          title: f.title,
          pillar: f.pillar,
          kind: f.kind,
          action: f.action,
        }
      }),
  )

  return { overdue, clientMeetings }
}

export function buildNodeContext(s: Session, extras?: LiveAISnapshotExtras) {
  const { mrr, clients, t, actual } = gaps(s)
  const annual = s.data.monthlyTargets[11]
  const entries = dayEntries(s)
  const openTasks = entries
    .filter((o) => o.status === 'open')
    .slice(0, 12)
    .map((o) => {
      const f = fields(s, o)
      return {
        title: f.title,
        pillar: f.pillar,
        kind: f.kind,
        time: o.timing.kind === 'timed' ? clock(o.timing.startMinute) : 'All day',
        action: f.action,
      }
    })
  const completedCount = entries.filter((o) => o.status === 'completed').length
  const week = weekly(s)
  const finance = summary(s)
  const upcoming = markers(s)
    .filter((r) => !r.settled && r.date >= s.date && dayNumber(r.date) - dayNumber(s.date) <= 7)
    .slice(0, 5)
    .map((r) => ({
      label: r.label,
      kind: r.kind,
      date: r.date,
      amount: r.amountCents === null ? 'unknown' : money(r.amountCents),
    }))

  const { overdue, clientMeetings } = collectDailySignals(s)
  const monthPct = t.mrrCents > 0 ? Math.round((actual.mrrCents / t.mrrCents) * 100) : 0
  const mrrGapToYear = Math.max(0, annual.mrrCents - actual.mrrCents)
  const clientGapToYear = Math.max(0, annual.clients - actual.activeClients)
  const tz = deviceTimeZone()
  const tzAbbr = timeZoneLabel(s.now)

  const liveCalendar = (extras?.calendarEvents ?? [])
    .filter((ev) => ev.endDate >= s.date)
    .slice(0, 12)
    .map((ev) => ({
      title: ev.title,
      date: ev.startDate,
      time: ev.allDay ? 'All day' : `${formatLocalTimeFromIso(ev.startIso)}–${formatLocalTimeFromIso(ev.endIso)}`,
      location: ev.location || null,
      attendees: ev.attendeeCount,
    }))

  const liveInbox = (extras?.gmailMessages ?? []).slice(0, 12).map((m) => ({
    from: m.from,
    fromEmail: m.fromEmail,
    subject: m.subject,
    snippet: m.snippet.slice(0, 180),
    unread: m.unread,
    receivedAt: m.receivedAt,
  }))

  return {
    localDate: s.today,
    date: s.date,
    today: s.today,
    localTime: localTime(s.now),
    timeZone: tz,
    timeZoneLabel: tzAbbr,
    phase: s.phase,
    protectedDay: activeProtection(s),
    dailyAuditLimit: s.capacity,
    overdue: {
      totalCount: overdue.length,
      items: overdue.slice(0, 10),
    },
    clientMeetings: {
      todayCount: clientMeetings.filter((m) => m.date === s.date).length,
      upcomingCount: clientMeetings.length,
      items: clientMeetings.slice(0, 10),
    },
    googleCalendarEvents: {
      count: liveCalendar.length,
      items: liveCalendar,
    },
    gmailHighlights: {
      totalCount: liveInbox.length,
      unreadCount: liveInbox.filter((m) => m.unread).length,
      items: liveInbox,
    },
    revenueTargets: {
      month: t.month,
      monthTheme: t.theme,
      monthPriority: t.priority,
      paidMRR: money(actual.mrrCents),
      monthTargetMRR: money(t.mrrCents),
      monthCompletionPct: monthPct,
      mrrGapToMonth: money(mrr),
      annualTargetMRR: money(annual.mrrCents),
      mrrGapToYear: money(mrrGapToYear),
      activeClients: actual.activeClients,
      monthTargetClients: t.clients,
      clientGapToMonth: clients,
      annualTargetClients: annual.clients,
      clientGapToYear,
      checkpoints: t.checkpoints.slice(0, 4).map((c) => ({
        date: c.date,
        label: c.label,
        plannedAudits: c.plannedAudits,
      })),
    },
    todaySchedule: {
      totalEntries: entries.length,
      completedCount,
      openEntries: openTasks,
    },
    budget: {
      weeklyLeft: week ? money(week.left) : 'no budget set',
      weeklySpent: week ? money(week.spent) : null,
      weeklyPlanned: week ? money(week.planned) : null,
      householdCash: finance.cash === null ? 'opening balance missing' : money(finance.cash),
      unpaidBillsCount: finance.outstanding.length,
      forecastShortfall: finance.forecast.firstShortfall
        ? `${money(finance.forecast.firstShortfall.amountCents)} on ${finance.forecast.firstShortfall.date}`
        : null,
      upcomingSevenDays: upcoming,
    },
  }
}

async function postNode<T>(body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/node', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  let payload: Record<string, unknown> = {}
  try {
    payload = (await response.json()) as Record<string, unknown>
  } catch {
    throw new Error('Unexpected response from AI endpoint.')
  }
  if (!response.ok || !payload.ok) {
    throw new Error(typeof payload.error === 'string' ? payload.error : 'Live AI is unavailable right now.')
  }
  return payload as T
}

export async function askNodeAI(
  mode: 'ask' | 'brief',
  s: Session,
  query = '',
  signal?: AbortSignal,
  extras?: LiveAISnapshotExtras,
): Promise<NodeAIReply> {
  const payload = await postNode<{
    kind?: string
    message?: string
    followUps?: string[]
    latencyMs?: number
    model?: string
    brief?: {
      overdueSummary?: string
      meetingsSummary?: string
      inboxSummary?: string
      revenueSummary?: string
      budgetSummary?: string
      nextSteps?: string[]
    }
  }>(
    {
      mode,
      query,
      context: buildNodeContext(s, extras),
      preferences: extras?.preferences,
    },
    signal,
  )
  const brief =
    payload.brief &&
    typeof payload.brief.overdueSummary === 'string' &&
    typeof payload.brief.meetingsSummary === 'string' &&
    typeof payload.brief.revenueSummary === 'string'
      ? {
          overdueSummary: payload.brief.overdueSummary,
          meetingsSummary: payload.brief.meetingsSummary,
          inboxSummary: typeof payload.brief.inboxSummary === 'string' ? payload.brief.inboxSummary : undefined,
          revenueSummary: payload.brief.revenueSummary,
          budgetSummary: typeof payload.brief.budgetSummary === 'string' ? payload.brief.budgetSummary : undefined,
          nextSteps: Array.isArray(payload.brief.nextSteps)
            ? payload.brief.nextSteps.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 3)
            : [],
        }
      : undefined
  return {
    kind: payload.kind === 'clarify' ? 'clarify' : 'answer',
    message: payload.message || '',
    followUps: Array.isArray(payload.followUps) ? payload.followUps : [],
    brief,
    latencyMs: typeof payload.latencyMs === 'number' ? payload.latencyMs : undefined,
    model: typeof payload.model === 'string' ? payload.model : undefined,
  }
}

export async function testNodeConnection(): Promise<{ status: string; summary: string; model: string; latencyMs: number }> {
  return postNode({ mode: 'brief_test', context: { timestamp: new Date().toISOString() } })
}

export async function triageInboxAI(
  s: Session,
  gmailMessages: LiveGmailMessage[],
): Promise<{ summary: string; items: TriageTaskItem[]; latencyMs: number; model: string }> {
  return postNode({
    mode: 'triage_inbox',
    context: buildNodeContext(s, { gmailMessages }),
  })
}

export async function parseQuickCaptureAI(
  s: Session,
  text: string,
  calendarEvents: LiveCalendarEvent[] = [],
): Promise<QuickCaptureResult> {
  const categories = s.data.budgetCategories
    .filter((c) => !c.deletedAt && !c.archived)
    .map((c) => ({ id: c.id, label: c.label, group: c.group }))
  return postNode({
    mode: 'quick_capture',
    query: text,
    context: {
      localDate: s.today,
      selectedDate: s.date,
      localTime: localTime(s.now),
      timeZone: deviceTimeZone(),
      availableCategories: categories,
      calendarCount: calendarEvents.filter((e) => e.startDate === s.date).length,
    },
  })
}

export async function scheduleDayAI(
  s: Session,
  calendarEvents: LiveCalendarEvent[],
): Promise<{ summary: string; blocks: ScheduleBlockSuggestion[]; latencyMs: number; model: string }> {
  const existingEntries = dayEntries(s).map((o) => {
    const f = fields(s, o)
    return {
      title: f.title,
      pillar: f.pillar,
      status: o.status,
      timing: o.timing.kind === 'timed' ? `${clock(o.timing.startMinute)}–${clock(o.timing.endMinute)}` : 'All day',
    }
  })
  const overdueItems = outstanding(s).slice(0, 8).map((o) => ({
    title: fields(s, o).title,
    pillar: fields(s, o).pillar,
    dueDate: o.endDate ?? s.today,
  }))
  const dayCal = calendarEvents
    .filter((ev) => ev.startDate <= s.date && ev.endDate >= s.date)
    .map((ev) => ({
      title: ev.title,
      allDay: ev.allDay,
      time: ev.allDay ? 'All day' : `${formatLocalTimeFromIso(ev.startIso)}–${formatLocalTimeFromIso(ev.endIso)}`,
    }))
  return postNode({
    mode: 'schedule_day',
    context: {
      selectedDate: s.date,
      localDate: s.today,
      localTime: localTime(s.now),
      protectedDay: activeProtection(s),
      dailyAuditLimit: s.capacity,
      existingEntries,
      overdueItems,
      googleCalendarEvents: dayCal,
    },
  })
}

export async function analyzeBudgetAI(s: Session, monthKey?: string): Promise<BudgetInsightsResult> {
  const activeMonth = monthKey || (s.date.startsWith('2027-') ? s.date.slice(0, 7) : '2027-01')
  const finance = summary(s, activeMonth as never)
  const week = weekly(s)
  const categories = s.data.budgetCategories
    .filter((c) => !c.deletedAt && !c.archived)
    .map((c) => {
      const alloc = s.data.allocations.find(
        (a) => !a.deletedAt && a.month === activeMonth && a.categoryId === c.id,
      )
      const spent = s.data.expenses
        .filter((e) => !e.deletedAt && e.categoryId === c.id && e.date.startsWith(activeMonth))
        .reduce((acc, e) => acc + e.amountCents, 0)
      return {
        label: c.label,
        group: c.group,
        planned: alloc ? money(alloc.amountCents) : 'R0',
        spent: money(spent),
      }
    })
  const recentExpenses = s.data.expenses
    .filter((e) => !e.deletedAt)
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .slice(0, 15)
    .map((e) => ({
      date: e.date,
      merchant: e.merchant || 'Unlabelled',
      amount: money(e.amountCents),
      category: s.data.budgetCategories.find((c) => c.id === e.categoryId)?.label || 'Other',
    }))
  const unpaidBills = finance.outstanding.slice(0, 10).map((b) => ({
    label: b.label,
    dueDate: b.dueDate,
    amount: money(b.amountCents),
  }))

  return postNode({
    mode: 'budget_insights',
    context: {
      month: activeMonth,
      localDate: s.today,
      householdCash: finance.cash === null ? 'opening balance missing' : money(finance.cash),
      weeklyPlanned: week ? money(week.planned) : null,
      weeklySpent: week ? money(week.spent) : null,
      weeklyLeft: week ? money(week.left) : null,
      forecastShortfall: finance.forecast.firstShortfall
        ? `${money(finance.forecast.firstShortfall.amountCents)} on ${finance.forecast.firstShortfall.date}`
        : null,
      categories,
      recentExpenses,
      unpaidBills,
    },
  })
}

export async function generateWeeklyCoachingAI(
  s: Session,
  calendarEvents: LiveCalendarEvent[] = [],
  gmailMessages: LiveGmailMessage[] = [],
): Promise<WeeklyCoachingResult> {
  return postNode({
    mode: 'weekly_coaching',
    context: buildNodeContext(s, { calendarEvents, gmailMessages }),
  })
}
