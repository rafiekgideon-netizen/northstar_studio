'use client'
import { useState } from 'react'
import { money, prettyDate } from '@/ui/format'
import type { DateKey } from '@/types/planner'
import { expenseCandidates } from '@/contract/budget'
import { row } from '@/session/model'
import { saveBudget } from './commands'
import { byMonth, graph, parseCents, transactions, summary } from './selectors'
import {
  Amount,
  Category,
  Check,
  Day,
  Field,
  Form,
  Void,
  cents,
  onDate,
  read,
  type Editor,
} from './BudgetFields'
import { Item, Rows, fmt, monthName, sign, type Target } from './BudgetParts'

export function ExpenseForm(props: Editor) {
  const { s, t, error } = props
  const g = graph(s)
  const old = g.expenses.find((e) => e.id === t.id)
  const [billId, setBillId] = useState(old?.billId ?? t.related ?? '')
  const [duplicate, setDuplicate] = useState(false)
  const [review, setReview] = useState<{ key: string; matches: string[] }>()
  const bill = g.bills.find((b) => b.id === billId)
  const pending = g.bills.filter((b) => b.id === old?.billId || !g.expenses.some((e) => e.billId === b.id))
  const distinct = /duplicat|similar|same purchase/i.test(error)
  return (
    <Form
      editor={props}
      posted
      button={old ? 'Save correction' : 'Save expense'}
      save={(d, f) => {
        const values = {
          date: read(f, 'date') as DateKey,
          amountCents: cents(f),
          categoryId: bill?.categoryId ?? read(f, 'category'),
          merchant: read(f, 'merchant') || null,
          note: read(f, 'note') || null,
          billId: billId || null,
        }
        const matches = expenseCandidates({ ...(old ?? row(d)), ...values }, g.expenses)
        const key = JSON.stringify([values, matches])
        const accepted = distinct && duplicate && key === review?.key
        if (matches.length && !accepted) {
          setReview({ key, matches })
          setDuplicate(false)
          throw new Error('Possible duplicate purchase. Check the matching charges before confirming.')
        }
        saveBudget(d, 'expenses', values, old?.id, accepted)
      }}
    >
      {old && (
        <Item
          label={old.merchant || 'Original expense'}
          hint={'Correcting ' + prettyDate(old.date)}
          value={money(old.amountCents)}
        />
      )}
      <div key={billId} className="stack">
        <Amount value={old?.amountCents ?? bill?.amountCents} />
        {bill ? (
          <Item label="Category" value={g.budgetCategories.find((c) => c.id === bill.categoryId)?.label} />
        ) : (
          <Category s={s} value={old?.categoryId} />
        )}
        <Field label="Merchant" name="merchant" value={old?.merchant ?? bill?.label} />
      </div>
      <Day value={old?.date ?? onDate(s)} max={s.today} />
      {!!pending.length && (
        <label className="field">
          Settle a bill (optional)
          <select value={billId} onChange={(e) => setBillId(e.target.value)}>
            <option value="">No bill</option>
            {pending.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label} · {b.dueDate ? prettyDate(b.dueDate) : monthName(b.month)} · {money(b.amountCents)}
              </option>
            ))}
          </select>
        </label>
      )}
      {bill && (
        <>
          <p className="bu-note">
            Only link a final settlement. For a part payment, leave the bill unlinked and review its unpaid
            amount separately.
          </p>
          <Check
            name="confirm"
            text={
              'This settles ' +
              bill.label +
              ' in full, including any difference from ' +
              money(bill.amountCents) +
              '.'
            }
            required
          />
        </>
      )}
      <Field label="Note (optional)" name="note" value={old?.note} />
      {distinct && review && (
        <div className="bu-box">
          <h3>Already recorded</h3>
          {g.expenses
            .filter((e) => review.matches.includes(e.id))
            .map((e) => (
              <Item
                key={e.id}
                label={e.merchant || 'Expense'}
                value={money(e.amountCents)}
                hint={
                  prettyDate(e.date) + ' · ' + g.budgetCategories.find((c) => c.id === e.categoryId)?.label
                }
              />
            ))}
          <label className="bu-check">
            <input
              type="checkbox"
              checked={duplicate}
              onChange={(e) => setDuplicate(e.target.checked)}
              required
            />
            I checked the other purchase. Count both as distinct charges.
          </label>
        </div>
      )}
    </Form>
  )
}

export function IncomeForm(props: Editor) {
  const { s, t } = props
  const g = graph(s)
  const u = summary(s)
  const extra = s.finance.extras.find((e) => e.id === t.id && !e.deletedAt)
  const old = g.incomeReceipts.find((e) => e.id === t.id)
  const [mode, setMode] = useState(
    extra?.kind ?? (t.kind === 'receipt' ? 'receipt' : t.related ? 'split' : 'other'),
  )
  const [planId, setPlanId] = useState(old?.planId ?? extra?.planId ?? t.related ?? '')
  const plan = g.incomePlans.find((p) => p.id === planId)
  const single = mode === 'receipt'
  const plans = g.incomePlans
    .filter((p) => {
      if (p.id === old?.planId || p.id === extra?.planId) return true
      if (p.source === 'laisDraw' && !g.budgetMonths.find((m) => m.month === p.month)?.drawEnabled)
        return false
      const posted = g.incomeReceipts.some((r) => r.planId === p.id)
      return posted !== single
    })
    .sort((a, b) => Number(b.month === u.month.month) - Number(a.month === u.month.month))
  return (
    <Form
      editor={props}
      posted
      button={t.id ? 'Save correction' : 'Confirm receipt'}
      blocked={mode !== 'other' && !plan}
      save={(d, f) => {
        const date = read(f, 'date') as DateKey,
          amountCents = cents(f)
        if (single) saveBudget(d, 'incomeReceipts', { planId, date, amountCents }, old?.id)
        else
          saveBudget(
            d,
            'extras',
            {
              kind: mode === 'split' ? 'split' : 'other',
              planId: mode === 'split' ? planId : null,
              date,
              amountCents,
              merchant: read(f, 'merchant'),
              note: read(f, 'note') || null,
              pairRef: null,
            },
            extra?.id,
          )
      }}
    >
      {!t.id && (
        <label className="field">
          Income type
          <select
            value={mode}
            onChange={(e) => {
              setMode(e.target.value)
              setPlanId('')
            }}
          >
            <option value="other">Other income · once off</option>
            <option value="receipt">Salary or enabled draw</option>
            <option value="split">Additional salary payment</option>
          </select>
        </label>
      )}
      {mode !== 'other' && (
        <label className="field">
          Income plan
          <select value={planId} onChange={(e) => setPlanId(e.target.value)} disabled={!!old} required>
            <option value="">Choose a month and source</option>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {monthName(p.month)} · {s.finance.labels[p.source]} · {fmt(p.expectedCents)}
              </option>
            ))}
          </select>
        </label>
      )}
      {mode === 'split' && (
        <p className="bu-note">
          Use for a separate payment date after the main receipt. Include each deposit only once. Same-day
          parts belong in the main receipt.
        </p>
      )}
      <Amount
        key={planId}
        value={old?.amountCents ?? extra?.amountCents ?? (single ? plan?.expectedCents : null)}
      />
      <Day label="Date received" value={old?.date ?? extra?.date ?? onDate(s)} max={s.today} />
      {!single && (
        <>
          <Field label="Received from" name="merchant" value={extra?.merchant} required />
          <Field label="Note (optional)" name="note" value={extra?.note} />
        </>
      )}
      {single && plan && (
        <Check
          name="confirm"
          text={
            'I received this amount for ' +
            s.finance.labels[plan.source] +
            ' · ' +
            monthName(plan.month) +
            '. This replaces its forecast in cash flow.'
          }
          required
        />
      )}
      <small className="muted">
        A credit changes household cash only. It does not count towards paid MRR.
      </small>
    </Form>
  )
}

export function RefundForm(props: Editor) {
  const { s, t } = props
  const g = graph(s)
  const old = g.refunds.find((r) => r.id === t.id)
  const expense = g.expenses.find((e) => e.id === (old?.expenseId ?? t.related))
  if (!expense) return <p>Original purchase unavailable.</p>
  const left =
    expense.amountCents -
    g.refunds
      .filter((r) => r.expenseId === expense.id && r.id !== old?.id)
      .reduce((n, r) => n + r.amountCents, 0)
  return (
    <Form
      editor={props}
      posted
      button={old ? 'Save correction' : 'Record refund'}
      save={(d, f) => {
        const amountCents = cents(f)
        if (amountCents > left) throw new Error('Refund exceeds the remaining ' + money(left) + '.')
        saveBudget(
          d,
          'refunds',
          { date: read(f, 'date') as DateKey, expenseId: expense.id, amountCents },
          old?.id,
        )
      }}
    >
      <Item
        label={expense.merchant ?? 'Original expense'}
        hint={prettyDate(expense.date)}
        value={money(expense.amountCents)}
      />
      <Item label="Refundable remainder" value={money(left)} />
      <Amount value={old?.amountCents ?? left} />
      <Day
        label="Refund received"
        min={expense.date}
        value={old?.date ?? (onDate(s) < expense.date ? s.today : onDate(s))}
        max={s.today}
      />
      <p className="bu-note">
        This restores cash on the refund date and corrects the original category in{' '}
        {monthName(byMonth(expense.date))}.
      </p>
    </Form>
  )
}

export function TransferForm(props: Editor) {
  const { s, t } = props
  const g = graph(s)
  const old = g.reserveTransfers.find((r) => r.id === t.id)
  const extra = s.finance.extras.find((e) => e.id === t.id && !e.deletedAt)
  const reverse = g.reserveTransfers.find((r) => r.id === t.related)
  const suggested = t.related === 'surplus' ? summary(s).surplus.canSaveCents : null
  const initial = old?.amountCents ?? extra?.amountCents ?? suggested
  const [amount, setAmount] = useState<number | null>(reverse?.amountCents ?? initial)
  const [mode, setMode] = useState(
    extra
      ? 'internal'
      : (old?.direction ?? (reverse?.direction === 'toReserve' ? 'fromReserve' : 'toReserve')),
  )
  return (
    <Form
      editor={props}
      posted
      button={reverse ? 'Confirm reversal' : t.id ? 'Save correction' : 'Confirm transfer'}
      save={(d, f) => {
        const date = read(f, 'date') as DateKey,
          amountCents = reverse?.amountCents ?? cents(f)
        if (mode === 'internal')
          saveBudget(
            d,
            'extras',
            {
              kind: 'internal',
              planId: null,
              date,
              amountCents,
              merchant: read(f, 'merchant'),
              pairRef: read(f, 'pair'),
              note: read(f, 'note') || null,
            },
            extra?.id,
          )
        else
          saveBudget(
            d,
            'reserveTransfers',
            {
              date,
              amountCents,
              direction: mode === 'toReserve' ? 'toReserve' : 'fromReserve',
              categoryId: reverse ? reverse.categoryId : read(f, 'category') || null,
              reversesId: reverse?.id ?? null,
            },
            old?.id,
          )
      }}
    >
      {reverse ? (
        <Item
          label={mode === 'toReserve' ? 'Return to reserve' : 'Return to spending cash'}
          hint={'Reverses ' + prettyDate(reverse.date)}
          value={money(reverse.amountCents)}
        />
      ) : (
        <>
          <label className="field">
            Movement
            <select value={mode} onChange={(e) => setMode(e.target.value)} disabled={!!extra}>
              {!extra && (
                <>
                  <option value="toReserve">Spending cash → Reserve</option>
                  <option value="fromReserve">Reserve → Spending cash</option>
                </>
              )}
              {!old && <option value="internal">Between spending accounts</option>}
            </select>
          </label>
          <Amount
            value={initial}
            onEdit={(value) => {
              try {
                setAmount(parseCents(value))
              } catch {
                setAmount(null)
              }
            }}
          />
          {mode === 'internal' ? (
            <>
              <Field label="From and to accounts" name="merchant" value={extra?.merchant} required />
              <Field label="Paired reference" name="pair" value={extra?.pairRef} required />
              <Field label="Note (optional)" name="note" value={extra?.note} />
              <small className="muted">
                Record both sides once. A paired movement has no net cash effect.
              </small>
            </>
          ) : (
            <Category s={s} optional value={old?.categoryId} />
          )}
        </>
      )}
      <Day
        value={old?.date ?? (reverse && reverse.date > onDate(s) ? s.today : onDate(s))}
        max={s.today}
        min={reverse?.date}
      />
      {amount !== null && mode !== 'internal' && (
        <div className="bu-box">
          <h3>{old ? 'Corrected movement' : reverse ? 'Reversal' : 'Movement'}</h3>
          <Item label="Spending cash" value={sign(mode === 'toReserve' ? -amount : amount)} />
          <Item label="Liquid reserves" value={sign(mode === 'toReserve' ? amount : -amount)} />
          {reverse && (
            <p className="bu-note">
              The original transfer stays in your history. This records the opposite movement.
            </p>
          )}
        </div>
      )}
      <small className="muted">
        Record a completed movement only. This application cannot transfer funds at your bank.
      </small>
    </Form>
  )
}

export function Transaction(props: Editor) {
  const { s, t, open } = props
  const g = graph(s)
  const list = transactions(s)
  const tx = list.find((r) => r.id === t.id)
  if (!tx) return <p>This transaction is no longer active.</p>
  const category = g.budgetCategories.find((c) => c.id === tx.categoryId)
  const refund = g.refunds.find((r) => r.id === tx.id)
  const refunds = g.refunds.filter((r) => r.expenseId === tx.id)
  const remain = tx.amountCents - refunds.reduce((n, r) => n + r.amountCents, 0)
  const transfer = g.reserveTransfers.find((r) => r.id === tx.id)
  const reversed = g.reserveTransfers.find((r) => r.reversesId === tx.id)
  const evidence = s.imports.receipts
    .filter((r) => !r.reversedAt)
    .flatMap((r) => r.evidence)
    .filter((e) => e.transactionId === tx.id)
  const kind: Target['kind'] =
    tx.table === 'incomeReceipts'
      ? 'receipt'
      : tx.table === 'expenses'
        ? 'expense'
        : tx.table === 'refunds'
          ? 'refund'
          : tx.kind === 'internal' || tx.kind === 'reserve'
            ? 'transfer'
            : 'extra'
  return (
    <>
      <div className="bu-box">
        <p className="eyebrow">
          {tx.kind} · {prettyDate(tx.date)}
        </p>
        <h2>{tx.merchant}</h2>
        <p className="mono">
          {money(tx.amountCents)} · Cash {sign(tx.delta)}
        </p>
      </div>
      {category && <Item label="Category" value={category.label} />}
      {tx.note && <p>{tx.note}</p>}
      {!!evidence.length && (
        <details>
          <summary>Statement evidence ({evidence.length})</summary>
          {evidence.map((e, i) => (
            <div className="bu-box" key={i}>
              <p>
                {e.action === 'posted' ? 'Posted' : 'Linked'} · page {e.page}, line {e.line}
              </p>
              <p className="bu-note">
                {prettyDate(e.date)} · {e.merchant} · {money(e.amountCents)} {e.direction}
              </p>
              {e.note && <p>{e.note}</p>}
              {e.resolution && <p>{e.resolution}</p>}
              {e.revision !== tx.revision && (
                <p className="bu-note">The transaction has changed since this statement was reviewed.</p>
              )}
            </div>
          ))}
        </details>
      )}
      {tx.billId && (
        <Item
          label="Linked bill"
          value={g.bills.find((b) => b.id === tx.billId)?.label}
          onClick={() => open({ kind: 'bill', id: tx.billId! })}
        />
      )}
      {tx.planId && (
        <Item
          label="Linked income"
          value={tx.source ? s.finance.labels[tx.source] : undefined}
          onClick={() => open({ kind: 'income', id: tx.planId! })}
        />
      )}
      {refund && (
        <Item label="Original purchase" onClick={() => open({ kind: 'transaction', id: refund.expenseId })} />
      )}
      {!!refunds.length && <Rows list={list.filter((r) => refunds.some((f) => f.id === r.id))} open={open} />}
      {transfer?.reversesId && (
        <Item
          label="Original transfer"
          onClick={() => open({ kind: 'transaction', id: transfer.reversesId! })}
        />
      )}
      {reversed && (
        <Item
          label="Reversed on"
          value={prettyDate(reversed.date)}
          onClick={() => open({ kind: 'transaction', id: reversed.id })}
        />
      )}
      {tx.kind === 'expense' && remain > 0 && (
        <button className="btn" onClick={() => open({ kind: 'refund', related: tx.id })}>
          Record refund
        </button>
      )}
      {transfer && !transfer.reversesId && !reversed && (
        <button className="btn" onClick={() => open({ kind: 'transfer', related: tx.id })}>
          Reverse transfer
        </button>
      )}
      {!transfer?.reversesId && !reversed && (
        <button className="btn primary" onClick={() => open({ kind, id: tx.id })}>
          Correct transaction
        </button>
      )}
      <button className="btn ghost" onClick={() => open({ kind: 'history', id: tx.id })}>
        Revision {tx.revision} · View changes
      </button>
      <Void editor={props} table={tx.table} id={tx.id} label="Void transaction" />
    </>
  )
}
