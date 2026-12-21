'use client'

import { useId, useState, type FormEvent, type ReactNode } from 'react'
import {
  CalendarClock,
  Check,
  ChevronRight,
  ChevronDown,
  CirclePause,
  CirclePlay,
  History,
  ListChecks,
  Pencil,
  Play,
  Plus,
  Shield,
  SlidersHorizontal,
  Timer,
  Trash2,
  X,
} from 'lucide-react'
import { dayNumber, isLightDay, mondayWeekday, plannerDate } from '@/contract/calendar'
import type {
  DateKey,
  DayProtection,
  EntryFields,
  Occurrence,
  Pillar,
  SeriesScope,
  Weekday,
} from '@/types/planner'
import type { Session } from '@/session/model'
import { usePlanner } from '@/session/Provider'
import { PillarIcon, pillarLabels } from '@/ui/PillarIcon'
import { Sheet } from '@/ui/Sheet'
import { prettyDate as labelDay, clock, deviceTimeZone, timeZoneLabel } from '@/ui/format'
import {
  ReviewRequired,
  activeProtection,
  beginFocus,
  currentFocus,
  dayEntries,
  draftTiming,
  elapsed,
  fields,
  momentumSummary,
  outstanding,
  removeEntry,
  saveEntry,
  setProtection,
  suggestTime,
  toggleEntry,
  triage,
  triageDate,
  undoCalendar,
  updateFocus,
  type EntryInput,
} from './calendar'
import './daily.css'

const actions = { audit: 'Audit', pitch: 'Pitch', prototype: 'Prototype Wedge', other: 'Other' }
const kinds = {
  task: 'Task',
  appointment: 'Appointment',
  milestone: 'Milestone',
  routine: 'Routine',
  boundary: 'Boundary',
}
const reasons = {
  leave: 'Leave',
  recovery: 'Recovery',
  emergency: 'GP Tyres emergency',
  unavailable: 'Unavailable',
}
const weekdays = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']
const dates = { min: '2027-01-01', max: '2027-12-31' }
const auditFormat = new Intl.DateTimeFormat('en-ZA', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: deviceTimeZone(),
  hour12: false,
})
const minuteOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(-2))
const showTime = (o: Occurrence) => (o.timing.kind === 'timed' ? clock(o.timing.startMinute) : 'All day')
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Please check the entry and try again.')

function initialValues(s: Session, o?: Occurrence) {
  const old = o ? fields(s, o) : null
  const t = o?.timing
  const date = o?.startDate ?? s.date
  const time = t?.kind === 'timed' ? t.startMinute : suggestTime(s, date)
  const duration =
    t?.kind === 'timed'
      ? 1440 * (dayNumber(t.endDate) - dayNumber(t.startDate)) + t.endMinute - t.startMinute
      : 25
  return {
    title: old?.title ?? '',
    pillar: old?.pillar ?? 'lais',
    notes: old?.notes ?? '',
    kind: old?.kind ?? 'task',
    action: old?.action ?? ('other' as NonNullable<EntryFields['action']>),
    busy: old?.busy ?? time !== null,
    heavy: old?.heavy ?? false,
    date,
    time: clock(time ?? 17 * 60),
    duration: String(duration),
    allDay: t ? t.kind === 'allDay' : time === null,
    last: o?.endDate ?? date,
    repeat: false,
    until: plannerDate(Math.min(dayNumber(date) + 28, 364)),
    weekdays: [mondayWeekday(date)],
    scope: 'one' as SeriesScope,
    commit: false,
  }
}

function PillarName({ pillar }: { pillar: Pillar }) {
  return (
    <span className="da-pillar">
      <PillarIcon pillar={pillar} size={20} />
      {pillarLabels[pillar]}
    </span>
  )
}

function HistoryPanel({ s, o }: { s: Session; o: Occurrence }) {
  const records = s.data.entryHistory.filter((h) => h.occurrenceId === o.id).reverse()
  const promises = s.data.commitments.filter((c) => c.occurrenceId === o.id && !c.voidedAt && !c.deletedAt)
  return (
    <details className="da-details">
      <summary>
        <History size={17} />
        Entry history
        <ChevronDown size={16} />
      </summary>
      <div className="da-stack">
        <p className="da-note">Original slot · {o.originalDate ? labelDay(o.originalDate) : 'Undated'}</p>
        <p className="da-note">Commitments · {promises.map((c) => labelDay(c.date)).join(', ') || 'None'}</p>
        {records.map((h) => (
          <div className="da-spread da-event" key={h.id}>
            <span>
              {h.kind}
              {h.triage && ' · ' + (h.triage === 'nextWeek' ? 'next week' : h.triage)}
              {h.after.startDate && ' · ' + labelDay(h.after.startDate)}
            </span>
            <time dateTime={h.effectiveAt}>{auditFormat.format(new Date(h.effectiveAt))}</time>
          </div>
        ))}
      </div>
    </details>
  )
}

/** Bind Undo to this operation, including every affected member of a repeat. */
function useCalendarAction() {
  const { commit } = usePlanner()
  return async (label: string, apply: (d: Session) => void, check = false, inline = false) => {
    let operation = ''
    return await commit(
      label,
      (d) => {
        operation = d.opId
        apply(d)
      },
      { kind: check ? 'check' : 'neutral', throwOnError: inline, undo: (d) => undoCalendar(d, operation) },
    )
  }
}

export function EditSheet({
  occurrence: o,
  close,
  reviewMove,
}: {
  occurrence?: Occurrence
  close: () => void
  reviewMove?: ReactNode
}) {
  const { s, selectDate } = usePlanner()
  const apply = useCalendarAction()
  const formId = useId()
  const [initial] = useState(() => initialValues(s, o))
  const [v, set] = useState(initial)
  const [issue, setIssue] = useState('')
  const [review, setReview] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [customTime, setCustomTime] = useState(!!o)
  const series = !!o && s.data.entries.some((e) => e.id === o.entryId && e.repeat)
  const classified = v.kind === 'task' && v.pillar === 'lais'
  const valid = !!v.date && v.date >= dates.min && v.date <= dates.max
  const committed =
    o &&
    v.scope === 'one' &&
    s.data.commitments.some(
      (c) => c.occurrenceId === o.id && c.date === v.date && !c.voidedAt && !c.deletedAt,
    )
  const canCommit = classified && s.phase !== 'review' && valid && v.date >= s.today
  const locked =
    s.phase === 'review' || (!!o && (o.status !== 'open' || currentFocus(s)?.occurrenceId === o.id))
  const change = (patch: Partial<typeof v>) => {
    set({ ...v, ...patch })
    setIssue('')
    setReview(false)
    setDeleting(false)
  }
  function chooseDate(date: DateKey) {
    const next: Partial<typeof v> = { date }
    if (date && date >= dates.min && date <= dates.max) {
      if (v.last === v.date || v.last < date) next.last = date
      if (!v.repeat) {
        next.weekdays = [mondayWeekday(date)]
        next.until = plannerDate(Math.min(dayNumber(date) + 28, 364))
      }
      if (!customTime) {
        const suggested = suggestTime(s, date)
        next.allDay = suggested === null
        next.time = clock(suggested ?? 17 * 60)
        next.busy = suggested !== null
      }
    }
    change(next)
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    try {
      if (deleting && o) {
        if (await apply('Entry removed', (d) => removeEntry(d, o, v.scope), false, true)) close()
        return
      }
      if (!v.title.trim()) {
        const input = e.currentTarget.elements.namedItem('title')
        if (input instanceof HTMLInputElement) input.focus()
        throw new Error('Give this entry a title.')
      }
      if (v.repeat && !v.weekdays.includes(mondayWeekday(v.date)))
        throw new Error('Include the first weekday in the repeat.')
      const input: EntryInput = {
        title: v.title.trim(),
        pillar: v.pillar,
        notes: v.notes.trim(),
        kind: v.kind,
        action: classified ? v.action : null,
        busy: v.busy,
        heavy: v.heavy,
        timing: v.allDay
          ? { kind: 'allDay', startDate: v.date, endDate: v.last }
          : draftTiming(v.date, minuteOf(v.time), Number(v.duration)),
        repeat: v.repeat ? { weekdays: v.weekdays, until: v.until } : null,
        scope: v.scope,
        commit: !!(canCommit && !committed && v.commit),
        approved: review,
      }
      const saved = await apply(
        o ? 'Changes saved' : 'Saved for ' + labelDay(v.date),
        (d) => saveEntry(d, input, o),
        false,
        true,
      )
      if (saved) {
        close()
        if (s.date !== v.date) selectDate(v.date)
      }
    } catch (error) {
      setIssue(errorText(error))
      setReview(error instanceof ReviewRequired)
    }
  }
  // Keep a single history layer when a move needs a manually chosen slot.
  if (reviewMove)
    return (
      <Sheet title="Review move" onClose={close}>
        {reviewMove}
      </Sheet>
    )
  const title = o ? 'Edit entry' : 'Quick capture'
  return (
    <Sheet
      title={title}
      dirty={v !== initial}
      onClose={close}
      footer={
        <div className="da-spread da-save">
          {locked ? (
            <button type="button" className="btn" onClick={close}>
              Done
            </button>
          ) : (
            <>
              {deleting ? (
                <button className="btn" type="button" onClick={() => setDeleting(false)}>
                  Keep
                </button>
              ) : o ? (
                <button
                  className="btn ghost danger"
                  type="button"
                  onClick={() => {
                    setDeleting(true)
                    setIssue('')
                  }}
                >
                  <Trash2 size={16} />
                  Delete
                </button>
              ) : (
                <button type="button" className="btn ghost" onClick={close}>
                  Cancel
                </button>
              )}
              <button type="submit" form={formId} className={deleting ? 'btn danger' : 'btn primary'}>
                {deleting ? 'Confirm delete' : review ? 'Keep anyway' : o ? 'Save changes' : 'Save ' + v.kind}
              </button>
            </>
          )}
        </div>
      }
    >
      <form id={formId} className="da-stack da-editor" autoComplete="off" onSubmit={save}>
        {locked && (
          <p className="da-note">
            {s.phase === 'review'
              ? 'The 2027 calendar is closed.'
              : o?.status === 'completed'
                ? 'Reopen this entry before changing it.'
                : 'Close the focus timer before making changes.'}
          </p>
        )}
        <fieldset disabled={locked || deleting} className="da-stack">
          <label className="field">
            Title
            <input
              name="title"
              aria-invalid={!v.title.trim() && !!issue}
              required
              placeholder="What needs doing?"
              maxLength={140}
              value={v.title}
              onChange={(e) => change({ title: e.target.value })}
            />
          </label>
          {issue && !v.title.trim() && <p role="alert" className="error">{issue}</p>}
          <fieldset>
            <legend className="da-label">Pillar</legend>
            <div className="da-options">
              {(Object.keys(pillarLabels) as Pillar[]).map((p) => (
                <label key={p}>
                  <input
                    type="radio"
                    name="pillar"
                    value={p}
                    checked={v.pillar === p}
                    onChange={() => change({ pillar: p, commit: false })}
                  />
                  <PillarName pillar={p} />
                </label>
              ))}
            </div>
          </fieldset>
          <div className="da-pair">
            <label className="field">
              Type
              <select
                name="kind"
                value={v.kind}
                onChange={(e) => {
                  const kind = e.target.value as EntryFields['kind']
                  change({
                    kind,
                    busy:
                      kind !== 'milestone' && (!v.allDay || kind === 'boundary' || kind === 'appointment'),
                    commit: false,
                  })
                }}
              >
                {Object.entries(kinds).map(([key, title]) => (
                  <option key={key} value={key}>
                    {title}
                  </option>
                ))}
              </select>
            </label>
            {classified && (
              <label className="field">
                Action
                <select
                  name="action"
                  value={v.action}
                  onChange={(e) => change({ action: e.target.value as typeof v.action })}
                >
                  {Object.entries(actions).map(([key, title]) => (
                    <option key={key} value={key}>
                      {title}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className="da-pair">
            <label className="field">
              Date
              <input
                name="date"
                type="date"
                required
                {...dates}
                value={v.date}
                onChange={(e) => chooseDate(e.target.value as DateKey)}
              />
            </label>
            {v.allDay ? (
              <label className="field">
                Through
                <input
                  name="last"
                  type="date"
                  required
                  min={v.date || dates.min}
                  max={dates.max}
                  value={v.last}
                  onChange={(e) => change({ last: e.target.value as DateKey })}
                />
              </label>
            ) : (
              <label className="field">
                <span>Time · {timeZoneLabel()} {v.time && <span className="mono" aria-hidden> · {v.time}</span>}</span>
                <input
                  name="time"
                  type="time"
                  required
                  value={v.time}
                  onChange={(e) => {
                    setCustomTime(true)
                    change({ time: e.target.value })
                  }}
                />
              </label>
            )}
          </div>
          <div className="da-pair">
            <label className="da-tick">
              <input
                name="allDay"
                type="checkbox"
                checked={v.allDay}
                onChange={(e) => {
                  setCustomTime(true)
                  change({
                    allDay: e.target.checked,
                    busy:
                      v.kind !== 'milestone' &&
                      (!e.target.checked || v.kind === 'appointment' || v.kind === 'boundary'),
                  })
                }}
              />
              All day
            </label>
            {!v.allDay && (
              <label className="da-duration">
                Duration
                <input
                  aria-label="Duration in minutes"
                  type="number"
                  name="duration"
                  value={v.duration}
                  inputMode="numeric"
                  required
                  min="1"
                  max="525600"
                  onChange={(e) => change({ duration: e.target.value })}
                />{' '}
                min
              </label>
            )}
          </div>
          {(v.allDay || !v.busy || !v.time) && (
            <p className="da-note">
              {v.allDay ? (v.busy ? 'All day · Time blocked' : 'All day · No time reserved')
                : v.time ? 'This entry leaves the time free.' : 'Choose a start time or select All day.'}
            </p>
          )}
          {valid && activeProtection(s, v.date) && (
            <p className="da-note">Protected time · Family &amp; Recovery. Keep this block light.</p>
          )}
          {series && (
            <label className="field">
              Apply changes to
              <select
                name="scope"
                value={v.scope}
                onChange={(e) => change({ scope: e.target.value as SeriesScope, commit: false })}
              >
                <option value="one">This occurrence</option>
                {!o?.exception && (
                  <>
                    <option value="fromHere">This and future occurrences</option>
                    <option value="series">Whole series</option>
                  </>
                )}
              </select>
              <span className="da-note">Completed entries and individual exceptions stay in place.</span>
            </label>
          )}
          {canCommit &&
            (committed ? (
              <p className="da-note">
                Already committed for {labelDay(v.date)}. Moving it retains that commitment.
              </p>
            ) : (
              <label className="da-tick">
                <input
                  name="commit"
                  type="checkbox"
                  checked={v.commit}
                  onChange={(e) => change({ commit: e.target.checked })}
                />
                {v.repeat || v.scope !== 'one' ? 'Commit to each upcoming action' : 'Commit to this action'}{' '}
                for momentum
              </label>
            ))}
          <details className="da-details">
            <summary>
              <SlidersHorizontal size={17} />
              {o ? 'Details and notes' : 'Details, notes and repeat'}
              <ChevronDown size={16} />
            </summary>
            <div className="da-stack">
              <label className="field">
                Notes
                <textarea
                  name="notes"
                  rows={2}
                  maxLength={1200}
                  placeholder="Add context or a next step"
                  value={v.notes}
                  onChange={(e) => change({ notes: e.target.value })}
                />
              </label>
              <label className="da-tick">
                <input
                  name="busy"
                  type="checkbox"
                  checked={v.busy}
                  onChange={(e) => change({ busy: e.target.checked })}
                />
                Block this time
              </label>
              {v.pillar === 'lais' && (
                <label className="da-tick">
                  <input
                    name="heavy"
                    type="checkbox"
                    checked={v.heavy}
                    onChange={(e) => change({ heavy: e.target.checked })}
                  />
                  Heavy work
                </label>
              )}
              {!o && (
                <>
                  <label className="da-tick">
                    <input
                      name="repeat"
                      type="checkbox"
                      checked={v.repeat}
                      onChange={(e) => change({ repeat: e.target.checked })}
                    />
                    Repeat weekly
                  </label>
                  {v.repeat && (
                    <>
                      <div className="da-options da-weekdays">
                        {weekdays.map((label, index) => {
                          const day = (index + 1) as Weekday
                          return (
                            <label key={day}>
                              <input
                                name="weekdays"
                                type="checkbox"
                                value={day}
                                checked={v.weekdays.includes(day)}
                                onChange={(e) =>
                                  change({
                                    weekdays: e.target.checked
                                      ? [...v.weekdays, day]
                                      : v.weekdays.filter((d) => d !== day),
                                  })
                                }
                              />
                              {label}
                            </label>
                          )
                        })}
                      </div>
                      <label className="field">
                        Repeat until
                        <input
                          name="until"
                          type="date"
                          required
                          min={v.date || dates.min}
                          max={dates.max}
                          value={v.until}
                          onChange={(e) => change({ until: e.target.value as DateKey })}
                        />
                      </label>
                    </>
                  )}
                </>
              )}
            </div>
          </details>
        </fieldset>
        {o && <HistoryPanel s={s} o={o} />}
        {deleting && (
          <p role="alert">
            Remove {v.scope === 'one' ? 'this occurrence' : 'the selected open occurrences'}? Previous
            commitments stay in your history.
          </p>
        )}
        {issue && !!v.title.trim() && (
          <div role="alert" className="da-stack">
            <p className="error">{issue}</p>
            {review && (
              <div className="da-pair">
                {!v.allDay && Number(v.duration) > 25 && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => change({ duration: '25', heavy: false })}
                  >
                    Shorten to 25 min
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  onClick={(e) => {
                    const element = e.currentTarget.form?.elements.namedItem('date')
                    if (element instanceof HTMLInputElement) element.focus()
                  }}
                >
                  Change slot
                </button>
              </div>
            )}
          </div>
        )}
      </form>
    </Sheet>
  )
}

export function AddAction({ label = 'Capture', className = 'btn' }: { label?: string; className?: string }) {
  const [open, show] = useState(false)
  const { s } = usePlanner()
  if (s.phase === 'review') return null
  return (
    <>
      <button type="button" className={className} data-capture onClick={() => show(true)}>
        <Plus size={18} />
        {label}
      </button>
      {open && <EditSheet close={() => show(false)} />}
    </>
  )
}

function canTime(s: Session, o: Occurrence) {
  return (
    s.phase === 'active' &&
    o.status === 'open' &&
    o.startDate &&
    o.endDate &&
    o.startDate <= s.today &&
    s.today <= o.endDate
  )
}

function FocusButtons({ o, close }: { o: Occurrence; close?: () => void }) {
  const { s, commit } = usePlanner()
  const [warn, setWarn] = useState(false)
  async function begin(duration: 25 | 50) {
    if (duration === 50 && activeProtection(s, s.today) && !warn) {
      setWarn(true)
      return
    }
    if (await commit('Focus started · ' + duration + ' min', (d) => beginFocus(d, o, duration))) close?.()
  }
  return (
    <div className="da-stack">
      {warn && (
        <p className="da-note" role="alert">
          This is protected time. Shorten the session or confirm a 50-minute block.
        </p>
      )}
      <div className="da-pair">
        <button className="btn primary" onClick={() => begin(25)}>
          <Play size={15} />
          Start 25 min
        </button>
        <button className="btn" onClick={() => begin(50)}>
          {warn ? 'Keep 50 min' : 'Start 50 min'}
        </button>
      </div>
    </div>
  )
}

function TimerControls({ close }: { close?: () => void }) {
  const { s, commit } = usePlanner()
  const apply = useCalendarAction()
  const [finish, decide] = useState(false)
  const timer = currentFocus(s)
  const o = s.data.occurrences.find((row) => row.id === timer?.occurrenceId)
  if (!timer || !o) return null
  const remaining = Math.ceil((timer.durationMinutes * 60_000 - elapsed(s)) / 1000)
  const paused = timer.state === 'paused'
  async function stop(done: boolean, cancel = false) {
    if (!o) return
    const stopped = done
      ? await apply(
          'Focus finished · Action completed',
          (d) => {
            updateFocus(d, 'finish')
            toggleEntry(d, o)
          },
          true,
        )
      : await commit(cancel ? 'Timer cancelled' : 'Focus finished · Entry left open', (d) =>
          updateFocus(d, cancel ? 'cancel' : 'finish'),
        )
    if (stopped) close?.()
  }
  return (
    <div className="da-stack">
      <p className="da-name">{fields(s, o).title}</p>
      <div className="da-spread da-countdown">
        <strong role="timer" className="da-timer">
          {clock(remaining)}
        </strong>
        <span className="da-note">
          {paused ? 'Paused' : 'Focus'} · {timer.durationMinutes} min
        </span>
      </div>
      {finish || !remaining ? (
        <>
          <p role="status">{remaining ? 'Finish early?' : 'Time is up.'} Did you complete the work?</p>
          <div className="da-pair">
            <button className="btn" onClick={() => stop(false)}>
              Keep open
            </button>
            <button className="btn" onClick={() => stop(true)}>
              Mark done
            </button>
            {!!remaining && (
              <button className="btn ghost" onClick={() => decide(false)}>
                Back
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="da-pair">
            <button
              className="btn"
              onClick={async () =>
                await commit(paused ? 'Timer resumed' : 'Timer paused', (d) =>
                  updateFocus(d, paused ? 'resume' : 'pause'),
                )
              }
            >
              {paused ? <CirclePlay size={18} /> : <CirclePause size={18} />}
              {paused ? 'Resume' : 'Pause'}
            </button>
            <button className="btn" onClick={() => decide(true)}>
              Finish
            </button>
          </div>
          <button className="btn ghost" onClick={() => stop(false, true)}>
            <X size={16} />
            Cancel timer
          </button>
        </>
      )}
    </div>
  )
}

export function Focus() {
  const { s } = usePlanner()
  const [choice, choose] = useState('')
  const active = currentFocus(s)
  const available =
    s.date === s.today ? dayEntries(s).filter((o) => canTime(s, o) && fields(s, o).kind === 'task') : []
  const selected = available.find((o) => o.id === choice) ?? available[0]
  return (
    <section className="panel da-stack da-focus" aria-label="Focus timer">
      <div className="da-spread">
        <h2>Focus timer</h2>
        <Timer size={20} className="muted" />
      </div>
      {active ? (
        <TimerControls key={active.id} />
      ) : selected ? (
        <>
          <label className="field">
            Choose an open task
            <select name="focus" value={selected.id} onChange={(e) => choose(e.target.value)}>
              {available.map((o) => (
                <option key={o.id} value={o.id}>
                  {fields(s, o).title}
                </option>
              ))}
            </select>
          </label>
          <FocusButtons key={selected.id} o={selected} />
        </>
      ) : (
        <p className="da-note">Start a 25 or 50 minute session on an open task for today.</p>
      )}
    </section>
  )
}

export function ActionRow({
  occurrence: o,
  focus = false,
  secondary = false,
  next = false,
}: {
  next?: boolean
  occurrence: Occurrence
  focus?: boolean
  secondary?: boolean
}) {
  const { s } = usePlanner()
  const apply = useCalendarAction()
  const [active, show] = useState<'edit' | 'focus' | null>(null)
  const f = fields(s, o)
  const done = o.status === 'completed'
  const timer = currentFocus(s)
  const timingThis = timer?.occurrenceId === o.id
  const canStart = focus && !timer && canTime(s, o)
  const editable = f.kind === 'task' || f.kind === 'routine'
  const tick = async () =>
    await apply(done ? 'Reopened · ' + f.title : 'Completed · ' + f.title, (d) => toggleEntry(d, o), !done)
  const canTick = s.phase === 'active' && !!o.startDate && (done || o.startDate <= s.today) && !timingThis
  const unavailable = timingThis
    ? 'Finish or cancel your focus timer first.'
    : s.phase === 'review'
      ? 'The 2027 calendar is closed.'
      : 'This action becomes available on its planned date.'
  return (
    <div className="da-item" data-occurrence={o.id} data-done={done} data-next={next}>
      {editable ? (
        <button
          className="da-check"
          role="checkbox"
          aria-checked={done}
          aria-label={(done ? 'Reopen ' : 'Complete ') + f.title}
          disabled={!canTick}
          title={canTick ? undefined : unavailable}
          onClick={tick}
        >
          <span>{done && <Check strokeWidth={2.5} size={15} />}</span>
        </button>
      ) : (
        <span className="da-symbol">
          <PillarIcon pillar={f.pillar} standalone size={24} />
        </span>
      )}
      <button className="da-open" aria-label={'Edit ' + f.title} onClick={() => show('edit')}>
        <span className="da-copy">
          <span className="da-name">{f.title}</span>
          {secondary ? (
            <span className="da-caption" data-captioned={editable}>
              {editable && <PillarIcon pillar={f.pillar} size={16} />}
              {pillarLabels[f.pillar]}
              {f.kind !== 'task' ? ' · ' + kinds[f.kind] : ''}
            </span>
          ) : f.notes ? (
            <span className="da-context">{f.notes}</span>
          ) : null}
        </span>
        <span className="da-time">
          {next && <span className="da-next-label">Next</span>}
          {showTime(o)}
        </span>
      </button>
      {timingThis || canStart ? (
        <button className="da-play" aria-label={'Focus on ' + f.title} onClick={() => show('focus')}>
          {timingThis ? <Timer size={22} /> : <CirclePlay size={24} />}
        </button>
      ) : (
        <button className="da-more" aria-label={'Details for ' + f.title} onClick={() => show('edit')}>
          <ChevronRight size={16} />
        </button>
      )}
      {active === 'edit' && <EditSheet occurrence={o} close={() => show(null)} />}
      {active === 'focus' && (
        <Sheet title="Focus timer" onClose={() => show(null)}>
          {timingThis ? (
            <TimerControls close={() => show(null)} />
          ) : (
            <div className="da-stack">
              <h3>{f.title}</h3>
              <p className="da-note">Only elapsed minutes count. When you finish, choose whether to mark the task done.</p>
              <FocusButtons o={o} close={() => show(null)} />
            </div>
          )}
        </Sheet>
      )}
    </div>
  )
}

function isAction(s: Session, o: Occurrence) {
  const f = fields(s, o)
  return f.pillar === 'lais' && f.kind === 'task'
}
export function Actions() {
  const { s } = usePlanner()
  const entries = dayEntries(s).filter((o) => isAction(s, o))
  const next = entries.find(o => o.status === 'open')
  const completed = entries.filter((o) => o.status === 'completed').length
  const slot = suggestTime(s)
  return (
    <section className="da-list da-actions" aria-label="North Star actions">
      <div className="da-spread">
        <h2><PillarIcon pillar="lais" size={20} /> LAIS outbound</h2>
        {!!entries.length && (
          <span className="da-count" aria-label={completed + ' of ' + entries.length + ' completed'}>
            {completed} / {entries.length}
          </span>
        )}
      </div>
      {entries.slice(0, 3).map((o) => (
        <ActionRow key={o.id} occurrence={o} next={next?.id === o.id} focus />
      ))}
      {entries.length > 3 && (
        <details className="da-details">
          <summary>
            {entries.length - 3} more {entries.length === 4 ? 'action' : 'actions'}
            <ChevronDown size={16} />
          </summary>
          {entries.slice(3).map((o) => (
            <ActionRow key={o.id} occurrence={o} next={next?.id === o.id} focus />
          ))}
        </details>
      )}
      {entries.length === 0 && (
        <div className="da-empty">
          <ListChecks size={24} />
          <p>
            {slot !== null
              ? 'A 25-minute block is open at ' + clock(slot) + '.'
              : activeProtection(s)
                ? 'Family & Recovery. Nothing is required today.'
                : 'No actions scheduled for this day.'}
          </p>
          {s.phase !== 'review' && <AddAction label="Add action" />}
        </div>
      )}
    </section>
  )
}

export function Commitments() {
  const { s } = usePlanner()
  const entries = dayEntries(s).filter((o) => !isAction(s, o))
  const important = entries.filter(
    (o) => ['family', 'dayJob'].includes(fields(s, o).pillar) || fields(s, o).kind === 'appointment',
  )
  const other = entries.filter((o) => !important.includes(o))
  const render = (o: Occurrence) => <ActionRow key={o.id} occurrence={o} secondary />
  return (
    <section className="panel da-list da-commitments" aria-label="Other commitments" data-has-entries={!!entries.length}>
      <div className="da-spread">
        <h2>Also today</h2>
        <CalendarClock size={19} className="muted" />
      </div>
      {important.map(render)}
      {other.length > 0 && (
        <details className="da-details">
          <summary>
            <span className="da-marks">
              {Array.from(new Set(other.map(o => fields(s,o).pillar))).slice(0,3).map(pillar => (
                <PillarIcon key={pillar} pillar={pillar} size={18} standalone />
              ))}
            </span>
            {other.length}{important.length ? ' more' : ''} {other.length === 1 ? 'commitment' : 'commitments'}
            <ChevronDown size={16} />
          </summary>
          {other.map(render)}
        </details>
      )}
      {!entries.length && <p className="da-note">No other commitments for {labelDay(s.date)}.</p>}
    </section>
  )
}

const destinations = { today: 'Do today', tomorrow: 'Tomorrow', nextWeek: 'Next week', drop: 'Drop' }
type Destination = keyof typeof destinations
function MissedEntry({ o }: { o: Occurrence }) {
  const { s } = usePlanner()
  const apply = useCalendarAction()
  const [move, setMove] = useState<{
    choice: Destination
    message: string
    allowed: boolean
    day: DateKey
  } | null>(null)
  const [editing, edit] = useState(false)
  const title = fields(s, o).title
  async function choose(choice: Destination, confirmed = false) {
    try {
      if (confirmed && move?.day !== s.today)
        throw new Error('The day has changed. Select a new destination.')
      const destination = choice === 'drop' ? null : triageDate(s, o, choice)
      if (choice === 'nextWeek' && !confirmed && destination) {
        setMove({
          choice,
          message: 'Next opening · ' + labelDay(destination) + ' · ' + showTime(o),
          allowed: true,
          day: s.today,
        })
        return
      }
      const label = destination ? 'Moved to ' + labelDay(destination) : 'Dropped from the queue'
      if (await apply(label, (d) => triage(d, o, choice, confirmed), false, true)) setMove(null)
    } catch (error) {
      setMove({ choice, message: errorText(error), allowed: error instanceof ReviewRequired, day: s.today })
    }
  }
  return (
    <div className="da-stack">
      <button className="da-spread da-missed" onClick={() => edit(true)}>
        <PillarIcon pillar={fields(s,o).pillar} size={20} standalone />
        <span>
          <span className="da-name">{title}</span>
          <span className="da-caption">
            {o.endDate && labelDay(o.endDate)} · {showTime(o)}
            {o.originalDate && o.originalDate !== o.startDate && ' · Originally ' + labelDay(o.originalDate)}
          </span>
        </span>
        <Pencil size={16} />
      </button>
      <div className="da-choices">
        {(Object.keys(destinations) as Destination[]).map((choice) => (
          <button
            className={choice === 'drop' ? 'btn ghost' : 'btn'}
            key={choice}
            onClick={() => choose(choice)}
          >
            {destinations[choice]}
          </button>
        ))}
      </div>
      {(move || editing) && (
        <EditSheet
          occurrence={o}
          close={() => {
            setMove(null)
            edit(false)
          }}
          reviewMove={
            move && (
              <div className="da-stack">
                <h3>{title}</h3>
                <p>{move.message}</p>
                <div className="da-spread">
                  <button
                    className="btn"
                    onClick={() => {
                      setMove(null)
                      edit(true)
                    }}
                  >
                    Change slot
                  </button>
                  {move.allowed && (
                    <button className="btn primary" onClick={() => choose(move.choice, true)}>
                      Confirm move
                    </button>
                  )}
                </div>
              </div>
            )
          }
        />
      )}
    </div>
  )
}

export function Outstanding() {
  const { s } = usePlanner()
  const open = outstanding(s)
  if (!open.length) return null
  const todayIdx = dayNumber(s.today)
  const yesterday = todayIdx > 0 ? plannerDate(todayIdx - 1) : null
  const recent = yesterday ? open.filter((o) => o.endDate === yesterday) : []
  const older = yesterday ? open.filter((o) => o.endDate !== yesterday) : open
  return (
    <section className="panel da-stack" aria-label="Outstanding work">
      <div className="da-spread">
        <h2>Outstanding work</h2>
        <span className="da-count">{open.length}</span>
      </div>
      {recent.map((o) => (
        <MissedEntry o={o} key={o.id} />
      ))}
      {!!older.length && (
        <details className="da-details">
          <summary>
            {older.length} earlier {older.length === 1 ? 'entry' : 'entries'}
            <ChevronDown size={16} />
          </summary>
          <div className="da-stack">
            {older.map((o) => (
              <MissedEntry o={o} key={o.id} />
            ))}
          </div>
        </details>
      )}
    </section>
  )
}

type Reason = DayProtection['reasons'][number]
function ProtectionSheet({ close }: { close: () => void }) {
  const { s, commit } = usePlanner()
  const [day] = useState(s.date)
  const existing = s.data.dayProtections.find((p) => p.date === day && !p.deletedAt)
  const [selected, select] = useState<readonly Reason[]>(existing?.reasons ?? [])
  const [count, setCount] = useState(!!existing?.countForMomentumAt)
  const [error, setError] = useState('')
  const protectedDay = isLightDay(day) || selected.length > 0
  const dirty =
    JSON.stringify(selected) !== JSON.stringify(existing?.reasons ?? []) ||
    count !== !!existing?.countForMomentumAt
  const save = async () => {
    try {
      if (
        await commit(
          'Protection updated · ' + labelDay(day),
          (d) => setProtection(d, day, selected, protectedDay && count),
          { throwOnError: true },
        )
      )
        close()
    } catch (e) {
      setError(errorText(e))
    }
  }
  return (
    <Sheet title={'Protect time · ' + labelDay(day)} dirty={dirty} onClose={close}>
      <div className="da-stack">
        <p className="da-note">
          {isLightDay(day)
            ? 'This is a family and recovery day. It is already excluded from momentum.'
            : 'Protect this date to exclude it from momentum and automatic suggestions.'}
        </p>
        <fieldset>
          <legend className="da-label">Reasons</legend>
          {(Object.keys(reasons) as Reason[]).map((key) => (
            <label className="da-tick" key={key}>
              <input
                type="checkbox"
                checked={selected.includes(key)}
                onChange={(e) => {
                  setError('')
                  select(e.target.checked ? [...selected, key] : selected.filter((reason) => reason !== key))
                }}
              />
              {reasons[key]}
            </label>
          ))}
        </fieldset>
        {protectedDay && (
          <label className="da-tick">
            <input
              type="checkbox"
              checked={count}
              onChange={(e) => {
                setCount(e.target.checked)
                setError('')
              }}
            />
            Count this date for momentum if I commit before starting work
          </label>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn" disabled={!dirty} onClick={save}>
          Save protection
        </button>
      </div>
    </Sheet>
  )
}

const outcomes = {
  protected: 'Protected',
  uncommitted: 'Unscheduled',
  credited: 'Completed',
  missed: 'Incomplete',
}
export function Momentum() {
  const { s } = usePlanner()
  const [sheet, show] = useState<'score' | 'protect' | null>(null)
  const m = momentumSummary(s)
  const ratio =
    m.percent === null ? 'No committed days yet' : m.credited + ' / ' + m.eligible + ' committed days'
  return (
    <section className="panel da-stack da-momentum" aria-label="Momentum">
      <div className="da-spread">
        <h2>Momentum</h2>
        <span className="da-count">14 days</span>
      </div>
      <div className="da-spread">
        {m.percent !== null && <strong className="da-timer">{m.percent}%</strong>}
        <p className="da-note">{ratio}</p>
      </div>
      {!!m.days.length && (
        <div className="da-days" aria-hidden="true" style={{gridTemplateColumns: 'repeat(' + m.days.length + ', minmax(0,1fr))'}}>
          {m.days.map((d) => (
            <span
              key={d.date}
              data-outcome={d.outcome}
              title={labelDay(d.date) + ' · ' + outcomes[d.outcome]}
            />
          ))}
        </div>
      )}
      {!!m.days.length && <div className="da-spread mono muted">
        <span>{labelDay(m.days[0].date)}</span>
        {m.days.length > 1 && <span>{labelDay(m.days[m.days.length - 1].date)}</span>}
      </div>}
      <div className="da-pair">
        <button className="btn" onClick={() => show('score')}>
          Breakdown
        </button>
        {s.date >= s.today && s.phase !== 'review' && (
          <button className="btn ghost" onClick={() => show('protect')}>
            <Shield size={16} />
            Protect time
          </button>
        )}
      </div>
      {sheet === 'protect' && <ProtectionSheet close={() => show(null)} />}
      {sheet === 'score' && (
        <Sheet title="14-day momentum" onClose={() => show(null)}>
          <div className="da-stack">
            <h3>
              {m.percent !== null && m.percent + '% · '}
              {ratio}
            </h3>
            <p className="da-note">
              Only closed local dates ({timeZoneLabel()}) count. Complete one committed North Star action on its date to earn the
              day. Moving work keeps the original commitment.
            </p>
            {!m.days.length && <p>The first day closes at midnight on 1 January.</p>}
            {m.days.map((d) => (
              <div className="da-spread da-event" key={d.date}>
                <time dateTime={d.date}>{labelDay(d.date)}</time>
                <span>
                  {outcomes[d.outcome]}
                  {d.reasons.length > 0 && (
                    <span className="da-caption">
                      {d.reasons
                        .map((r) => (r === 'light' ? 'Family & Recovery' : (reasons[r as Reason] ?? r)))
                        .join(', ')}
                      {d.outcome !== 'protected' && ' · Opted in'}
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>
        </Sheet>
      )}
    </section>
  )
}
