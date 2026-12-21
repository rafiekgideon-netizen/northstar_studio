'use client'
import { useState } from 'react'
import { money, prettyDate } from '@/ui/format'
import type { DateKey } from '@/types/planner'
import { saveBudget } from './commands'
import { graph, runwayPreview, summary } from './selectors'
import { Amount, Check, Day, Form, Void, cents, onDate, read, type Editor } from './BudgetFields'
import { Item, fmt, monthName, runLabel, sign } from './BudgetParts'

function runwayChange(before: Parameters<typeof runLabel>[0], after: Parameters<typeof runLabel>[0]) {
  return before.state === 'months' && after.state === 'months'
    ? before.months.toFixed(1) + ' → ' + after.months.toFixed(1) + ' mo'
    : runLabel(before) + ' → ' + runLabel(after)
}

export function CashForms(props: Editor) {
  const { s, t, open } = props
  const g = graph(s)
  const u = summary(s)
  const { month, scenario, runway } = u
  const snap = g.reserveSnapshots.find((r) => r.id === t.id)
  const [enabled, setEnabled] = useState(scenario.draw.mode === 'sustainable')
  const label = (id: string) => g.budgetCategories.find((c) => c.id === id)?.label ?? 'Category'
  const missing =
    runway.withoutDraw.state === 'incomplete'
      ? runway.withoutDraw.missing.map((m) =>
          m.startsWith('essential amount for ') ? 'Essential part for ' + label(m.slice(21)) : m,
        )
      : []
  switch (t.kind) {
    case 'opening':
      return (
        <Form
          editor={props}
          button="Save opening cash"
          save={(d, f) => {
            saveBudget(
              d,
              'budgetMonths',
              {
                ...month,
                openingCashCents: read(f, 'amount') ? cents(f, 'amount', true) : null,
                earmarkedCents: cents(f, 'earmark'),
              },
              month.id,
            )
          }}
        >
          <p>
            Enter spending cash at the start of {monthName(month.month)} before any transactions that month.
            Exclude liquid reserves.
          </p>
          <Amount label="Opening cash (R)" value={month.openingCashCents} optional negative />
          <small className="muted">Leave blank if unknown. Enter 0 only for a confirmed zero balance.</small>
          <Amount label="Other earmarks (R)" name="earmark" value={month.earmarkedCents} />
          <p className="bu-note">Exclude bills and money already moved to reserves.</p>
        </Form>
      )
    case 'reserve':
      return (
        <>
          <p>
            Record a separate liquid reserve balance at the start of a day, before transfers. Later
            observations replace older estimates.
          </p>
          <Form
            editor={props}
            button={snap ? 'Save correction' : 'Record balance'}
            posted
            save={(d, f) => {
              const date = read(f, 'date') as DateKey
              if (!snap && g.reserveSnapshots.some((r) => r.date === date))
                throw new Error('A balance exists for this day. Open it below to correct it.')
              saveBudget(d, 'reserveSnapshots', { amountCents: cents(f), date }, snap?.id)
            }}
          >
            <Day value={snap?.date ?? onDate(s)} max={s.today} />
            <Amount label="Liquid reserves (R)" value={snap?.amountCents} />
          </Form>
          {snap ? (
            <Void editor={props} table="reserveSnapshots" id={snap.id} />
          ) : (
            g.reserveSnapshots.map((r) => (
              <Item
                key={r.id}
                label={prettyDate(r.date)}
                value={money(r.amountCents)}
                onClick={() => open({ kind: 'reserve', id: r.id })}
              />
            ))
          )}
        </>
      )
    case 'review':
      return (
        <>
          <p>
            Confirm the essential part of each allocation, including required debt. Open a category to change
            it. Enter zero for discretionary costs.
          </p>
          <div>
            {u.allocations.map((a) => (
              <Item
                key={a.id}
                label={label(a.categoryId)}
                hint={'Of ' + money(a.amountCents)}
                value={fmt(a.essentialCents)}
                onClick={() => open({ kind: 'allocation', id: a.categoryId })}
              />
            ))}
          </div>
          <Item label="Monthly essentials" value={money(u.essentials)} />
          <button className="btn" onClick={() => open({ kind: 'categories' })}>
            Manage categories
          </button>
          <Form
            editor={props}
            button="Confirm essentials"
            blocked={!u.allocations.length || u.allocations.some((a) => a.essentialCents === null)}
            save={(d) => {
              saveBudget(d, 'budgetMonths', { ...month, essentialsReviewed: true }, month.id)
            }}
          >
            <Check
              name="reviewed"
              text="I reviewed the complete monthly cost of essentials and required debt."
              required
            />
          </Form>
        </>
      )
    case 'scenario':
      return (
        <>
          <p>
            If {s.finance.labels.ownerSalary} stops, divide reserves by essential costs less confirmed
            recurring {s.finance.labels.partnerSalary} income. Agency MRR and spending cash are excluded.
          </p>
          <div>
            <Item label="Liquid reserves" value={fmt(u.reserves)} onClick={() => open({ kind: 'reserve' })} />
            <Item
              label="Essential costs"
              value={month.essentialsReviewed ? money(u.essentials) : 'Review'}
              onClick={() => open({ kind: 'review' })}
            />
            <Item
              label={s.finance.labels.partnerSalary}
              hint="Assumes confirmed income continues"
              value={fmt(
                u.plans.find((p) => p.source === 'partnerSalary' && p.recurringConfirmed)?.expectedCents ??
                  null,
              )}
              onClick={() =>
                open({ kind: 'income', id: u.plans.find((p) => p.source === 'partnerSalary')?.id })
              }
            />
            <Item
              label="Without draw"
              hint={
                runway.withoutDraw.state === 'months'
                  ? money(runway.withoutDraw.shortfallCents) + ' monthly gap'
                  : undefined
              }
              value={runLabel(runway.withoutDraw)}
            />
            {scenario.draw.mode === 'sustainable' && (
              <Item
                label={'With ' + money(scenario.draw.netCents) + ' draw'}
                value={runLabel(runway.selected)}
                hint={
                  runway.selected.state === 'months'
                    ? money(runway.selected.shortfallCents) + ' monthly gap'
                    : undefined
                }
              />
            )}
          </div>
          {!!missing.length && <p className="bu-note">Still needed · {missing.join(' · ')}</p>}
          <Form
            editor={props}
            button="Save scenario"
            save={(d, f) => {
              saveBudget(
                d,
                'runwayScenarios',
                {
                  ...scenario,
                  draw: enabled ? { mode: 'sustainable', netCents: cents(f) } : { mode: 'exclude' },
                },
                scenario.id,
              )
            }}
          >
            <label className="bu-check">
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
              Compare with a sustainable LAIS draw
            </label>
            {enabled && (
              <Amount
                label="Sustainable net draw (R)"
                value={scenario.draw.mode === 'sustainable' ? scenario.draw.netCents : null}
              />
            )}
            <p className="bu-note">This scenario leaves cash, forecasts and receipts unchanged.</p>
          </Form>
        </>
      )
    case 'save': {
      const n = u.surplus.canSaveCents
      if (!n || n < 0) return <p>No realised surplus is available.</p>
      const preview = runwayPreview(s, month.month, n)
      return (
        <>
          <h3>Preview saving {money(n)}</h3>
          <Item label="Cash after contribution" value={u.cash !== null ? money(u.cash - n) : 'Unknown'} />
          <Item
            label="Reserves"
            value={u.reserves !== null ? money(u.reserves) + ' → ' + money(u.reserves + n) : 'Unknown'}
          />
          <Item label="Without draw" value={runwayChange(runway.withoutDraw, preview.withoutDraw)} />
          {scenario.draw.mode === 'sustainable' && (
            <Item label="With draw" value={runwayChange(runway.selected, preview.selected)} />
          )}
          <p className="bu-note">
            No balances have changed. Only record a transfer after moving the money at your bank.
          </p>
          <button className="btn" onClick={() => open({ kind: 'transfer', related: 'surplus' })}>
            Review transfer
          </button>
        </>
      )
    }
    case 'forecast': {
      const f = u.forecast
      let balance = u.cash
      return (
        <>
          <p className="bu-note">
            Starts with actual cash. If timing is unknown, debits come before receipts. Excludes variable
            spending and earmarks.
          </p>
          <Item label="Actual cash" value={fmt(balance)} onClick={() => open({ kind: 'cash' })} />
          <div>
            {[...f.items, ...f.incomplete.map((id) => ({ id, date: null, delta: null }))].map((i) => {
              const p = g.incomePlans.find((p) => p.id === i.id),
                b = g.bills.find((b) => b.id === i.id)
              if (balance !== null && i.delta !== null) balance += i.delta
              return (
                <Item
                  key={i.id}
                  label={p ? s.finance.labels[p.source] : b?.label}
                  hint={i.date ? prettyDate(i.date) + ' · ' + sign(i.delta) : 'Missing date or amount'}
                  value={i.date ? fmt(balance) : 'Excluded'}
                  danger={(balance ?? 0) < 0}
                  onClick={() => open({ kind: p ? 'income' : 'bill', id: i.id })}
                />
              )
            })}
          </div>
          <Item label="Projected cash" value={fmt(f.projectedCents)} />
        </>
      )
    }
    default:
      return (
        <>
          <p className="bu-note">
            Opening cash plus receipts and refunds, less expenses and net transfers to reserve.
          </p>
          <div>
            <Item
              label="Opening cash"
              value={fmt(month.openingCashCents)}
              onClick={() => open({ kind: 'opening' })}
            />
            <Item
              label="Receipts"
              value={sign(u.received)}
              onClick={() => open({ kind: 'ledger', related: 'income' })}
            />
            <Item
              label="Expenses"
              value={sign(-u.spent)}
              onClick={() => open({ kind: 'ledger', related: 'expense' })}
            />
            <Item
              label="Refunds"
              value={sign(u.refunded)}
              onClick={() => open({ kind: 'ledger', related: 'refund' })}
            />
            <Item
              label="Reserve movements"
              value={sign(-u.transferred)}
              onClick={() => open({ kind: 'ledger', related: 'reserve' })}
            />
            <Item label="Available cash" value={fmt(u.cash)} />
          </div>
          <h3>Available to save</h3>
          <p className="bu-note">
            Take the lower of cash and realised surplus after new contributions. Hold back unpaid bills and
            other earmarks. Opening funds are never new income.
          </p>
          <div>
            <Item label="Realised income less net spend" value={money(u.surplus.realisedCents)} />
            <Item label="Outstanding bills" value={money(u.unpaid)} onClick={() => open({ kind: 'bills' })} />
            <Item
              label="Other earmarks"
              value={money(month.earmarkedCents)}
              onClick={() => open({ kind: 'opening' })}
            />
            <Item label="Available to save" value={fmt(u.surplus.canSaveCents)} />
          </div>
        </>
      )
  }
}
