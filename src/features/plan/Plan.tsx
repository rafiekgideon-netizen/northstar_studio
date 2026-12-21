'use client'
import {
  createContext,
  useContext,
  useMemo,
  useRef,
  useState,
  useEffect,
  useCallback,
  type RefObject,
  type ReactNode,
} from 'react'
import {
  ArrowUpRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Circle,
  CornerDownRight,
  Flag,
  Grid2x2,
  Logs,
  Pencil,
  Plus,
  Repeat2,
  SlidersHorizontal,
  CalendarPlus,
  Check,
  ChevronDown,
  ArrowDownLeft,
  X,
} from 'lucide-react'
import type { DateKey, DatedTiming, MonthlyTarget, Occurrence, SeriesScope } from '@/types/planner'
import { MonthBoard } from '@/features/board/Board'
import { usePlanner } from '@/session/Provider'
import type { Session } from '@/session/model'
import { useTools } from '@/shell/Tools'
import { navigate } from '@/shell/navigation'
import { PillarIcon, pillarLabels } from '@/ui/PillarIcon'
import { Sheet } from '@/ui/Sheet'
import { clock, money, prettyDate } from '@/ui/format'
import { mondayWeekday } from '@/contract/calendar'
import { EditSheet } from '@/features/today/Daily'
import { TargetEditor } from '@/features/goal/Goal'
import {
  activeProtection,
  fields,
  ReviewRequired,
  saveEntry,
  toggleEntry,
  undoCalendar,
} from '@/features/today/calendar'
import { transactions } from '@/features/budget/selectors'
import { parseMilestones, addMilestones } from './milestones'
import {
  buildIndex,
  cutoff,
  flagged,
  focusMinutes,
  fmtRange,
  jump,
  monthOf,
  months,
  order,
  visibleIndex,
  week,
  type Filters,
  type Item,
  type Period,
} from './indexing'
import { ink, MonthGrid, MonthTiles, Plate, Quarter, SymbolName } from './Calendar'
import Matrix, { type MatrixMemory } from './Matrix'
import './plan.css'

const clean: Filters = { only: '', hideRoutines: false }
type Memory = {
  filters: Filters
  setFilters: (f: Filters) => void
  matrix: boolean
  layout: (matrix: boolean) => void
  position: MatrixMemory
  focus: RefObject<Record<string, string>>
  remember: (mode: string, query: string) => void
}
const Context = createContext<Memory | null>(null)
function Store({ children }: { children: ReactNode }) {
  const [filters, setFilters] = useState(clean)
  const [matrix, layout] = useState(false)
  const focus = useRef<Record<string, string>>({})
  const remember = (mode: string, query: string) => {
    focus.current[mode] = query
  }
  const position = useRef<MatrixMemory['current']>(null)
  return (
    <Context.Provider value={{ filters, setFilters, matrix, layout, position, focus, remember }}>
      {children}
    </Context.Provider>
  )
}
export function PlanProvider({ children }: { children: ReactNode }) {
  const { s } = usePlanner()
  return <Store key={s.ownerId}>{children}</Store>
}
function FilterSheet({ close }: { close: () => void }) {
  const { filters, setFilters } = useContext(Context)!
  const [local, set] = useState(filters)
  return (
    <Sheet
      title="Filter calendar"
      onClose={close}
      footer={
        <div className="between">
          <button className="btn ghost" onClick={() => set(clean)}>
            Reset
          </button>
          <button
            className="btn primary"
            onClick={() => {
              setFilters(local)
              close()
            }}
          >
            Apply filters
          </button>
        </div>
      }
    >
      <div className="stack">
        <div className="p27-filter-options" role="group" aria-label="Show pillar">
          {(['', ...order] as const).map((p) => (
            <button
              key={p}
              className="btn"
              aria-pressed={local.only === p}
              onClick={() => set({ ...local, only: p })}
            >
              {p ? <SymbolName p={p} /> : 'All pillars'}
              {local.only === p && <Check size={16} />}
            </button>
          ))}
        </div>
        <label className="row p27-check">
          <input
            type="checkbox"
            checked={local.hideRoutines}
            onChange={(e) => set({ ...local, hideRoutines: e.target.checked })}
          />{' '}
          Hide routines and repeating entries
        </label>
        <p className="muted">Hidden work still counts towards conflicts, daily load and the yearly totals.</p>
      </div>
    </Sheet>
  )
}
function Milestones({ close }: { close: () => void }) {
  const { commit, selectDate } = usePlanner()
  const [text, set] = useState('')
  const [review, setReview] = useState<ReturnType<typeof parseMilestones> | null>(null)
  const [error, warn] = useState('')
  const submit = async () => {
    try {
      if (!review) {
        setReview(parseMilestones(text))
        warn('')
        return
      }
      let id = ''
      if (
        await commit(
          'Milestones added',
          (d) => {
            id = d.opId
            addMilestones(d, review)
          },
          { throwOnError: true, undo: (d) => undoCalendar(d, id) },
        )
      ) {
        selectDate(review[0].date)
        close()
      }
    } catch (e) {
      warn(e instanceof Error ? e.message : 'Check your dates.')
    }
  }
  return (
    <Sheet
      title="Add family dates"
      onClose={close}
      dirty={!!text}
      footer={
        <div className="between">
          {review ? (
            <button
              className="btn ghost"
              onClick={() => {
                setReview(null)
                warn('')
              }}
            >
              Edit
            </button>
          ) : (
            <span />
          )}
          <button
            className="btn primary"
            onClick={submit}
            aria-label={review?.length === 1 ? 'Confirm 1 dates' : undefined}
          >
            {review
              ? 'Confirm ' + review.length + (review.length === 1 ? ' date' : ' dates')
              : 'Review dates'}
          </button>
        </div>
      }
    >
      <div className="stack">
        <p>
          Paste birthdays and anniversaries, one per line. These are private, all-day milestones in your planner.
        </p>
        {!review ? (
          <label className="field">
            2027 date and title
            <textarea
              rows={6}
              maxLength={8000}
              placeholder="2027-07-30 Family birthday"
              value={text}
              onChange={(e) => {
                set(e.target.value)
                warn('')
              }}
            />
          </label>
        ) : (
          review.map((t, i) => (
            <p key={i}>
              <b className="mono">{prettyDate(t.date)}</b> · {t.title}
            </p>
          ))
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </div>
    </Sheet>
  )
}

type Proposal = {
  o: Occurrence
  timing: DatedTiming
  label: string
  flag?: boolean
  scope: SeriesScope
  revision: number
  warning?: string
  error?: string
}
function useTransactions() {
  const { s, commit, selectDate, notify } = usePlanner()
  const [pending, set] = useState<Proposal | null>(null)
  async function transact(p: Proposal, accepted = false) {
    if (!accepted && !p.flag && s.data.entries.some((e) => e.id === p.o.entryId && e.repeat)) {
      set(p)
      return
    }
    let id = ''
    try {
      const applied = await commit(
        p.label,
        (d) => {
          id = d.opId
          const next = p.flag ? flagged(d, p.o) : fields(d, p.o)
          saveEntry(d, { ...next, timing: p.timing, scope: p.scope, approved: accepted && !!p.warning }, p.o)
        },
        { expectedRevision: p.revision, throwOnError: true, undo: (d) => undoCalendar(d, id) },
      )
      if (applied) {
        set(null)
        if (!p.flag) selectDate(p.timing.startDate)
      }
    } catch (e) {
      if (e instanceof ReviewRequired) set({ ...p, warning: e.message })
      else if (accepted) set({ ...p, error: e instanceof Error ? e.message : 'Please review this change.' })
      else notify(e instanceof Error ? e.message : 'Please review this change.')
    }
  }
  const guard = pending && (
    <Sheet
      title={pending.warning ? 'Check this slot' : 'Review change'}
      onClose={() => set(null)}
      footer={
        <div className="between">
          <button className="btn ghost" onClick={() => set(null)}>
            Cancel
          </button>
          <button className="btn primary" disabled={!!pending.error} onClick={() => transact(pending, true)}>
            {pending.warning ? 'Keep this slot' : 'Apply change'}
          </button>
        </div>
      }
    >
      <div className="stack">
        <h3>{fields(s, pending.o).title}</h3>
        <p>
          {fmtRange(pending.o.startDate!, pending.o.endDate!)} →{' '}
          {fmtRange(pending.timing.startDate, pending.timing.endDate)}
        </p>
        {!pending.flag && s.data.entries.some((e) => e.id === pending.o.entryId && e.repeat) && (
          <>
            <label className="field">
              Change
              <select
                value={pending.scope}
                onChange={(e) =>
                  set({
                    ...pending,
                    scope: e.target.value as SeriesScope,
                    warning: undefined,
                    error: undefined,
                  })
                }
              >
                <option value="one">This occurrence</option>
                <option value="fromHere">This and future</option>
                <option value="series">Whole series</option>
              </select>
            </label>
            <small className="muted">
              Series changes preserve completed and individually edited entries.
            </small>
          </>
        )}
        {pending.warning && <p role="alert">{pending.warning}</p>}
        {pending.error && (
          <p className="error" role="alert">
            {pending.error}
          </p>
        )}
      </div>
    </Sheet>
  )
  return {
    guard,
    move: (o: Occurrence, timing: DatedTiming, resize: boolean) =>
      transact({
        o,
        timing,
        label: resize ? 'Entry resized' : 'Entry moved',
        scope: 'one',
        revision: s.revision,
      }),
    flag: (o: Occurrence) => {
      if (o.timing.kind !== 'undated')
        transact({
          o,
          timing: o.timing,
          label: fields(s, o).action ? 'Goal flag removed' : 'LAIS Goal Action flagged',
          scope: 'one',
          flag: true,
          revision: s.revision,
        })
    },
  }
}
const duration = (m: number) =>
  m >= 60 ? Math.floor(m / 60) + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : '') : m + 'm'
function Agenda({
  items,
  edit,
  flag,
  busy,
  filtered,
  reset,
}: {
  items: Item[]
  edit: (item: Item) => void
  flag: (o: Occurrence) => void
  busy: number
  filtered: boolean
  reset: () => void
}) {
  const { s, commit } = usePlanner()
  const { openCapture } = useTools()
  const complete = async (o: Occurrence) => {
    let id = ''
    await commit(
      o.status === 'open' ? 'Task completed' : 'Reopened',
      (d) => {
        id = d.opId
        toggleEntry(d, o)
      },
      { undo: (d) => undoCalendar(d, id), kind: o.status === 'open' ? 'check' : 'neutral' },
    )
  }
  return (
    <section className="panel p27-agenda" id="plan-agenda" aria-label="Selected day agenda">
      <div className="between p27-agenda-heading">
        <div>
          <h2 aria-live="polite">
            {week[mondayWeekday(s.date) - 1]} {prettyDate(s.date).padStart(6, '0')}
          </h2>
          <span className="mono muted">
            {items.length} {items.length === 1 ? 'entry' : 'entries'} · {duration(busy)} busy
            {activeProtection(s) ? ' · Light day' : ''}
          </span>
        </div>
        {s.phase !== 'review' && (
          <button className="icon-btn" aria-label={'Add to ' + prettyDate(s.date)} onClick={openCapture}>
            <Plus size={20} />
          </button>
        )}
      </div>
      {!items.length && (
        <div className="p27-empty">
          <CalendarDays size={24} />
          <span>{filtered ? 'No matching entries' : 'Nothing scheduled'}</span>
          {filtered ? (
            <button className="btn" onClick={reset}>
              Clear filters
            </button>
          ) : (
            s.phase !== 'review' && (
              <button className="btn" onClick={openCapture}>
                Plan this day
              </button>
            )
          )}
        </div>
      )}
      {items.map((t) => {
        const task = t.type === 'event' && t.f.kind === 'task'
        const check = task && s.phase === 'active' && t.start <= s.today
        const timed = t.type === 'event' && t.o.timing.kind === 'timed' ? t.o.timing : null
        const marker = t.type === 'marker' ? t.mark : null
        const sign = marker?.kind === 'bill' ? 'Bill' : 'Payday'
        const time = t.minute < 0 ? (marker ? sign : 'All day') : clock(t.start < s.date ? 0 : t.minute)
        return (
          <div key={t.id} className="p27-entry" style={ink(t.pillar)} data-item={t.id} data-closed={t.done}>
            <button
              className="p27-inspect"
              onClick={() => edit(t)}
              aria-label={`${marker ? 'View' : 'Edit'} ${t.title}, ${time}, ${pillarLabels[t.pillar]}${t.done ? ', complete' : ''}`}
            >
              <span className="p27-clock">
                {time}
                {timed && <small>{t.end > s.date ? '24:00' : clock(timed.endMinute || 1440)}</small>}
              </span>
              <span className="p27-detail">
                <b>{t.title}</b>
                {marker ? (
                  <small>
                    <PillarIcon pillar={t.pillar} size={16} />
                    {t.minute >= 0 ? sign + ' · ' : ''}
                    {marker.amountCents === null ? 'Amount unknown' : money(marker.amountCents)} ·{' '}
                    {marker.settled ? (marker.kind === 'bill' ? 'Paid' : 'Received') : 'Planned'}
                  </small>
                ) : (
                  <small>
                    <PillarIcon pillar={t.pillar} size={16} />
                    {pillarLabels[t.pillar]}
                    {t.type === 'event' && t.routine && <Repeat2 size={16} aria-label="Repeats" />}
                    {t.type === 'event' && t.f.kind === 'milestone' ? ' · Milestone' : ''}
                    {t.done ? ' · Done' : ''}
                  </small>
                )}
                {t.start !== t.end && <small>{fmtRange(t.start, t.end)}</small>}
              </span>
              {marker && <ArrowUpRight size={16} />}
            </button>
            {t.type === 'event' && task && (
              <div className="row p27-actions">
                {!t.done && s.phase !== 'review' && (
                  <button
                    className="icon-btn"
                    aria-pressed={!!t.f.action}
                    title="LAIS Goal Action"
                    aria-label={'LAIS Goal Action for ' + t.title}
                    onClick={() => flag(t.o)}
                  >
                    <Flag size={20} fill={t.f.action ? 'currentColor' : 'none'} />
                  </button>
                )}
                {check && (
                  <button
                    className="icon-btn"
                    aria-label={(t.done ? 'Reopen ' : 'Complete ') + t.title}
                    onClick={() => complete(t.o)}
                  >
                    <Circle size={22} />
                    <Check size={14} className="p27-check-mark" />
                  </button>
                )}
              </div>
            )}
          </div>
        )
      })}
    </section>
  )
}
function Mission({
  period,
  edit,
  direction,
}: {
  period: Period
  edit: (target: MonthlyTarget) => void
  direction: number
}) {
  const { s } = usePlanner()
  const target = s.data.monthlyTargets.find((t) => t.month === period.key)!
  const actual = cutoff(s, period)
  // The plate compares paid revenue to this month’s target. A future period has no actuals.
  const fraction = actual && target.mrrCents > 0 ? actual.mrrCents / target.mrrCents : null
  return (
    <section className="panel p27-mission">
      <button className="p27-theme" aria-label="Edit monthly theme and targets" onClick={() => edit(target)}>
        <span>
          <strong>{target.theme || 'Set a monthly theme'}</strong> <Pencil size={16} />
        </span>
        <Plate key={period.key} direction={direction} month={period.i + 1} fraction={fraction} />
      </button>
      <button className="p27-score" onClick={() => navigate('/goal')} title="Open goal ledger">
        <span className="p27-paid">
          <span className="p27-metric-label">
            <PillarIcon pillar="lais" size={16} /> {actual ? 'Paid MRR' : 'Target MRR'}
          </span>
          <span className="p27-target">
            {actual && <><b>{money(actual.mrrCents)}</b> / </>}{money(target.mrrCents)}
          </span>
          {fraction !== null && <span className="p27-fraction">{Math.round(fraction * 1000) / 10}%</span>}
        </span>
        <span className="p27-clients">
          <span className="p27-metric-label">Clients</span>
          <span className="p27-target">{actual && <><b>{actual.activeClients}</b> / </>}{target.clients}</span>
          <span className="muted">
            {actual ? 'To ' + prettyDate(actual.asOf) : 'Targets only'} <ArrowUpRight size={16} />
          </span>
        </span>
      </button>
    </section>
  )
}
function Checkpoints({ period, edit }: { period: Period; edit: (target: MonthlyTarget) => void }) {
  const { s } = usePlanner()
  const { openReview, openPilot } = useTools()
  const target = s.data.monthlyTargets.find((t) => t.month === period.key)!
  return (
    <section className="panel stack p27-checkpoints">
      <div className="between">
        <h2>Monthly priority</h2>
        <button className="icon-btn" aria-label="Edit priority and checkpoints" onClick={() => edit(target)}>
          <Pencil size={17} />
        </button>
      </div>
      <p>{target.priority || 'Choose one outcome to focus on this month.'}</p>
      <h3>Weekly checkpoints</h3>
      {target.checkpoints.length ? (
        target.checkpoints.map((c) => (
          <div key={c.id} className="p27-checkpoint">
            <span className="mono">{prettyDate(c.date)}</span>
            <div>
              {c.label}
              {c.plannedAudits !== null && <p>{c.plannedAudits} audits</p>}
              {c.expected && (
                <small>
                  {money(c.expected.mrrCents)} · {c.expected.clients} clients
                </small>
              )}
            </div>
          </div>
        ))
      ) : (
        <button className="btn" onClick={() => edit(target)}>
          Set checkpoints
        </button>
      )}
      {s.phase !== 'review' && (
        <button className="btn" onClick={() => openPilot('month')}>
          <CalendarPlus size={20} /> AI Month Planner
        </button>
      )}
      <button className="btn ghost" onClick={() => openReview('month')}>
        Review {period.name}
        <ArrowUpRight size={16} />
      </button>
    </section>
  )
}
// Tick snapshots reuse the immutable business graph. Cache only by graph, never by date or mutable draft.
const indices = new WeakMap<Session['data'], ReturnType<typeof buildIndex>>()
function projection(s: Session) {
  let view = indices.get(s.data)
  if (!view) {
    view = buildIndex(s)
    indices.set(s.data, view)
  }
  return view
}
function Annual({ base }: { base: ReturnType<typeof buildIndex> }) {
  const { s } = usePlanner()
  const actual = cutoff(s, monthOf(s.today))
  const tx = transactions(s).filter((t) => t.date <= s.today && s.phase !== 'preview')
  const spend = tx.reduce(
    (v, t) => v + (t.kind === 'expense' ? t.amountCents : t.kind === 'refund' ? -t.amountCents : 0),
    0,
  )
  const received = tx.reduce((v, t) => v + (t.kind === 'income' ? t.amountCents : 0), 0)
  const allocated = s.data.allocations.filter(
    (a) => !a.deletedAt && a.month <= monthOf(s.today).key && s.phase !== 'preview',
  )
  const variance = allocated.reduce((v, a) => v + a.amountCents, 0) - spend
  const actions = base.items.filter((t) => t.type === 'event' && t.f.action && t.done).length
  const max = Math.max(1, ...Object.values(base.byPillar))
  return (
    <section className="panel stack p27-annual">
      <div className="between">
        <h2>2027 in numbers</h2>
        <small className="muted">All pillars</small>
      </div>
      <div className="p27-year-stats">
        {[
          ['Planned', duration(base.planned)],
          ['Completed', base.done],
          ['Goal actions done', actions],
          ['Unscheduled', base.unscheduled],
          ['Focus time', duration(focusMinutes(s))],
          ['Paid MRR', actual ? money(actual.mrrCents) : '—'],
          ['Active clients', actual ? actual.activeClients : '—'],
        ].map(([title, value]) => (
          <div key={title}>
            <small>{title}</small>
            <b>{value}</b>
          </div>
        ))}
      </div>
      <div className="p27-annual-detail">
        <div>
          <h3>Planned time</h3>
          {order.map((p) => (
            <div key={p} className="p27-breakdown" style={ink(p)}>
              <SymbolName p={p} />
              <span>
                <i style={{ width: (100 * base.byPillar[p]) / max + '%' }} />
              </span>
              <b>{duration(base.byPillar[p])}</b>
            </div>
          ))}
          <small className="muted">
            The total counts overlapping minutes once. Non-busy tasks without a time count as unscheduled.
          </small>
        </div>
        <div>
          <h3>Household cash</h3>
          {[
            ['Receipts', money(received)],
            ['Spend after refunds', money(spend)],
            ['Net before reserves', money(received - spend)],
            ['Allocated less spend', allocated.length ? money(variance) : 'No plan'],
          ].map(([k, v]) => (
            <p key={k} className="between">
              <span>{k}</span>
              <b>{s.phase === 'preview' ? '—' : v}</b>
            </p>
          ))}
          <small className="muted">
            {s.phase === 'preview'
              ? 'Actuals begin in 2027.'
              : 'Cash and paid results through ' +
                prettyDate(s.today) +
                '. Variance uses whole monthly allocations up to that month.'}
          </small>
        </div>
      </div>
    </section>
  )
}
export default function Plan({ mode }: { mode: 'month' | 'year' }) {
  const year = mode === 'year'
  const { s, selectDate } = usePlanner()
  const { openCapture, openBudget } = useTools()
  const { filters, setFilters, matrix, layout, position, focus, remember } = useContext(Context)!
  const base = projection(s)
  const index = useMemo(() => visibleIndex(base, filters), [base, filters])
  const filtered = !!(filters.only || filters.hideRoutines)
  const [filter, show] = useState(false)
  const [family, paste] = useState(false)
  const [target, amend] = useState<MonthlyTarget | null>(null)
  const [editing, setEdit] = useState<Occurrence | null>(null)
  const [direction, setDir] = useState(0)
  const { guard, move, flag } = useTransactions()
  const period = monthOf(s.date)
  const today = s.phase === 'active' ? s.today : null
  const choose = (day: DateKey) => {
    if (monthOf(day) !== period) setDir(day < s.date ? -1 : 1)
    selectDate(day)
  }
  const jumpMonth = (i: number) => choose(jump(s.date, i))
  const drill = useCallback(
    (day: DateKey) => {
      selectDate(day)
      navigate('/plan/month')
    },
    [selectDate],
  )
  useEffect(() => {
    const query = focus.current[mode]
    if (!query) return
    const id = requestAnimationFrame(() => {
      if (document.activeElement?.matches('main,body'))
        document.querySelector<HTMLElement>(query)?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(id)
  }, [focus, mode])
  const edit = (item: Item) => {
    if (item.type === 'marker') {
      choose(item.start)
      openBudget({ kind: item.mark.kind, id: item.id })
    } else setEdit(item.o)
  }
  const agenda = (
    <Agenda
      items={index.days.get(s.date) ?? []}
      busy={base.occupied.get(s.date) ?? 0}
      edit={edit}
      flag={flag}
      filtered={filtered}
      reset={() => setFilters(clean)}
    />
  )
  return (
    <div
      className="stack p27"
      onFocusCapture={(e) => {
        if (e.target.closest('dialog')) return
        const attributes = ['data-plan-day', 'data-month', 'data-ruler-date', 'data-span', 'data-item', 'data-open-board']
        for (const key of attributes) {
          const target = e.target.closest('[' + key + ']')
          if (!target) continue
          remember(
            mode,
            '[' +
              key +
              '="' +
              CSS.escape(target.getAttribute(key)!) +
              '"]' +
              (target === e.target
                ? ''
                : e.target.classList.contains('p27-resize')
                  ? ' .p27-resize'
                  : ' button'),
          )
          return
        }
      }}
    >
      <div className="p27-toolbar">
        <div className="p27-head">
          <h1>Plan</h1>
          <div className="p27-seg" role="group" aria-label="Calendar view">
            <button
              aria-pressed={!year}
              onClick={() => {
                if (year) navigate('/plan/month')
              }}
            >
              Month
            </button>
            <button
              aria-pressed={year}
              onClick={() => {
                if (!year) navigate('/plan/year')
              }}
            >
              Year
            </button>
          </div>
          <button
            className="btn"
            onClick={() => choose(s.today)}
            title={today ? 'Jump to today' : 'Jump to ' + prettyDate(s.today)}
          >
            {today ? 'Today' : s.phase === 'preview' ? '1 Jan' : '31 Dec'}
          </button>
        </div>
        <div className="p27-sub">
          <div className="p27-step">
            <button
              className="icon-btn"
              aria-label="Previous month"
              disabled={period.i === 0}
              onClick={() => jumpMonth(period.i - 1)}
            >
              <ChevronLeft size={19} />
            </button>
            <div className="p27-jump">
              <span aria-hidden>
                <span className="p27-jump-short">{period.name.slice(0, 3)}</span>
                <span className="p27-jump-long">{period.name}</span> 2027 <ChevronDown size={16} />
              </span>
              <select
                aria-label="Jump to month"
                value={period.i}
                onChange={(e) => jumpMonth(Number(e.target.value))}
              >
                {months.map((m) => (
                  <option value={m.i} key={m.key}>
                    {m.name} 2027
                  </option>
                ))}
              </select>
            </div>
            <button
              className="icon-btn"
              aria-label="Next month"
              disabled={period.i === 11}
              onClick={() => jumpMonth(period.i + 1)}
            >
              <ChevronRight size={19} />
            </button>
          </div>
          <div className="p27-tools">
            <button
              className="btn"
              aria-pressed={filtered}
              aria-label="Filter calendar"
              title="Filter calendar"
              onClick={() => show(true)}
            >
              <SlidersHorizontal size={20} /> <span>Filter</span>
            </button>
            {s.phase !== 'review' && (
              <button className="btn" aria-label="New entry" title="New entry" onClick={openCapture}>
                <Plus size={20} /> <span>New entry</span>
              </button>
            )}
          </div>
        </div>
      </div>
      {filtered && (
        <div>
          <button
            className="btn p27-clear"
            aria-label="Clear calendar filters"
            onClick={() => setFilters(clean)}
          >
            {filters.only && <SymbolName p={filters.only} />}
            {filters.hideRoutines ? ' Routines hidden' : ''}
            <X size={14} />
          </button>
        </div>
      )}
      {year ? (
        <>
          <div className="p27-year-nav">
            <div className="p27-seg" role="group" aria-label="Year view">
              <button aria-pressed={!matrix} onClick={() => layout(false)}>
                <Grid2x2 size={18} /> Grid
              </button>
              <button aria-pressed={matrix} onClick={() => layout(true)}>
                <Logs size={18} /> Matrix
              </button>
            </div>
            <Quarter date={s.date} select={choose} />
          </div>
          <div className="p27-year-layout" data-matrix={matrix}>
            {matrix ? (
              <Matrix
                memory={position}
                date={s.date}
                today={today}
                index={index}
                filters={filters}
                readOnly={s.phase === 'review'}
                select={selectDate}
                drill={drill}
                edit={edit}
                move={move}
              />
            ) : (
              <MonthTiles date={s.date} today={today} index={index} select={drill} />
            )}
            <div className="p27-year-day">
              {agenda}
              <button className="btn" onClick={() => drill(s.date)}>
                <CornerDownRight size={18} /> Open {period.name}
              </button>
            </div>
          </div>
          <Annual base={base} />
        </>
      ) : (
        <>
          <Mission period={period} edit={amend} direction={direction} />
          <div className="p27-split">
            <MonthGrid date={s.date} today={today} index={index} select={choose} />
            <div className="stack p27-details">
              {agenda}
              <MonthBoard period={period} />
              <Checkpoints period={period} edit={amend} />
            </div>
            <div className="p27-legend">
              {order.map((p) => (
                <button
                  key={p}
                  aria-pressed={filters.only === p}
                  onClick={() => setFilters({ ...filters, only: filters.only === p ? '' : p })}
                >
                  <SymbolName p={p} />
                </button>
              ))}
              <small className="muted">
                <ArrowDownLeft size={16} /> Payday
                <ArrowUpRight size={16} /> Bill
                <Check size={16} /> Done
              </small>
              {s.phase !== 'review' && (
                <button className="btn ghost" onClick={() => paste(true)}>
                  <Plus size={16} /> Add family dates
                </button>
              )}
            </div>
          </div>
        </>
      )}
      {filter && <FilterSheet close={() => show(false)} />}
      {family && <Milestones close={() => paste(false)} />}
      {target && <TargetEditor original={target} onClose={() => amend(null)} />}
      {editing && <EditSheet occurrence={editing} close={() => setEdit(null)} />}
      {guard}
    </div>
  )
}
