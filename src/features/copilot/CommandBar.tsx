'use client'
import { useRef, useState, useLayoutEffect } from 'react'
import { ArrowUpRight, Clipboard, HardDrive, Plus, CalendarRange, ChevronRight, Sparkles } from 'lucide-react'
import { usePlanner } from '@/session/Provider'
import { PillarIcon } from '@/ui/PillarIcon'
import { Sheet } from '@/ui/Sheet'
import { clock, money, prettyDate, deviceTimeZone, timeZoneLabel } from '@/ui/format'
import { useTools, type PilotMode } from '@/shell/Tools'
import { navigate } from '@/shell/navigation'
import { dayEntries, fields } from '../today/calendar'
import { summary, weekly } from '../budget/selectors'
import { gaps, generate, interpret, openings, prompt, sample, unavailable } from './planning'
import { preparePilot, message, parse, type Pending } from './proposals'
import ReviewChanges from './ReviewChanges'
import { Recall } from './Recall'
import { isQuestion } from './recall'
import { useNode, type Gate, type Send } from './node/useNode'
import { NodePortrait } from './node/Artwork'
import { answer, canAnswer } from './answers'
import { askNodeAI, collectDailySignals, type NodeAIReply } from './ai'
import { useLiveWorkspace } from '@/lib/WorkspaceContext'
import { dayNumber, plannerDate } from '@/contract/calendar'
import './pilot.css'

const examples = [
  sample,
  'Add prospect audit tomorrow 5pm',
  'Reallocate R100 from Fuel to Groceries',
  'Can a 20-minute call fit after the last LAIS task?',
  'What gaps are left to reach my targets?',
]
const questions = [
  'How much did we spend at Checkers this month?',
  'Which salary arrived?',
  'What is left after insurance?',
  'Can we afford R800 this week?',
]
type Props = { mode: PilotMode; onClose: () => void; gate: Gate; introduce: boolean }

export default function CommandBar({ mode, onClose, gate, introduce }: Props) {
  const { node, portrait } = useNode(gate)
  const [dirty, setDirty] = useState({ text: false, bridge: false, month: false, review: false })
  const [greeting, greet] = useState(introduce)
  const [submitted, setSubmitted] = useState<{ query: string; send: Send } | null>(null)
  const [reviewOption, setReviewOption] = useState<{ send: Send } | null>(null)
  const [copying, setCopying] = useState(false)
  const retryFrame = useRef<number | null>(null)
  function cancelRetry() {
    if (retryFrame.current !== null) cancelAnimationFrame(retryFrame.current)
    retryFrame.current = null
  }
  useLayoutEffect(() => cancelRetry, [])
  function begin() {
    cancelRetry()
    greet(false)
    setCopying(false)
    return node.begin()
  }
  function inputFocus() {
    cancelRetry()
    setCopying(false)
    node.input()
  }
  const { s, selectDate, cloudSync } = usePlanner()
  const { calendar, gmail } = useLiveWorkspace()
  const reply = submitted ? answer(s, submitted.query) : null
  const { openCapture, openResult, openBudget, openReview } = useTools()
  const [scope, setScope] = useState<PilotMode>(mode)
  const [bridge, setBridge] = useState(false)
  const [text, setText] = useState('')
  // The decision lifetime is independent of the optional NODE renderer.
  const decision = useRef<AbortController | null>(null)
  function retireDecision() {
    decision.current?.abort()
    decision.current = null
    aiAbort.current?.abort()
    aiAbort.current = null
    briefAbort.current?.abort()
    briefAbort.current = null
  }
  useLayoutEffect(() => retireDecision, [])
  const [pending, setPending] = useState<{ draft: Pending; send: Send; signal: AbortSignal } | null>(null)
  const [request, setRequest] = useState('')
  const [question, setQuestion] = useState('')
  const [turn, setTurn] = useState(0)
  const [error, setError] = useState('')
  const [monthError, setMonthError] = useState('')
  const [aiLoading, setAiLoading] = useState(false)
  const [aiReply, setAiReply] = useState<NodeAIReply | null>(null)
  const [aiError, setAiError] = useState('')
  const [briefReply, setBriefReply] = useState<NodeAIReply | null>(null)
  const [briefLoading, setBriefLoading] = useState(false)
  const [briefError, setBriefError] = useState('')
  const aiAbort = useRef<AbortController | null>(null)
  const briefAbort = useRef<AbortController | null>(null)
  const [copied, setCopied] = useState('')
  const [redacted, setRedacted] = useState<string | null>(null)
  const [raw, setRaw] = useState('')
  const pasted = useRef<HTMLTextAreaElement>(null)
  const validate = useRef<HTMLButtonElement>(null)
  // The new inline alert can push the focused action below the sheet viewport.
  // Keep the input, ERROR expression and keyboard position intact.
  useLayoutEffect(() => {
    if (bridge && error && validate.current === document.activeElement) {
      validate.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    }
  }, [bridge, error])
  const generatePlan = useRef<HTMLButtonElement>(null)
  const output = useRef<HTMLTextAreaElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const { mrr, clients, t, actual } = gaps(s)
  const [theme, setTheme] = useState(t.theme)
  const [priority, setPriority] = useState(t.priority)
  const slots =
    scope === 'month' || scope === 'daily' || scope === 'command' || scope === 'review' ? openings(s) : []
  const daily = dayEntries(s).filter((o) => o.status === 'open' && fields(s, o).action)
  const first = daily[0]
  const month = new Date(t.month + '-01T12:00:00Z').toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: deviceTimeZone(),
  })
  const brief = scope === 'daily' || scope === 'command'
  const signals = brief ? collectDailySignals(s) : null
  const week = brief ? weekly(s) : null
  const finance = scope === 'budget' ? summary(s) : null
  function reviewSlot() {
    if (slots.length) return slots[0]
    // A Sunday review can land on the final day of the month.
    const tomorrow = dayNumber(s.date) + 1
    if (tomorrow < 365 && s.date === s.today && !plannerDate(tomorrow).startsWith(t.month))
      return openings({ ...s, date: plannerDate(tomorrow) })[0]
  }
  const opening = scope === 'review' ? reviewSlot() : null
  // The day can change while the sheet stays open. Retire a suggestion when
  // its slot expires, without replaying a face on each clock or theme update.
  const hasOpening = !!opening
  useLayoutEffect(() => {
    if (submitted && reply?.cue === 'READY') submitted.send({ state: 'READY' })
    if (reviewOption) reviewOption.send(hasOpening ? { state: 'SUGGEST', optionBelow: true } : { state: 'READY' })
  }, [submitted, reply?.cue, reviewOption, hasOpening])
  function reset(next: PilotMode, send = begin()) {
    setReviewOption(next === 'review' ? { send } : null)
    setSubmitted(null)
    setScope(next)
    setQuestion('')
    setError('')
    setMonthError('')
    setAiReply(null)
    setAiError('')
    setAiLoading(false)
  }
  function reject() {
    retireDecision()
    node.dismiss()
    setPending(null)
    setDirty((d) => ({ ...d, review: false }))
    retryFrame.current = window.requestAnimationFrame(() => {
      retryFrame.current = null
      const target = bridge ? pasted.current : request ? input.current : generatePlan.current
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'center' })
    })
  }
  function capture() {
    onClose()
    openCapture()
  }
  function preview(draft: Pending, send: Send) {
    retireDecision()
    const controller = new AbortController()
    decision.current = controller
    setPending({ draft, send, signal: controller.signal })
    setDirty((d) => ({
      ...d,
      review: true,
      bridge: bridge ? false : d.bridge,
      month: scope === 'month' ? false : d.month,
    }))
  }
  async function generateBrief(send = begin()) {
    briefAbort.current?.abort()
    const controller = new AbortController()
    briefAbort.current = controller
    setBriefError('')
    setBriefLoading(true)
    send({ state: 'PROCESSING' })
    try {
      const result = await askNodeAI('brief', s, '', controller.signal, {
        calendarEvents: calendar.items,
        gmailMessages: gmail.items,
      })
      if (briefAbort.current !== controller) return
      setBriefLoading(false)
      setBriefReply(result)
      send({ state: 'READY' })
    } catch (e) {
      if (controller.signal.aborted || briefAbort.current !== controller) return
      setBriefLoading(false)
      send({ state: 'ERROR' })
      setBriefError(e instanceof Error ? e.message : 'Unable to generate AI daily brief right now.')
    }
  }
  async function askAI(query: string, send = begin()) {
    const trimmed = query.trim()
    if (!trimmed) return
    aiAbort.current?.abort()
    const controller = new AbortController()
    aiAbort.current = controller
    setError('')
    setAiError('')
    setAiReply(null)
    setAiLoading(true)
    send({ state: 'PROCESSING' })
    try {
      const result = await askNodeAI('ask', s, trimmed, controller.signal, {
        calendarEvents: calendar.items,
        gmailMessages: gmail.items,
      })
      if (aiAbort.current !== controller) return
      setAiLoading(false)
      setAiReply(result)
      send(result.kind === 'clarify' ? { state: 'CLARIFY' } : { state: 'READY' })
    } catch (e) {
      if (controller.signal.aborted || aiAbort.current !== controller) return
      setAiLoading(false)
      send({ state: 'ERROR' })
      setAiError(e instanceof Error ? e.message : 'Unable to reach live AI right now.')
    }
  }
  function run(value: string) {
    const send = begin()
    const v = value.trim()
    setText(v)
    setError('')
    setQuestion('')
    setAiReply(null)
    setAiError('')
    setAiLoading(false)
    const local = answer(s, v)
    setReviewOption(null)
    setSubmitted(local ? { query: v, send } : null)
    setDirty((d) => ({ ...d, text: false }))
    if (local) {
      send(local.cue === 'SUGGEST' ? { state: 'SUGGEST', optionBelow: true } : { state: local.cue })
      return
    }
    if (isQuestion(v)) {
      setTurn((n) => n + 1)
      setQuestion(v)
      return
    }
    if (/^(?:plan (?:my |this )?month|month plan(?:ner)?)$/i.test(v)) {
      reset('month', send)
      return
    }
    if (/^(?:week(?:ly)?|month(?:ly)?) review$/i.test(v)) {
      onClose()
      openReview(/^week/i.test(v) ? 'week' : 'month')
      return
    }
    if (/^(?:log )?(mrr|result)\b/i.test(v)) {
      onClose()
      openResult()
      return
    }
    try {
      preview(preparePilot(s, interpret(s, v)), send)
      setRequest(v)
    } catch {
      void askAI(v, send)
    }
  }
  async function copy() {
    const send = begin()
    setCopied('')
    try {
      const content = output.current?.value
      if (!content || !navigator.clipboard) throw Error()
      const request = navigator.clipboard.writeText(content)
      setCopying(true)
      send({ state: 'PROCESSING' })
      await request
      if (!node.isCurrent(send)) return
      setCopying(false)
      send({ state: 'READY' })
      setCopied('Copied. No data was sent.')
    } catch {
      if (!node.isCurrent(send)) return
      setCopying(false)
      output.current?.select()
      node.cue('ERROR')
      setCopied('Text selected. Use your device’s Copy command.')
    }
  }
  const title = pending ? 'Review changes' : scope === 'month' ? 'AI Month Planner' : 'Co-Pilot'
  const gapReadout = (
    <div className="pilot-pair pilot-metrics">
      <div className="pilot-meter">
        <small>MRR gap</small>
        <strong className="mono">{money(mrr)}</strong>
        <small>
          <span>{money(actual.mrrCents)}</span> of <span>{money(t.mrrCents)}</span>
        </small>
      </div>
      <div className="pilot-meter">
        <small>Client gap</small>
        <strong className="mono">{clients}</strong>
        <small>
          {actual.activeClients} of {t.clients} active
        </small>
      </div>
      {scope === 'month' && (
        <div className="pilot-meter">
          <small>Open weekdays</small>
          <strong className="mono">{slots.length}</strong>
          <small>25 min each</small>
        </div>
      )}
    </div>
  )
  const warning = error && (
    <p className="error" role="alert">
      {error}
    </p>
  )
  return (
    <Sheet
      title={title}
      wide
      onClose={onClose}
      onDismiss={() => {
        retireDecision()
        cancelRetry()
        node.dismiss()
      }}
      dirty={Object.values(dirty).some(Boolean)}
      leading={<NodePortrait ref={portrait} />}
    >
      {pending ? (
        <ReviewChanges
          initial={pending.draft}
          signal={pending.signal}
          send={pending.send}
          request={request}
          onApplied={() => setDirty({ text: false, bridge: false, month: false, review: false })}
          onClose={onClose}
          back={reject}
        />
      ) : (
        <div
          className="stack pilot"
          onFocusCapture={(e) => {
            if (
              !e.target.closest('[data-recall]') &&
              e.target.matches('textarea, input[type=text], input:not([type])')
            )
              inputFocus()
          }}
          onBlurCapture={node.blur}
        >
          <div className="pilot-meta">
            <span>
              <HardDrive size={16} aria-hidden />
              {cloudSync.status === 'syncing'
                ? 'Syncing cloud'
                : cloudSync.status === 'synced'
                  ? 'Cloud synced'
                  : cloudSync.status === 'offline'
                    ? 'Offline'
                    : 'Live workspace'}
            </span>
            <time dateTime={s.date}>{prettyDate(s.date)} {s.date.slice(0, 4)} · {timeZoneLabel(s.now)}</time>
          </div>
          {greeting && <p className="pilot-note">I’m NODE. What needs your attention?</p>}
          <div className="pilot-tabs" role="group" aria-label="Processing mode">
            <button
              type="button"
              aria-pressed={!bridge}
              onClick={() => {
                if (!bridge) return
                begin()
                setBridge(false)
                setError('')
              }}
            >
              Local
            </button>
            <button
              type="button"
              aria-pressed={bridge}
              onClick={() => {
                if (bridge) return
                begin()
                setBridge(true)
                setError('')
                if (redacted === null) setRedacted(prompt(s))
              }}
            >
              Copy / Paste
            </button>
          </div>
          {bridge ? (
            <div className="stack">
              <p>
                {month} · Check your edits before sharing. The prompt includes openings, capacity, checkpoints
                and target gaps. Bank details, names, notes and photos stay out.
              </p>
              <label className="field">
                Editable planning prompt
                <textarea
                  ref={output}
                  className="pilot-json"
                  spellCheck={false}
                  rows={5}
                  value={redacted ?? ''}
                  onChange={(e) => {
                    inputFocus()
                    setDirty((d) => ({ ...d, bridge: true }))
                    setRedacted(e.target.value)
                    setCopied('')
                  }}
                />
              </label>
              <div className="pilot-actions">
                <button className="btn" onClick={copy}>
                  <Clipboard size={16} />
                  Copy prompt
                </button>
                <button className="btn ghost" onClick={() => output.current?.select()}>
                  Select text
                </button>
              </div>
              {(copying || copied) && <small role="status">{copying ? 'Copying prompt…' : copied}</small>}
              <label className="field">
                Paste JSON proposal
                <textarea
                  ref={pasted}
                  spellCheck={false}
                  autoComplete="off"
                  value={raw}
                  onChange={(e) => {
                    inputFocus()
                    setDirty((d) => ({ ...d, bridge: true }))
                    setRaw(e.target.value)
                    setError('')
                  }}
                  rows={5}
                  className="pilot-json"
                  placeholder="Paste the version 1 reply object"
                />
              </label>
              <small className="muted">Validated here · 1–100 changes · 64 KiB maximum</small>
              {warning}
              <button
                className="btn primary"
                ref={validate}
                disabled={!raw.trim()}
                onClick={() => {
                  const send = begin()
                  try {
                    preview(preparePilot(s, parse(raw), 'paste'), send)
                    setRequest('')
                    setError('')
                  } catch (e) {
                    send({ state: 'ERROR' })
                    setError(message(e))
                  }
                }}
              >
                Validate and preview
              </button>
            </div>
          ) : (
            <>
              <label className="field pilot-scope">
                Workspace
                <select
                  value={scope === 'command' ? 'daily' : scope}
                  onChange={(e) => reset(e.target.value as PilotMode)}
                >
                  <option value="daily">Daily brief</option>
                  <option value="month">Month plan</option>
                  <option value="budget">Budget</option>
                  <option value="goal">Goal gaps</option>
                  <option value="review">Review</option>
                </select>
              </label>
              {!question && !reply && brief && (
                <section className="pilot-card stack" aria-label="Daily brief">
                  <div className="between">
                    <div className="pilot-title">
                      <PillarIcon pillar={first ? fields(s, first).pillar : 'lais'} size={24} standalone />
                      <h3>
                        {first?.timing.kind === 'timed' && (
                          <span className="mono">{clock(first.timing.startMinute)} · </span>
                        )}
                        {first ? fields(s, first).title : 'No open goal actions'}
                      </h3>
                    </div>
                    <button
                      type="button"
                      className="btn"
                      disabled={briefLoading}
                      onClick={() => void generateBrief()}
                    >
                      <Sparkles size={16} aria-hidden />
                      {briefLoading ? 'Summarizing…' : briefReply ? 'Refresh brief' : 'AI brief'}
                    </button>
                  </div>
                  <div className="pilot-pair pilot-metrics">
                    <div className="pilot-meter">
                      <small>Paid MRR</small>
                      <strong className="mono">{money(actual.mrrCents)}</strong>
                      <small className="muted">Target {money(t.mrrCents)}</small>
                    </div>
                    <div className="pilot-meter">
                      <small>Overdue</small>
                      <strong className="mono">{signals?.overdue.length ?? 0}</strong>
                      <small className="muted">
                        {signals?.overdue.length ? 'Need triage' : 'All caught up'}
                      </small>
                    </div>
                    <div className="pilot-meter">
                      <small>Client meetings</small>
                      <strong className="mono">
                        {signals?.clientMeetings.filter((m) => m.date === s.date).length ?? 0}
                      </strong>
                      <small className="muted">
                        {signals?.clientMeetings.length ?? 0} in next 4 days
                      </small>
                    </div>
                    <div className="pilot-meter" data-cash="true">
                      <small>{week && week.left < 0 ? 'Week deficit' : 'Week left'}</small>
                      <strong className="mono">{week ? money(week.left) : 'No plan'}</strong>
                      <small className="muted">
                        {actual.activeClients} / {t.clients} clients
                      </small>
                    </div>
                  </div>
                  <small className="muted">
                    {daily.length} open · {money(mrr)} and {clients} {clients === 1 ? 'client' : 'clients'} to{' '}
                    {month} targets.
                    {!first && slots[0]?.date === s.date && ' Free at ' + clock(slots[0].minute) + '.'}
                  </small>
                  {briefError && (
                    <p className="error" role="alert">
                      {briefError}
                    </p>
                  )}
                  {briefLoading && (
                    <p className="muted" role="status" aria-live="polite">
                      Summarizing overdue items, calendar, inbox, and revenue targets…
                    </p>
                  )}
                  {briefReply && !briefLoading && (
                    <div className="stack pilot-brief-summary" role="status">
                      <small className="muted">NODE AI Daily Brief · Grounded on live snapshot</small>
                      <p>{briefReply.message}</p>
                      {briefReply.brief && (
                        <dl className="pilot-brief-grid">
                          <div>
                            <dt>Overdue items</dt>
                            <dd>{briefReply.brief.overdueSummary}</dd>
                          </div>
                          <div>
                            <dt>Calendar &amp; meetings</dt>
                            <dd>{briefReply.brief.meetingsSummary}</dd>
                          </div>
                          <div>
                            <dt>Inbox highlights</dt>
                            <dd>{briefReply.brief.inboxSummary}</dd>
                          </div>
                          <div>
                            <dt>Revenue targets</dt>
                            <dd>{briefReply.brief.revenueSummary}</dd>
                          </div>
                        </dl>
                      )}
                      {!!briefReply.brief?.nextSteps.length && (
                        <div className="pilot-brief-steps">
                          <small className="muted">Suggested next steps</small>
                          <ul>
                            {briefReply.brief.nextSteps.map((step) => (
                              <li key={step}>{step}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {!!briefReply.followUps.length && (
                        <div className="pilot-actions">
                          {briefReply.followUps.map((f) => (
                            <button
                              key={f}
                              type="button"
                              className="btn ghost"
                              onClick={() => {
                                setText(f)
                                run(f)
                              }}
                            >
                              {f}
                              <ChevronRight size={16} aria-hidden />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </section>
              )}
              {!question && !reply && scope === 'month' && (
                <div className="stack pilot-plan">
                  <div className="pilot-title">
                    <PillarIcon pillar="lais" size={24} standalone />
                    <h3>{month}</h3>
                  </div>
                  <p className="pilot-note">
                    Checks your full calendar, including hidden work. Review each block before scheduling.
                  </p>
                  {gapReadout}
                  <div className="pilot-pair pilot-brief-fields">
                    <label className="field">
                      Month theme
                      <input
                        value={theme}
                        maxLength={240}
                        onChange={(e) => {
                          inputFocus()
                          setDirty((d) => ({ ...d, month: true }))
                          setTheme(e.target.value)
                          setMonthError('')
                        }}
                        placeholder="e.g. Better follow-ups"
                      />
                    </label>
                    <label className="field">
                      Priority
                      <input
                        value={priority}
                        maxLength={500}
                        onChange={(e) => {
                          inputFocus()
                          setDirty((d) => ({ ...d, month: true }))
                          setPriority(e.target.value)
                          setMonthError('')
                        }}
                        placeholder="e.g. Follow up with warm leads"
                      />
                    </label>
                  </div>
                  <small className="muted">
                    {s.capacity === null
                      ? 'Daily audit limit unknown. Check your capacity.'
                      : 'Daily audit limit · ' + s.capacity}
                  </small>
                  {slots.length ? (
                    <>
                      <button
                        ref={generatePlan}
                        className="btn primary"
                        onClick={() => {
                          const send = begin()
                          try {
                            preview(preparePilot(s, generate(s, theme, priority)), send)
                            setRequest('')
                            setMonthError('')
                          } catch (e) {
                            send({ state: 'ERROR' })
                            setMonthError(message(e))
                          }
                        }}
                      >
                        <CalendarRange size={20} aria-hidden />
                        Generate month plan
                      </button>
                      <details>
                        <summary>Open slots and weekly checkpoints</summary>
                        <div className="stack">
                          <p>Times are {timeZoneLabel(s.now)}. Choose a free block from 17:00 to add a task manually.</p>
                          {t.checkpoints.length ? (
                            t.checkpoints.map((c) => (
                              <p key={c.id}>
                                {prettyDate(c.date)} · {c.label} · {c.plannedAudits ?? 'No set'} audits
                              </p>
                            ))
                          ) : (
                            <p>Without an audit quota, the planner proposes at most one block per week.</p>
                          )}
                          {slots.map((d) => (
                            <button
                              key={d.date}
                              className="btn ghost"
                              onClick={() => {
                                selectDate(d.date)
                                capture()
                              }}
                            >
                              <span className="mono">
                                {prettyDate(d.date)} · {clock(d.minute)}
                              </span>
                              <small>{d.minutes} min busy</small>
                              <Plus size={16} aria-hidden />
                            </button>
                          ))}
                        </div>
                      </details>
                    </>
                  ) : (
                    <p role="status">{unavailable(s)}</p>
                  )}
                  {monthError && (
                    <p className="error" role="alert">
                      {monthError}
                    </p>
                  )}
                  <div className="pilot-actions">
                    <button className="btn ghost" onClick={capture}>
                      Schedule manually
                    </button>
                    <button
                      className="btn ghost"
                      onClick={() => {
                        onClose()
                        navigate('/goal')
                      }}
                    >
                      Edit checkpoints
                    </button>
                  </div>
                </div>
              )}
              <form
                className="stack pilot-compose"
                onSubmit={(e) => {
                  e.preventDefault()
                  run(text)
                }}
              >
                <label className="field">
                  Command or budget question
                  <textarea
                    ref={input}
                    rows={2}
                    maxLength={1600}
                    value={text}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={scope === 'budget' ? questions[0] : 'Add prospect audit tomorrow 5pm'}
                    onChange={(e) => {
                      inputFocus()
                      setDirty((d) => ({ ...d, text: !!e.target.value.trim() }))
                      setText(e.target.value)
                      setError('')
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        if (text.trim()) run(text)
                      }
                    }}
                  />
                </label>
                <div className="pilot-actions">
                  <button className="btn primary" type="submit" disabled={!text.trim() || aiLoading}>
                    {canAnswer(text) || isQuestion(text) ? 'Ask locally' : 'Preview'}
                    <ArrowUpRight size={16} />
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={!text.trim() || aiLoading}
                    onClick={() => void askAI(text)}
                  >
                    <Sparkles size={16} />
                    {aiLoading ? 'Thinking…' : 'Ask AI'}
                  </button>
                  <button type="button" className="btn ghost" onClick={capture}>
                    <Plus size={16} />
                    Quick capture
                  </button>
                </div>
              </form>
              {warning}
              {aiError && (
                <p className="error" role="alert">
                  {aiError}
                </p>
              )}
              {aiLoading && (
                <div className="stack pilot-answer" role="status" aria-live="polite">
                  <p className="muted">NODE AI is checking your snapshot…</p>
                </div>
              )}
              {aiReply && !aiLoading && (
                <div className="stack pilot-answer" role="status">
                  <div className="between">
                    <small className="muted">NODE AI · Grounded on current snapshot</small>
                  </div>
                  <p style={{ whiteSpace: 'pre-line' }}>{aiReply.message}</p>
                  {!!aiReply.followUps.length && (
                    <div className="pilot-actions">
                      {aiReply.followUps.map((f) => (
                        <button
                          key={f}
                          type="button"
                          className="btn ghost"
                          onClick={() => {
                            setText(f)
                            run(f)
                          }}
                        >
                          {f}
                          <ChevronRight size={16} aria-hidden />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {reply ? (
                <div className="stack pilot-answer">
                  <p role={reply.cue === 'ERROR' ? 'alert' : 'status'}>{reply.text}</p>
                  {reply.action === 'ledger' && (
                    <button
                      className="btn"
                      onClick={() => {
                        onClose()
                        openBudget({ kind: 'weekly' })
                      }}
                    >
                      Check transactions
                    </button>
                  )}
                  {reply.action === 'result' && (
                    <button
                      className="btn"
                      onClick={() => {
                        onClose()
                        openResult()
                      }}
                    >
                      Log result separately
                    </button>
                  )}
                </div>
              ) : question ? (
                <Recall key={turn} query={question} onClose={onClose} onCue={node.cue} />
              ) : (
                <>
                  {scope === 'goal' && (
                    <div className="stack pilot-card">
                      <h3 className="pilot-title">
                        <PillarIcon pillar="lais" size={24} standalone />
                        {month} target gaps
                      </h3>
                      {gapReadout}
                      <p>
                        Gaps compare recorded results with the cumulative month target. Actions, salaries and
                        transfers leave both numbers unchanged.
                      </p>
                      <button
                        className="btn"
                        onClick={() => {
                          onClose()
                          openResult()
                        }}
                      >
                        Log result separately
                      </button>
                      <button
                        className="btn ghost"
                        onClick={() => {
                          onClose()
                          navigate('/goal')
                        }}
                      >
                        Check pace and targets
                      </button>
                    </div>
                  )}
                  {finance && (
                    <div className="stack pilot-card" data-cash="true">
                      <h3 className="pilot-title">
                        <PillarIcon pillar="budget" size={24} standalone />
                        {month} household
                      </h3>
                      <div className="pilot-pair pilot-metrics">
                        <div className="pilot-meter">
                          <small>Net spending</small>
                          <strong className="mono">{money(finance.spent - finance.refunded)}</strong>
                        </div>
                        <div className="pilot-meter">
                          <small>Open bills</small>
                          <strong className="mono">{money(finance.unpaid)}</strong>
                        </div>
                      </div>
                      <p>
                        Runway ·{' '}
                        {finance.runway.selected.state === 'months'
                          ? finance.runway.selected.months.toFixed(1) + ' months'
                          : finance.runway.selected.state === 'covered'
                            ? 'Essentials covered in this scenario'
                            : 'More information needed'}
                      </p>
                      <button
                        className="btn ghost"
                        onClick={() => {
                          onClose()
                          openBudget({ kind: 'cash' })
                        }}
                      >
                        Check cash and commitments
                      </button>
                    </div>
                  )}
                  {scope === 'review' && (
                    <div className="stack pilot-card">
                      <h3>Five-minute review</h3>
                      <p>
                        {opening
                          ? 'Next opening · ' + prettyDate(opening.date) + ' at ' + clock(opening.minute)
                          : unavailable(s)}
                      </p>
                      <div className="pilot-actions">
                        <button
                          className="btn"
                          onClick={() => {
                            onClose()
                            openReview('week')
                          }}
                        >
                          Weekly review
                        </button>
                        <button
                          className="btn"
                          onClick={() => {
                            onClose()
                            openReview('month')
                          }}
                        >
                          Monthly review
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
              <div className="pilot-examples">
                <h3>Try a local command</h3>
                {(scope === 'budget' ? [...questions, ...examples] : [...examples, ...questions]).map((v) => (
                  <button
                    key={v}
                    onClick={() => {
                      setText(v)
                      input.current?.focus()
                      run(v)
                    }}
                  >
                    {v}
                    <ChevronRight size={18} aria-hidden />
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </Sheet>
  )
}
