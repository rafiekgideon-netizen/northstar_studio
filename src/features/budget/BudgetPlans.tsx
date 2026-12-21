'use client'
import { useState } from 'react'
import { identity, type Session } from '@/session/model'
import { money, prettyDate } from '@/ui/format'
import type { Allocation, BudgetGroup, DateKey, MonthKey } from '@/types/planner'
import { budgetEnvelopes, budgetPortions } from '@/contract/budget'
import { addCategory, reallocate, saveBudget, setLabel } from './commands'
import { activeBudgetMonth, graph, parseCents, portions, summary, transactions, weeklyRows } from './selectors'
import {
  Amount,
  Category,
  Check,
  Day,
  Field,
  Form,
  Nominal,
  Time,
  Void,
  cents,
  minute,
  read,
  type Editor,
} from './BudgetFields'
import { Item, Rows, groups, monthName, months, sign, span } from './BudgetParts'

export function Salary(props: Editor) {
  const { s, t, open } = props
  const g = graph(s)
  const plan = g.incomePlans.find((r) => r.id === t.id)
  if (!plan) return <p>Choose an income plan in Monthly.</p>
  const month = g.budgetMonths.find((m) => m.month === plan.month)!
  const label = s.finance.labels[plan.source]
  const draw = plan.source === 'laisDraw'
  const receipt = g.incomeReceipts.find((r) => r.planId === plan.id)
  const additional = s.finance.extras.filter((e) => !e.deletedAt && e.planId === plan.id)
  return (
    <>
      <h3>
        {label} · {monthName(plan.month)}
      </h3>
      {receipt ? (
        <>
          <Item
            label="Received"
            value={money(receipt.amountCents)}
            hint={prettyDate(receipt.date)}
            onClick={() => open({ kind: 'transaction', id: receipt.id })}
          />
          {additional.map((part) => (
            <Item
              key={part.id}
              label={part.merchant}
              value={money(part.amountCents)}
              hint={'Additional receipt · ' + prettyDate(part.date)}
              onClick={() => open({ kind: 'transaction', id: part.id })}
            />
          ))}
          {!draw && (
            <button className="btn" onClick={() => open({ kind: 'extra', related: plan.id })}>
              Additional payment
            </button>
          )}
        </>
      ) : (
        (!draw || month.drawEnabled) && (
          <button className="btn" onClick={() => open({ kind: 'receipt', related: plan.id })}>
            Record receipt
          </button>
        )
      )}
      <Form
        editor={props}
        button="Save income plan"
        save={(d, f) => {
          const enabled = f.has('enabled')
          const expectedCents = read(f, 'amount') ? cents(f) : null
          if (draw && enabled && expectedCents === null) throw new Error('Enter the forecast draw first.')
          if (read(f, 'label') !== label) setLabel(d, plan.source, read(f, 'label'))
          saveBudget(
            d,
            'incomePlans',
            {
              month: plan.month,
              source: plan.source,
              recurringConfirmed: !draw && f.has('recurring'),
              expectedCents,
              nominalDay: read(f, 'nominal') ? Number(read(f, 'nominal')) : null,
              overrideDate: (read(f, 'date') || null) as DateKey | null,
              minuteOfDay: minute(f),
            },
            plan.id,
          )
          if (draw && enabled !== month.drawEnabled)
            saveBudget(d, 'budgetMonths', { ...month, drawEnabled: enabled }, month.id)
        }}
      >
        <Field name="label" label="Source label for all months" required value={label} />
        {draw && (
          <Check name="enabled" text="Include this draw in the forecast" checked={month.drawEnabled} />
        )}
        <Amount label="Expected net income (R)" value={plan.expectedCents} optional />
        {!draw && (
          <Check name="recurring" text="Confirmed recurring income" checked={plan.recurringConfirmed} />
        )}
        <Nominal value={plan.nominalDay} optional />
        <small className="muted">
          Usual day applies to untouched months. An override changes only this occurrence.
        </small>
        <Day label="Override date for this occurrence" optional value={plan.overrideDate} />
        <Time value={plan.minuteOfDay} />
      </Form>
    </>
  )
}

export function BillForm(props: Editor) {
  const { s, t, open } = props
  const g = graph(s)
  const bill = g.bills.find((b) => b.id === t.id)
  const rule = g.billRules.find((r) => r.id === bill?.ruleId)
  const [series, change] = useState(t.kind === 'rule')
  const seed = series ? rule : bill
  const m = bill?.month ?? activeBudgetMonth(s.date)
  const paid = bill ? g.expenses.find((e) => e.billId === bill.id) : undefined
  return (
    <>
      {bill && (
        <>
          <h3>
            {bill.label} · {monthName(m)}
          </h3>
          <Item
            label={paid ? 'Planned for this occurrence' : 'Unpaid'}
            value={money(bill.amountCents)}
            hint={[
              bill.dueDate ? prettyDate(bill.dueDate) : 'Date needed',
              bill.overridden ? 'Override' : rule ? 'Monthly' : 'One-off',
            ].join(' · ')}
          />
          {paid ? (
            <Item
              label="Paid"
              value={money(paid.amountCents)}
              hint={
                prettyDate(paid.date) +
                (paid.amountCents !== bill.amountCents ? ' · Settled in full at a different amount' : '')
              }
              onClick={() => open({ kind: 'transaction', id: paid.id })}
            />
          ) : (
            <button className="btn" onClick={() => open({ kind: 'expense', related: bill.id })}>
              Record payment
            </button>
          )}
          {rule && !series && (
            <button className="btn" onClick={() => open({ kind: 'rule', id: bill.id })}>
              Edit monthly rule
            </button>
          )}
        </>
      )}
      {!bill && (
        <label className="bu-check">
          <input type="checkbox" checked={series} onChange={(e) => change(e.target.checked)} />
          Repeat monthly
        </label>
      )}
      {(!paid || series) && (
        <Form
          editor={props}
          button={series ? 'Save monthly rule' : bill ? 'Save this occurrence' : 'Save bill'}
          save={(d, f) => {
            const common = {
              categoryId: read(f, 'category'),
              label: read(f, 'label'),
              amountCents: cents(f),
              minuteOfDay: minute(f),
            }
            if (series)
              saveBudget(
                d,
                'billRules',
                {
                  ...common,
                  nominalDay: Number(read(f, 'nominal')),
                  firstMonth: rule?.firstMonth ?? m,
                  lastMonth: read(f, 'last') as MonthKey,
                },
                rule?.id,
              )
            else
              saveBudget(
                d,
                'bills',
                {
                  ...common,
                  ruleId: bill?.ruleId ?? null,
                  month: m,
                  dueDate: (read(f, 'date') || null) as DateKey | null,
                  overridden: !!bill?.ruleId,
                },
                bill?.id,
              )
          }}
        >
          <Field label="Bill name" name="label" value={seed?.label} required />
          <Amount value={seed?.amountCents} />
          <Category s={s} value={seed?.categoryId} />
          {series ? (
            <>
              <Nominal value={rule?.nominalDay ?? Number(s.date.slice(-2))} />
              <label className="field">
                Repeat from {monthName(rule?.firstMonth ?? m)} through
                <select name="last" defaultValue={rule?.lastMonth ?? months[11]}>
                  {months
                    .filter((k) => k >= (rule?.firstMonth ?? m))
                    .map((k) => (
                      <option value={k} key={k}>
                        {monthName(k)}
                      </option>
                    ))}
                </select>
              </label>
              <p className="bu-note">
                Paid and individually overridden bills keep their terms. Check the affected months before
                saving.
              </p>
            </>
          ) : (
            <Day label="Due date (optional)" value={bill ? bill.dueDate : s.date} optional />
          )}
          <Time value={seed?.minuteOfDay} />
        </Form>
      )}
      {bill && !paid && !series && (
        <Void editor={props} table="bills" id={bill.id} label="Void this occurrence" />
      )}
      {rule && series && <Void editor={props} table="billRules" id={rule.id} label="Void monthly rule" />}
    </>
  )
}

export function CategoryForm(props: Editor) {
  const { s, t, open } = props
  const category = graph(s).budgetCategories.find((c) => c.id === t.id)
  return (
    <>
      {category && (
        <button className="btn" onClick={() => open({ kind: 'allocation', id: category.id })}>
          Edit {monthName(activeBudgetMonth(s.date))} allocation
        </button>
      )}
      <Form
        editor={props}
        button="Save category"
        save={(d, f) => {
          const label = read(f, 'label'),
            group = read(f, 'group') as BudgetGroup
          if (!category) addCategory(d, label, group)
          else saveBudget(d, 'budgetCategories', { label, group, archived: f.has('archived') }, category.id)
        }}
      >
        <Field label="Category name" name="label" value={category?.label} required />
        <label className="field">
          Group
          <select name="group" defaultValue={category?.group ?? 'variable'}>
            {Object.entries(groups).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        {category && <Check name="archived" checked={category.archived} text="Archive and keep history" />}
      </Form>
    </>
  )
}

export function PortionView({ s, t, open }: Editor) {
  const g = graph(s),
    m = activeBudgetMonth(s.date)
  const c = g.budgetCategories.find((c) => c.id === t.id)
  if (!c || c.group !== 'variable') return <p>Choose a variable category.</p>
  const rows = portions(s, c.id, m)
  const row = weeklyRows(s).find((r) => r.category.id === c.id)
  const slot = rows.find((r) => r.start <= s.date && r.end >= s.date) ?? (s.date < rows[0].start ? rows[0] : rows[rows.length - 1])
  const tx = transactions(s).filter(
    (r) => r.categoryId === c.id && r.kind === 'expense' && r.date >= slot.start && r.date <= slot.end,
  )
  return (
    <>
      <div className="bu-box">
        <p className="eyebrow">
          {c.label} · {span(slot.start, slot.end)}
        </p>
        <h2 className={slot.remainingCents < 0 ? 'error' : ''}>
          {!row?.allocation
            ? 'No plan'
            : slot.remainingCents < 0
              ? money(-slot.remainingCents) + ' over budget'
              : money(slot.remainingCents) + ' remaining'}
        </h2>
        {row?.allocation && (
          <p className="bu-note">
            {slot.end === rows.at(-1)?.end
              ? 'Final portion · no carry to next month'
              : (row.allocation.rolloverOverrides[slot.end] ?? row.allocation.rollover)
                ? 'Carry on for unused funds'
                : 'Carry off for unused funds'}
          </p>
        )}
        <p className="bu-note">
          {money(slot.baseCents)} base · {sign(slot.inboundCents)} carried · {money(slot.netSpentCents)} net
          spent
        </p>
        {row && (
          <p className="bu-note">
            {row.burn.unbudgeted
              ? 'Unbudgeted'
              : row.burn.overspent
                ? 'Over budget'
                : row.burn.projectedOverrun
                  ? 'Projected overrun on closed days'
                  : 'Closed-day allowance · ' + money(row.burn.elapsedAllowanceCents)}
          </p>
        )}
      </div>
      <div className="bu-actions">
        <button className="btn primary" onClick={() => open({ kind: 'allocation', id: c.id })}>
          Edit allocation
        </button>
        <button className="btn" onClick={() => open({ kind: 'move', id: c.id })}>
          Reallocate
        </button>
      </div>
      <Rows list={tx} open={open} />
      <h3>
        {monthName(m)} · {rows.length} portions
      </h3>
      <div>
        {rows.map((r) => (
          <Item
            key={r.start}
            label={span(r.start, r.end)}
            hint={
              money(r.baseCents) +
              ' base · ' +
              sign(r.inboundCents) +
              ' in · ' +
              money(r.parkedCents) +
              ' parked'
            }
            value={row?.allocation || r.netSpentCents ? money(r.remainingCents) : '—'}
            danger={r.remainingCents < 0}
          />
        ))}
      </div>
      <p className="bu-note">
        Balances include all linked refunds. A deficit carries within the month even when positive carry is
        off.
      </p>
    </>
  )
}

function allocation(categoryId: string, m: MonthKey, f: FormData) {
  const rolloverOverrides: Allocation['rolloverOverrides'] = {}
  for (const r of budgetPortions(m, 0).slice(0, -1)) {
    const v = read(f, r.end)
    if (v) rolloverOverrides[r.end] = v === 'yes'
  }
  return {
    categoryId,
    month: m,
    amountCents: cents(f),
    essentialCents: read(f, 'essential') ? cents(f, 'essential') : null,
    rollover: f.has('rollover'),
    rolloverOverrides,
  }
}
export function AllocationForm(props: Editor) {
  const { s, t, open } = props
  const g = graph(s),
    m = activeBudgetMonth(s.date)
  const c = g.budgetCategories.find((c) => c.id === t.id)
  const [draft, preview] = useState<FormData>()
  if (!c) return <p>Category no longer available.</p>
  const a = g.allocations.find((r) => r.month === m && r.categoryId === c.id)
  const variable = c.group === 'variable'
  const tx = transactions(s).filter(
    (r) => r.categoryId === c.id && r.date.startsWith(m) && r.kind === 'expense',
  )
  const rows = variable ? portions(s, c.id, m) : []
  let next = rows
  let error = ''
  if (draft && variable) {
    try {
      next = budgetEnvelopes({ ...c, ...allocation(c.id, m, draft) }, g.expenses, g.refunds)
    } catch (e) {
      error = e instanceof Error ? e.message : 'Check the amounts.'
    }
  }
  return (
    <>
      <div className="between bu-wrap">
        <h3>
          {c.label} · {monthName(m)}
        </h3>
        <button className="btn ghost" onClick={() => open({ kind: 'category', id: c.id })}>
          Edit category
        </button>
      </div>
      <div
        onChange={(e) => {
          const form = (e.target as HTMLElement).closest('form')
          if (form) preview(new FormData(form))
        }}
      >
        <Form
          editor={props}
          button="Save allocation"
          save={(d, f) => {
            saveBudget(d, 'allocations', allocation(c.id, m, f), a?.id)
          }}
        >
          <Amount label="Monthly allocation (R)" value={a?.amountCents} />
          <Amount label="Essential part (R)" name="essential" value={a?.essentialCents} optional />
          <p className="bu-note">
            Use zero for discretionary costs. Reconfirm total essentials in Freedom Runway after a change.
          </p>
          {variable && (
            <>
              <Check name="rollover" checked={a?.rollover} text="Carry unused funds into the next portion" />
              <details>
                <summary>Override a weekly boundary</summary>
                <div className="stack">
                  {rows.slice(0, -1).map((r) => (
                    <label key={r.end} className="field">
                      After {prettyDate(r.end)}
                      <select
                        name={r.end}
                        defaultValue={
                          a?.rolloverOverrides[r.end] == null ? '' : a.rolloverOverrides[r.end] ? 'yes' : 'no'
                        }
                      >
                        <option value="">Use monthly setting</option>
                        <option value="yes">Carry</option>
                        <option value="no">Park</option>
                      </select>
                    </label>
                  ))}
                </div>
              </details>
              <div className="bu-box">
                <h3>Review weekly balances</h3>
                <p className="bu-note">Changes also recalculate closed portions.</p>
                {error ? (
                  <p className="error">{error}</p>
                ) : (
                  next.map((r, i) => (
                    <Item
                      key={r.start}
                      label={span(r.start, r.end)}
                      hint={money(r.baseCents) + ' base · ' + money(r.parkedCents) + ' parked'}
                      value={
                        (rows[i].remainingCents !== r.remainingCents
                          ? money(rows[i].remainingCents) + ' → '
                          : '') + money(r.remainingCents)
                      }
                      danger={r.remainingCents < 0}
                    />
                  ))
                )}
              </div>
            </>
          )}
        </Form>
      </div>
      {a && <Void editor={props} table="allocations" id={a.id} label="Void allocation" />}
      <Rows list={tx} open={open} />
    </>
  )
}

function move(d: Session, fromId: string, categoryId: string, month: MonthKey, amount: string) {
  let to = graph(d).allocations.find((a) => a.categoryId === categoryId && a.month === month)
  if (!to)
    to = saveBudget(d, 'allocations', {
      categoryId,
      month,
      amountCents: 0,
      essentialCents: 0,
      rollover: false,
      rolloverOverrides: {},
    })
  reallocate(d, fromId, to.id, parseCents(amount))
}
export function MoveForm(props: Editor) {
  const { s, t } = props
  const g = graph(s),
    m = activeBudgetMonth(s.date)
  const sources = g.allocations.filter((a) => a.month === m && a.amountCents > 0)
  const label = (id: string) => g.budgetCategories.find((c) => c.id === id)?.label
  const [from, setFrom] = useState(sources.find((r) => r.categoryId === t.id)?.id ?? sources[0]?.id ?? '')
  const [to, setTo] = useState('')
  const [month, setMonth] = useState(m)
  const [amount, setAmount] = useState('')
  if (!sources.length) return <p>Set a monthly allocation before moving funds.</p>
  const src = sources.find((a) => a.id === from)!
  let preview: Session | null = null
  let impact = null
  let warning = ''
  if (to && amount) {
    try {
      const d = structuredClone(s)
      d.opId = identity()
      move(d, from, to, month, amount)
      preview = d
    } catch (e) {
      warning = e instanceof Error ? e.message : 'Review this move.'
    }
  }
  if (preview) {
    const d = preview
    impact = (
      <div className="bu-box stack">
        <h3>Review both allocations</h3>
        {[
          [m, src.categoryId],
          [month, to],
        ].map(([v, id]) => {
          const period = v as MonthKey
          const before = g.allocations.find((a) => a.categoryId === id && a.month === period)
          const after = graph(d).allocations.find((a) => a.categoryId === id && a.month === period)!
          const bills = summary(d, period).outstanding.filter((b) => b.categoryId === id)
          const due = bills.reduce((n, b) => n + b.amountCents, 0)
          const rows =
            g.budgetCategories.find((c) => c.id === id)?.group === 'variable' ? portions(s, id, period) : []
          return (
            <div key={v + id}>
              <h3>
                {monthName(period)} · {label(id)}
              </h3>
              <p className="mono">
                {money(before?.amountCents ?? 0)} → {money(after.amountCents)}
              </p>
              <small>
                {bills.map((b) => b.label).join(', ') || 'Unpaid bills'} · {money(due)}
              </small>
              {due > after.amountCents && (
                <p className="error">Bills exceed this allocation by {money(due - after.amountCents)}.</p>
              )}
              {!!rows.length && (
                <details>
                  <summary>Weekly balance changes</summary>
                  {portions(d, id, period).map((r, i) => (
                    <Item
                      key={r.start}
                      label={span(r.start, r.end)}
                      value={money(rows[i].remainingCents) + ' → ' + money(r.remainingCents)}
                    />
                  ))}
                </details>
              )}
            </div>
          )
        })}
        <small>No bills are settled. Review essential costs again after this change.</small>
      </div>
    )
  }
  return (
    <Form
      editor={props}
      button="Approve reallocation"
      blocked={!impact}
      save={(d) => move(d, from, to, month, amount)}
    >
      <label className="field">
        From · {monthName(m)}
        <select value={from} onChange={(e) => setFrom(e.target.value)}>
          {sources.map((a) => (
            <option key={a.id} value={a.id}>
              {label(a.categoryId)} · {money(a.amountCents)}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        To month
        <select value={month} onChange={(e) => setMonth(e.target.value as MonthKey)}>
          {months.map((v) => (
            <option key={v} value={v}>
              {monthName(v)}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        To category
        <select value={to} onChange={(e) => setTo(e.target.value)} required>
          <option value="">Choose category</option>
          {g.budgetCategories
            .filter((c) => !c.archived)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
        </select>
      </label>
      <label className="field">
        Amount (R)
        <input inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      {warning && (
        <p role="alert" className="error">
          {warning}
        </p>
      )}
      {impact}
      {impact && month !== m && (
        <Check
          key={[from, to, month, amount].join(':')}
          text="I reviewed both months and their outstanding bills."
          name="cross"
          required
        />
      )}
    </Form>
  )
}
