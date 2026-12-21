import { GoogleGenAI } from '@google/genai'

export type NodeAIMode =
  | 'ask'
  | 'brief'
  | 'brief_test'
  | 'triage_inbox'
  | 'quick_capture'
  | 'schedule_day'
  | 'budget_insights'
  | 'weekly_coaching'

const ALLOWED_MODES = new Set<NodeAIMode>([
  'ask',
  'brief',
  'brief_test',
  'triage_inbox',
  'quick_capture',
  'schedule_day',
  'budget_insights',
  'weekly_coaching',
])

export const NODE_MODEL = 'gemini-helium'

const aiClient = () =>
  new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  })

const NODE_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['answer', 'clarify'] },
    message: { type: 'string' },
    followUps: { type: 'array', items: { type: 'string' } },
  },
  required: ['kind', 'message', 'followUps'],
} as const

const NODE_BRIEF_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['answer', 'clarify'] },
    message: { type: 'string' },
    overdueSummary: { type: 'string' },
    meetingsSummary: { type: 'string' },
    inboxSummary: { type: 'string' },
    revenueSummary: { type: 'string' },
    budgetSummary: { type: 'string' },
    nextSteps: { type: 'array', items: { type: 'string' } },
    followUps: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'kind',
    'message',
    'overdueSummary',
    'meetingsSummary',
    'inboxSummary',
    'revenueSummary',
    'budgetSummary',
    'nextSteps',
    'followUps',
  ],
} as const

const BRIEF_TEST_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['ok'] },
    summary: { type: 'string' },
  },
  required: ['status', 'summary'],
} as const

const TRIAGE_INBOX_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          fromEmail: { type: 'string' },
          subject: { type: 'string' },
          pillar: { type: 'string', enum: ['lais', 'trading', 'family', 'fitness', 'dayJob', 'budget'] },
          kind: { type: 'string', enum: ['task', 'appointment'] },
          urgency: { type: 'string', enum: ['high', 'medium', 'low'] },
          suggestedDate: { type: 'string' },
          suggestedMinute: { type: 'integer' },
          reason: { type: 'string' },
        },
        required: ['title', 'fromEmail', 'subject', 'pillar', 'kind', 'urgency', 'suggestedDate', 'suggestedMinute', 'reason'],
      },
    },
  },
  required: ['summary', 'items'],
} as const

const QUICK_CAPTURE_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['entry', 'expense', 'clarify'] },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    message: { type: 'string' },
    entry: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        pillar: { type: 'string', enum: ['lais', 'trading', 'family', 'fitness', 'dayJob', 'budget'] },
        entryKind: { type: 'string', enum: ['task', 'appointment', 'routine'] },
        action: { type: 'string', enum: ['none', 'audit', 'pitch', 'prototype', 'other'] },
        date: { type: 'string' },
        allDay: { type: 'boolean' },
        startMinute: { type: 'integer' },
        endMinute: { type: 'integer' },
        notes: { type: 'string' },
      },
      required: ['title', 'pillar', 'entryKind', 'action', 'date', 'allDay', 'startMinute', 'endMinute', 'notes'],
    },
    expense: {
      type: 'object',
      properties: {
        merchant: { type: 'string' },
        amountCents: { type: 'integer' },
        categoryHint: { type: 'string' },
        date: { type: 'string' },
        note: { type: 'string' },
      },
      required: ['merchant', 'amountCents', 'categoryHint', 'date', 'note'],
    },
  },
  required: ['kind', 'confidence', 'message'],
} as const

const SCHEDULE_DAY_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    blocks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          pillar: { type: 'string', enum: ['lais', 'trading', 'family', 'fitness', 'dayJob', 'budget'] },
          kind: { type: 'string', enum: ['task', 'appointment'] },
          action: { type: 'string', enum: ['none', 'audit', 'pitch', 'prototype', 'other'] },
          startMinute: { type: 'integer' },
          endMinute: { type: 'integer' },
          reason: { type: 'string' },
        },
        required: ['title', 'pillar', 'kind', 'action', 'startMinute', 'endMinute', 'reason'],
      },
    },
  },
  required: ['summary', 'blocks'],
} as const

const BUDGET_INSIGHTS_SCHEMA = {
  type: 'object',
  properties: {
    headline: { type: 'string' },
    pacingStatus: { type: 'string', enum: ['on_track', 'watch', 'over'] },
    spendingSummary: { type: 'string' },
    billPressure: { type: 'string' },
    anomalies: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          detail: { type: 'string' },
          severity: { type: 'string', enum: ['high', 'medium', 'low'] },
        },
        required: ['title', 'detail', 'severity'],
      },
    },
    recommendations: { type: 'array', items: { type: 'string' } },
  },
  required: ['headline', 'pacingStatus', 'spendingSummary', 'billPressure', 'anomalies', 'recommendations'],
} as const

const WEEKLY_COACHING_SCHEMA = {
  type: 'object',
  properties: {
    headline: { type: 'string' },
    wins: { type: 'array', items: { type: 'string' } },
    driftAlerts: { type: 'array', items: { type: 'string' } },
    revenueCoaching: { type: 'string' },
    nextWeekFocus: { type: 'array', items: { type: 'string' } },
    followUps: { type: 'array', items: { type: 'string' } },
  },
  required: ['headline', 'wins', 'driftAlerts', 'revenueCoaching', 'nextWeekFocus', 'followUps'],
} as const

export function parseMode(raw: unknown): NodeAIMode {
  if (typeof raw === 'string' && ALLOWED_MODES.has(raw as NodeAIMode)) {
    return raw as NodeAIMode
  }
  return 'ask'
}

export async function runNodeAI(params: {
  mode: NodeAIMode
  query: string
  context: Record<string, unknown>
  preferences?: Record<string, unknown>
}) {
  const { mode, query, context, preferences } = params
  const contextJson = JSON.stringify(context).slice(0, 14000)

  const tone =
    preferences?.tone === 'coaching' || preferences?.tone === 'executive' ? preferences.tone : 'crisp'
  const depth = preferences?.depth === 'balanced' ? 'balanced' : 'fast'
  const customFocus =
    typeof preferences?.customFocus === 'string' ? preferences.customFocus.trim().slice(0, 300) : ''
  const sec = (preferences?.includeSections && typeof preferences.includeSections === 'object'
    ? preferences.includeSections
    : {}) as Record<string, unknown>

  const toneDirective =
    tone === 'coaching'
      ? 'Adopt a calm, motivating founder-coach tone that pushes clarity and momentum.'
      : tone === 'executive'
        ? 'Adopt a sharp, high-density executive briefing tone with zero fluff.'
        : 'Adopt a calm, concise, direct operator tone.'

  let systemInstruction = ''
  let promptInput = ''
  let schema: Record<string, unknown> = NODE_RESPONSE_SCHEMA
  let thinkingLevel: 'minimal' | 'low' | 'medium' = depth === 'balanced' ? 'medium' : 'low'

  if (mode === 'brief_test') {
    thinkingLevel = 'minimal'
    schema = BRIEF_TEST_SCHEMA
    systemInstruction =
      'Return status "ok" and a crisp one-sentence confirmation that live Gemini brief generation is active.'
    promptInput = `Connectivity check at ${new Date().toISOString()}.`
  } else if (mode === 'brief') {
    schema = NODE_BRIEF_SCHEMA
    const disabled: string[] = []
    if (sec.overdue === false) disabled.push('overdue')
    if (sec.calendar === false) disabled.push('calendar')
    if (sec.inbox === false) disabled.push('inbox')
    if (sec.revenue === false) disabled.push('revenue')
    if (sec.budget === false) disabled.push('budget')
    systemInstruction = [
      'You are NODE, the calm, concise planning assistant inside NORTHSTAR 27.',
      toneDirective,
      'Generate a structured Daily Brief strictly from the provided JSON snapshot.',
      'Always use the snapshot localDate, localTime, and timeZoneLabel when mentioning times.',
      disabled.length
        ? `Keep these muted sections brief ("Hidden by preference"): ${disabled.join(', ')}.`
        : 'Include all sections cleanly.',
      customFocus ? `User custom focus directive: ${customFocus}` : '',
      'Never invent items, emails, amounts, meetings, or clients not in the snapshot. Use South African Rand (R). Avoid markdown clutter.',
    ]
      .filter(Boolean)
      .join(' ')
    promptInput = `Snapshot:\n${contextJson}\n\nProduce my structured Daily Brief covering overdueSummary, meetingsSummary, inboxSummary, revenueSummary, budgetSummary, nextSteps (2-3 items), and followUps (up to 3 short prompts).`
  } else if (mode === 'triage_inbox') {
    thinkingLevel = 'low'
    schema = TRIAGE_INBOX_SCHEMA
    systemInstruction = [
      'You are NODE, extracting concrete actionable follow-up tasks or appointments from real Gmail messages in NORTHSTAR 27.',
      'Ignore newsletters, automated receipts with no action required, or spam unless there is a clear bill/deadline to review.',
      'Return up to 6 concise items strictly grounded in gmailHighlights. Each item needs a crisp action-oriented title, pillar (lais, trading, family, fitness, dayJob, budget), kind (task or appointment), urgency (high, medium, low), suggestedDate (YYYY-MM-DD >= localDate), suggestedMinute (0-1439, default 540 for morning or 1020 after 17:00 for lais), and a short one-sentence reason.',
      'If no messages require action, return items: [] with an honest summary.',
    ].join(' ')
    promptInput = `Context:\n${contextJson}\n\nExtract actionable follow-up tasks from gmailHighlights.`
  } else if (mode === 'quick_capture') {
    thinkingLevel = 'minimal'
    schema = QUICK_CAPTURE_SCHEMA
    systemInstruction = [
      'You parse freeform user capture text into either a planner entry (task, appointment, routine) or a household budget expense in South African Rand (ZAR).',
      'Use localDate and localTime from the context to resolve relative dates like today, tomorrow, or weekday names.',
      'For expenses (contains money/spend words like R450, spent, bought, paid, invoice paid, coffee R55): return kind "expense" with amountCents as an integer (e.g. R450 -> 45000), merchant, categoryHint (matching one of availableCategories if possible), date (YYYY-MM-DD), and note.',
      'For tasks/meetings: return kind "entry" with pillar (lais, trading, family, fitness, dayJob, budget), entryKind (task, appointment, routine), action (audit, pitch, prototype, other, or none), date (YYYY-MM-DD), allDay boolean, startMinute/endMinute (0-1439, default 30-60 min duration), and notes.',
      'If text is too ambiguous to classify safely, return kind "clarify" with a short question in message.',
    ].join(' ')
    promptInput = `Context:\n${contextJson}\n\nUser input: ${query}`
  } else if (mode === 'schedule_day') {
    thinkingLevel = 'medium'
    schema = SCHEDULE_DAY_SCHEMA
    systemInstruction = [
      'You are NODE, the daily time-block schedule planner inside NORTHSTAR 27.',
      'Design a calm, realistic, conflict-free schedule for the selected date using ONLY openTasks, overdueItems, and busy slots from existingEntries and googleCalendarEvents.',
      'Respect exact busy times from Google Calendar and existing timed entries—never overlap them.',
      'Place LAIS business work (pillar "lais") after 17:00 (minute >= 1020) unless the date is a weekend or user already has free evening slots. Avoid overloading protected days.',
      'Return up to 6 proposed blocks with startMinute and endMinute (integers 0-1439, endMinute > startMinute, 15-120 min each), pillar, kind, action, title, and a short reason.',
    ].join(' ')
    promptInput = `Day context:\n${contextJson}\n\nPropose a conflict-free time-blocked plan for the selected date.`
  } else if (mode === 'budget_insights') {
    thinkingLevel = 'medium'
    schema = BUDGET_INSIGHTS_SCHEMA
    systemInstruction = [
      'You are NODE, a calm personal finance analyst for a South African household using ZAR (R).',
      'Analyze strictly the provided budget snapshot (cash, monthly allocations, category spend, recent expenses, unpaid bills, reserve balance, weekly headroom).',
      'Highlight pacingStatus (on_track, watch, over), spendingSummary, billPressure, anomalies (up to 4 unusual spend items, overspent categories, or missing opening balance flags), and 2-4 practical reallocation or cashflow recommendations using exact R figures from the snapshot.',
      'Never invent merchants, transactions, or balances not present in the snapshot.',
    ].join(' ')
    promptInput = `Budget snapshot:\n${contextJson}\n\nProvide spending insights, anomaly notes, and cashflow recommendations.`
  } else if (mode === 'weekly_coaching') {
    thinkingLevel = 'medium'
    schema = WEEKLY_COACHING_SCHEMA
    systemInstruction = [
      'You are NODE, the founder performance coach inside NORTHSTAR 27.',
      'Synthesize strictly the provided snapshot covering paid MRR, active clients, monthly/annual targets, 14-day momentum, completed tasks, overdue drift, upcoming meetings, and inbox cues.',
      'Return a sharp headline, up to 3 concrete wins, up to 3 honest driftAlerts, a concise revenueCoaching paragraph using R figures, 3 actionable nextWeekFocus items, and up to 3 short followUps prompts.',
      'Never invent revenue, clients, or meetings not present in the snapshot.',
    ].join(' ')
    promptInput = `Weekly & Goal snapshot:\n${contextJson}\n\nGenerate my weekly review and goal coaching summary.`
  } else {
    schema = NODE_RESPONSE_SCHEMA
    systemInstruction = [
      'You are NODE, the calm, concise planning assistant inside NORTHSTAR 27.',
      toneDirective,
      'Answer the user question or suggest a practical plan grounded strictly in the provided JSON planner snapshot, including live Google Calendar events and Gmail highlights when present.',
      'Be honest if a detail is missing from the snapshot. Use R for ZAR amounts and the snapshot local 24-hour time and timeZoneLabel.',
      'Never invent transactions, emails, tasks, clients, or balances. Keep replies tight, direct, and under 120 words without markdown formatting clutter.',
      'Return up to 3 useful short follow-up prompts the user could ask or run locally in NODE.',
    ].join(' ')
    promptInput = `Snapshot:\n${contextJson}\n\nUser request: ${query}`
  }

  const startedAt = Date.now()
  const ai = aiClient()
  const interaction = await ai.interactions.create({
    model: NODE_MODEL,
    system_instruction: systemInstruction,
    input: promptInput,
    store: false,
    generation_config: { thinking_level: thinkingLevel },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema,
    },
  })
  const latencyMs = Math.max(1, Date.now() - startedAt)
  const rawText = interaction.output_text?.trim()
  if (!rawText) {
    throw Object.assign(new Error('AI returned an empty response. Please try again.'), { status: 502 })
  }
  const parsed = JSON.parse(rawText) as Record<string, unknown>

  if (mode === 'brief') {
    return {
      ok: true,
      mode,
      model: NODE_MODEL,
      latencyMs,
      kind: parsed.kind === 'clarify' ? 'clarify' : 'answer',
      message: typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message.trim()
        : 'Daily brief generated from live snapshot.',
      followUps: Array.isArray(parsed.followUps)
        ? parsed.followUps.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 3)
        : [],
      brief: {
        overdueSummary: typeof parsed.overdueSummary === 'string' ? parsed.overdueSummary.trim() : '',
        meetingsSummary: typeof parsed.meetingsSummary === 'string' ? parsed.meetingsSummary.trim() : '',
        inboxSummary: typeof parsed.inboxSummary === 'string' ? parsed.inboxSummary.trim() : '',
        revenueSummary: typeof parsed.revenueSummary === 'string' ? parsed.revenueSummary.trim() : '',
        budgetSummary: typeof parsed.budgetSummary === 'string' ? parsed.budgetSummary.trim() : '',
        nextSteps: Array.isArray(parsed.nextSteps)
          ? parsed.nextSteps.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 3)
          : [],
      },
    }
  }

  if (mode === 'brief_test') {
    return {
      ok: true,
      mode,
      model: NODE_MODEL,
      latencyMs,
      status: 'ok',
      summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : 'Live Gemini brief service connected.',
    }
  }

  if (mode === 'triage_inbox') {
    return {
      ok: true,
      mode,
      model: NODE_MODEL,
      latencyMs,
      summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
      items: Array.isArray(parsed.items) ? parsed.items.slice(0, 6) : [],
    }
  }

  if (mode === 'quick_capture') {
    return {
      ok: true,
      mode,
      model: NODE_MODEL,
      latencyMs,
      ...parsed,
    }
  }

  if (mode === 'schedule_day') {
    return {
      ok: true,
      mode,
      model: NODE_MODEL,
      latencyMs,
      summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
      blocks: Array.isArray(parsed.blocks) ? parsed.blocks.slice(0, 6) : [],
    }
  }

  if (mode === 'budget_insights') {
    return {
      ok: true,
      mode,
      model: NODE_MODEL,
      latencyMs,
      ...parsed,
    }
  }

  if (mode === 'weekly_coaching') {
    return {
      ok: true,
      mode,
      model: NODE_MODEL,
      latencyMs,
      ...parsed,
    }
  }

  return {
    ok: true,
    mode,
    model: NODE_MODEL,
    latencyMs,
    kind: parsed.kind === 'clarify' ? 'clarify' : 'answer',
    message:
      typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message.trim()
        : 'I could not generate a helpful answer from the current snapshot.',
    followUps: Array.isArray(parsed.followUps)
      ? parsed.followUps.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 3)
      : [],
  }
}
