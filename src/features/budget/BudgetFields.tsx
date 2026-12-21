'use client'
import { useState, type ReactNode } from 'react'
import type { DateKey } from '@/types/planner'
import type { Session } from '@/session/model'
import { clock } from '@/ui/format'
import { parseCents, graph } from './selectors'
import { voidBudget } from './commands'
import type { Ledger } from './model'
import { groups, type Open, type Target } from './BudgetParts'

export type Editor = {
  s: Session
  open: Open
  t: Target
  apply: (label: string, mutate: (d: Session) => void) => void
  error: string
}
export const num = (n?: number | null) => (n === null || n === undefined ? '' : String(n / 100))
export const read = (f: FormData, k: string) => String(f.get(k) ?? '').trim()
export const cents = (f: FormData, k = 'amount', negative = false) => parseCents(read(f, k), negative)
export const onDate = (s: Session) => (s.date > s.today ? s.today : s.date)
export const minute = (f: FormData) => {
  const t = read(f, 'minute')
  return t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : null
}

export function Form({
  editor,
  children,
  button,
  save,
  blocked = false,
  posted = false,
}: {
  editor: Editor
  children: ReactNode
  button: string
  save: (d: Session, f: FormData) => void
  blocked?: boolean
  posted?: boolean
}) {
  const locked = posted && editor.s.phase === 'preview'
  return (
    <form
      className="stack"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        if (locked || blocked) return
        const data = new FormData(e.currentTarget)
        editor.apply('Budget updated', (d) => save(d, data))
      }}
    >
      {children}
      {locked && (
        <p className="bu-note">Actual postings start in 2027. Use the sample workspace to test this flow.</p>
      )}
      <button type="submit" className="btn primary" disabled={blocked || locked}>
        {button}
      </button>
    </form>
  )
}
export function Field({
  label,
  name,
  value,
  required = false,
}: {
  label: string
  name: string
  value?: string | null
  required?: boolean
}) {
  return (
    <label className="field">
      {label}
      <input name={name} defaultValue={value ?? ''} required={required} maxLength={250} />
    </label>
  )
}
export function Amount({
  label = 'Amount (R)',
  name = 'amount',
  value,
  optional = false,
  negative = false,
  onEdit,
}: {
  label?: string
  name?: string
  value?: number | null
  optional?: boolean
  negative?: boolean
  onEdit?: (value: string) => void
}) {
  return (
    <label className="field">
      {label}
      <input
        onChange={(e) => onEdit?.(e.target.value)}
        inputMode={negative ? 'text' : 'decimal'}
        name={name}
        placeholder={optional ? 'Unknown' : '0.00'}
        defaultValue={num(value)}
        required={!optional}
      />
    </label>
  )
}
export function Day({
  label = 'Date',
  name = 'date',
  value,
  optional = false,
  max = '2028-12-31',
  min = '2026-01-01',
}: {
  label?: string
  name?: string
  value?: DateKey | null
  optional?: boolean
  max?: DateKey
  min?: DateKey
}) {
  return (
    <label className="field">
      {label}
      <input type="date" min={min} max={max} name={name} defaultValue={value ?? ''} required={!optional} />
    </label>
  )
}
export function Time({ value }: { value?: number | null }) {
  return (
    <label className="field">
      Time (optional)
      <input type="time" name="minute" defaultValue={value == null ? '' : clock(value)} />
    </label>
  )
}
export function Nominal({ value, optional = false }: { value?: number | null; optional?: boolean }) {
  return (
    <label className="field">
      Usual day of month
      <input
        type="number"
        name="nominal"
        inputMode="numeric"
        min="1"
        max="31"
        placeholder="1–31"
        defaultValue={value ?? ''}
        required={!optional}
      />
      <small>Short months use their last day.</small>
    </label>
  )
}
export function Check({
  text,
  name,
  checked = false,
  required = false,
}: {
  text: string
  name: string
  checked?: boolean
  required?: boolean
}) {
  return (
    <label className="bu-check">
      <input name={name} type="checkbox" defaultChecked={checked} required={required} />
      {text}
    </label>
  )
}
export function Category({
  s,
  value,
  optional = false,
}: {
  s: Session
  value?: string | null
  optional?: boolean
}) {
  const cats = graph(s).budgetCategories.filter((c) => !c.archived || c.id === value)
  return (
    <label className="field">
      Category
      <select name="category" defaultValue={value ?? ''} required={!optional}>
        <option value="">{optional ? 'None' : 'Choose category'}</option>
        {Object.entries(groups).map(([g, label]) => (
          <optgroup key={g} label={label}>
            {cats
              .filter((c) => c.group === g)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
    </label>
  )
}
export function Void({
  editor,
  table,
  id,
  label = 'Void record',
}: {
  editor: Editor
  table: keyof Ledger
  id: string
  label?: string
}) {
  const [check, setCheck] = useState(false)
  return check ? (
    <div className="bu-box stack">
      <p>Remove this record from all totals? The change stays in your planner history. No money is moved.</p>
      <div className="bu-actions">
        <button type="button" className="btn" onClick={() => setCheck(false)}>
          Keep
        </button>
        <button
          type="button"
          className="btn danger"
          onClick={() => editor.apply('Record voided', (d) => voidBudget(d, table, id))}
        >
          Confirm void
        </button>
      </div>
    </div>
  ) : (
    <button type="button" className="btn danger" onClick={() => setCheck(true)}>
      {label}
    </button>
  )
}
