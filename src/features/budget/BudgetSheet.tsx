'use client'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Sheet } from '@/ui/Sheet'
import { identity } from '@/session/model'
import { usePlanner } from '@/session/Provider'
import { money, prettyDate, sastTime } from '@/ui/format'
import { undoBudget } from './commands'
import { graph, summary, weeklyRows, transactions } from './selectors'
import { Item, Rows, fmt, groups, monthName, sign, type Target } from './BudgetParts'
import type { Editor } from './BudgetFields'
import { ExpenseForm, IncomeForm, RefundForm, Transaction, TransferForm } from './BudgetEntries'
import { AllocationForm, BillForm, CategoryForm, MoveForm, PortionView, Salary } from './BudgetPlans'
import { CashForms } from './BudgetCash'

const titles: Record<Target['kind'], string> = {
  transaction: 'Transaction',
  ledger: 'Transactions',
  bill: 'Bill',
  income: 'Income plan',
  expense: 'Expense',
  category: 'Category',
  categories: 'Categories',
  allocation: 'Monthly allocation',
  history: 'Change history',
  move: 'Reallocate',
  transfer: 'Transfer',
  opening: 'Opening cash',
  scenario: 'Freedom Runway',
  reserve: 'Liquid reserves',
  refund: 'Refund',
  receipt: 'Income receipt',
  extra: 'Record income',
  share: 'Weekly insights',
  bills: 'Bills',
  review: 'Essential costs',
  forecast: 'Cash forecast',
  rule: 'Monthly rule',
  portion: 'Weekly envelope',
  save: 'What if I save this?',
  incomePlans: 'Income plans',
  week: 'Weekly balance',
  cash: 'Household cash',
  plan: 'Monthly plan',
}
export function BudgetSheet({ initial, close }: { initial: Target; close: () => void }) {
  const { s, commit } = usePlanner()
  const [revision] = useState(s.revision)
  const [trail, change] = useState([initial])
  const [dirty, mark] = useState(false)
  const [error, fail] = useState('')
  const alert = useRef<HTMLParagraphElement>(null)
  const saved = useRef(false)
  const top = useRef<HTMLDivElement>(null)
  const t = trail.at(-1)!
  const move = (path: Target[]) => {
    if (dirty && !window.confirm('Discard unsaved changes?')) return
    mark(false)
    fail('')
    change(path)
  }
  const editor: Editor = {
    s,
    t,
    error,
    open: (next) => move([...trail, next]),
    apply: async (label, mutate) => {
      if (saved.current) return
      const opId = identity()
      try {
        if (
          await commit(label, mutate, {
            opId,
            expectedRevision: revision,
            throwOnError: true,
            undo: (d) => undoBudget(d, opId),
          })
        ) {
          saved.current = true
          close()
        }
      } catch (e) {
        fail(e instanceof Error ? e.message : 'Review your inputs.')
        requestAnimationFrame(() => alert.current?.focus())
      }
    },
  }
  useEffect(() => {
    const el = top.current
    if (el) el.scrollTop = 0
    el?.closest('.sheet-body')?.scrollTo({ top: 0 })
    if (trail.length > 1) el?.focus({ preventScroll: true })
  }, [trail])
  return (
    <Sheet title={titles[t.kind]} dirty={dirty} onClose={close}>
      <div
        ref={top}
        className="bu-editor stack"
        tabIndex={-1}
        onChange={(e) => {
          if ((e.target as HTMLElement).closest('form')) mark(true)
        }}
      >
        {trail.length > 1 && (
          <button className="btn ghost bu-back" onClick={() => move(trail.slice(0, -1))}>
            <ArrowLeft size={16} />
            {titles[trail.at(-2)!.kind]}
          </button>
        )}
        <Content key={trail.length} {...editor} />
        {error && (
          <p role="alert" className="error bu-box" tabIndex={-1} ref={alert}>
            {error}
          </p>
        )}
      </div>
    </Sheet>
  )
}

function Content(props: Editor) {
  switch (props.t.kind) {
    case 'transaction':
      return <Transaction {...props} />
    case 'expense':
      return <ExpenseForm {...props} />
    case 'extra':
    case 'receipt':
      return <IncomeForm {...props} />
    case 'transfer':
      return <TransferForm {...props} />
    case 'refund':
      return <RefundForm {...props} />
    case 'income':
      return <Salary {...props} />
    case 'bill':
    case 'rule':
      return <BillForm {...props} />
    case 'category':
      return <CategoryForm {...props} />
    case 'allocation':
      return <AllocationForm {...props} />
    case 'portion':
      return <PortionView {...props} />
    case 'move':
      return <MoveForm {...props} />
    case 'ledger':
      return <Ledger {...props} />
    case 'bills':
    case 'categories':
    case 'share':
    case 'week':
    case 'plan':
    case 'incomePlans':
      return <Details {...props} />
    case 'history':
      return <History {...props} />
    default:
      return <CashForms {...props} />
  }
}

function Ledger({ s, t, open }: Editor) {
  const [filter, set] = useState(t.related ?? '')
  const [query, search] = useState('')
  const m = summary(s).month.month
  const [year, toggle] = useState(false)
  const [limit, more] = useState(50)
  const rows = transactions(s).filter(
    (r) =>
      (year || r.date.startsWith(m)) &&
      (!filter || r.kind === filter) &&
      (r.merchant + ' ' + (r.note ?? '')).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  )
  return (
    <>
      <label className="field">
        Find merchant or note
        <input type="search" value={query} onChange={(e) => search(e.target.value)} />
      </label>
      <label className="field">
        Transaction type
        <select value={filter} onChange={(e) => set(e.target.value)}>
          <option value="">All types</option>
          {['income', 'expense', 'refund', 'reserve', 'internal'].map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
      </label>
      <label className="bu-check">
        <input type="checkbox" checked={year} onChange={(e) => toggle(e.target.checked)} />
        Include months outside {monthName(m)}
      </label>
      <Rows list={rows.slice(0, limit)} open={open} />
      {rows.length > limit && (
        <button className="btn" onClick={() => more(limit + 50)}>
          Show more
        </button>
      )}
    </>
  )
}

function Details({ s, t, open }: Editor) {
  const g = graph(s),
    u = summary(s),
    wk = weeklyRows(s)
  if (t.kind === 'bills')
    return (
      <>
        <button className="btn primary" onClick={() => open({ kind: 'bill' })}>
          Add bill
        </button>
        <p className="bu-note">
          {monthName(u.month.month)} and earlier unpaid commitments. Open a bill to change its date or record
          payment.
        </p>
        {u.bills.length === 0 && <p>No bills to review.</p>}
        <div>
          {u.bills.map((b) => (
            <Item
              key={b.id}
              label={b.label}
              value={money(b.amountCents)}
              hint={[
                b.dueDate ? prettyDate(b.dueDate) : 'Date needed',
                u.outstanding.some((o) => o.id === b.id) ? 'Unpaid' : 'Paid',
                b.overridden ? 'Override' : b.ruleId ? 'Monthly' : 'One-off',
              ].join(' · ')}
              onClick={() => open({ kind: 'bill', id: b.id })}
            />
          ))}
        </div>
      </>
    )
  if (t.kind === 'categories')
    return (
      <>
        <button className="btn primary" onClick={() => open({ kind: 'category' })}>
          New category
        </button>
        <div>
          {g.budgetCategories.map((c) => (
            <Item
              key={c.id}
              label={c.label}
              hint={groups[c.group] + (c.archived ? ' · Archived' : '')}
              onClick={() => open({ kind: 'category', id: c.id })}
            />
          ))}
        </div>
      </>
    )
  if (t.kind === 'week' || t.kind === 'share')
    return (
      <>
        <p className="bu-note">
          {t.kind === 'week'
            ? 'Week left is the sum of these balances. Open a category to see the purchases.'
            : 'Compare the share of net spending with the share of funding. Differences are in percentage points. A projection needs two closed days and time left in the week.'}
        </p>
        {!wk.length && (
          <button className="btn" onClick={() => open({ kind: 'categories' })}>
            Set up allocations
          </button>
        )}
        <div>
          {wk.map((r) => (
            <Item
              key={r.category.id}
              label={r.category.label}
              hint={
                money(r.spent) +
                ' spent of ' +
                money(r.planned) +
                (t.kind !== 'share' || r.shareDelta === null
                  ? ''
                  : ' · ' + (r.shareDelta > 0 ? '+' : '') + r.shareDelta.toFixed(1) + ' pp') +
                '\n' +
                (r.burn.unbudgeted
                  ? 'Unbudgeted'
                  : r.burn.overspent
                    ? 'Over budget'
                    : r.burn.projectedOverrun
                      ? 'Projected overrun'
                      : 'Closed-day budget ' + money(r.burn.elapsedAllowanceCents))
              }
              value={sign(r.left)}
              danger={r.left < 0}
              onClick={() => open({ kind: 'portion', id: r.category.id })}
            />
          ))}
        </div>
        <p className="bu-note">
          Balances include carried funds or deficits. Parked funds stay in this month.
        </p>
      </>
    )
  return (
    <>
      <p className="bu-note">
        Expected income less allocations. The plan excludes spending cash, actual receipts and agency MRR.
      </p>
      <div>
        {u.plans.map((p) => (
          <Item
            key={p.id}
            label={s.finance.labels[p.source]}
            value={p.source === 'laisDraw' && !u.month.drawEnabled ? 'Off' : fmt(p.expectedCents)}
            onClick={() => open({ kind: 'income', id: p.id })}
          />
        ))}
      </div>
      <h3>{money(u.plan.allocatedCents)} allocated</h3>
      <div>
        {u.allocations.map((a) => (
          <Item
            key={a.id}
            label={g.budgetCategories.find((c) => c.id === a.categoryId)?.label}
            value={money(a.amountCents)}
            onClick={() => open({ kind: 'allocation', id: a.categoryId })}
          />
        ))}
      </div>
      <Item label="Remaining plan" value={fmt(u.plan.unallocatedCents)} />
    </>
  )
}

function History({ s, t }: Editor) {
  const edits = s.finance.history
    .filter((e) => !t.id || e.id === t.id)
    .slice()
    .reverse()
  const names = new Map(
    [...s.data.budgetCategories, ...s.data.bills, ...s.data.billRules].map((r) => [r.id, r.label]),
  )
  for (const p of s.data.incomePlans) names.set(p.id, s.finance.labels[p.source])
  for (const e of s.data.expenses) names.set(e.id, e.merchant || names.get(e.categoryId) || 'Expense')
  function value(key: string, v: unknown): string {
    if (v === null || v === undefined) return '—'
    if (typeof v === 'number' && key.endsWith('Cents')) return money(v)
    if (typeof v === 'string' && key.endsWith('Id')) return names.get(v) ?? 'Linked'
    if (typeof v === 'object')
      return (
        Object.entries(v)
          .map(([k, x]) => k + ' ' + value(k, x))
          .join(', ') || 'Default'
      )
    return String(v)
  }
  return (
    <>
      <p className="bu-note">Before → after · South African time.</p>
      {!t.id &&
        s.finance.labelHistory
          .slice()
          .reverse()
          .map((e) => (
            <p key={e.opId + e.source}>
              Label · {e.before} → {e.after}
            </p>
          ))}
      {!edits.length && <p>No changes recorded.</p>}
      {edits.map((e) => {
        const old = Object.fromEntries(Object.entries(e.before ?? {}))
        return (
          <div className="bu-box" key={e.opId + e.id}>
            <p className="eyebrow">
              {sastTime(e.at)} · revision {e.after.revision}
            </p>
            <h3>
              {names.get(e.id) ?? e.table.replace(/([A-Z])/g, ' $1')} ·{' '}
              {e.after.deletedAt ? 'Voided' : e.before ? 'Changed' : 'Added'}
            </h3>
            {Object.entries(e.after)
              .filter(
                ([k, v]) =>
                  ![
                    'id',
                    'ownerId',
                    'revision',
                    'createdAt',
                    'updatedAt',
                    'lastOpId',
                    'deletedAt',
                    'pairRef',
                  ].includes(k) && JSON.stringify(old[k]) !== JSON.stringify(v),
              )
              .map(([k, v]) => (
                <p key={k} className="bu-note">
                  {k.replace(/Cents$/, '').replace(/([A-Z])/g, ' $1')} · {value(k, old[k])} → {value(k, v)}
                </p>
              ))}
          </div>
        )
      })}
    </>
  )
}
