'use client'
import { useMemo, useRef, useLayoutEffect, useState, type FormEvent } from 'react'
import { ArrowUpRight, Check, Pencil, X, RefreshCcw } from 'lucide-react'
import { PillarIcon, pillarLabels } from '@/ui/PillarIcon'
import { clock, fullDate, money, prettyDate, timeZoneLabel } from '@/ui/format'
import { useTools } from '@/shell/Tools'
import { isActiveSheet } from '@/ui/Sheet'
import { navigate } from '@/shell/navigation'
import { usePlanner } from '@/session/Provider'
import type { ActionSuggestion, DateKey, ProposedChange } from '@/types/planner'
import { fields, draftTiming } from '../today/calendar'
import { parseCents } from '../budget/selectors'
import {
  approve,
  duration,
  fresh,
  impacts,
  message,
  occurrence,
  post,
  preparePilot,
  undoPilot,
  when,
  type Pending,
} from './proposals'
import { candidates, openings } from './planning'
import type { Send } from './node/useNode'

function Editor({
  action: a,
  update,
  onError,
}: {
  action: ActionSuggestion
  update: (a: ActionSuggestion) => void
  onError: () => void
}) {
  const { s } = usePlanner()
  const [error, setError] = useState('')
  const cats = s.data.budgetCategories.filter((c) => !c.deletedAt && !c.archived)
  const options = (
    <>
      <option value="choose">Choose category</option>
      {cats.map((c) => (
        <option key={c.id} value={c.id}>
          {c.label}
        </option>
      ))}
    </>
  )
  const day =
    a.kind === 'entry' && a.timing.kind !== 'undated'
      ? a.timing.startDate
      : a.kind === 'move'
        ? a.toDate
        : a.kind === 'expense'
          ? a.date
          : null
  const minute =
    a.kind === 'entry' && a.timing.kind === 'timed'
      ? a.timing.startMinute
      : a.kind === 'move'
        ? a.startMinute
        : null
  const durationMinutes = a.kind === 'entry' ? duration(a.timing) || 25 : 25
  const movable = a.kind === 'entry' || a.kind === 'move'
  const alternatives =
    movable && !('repeat' in a && a.repeat)
      ? openings({ ...s, date: day || s.date })
          .filter((d) => d.date !== day || d.minute !== minute)
          .sort((x, y) => Number(x.date < (day || s.date)) - Number(y.date < (day || s.date)))
          .slice(0, 3)
      : []
  const old = a.kind === 'move' ? occurrence(s, a.occurrenceId) : null
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const value = (k: string) => String(form.get(k) ?? '').trim()
    const date = value('date') as DateKey
    const [h, m] = value('time').split(':').map(Number)
    const time = value('time') ? h * 60 + m : null
    try {
      if (a.kind === 'move')
        update({ ...a, toDate: date, startMinute: time, occurrenceId: value('occurrenceId') })
      if (a.kind === 'entry')
        update({
          ...a,
          title: value('title'),
          timing: draftTiming(date, time ?? 1020, Number(value('duration'))),
        })
      if (a.kind === 'expense')
        update({
          ...a,
          merchant: value('merchant') || null,
          categoryId: value('category'),
          date,
          amountCents: parseCents(value('amount')),
        })
      if (a.kind === 'transferPlan')
        update({
          ...a,
          fromCategoryId: value('from'),
          toCategoryId: value('to'),
          amountCents: parseCents(value('amount')),
        })
      if (a.kind === 'month') update({ ...a, theme: value('theme'), priority: value('priority') })
      if (a.kind === 'review') update({ ...a, summary: value('summary') })
      setError('')
    } catch (e) {
      onError()
      setError(message(e))
    }
  }
  return (
    <form onInvalidCapture={onError} className="stack pilot-fields" onSubmit={submit}>
      {a.kind === 'entry' && (
        <label className="field">
          Task
          <input name="title" defaultValue={a.title} required maxLength={140} />
        </label>
      )}
      {a.kind === 'move' && (
        <label className="field">
          Which occurrence?
          <select name="occurrenceId" defaultValue={a.occurrenceId}>
            <option value="choose">Choose one</option>
            {candidates(s).map((o) => (
              <option key={o.id} value={o.id}>
                {fields(s, o).title} · {o.startDate}{' '}
                {o.timing.kind === 'timed' ? clock(o.timing.startMinute) : ''}
              </option>
            ))}
          </select>
        </label>
      )}
      {a.kind === 'expense' && (
        <>
          <label className="field">
            Merchant
            <input name="merchant" defaultValue={a.merchant || ''} maxLength={160} />
          </label>
          <label className="field">
            Category
            <select name="category" defaultValue={a.categoryId}>
              {options}
            </select>
          </label>
        </>
      )}
      {a.kind === 'transferPlan' && (
        <>
          <label className="field">
            From
            <select name="from" defaultValue={a.fromCategoryId}>
              {options}
            </select>
          </label>
          <label className="field">
            To
            <select name="to" defaultValue={a.toCategoryId}>
              {options}
            </select>
          </label>
        </>
      )}
      {(a.kind === 'expense' || a.kind === 'transferPlan') && (
        <label className="field">
          Amount in rand
          <input name="amount" defaultValue={(a.amountCents / 100).toFixed(2)} required inputMode="decimal" />
        </label>
      )}
      {a.kind === 'month' && (
        <>
          <label className="field">
            Theme
            <input name="theme" defaultValue={a.theme} required maxLength={240} />
          </label>
          <label className="field">
            Priority
            <input name="priority" defaultValue={a.priority} required maxLength={500} />
          </label>
        </>
      )}
      {a.kind === 'review' && (
        <label className="field">
          Draft wins
          <textarea name="summary" defaultValue={a.summary} required maxLength={800} />
        </label>
      )}
      {(day || movable) && (
        <div className="pilot-pair">
          <label className="field">
            Date
            <input
              name="date"
              type="date"
              defaultValue={day || s.date}
              required
              min="2026-01-01"
              max="2028-12-31"
            />
          </label>
          {movable && (
            <label className="field">
              Start · {timeZoneLabel()}
              <input
                name="time"
                type="time"
                defaultValue={minute === null ? '' : clock(minute)}
                required={a.kind === 'entry'}
              />
            </label>
          )}
          {a.kind === 'entry' && (
            <label className="field">
              Minutes
              <input
                name="duration"
                type="number"
                defaultValue={durationMinutes}
                min="1"
                max="1440"
                required
              />
            </label>
          )}
        </div>
      )}
      {a.kind === 'move' && old && <small>Original · {when(old.timing)}</small>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button className="btn">Update preview</button>
      {alternatives.length > 0 && (a.kind === 'entry' || a.kind === 'move') && (
        <div className="stack">
          <small className="muted">Other openings · Changes the preview only</small>
          <div className="pilot-actions">
            {alternatives.map(({ date, minute }) => (
              <button
                key={date}
                type="button"
                className="btn ghost"
                onClick={() => {
                  try {
                    update(
                      a.kind === 'entry'
                        ? { ...a, timing: draftTiming(date, minute, durationMinutes) }
                        : { ...a, toDate: date, startMinute: minute },
                    )
                  } catch (e) {
                    onError()
                    setError(message(e))
                  }
                }}
              >
                {prettyDate(date)} · {clock(minute)}
              </button>
            ))}
          </div>
        </div>
      )}
    </form>
  )
}

function summary(a: ActionSuggestion) {
  switch (a.kind) {
    case 'expense':
      return [a.merchant || 'Expense', money(a.amountCents), fullDate(a.date)].join(' · ')
    case 'move':
      return (
        'Move to ' +
        fullDate(a.toDate) +
        (a.startMinute !== null ? ' · ' + clock(a.startMinute) + ' ' + timeZoneLabel() : '')
      )
    case 'entry':
      return a.title + ' · ' + when(a.timing) + (a.repeat ? ' · weekly through ' + a.repeat.until : '')
    case 'result':
      return (
        'Proposed rate ' + money(a.rateCents) + ' · ' + a.date + ' · ' + a.clientId + ' / ' + a.agreementId
      )
    case 'transferPlan':
      return 'Reallocate ' + money(a.amountCents)
    case 'month':
      return 'Update ' + a.month
    case 'review':
      return 'Draft review · ' + a.startDate
  }
}

const actions = {
  expense: 'Log expense',
  move: 'Reschedule',
  entry: 'Add task',
  month: 'Edit month brief',
  transferPlan: 'Reallocate',
  result: 'Check result',
  review: 'Draft review',
}
type Props = {
  initial: Pending
  signal: AbortSignal
  send: Send
  request: string
  onClose: () => void
  back: () => void
  onApplied: () => void
}
export default function ReviewChanges({ initial, signal, send, request, onClose, back, onApplied }: Props) {
  const { s, commit, selectDate } = usePlanner()
  const { openResult, openBudget, openReview } = useTools()
  const [p, setP] = useState(initial)
  const [selected, setSelected] = useState<string[]>([])
  const [editing, setEditing] = useState<string[]>([])
  const [error, setError] = useState('')
  // The ref covers two activations dispatched before the pending UI renders.
  // Retiring the review aborts its writer even while IndexedDB is awaiting I/O.
  const saving = useRef(false)
  const [posting, setPosting] = useState(false)
  const [done, setDone] = useState<ProposedChange[]>([])
  // Hold the reviewed snapshot steady across one-second timer ticks. The
  // transaction rechecks the current clock and all records before writing.
  const [source, setSource] = useState(s)
  const rows = useMemo(() => (done.length ? [] : impacts(source, p, selected)), [source, p, selected, done])
  const start = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const body = start.current?.closest('.sheet-body')
    if (body) body.scrollTop = 0
    start.current?.focus({ preventScroll: true })
  }, [done])
  const current = fresh(s, p)
  // Compare the still-visible snapshot to the live preview without mutating either.
  const revised = posting || current || done.length ? null : impacts(s, p, selected)
  const newDay = s.today !== p.today || s.date !== p.referenceDate
  const blocked =
    rows.some((r) => selected.includes(r.change.key) && (r.error || editing.includes(r.change.key))) ||
    !selected.length ||
    !current
  // Distinguish a question from an independently inspectable choice.
  const [active, inspect] = useState<string | null>(null)
  const [invalidEditors, setInvalidEditors] = useState<string[]>([])
  const applied = useRef(false)
  // A callback captured before an edit, unmount or selection change must not
  // authorise a different snapshot, even if it still points at the same button.
  const live = useRef<{ proposal: Pending; selection: string[] } | null>(null)
  useLayoutEffect(() => {
    live.current = blocked ? null : { proposal: p, selection: selected }
    return () => { live.current = null }
  }, [blocked, p, selected])
  const row =
    rows.find((r) => r.change.key === active) ??
    (selected.length
      ? (rows.find((r) => r.error && selected.includes(r.change.key)) ??
        rows.find((r) => selected.includes(r.change.key)))
      : rows.find((r) => r.error && !r.impact))
  const action = row?.change.action
  const question =
    (action?.kind === 'move' && action.occurrenceId === 'choose') ||
    (action?.kind === 'expense' && action.categoryId === 'choose')
  const cue =
    !current || error || (row && invalidEditors.includes(row.change.key))
      ? 'ERROR'
      : question
        ? 'CLARIFY'
        : row?.error
          ? 'ERROR'
          : 'REVIEW'
  useLayoutEffect(() => {
    if (applied.current || saving.current || signal.aborted) return
    if (cue === 'REVIEW') send({ state: cue, operationId: p.operationId })
    else send({ state: cue })
  }, [send, cue, p.operationId, posting, signal])
  function changeSelection(keys: string[]) {
    setSelected(keys)
    setError('')
  }
  function update(key: string, action: ActionSuggestion) {
    if (!current) throw Error('Refresh the latest values before editing.')
    setSource(s)
    const proposal = {
      ...p.proposal,
      changes: p.proposal.changes.map((c) => (c.key === key ? { ...c, action } : c)),
    }
    setP(preparePilot(s, proposal, p.source))
    inspect(key)
    setInvalidEditors((keys) => keys.filter((k) => k !== key))
    setEditing(editing.filter((k) => k !== key))
    setError('')
  }
  async function confirm() {
    if (
      blocked || applied.current || saving.current || signal.aborted ||
      !isActiveSheet(start.current) || live.current?.proposal !== p ||
      live.current.selection !== selected || !fresh(s, p)
    ) return
    saving.current = true
    setPosting(true)
    setError('')
    try {
      const a = approve(p, selected, s)
      // Retry after a storage error re-enters REVIEW with the same checked snapshot.
      send({ state: 'REVIEW', operationId: p.operationId })
      const notice = selected.length === 1 ? 'Latest Co-Pilot change' : 'Latest Co-Pilot changes'
      await commit(notice, (d) => post(d, p, a, signal), {
        signal,
        opId: p.operationId,
        expectedRevision: p.revision,
        throwOnError: true,
        undo: (d) => undoPilot(d, p.operationId),
        onCommitted: ({ opId, status, feedback }) => {
          if (signal.aborted || !saving.current || !isActiveSheet(start.current) ||
            status !== 'committed' || opId !== p.operationId || applied.current) return
          applied.current = true
          if (feedback === 'neutral' || feedback === 'check')
            send({ state: 'CONFIRMED', receipt: { opId, status, feedback } })
        },
      })
      if (signal.aborted || !isActiveSheet(start.current)) return
      if (!applied.current) {
        setError('I can’t confirm that change. Check the record before trying again.')
        return
      }
      setDone(p.proposal.changes.filter((c) => selected.includes(c.key)))
      onApplied()
    } catch (e) {
      if (!signal.aborted) setError(message(e))
    } finally {
      saving.current = false
      if (!signal.aborted) setPosting(false)
    }
  }
  function view(a: ActionSuggestion) {
    onClose()
    if (a.kind === 'expense' || a.kind === 'transferPlan') {
      selectDate(a.kind === 'expense' ? a.date : ((a.month + '-01') as DateKey))
      const expense =
        a.kind === 'expense' &&
        s.data.expenses.find(
          (e) =>
            e.lastOpId === p.operationId &&
            e.ownerId === s.ownerId &&
            !e.deletedAt &&
            e.date === a.date &&
            e.categoryId === a.categoryId &&
            e.amountCents === a.amountCents &&
            (e.merchant || '') === (a.merchant?.trim() || ''),
        )
      openBudget(
        expense
          ? { kind: 'transaction', id: expense.id }
          : { kind: a.kind === 'expense' ? 'weekly' : 'monthly' },
      )
      return
    }
    if (a.kind === 'review') {
      selectDate(a.startDate)
      openReview(a.period)
      return
    }
    if (a.kind === 'entry' && a.timing.kind !== 'undated') selectDate(a.timing.startDate)
    if (a.kind === 'month') selectDate((a.month + '-01') as DateKey)
    if (a.kind === 'move') selectDate(a.toDate)
    navigate('/plan/month')
  }
  if (done.length)
    return (
      <div className="stack pilot pilot-success" tabIndex={-1} ref={start}>
        <h3 className="pilot-title">
          <Check size={20} aria-hidden />
          Changes approved
        </h3>
        <div className="stack">
          <p role="status">
            {done.length} of {p.proposal.changes.length} applied {s.demo ? 'in this tab' : 'on this device'}.
            Revenue and clients are unchanged.{done.every((c) => c.action.kind === 'expense') && ' Your calendar stayed the same.'}
          </p>
          {done.map((c) => (
            <button className="pilot-receipt" key={c.key} onClick={() => view(c.action)}>
              <span>View {summary(c.action)}</span>
              <ArrowUpRight size={18} aria-hidden />
            </button>
          ))}
        </div>
        <button className="btn primary" onClick={onClose}>
          Done
        </button>
      </div>
    )
  const footer = (
    <div className="stack">
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!current && !posting ? (
        <div className="pilot-actions">
          <button className="btn ghost" onClick={back}>
            Reject all
          </button>
          <button
            className="btn"
            onClick={() => {
              try {
                setP(preparePilot(s, p.proposal, p.source))
                setSource(s)
                inspect(null)
                changeSelection([])
                start.current?.focus()
                start.current?.scrollIntoView({ block: 'start' })
              } catch (e) {
                setError(message(e))
              }
            }}
          >
            <RefreshCcw size={16} aria-hidden />
            Refresh changed values
          </button>
        </div>
      ) : (
        <>
          {selected.length > 0 && selected.length < rows.length && (
            <p className="pilot-decision">{selected.length === 1 && rows.length === 2 &&
              rows.some(({change}) => change.action.kind === 'expense' && selected.includes(change.key)) &&
              rows.some(({change}) => change.action.kind === 'move')
              ? 'Expense only. Your calendar will stay the same.'
              : `${rows.length - selected.length} unselected. Only the checked changes will apply.`}</p>
          )}
          {editing.some((k) => selected.includes(k)) && (
            <small>Update or cancel edits to selected rows first.</small>
          )}
          <div className="pilot-actions">
            <button className="btn ghost" onClick={back} disabled={posting}>
              Reject all
            </button>
            <button
              className="btn primary"
              type="button"
              disabled={blocked || posting}
              onPointerDown={() => inspect(null)}
              onFocus={() => inspect(null)}
              onClick={confirm}
            >
              {posting ? 'Saving…' : 'Approve selected (' + selected.length + ')'}
            </button>
          </div>
        </>
      )}
    </div>
  )
  return (
    <div className="stack pilot pilot-review" tabIndex={-1} ref={start}>
      <div className="pilot-meta">
        <strong>Preview only</strong>
        <span role="status">
          {posting ? 'Saving selected changes…' : selected.length + ' of ' + rows.length + ' selected'}
        </span>
      </div>
      <div className="pilot-meta pilot-source">
        {request ? (
          <details className="pilot-request">
            <summary>{p.source === 'paste' ? 'Copy / Paste' : 'Local'} · Original request</summary>
            <p>{request}</p>
          </details>
        ) : <span>{p.source === 'paste' ? 'Copy / Paste' : 'Local'}</span>}
        <time dateTime={p.referenceDate}>{prettyDate(p.referenceDate)} {p.referenceDate.slice(0, 4)} · {timeZoneLabel()}</time>
      </div>
      <small className="muted">Approval discards unchecked changes.</small>
      {!current && !posting && (
        <p className="error" role="alert">
          {newDay
            ? 'The planning date has changed to ' + fullDate(s.date) + '.'
            : 'Your planner changed while this preview was open.'}{' '}
          Refresh and select again. Your draft stays here.
        </p>
      )}
      {rows.map(({ change, impact, error: issue }, i) => {
        const { action: a, key } = change
        const chosen = selected.includes(key),
          edit = editing.includes(key)
        const label = impact?.title ?? summary(a)
        const needle =
          p.source === 'local' && a.kind === 'move' && a.occurrenceId === 'choose'
            ? change.reason.match(/^Match “(.+?)”/)?.[1]
            : ''
        const matches = needle ? candidates(source, needle) : []
        const linked = p.proposal.changes.some((c) => c.dependsOn.includes(key))
        const previous = a.kind === 'move' ? occurrence(source, a.occurrenceId) : null
        const cash = a.kind === 'expense' || a.kind === 'transferPlan'
        const pillar = cash
          ? 'budget'
          : a.kind === 'entry'
            ? a.pillar
            : previous
              ? fields(source, previous).pillar
              : a.kind === 'month' || a.kind === 'result'
                ? 'lais'
                : null
        const changed =
          revised &&
          (newDay ||
            revised[i].error !== issue ||
            revised[i].impact?.title !== impact?.title ||
            revised[i].impact?.before !== impact?.before ||
            revised[i].impact?.after !== impact?.after)
        return (
          <article
            key={key}
            inert={posting}
            aria-busy={posting}
            className="pilot-card pilot-proposal stack"
            onFocusCapture={() => inspect(key)}
            onPointerDownCapture={() => inspect(key)}
            data-selected={chosen}
            data-cash={cash}
          >
            <header>
              <label className="pilot-select">
                <input
                  type="checkbox"
                  checked={chosen}
                  aria-label={'Select ' + label}
                  disabled={!current || (!!issue && !chosen)}
                  onChange={() =>
                    changeSelection(chosen ? selected.filter((k) => k !== key) : [...selected, key])
                  }
                />
                <strong>
                  {actions[a.kind]}
                  {linked && ' · ' + key}
                </strong>
              </label>
              {a.kind !== 'result' && (
                <button
                  className="pilot-edit"
                  aria-expanded={edit}
                  onClick={() => {
                    setInvalidEditors((keys) => keys.filter((k) => k !== key))
                    setEditing(edit ? editing.filter((k) => k !== key) : [...editing, key])
                  }}
                >
                  {edit ? <X size={16} aria-hidden /> : <Pencil size={16} aria-hidden />}
                  {edit ? 'Cancel edits' : issue ? 'Resolve or edit' : 'Edit preview'}
                </button>
              )}
            </header>
            <div className="pilot-title">
              {pillar && <PillarIcon pillar={pillar} size={24} standalone />}
              <h3>{label}</h3>
            </div>
            {impact && (a.kind === 'expense' || a.kind === 'move') && (
              <small className="muted">
                {a.kind === 'expense' ? fullDate(a.date) : 'This occurrence only'}
              </small>
            )}
            {a.kind === 'entry' && a.pillar === 'lais' && a.action && (
              <small className="muted">
                {pillarLabels.lais} goal action · {a.action} · No change to MRR
              </small>
            )}
            {impact && (
              <dl className="pilot-compare">
                <div>
                  <dt>Before</dt>
                  <dd>{impact.before}</dd>
                </div>
                <div>
                  <dt>Proposed</dt>
                  <dd>{impact.after}</dd>
                </div>
              </dl>
            )}
            <small className="muted">{change.reason}</small>
            {!!change.dependsOn.length && <small>Requires {change.dependsOn.join(', ')}</small>}
            {changed && <p className="error">Recheck this change after refreshing. {revised[i].error}</p>}
            {issue && (
              <p className={matches.length ? 'pilot-choice' : 'error'} role="status">
                {issue}
                {a.kind === 'move' &&
                  a.occurrenceId === 'choose' &&
                  rows.some((r) => r.change.action.kind === 'expense' && !r.error) &&
                  ' You can review the expense separately.'}
              </p>
            )}
            {a.kind === 'move' && matches.length > 0 && !edit && (
              <div className="stack">
                {matches.slice(0, 4).map((o) => (
                  <button
                    key={o.id}
                    className="pilot-candidate"
                    onClick={() => {
                      try {
                        update(key, { ...a, occurrenceId: o.id })
                      } catch (e) {
                        setError(message(e))
                      }
                    }}
                  >
                    <PillarIcon pillar={fields(source, o).pillar} size={24} standalone />
                    <span>
                      <strong>{fields(source, o).title}</strong>
                      <small>{when(o.timing)}</small>
                    </span>
                  </button>
                ))}
              </div>
            )}
            {a.kind === 'result' && (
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
            {edit && (
              <Editor
                onError={() => setInvalidEditors((keys) => (keys.includes(key) ? keys : [...keys, key]))}
                action={a}
                update={(next) => update(key, next)}
              />
            )}
          </article>
        )
      })}
      <div className="pilot-footer">{footer}</div>
    </div>
  )
}
