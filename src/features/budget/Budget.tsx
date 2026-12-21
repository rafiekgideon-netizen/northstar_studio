'use client'
import { useEffect, useState } from 'react'
import {
  ArrowLeftRight,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Landmark,
  Pencil,
  Plus,
  SlidersHorizontal,
} from 'lucide-react'
import { usePlanner } from '@/session/Provider'
import { PillarIcon } from '@/ui/PillarIcon'
import { useTools } from '@/shell/Tools'
import type { BudgetGroup, MonthKey } from '@/types/planner'
import { budgetDate, budgetPortions } from '@/contract/budget'
import { fullDate, prettyDate, money, localTime, timeZoneLabel } from '@/ui/format'
import {
  activeBudgetMonth,
  weekly,
  weeklyRows,
  monthlyRows,
  payday,
  summary,
  transactions,
  graph,
} from './selectors'
import { ImportButton, useImport } from './statements/Import'
import { BudgetSheet } from './BudgetSheet'
import { AIBudgetInsights } from './AIBudgetInsights'
import {
  Item,
  Rows,
  Strip,
  fmt,
  groups,
  monthName,
  months,
  percent,
  runLabel,
  sign,
  span,
  type Open,
  type Target,
} from './BudgetParts'
import './budget.css'

export function QuickExpense({
  className = 'btn bu-primary',
  label = 'Expense',
}: {
  className?: string
  label?: string
}) {
  const [show, setShow] = useState(false)
  return (
    <>
      <button type="button" data-quick-expense="" className={className} onClick={() => setShow(true)}>
        <Plus size={17} aria-hidden />
        {label}
      </button>
      {show && <BudgetSheet initial={{ kind: 'expense' }} close={() => setShow(false)} />}
    </>
  )
}

const tabs = { weekly: 'Weekly', monthly: 'Monthly', cash: 'Cash flow' }
type Overview = ReturnType<typeof summary>
function incomeText(n: number | null) {
  return n === null ? 'Set amount' : money(n)
}

export default function Budget() {
  const { s, selectDate } = usePlanner()
  const { openImport } = useImport()
  const { budgetTarget, clearBudgetTarget, budgetMode: mode, setBudgetMode: setMode, openPilot } = useTools()
  const [sheet, show] = useState<Target | null>(null)
  const m = activeBudgetMonth(s.date)
  const mIndex = months.indexOf(m)
  const selectMonth = (v: MonthKey) => selectDate(budgetDate(v, Number(s.date.slice(-2))))
  useEffect(() => {
    if (!budgetTarget) return
    const frame = requestAnimationFrame(() => {
      const { kind, id } = budgetTarget
      if (kind === 'weekly' || kind === 'monthly' || kind === 'cash') setMode(kind)
      else if (kind === 'import') openImport()
      else show({ kind, id })
      clearBudgetTarget()
    })
    return () => cancelAnimationFrame(frame)
  }, [budgetTarget, clearBudgetTarget, setMode, openImport])
  const u = summary(s, m)
  const recent = transactions(s).filter((t) => t.date.startsWith(m))
  const when =
    s.phase === 'review'
      ? '31 December 2027 · Year in review'
      : fullDate(s.today) + ' · ' + localTime(s.now) + ' ' + timeZoneLabel(s.now)
  return (
    <div className="bu-root stack">
      <div className="bu-tools">
        <div className="bu-title">
          <h1>Budget</h1>
          <p className="bu-note">{when}</p>
        </div>
        <div className="bu-month">
          <button
            className="icon-btn"
            aria-label="Previous budget month"
            disabled={!mIndex}
            onClick={() => selectMonth(months[mIndex - 1])}
          >
            <ChevronLeft size={18} />
          </button>
          <div className="bu-picker">
            <span aria-hidden="true">
              {monthName(m).slice(0, 3)} 2027 <ChevronDown size={14} />
            </span>
            <select
              aria-label="Budget month"
              value={m}
              onChange={(e) => selectMonth(e.target.value as MonthKey)}
            >
              {months.map((mo) => (
                <option key={mo} value={mo}>
                  {monthName(mo)} 2027
                </option>
              ))}
            </select>
          </div>
          <button
            className="icon-btn"
            aria-label="Next budget month"
            disabled={mIndex === 11}
            onClick={() => selectMonth(months[mIndex + 1])}
          >
            <ChevronRight size={18} />
          </button>
        </div>
        <div className="bu-actions">
          <span className="bu-import">
            <ImportButton />
          </span>
          <QuickExpense />
        </div>
        <div className="bu-tabs" role="group" aria-label="Budget view">
          {(Object.keys(tabs) as (keyof typeof tabs)[]).map((t) => (
            <button key={t} aria-pressed={t === mode} onClick={() => setMode(t)}>
              {tabs[t]}
            </button>
          ))}
        </div>
      </div>
      {s.phase === 'preview' && (
        <p className="bu-note">
          Plan now. Actual transactions start on 1 January 2027. Use the sample workspace to try posting.
        </p>
      )}
      <AIBudgetInsights month={m} />
      <div className="bu-split">
        <div className="stack ns-tab-pane" key={mode}>
          {mode === 'weekly' ? (
            <Week u={u} open={show} />
          ) : mode === 'monthly' ? (
            <Monthly u={u} open={show} />
          ) : (
            <Cash u={u} open={show} />
          )}
          <section className="panel stack">
            <div className="between bu-wrap">
              <h2>Recent transactions</h2>
              <button className="btn ghost" onClick={() => show({ kind: 'ledger' })}>
                View all ({recent.length})
              </button>
            </div>
            <Rows list={recent.slice(0, 5)} open={show} />
            <div className="bu-actions">
              <button className="btn" onClick={() => show({ kind: 'extra' })}>
                <Plus size={16} /> Income
              </button>
              <button className="btn" onClick={() => show({ kind: 'transfer' })}>
                <ArrowLeftRight size={16} /> Transfer
              </button>
              <button className="btn ghost" onClick={() => show({ kind: 'history' })}>
                Change history
              </button>
            </div>
          </section>
        </div>
        <aside className="stack">
          {mode !== 'cash' && (
            <section className="panel stack">
              <div className="between">
                <h2>Household cash</h2>
                <button
                  className="icon-btn"
                  aria-label="Edit opening cash"
                  onClick={() => show({ kind: 'opening' })}
                >
                  <Pencil size={18} />
                </button>
              </div>
              <button
                className="bu-metric"
                onClick={() => show({ kind: u.cash == null ? 'opening' : 'cash' })}
              >
                {u.cash === null ? 'Set opening cash' : money(u.cash)}
                <small>
                  {u.cash === null
                    ? 'Balance unknown · Exclude liquid reserves'
                    : 'Available in the spending account'}
                </small>
              </button>
              {mode === 'weekly' && <Commitments u={u} open={show} compact />}
              <button className="btn" onClick={() => setMode('cash')}>
                View cash flow <ChevronRight size={16} />
              </button>
            </section>
          )}
          <Runway u={u} open={show} />
          {mode === 'cash' && <Commitments u={u} open={show} />}
          <section className="panel stack">
            <h2>Ask Co-Pilot</h2>
            <button className="bu-callout" onClick={() => openPilot('budget')}>
              “Can we afford R800 this week?” <ChevronRight size={17} />
            </button>
            <p className="bu-note">Compare posted spending, bills and your remaining envelope.</p>
          </section>
        </aside>
      </div>
      {sheet && <BudgetSheet initial={sheet} close={() => show(null)} />}
    </div>
  )
}

function Week({ u, open }: { u: Overview; open: Open }) {
  const { s, selectDate } = usePlanner()
  const m = activeBudgetMonth(s.date)
  const slots = budgetPortions(m, 0)
  const p = slots.find((x) => x.start <= s.date && s.date <= x.end) ?? (s.date < slots[0].start ? slots[0] : slots[slots.length - 1])
  const w = weekly(s)
  const left = w ? percent(w.left, w.planned) : null
  const bill = u.outstanding[0]
  return (
    <>
      <section className="panel stack bu-hero">
        <button className="bu-hero-main" onClick={() => open({ kind: 'week' })}>
          <span className="bu-week">
            <span className="between bu-wrap">
              <span className="bu-legend">
                <PillarIcon pillar="budget" size={18} />
                {w && w.left < 0 ? 'Over budget' : 'Week left'} · {span(p.start, p.end)}
              </span>
              <span className="bu-range">
                Portion {slots.indexOf(p) + 1} of {slots.length} <ChevronRight size={16} aria-hidden />
              </span>
            </span>
            <span className="bu-week-total">
              <strong className={w && w.left < 0 ? 'error' : ''}>{w ? money(w.left) : 'Set a plan'}</strong>
              {left !== null && left >= 0 && <span className="mono">{left}% left</span>}
            </span>
            {left !== null && left >= 0 && <Strip ratio={left} />}
            <span className="bu-note">
              {w ? money(w.spent) + ' spent of ' + money(w.planned) : 'Fund a variable category to begin'}
            </span>
          </span>
        </button>
        <div className="bu-slots" role="group" aria-label="Weeks">
          {slots.map((x) => (
            <button
              aria-label={span(x.start, x.end)}
              key={x.start}
              aria-pressed={x === p}
              onClick={() => selectDate(s.today >= x.start && s.today <= x.end ? s.today : x.start)}
            >
              {Number(x.start.slice(-2))}
              {x.days > 1 && '–' + Number(x.end.slice(-2))}
            </button>
          ))}
        </div>
        {bill && (
          <div className="bu-next">
            <Item
              icon={<CalendarDays size={16} />}
              label={bill.label}
              value={money(bill.amountCents)}
              hint={'Next unpaid bill · ' + (bill.dueDate ? prettyDate(bill.dueDate) : 'Date needed')}
              onClick={() => open({ kind: 'bill', id: bill.id })}
            />
          </div>
        )}
      </section>
      <Spending open={open} weeklyView />
    </>
  )
}

function Spending({ open, weeklyView = false }: { open: Open; weeklyView?: boolean }) {
  const { s } = usePlanner()
  const [actual, setActual] = useState(false)
  const wk = weeklyView ? weeklyRows(s) : []
  const list = weeklyView && wk.length ? wk : monthlyRows(s, activeBudgetMonth(s.date))
  const groupKeys: BudgetGroup[] = weeklyView ? ['variable'] : ['fixedEssentials', 'debtSavings', 'variable']
  return (
    <section className={'panel stack bu-spending' + (actual ? ' bu-actual' : '')}>
      <div className="between bu-wrap">
        <h2>{weeklyView ? 'Weekly envelopes' : 'Allocations'}</h2>
        <div className="row bu-coltools">
          <button className="btn bu-coltoggle" onClick={() => setActual(!actual)}>
            <ArrowLeftRight size={14} />
            {actual ? 'Planned' : 'Actual'}
          </button>
          <button
            aria-label="Manage categories"
            className="icon-btn"
            onClick={() => open({ kind: 'categories' })}
          >
            <SlidersHorizontal size={19} />
          </button>
        </div>
      </div>
      <div className="bu-cols bu-note">
        <span>Category</span>
        <span className="bu-plan">Planned</span>
        <span className="bu-spent">Actual</span>
        <span>Remaining</span>
      </div>
      {groupKeys.map((g) => (
        <div key={g}>
          {!weeklyView && <h3 className="eyebrow bu-group">{groups[g]}</h3>}
          {list
            .filter((r) => r.category.group === g)
            .map((r) => {
              const w = wk.find((a) => a.category.id === r.category.id)
              const unplanned = !r.allocation || (!r.planned && r.spent > 0)
              const danger = r.left < 0
              const state = unplanned
                ? r.spent
                  ? 'Unbudgeted'
                  : 'No plan'
                : danger
                  ? 'Over budget'
                  : w?.burn.projectedOverrun
                    ? 'Projected overrun'
                    : null
              return (
                <button
                  className="bu-cat"
                  key={r.category.id}
                  onClick={() => open({ kind: weeklyView ? 'portion' : 'allocation', id: r.category.id })}
                >
                  <span className="bu-cols">
                    <span className="bu-catname">
                      {r.category.label}
                      {r.planned > 0 && <Strip ratio={percent(r.left, r.planned)} />}
                    </span>
                    <span className="mono bu-plan">{r.allocation ? money(r.planned) : '—'}</span>
                    <span className="mono bu-spent">{money(r.spent)}</span>
                    <b className={'mono' + (danger ? ' error' : '')}>
                      {!r.allocation && !r.spent ? '—' : money(r.left)}
                    </b>
                  </span>
                  {(!!w?.portion.inboundCents || state) && (
                    <span className="bu-category-notes">
                      {w && !!w.portion.inboundCents && <small>{sign(w.portion.inboundCents)} carried</small>}
                      {state && <small className={danger ? 'error' : ''}>{state}</small>}
                    </span>
                  )}
                </button>
              )
            })}
          {!list.some((r) => r.category.group === g) && <p className="bu-note">No categories here yet.</p>}
        </div>
      ))}
      {weeklyView && wk.length > 0 && (
        <p className="bu-note">
          Bars show what’s left. Unused funds carry only when enabled. Deficits always carry within the month.
        </p>
      )}
      <div className="bu-actions">
        <button className="btn" onClick={() => open({ kind: 'category' })}>
          <Plus size={16} /> Category
        </button>
        <button className="btn" onClick={() => open({ kind: 'move' })}>
          Reallocate
        </button>
        {weeklyView && (
          <button className="btn ghost" onClick={() => open({ kind: 'share' })}>
            Insights
          </button>
        )}
      </div>
    </section>
  )
}

function Monthly({ u, open }: { u: Overview; open: Open }) {
  const { s } = usePlanner()
  const p = u.plan
  return (
    <>
      <section className="panel stack bu-hero">
        <button className="bu-hero-main" onClick={() => open({ kind: 'plan' })}>
          <span>
            <span className="bu-legend">
              <PillarIcon pillar="budget" size={18} />
              {(p.unallocatedCents ?? 0) < 0 ? 'Overallocated' : 'Unallocated'} · {monthName(u.month.month)}
            </span>
            <strong className={(p.unallocatedCents ?? 0) < 0 ? 'error' : ''}>
              {fmt(p.unallocatedCents)}
            </strong>
            <span className="bu-note">
              {money(p.allocatedCents)} allocated · {fmt(p.plannedCents)} planned
            </span>
          </span>
          <ChevronRight size={18} aria-hidden />
        </button>
        {p.plannedCents !== null && p.plannedCents > 0 && (
          <Strip ratio={percent(p.allocatedCents, p.plannedCents)} />
        )}
      </section>
      <section className="panel stack">
        <div className="between bu-wrap bu-income-heading">
          <h2>Planned income</h2>
          <span className="bu-note">Expected</span>
        </div>
        <div>
          {u.plans.map((p) => {
            const paid = graph(s).incomeReceipts.find((r) => r.planId === p.id)
            const extra = s.finance.extras
              .filter((e) => !e.deletedAt && e.planId === p.id)
              .reduce((n, e) => n + e.amountCents, 0)
            const off = p.source === 'laisDraw' && !u.month.drawEnabled
            const day = payday(p)
            return (
              <Item
                key={p.id}
                icon={
                  p.source === 'laisDraw' ? <PillarIcon pillar="lais" size={20} />
                    : paid ? <CheckCircle2 className="bu-received" size={18} aria-hidden />
                    : <Landmark size={18} aria-hidden />
                }
                label={s.finance.labels[p.source]}
                value={off ? 'Off' : incomeText(p.expectedCents)}
                hint={
                  paid
                    ? (
                      <span className="bu-received">
                        Received {money(paid.amountCents + extra)}
                        {extra ? ' · Split receipt' : ' · ' + prettyDate(paid.date)}
                      </span>
                    )
                    : off
                      ? 'Optional forecast'
                      : day
                        ? prettyDate(day) + (p.overrideDate ? ' · Override' : '') + ' · Awaiting receipt'
                        : 'Date needed'
                }
                onClick={() => open({ kind: 'income', id: p.id })}
              />
            )
          })}
        </div>
        <button className="btn" onClick={() => open({ kind: 'extra' })}>
          Record income
        </button>
      </section>
      {u.forecast.firstShortfall && (
        <button className="bu-callout error" onClick={() => open({ kind: 'forecast' })}>
          First shortfall ·{' '}
          {u.forecast.firstShortfall.date === 'opening'
            ? 'Opening'
            : prettyDate(u.forecast.firstShortfall.date)}{' '}
          · {money(u.forecast.firstShortfall.amountCents)}
          <ChevronRight size={16} />
        </button>
      )}
      <Commitments u={u} open={open} />
      <Spending open={open} />
    </>
  )
}

function Commitments({ u, open, compact = false }: { u: Overview; open: Open; compact?: boolean }) {
  const content = (
    <>
      <div className="between bu-wrap">
        <h2>{compact ? 'Next payments' : 'Bills'}</h2>
        <button className="btn ghost" onClick={() => open({ kind: 'bills' })}>
          View all
        </button>
      </div>
      <div>
        {u.outstanding.slice(0, compact ? 3 : 10).map((b) => (
          <Item
            key={b.id}
            label={b.label}
            icon={<CalendarDays size={16} />}
            value={money(b.amountCents)}
            hint={[
              'Unpaid',
              b.dueDate ? prettyDate(b.dueDate) : 'Date needed',
              b.overridden ? 'Override' : b.ruleId ? 'Monthly' : 'One-off',
            ].join(' · ')}
            onClick={() => open({ kind: 'bill', id: b.id })}
          />
        ))}
        {!u.outstanding.length && <p className="bu-note">No outstanding bills.</p>}
      </div>
      {!compact && (
        <button className="btn" onClick={() => open({ kind: 'bill' })}>
          <Plus size={16} /> Add bill
        </button>
      )}
    </>
  )
  return compact ? content : <section className="panel stack">{content}</section>
}

function Cash({ u, open }: { u: Overview; open: Open }) {
  const f = u.forecast
  const a = f.firstShortfall
  return (
    <>
      <section className="panel stack bu-hero">
        <button className="bu-hero-main" onClick={() => open({ kind: 'cash' })}>
          <span>
            <span className="bu-legend">
              <PillarIcon pillar="budget" size={18} />
              Household cash · {monthName(u.month.month)}
            </span>
            <strong className={(u.cash ?? 0) < 0 ? 'error' : ''}>{fmt(u.cash)}</strong>
            <span className="bu-note">
              {u.cash === null
                ? 'Set the starting balance to calculate cash'
                : u.cash < 0
                  ? 'Spending account deficit · Excludes reserves'
                  : 'Spending account · Excludes reserves'}
            </span>
          </span>
          <ChevronRight size={18} aria-hidden />
        </button>
        <div>
          <Item
            label="Opening cash"
            value={fmt(u.month.openingCashCents)}
            onClick={() => open({ kind: 'opening' })}
          />
          <Item
            label="Income received"
            value={sign(u.received)}
            onClick={() => open({ kind: 'ledger', related: 'income' })}
          />
          <Item
            label="Expenses"
            value={money(-u.spent)}
            onClick={() => open({ kind: 'ledger', related: 'expense' })}
          />
          <Item
            label="Refunds"
            value={sign(u.refunded)}
            onClick={() => open({ kind: 'ledger', related: 'refund' })}
          />
          <Item
            label="Reserve transfers"
            hint="Net effect on spending cash"
            value={sign(-u.transferred)}
            onClick={() => open({ kind: 'ledger', related: 'reserve' })}
          />
        </div>
      </section>
      <section className="panel stack">
        <h2>Cash forecast</h2>
        <Item label="Outstanding bills" value={money(u.unpaid)} onClick={() => open({ kind: 'bills' })} />
        <Item
          label="Other earmarks"
          value={money(u.month.earmarkedCents)}
          onClick={() => open({ kind: 'opening' })}
        />
        <Item
          label="Projected cash"
          value={fmt(f.projectedCents)}
          hint="Dated commitments and planned income"
          onClick={() => open({ kind: 'forecast' })}
        />
        {a && (
          <button className="bu-callout error" onClick={() => open({ kind: 'forecast' })}>
            First shortfall · {a.date === 'opening' ? 'Opening' : prettyDate(a.date)} · {money(a.amountCents)}
            <ChevronRight size={16} />
          </button>
        )}
        <p className="bu-note">
          {u.cash === null ? 'Set opening cash to calculate a balance. ' : ''}
          {f.incomplete.length ? f.incomplete.length + ' unpriced or undated items excluded. ' : ''}Estimate
          excludes unplanned spending and other earmarks.
        </p>
      </section>
      <section className="panel stack">
        <h2>Surplus</h2>
        <Item
          label="Realised this month"
          value={money(u.surplus.realisedCents)}
          onClick={() => open({ kind: 'cash' })}
        />
        <Item
          label="Available to save"
          hint="Preview after contributions, unpaid bills and earmarks"
          value={fmt(u.surplus.canSaveCents)}
          onClick={() => open({ kind: 'cash' })}
        />
        {(u.surplus.canSaveCents ?? 0) > 0 && (
          <button className="btn primary" onClick={() => open({ kind: 'save' })}>
            What if I save this?
          </button>
        )}
      </section>
    </>
  )
}

function Runway({ u, open }: { u: Overview; open: Open }) {
  const { s } = usePlanner()
  const active = u.scenario.draw.mode === 'sustainable'
  const base = u.runway.withoutDraw
  const retained = u.plans.find((p) => p.source === 'partnerSalary' && p.recurringConfirmed)
  return (
    <section className="panel stack">
      <div className="between">
        <h2>Freedom Runway</h2>
        <button className="icon-btn" aria-label="Runway settings" onClick={() => open({ kind: 'scenario' })}>
          <SlidersHorizontal size={18} />
        </button>
      </div>
      <button className="bu-metric" onClick={() => open({ kind: 'scenario' })}>
        {runLabel(base)}
        <small>Without {s.finance.labels.ownerSalary} or draw</small>
        {base.state === 'months' && (
          <span className="bu-equation mono">
            {fmt(u.reserves)} ÷ {money(base.shortfallCents)} monthly gap
          </span>
        )}
      </button>
      {base.state === 'months' && (
        <div className="bu-rail" aria-hidden>
          {Array.from({ length: 12 }, (_, i) => (
            <Strip key={i} ratio={(base.months - i) * 100} />
          ))}
        </div>
      )}
      <div>
        <Item label="Liquid reserves" value={fmt(u.reserves)} onClick={() => open({ kind: 'reserve' })} />
        <Item
          label="Essential costs"
          value={u.month.essentialsReviewed ? money(u.essentials) : 'Review'}
          onClick={() => open({ kind: 'review' })}
        />
        <Item
          label={s.finance.labels.partnerSalary}
          value={fmt(retained?.expectedCents ?? null)}
          hint={retained ? 'Assumes this income continues' : 'Confirm recurring income'}
          onClick={() => open({ kind: 'income', id: u.plans.find((p) => p.source === 'partnerSalary')?.id })}
        />
        <Item
          label="With sustainable draw"
          value={active ? runLabel(u.runway.selected) : 'Compare'}
          hint={active ? 'Scenario only · no income posted' : undefined}
          onClick={() => open({ kind: 'scenario' })}
        />
      </div>
      <button className="btn" onClick={() => open({ kind: 'transfer' })}>
        <ArrowLeftRight size={16} /> Move money
      </button>
    </section>
  )
}
