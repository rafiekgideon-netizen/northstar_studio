'use client'
import { ChevronRight } from 'lucide-react'
import { memo, useRef, useCallback, useLayoutEffect, type ReactNode } from 'react'
import type { MonthKey, DateKey, BudgetGroup, RunwayEstimate } from '@/types/planner'
import { money, prettyDate, deviceTimeZone } from '@/ui/format'
import { transactions } from './selectors'

export const groups: Record<BudgetGroup, string> = {
  fixedEssentials: 'Fixed essentials',
  debtSavings: 'Debt & savings',
  variable: 'Variable expenses',
}
export const months = Array.from(
  { length: 12 },
  (_, i) => ('2027-' + String(i + 1).padStart(2, '0')) as MonthKey,
)
export const monthName = (m: MonthKey) =>
  new Date(m + '-01T12:00:00Z').toLocaleDateString('en-ZA', {
    month: 'long',
    timeZone: deviceTimeZone(),
  })
export const fmt = (n: number | null) => (n === null ? 'Unknown' : money(n))
export const sign = (n: number) => (n > 0 ? '+' + money(n) : money(n))
export const percent = (n: number, d: number) => (d > 0 ? Math.round((100 * n) / d) : null)
export const span = (a: DateKey, b: DateKey) =>
  a === b ? prettyDate(a) : Number(a.slice(-2)) + '–' + prettyDate(b)
export const runLabel = (r: RunwayEstimate) =>
  r.state === 'incomplete'
    ? 'Needs input'
    : r.state === 'covered'
      ? 'Covered under these assumptions'
      : r.months.toFixed(1) + ' months'
export type Target = {
  kind:
    | 'transaction'
    | 'ledger'
    | 'bill'
    | 'income'
    | 'expense'
    | 'category'
    | 'categories'
    | 'allocation'
    | 'history'
    | 'move'
    | 'transfer'
    | 'opening'
    | 'scenario'
    | 'reserve'
    | 'refund'
    | 'receipt'
    | 'extra'
    | 'share'
    | 'bills'
    | 'review'
    | 'forecast'
    | 'rule'
    | 'portion'
    | 'save'
    | 'incomePlans'
    | 'week'
    | 'cash'
    | 'plan'
  id?: string
  related?: string
}
export type Open = (next: Target) => void
export type Tx = ReturnType<typeof transactions>[number]

export function Item({
  label,
  value,
  hint,
  onClick,
  icon,
  danger,
}: {
  label: ReactNode
  value?: ReactNode
  hint?: ReactNode
  onClick?: () => void
  icon?: ReactNode
  danger?: boolean
}) {
  const body = (
    <>
      {icon && <span className="bu-icon">{icon}</span>}
      <span className="bu-text">
        {label}
        {hint && <small>{hint}</small>}
      </span>
      {value != null && <b className={'mono' + (danger ? ' error' : '')}>{value}</b>}
      {onClick && <ChevronRight size={15} aria-hidden />}
    </>
  )
  return onClick ? (
    <button type="button" onClick={onClick} className="bu-item">
      {body}
    </button>
  ) : (
    <div className="bu-item">{body}</div>
  )
}
// The clock refreshes once per second. Keep unchanged transaction rows and
// their formatted dates out of that render cycle, even on long statements.
const txDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: deviceTimeZone(),
})
const TransactionRow = memo(function TransactionRow({
  id,
  merchant,
  date,
  kind,
  amountCents,
  delta,
  pick,
}: Pick<Tx, 'id' | 'merchant' | 'date' | 'kind' | 'amountCents' | 'delta'> & { pick: (id: string) => void }) {
  return (
    <Item
      label={merchant}
      value={kind === 'internal' ? money(amountCents) : sign(delta)}
      hint={
        txDate.format(new Date(date + 'T12:00:00Z')) +
        ' · ' +
        (kind === 'internal' ? 'Internal · net R0' : kind)
      }
      onClick={() => pick(id)}
    />
  )
})
export function Rows({ list, open }: { list: Tx[]; open: Open }) {
  const handler = useRef(open)
  useLayoutEffect(() => {
    handler.current = open
  }, [open])
  const pick = useCallback((id: string) => handler.current({ kind: 'transaction', id }), [])
  return list.length ? (
    <div>
      {list.map(({ id, merchant, kind, date, amountCents, delta }) => (
        <TransactionRow key={id} {...{ id, merchant, kind, date, amountCents, delta, pick }} />
      ))}
    </div>
  ) : (
    <p className="bu-note">No transactions in this period.</p>
  )
}
export function Strip({ ratio }: { ratio: number | null }) {
  return (
    <span aria-hidden className="bu-line">
      <i style={{ transform: 'scaleX(' + Math.max(0, Math.min(1, (ratio ?? 0) / 100)) + ')' }} />
    </span>
  )
}
