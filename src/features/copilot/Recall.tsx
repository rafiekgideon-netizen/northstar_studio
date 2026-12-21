'use client'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { ArrowUpRight, Trash2 } from 'lucide-react'
import { PillarIcon } from '@/ui/PillarIcon'
import { budgetDate } from '@/contract/budget'
import type { MonthKey, DateKey } from '@/types/planner'
import { usePlanner } from '@/session/Provider'
import { useTools } from '@/shell/Tools'
import { money, prettyDate } from '@/ui/format'
import { graph } from '../budget/selectors'
import { amountHelp, answer, ask, maxTestRand, previous, withAlias, type Alias, type Query } from './recall'
import './recall.css'

type Memory = {
  prior: Query | null
  remember: (value: Query | null) => void
  aliases: Alias[]
  save: (value: Alias[]) => void
}
const Context = createContext<Memory | null>(null)
export function RecallProvider({ children }: { children: ReactNode }) {
  const [prior, remember] = useState<Query | null>(null)
  const [aliases, save] = useState<Alias[]>([])
  return <Context.Provider value={{ prior, remember, aliases, save }}>{children}</Context.Provider>
}
function useMemory() {
  const m = useContext(Context)
  if (!m) throw new Error('No open planner')
  return m
}
type RecallCue = (state: 'CLARIFY' | 'READY' | 'ERROR') => void
export function MemoryControls({ onCue }: { onCue?: RecallCue }) {
  const { s } = usePlanner()
  const { prior, remember, aliases, save } = useMemory()
  const [from, left] = useState(''),
    [to, right] = useState(''),
    [issue, fail] = useState('')
  return (
    <div className="stack rc-memory">
      <p className="muted">
        Remembered only in this tab. Clearing these settings leaves confirmed transactions untouched.
      </p>
      <p>
        {prior
          ? [
              prior.kind,
              prior.week ? 'Week of ' + prettyDate(prior.week) : prior.month,
              prior.merchant,
              prior.source &&
                (prior.source === 'salaries' ? 'Both salaries' : s.finance.labels[prior.source]),
              s.data.budgetCategories.find((c) => c.id === prior.category)?.label,
              prior.amount && money(prior.amount),
            ]
              .filter(Boolean)
              .join(' · ')
          : 'No remembered question'}
      </p>
      <button
        type="button"
        className="btn"
        disabled={!prior}
        onClick={() => {
          remember(null)
          onCue?.('READY')
        }}
      >
        Clear remembered filters
      </button>
      <details>
        <summary>Merchant mappings · {aliases.length}</summary>
        <div className="stack">
          {aliases.map((x) => (
            <div className="between" key={x.from}>
              <span>
                {x.from} → {x.to}
              </span>
              <button
                type="button"
                className="icon-btn"
                aria-label={'Remove mapping for ' + x.from}
                onClick={() => save(aliases.filter((a) => a !== x))}
              >
                <Trash2 size={17} />
              </button>
            </div>
          ))}
          <label className="field">
            Exact recorded merchant
            <input autoComplete="off" maxLength={100} value={from} onChange={(e) => left(e.target.value)} />
          </label>
          <label className="field">
            Recognise as
            <input autoComplete="off" maxLength={100} value={to} onChange={(e) => right(e.target.value)} />
          </label>
          <button
            type="button"
            className="btn"
            onClick={() => {
              try {
                save(withAlias(aliases, from, to))
                left('')
                right('')
                fail('')
                onCue?.('READY')
              } catch (e) {
                fail((e as Error).message)
                onCue?.('ERROR')
              }
            }}
          >
            Add mapping
          </button>
          {issue && (
            <p className="error" role="alert">
              {issue}
            </p>
          )}
          <button type="button" className="btn ghost" disabled={!aliases.length} onClick={() => save([])}>
            Clear merchant mappings
          </button>
        </div>
      </details>
    </div>
  )
}

export function Recall({ query, onClose, onCue }: { query: string; onClose?: () => void; onCue: RecallCue }) {
  const { s, selectDate } = usePlanner()
  const { openBudget } = useTools()
  const { prior, remember, aliases } = useMemory()
  const [q, set] = useState(() => ask(s, query, prior))
  const [limit, expand] = useState(10)
  const disabled = !!q.issue || (q.kind === 'scenario' && !q.amount)
  // A fact, a missing period or a money scenario never calls for a wink.
  const cue = q.invalidAmount ? 'ERROR' : disabled ? 'CLARIFY' : 'READY'
  useEffect(() => {
    onCue(cue)
  }, [cue, onCue])
  useEffect(() => {
    if (!disabled) remember(q)
  }, [disabled, q, remember])
  const change = (patch: Partial<Query>) => {
    set({ ...q, issue: '', invalidAmount: false, ...patch })
    expand(10)
  }
  const data = answer(s, q, aliases)
  const prev = previous(q)
  const comparison = q.compare && prev ? answer(s, prev, aliases) : null
  const months = graph(s).budgetMonths
  const proof = (report: typeof data) => (
    <section className="stack rc-facts">
      <div className="rc-period">
        <span>
          <PillarIcon pillar="budget" size={20} standalone />
          {report.scope}
        </span>
        <span className="mono">{report.period}</span>
      </div>
      <h3 className="rc-number" data-over={!!report.over}>
        {q.kind === 'scenario' && q.amount && report.over && money(q.amount) + ' would put you '}
        {report.title}
      </h3>
      {report.missing
        .filter((v) => v.startsWith('Opening cash'))
        .map((v) => (
          <p key={v} className="rc-warning">
            {v}
          </p>
        ))}
      {report.facts.map((v, i) => (
        <p key={i}>{v}</p>
      ))}
      {report.cashLine && <p className="rc-cash">{report.cashLine}</p>}
      {report.estimates.length > 0 && (
        <div className="stack rc-group rc-scenario">
          <h4>Scenario · estimate</h4>
          {report.estimates.map((v, i) => (
            <p key={i}>{v}</p>
          ))}
        </div>
      )}
      {report.missing
        .filter((v) => !v.startsWith('Opening cash'))
        .map((v) => (
          <p key={v} className="muted">
            {v}
          </p>
        ))}
      <div className="stack rc-group">
        <h4>Next step</h4>
        <p>{report.step}</p>
      </div>
      {report.bills.map((b) => (
        <button
          className="btn"
          type="button"
          key={b.id}
          onClick={() => {
            onClose?.()
            selectDate(b.dueDate ?? report.start)
            openBudget({ kind: 'bill', id: b.id })
          }}
        >
          {b.label} · {money(b.amountCents)}
          <ArrowUpRight size={16} />
        </button>
      ))}
      <details>
        <summary>Supporting transactions · {report.evidence.length}</summary>
        {!report.evidence.length && <p>No matching transactions recorded.</p>}
        {report.evidence.slice(0, limit).map((t) => (
          <button
            key={t.id}
            className="rc-tx"
            type="button"
            onClick={() => {
              onClose?.()
              selectDate(t.date)
              openBudget({ kind: 'transaction', id: t.id })
            }}
          >
            <span>
              {prettyDate(t.date)} · {t.merchant}
            </span>
            <b>{money(t.delta)}</b>
            <ArrowUpRight size={16} />
          </button>
        ))}
        {report.evidence.length > limit && (
          <button type="button" className="btn" onClick={() => expand(limit + 20)}>
            Show more
          </button>
        )}
      </details>
    </section>
  )
  return (
    <div className="stack rc-panel" data-recall>
      <div aria-live={disabled ? undefined : 'polite'}>
        {disabled ? (
          <p role="alert" className="error">
            {q.issue || 'How much would you like to spend? Enter a test amount below.'}
          </p>
        ) : (
          proof(data)
        )}
      </div>
      {comparison && !disabled && proof(comparison)}
      {q.compare && !prev && <p>No earlier comparable period in 2027.</p>}
      <details open={disabled}>
        <summary>Adjust filters</summary>
        <div className="stack">
          <label className="field">
            Question
            <select
              value={q.kind}
              onChange={(e) =>
                change({ kind: e.target.value as Query['kind'], category: '', source: '', merchant: '' })
              }
            >
              <option value="spend">Recorded spending</option>
              <option value="income">Income received</option>
              <option value="bill">After bills</option>
              <option value="scenario">Test a purchase</option>
            </select>
          </label>
          {q.kind === 'scenario' && (
            <label className="field">
              Test amount in rand
              <input
                type="number"
                step=".01"
                min="0.01"
                max={maxTestRand}
                value={q.amount === null ? '' : q.amount / 100}
                onChange={(e) =>
                  change({
                    invalidAmount: !e.target.validity.valid,
                    issue: e.target.validity.valid ? '' : amountHelp,
                    amount:
                      e.target.validity.valid && e.target.value
                        ? Math.round(e.target.valueAsNumber * 100)
                        : null,
                  })
                }
              />
            </label>
          )}
          <label className="field">
            Period
            <select
              value={q.month}
              onChange={(e) => {
                const m = e.target.value as MonthKey
                change({ month: m, week: q.week ? budgetDate(m, Number(q.week.slice(-2))) : null })
              }}
            >
              {months.map((m) => (
                <option value={m.month} key={m.id}>
                  {m.month}
                </option>
              ))}
            </select>
          </label>
          <label className="row">
            <input
              type="checkbox"
              checked={!!q.week}
              onChange={(e) =>
                change({ week: e.target.checked ? budgetDate(q.month, Number(s.date.slice(-2))) : null })
              }
            />
            One weekly portion
          </label>
          {q.week && (
            <label className="field">
              Week containing
              <input
                type="date"
                min="2026-01-01"
                max="2028-12-31"
                value={q.week}
                onChange={(e) => {
                  if (e.target.value && e.target.validity.valid)
                    change({ week: e.target.value as DateKey, month: e.target.value.slice(0, 7) as MonthKey })
                }}
              />
            </label>
          )}
          {q.kind === 'spend' || q.kind === 'bill' ? (
            <label className="field">
              {q.kind === 'bill' ? 'Bill name' : 'Merchant'}
              <input
                value={q.merchant}
                autoComplete="off"
                maxLength={100}
                onChange={(e) => change({ merchant: e.target.value })}
              />
            </label>
          ) : null}
          {q.kind === 'spend' || q.kind === 'scenario' ? (
            <label className="field">
              Category
              <select value={q.category} onChange={(e) => change({ category: e.target.value })}>
                <option value="">All {q.kind === 'scenario' ? 'variable envelopes' : 'categories'}</option>
                {graph(s)
                  .budgetCategories.filter((c) => q.kind === 'spend' || c.group === 'variable')
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
              </select>
            </label>
          ) : null}
          {q.kind === 'income' && (
            <label className="field">
              Income source
              <select
                value={q.source}
                onChange={(e) => change({ source: e.target.value as Query['source'] })}
              >
                <option value="">All receipts</option>
                <option value="salaries">Both salaries</option>
                {Object.entries(s.finance.labels).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="row">
            <input
              type="checkbox"
              checked={q.compare}
              onChange={(e) => change({ compare: e.target.checked })}
            />
            Compare previous {q.week ? 'week' : 'month'}
          </label>
        </div>
      </details>
      <details>
        <summary>Session memory</summary>
        <MemoryControls onCue={onCue} />
      </details>
      <small className="muted">Local calculations · No money moved.</small>
    </div>
  )
}
