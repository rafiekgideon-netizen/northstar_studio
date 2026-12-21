'use client'
import { useState } from 'react'
import { ClipboardCheck, ChevronRight, AlarmClock } from 'lucide-react'
import { dayNumber, mondayWeekday, plannerDate } from '@/contract/calendar'
import { replayGoal, resolveGoalEvents } from '@/contract/goal'
import { row, type Session } from '@/session/model'
import { usePlanner } from '@/session/Provider'
import type {
  DateKey,
  ReviewContent,
  ReviewPeriod,
  Pillar,
  PlannerPrompt,
  PlannerReview,
} from '@/types/planner'
import { PillarIcon, pillarLabels } from '@/ui/PillarIcon'
import { Sheet } from '@/ui/Sheet'
import { clock, money, prettyDate, localDate } from '@/ui/format'
import { fields, suggestTime, activeProtection } from './calendar'
import { weekly } from './weekly'
import { periodFacts, openings, applyPlan, type ReviewPlan } from '../review/summary'
import './review.css'

const names = { week: 'Weekly', month: 'Monthly' }
const keys = Object.keys(pillarLabels) as Pillar[]
const blank: ReviewContent = {
  wins: '',
  budgetVarianceNote: '',
  nextMonthNote: null,
  nextPriorityOccurrenceIds: [],
  pillarNotes: { lais: '', trading: '', fitness: '', dayJob: '', family: '', budget: '' },
}
export function span(date: DateKey, period: ReviewPeriod) {
  const monday = dayNumber(date) + 1 - mondayWeekday(date)
  const start = period === 'week' ? plannerDate(Math.max(0, monday)) : ((date.slice(0, 7) + '-01') as DateKey)
  const end =
    period === 'week'
      ? plannerDate(Math.min(364, monday + 6))
      : (new Date(Date.UTC(2027, Number(date.slice(5, 7)), 0)).toISOString().slice(0, 10) as DateKey)
  return { start, end, period }
}
type Span = ReturnType<typeof span>
function existing(s: Session, p: Span) {
  return s.data.reviews.find((r) => r.startDate === p.start && r.period === p.period)
}
function following(p: Span) {
  const first = dayNumber(p.end) + 8 - mondayWeekday(p.end)
  return first < 365 ? span(plannerDate(first), 'week') : null
}
function eligible(s: Session, period: Span | null) {
  return s.data.occurrences
    .filter(
      (o) =>
        period &&
        o.status === 'open' &&
        !o.deletedAt &&
        o.startDate &&
        o.startDate >= period.start &&
        o.startDate <= period.end &&
        o.startDate >= s.today &&
        s.phase !== 'review' &&
        fields(s, o).action &&
        (!activeProtection(s, o.startDate) || o.protectedOverrideAt),
    )
    .sort((a, b) => a.startDate!.localeCompare(b.startDate!))
}
type Kind = PlannerPrompt['kind']
function prompt(s: Session, kind: Kind, start: DateKey) {
  return s.data.plannerPrompts.find((r) => r.kind === kind && r.periodStart === start)
}
function mark(s: Session, kind: Kind, start: DateKey, snooze = false) {
  const old = prompt(s, kind, start)
  const next = {
    snoozedUntil: snooze ? new Date(Date.parse(s.now) + 3600000).toISOString() : null,
    dismissedAt: snooze ? null : s.now,
  }
  if (old) Object.assign(old, next, { updatedAt: s.now, lastOpId: s.opId, revision: old.revision + 1 })
  else s.data.plannerPrompts.push({ ...row(s), kind, periodStart: start, firstShownAt: s.now, ...next })
}
const kindFor = (p: Span) => (p.period === 'week' ? 'weeklyReview' : 'monthlyReview')
export function ReviewForm({ p, date, close }: { p: Span; date: DateKey; close: () => void }) {
  const { s, commit } = usePlanner()
  const old = existing(s, p)
  const [initial] = useState<ReviewContent>(() => ({ ...blank, ...(old?.draft ?? old?.approved?.summary) }))
  const [form, set] = useState(initial)
  const [error, fail] = useState('')
  const next = following(p),
    choices = eligible(s, next)
  const ids = form.nextPriorityOccurrenceIds
  const cutoff = p.end < s.today ? p.end : s.today
  const snap = replayGoal(s.data.goalResults, s.ownerId, cutoff)
  const month = Number(date.slice(5, 7))
  const target = s.data.monthlyTargets[month - 1],
    future = s.data.monthlyTargets[month]
  const events = resolveGoalEvents(s.data.goalResults, s.ownerId).filter(
    (e) => e.date >= p.start && e.date <= cutoff,
  )
  const paid = events.filter((e) => e.kind === 'activate' || e.kind === 'reactivate').length
  const planned = s.data.occurrences.filter(
    (o) =>
      ['open', 'completed'].includes(o.status) &&
      o.startDate &&
      o.endDate &&
      o.startDate <= p.end &&
      o.endDate >= p.start,
  )
  const done = s.data.occurrences.filter(
    (o) =>
      o.completedAt &&
      localDate(o.completedAt) >= p.start &&
      localDate(o.completedAt) <= cutoff &&
      fields(s, o).action,
  )
  const funds = weekly({ ...s, date })
  const facts = periodFacts(s, p)
  // A Monday–Sunday review may straddle two portions of a monthly plan.
  const weeklyPortion = p.period === 'week' && funds?.start === p.start && funds.end === p.end
  const balance = weeklyPortion ? funds.left : facts.planned - facts.spent
  const hasFigures = p.period === 'week' ? !!funds || facts.hasPlan || !!facts.spent : facts.hasPlan || !!facts.spent
  const figures = weeklyPortion ? funds : facts
  const key = p.period + p.start
  const [base] = useState<ReviewPlan>(() => s.reviewPlans[key] ?? { recovery: null, priority: [] })
  const [plan, revise] = useState(base)
  const options = next ? openings(s, next) : null
  const total = ids.length + plan.priority.length
  const dirty =
    JSON.stringify(initial) !== JSON.stringify(form) || JSON.stringify(base) !== JSON.stringify(plan)
  async function save(approve: boolean) {
    try {
      const ok = await commit(
        approve ? 'Review approved' : s.demo ? 'Draft saved for this session' : 'Review draft saved on this device',
        (d) => {
          const prev = existing(d, p)
          if (prev?.revision !== old?.revision)
            throw new Error('The review changed. Reopen it and check the summary.')
          if (
            ids.length > 3 ||
            new Set(ids).size !== ids.length ||
            ids.some((id) => !eligible(d, next).some((o) => o.id === id))
          )
            throw new Error('Remove priorities that are no longer available.')
          if (keys.some((k) => typeof form.pillarNotes[k] !== 'string' || form.pillarNotes[k].length > 300))
            throw new Error('Check your six pillar notes.')
          if (
            approve &&
            !form.wins.trim() &&
            !form.budgetVarianceNote.trim() &&
            !form.nextMonthNote?.trim() &&
            !total &&
            !plan.recovery &&
            !keys.some((k) => form.pillarNotes[k].trim())
          )
            throw new Error('Add a reflection or choose a priority before approving.')
          const selected = next ? applyPlan(d, next, plan, ids, approve) : ids
          if (approve) delete d.reviewPlans[key]
          else d.reviewPlans[key] = structuredClone(plan)
          const updated: PlannerReview = {
            ...(prev ? { ...prev, revision: prev.revision + 1, updatedAt: d.now, lastOpId: d.opId } : row(d)),
            period: p.period,
            startDate: p.start,
            endDate: p.end,
            draft: approve ? null : structuredClone(form),
            approved: approve
              ? {
                  summary: { ...structuredClone(form), nextPriorityOccurrenceIds: selected },
                  approvedAt: d.now,
                  approvalOpId: d.opId,
                }
              : (prev?.approved ?? null),
          }
          if (prev) d.data.reviews[d.data.reviews.indexOf(prev)] = updated
          else d.data.reviews.push(updated)
          if (approve) mark(d, kindFor(p), p.start)
        },
        { throwOnError: true },
      )
      if (ok) close()
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Check this review.')
    }
  }
  return (
    <Sheet title={names[p.period] + ' review'} onClose={close} dirty={dirty}>
      <div className="stack rv">
        <div className="between rv-period">
          <span className="mono">{prettyDate(p.start)} – {prettyDate(p.end)} · 2027</span>
          {(old?.draft || old?.approved) && <strong>{old.draft ? 'Draft' : 'Approved'}</strong>}
        </div>
        {old?.approved && (
          <details>
            <summary>
              Approved on {prettyDate(localDate(old.approved.approvedAt) as DateKey)} · view summary
            </summary>
            <p>{old.approved.summary.wins}</p>
            <p>{old.approved.summary.budgetVarianceNote}</p>
            {keys.map((k) => (
              <p key={k} className="rv-identity">
                <PillarIcon pillar={k} size={18} />
                <span>{pillarLabels[k]} · {old.approved!.summary.pillarNotes[k] || '—'}</span>
              </p>
            ))}
            <p>{old.approved.summary.nextMonthNote}</p>
            {old.approved.summary.nextPriorityOccurrenceIds.map((id) => {
              const o = s.data.occurrences.find((r) => r.id === id)
              return <p key={id}>Priority · {o ? fields(s, o).title : 'Unavailable'}</p>
            })}
          </details>
        )}
        <div className="rv-facts">
          <section className="rv-results">
            <h3 className="rv-identity"><PillarIcon pillar="lais" size={20} /> North Star</h3>
            <p>
              {p.start > cutoff || s.phase === 'preview'
                ? 'Planning period'
                : 'Actuals to ' + prettyDate(cutoff)}
            </p>
            {p.start <= cutoff && s.phase !== 'preview' && (
              <>
                <strong className="mono">
                  {money(snap.mrrCents)} MRR · {snap.activeClients}{' '}
                  {snap.activeClients === 1 ? 'client' : 'clients'}
                </strong>
                <p>
                  {done.length} {done.length === 1 ? 'action' : 'actions'} completed · {paid} paid{' '}
                  {paid === 1 ? 'start' : 'starts'} · {events.filter((e) => e.kind === 'churn').length} churned
                </p>
              </>
            )}
            <p>
              Month-end target · <span className="mono">{money(target.mrrCents)} / {target.clients}{' '}
              {target.clients === 1 ? 'client' : 'clients'}</span>
            </p>
            <p>
              {facts.focus} focus {facts.focus === 1 ? 'minute' : 'minutes'} · {facts.protectedDays.length} protected {facts.protectedDays.length === 1 ? 'day' : 'days'}
            </p>
          </section>
          <section className="rv-household">
            <h3 className="rv-identity">
              <PillarIcon pillar="budget" size={20} />
              {p.period === 'week' ? 'Weekly funds' : 'Monthly allocations'}
            </h3>
            {hasFigures ? (
              <>
                <strong className={balance < 0 ? 'mono error' : 'mono'}>
                  {balance < 0 ? 'Over by ' + money(-balance) : money(balance) + ' left'}
                </strong>
                <p><span className="mono">{money(figures.planned)}</span> planned · <span className="mono">{money(figures.spent)}</span> spent</p>
              </>
            ) : <p>No budget set</p>}
            {facts.deficits.map((v, i) => (
              <p key={i} className="error">{v}</p>
            ))}
            {facts.bills.map((b) => (
              <p key={b.id}>
                {b.label} · {prettyDate(b.date)} · {b.settled ? 'Settled' : 'Due'} {money(b.amountCents!)}
              </p>
            ))}
            {facts.unknown && <p>Cash unknown · add opening cash in Budget.</p>}
            {facts.forecast.map((f, i) => (
              <p key={i} className="error">
                Projected shortfall · {money(f.amountCents)} ·{' '}
                {f.date === 'opening' ? 'opening' : prettyDate(f.date)}
              </p>
            ))}
          </section>
        </div>
        <h3 className="rv-note-title">Your notes</h3>
        <label className="field">
          What went well?
          <textarea
            rows={2}
            maxLength={800}
            value={form.wins}
            onChange={(e) => set({ ...form, wins: e.target.value })}
          />
        </label>
        <label className="field">
          Budget notes
          <input
            maxLength={500}
            value={form.budgetVarianceNote}
            onChange={(e) => set({ ...form, budgetVarianceNote: e.target.value })}
          />
        </label>
        <h3>Pillars and household</h3>
        <p>Review planned entries and note any time you want to protect.</p>
        <div className="rv-columns">
          {keys.map((k) => (
            <label key={k} className="field">
              <span className="rv-identity">
                <PillarIcon pillar={k} size={20} />
                {pillarLabels[k]} · {planned.filter((o) => fields(s, o).pillar === k).length}
              </span>
              <input
                maxLength={300}
                placeholder="Optional note"
                value={form.pillarNotes[k]}
                onChange={(e) => set({ ...form, pillarNotes: { ...form.pillarNotes, [k]: e.target.value } })}
              />
            </label>
          ))}
        </div>
        {p.period === 'month' && future && (
          <label className="field">
            Next month · {future.theme || future.month}
            <span className="mono">
              {money(future.mrrCents)} / {future.clients} {future.clients === 1 ? 'client' : 'clients'}
            </span>
            <input
              maxLength={500}
              value={form.nextMonthNote ?? ''}
              placeholder="What should change?"
              onChange={(e) => set({ ...form, nextMonthNote: e.target.value || null })}
            />
          </label>
        )}
        {next && (
          <>
            <h3>Next week · {total} / 3 priorities</h3>
            <p>
              {prettyDate(next.start)} – {prettyDate(next.end)} · Choose scheduled North Star actions.
              Approval keeps their dates and times.
            </p>
            {!choices.length && <p>No scheduled actions yet. Choose an opening below.</p>}
            {choices.map((o) => (
              <label className="rv-choice" key={o.id}>
                <input
                  type="checkbox"
                  checked={ids.includes(o.id)}
                  disabled={!ids.includes(o.id) && total >= 3}
                  onChange={(e) =>
                    set({
                      ...form,
                      nextPriorityOccurrenceIds: e.target.checked
                        ? [...ids, o.id]
                        : ids.filter((i) => i !== o.id),
                    })
                  }
                />
                <span>
                  {fields(s, o).title}
                  <small>
                    {prettyDate(o.startDate!)} ·{' '}
                    {o.timing.kind === 'timed' ? clock(o.timing.startMinute) : 'All day'}
                  </small>
                </span>
              </label>
            ))}
          </>
        )}
        {next && options && (
          <div className="stack rv-facts">
            <h3>Protect time</h3>
            <label className="field">
              Reserve a day for family or recovery
              <select
                value={plan.recovery ?? ''}
                onChange={(e) => revise({ ...plan, recovery: (e.target.value || null) as DateKey | null })}
              >
                <option value="">Keep current protections</option>
                {plan.recovery && !options.rest.includes(plan.recovery) && (
                  <option value={plan.recovery}>Unavailable · choose again</option>
                )}
                {options.rest.map((d) => (
                  <option key={d} value={d} disabled={plan.priority.some((a) => a.date === d)}>
                    {prettyDate(d)}
                  </option>
                ))}
              </select>
            </label>
            <h3>Schedule a priority</h3>
            <p>New 25-minute actions and recovery days enter the calendar only after approval.</p>
            {plan.priority.map((item, i) => (
              <div key={item.date}>
                <label className="field">
                  {prettyDate(item.date)} · {clock(item.minute)}
                  <input
                    aria-label={'New priority ' + (i + 1)}
                    value={item.title}
                    maxLength={140}
                    onChange={(e) =>
                      revise({
                        ...plan,
                        priority: plan.priority.map((v, j) =>
                          i === j ? { ...v, title: e.target.value } : v,
                        ),
                      })
                    }
                  />
                </label>
                <button
                  className="btn ghost"
                  onClick={() => revise({ ...plan, priority: plan.priority.filter((_, j) => i !== j) })}
                >
                  Remove slot
                </button>
              </div>
            ))}
            {total < 3 && (
              <div className="rv-columns">
                {options.available
                  .filter((v) => v.date !== plan.recovery && !plan.priority.some((a) => a.date === v.date))
                  .map((v) => (
                    <button
                      key={v.date}
                      className="btn"
                      onClick={() => revise({ ...plan, priority: [...plan.priority, { ...v, title: '' }] })}
                    >
                      + {prettyDate(v.date)} · {clock(v.minute)}
                    </button>
                  ))}
              </div>
            )}
            {!options.available.length && <p>No free evening slots. Check the next week in Plan.</p>}
          </div>
        )}
        {ids
          .filter((id) => !choices.some((o) => o.id === id))
          .map((id) => (
            <button
              type="button"
              key={id}
              className="btn"
              onClick={() => set({ ...form, nextPriorityOccurrenceIds: ids.filter((i) => i !== id) })}
            >
              Remove unavailable priority
            </button>
          ))}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="rv-columns rv-decision">
          <button className="btn" disabled={!dirty} onClick={() => save(false)}>
            Save draft
          </button>
          <button className="btn primary" disabled={!dirty && !old?.draft} onClick={() => save(true)}>
            {old?.approved ? 'Update approval' : 'Approve review'}
          </button>
        </div>
      </div>
    </Sheet>
  )
}

export default function Review() {
  const { s, commit, selectDate } = usePlanner()
  const [opened, set] = useState<{ date: DateKey; p: Span } | null>(null)
  const week = span(s.date, 'week'),
    month = span(s.date, 'month')
  const current = s.phase === 'active' && s.today === s.date
  const due = [week, month].filter((p) => {
    const item = prompt(s, kindFor(p), p.start)
    return (
      current &&
      s.today === p.end &&
      !existing(s, p)?.approved &&
      (!item?.snoozedUntil || item.snoozedUntil <= s.now)
    )
  })
  const planned = s.data.occurrences.some(
    (o) =>
      fields(s, o).action &&
      ((o.status === 'open' &&
        o.startDate &&
        o.startDate <= week.end &&
        o.endDate &&
        o.endDate >= week.start) ||
        (o.completedAt && localDate(o.completedAt) >= week.start && localDate(o.completedAt) <= week.end)),
  )
  let slot: DateKey | undefined
  if (current && !planned && !prompt(s, 'noGoalTime', week.start)) {
    const from = Math.max(0, dayNumber(s.today))
    const to = Math.min(364, dayNumber(week.end))
    for (let n = from; n <= to; n++) {
      if (suggestTime(s, plannerDate(n)) !== null) {
        slot = plannerDate(n)
        break
      }
    }
  }
  return (
    <section className="panel stack rv" aria-label="Review">
      <div className="between">
        <h2>Review</h2>
        <ClipboardCheck size={20} className="muted" />
      </div>
      {slot && (
        <div className="rv-facts">
          <h3>No Goal Time Scheduled</h3>
          <p>
            Next 25-minute opening · {prettyDate(slot)} at {clock(suggestTime(s, slot)!)}
          </p>
          <button
            className="btn"
            onClick={async () => {
              if (await commit('Use Quick capture to plan the opening.', (d) => mark(d, 'noGoalTime', week.start)))
                selectDate(slot!)
            }}
          >
            View day
          </button>
          <button
            className="btn ghost"
            onClick={async () => await commit('Reminder dismissed', (d) => mark(d, 'noGoalTime', week.start))}
          >
            Dismiss
          </button>
        </div>
      )}
      {due.length > 0 && (
        <div className="rv-facts">
          <h3>{due.map((p) => names[p.period]).join(' + ')} review due</h3>
          {due.length > 1 && due.map((p) => (
            <button
              key={p.period}
              className="btn ghost"
              onClick={async () => await commit(names[p.period] + ' review snoozed for one hour',
                (d) => mark(d, kindFor(p), p.start, true))}
            >
              Snooze {names[p.period].toLowerCase()} review
            </button>
          ))}
          <button
            className="btn ghost"
            onClick={async () =>
              await commit('Snoozed for one hour', (d) => {
                for (const p of due) mark(d, kindFor(p), p.start, true)
              })
            }
          >
            <AlarmClock size={16} /> Snooze 1 hour{due.length > 1 && ' · Both reviews'}
          </button>
        </div>
      )}
      {[week, month].map((p) => {
        const item = existing(s, p)
        return (
          <button
            key={p.period}
            data-review={p.period}
            className="rv-link"
            onClick={() => set({ date: s.date, p })}
          >
            <span>
              {item?.draft ? 'Resume ' : ''}
              {names[p.period]} review
              <small>
                {prettyDate(p.start)} – {prettyDate(p.end)}
                {item?.draft ? ' · Draft' : item?.approved ? ' · Approved' : ''}
              </small>
            </span>
            <ChevronRight size={18} />
          </button>
        )
      })}
      {opened && <ReviewForm {...opened} close={() => set(null)} />}
    </section>
  )
}
