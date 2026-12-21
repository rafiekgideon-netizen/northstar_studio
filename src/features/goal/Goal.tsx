'use client'

import { useMemo, useState, useRef, useEffect, type FormEvent } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, History, LockKeyhole, Pencil, Undo2 } from 'lucide-react'
import { replayGoal, goalRack } from '@/contract/goal'
import { usePlanner } from '@/session/Provider'
import { money, prettyDate, fullDate, deviceTimeZone, timeZoneLabel } from '@/ui/format'
import { PillarIcon } from '@/ui/PillarIcon'
import { Rack } from '@/ui/Rack'
import { Sheet } from '@/ui/Sheet'
import type {
  DateKey,
  MonthlyTarget,
  MonthKey,
  TargetLevels,
  TargetPlan,
  WeeklyCheckpoint,
} from '@/types/planner'
import { ActionRow, AddAction } from '../today/Daily'
import { fields, momentumSummary } from '../today/calendar'
import { Agreements, ResultButton, Results } from './Results'
import { AIWeeklyCoaching } from './AIWeeklyCoaching'
import {
  applyForecast,
  getPlan,
  openings,
  pace,
  reforecast,
  reviseTarget,
  snapshots,
  targetForMonth,
  undoForecast,
  weeks,
  type Openings,
} from './targets'
import './goal.css'

const monthName = (month: MonthKey) =>
  new Intl.DateTimeFormat('en-ZA', { month: 'long', timeZone: 'UTC' }).format(new Date(month + '-01T00:00Z'))
const stamp = (instant: string) =>
  new Intl.DateTimeFormat('en-ZA', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: deviceTimeZone(),
  }).format(new Date(instant))
const clients = (n: number) => `${n} client${n === 1 ? '' : 's'}`
const pair = (target: TargetLevels) => money(target.mrrCents) + ' · ' + clients(target.clients)
const unitScale = (levels: TargetLevels) =>
  (levels.mrrCents % 10 === 0 ? money(levels.mrrCents / 10) : 'R' + (levels.mrrCents / 1000).toFixed(3)) +
  ' per bay · ' +
  levels.clients / 10 +
  (levels.clients === 10 ? ' client' : ' clients') +
  ' per marker'
const decimal = (cents: number) => (cents / 100).toFixed(cents % 100 ? 2 : 0)
const delta = (target: number, current: number, format: (n: number) => string) =>
  target === current
    ? 'On target'
    : format(Math.abs(target - current)) + (target > current ? ' left' : ' ahead')
function parseCents(value: string) {
  const str = value.replace(/\s/g, '').replace(',', '.')
  if (!/^\d{1,11}(?:\.\d{1,2})?$/.test(str)) return NaN
  const [r, c = ''] = str.split('.')
  return Number(r) * 100 + Number(c.padEnd(2, '0'))
}
function readNumber(value: string) {
  return /^\d{1,6}$/.test(value.trim()) ? Number(value) : NaN
}

type Track = 'Planned' | 'Completed' | 'Results'

export default function Goal() {
  const { s } = usePlanner()
  const [track, setTrack] = useState<Track | null>(null)
  const [forecast, setForecast] = useState(false)
  const [selected, setSelected] = useState<MonthKey>(
    () => targetForMonth(s.data.monthlyTargets, s.date).month,
  )
  const [editing, setEditing] = useState<MonthlyTarget | null>(null)
  const actual = replayGoal(s.data.goalResults, s.ownerId, s.today)
  const annual = s.data.monthlyTargets[s.data.monthlyTargets.length - 1]!
  const rack = goalRack(actual, annual)
  const current = targetForMonth(s.data.monthlyTargets, s.today)
  // The calendar searches for slots on five-minute boundaries. Reuse the same
  // scan across ticks that cannot change availability, including background resumes.
  const {
    data,
    ownerId,
    phase,
    today,
    date,
    opId,
    revision,
    demo,
    capacity,
    layouts,
    finance,
    imports,
    reviewPlans,
  } = s
  const slotInstant = new Date(Math.ceil(Date.parse(s.now) / 300000) * 300000).toISOString()
  const free = useMemo(
    () =>
      openings({
        data,
        ownerId,
        phase,
        today,
        now: slotInstant,
        date,
        opId,
        revision,
        demo,
        capacity,
        layouts,
        finance,
        imports,
        reviewPlans,
      }),
    [
      data,
      ownerId,
      phase,
      today,
      slotInstant,
      date,
      opId,
      revision,
      demo,
      capacity,
      layouts,
      finance,
      imports,
      reviewPlans,
    ],
  )
  const year = pace(s, free).estimates.at(-1)!
  const closed = s.phase === 'review' || s.today === '2027-12-31'
  const momentum = momentumSummary(s)
  const stepK = annual.mrrCents / 1_000_000
  const hasTicks = Number.isInteger(stepK) && stepK < 10
  const didWin = rack.mrrMet && rack.clientsMet
  return (
    <div className="ng-root stack">
      <div className="ng-heading">
        <div>
          <h1>Goal</h1>
          <p className="ng-caption">
            {s.phase === 'review'
              ? '31 December 2027 · Year in review'
              : fullDate(s.today)}
          </p>
        </div>
        <ResultButton onSaved={() => setTrack('Results')} />
      </div>
      <div className="ng-split">
        <section className="panel ng-hero" aria-label="Local AI Solutions annual progress">
          <div className="ng-totals">
            <div>
              <h2 className="ng-brand">
                <PillarIcon pillar="lais" size={18} /> LAIS paid MRR
              </h2>
              <strong>{money(actual.mrrCents)}</strong>
              <small>of {money(annual.mrrCents)} target</small>
            </div>
            <div>
              <h2>Active clients</h2>
              <strong>
                {actual.activeClients} <span>/</span> {annual.clients}
              </strong>
              <small>{Math.floor((100 * actual.activeClients) / annual.clients)}% of target</small>
            </div>
          </div>
          {hasTicks && (
            <div className="ng-ticks" aria-hidden="true">
              {Array.from({ length: 10 }, (_, i) => (
                <span key={i}>{(i + 1) * stepK}k</span>
              ))}
            </div>
          )}
          <Rack snapshot={actual} target={annual} />
          <div className="ng-under">
            {(rack.overdriveCents > 0 || s.phase === 'preview') && (
              <strong>
                {rack.overdriveCents > 0 ? 'Overdrive +' + money(rack.overdriveCents) : 'Opening balance'}
              </strong>
            )}
            <p className={hasTicks && annual.clients === 10 ? 'ng-scale ng-scale-compact' : 'ng-scale'}>
              {unitScale(annual)}
            </p>
            <div className="ng-momentum">
              <span>14-day momentum</span>
              {momentum.eligible ? (
                <span>
                  <b className="mono">
                    {momentum.credited} / {momentum.eligible}
                  </b>{' '}
                  committed days
                </span>
              ) : (
                <span>No qualifying days yet</span>
              )}
            </div>
          </div>
          {closed && (
            <p className="ng-caption">
              {didWin
                ? 'Both year-end targets met.'
                : 'Year-end target requires both paid MRR and active clients.'}
            </p>
          )}
        </section>
        <Ledger track={track ?? (s.data.goalResults.length ? 'Results' : 'Planned')} onSelect={setTrack} />
        <section className="panel ng-pace">
          <div className="ng-gap">
            <div className="between ng-flex">
              <h2>{monthName(current.month)} target</h2>
              <strong className="mono">{pair(current)}</strong>
            </div>
            <div className="between ng-flex ng-caption">
              <span>{monthName(current.month)} gap</span>
              <span className="mono">
                {delta(current.mrrCents, actual.mrrCents, money)} ·{' '}
                {delta(current.clients, actual.activeClients, clients)}
              </span>
            </div>
          </div>
          <div className="between ng-flex">
            <h2>Year-end pace</h2>
            <button className="btn" onClick={() => setForecast(true)}>
              Forecast <ArrowUpRight size={18} aria-hidden />
            </button>
          </div>
          <div className="ng-pace-figure">
            {year.monthlyRequirementCents === null ? (
              closed ? (
                'Year end'
              ) : (
                'No capacity'
              )
            ) : (
              <>
                {money(year.monthlyRequirementCents)}
                <small> / month</small>
              </>
            )}
          </div>
          <p className="ng-caption">
            {year.months
              ? 'Net MRR over ' + year.months + ' months · ' + year.eligibleDates.length + ' eligible days.'
              : 'No eligible workdays left in 2027.'}
          </p>
          {current.id !== annual.id && (
            <div className="ng-gap ng-annual">
              <div className="between ng-flex">
                <span>31 December gap</span>
                <span className="mono">
                  {Math.floor((100 * actual.mrrCents) / annual.mrrCents)}% of MRR target reached
                </span>
              </div>
              <div className="between ng-flex mono">
                <strong>{delta(annual.mrrCents, actual.mrrCents, money)}</strong>
                <span>{delta(annual.clients, actual.activeClients, clients)}</span>
              </div>
            </div>
          )}
        </section>
        <Agreements />
      </div>
      <AIWeeklyCoaching />
      <Trajectory selected={selected} onSelect={setSelected} onEdit={setEditing} />
      {editing && <TargetEditor original={editing} onClose={() => setEditing(null)} />}
      {forecast && <Forecast free={free} onClose={() => setForecast(false)} />}
    </div>
  )
}

function Ledger({ track, onSelect }: { track: Track; onSelect: (track: Track) => void }) {
  const { s } = usePlanner()
  const actions = s.data.occurrences.filter((o) => !o.deletedAt && o.startDate && fields(s, o).action)
  const planned = actions
    .filter((o) => o.status === 'open')
    .sort(
      (a, b) =>
        a.startDate!.localeCompare(b.startDate!) ||
        (a.timing.kind === 'timed' ? a.timing.startMinute : 0) -
          (b.timing.kind === 'timed' ? b.timing.startMinute : 0),
    )
  const completed = actions
    .filter((o) => o.status === 'completed')
    .sort((a, b) => b.completedAt!.localeCompare(a.completedAt!))
  const rows = track === 'Planned' ? planned : completed
  const counts = { Planned: planned.length, Completed: completed.length, Results: s.data.goalResults.length }
  return (
    <section className="ng-ledger">
      <div className="between ng-flex ng-ledger-heading">
        <h2>Activity ledger</h2>
        <AddAction label="Capture" className="btn ghost" />
      </div>
      <div role="group" aria-label="Activity track" className="ng-seg ng-tabs">
        {(['Planned', 'Completed', 'Results'] as const).map((t) => (
          <button key={t} aria-pressed={t === track} onClick={() => onSelect(t)}>
            {t} <span>{counts[t]}</span>
          </button>
        ))}
      </div>
      <div className="panel ng-records ns-tab-pane" key={track}>
        {track === 'Results' ? (
          <Results />
        ) : (
          <>
            <div className={track === 'Planned' ? 'ng-planned' : ''}>
              {rows.map((o) => (
                <div key={o.id} className="ng-event">
                  <div className="ng-caption mono">
                    {o.completedAt ? 'Completed ' + stamp(o.completedAt) : prettyDate(o.startDate!)}
                  </div>
                  <ActionRow occurrence={o} />
                </div>
              ))}
            </div>
            {!rows.length && (
              <p className="ng-blank">
                {track === 'Planned'
                  ? 'No open actions. Use Capture to schedule a LAIS action.'
                  : 'No completed actions yet. Check off a planned action to see it here.'}
              </p>
            )}
            <p className="ng-caption">Only paid agreements increase MRR. Checked actions record effort.</p>
          </>
        )}
      </div>
    </section>
  )
}

type Point = ReturnType<typeof snapshots>[number]
function Trajectory({
  selected,
  onSelect,
  onEdit,
}: {
  selected: MonthKey
  onSelect: (month: MonthKey) => void
  onEdit: (t: MonthlyTarget) => void
}) {
  const { s } = usePlanner()
  const [metric, setMetric] = useState<'MRR' | 'Clients'>('MRR')
  const mrr = metric === 'MRR'
  const points = snapshots(s)
  const activeTarget = targetForMonth(
    points.map((p) => p.target),
    selected,
  )
  const index = points.findIndex((t) => t.target.month === activeTarget.month)
  const { target: month, actual, partial } = points[index]!
  const value = (p: Point, planned: boolean) =>
    planned
      ? mrr
        ? p.target.mrrCents
        : p.target.clients
      : p.actual
        ? mrr
          ? p.actual.mrrCents
          : p.actual.activeClients
        : null
  const short = (n: number) => {
    if (!mrr) return String(n)
    if (n >= 100000000) return 'R' + +(n / 100000000).toFixed(1) + 'm'
    if (n >= 100000) return 'R' + +(n / 100000).toFixed(1) + 'k'
    return money(n)
  }
  const max = Math.max(1, ...points.flatMap((p) => [value(p, true)!, value(p, false) ?? 0]))
  const y = (v: number) => 94 - (85 * v) / max
  const x = (i: number) => i * 100 + 50
  function path(planned: boolean) {
    return points
      .map((p, i) => {
        const n = value(p, planned)
        return n === null ? '' : `${i ? 'L' : 'M'}${x(i)},${y(n)}`
      })
      .join(' ')
  }
  const last = points.findLastIndex((p) => p.actual)
  const cutoff = points[last]?.actual?.asOf
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const frame = scroller.current
    const current = frame?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!frame || !current) return
    // Keep complete columns in view after text scaling, rotation or a rail resize.
    const centre = () => {
      frame.scrollLeft = current.offsetLeft + (current.offsetWidth - frame.clientWidth) / 2
    }
    centre()
    const observer = new ResizeObserver(centre)
    observer.observe(frame)
    observer.observe(current)
    return () => observer.disconnect()
  }, [selected])
  return (
    <section className="panel ng-trajectory" data-metric={metric}>
      <div className="between ng-flex">
        <h2>2027 trajectory</h2>
        <div className="ng-seg" role="group" aria-label="Chart metric">
          {(['MRR', 'Clients'] as const).map((m) => (
            <button key={m} aria-pressed={m === metric} onClick={() => setMetric(m)}>
              {m}
            </button>
          ))}
        </div>
      </div>
      <div className="between ng-flex ng-chart-tools">
        <div className="ng-keys ng-caption">
          <span>{cutoff ? 'Actual to ' + prettyDate(cutoff) : 'No actuals yet'}</span>
          <span>Target</span>
        </div>
        <div className="ng-stepper">
          <button
            className="icon-btn"
            aria-label="Previous trajectory month"
            disabled={index === 0}
            onClick={() => onSelect(points[index - 1].target.month)}
          >
            <ChevronLeft size={20} aria-hidden />
          </button>
          <button
            className="icon-btn"
            aria-label="Next trajectory month"
            disabled={index === points.length - 1}
            onClick={() => onSelect(points[index + 1].target.month)}
          >
            <ChevronRight size={20} aria-hidden />
          </button>
        </div>
      </div>
      <div className="ng-plot">
        <div className="ng-axis" aria-hidden="true">
          <span>{short(max)}</span>
          <span>{short(0)}</span>
        </div>
        <div className="ng-scroll" ref={scroller}>
          <div
            className="ng-chart"
            role="group"
            aria-label={metric + ' by month. Choose a month for exact values.'}
          >
            <svg aria-hidden viewBox="0 0 1200 100" preserveAspectRatio="none" key={metric}>
              {[9, 30.25, 51.5, 72.75, 94].map((n) => (
                <path
                  key={n}
                  d={`M0 ${n}H1200`}
                  stroke="var(--color-hairline)"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              <path
                fill="none"
                d={path(true)}
                stroke="var(--color-muted)"
                strokeWidth="1.5"
                strokeDasharray="4 5"
                vectorEffect="non-scaling-stroke"
              />
              {last >= 0 && (
                <path
                  fill="none"
                  d={path(false)}
                  stroke="var(--ng-actual)"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </svg>
            {points.map((p, i) => {
              const n = value(p, false)
              const t = value(p, true)!
              const label =
                monthName(p.target.month) +
                ' target ' +
                pair(p.target) +
                (p.actual
                  ? '. Actual to ' +
                    prettyDate(p.actual.asOf) +
                    ' ' +
                    money(p.actual.mrrCents) +
                    ' and ' +
                    clients(p.actual.activeClients)
                  : '. No actuals yet.')
              return (
                <button
                  key={p.target.month}
                  aria-label={label}
                  title={label}
                  aria-pressed={month.month === p.target.month}
                  onClick={() => onSelect(p.target.month)}
                >
                  <span className="ng-dots">
                    <i style={{ top: y(t) + '%' }} />
                    {n !== null && <i style={{ top: y(n) + '%' }} className={last === i ? 'ng-end' : ''} />}
                  </span>
                  <b>{n === null ? '—' : short(n)}</b>
                  <span>{monthName(p.target.month).slice(0, 3)}</span>
                </button>
              )
            })}
          </div>
        </div>
      </div>
      <div className="ng-month">
        <div className="ng-month-numbers" aria-live="polite">
          <h3>
            {monthName(month.month)} target{' '}
            {month.locked && (
              <span className="ng-fixed">
                <LockKeyhole aria-hidden size={14} /> Fixed
              </span>
            )}
          </h3>
          <strong className="mono">{pair(month)}</strong>
          <p className="ng-caption mono">
            {actual
              ? (partial ? 'Paid to ' + prettyDate(actual.asOf) : 'Actual') +
                ' · ' +
                money(actual.mrrCents) +
                ' · ' +
                clients(actual.activeClients)
              : 'Upcoming month'}
          </p>
        </div>
        <div>
          <h3>Priority</h3>
          <strong>{month.priority || month.theme || 'Set a monthly priority'}</strong>
          {month.priority && month.theme && <p className="ng-caption">{month.theme}</p>}
          {month.checkpoints.length > 0 && (
            <details className="ng-details">
              <summary>
                {month.checkpoints.length} weekly checkpoint{month.checkpoints.length !== 1 ? 's' : ''}
              </summary>
              {month.checkpoints.map((cp) => (
                <p key={cp.id}>
                  {prettyDate(cp.date)} · {cp.label}
                  {cp.plannedAudits !== null && ` · ${cp.plannedAudits} audits`}
                  {cp.expected && ' · ' + pair(cp.expected)}
                </p>
              ))}
            </details>
          )}
        </div>
        <button className="btn" onClick={() => onEdit(month)}>
          <Pencil size={18} aria-hidden /> Edit target
        </button>
      </div>
    </section>
  )
}

type CheckpointDraft = {
  enabled: boolean
  date: DateKey
  label: string
  planned: string
  amount: string
  clients: string
  id: string
}

function draftPlan(original: MonthlyTarget, plan: TargetPlan) {
  return {
    amount: decimal(plan.mrrCents),
    clients: String(plan.clients),
    priority: plan.priority,
    theme: plan.theme,
    locked: plan.locked,
    weeks: weeks(original.month).map(({ start, end }): CheckpointDraft => {
      const saved = plan.checkpoints.find((w) => w.date >= start && w.date <= end)
      return {
        enabled: Boolean(saved),
        date: saved?.date ?? end,
        label: saved?.label ?? '',
        planned: String(saved?.plannedAudits ?? ''),
        amount: saved?.expected ? decimal(saved.expected.mrrCents) : '',
        clients: String(saved?.expected?.clients ?? ''),
        id: saved?.id ?? original.id + ':week:' + start,
      }
    }),
  }
}

export function TargetEditor({ original, onClose }: { original: MonthlyTarget; onClose: () => void }) {
  const { s, commit } = usePlanner()
  const [form, update] = useState(() => draftPlan(original, original))
  const [restore, setRestore] = useState<number | null>(null)
  const [error, setError] = useState('')
  const history = s.data.targetRevisions.filter((r) => r.targetId === original.id).reverse()
  const month = monthName(original.month)
  const ranges = weeks(original.month)
  const dirty = JSON.stringify(draftPlan(original, original)) !== JSON.stringify(form)
  const patch = (i: number, p: Partial<CheckpointDraft>) =>
    update({ ...form, weeks: form.weeks.map((w, j) => (i === j ? { ...w, ...p } : w)) })
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    try {
      const checkpoints: WeeklyCheckpoint[] = form.weeks
        .filter((w) => w.enabled)
        .map((w) => ({
          id: w.id,
          date: w.date,
          label: w.label.trim(),
          plannedAudits: w.planned.trim() === '' ? null : readNumber(w.planned),
          expected:
            w.amount === '' && w.clients === ''
              ? null
              : {
                  mrrCents: parseCents(w.amount),
                  clients: readNumber(w.clients),
                },
        }))
      const plan: TargetPlan = {
        mrrCents: parseCents(form.amount),
        clients: readNumber(form.clients),
        priority: form.priority.trim(),
        theme: form.theme.trim(),
        locked: form.locked,
        checkpoints,
      }
      if (
        await commit(
          month + ' target saved',
          (draft) =>
            reviseTarget(
              draft,
              original,
              plan,
              restore === null ? 'manual' : 'restore',
              restore === null ? 'Manual edit' : 'Based on revision ' + restore,
            ),
          {
            throwOnError: true,
            undo: (draft) => {
              const current = draft.data.monthlyTargets.find((t) => t.id === original.id)!
              if (current.revision !== original.revision + 1)
                throw new Error('This target has since changed.')
              reviseTarget(draft, current, getPlan(original), 'restore', 'Reversed the latest target edit')
            },
          },
        )
      )
        onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Check the target and weekly figures.')
    }
  }
  return (
    <Sheet
      title="Edit monthly target"
      onClose={onClose}
      dirty={dirty}
      footer={
        <div className="stack">
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="ng-buttons">
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button className="btn primary" type="submit" form="ng-target" disabled={!dirty}>
              Save target
            </button>
          </div>
        </div>
      }
    >
      <form className="ng-form stack" id="ng-target" onSubmit={submit}>
        <div className="between ng-flex">
          <div>
            <h3>{month} 2027</h3>
            <p className="ng-caption">Original · {pair(original.baseline)}</p>
          </div>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setRestore(1)
              update({
                ...form,
                amount: decimal(original.baseline.mrrCents),
                clients: String(original.baseline.clients),
              })
            }}
          >
            Use original levels
          </button>
        </div>
        <div className="ng-fields">
          <label className="field">
            Cumulative MRR (R)
            <input
              required
              inputMode="decimal"
              maxLength={16}
              value={form.amount}
              onChange={(e) => update({ ...form, amount: e.target.value })}
            />
          </label>
          <label className="field">
            Active clients
            <input
              required
              inputMode="numeric"
              maxLength={6}
              value={form.clients}
              onChange={(e) => update({ ...form, clients: e.target.value })}
            />
          </label>
        </div>
        <label className="field">
          Monthly theme
          <input
            maxLength={100}
            value={form.theme}
            placeholder="What defines the month?"
            onChange={(e) => update({ ...form, theme: e.target.value })}
          />
        </label>
        <label className="field">
          Monthly priority
          <input
            maxLength={180}
            value={form.priority}
            placeholder="Choose one priority"
            onChange={(e) => update({ ...form, priority: e.target.value })}
          />
        </label>
        <label className="ng-check">
          <input
            type="checkbox"
            checked={form.locked}
            disabled={original.month < '2027-04' || original.month === '2027-12'}
            onChange={(e) => update({ ...form, locked: e.target.checked })}
          />{' '}
          {original.month < '2027-04' || original.month === '2027-12'
            ? 'Always fixed during reforecasting'
            : 'Keep fixed during reforecasting'}
        </label>
        <details className="ng-details">
          <summary>Weekly checkpoints · {form.weeks.filter((w) => w.enabled).length}</summary>
          <p className="ng-caption">
            Select a week. Set its label and date. Audit counts and the paired targets are optional.
          </p>
          {form.weeks.map((w, i) => (
            <div key={w.id} className="ng-box stack">
              <label className="ng-check">
                <input
                  type="checkbox"
                  checked={w.enabled}
                  onChange={(e) => patch(i, { enabled: e.target.checked })}
                />
                {prettyDate(ranges[i].start)} – {prettyDate(ranges[i].end)}
              </label>
              {w.enabled && (
                <>
                  <label className="field">
                    Checkpoint label
                    <input
                      value={w.label}
                      maxLength={120}
                      onChange={(e) => patch(i, { label: e.target.value })}
                    />
                  </label>
                  <div className="ng-fields">
                    <label className="field">
                      Date
                      <input
                        type="date"
                        min={ranges[i].start}
                        max={ranges[i].end}
                        value={w.date}
                        onChange={(e) => patch(i, { date: e.target.value as DateKey })}
                      />
                    </label>
                    <label className="field">
                      Planned audits
                      <input
                        inputMode="numeric"
                        maxLength={6}
                        value={w.planned}
                        onChange={(e) => patch(i, { planned: e.target.value })}
                      />
                    </label>
                    <label className="field">
                      Expected MRR (R)
                      <input
                        inputMode="decimal"
                        value={w.amount}
                        onChange={(e) => patch(i, { amount: e.target.value })}
                      />
                    </label>
                    <label className="field">
                      Expected clients
                      <input
                        inputMode="numeric"
                        maxLength={6}
                        value={w.clients}
                        onChange={(e) => patch(i, { clients: e.target.value })}
                      />
                    </label>
                  </div>
                </>
              )}
            </div>
          ))}
        </details>
        {history.length > 0 && (
          <details className="ng-details">
            <summary>Revision history · {history.length}</summary>
            {history.map((h) => (
              <div className="ng-box" key={h.id}>
                <h3>{h.reason}</h3>
                <small>
                  {stamp(h.approvedAt)} {timeZoneLabel(h.approvedAt)} · Revision {h.resultingRevision}
                </small>
                {h.before && h.after && (
                  <>
                    <p>Before · {pair(h.before)}</p>
                    <p>After · {pair(h.after)}</p>
                    <p>
                      {h.after.theme || 'No theme'} · {h.after.priority || 'No priority'}
                    </p>
                    <p>
                      {h.after.checkpoints.length} checkpoints · {h.after.locked ? 'Fixed' : 'Flexible'}
                    </p>
                    <button
                      className="btn"
                      type="button"
                      onClick={() => {
                        update(draftPlan(original, h.before!))
                        setRestore(h.resultingRevision - 1)
                        document.getElementById('ng-target')?.scrollIntoView({ block: 'start' })
                      }}
                    >
                      <History size={16} /> Load previous plan
                    </button>
                  </>
                )}
              </div>
            ))}
          </details>
        )}
        {restore !== null && (
          <p role="status" className="ng-caption">
            Review the loaded values before saving.
          </p>
        )}
      </form>
    </Sheet>
  )
}

function Forecast({ free, onClose }: { free: Openings; onClose: () => void }) {
  const { s, commit } = usePlanner()
  const [capacity, setCapacity] = useState(String(s.capacity ?? ''))
  const [rate, setRate] = useState('')
  const [volume, setVolume] = useState('')
  const [error, setError] = useState('')
  const [proposal, review] = useState<ReturnType<typeof reforecast> | null>(null)
  const daily = capacity === '' ? null : readNumber(capacity)
  const invalid = daily !== null && (!Number.isInteger(daily) || daily > 100)
  const model = pace(s, free, invalid ? null : daily)
  const p = model.estimates.at(-1)!
  const changed = capacity !== String(s.capacity ?? '')
  const scenarioWins = Math.max(p.gaps.clients, Math.ceil(p.gaps.mrrCents / parseCents(rate)))
  const volumeNumber = readNumber(volume)
  const conversion =
    p.winsPerAudit === null ? 'Conversion unknown' : (p.winsPerAudit * 100).toFixed(1) + '% conversion'
  const previous = s.data.targetRevisions.filter((r) => r.source === 'approvedReforecast').at(-1)
  const canReverse =
    previous &&
    s.data.targetRevisions
      .filter((r) => r.lastOpId === previous.lastOpId)
      .every((r) =>
        s.data.monthlyTargets.some(
          (t) =>
            t.id === r.targetId &&
            t.revision === r.resultingRevision &&
            t.month >= s.today.slice(0, 7) &&
            s.phase !== 'review',
        ),
      )
  function switchPage(next: typeof proposal) {
    review(next)
    setError('')
    document.getElementById('ng-projection')?.scrollIntoView({ block: 'start' })
  }
  async function save(approve: boolean) {
    try {
      const proposalToApply = approve ? proposal : null
      const count = proposalToApply?.proposals.length ?? 0
      let operation = ''
      const success = await commit(
        approve ? `${count} monthly targets updated` : 'Daily limit saved',
        (draft) => {
          operation = draft.opId
          if (proposalToApply) applyForecast(draft, proposalToApply)
          draft.capacity = daily
        },
        {
          throwOnError: true,
          undo: (draft) => {
            if (proposalToApply) undoForecast(draft, operation)
            if (changed) {
              if (draft.capacity !== daily) throw new Error('Daily capacity has since changed.')
              draft.capacity = s.capacity
            }
          },
        },
      )
      if (success) onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Refresh the forecast and try again.')
    }
  }
  return (
    <Sheet
      title={proposal ? 'Review forecast' : 'Year-end forecast'}
      onClose={onClose}
      dirty={changed || !!proposal}
      footer={
        <div className="stack">
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="ng-buttons">
            {proposal ? (
              <>
                <button className="btn" onClick={() => switchPage(null)}>
                  Back to estimates
                </button>
                {!!proposal.proposals.length && !proposal.impossible.length && (
                  <button className="btn primary" onClick={() => save(true)}>
                    Approve changes
                  </button>
                )}
              </>
            ) : (
              <>
                <button className="btn" onClick={() => switchPage(reforecast(s, free))} disabled={invalid}>
                  Review new targets
                </button>
                {changed ? (
                  <button className="btn primary" disabled={invalid} onClick={() => save(false)}>
                    Save capacity
                  </button>
                ) : (
                  <button className="btn primary" onClick={onClose}>
                    Done
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      }
    >
      <div id="ng-projection" className="ng-form stack">
        {proposal ? (
          <>
            <h3>Q2–Q4 review · {stamp(s.now)} {timeZoneLabel(s.now)}</h3>
            <p>
              Available workdays determine the share of each gap before the next fixed checkpoint. Q1, closed
              months, fixed targets and December stay unchanged. Partial clients round down.
            </p>
            {changed && <p>Approval also saves the daily limit of {daily ?? 'unknown'}.</p>}
            {proposal.impossible.map((m) => (
              <p className="error" key={m}>
                {monthName(m)} has a gap with no eligible days. Free a workday or edit the checkpoint
                manually.
              </p>
            ))}
            {proposal.proposals.map(({ target, plan }) => (
              <div className="ng-box ng-change" key={target.id}>
                <h3>{monthName(target.month)}</h3>
                <p className="mono">Before · {pair(target)}</p>
                <p className="mono">After · {pair(plan)}</p>
              </div>
            ))}
            {!proposal.proposals.length && <p>No open, flexible targets need changing.</p>}
            {canReverse && previous && !changed && (
              <button
                className="btn"
                onClick={async () => {
                  if (await commit('Previous targets restored', (d) => undoForecast(d, previous.lastOpId)))
                    onClose()
                }}
              >
                <Undo2 size={16} /> Reverse {stamp(previous.approvedAt)} forecast
              </button>
            )}
          </>
        ) : (
          <>
            <label className="field">
              Available audits per day
              <input
                inputMode="numeric"
                placeholder="Capacity unknown"
                maxLength={3}
                value={capacity}
                aria-invalid={invalid}
                aria-describedby={invalid ? 'ng-limit-error' : undefined}
                onChange={(e) => setCapacity(e.target.value)}
              />
            </label>
            {invalid && (
              <p className="error" role="alert" id="ng-limit-error">
                Use a whole number from 0 to 100 or leave blank.
              </p>
            )}
            <p className="ng-caption">
              Estimates use free 25-minute blocks from 17:00 {timeZoneLabel(s.now)}. Weekends, protected dates and 15–31
              December stay clear. Audits in the last 30 days may convert after the deadline.
            </p>
            {model.estimates.map((v) => (
              <div key={v.deadline} className="ng-box ng-estimate">
                <div className="between ng-flex">
                  <h3>{prettyDate(v.deadline)} target</h3>
                  <strong className="mono">{pair(v.target)}</strong>
                </div>
                <p className="between ng-flex">
                  Gap <span className="mono">{pair(v.gaps)}</span>
                </p>
                {!!(v.surplus.mrrCents || v.surplus.clients) && <p>Surplus · {pair(v.surplus)}</p>}
                <p className="between ng-flex">
                  {v.monthlyRequirementCents === null
                    ? 'No working months left'
                    : (
                      <>
                        <span>Net MRR per month</span>
                        <strong className="mono">{money(v.monthlyRequirementCents)}</strong>
                      </>
                    )}
                </p>
                <p className="ng-caption">
                  {v.monthlyRequirementCents !== null && money(v.gaps.mrrCents) + ' ÷ ' + v.months + ' months · '}
                  {v.eligibleDates.length} eligible days · {v.blocks} free blocks
                </p>
                <p>
                  {v.availableAuditSlots === null
                    ? 'Capacity unknown'
                    : v.availableAuditSlots === 0
                      ? 'No capacity'
                      : `${v.availableAuditSlots} slots within your daily limit`}
                </p>
                {v.suggestedAudits !== null && (
                  <>
                    <p>
                      {v.estimatedWins} wins · {v.suggestedAudits} audits
                      {v.unservedAudits !== null && ` · ${v.unservedAudits} beyond capacity`}
                    </p>
                    {v.distribution.length > 0 && (
                      <details className="ng-details">
                        <summary>Daily estimate</summary>
                        <p>Whole audits, remainder first. Review overloaded days before scheduling.</p>
                        {v.distribution.map((d) => (
                          <p key={d.date} className={d.audits > d.slots ? 'error' : ''}>
                            {prettyDate(d.date)} · {d.audits} audits · {d.slots} slots{' '}
                            {d.audits > d.slots && '· over limit'}
                          </p>
                        ))}
                      </details>
                    )}
                  </>
                )}
              </div>
            ))}
            <div className="ng-box">
              <h3>{p.suggestedAudits === null ? 'Building a baseline' : 'Observed conversion'}</h3>
              <p className="mono">
                {model.from} to {model.to} · {timeZoneLabel(s.now)}
              </p>
              <p>
                {p.audited} mature audits · {p.linkedWins} linked wins
              </p>
              {p.suggestedAudits !== null && (
                <p>
                  {conversion}
                  {p.auditsPerWin !== null && ' · ' + p.auditsPerWin.toFixed(2) + ' audits per win'}
                </p>
              )}
              <p className="ng-caption">
                Quotas require 20 mature outbound audits and 2 linked first wins within 30 days. Each audit
                and new client can count once.
              </p>
              {p.suggestedAudits !== null && model.median !== null && (
                <p>
                  Median opening rate · {money(Math.floor(model.median))}
                  {!Number.isInteger(model.median) && ' plus ½ cent'}. Use the larger of the client gap or the
                  MRR gap divided by the median and rounded up. Multiply by observed audits per win and round
                  up. Assumes one new client per win without further churn.
                </p>
              )}
              <details className="ng-details">
                <summary>Excluded first-win links</summary>
                <p>
                  {model.missing} unlinked · {model.ineligible} outside the mature cohort or reopened ·{' '}
                  {model.late} outside 0–30 days · {model.duplicates} repeated clients or audits.
                </p>
                <p>Renewals, reactivations, churn and rate adjustments never count as new wins.</p>
              </details>
            </div>
            <details className="ng-details">
              <summary>Try a planning scenario</summary>
              <div className="ng-fields">
                <label className="field">
                  Typical retainer (R)
                  <input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
                </label>
                <label className="field">
                  Audits per win
                  <input inputMode="numeric" value={volume} onChange={(e) => setVolume(e.target.value)} />
                </label>
              </div>
              <p aria-live="polite">
                {parseCents(rate) > 0 && volumeNumber > 0 && Number.isSafeInteger(scenarioWins * volumeNumber)
                  ? `Scenario only · ${scenarioWins} new wins and ${scenarioWins * volumeNumber} audits by 31 December, assuming no churn.`
                  : 'Enter a positive rate and whole audit count to estimate the work.'}
              </p>
            </details>
          </>
        )}
      </div>
    </Sheet>
  )
}
