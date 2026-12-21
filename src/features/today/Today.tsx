'use client'
import { useCallback, useState, type FormEvent, type ReactNode } from 'react'
import {
  ArrowUpRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  AudioLines,
  Plus,
  Sparkles,
} from 'lucide-react'
import { dayNumber, mondayWeekday, plannerDate } from '@/contract/calendar'
import { replayGoal } from '@/contract/goal'
import { usePlanner } from '@/session/Provider'
import { weekly } from './weekly'
import { markers, summary } from '../budget/selectors'
import { QuickExpense } from '../budget/Budget'
import { useTools } from '@/shell/Tools'
import { fullDate, localDate, localTime, timeZoneLabel, deviceTimeZone, money, clock, prettyDate } from '@/ui/format'
import { useLiveWorkspace } from '@/lib/WorkspaceContext'
import { LiveCalendarPanel, LiveGmailPanel } from './WorkspacePanels'
import { AISchedulerPanel } from './AISchedulerPanel'
import { saveBudget, undoBudget } from '../budget/commands'
import { PillarIcon } from '@/ui/PillarIcon'
import { Rack } from '@/ui/Rack'
import { Sheet } from '@/ui/Sheet'
import type { DateKey, EntryFields, EntryTiming, Pillar } from '@/types/planner'
import { navigate } from '@/shell/navigation'
import { useLaunchShortcut } from '@/shell/Worker'
import {
  dayEntries,
  fields,
  outstanding,
  suggestTime,
  activeProtection,
  momentumSummary,
  saveEntry,
  undoCalendar,
} from './calendar'
import { Actions, AddAction, Commitments, Outstanding, Focus, Momentum } from './Daily'
import Review from './Review'
import { ResultButton } from '../goal/Results'
import Editor from './Editor'
import { visibleOrder, defaultOrder, type SectionId } from './layout'
import { askNodeAI, parseQuickCaptureAI, type NodeAIReply, type QuickCaptureResult } from '../copilot/ai'
import { pillarLabels } from '@/ui/PillarIcon'
import './today.css'

function HeroAmount({ cents }: { cents: number | null }) {
  const amount = cents === null ? '—' : money(cents)
  return <strong className="score-figure" data-wide={amount.length > 6} data-long={amount.length > 7}>{amount}</strong>
}
function Score() {
  const { s } = usePlanner()
  const snap = replayGoal(s.data.goalResults, s.ownerId, s.today)
  const annual = s.data.monthlyTargets[11]
  return (
    <button
      className="panel revenue"
      onClick={() => navigate('/goal')}
      aria-label={'View Goal · ' + money(snap.mrrCents) + ' of ' + money(annual.mrrCents) + ' MRR · ' + snap.activeClients + ' of ' + annual.clients + ' active clients'}
    >
      <span className="score-title">
        <PillarIcon pillar="lais" size={20} />
        <span className="long-title">LAIS / Paid monthly recurring revenue</span>
        <span className="short-title">Paid MRR</span>
        <ArrowUpRight size={18} aria-hidden />
      </span>
      <HeroAmount cents={snap.mrrCents} />
      <span className="score-detail">of {money(annual.mrrCents)}</span>
      <Rack snapshot={snap} target={annual} />
      <span className="client-row">
        <b>{snap.activeClients} / {annual.clients}</b> <span>active </span>clients
      </span>
      {snap.mrrCents > annual.mrrCents && (
        <span className="overdrive">Overdrive +{money(snap.mrrCents - annual.mrrCents)}</span>
      )}
      {s.date !== s.today && <span className="score-detail">Actuals to {prettyDate(s.today)}</span>}
    </button>
  )
}

function balanceText(left: number) {
  return left < 0 ? 'Over by ' + money(-left) : money(left) + ' left'
}
function Funds() {
  const { s } = usePlanner()
  const funds = weekly(s)
  const { openBudget } = useTools()
  const over = !!funds && funds.left < 0
  const ratio = funds && funds.planned > 0 && !over ? funds.left / funds.planned : null
  const dates = funds && (funds.start === funds.end ? prettyDate(funds.end) :
    funds.start.slice(-2) + '–' + prettyDate(funds.end).padStart(6, '0'))
  return (
    <button
      className="panel funds"
      data-over={over}
      aria-label={funds ? 'Open weekly budget · ' + dates + ' · ' + balanceText(funds.left) + ' · ' + money(funds.spent) + ' spent of ' + money(funds.planned) : 'Set up weekly budget'}
      onClick={() => openBudget({ kind: 'weekly' })}
    >
      <span className="score-title">
        <PillarIcon pillar="budget" size={20} /> {over ? 'Over by' : 'Week left'}
        <ArrowUpRight size={18} aria-hidden />
      </span>
      <HeroAmount cents={funds ? Math.abs(funds.left) : null} />
      <span className="score-detail">{dates ?? 'No budget set'}</span>
      {ratio !== null && (
        <span className="week-meter" aria-hidden>
          <span style={{width: Math.min(1,ratio) * 100 + '%'}} />
        </span>
      )}
      {funds ? (
        <span className="week-numbers">
          {ratio !== null ? (
            <>
              <b>{Math.round(ratio * 100)}%<span className="plan-explanation"> left</span></b>
              <span><span className="plan-explanation">{money(funds.spent)} spent </span>of {money(funds.planned)}</span>
            </>
          ) : <>{money(funds.spent)} spent of {money(funds.planned)}</>}
        </span>
      ) : <span className="set-budget">Set up budget <ChevronRight size={16} aria-hidden /></span>}
    </button>
  )
}
function weekOf(day: DateKey) {
  const start = dayNumber(day) - mondayWeekday(day) + 1
  return Array.from({ length: 7 }, (_, i) => plannerDate(start + i))
}
function Week() {
  const { s, selectDate } = usePlanner()
  const index = dayNumber(s.date)
  const days = weekOf(s.date)
  return (
    <section className="panel date-strip">
      <div className="between">
        <h2>
          {weekOf(s.today).includes(s.date) ? 'This week' : 'Week of ' + prettyDate(days[0])}
        </h2>
        <div className="row">
          <button
            className="icon-btn"
            aria-label="Previous week"
            onClick={() => selectDate(plannerDate(index - 7))}
          >
            <ChevronLeft size={19} />
          </button>
          <button
            className="icon-btn"
            aria-label="Next week"
            onClick={() => selectDate(plannerDate(index + 7))}
          >
            <ChevronRight size={19} />
          </button>
        </div>
      </div>
      <div className="days">
        {days.map((day, i) => (
          <button
            key={day}
            data-date={day}
            aria-pressed={s.date === day}
            aria-label={fullDate(day)}
            onClick={() => selectDate(day)}
          >
            <span>{'MTWTFSS'[i]}</span>
            <b>{Number(day.slice(-2))}</b>
            <i className={dayEntries(s, day).length ? 'booked' : ''} />
          </button>
        ))}
      </div>
      <div className="between week-foot">
        <input
          type="date"
          aria-label="Choose a date"
          min="2026-01-01"
          max="2028-12-31"
          value={s.date}
          onChange={(e) => {
            if (e.target.validity.valid && /^\d{4}-\d{2}-\d{2}$/.test(e.target.value))
              selectDate(e.target.value as DateKey)
          }}
        />
        {s.today !== s.date && (
          <button className="btn ghost" onClick={() => selectDate(s.today)}>
            Back to today
          </button>
        )}
      </div>
    </section>
  )
}
function parseInlineTiming(
  raw: string,
  date: DateKey,
): { title: string; timing: Exclude<EntryTiming, { kind: 'undated' }> } {
  const cleaned = raw.trim()
  const match24 = /\s(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)$/i.exec(cleaned)
  if (match24) {
    const startMinute = Number(match24[1]) * 60 + Number(match24[2])
    const title = cleaned.slice(0, match24.index).trim()
    if (title) {
      return {
        title,
        timing: { kind: 'timed', startDate: date, startMinute, endDate: date, endMinute: Math.min(1439, startMinute + 30) },
      }
    }
  }
  const match12 = /\s(?:at\s+)?(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(am|pm)$/i.exec(cleaned)
  if (match12) {
    let hour = Number(match12[1]) % 12
    if (match12[3].toLowerCase() === 'pm') hour += 12
    const min = match12[2] ? Number(match12[2]) : 0
    const startMinute = hour * 60 + min
    const title = cleaned.slice(0, match12.index).trim()
    if (title) {
      return {
        title,
        timing: { kind: 'timed', startDate: date, startMinute, endDate: date, endMinute: Math.min(1439, startMinute + 30) },
      }
    }
  }
  return { title: cleaned, timing: { kind: 'allDay', startDate: date, endDate: date } }
}

function FastCapture() {
  const { s, commit, notify } = usePlanner()
  const { calendar } = useLiveWorkspace()
  const [title, setTitle] = useState('')
  const [pillar, setPillar] = useState<Pillar>('lais')
  const [saving, setSaving] = useState(false)
  const [aiBusy, setAiBusy] = useState(false)
  const [draft, setDraft] = useState<QuickCaptureResult | null>(null)
  const [selectedCatId, setSelectedCatId] = useState<string>('')
  const [err, setErr] = useState('')

  if (s.phase === 'review') return null

  const activeCategories = s.data.budgetCategories.filter((c) => !c.deletedAt && !c.archived)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const raw = title.trim()
    if (!raw || saving) return
    setErr('')
    const parsed = parseInlineTiming(raw, s.date)
    if (!parsed.title) {
      setErr('Add a short title first.')
      return
    }
    setSaving(true)
    let opId = ''
    try {
      const ok = await commit(
        'Added · ' + parsed.title,
        (d) => {
          opId = d.opId
          saveEntry(d, {
            title: parsed.title,
            pillar,
            kind: 'task',
            action: pillar === 'lais' ? 'other' : null,
            notes: '',
            timing: parsed.timing,
            busy: parsed.timing.kind === 'timed',
            heavy: false,
            repeat: null,
          })
        },
        { kind: 'neutral', throwOnError: true, undo: (d) => undoCalendar(d, opId) },
      )
      if (ok) {
        setTitle('')
        setDraft(null)
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Could not save entry.')
    } finally {
      setSaving(false)
    }
  }

  async function runAIParse() {
    const raw = title.trim()
    if (!raw || aiBusy) return
    setAiBusy(true)
    setErr('')
    setDraft(null)
    try {
      const result = await parseQuickCaptureAI(s, raw, calendar.items)
      setDraft(result)
      if (result.kind === 'expense' && result.expense) {
        const hint = result.expense.categoryHint.toLowerCase()
        const match =
          activeCategories.find((c) => c.label.toLowerCase().includes(hint) || hint.includes(c.label.toLowerCase())) ||
          activeCategories[0]
        setSelectedCatId(match?.id ?? '')
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Unable to parse with AI right now.')
    } finally {
      setAiBusy(false)
    }
  }

  async function confirmAIDraft() {
    if (!draft || saving) return
    setSaving(true)
    setErr('')
    try {
      if (draft.kind === 'entry' && draft.entry) {
        const e = draft.entry
        const dateKey = (/^\d{4}-\d{2}-\d{2}$/.test(e.date) ? e.date : s.date) as DateKey
        const start = Math.max(0, Math.min(1410, Math.round(e.startMinute || 540)))
        const end = Math.max(start + 15, Math.min(1439, Math.round(e.endMinute || start + 30)))
        let opId = ''
        const ok = await commit(
          'Added · ' + e.title,
          (d) => {
            opId = d.opId
            saveEntry(d, {
              title: e.title.slice(0, 120),
              pillar: e.pillar,
              kind: e.entryKind,
              action:
                e.pillar === 'lais'
                  ? ((e.action === 'none' ? 'other' : e.action) as EntryFields['action'])
                  : null,
              notes: e.notes.slice(0, 400),
              timing: e.allDay
                ? { kind: 'allDay', startDate: dateKey, endDate: dateKey }
                : { kind: 'timed', startDate: dateKey, startMinute: start, endDate: dateKey, endMinute: end },
              busy: !e.allDay,
              heavy: false,
              repeat: null,
            })
          },
          { kind: 'neutral', throwOnError: true, undo: (d) => undoCalendar(d, opId) },
        )
        if (ok) {
          setTitle('')
          setDraft(null)
          notify(`Saved "${e.title}" to ${prettyDate(dateKey)}.`)
        }
      } else if (draft.kind === 'expense' && draft.expense) {
        const ex = draft.expense
        const catId = selectedCatId || activeCategories[0]?.id
        if (!catId) {
          throw new Error('Create a budget category first before logging an expense.')
        }
        const dateKey = (/^\d{4}-\d{2}-\d{2}$/.test(ex.date) ? ex.date : s.today) as DateKey
        const amountCents = Math.max(1, Math.round(ex.amountCents))
        let opId = ''
        const ok = await commit(
          `Logged expense · ${ex.merchant || 'Spend'}`,
          (d) => {
            opId = d.opId
            saveBudget(d, 'expenses', {
              date: dateKey,
              categoryId: catId,
              billId: null,
              amountCents,
              merchant: ex.merchant || null,
              note: ex.note || null,
            })
          },
          { kind: 'neutral', throwOnError: true, undo: (d) => undoBudget(d, opId) },
        )
        if (ok) {
          setTitle('')
          setDraft(null)
          notify(`Logged ${money(amountCents)} at ${ex.merchant || 'expense'}.`)
        }
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Could not save AI draft.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="panel fast-capture stack" onSubmit={submit} aria-label="Quick add task or expense">
      <div className="fast-capture-row">
        <select
          aria-label="Pillar"
          className="fast-pillar"
          value={pillar}
          onChange={(e) => setPillar(e.target.value as Pillar)}
        >
          {(Object.keys(pillarLabels) as Pillar[]).map((p) => (
            <option key={p} value={p}>
              {pillarLabels[p]}
            </option>
          ))}
        </select>
        <input
          type="text"
          value={title}
          maxLength={200}
          placeholder="Type naturally: Call client Thu 17:30 or Spent R320 groceries"
          aria-label="Quick add title or natural language input"
          onChange={(e) => {
            setTitle(e.target.value)
            if (err) setErr('')
          }}
        />
        <button
          className="btn"
          type="button"
          disabled={!title.trim() || aiBusy || saving}
          onClick={() => void runAIParse()}
        >
          <Sparkles size={15} className={aiBusy ? 'ns-spin' : ''} aria-hidden />
          {aiBusy ? 'Parsing…' : 'AI Parse'}
        </button>
        <button className="btn primary" type="submit" disabled={!title.trim() || saving}>
          <Plus size={16} aria-hidden />
          Add
        </button>
      </div>
      {draft && (
        <div className="ai-capture-preview" role="status">
          <div className="between">
            <strong style={{ fontSize: '0.875rem' }}>
              {draft.kind === 'entry'
                ? 'AI parsed planner item'
                : draft.kind === 'expense'
                  ? 'AI parsed household expense'
                  : 'Need a quick detail'}
            </strong>
            <span className="muted mono" style={{ fontSize: '0.75rem' }}>
              {draft.confidence} confidence · {draft.latencyMs} ms
            </span>
          </div>
          {draft.kind === 'entry' && draft.entry && (
            <p className="muted" style={{ margin: 0, fontSize: '0.875rem' }}>
              {draft.entry.title} · {pillarLabels[draft.entry.pillar]} · {prettyDate(draft.entry.date as DateKey)} ·{' '}
              {draft.entry.allDay
                ? 'All day'
                : `${clock(draft.entry.startMinute)}–${clock(draft.entry.endMinute)}`}
            </p>
          )}
          {draft.kind === 'expense' && draft.expense && (
            <div className="row" style={{ flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
              <span className="mono" style={{ fontWeight: 600 }}>
                {money(draft.expense.amountCents)}
              </span>
              <span className="muted" style={{ fontSize: '0.875rem' }}>
                {draft.expense.merchant} · {prettyDate(draft.expense.date as DateKey)}
              </span>
              {activeCategories.length > 0 && (
                <select
                  aria-label="Expense category"
                  value={selectedCatId}
                  onChange={(e) => setSelectedCatId(e.target.value)}
                  style={{ minHeight: '34px', fontSize: '0.8125rem' }}
                >
                  {activeCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
          {draft.kind === 'clarify' && (
            <p className="muted" style={{ margin: 0, fontSize: '0.875rem' }}>
              {draft.message}
            </p>
          )}
          <div className="row" style={{ gap: '8px' }}>
            {(draft.kind === 'entry' || draft.kind === 'expense') && (
              <button
                type="button"
                className="btn primary"
                disabled={saving}
                onClick={() => void confirmAIDraft()}
              >
                {draft.kind === 'expense' ? 'Log expense' : 'Save to planner'}
              </button>
            )}
            <button type="button" className="btn ghost" onClick={() => setDraft(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      {err && (
        <p className="error" role="alert">
          {err}
        </p>
      )}
    </form>
  )
}

function Brief() {
  const { s } = usePlanner()
  const { calendar, gmail } = useLiveWorkspace()
  const entries = dayEntries(s)
  const todo = entries.filter((o) => o.status === 'open')
  const tasks = entries.filter((o) => ['task', 'routine'].includes(fields(s, o).kind))
  const doneCount = tasks.filter((o) => o.status === 'completed').length
  const next = todo.find((o) => fields(s, o).action)
  const slot = suggestTime(s)
  const [show, setShow] = useState(false)
  const [aiBrief, setAiBrief] = useState<NodeAIReply | null>(null)
  const [aiBusy, setAiBusy] = useState(false)
  const [aiErr, setAiErr] = useState('')
  const { openPilot, openCapture, openResult } = useTools()
  const { cash, outstanding: bills, forecast } = summary(s)
  const snap = replayGoal(s.data.goalResults, s.ownerId, s.today)
  const monthIdx = Number(s.date.slice(5, 7)) - 1
  const target = s.data.monthlyTargets[Math.max(0, Math.min(11, monthIdx))]
  const mrrGap = Math.max(0, target.mrrCents - snap.mrrCents)
  const week = weekly(s)
  const headline = next
    ? fields(s, next).title
    : activeProtection(s)
      ? 'Family & Recovery'
      : slot !== null
        ? 'Open at ' + clock(slot)
        : 'No outstanding action for this day'

  async function generateBrief() {
    setAiBusy(true)
    setAiErr('')
    try {
      const res = await askNodeAI('brief', s, '', undefined, {
        calendarEvents: calendar.items,
        gmailMessages: gmail.items,
      })
      setAiBrief(res)
    } catch (e) {
      setAiErr(e instanceof Error ? e.message : 'Unable to generate AI brief right now.')
    } finally {
      setAiBusy(false)
    }
  }

  return (
    <section className="panel brief">
      <button onClick={() => setShow(true)} className="stack">
        <span className="between">
          <span className="row">
            <AudioLines size={19} />
            Daily brief
          </span>
          <ArrowUpRight size={18} />
        </span>
        <span className="between">
          {headline}
          {next?.timing.kind === 'timed' && <span className="mono">{clock(next.timing.startMinute)}</span>}
        </span>
        {!!tasks.length && (
          <>
            <span className="brief-progress" aria-hidden>
              <span style={{ width: `${Math.round((doneCount / tasks.length) * 100)}%` }} />
            </span>
            <span className="between brief-count">
              <span>
                {doneCount} of {tasks.length} tasks complete
              </span>
              <span className="mono">
                {mrrGap > 0 ? money(mrrGap) + ' to month target' : 'Month target met'}
              </span>
            </span>
          </>
        )}
        {!tasks.length && (
          <span className="brief-count mono">
            {mrrGap > 0 ? money(mrrGap) + ' to month target' : 'Month target met'}
            {week ? ' · ' + (week.left < 0 ? 'Over ' + money(-week.left) : money(week.left) + ' week left') : ''}
          </span>
        )}
      </button>
      {show && (
        <Sheet title="Daily brief" onClose={() => setShow(false)}>
          <div className="stack">
            <p className="mono">{fullDate(s.date)}</p>
            {!next && <h3>{headline}</h3>}
            {activeProtection(s) && <p>Keep space for family and recovery.</p>}
            <div className="brief-ai-box stack">
              <div className="between">
                <strong>AI Daily Brief</strong>
                <button className="btn" type="button" disabled={aiBusy} onClick={() => void generateBrief()}>
                  <Sparkles size={16} aria-hidden />
                  {aiBusy ? 'Generating…' : aiBrief ? 'Refresh' : 'Generate'}
                </button>
              </div>
              {aiErr && (
                <p className="error" role="alert">
                  {aiErr}
                </p>
              )}
              {aiBrief && (
                <div className="stack">
                  <p>{aiBrief.message}</p>
                  {aiBrief.brief && (
                    <dl className="pilot-brief-grid">
                      <div>
                        <dt>Overdue items</dt>
                        <dd>{aiBrief.brief.overdueSummary}</dd>
                      </div>
                      <div>
                        <dt>Calendar & meetings</dt>
                        <dd>{aiBrief.brief.meetingsSummary}</dd>
                      </div>
                      {aiBrief.brief.inboxSummary && (
                        <div>
                          <dt>Inbox highlights</dt>
                          <dd>{aiBrief.brief.inboxSummary}</dd>
                        </div>
                      )}
                      <div>
                        <dt>Revenue targets</dt>
                        <dd>{aiBrief.brief.revenueSummary}</dd>
                      </div>
                    </dl>
                  )}
                  {!!aiBrief.brief?.nextSteps.length && (
                    <div className="pilot-brief-steps">
                      <small className="muted">Suggested next steps</small>
                      <ul>
                        {aiBrief.brief.nextSteps.map((step) => (
                          <li key={step}>{step}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
              {!aiBrief && !aiErr && !aiBusy && (
                <p className="muted">
                  Summarize overdue items, scheduled client meetings, and revenue target pacing into a focused plan.
                </p>
              )}
            </div>
            {todo.map((o) => (
              <div key={o.id} className="between brief-line" data-next={next?.id === o.id}>
                <PillarIcon pillar={fields(s, o).pillar} standalone size={20} />
                <span className="brief-item">
                  {next?.id === o.id ? <strong>{fields(s, o).title}</strong> : fields(s, o).title}
                  {next?.id === o.id && fields(s, o).notes && <span className="muted">{fields(s, o).notes}</span>}
                </span>
                <span className="mono">
                  {o.timing.kind === 'timed' ? clock(o.timing.startMinute) : 'All day'}
                </span>
              </div>
            ))}
            <p>
              Household cash · {cash === null ? 'Opening balance missing' : money(cash)} · {bills.length}{' '}
              unpaid {bills.length === 1 ? 'bill' : 'bills'}
            </p>
            {forecast.firstShortfall && (
              <p className="error">Projected shortfall · {money(forecast.firstShortfall.amountCents)}</p>
            )}
            <div className="brief-actions">
              <button
                className="btn primary"
                onClick={() => {
                  setShow(false)
                  openPilot('daily')
                }}
              >
                Open Co-Pilot
              </button>
              <button
                className="btn"
                onClick={() => {
                  setShow(false)
                  openCapture()
                }}
              >
                Capture
              </button>
              <button
                className="btn"
                onClick={() => {
                  setShow(false)
                  openResult()
                }}
              >
                Log MRR
              </button>
            </div>
            <p className="muted">
              {outstanding(s).length} earlier {outstanding(s).length === 1 ? 'task' : 'tasks'} still open.
            </p>
          </div>
        </Sheet>
      )}
    </section>
  )
}

function Household() {
  const { s, selectDate } = usePlanner()
  const { openBudget } = useTools()
  const { cash, outstanding: bills, forecast } = summary(s)
  const upcoming = markers(s).filter(
    (r) => !r.settled && r.date >= s.date && dayNumber(r.date) - dayNumber(s.date) <= 7,
  )
  const due = forecast.firstShortfall
  return (
    <section className="panel stack rv" aria-label="Household">
      <div className="between">
        <h2>Household</h2>
        <PillarIcon pillar="budget" size={24} />
      </div>
      <button className="rv-link" onClick={() => openBudget({ kind: 'cash' })}>
        <span>
          {cash === null ? 'Set opening cash' : 'Cash · ' + money(cash)}
          <small>
            {cash === null ? 'Balance unknown · ' : ''}
            {bills.length} unpaid {bills.length === 1 ? 'bill' : 'bills'} · {new Date(s.date + 'T12:00:00Z').toLocaleDateString('en-GB', {month: 'short', year: 'numeric', timeZone: deviceTimeZone()})}
          </small>
        </span>
        <ChevronRight size={18} />
      </button>
      {due && (
        <p role="status" className="error">
          Forecast shortfall · {money(due.amountCents)} ·{' '}
          {due.date === 'opening' ? 'opening balance' : prettyDate(due.date)}
        </p>
      )}
      {upcoming.slice(0, 3).map((r) => (
        <button
          className="rv-link"
          key={r.id}
          onClick={() => {
            selectDate(r.date)
            openBudget({ kind: r.kind, id: r.id })
          }}
        >
          <span>
            {r.label}
            <small>
              {r.kind === 'bill' ? 'Due' : 'Expected'} {prettyDate(r.date)} ·{' '}
              {r.amountCents === null ? 'Amount unknown' : money(r.amountCents)}
            </small>
          </span>
          <ChevronRight size={18} />
        </button>
      ))}
      {!upcoming.length && <p>No unsettled dates in the next seven days.</p>}
      {upcoming.length > 3 && (
        <button className="btn" onClick={() => openBudget({ kind: 'monthly' })}>
          See all commitments
        </button>
      )}
    </section>
  )
}

export default function Today() {
  const { s, notify, selectDate } = usePlanner()
  const launch = useCallback(
    (action: 'capture' | 'mrr' | 'expense') => {
      const button = document.querySelector<HTMLButtonElement>(
        action === 'capture' ? '[data-capture]' : action === 'expense' ? '[data-quick-expense]' : '[data-log-result]',
      )
      if (button) button.click()
      else notify('Capture is unavailable during 2027 review.')
    },
    [notify],
  )
  useLaunchShortcut(launch)
  const active = s.phase === 'active'
  const isToday = s.date === s.today
  const missed = outstanding(s).length
  const current = dayEntries(s)
  const goal = replayGoal(s.data.goalResults, s.ownerId, s.today)
  const cash = weekly(s)
  const momentum = momentumSummary(s)
  const visible = defaultOrder.filter((id) => id !== 'vision' && (id !== 'outstanding' || !!missed))
  const order = visibleOrder(s.layouts[s.date], visible)
  const cards: Partial<Record<SectionId, ReactNode>> = {
    score: <Score />,
    funds: <Funds />,
    quick: (
      <div className="stack">
        <div className="quick">
          <AddAction />
          <ResultButton />
          <QuickExpense className="btn" />
        </div>
        <FastCapture />
      </div>
    ),
    actions: <Actions />,
    commitments: <Commitments />,
    outstanding: <Outstanding />,
    focus: <Focus />,
    week: <Week />,
    household: <Household />,
    brief: <Brief />,
    review: <Review />,
    momentum: <Momentum />,
  }
  const title =
    s.phase === 'preview'
      ? 'Planning 2027'
      : s.phase === 'review'
        ? '2027 review'
        : isToday
          ? 'Today'
          : prettyDate(s.date)
  return (
    <div className="today">
      <header className="today-heading">
        <div className="between">
          <h1>{title}</h1>
          <Editor
            visible={visible}
            summaries={{
              score: money(goal.mrrCents) + ' · ' + goal.activeClients + ' clients',
              funds: cash ? balanceText(cash.left) : 'No budget set',
              actions: current.filter((o) => fields(s, o).action).length + ' scheduled',
              outstanding: missed + ' still open',
              momentum: momentum.percent === null ? 'No committed days yet' : momentum.percent + '%',
            }}
          />
        </div>
        <div className="day-subtitle">
          {fullDate(active ? s.date : localDate(s.now))}
          {(!active || isToday) && <span> · {localTime(s.now)} {timeZoneLabel(s.now)}</span>}
        </div>
        {(!isToday || !active || activeProtection(s)) && (
          <div className="day-flags">
            {!active && (
              <span>
                <CalendarDays size={15} />
                {s.phase === 'preview' ? 'Planning preview' : 'Reviewing'} · {fullDate(s.date)}
              </span>
            )}
            {activeProtection(s) && (
              <span>{s.date >= '2027-12-15' ? 'Hold & Protect · ' : ''}Family & Recovery</span>
            )}
            {!isToday && (
              <button onClick={() => selectDate(s.today)}>{active ? 'Back to today' : 'Reset date'}</button>
            )}
          </div>
        )}
      </header>
      <div className="today-grid">
        {order.map((id, i) => (
          <div
            data-section={id}
            key={id}
            className={
              (i === 0 && id === 'score' && order[1] === 'funds') ||
              (i === 1 && id === 'funds' && order[0] === 'score')
                ? 'paired'
                : ''
            }
          >
            {cards[id]}
          </div>
        ))}
        <AISchedulerPanel />
        <div className="paired">
          <LiveCalendarPanel selectedDate={s.date} />
          <LiveGmailPanel />
        </div>
      </div>
    </div>
  )
}
