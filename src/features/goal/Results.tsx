'use client'

import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Check as CheckIcon, ChevronRight, Plus } from 'lucide-react'
import { usePlanner } from '@/session/Provider'
import { Sheet } from '@/ui/Sheet'
import { money, prettyDate, deviceTimeZone, timeZoneLabel } from '@/ui/format'
import { replayGoal } from '@/contract/goal'
import type { AgreementFact, GoalSnapshot } from '@/types/planner'
import {
  applyResult,
  completedAudits,
  currentDeals,
  originals,
  prepareResult,
  resultContext,
  resultForm,
  type ResultForm,
  type ResultKind,
} from './events'
import './results.css'

const labels: Record<ResultKind, string> = {
  activate: 'New retainer',
  reactivate: 'Reactivate',
  renew: 'Renewal',
  rateChange: 'Rate change',
  churn: 'Churn',
  correct: 'Correction',
}

const pair = (g: GoalSnapshot) =>
  `${money(g.mrrCents)} MRR · ${g.activeClients} client${g.activeClients === 1 ? '' : 's'}`

function short(f: AgreementFact | null) {
  return !f ? 'Voided' : 'rateCents' in f ? money(f.rateCents) : f.kind === 'churn' ? 'Ended' : 'Renewed'
}

function readable(error: unknown) {
  const text = error instanceof Error ? error.message : 'Unable to save. Check the agreement details.'
  if (text.includes('invalid rate change'))
    return 'Use a different rate, or choose Renewal for the same rate.'
  if (text.includes('invalid day')) return 'Check all dates. Enter valid dates in 2027.'
  if (text.includes('inactive churn')) return 'The agreement must be active before churn. Check the history.'
  if (text.startsWith('Goal contract'))
    return 'This would conflict with another event. Check effective dates, order and any later changes to this agreement.'
  return text
}

type OpenForm = { onClose: () => void; onSaved?: () => void; selected?: HistoryRef }

export function ResultButton({
  label = 'Log MRR',
  className = 'btn primary',
  onSaved,
}: {
  label?: string
  className?: string
  onSaved?: () => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" data-log-result="" className={className} onClick={() => setOpen(true)}>
        <Plus size={18} aria-hidden="true" />
        {label}
      </button>
      {open && <ResultEditor onClose={() => setOpen(false)} onSaved={onSaved} />}
    </>
  )
}

function Check({
  children,
  value,
  set,
}: {
  children: ReactNode
  value: boolean
  set: (flag: boolean) => void
}) {
  return (
    <label className="res-check">
      <input type="checkbox" checked={value} onChange={(e) => set(e.target.checked)} />
      {children}
    </label>
  )
}

export function ResultEditor({ onClose, onSaved, selected }: OpenForm) {
  const { s, commit } = usePlanner()
  const [f, setForm] = useState(() => resultForm(s))
  const [editing, setEditing] = useState(!selected)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState('')
  const [revision] = useState(s.revision)
  const submitted = useRef(false)
  const id = useId()
  const deals = currentDeals(s)
  const history = originals(s)
  const audits = completedAudits(s)
  const { old, type, same, signed, paid, remove, reassign, previous, duplicate } = resultContext(s, f)
  const before = replayGoal(s.data.goalResults, s.ownerId, s.today)
  const choices: ResultKind[] = ['activate']
  if (deals.some((d) => d.live)) choices.push('renew', 'rateChange', 'churn')
  if (deals.some((d) => !d.live && !d.voided)) choices.push('reactivate')
  if (history.length) choices.push('correct')
  const creating = f.kind === 'activate' || reassign
  const originalDeal = old && deals.find((d) => d.id === old.agreementId)

  if (selected && !editing)
    return (
      <Sheet title="Agreement history" onClose={onClose}>
        <AgreementHistory
          selected={selected}
          onEdit={(next) => {
            setForm(next)
            setEditing(true)
            requestAnimationFrame(() => {
              const field = document.getElementById(id)?.querySelector('select')
              field?.focus()
              field?.scrollIntoView({ block: 'start' })
            })
          }}
        />
      </Sheet>
    )

  if (s.phase === 'preview')
    return (
      <Sheet title="Log MRR" onClose={onClose}>
        <div className="stack">
          <h3>Paid results open on 1 January 2027</h3>
          <p className="muted">
            Log retainers and revenue updates against the current active period.
          </p>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </Sheet>
    )

  function patch(changes: Partial<ResultForm>) {
    setDirty(true)
    setError('')
    setForm({ ...f, ...changes })
  }

  function choose(kind: ResultKind, target?: string) {
    patch(resultForm(s, kind, target))
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (submitted.current) return
    try {
      const plan = prepareResult({ ...s, opId: 'preview' }, f)
      submitted.current = true
      const label = plan.win
        ? `+${money(plan.after.mrrCents - plan.before.mrrCents)} · ${pair(plan.after)}`
        : `${labels[f.kind]} recorded · ${pair(plan.after)}`
      if (
        await commit(
          label,
          (d) => {
            applyResult(d, f)
          },
          {
            expectedRevision: revision,
            kind: plan.win ? 'paid' : 'neutral',
            throwOnError: true,
          },
        )
      ) {
        onClose()
        onSaved?.()
        return
      }
      setError('Could not record this result. Reopen the latest agreement history.')
    } catch (err) {
      setError(readable(err))
    }
    submitted.current = false
  }

  function preview() {
    try {
      const { after, changes } = prepareResult({ ...s, opId: 'preview' }, f)
      return (
        <div className="res-preview" aria-live="polite">
          <div className="res-pair">
            <span>Today</span> <span className="mono">{pair(before)}</span>
          </div>
          <div className="res-pair">
            <strong>After confirmation</strong> <strong className="mono">{pair(after)}</strong>
          </div>
          {changes.some((c) => c.date !== s.today) && (
            <>
              <h3>Affected month ends</h3>
              {changes
                .filter((c) => c.date !== s.today)
                .map((c) => (
                  <div className="res-change" key={c.date}>
                    <b>{prettyDate(c.date)}</b>
                    <div className="res-pair">
                      Before <span className="mono">{pair(c.before)}</span>
                    </div>
                    <div className="res-pair">
                      After <strong className="mono">{pair(c.after)}</strong>
                    </div>
                  </div>
                ))}
            </>
          )}
        </div>
      )
    } catch (err) {
      return (
        <div className="res-preview">
          <div className="res-pair">
            <span>Today</span> <span className="mono">{pair(before)}</span>
          </div>
          {!error && <span>{readable(err)}</span>}
        </div>
      )
    }
  }

  function dateInput(key: 'date' | 'signedOn' | 'firstPaidOn', label: string) {
    return (
      <label className="field">
        {label}
        <input
          type="date"
          min="2026-01-01"
          max={key === 'date' ? s.today : f.date}
          name={key}
          value={f[key]}
          onChange={(e) => {
            const v = e.target.value
            patch(
              key === 'date'
                ? {
                    date: v,
                    sequence: old && old.date === v ? String(old.sequence) : '',
                    signedOn: f.signedOn === f.date ? v : f.signedOn,
                    firstPaidOn: f.firstPaidOn === f.date ? v : f.firstPaidOn,
                    signed: false,
                    paid: false,
                  }
                : { [key]: v, [key === 'signedOn' ? 'signed' : 'paid']: false },
            )
          }}
        />
      </label>
    )
  }

  const clientField = s.data.clients.length > 0 && (
    <label className="field">
      Client
      <select
        name="client"
        value={f.clientId}
        onChange={(e) => patch({ clientId: e.target.value, distinct: false, signed: false, paid: false })}
      >
        <option value="">New client</option>
        {s.data.clients
          .filter((c) => !c.deletedAt)
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.displayName} ·{' '}
              {deals
                .filter((d) => d.clientId === c.id)
                .map((d) => d.reference)
                .join(', ')}
            </option>
          ))}
      </select>
    </label>
  )

  return (
    <Sheet
      title="Log MRR"
      dirty={dirty}
      onClose={onClose}
      footer={
        <div className="res-footer">
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="res-buttons">
            <button type="button" className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" form={id} className="btn primary">
              Confirm result
            </button>
          </div>
        </div>
      }
    >
      <form className="stack res-form" autoComplete="off" noValidate id={id} onSubmit={submit}>
        <div className="res-columns">
          <label className="field">
            Result type
            <select name="kind" value={f.kind} onChange={(e) => choose(e.target.value as ResultKind)}>
              {choices.map((k) => (
                <option key={k} value={k}>
                  {labels[k]}
                </option>
              ))}
            </select>
          </label>
          {f.kind === 'activate' && clientField}
        </div>
        {f.kind === 'correct' && (
          <>
            <label className="field">
              Result to correct
              <select
                name="original"
                aria-describedby={id + '-source'}
                value={f.originalId}
                onChange={(e) => choose('correct', e.target.value)}
              >
                {history.map((item) => {
                  const deal = deals.find((d) => d.id === item.agreementId)
                  return (
                    <option key={item.id} value={item.id}>
                      {prettyDate(item.date)} #{item.sequence} · {deal?.reference} · {labels[item.kind]} ·{' '}
                      {deal?.name}
                    </option>
                  )
                })}
              </select>
            </label>
            {old && (
              <p id={id + '-source'} className="res-note">
                {originalDeal?.name} · {originalDeal?.reference} · {labels[old.kind]} · {prettyDate(old.date)}{' '}
                #{old.sequence}
              </p>
            )}
            <label className="field">
              Correction
              <select
                value={f.correction}
                onChange={(e) =>
                  patch({
                    correction: e.target.value as ResultForm['correction'],
                    signed: false,
                    paid: false,
                  })
                }
              >
                <option value="replace">Replace the recorded details</option>
                <option value="void">Void the original event</option>
                {type === 'activate' && <option value="reassign">Void and assign to a new agreement</option>}
              </select>
            </label>
            <label className="field">
              Reason for correction
              <input
                name="reason"
                value={f.reason}
                maxLength={200}
                placeholder="What changed?"
                onChange={(e) => patch({ reason: e.target.value })}
              />
            </label>
            <p className="res-note">The full history stays visible. Any later events must still be valid.</p>
          </>
        )}
        {creating && (
          <>
            {reassign && clientField}
            <div className="res-columns">
              {!f.clientId && (
                <label className="field">
                  Client name
                  <input
                    name="clientName"
                    value={f.clientName}
                    maxLength={80}
                    placeholder="Business name"
                    onChange={(e) => patch({ clientName: e.target.value, distinct: false })}
                  />
                </label>
              )}
              <label className="field">
                Agreement ID
                <input
                  name="reference"
                  value={f.reference}
                  maxLength={40}
                  spellCheck={false}
                  onChange={(e) => patch({ reference: e.target.value, distinct: false })}
                />
              </label>
            </div>
          </>
        )}
        {f.kind !== 'activate' && f.kind !== 'correct' && (
          <label className="field">
            Agreement
            <select name="agreement" value={f.agreementId} onChange={(e) => choose(f.kind, e.target.value)}>
              {deals
                .filter((d) => !d.voided && d.live === (f.kind !== 'reactivate'))
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} · {d.reference} · {money(d.rate)}
                  </option>
                ))}
            </select>
          </label>
        )}
        {!remove && (
          <>
            <div className="res-columns">
              {signed && (
                <label className="field">
                  {type === 'rateChange' ? 'New monthly rate (R)' : 'Monthly retainer (R)'}
                  <input
                    name="rate"
                    inputMode="decimal"
                    placeholder="5 000"
                    maxLength={20}
                    value={f.rate}
                    onChange={(e) =>
                      patch({ rate: e.target.value, paid: false, signed: false, distinct: false })
                    }
                  />
                </label>
              )}
              {dateInput('date', 'Effective date')}
            </div>
            {same.length > 0 && (
              <div className="res-order">
                <p>
                  Already recorded for {prettyDate(same[0].date)} ·{' '}
                  {same.map((e) => `#${e.sequence} ${labels[e.kind]}`).join(', ')}
                </p>
                <label className="field">
                  Order on this day
                  <input
                    inputMode="numeric"
                    value={f.sequence}
                    placeholder={String(same.at(-1)!.sequence + 1)}
                    onChange={(e) => patch({ sequence: e.target.value, paid: false })}
                  />
                </label>
              </div>
            )}
            {duplicate && (
              <div className="res-order">
                <p>Possible duplicate. Check existing clients and references.</p>
                <Check value={f.distinct} set={(v) => patch({ distinct: v })}>
                  {f.clientId
                    ? 'This is a separate agreement.'
                    : 'This is a different client with a similar name.'}
                </Check>
              </div>
            )}
            {signed && (
              <>
                {type === 'rateChange' && previous > 0 && (
                  <p className="res-note">Replace the full {money(previous)} rate. Enter a monthly total.</p>
                )}
                <div className="res-columns">
                  {type !== 'rateChange' && dateInput('signedOn', 'Signed date')}
                  {paid &&
                    dateInput(
                      'firstPaidOn',
                      type === 'rateChange' ? 'Increase paid on' : 'First payment date',
                    )}
                </div>
                <div className="res-proof">
                  <Check value={f.signed} set={(v) => patch({ signed: v })}>
                    {type === 'rateChange'
                      ? 'I confirm the agreed replacement rate.'
                      : 'I confirm a signed monthly retainer.'}
                  </Check>
                  {paid && (
                    <Check value={f.paid} set={(v) => patch({ paid: v })}>
                      {type === 'rateChange'
                        ? 'The increased rate has been paid.'
                        : 'First payment received.'}
                    </Check>
                  )}
                </div>
              </>
            )}
            {type === 'activate' && (audits.length > 0 || f.auditId) && (
              <label className="field">
                Originating audit (optional)
                <select name="audit" value={f.auditId} onChange={(e) => patch({ auditId: e.target.value })}>
                  <option value="">No linked audit</option>
                  {f.auditId && !audits.some((a) => a.id === f.auditId) && (
                    <option value={f.auditId}>Original audit · reopened</option>
                  )}
                  {audits.map((a) => (
                    <option key={a.id} value={a.id}>
                      {prettyDate(a.completedOn as GoalSnapshot['asOf'])} · {a.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {type === 'renew' && (
              <p className="res-note">Renew at the current rate. Both totals stay the same.</p>
            )}
            {type === 'churn' && (
              <p className="res-note">
                End this agreement on the effective date. Other agreements stay active.
              </p>
            )}
          </>
        )}
        {preview()}
      </form>
    </Sheet>
  )
}

type HistoryRef = { agreement: string; event?: string }

function AgreementHistory({
  selected,
  onEdit,
}: {
  selected: HistoryRef
  onEdit: (form: ResultForm) => void
}) {
  const { s } = usePlanner()
  const deal = currentDeals(s).find((d) => d.id === selected.agreement)!
  const history = s.data.goalResults.filter((e) => e.agreementId === deal.id).reverse()
  const available: ResultKind[] = deal.live
    ? ['renew', 'rateChange', 'churn']
    : deal.voided
      ? []
      : ['reactivate']
  return (
    <div className="stack res-history">
      <div className="res-history-header">
        <h3>{deal.name}</h3>
        <span>
          {deal.reference} ·{' '}
          {deal.live ? money(deal.rate) + ' per month' : deal.voided ? 'Voided' : 'Agreement ended'}
        </span>
      </div>
      {available.length > 0 && (
        <div className="res-buttons">
          {available.map((k) => (
            <button
              key={k}
              className={k === 'churn' ? 'btn danger' : 'btn'}
              type="button"
              onClick={() => onEdit(resultForm(s, k, deal.id))}
            >
              {labels[k]}
            </button>
          ))}
        </div>
      )}
      <h3>Original records &amp; corrections</h3>
      {history.map((e) => {
        const fact = e.kind === 'correct' ? e.replacement : e
        const original = e.kind === 'correct' ? e.originalResultId : e.id
        const chain = history.filter(
          (item) => item.id === original || (item.kind === 'correct' && item.originalResultId === original),
        )
        const last = chain[0].id === e.id
        const related = s.data.goalResults.find(
          (item) =>
            item.id !== e.id &&
            item.lastOpId === e.lastOpId &&
            item.agreementId !== e.agreementId &&
            (item.kind === 'correct' || e.kind === 'correct'),
        )
        const linked =
          fact && 'auditOccurrenceId' in fact
            ? s.data.occurrences.find((o) => o.id === fact.auditOccurrenceId)
            : undefined
        return (
          <div key={e.id} className={e.id === selected.event ? 'res-event is-selected' : 'res-event'}>
            <div className="res-history-header">
              <b>
                {labels[e.kind]} · {prettyDate(e.date)} #{e.sequence}
              </b>
              <span>{short(fact)}</span>
            </div>
            {e.kind === 'correct' && (
              <p>
                {fact ? labels[fact.kind] : 'Voided'} · {e.reason}
              </p>
            )}
            {related && (
              <p>Paired change · {s.data.agreements.find((a) => a.id === related.agreementId)?.reference}</p>
            )}
            {fact && 'signedOn' in fact && (
              <p>
                Signed {prettyDate(fact.signedOn)} · First paid {prettyDate(fact.firstPaidOn)}
              </p>
            )}
            {fact?.kind === 'rateChange' && fact.increasePaidOn && (
              <p>Increase paid {prettyDate(fact.increasePaidOn)}</p>
            )}
            {linked && (
              <p>
                Audit · {linked.override?.title ?? s.data.entries.find((t) => t.id === linked.entryId)?.title}{' '}
                · {linked.status}
              </p>
            )}
            <p>
              {new Date(e.createdAt).toLocaleString('en-ZA', {
                dateStyle: 'medium',
                timeStyle: 'short',
                timeZone: deviceTimeZone(),
              })}{' '}
              {timeZoneLabel()} · {last ? 'Current record' : 'Superseded'}
            </p>
            {last && (
              <button
                type="button"
                className="btn"
                onClick={() => onEdit(resultForm(s, 'correct', original))}
              >
                Correct
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}

export function Results() {
  const { s } = usePlanner()
  const [selected, setSelected] = useState<HistoryRef | null>(null)
  const deals = currentDeals(s)
  const list = s.data.goalResults
    .slice()
    .reverse()
    .sort((a, b) => b.date.localeCompare(a.date) || b.sequence - a.sequence)
  return (
    <>
      <div className="res-list">
        {list.length === 0 && (
          <p className="res-empty">
            No paid results yet. Record the first signed, paid monthly retainer to start this ledger.
          </p>
        )}
        {list.map((e) => {
          const d = deals.find((item) => item.id === e.agreementId)!
          const superseded = list.some(
            (c) => c.kind === 'correct' && (c.originalResultId === e.id || c.previousCorrectionId === e.id),
          )
          const fact = e.kind === 'correct' ? e.replacement : e
          const payment = fact && 'signedOn' in fact && !superseded
          const [day, month] = prettyDate(e.date).split(' ')
          const showReference = deals.some((a) => a.id !== d.id && a.name === d.name)
          return (
            <button
              key={e.id}
              type="button"
              className="res-row"
              onClick={() => setSelected({ agreement: e.agreementId, event: e.id })}
            >
              <time dateTime={e.date}>
                <span>{day}</span> {month}
              </time>
              <span className="res-name">
                {d.name}
                <small>
                  {labels[e.kind]}
                  <span className={showReference ? undefined : 'sr-only'}> · {d.reference}</span>
                  {superseded && ' · Amended'}
                </small>
              </span>
              <span className="res-amount">
                {payment && e.kind !== 'correct' && '+'}
                {short(fact)}
                {payment && (
                  <small>
                    <CheckIcon aria-hidden size={15} />
                    Signed &amp; paid
                  </small>
                )}
                {!superseded && fact?.kind === 'rateChange' && <small>New rate</small>}
              </span>
            </button>
          )
        })}
      </div>
      {selected && <ResultEditor selected={selected} onClose={() => setSelected(null)} />}
    </>
  )
}

export function Agreements() {
  const { s } = usePlanner()
  const [selected, setSelected] = useState<HistoryRef | null>(null)
  const deals = currentDeals(s).sort((a, b) => Number(b.live) - Number(a.live) || b.rate - a.rate)
  return (
    <section className="panel res-panel">
      <div className="res-history-header">
        <h2>Agreements</h2>
        <ResultButton label="Add" className="btn" />
      </div>
      <div className="res-list">
        {deals.length === 0 && (
          <p className="res-empty">No agreements yet. Each client can hold more than one monthly retainer.</p>
        )}
        {deals.map((d) => (
          <button
            key={d.id}
            type="button"
            className="res-row"
            onClick={() => setSelected({ agreement: d.id })}
          >
            <span className="res-name">
              {d.name}
              <small>
                {d.reference} · {d.live ? 'Active' : d.voided ? 'Voided' : 'Ended'}
              </small>
            </span>
            <span className="res-amount">{d.live ? money(d.rate) : '—'}</span>
            <ChevronRight aria-hidden="true" size={16} />
          </button>
        ))}
      </div>
      {selected && <ResultEditor selected={selected} onClose={() => setSelected(null)} />}
    </section>
  )
}
