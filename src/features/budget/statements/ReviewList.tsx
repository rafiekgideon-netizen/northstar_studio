import { useState } from 'react'
import { CheckCircle2, ChevronRight, TriangleAlert, Files } from 'lucide-react'
import { usePlanner } from '@/session/Provider'
import { money, prettyDate } from '@/ui/format'
import { transactions } from '../selectors'
import { matchIndex } from './matches'
import { issues, startReview } from './review'
import { reconcile, remap, type ColumnMap } from './parser'
import type { StatementBatch, ReviewItem, ImportReceipt, Impact } from './imports'

const titles = {
  unknown: 'Needs review',
  income: 'Income',
  expense: 'Expense',
  refund: 'Refund',
  transfer: 'Transfer',
  skip: 'Skip',
}
const mapLabels = {
  date: 'Booked date',
  merchant: 'Merchant',
  amount: 'Signed amount',
  debit: 'Debit',
  credit: 'Credit',
  balance: 'Balance',
  reference: 'Reference',
}
const resultNames = {
  balanced: 'Reconciled',
  unavailable: 'Reconciliation unavailable',
  mismatch: 'Balances don’t match',
}
const fmt = (value: number | null) => (value === null ? 'Unknown' : money(value))
const signed = (n: number) => (n > 0 ? '+' + money(n) : money(n))
export function printed(r: ReviewItem) {
  const a = r.item
  return (
    (a.direction === 'credit' ? '+' : a.direction === 'debit' ? '−' : '? ') +
    (a.amountCents === null
      ? 'Missing'
      : a.currency === 'ZAR'
        ? money(a.amountCents)
        : (a.currency || '?') + ' ' + (a.amountCents / 100).toFixed(2))
  )
}

function MapColumns({ b, save }: { b: StatementBatch; save: (b: StatementBatch) => void }) {
  const { s } = usePlanner()
  const x = b.extraction
  const [mapping, set] = useState<ColumnMap>(x.mapping)
  const [error, say] = useState('')
  const [ok, ack] = useState(false)
  if (!x.columns.length || !x.candidates?.length) return null
  const modified = b.items.some((i) => i.decision !== 'pending' || i.corrections.length || i.note)
  return (
    <details className="im-details" open={x.warnings.some((w) => /unfamiliar/i.test(w)) || !b.items.length}>
      <summary>Map columns</summary>
      <div className="stack">
        <p>
          Match columns using the sample values below. Choose either a signed amount or separate debit and
          credit columns.
        </p>
        <div className="im-grid">
          {(Object.keys(mapLabels) as (keyof ColumnMap)[]).map((k) => (
            <label key={k} className="field">
              {mapLabels[k]}
              <select
                value={mapping[k]}
                onChange={(e) => {
                  say('')
                  set({ ...mapping, [k]: Number(e.target.value) })
                }}
              >
                <option value={-1}>Unmapped</option>
                {x.columns.map((c, i) => (
                  <option key={i} value={i}>
                    {i + 1} · {c} {x.sample[i] ? '· ' + x.sample[i] : ''}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        {modified && (
          <label className="im-check">
            <input type="checkbox" checked={ok} onChange={(e) => ack(e.target.checked)} />
            Replace my row edits and review choices
          </label>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button
          className="btn"
          disabled={!!modified && !ok}
          onClick={() => {
            try {
              save(startReview(s, remap(x, mapping)))
            } catch (e) {
              say(e instanceof Error ? e.message : 'Check this mapping.')
            }
          }}
        >
          Apply mapping
        </button>
      </div>
    </details>
  )
}

const filters = {
  all: 'All rows',
  pending: 'Needs review',
  duplicates: 'Possible duplicates',
  reviewed: 'Reviewed',
  skipped: 'Skipped',
}
export type ReviewFilter = keyof typeof filters

export function ReviewList({
  b,
  save,
  edit,
  discard,
  filter,
  setFilter,
}: {
  filter: ReviewFilter
  setFilter: (value: ReviewFilter) => void
  b: StatementBatch
  save: (b: StatementBatch) => void
  edit: (id: string, index: number) => void
  discard: () => void
}) {
  const { s } = usePlanner()
  const x = b.extraction,
    match = matchIndex(s, b)
  const balance = reconcile(
    x,
    b.items.map((i) => i.item),
  )
  const rows = b.items
    .map((r) => {
      const m = match(r),
        problems = issues(s, b, r, m)
      const pending = r.decision === 'pending' || !!problems.length
      const priority = pending
        ? m.length || problems.length || r.item.ocr || r.item.warnings.length
          ? 0
          : 1
        : 2
      return { r, m, problems, priority }
    })
    .sort((a, b) => a.priority - b.priority)
  const waiting = rows.filter((i) => i.priority < 2).length
  const visible = rows.filter(({ r, m, priority }) => {
    switch (filter) {
      case 'pending':
        return priority < 2
      case 'duplicates':
        return m.length > 0
      case 'reviewed':
        return priority === 2 && r.decision === 'approved'
      case 'skipped':
        return r.decision === 'skipped'
      default:
        return true
    }
  })
  const calculated =
    x.openingCents === null || balance.status === 'unavailable'
      ? null
      : x.openingCents + balance.creditsCents - balance.debitsCents
  const approved = visible.filter((i) => i.r.decision === 'approved' && !i.problems.length)
  const repeated = s.imports.receipts.some((r) => !r.reversedAt && r.fingerprint === x.fingerprint)
  const all = approved.every((i) => i.r.selected)
  function toggle(ids: string[], selected: boolean) {
    save({ ...b, items: b.items.map((i) => (ids.includes(i.item.id) ? { ...i, selected } : i)) })
  }
  return (
    <>
      <section
        className="im-overview stack"
        data-reconcile={balance.status}
        data-extracted-count={b.items.length}
      >
        <div className="between im-wrap">
          <h3>Needs review · {waiting}</h3>
          <span className="mono">{x.pages} {x.pages === 1 ? 'page' : 'pages'}{x.ocrPages.length ? ' · ' + x.ocrPages.length + ' scanned' : ''}</span>
        </div>
        <div className="im-period">
          <strong>{x.period || 'Period unknown'}</strong>
          <span className="mono">{x.account || 'Account unknown'}</span>
        </div>
        <div className="im-totals">
          {(
            [
              ['Credits', balance.creditsCents],
              ['Debits', balance.debitsCents],
            ] as const
          ).map(([label, value]) => (
            <div key={label}>
              <small>{label}</small>
              <strong className="mono">
                {x.currency === 'ZAR' || b.items.every((i) => i.item.currency === 'ZAR')
                  ? money(value)
                  : (x.currency || '?') + ' ' + (value / 100).toFixed(2)}
              </strong>
            </div>
          ))}
        </div>
        <div>
          <p className="im-status">
            {balance.status === 'balanced' ? <CheckCircle2 size={18} /> : <TriangleAlert size={18} />}
            {resultNames[balance.status]}
            {balance.differenceCents ? ' · ' + signed(balance.differenceCents) : ''}
          </p>
          <small>
            {b.items.length} rows · {rows.filter((i) => i.m.length).length} possible duplicates ·{' '}
            {rows.filter((i) => i.problems.length).length} missing details
          </small>
        </div>
        {!!balance.issues.length && (
          <ul>
            {balance.issues.map((issue, i) => (
              <li key={i}>{issue}</li>
            ))}
          </ul>
        )}
        {balance.status === 'mismatch' && (
          <p>
            Posting is paused. Correct the source rows or close and use manual entry. Every row counts towards
            the balance, including skipped rows.
          </p>
        )}
        {balance.status === 'unavailable' && (
          <label className="im-check">
            <input
              type="checkbox"
              checked={b.acknowledge}
              onChange={(e) => save({ ...b, acknowledge: e.target.checked })}
            />
            I checked all amounts and signs against the original.
          </label>
        )}
        <details className="im-details">
          <summary>Balance checks</summary>
          <div className="im-lines">
            {(
              [
                ['Opening balance', x.openingCents],
                ['Plus credits', balance.creditsCents],
                ['Less debits', balance.debitsCents],
                ['Calculated closing', Number.isSafeInteger(calculated) ? calculated : null],
                ['Printed closing', x.closingCents],
                ['Printed credits', x.printedCreditCents],
                ['Printed debits', x.printedDebitCents],
              ] as const
            ).map(([name, val]) => (
              <p key={name} className="between">
                <span>{name}</span>
                <span className="mono">
                  {val === null
                    ? name === 'Calculated closing'
                      ? 'Unavailable'
                      : 'Not supplied'
                    : x.currency === 'ZAR'
                      ? money(val)
                      : (x.currency || '?') + ' ' + (val / 100).toFixed(2)}
                </span>
              </p>
            ))}
            <p>
              These checks include all rows, even skipped or filtered bookings. Your opening cash stays
              unchanged.
            </p>
          </div>
        </details>
      </section>
      {repeated && (
        <div className="im-notice">
          <Files size={20} />
          <p>
            Already reviewed this file. Link previously posted rows or skip them to avoid double counting.
          </p>
        </div>
      )}
      {x.warnings.map((w, i) => (
        <p className="im-warning" key={i}>
          {w}
        </p>
      ))}
      <MapColumns key={b.id} b={b} save={save} />
      {!rows.length ? (
        <p>
          No readable transactions. Map columns above if available, try another export or enter bookings
          manually in Budget.
        </p>
      ) : (
        <>
          <label className="field">
            Show bookings
            <select
              name="reviewFilter"
              value={filter}
              onChange={(e) => setFilter(e.target.value as ReviewFilter)}
            >
              {(Object.keys(filters) as ReviewFilter[]).map((key) => (
                <option key={key} value={key}>
                  {filters[key]}
                </option>
              ))}
            </select>
          </label>
          {!!approved.length && (
            <div className="between im-wrap">
              <span className="mono">{approved.length} reviewed{filter !== 'all' ? ' in view' : ''}</span>
              <button
                className="btn ghost"
                onClick={() =>
                  toggle(
                    approved.map((i) => i.r.item.id),
                    !all,
                  )
                }
              >
                {all ? 'Deselect reviewed' : 'Select reviewed'}
                {filter !== 'all' ? ' in view' : ''}
              </button>
            </div>
          )}
          <div className="im-lines">
            {filter !== 'all' && (
              <p role="status" className="muted">
                Showing {visible.length} of {rows.length}. Totals and selected bookings include all filters.
              </p>
            )}
            {visible.map(({ r, m, problems }, index) => {
              const a = r.item
              const title =
                r.decision === 'skipped'
                  ? 'Skipped'
                  : r.decision === 'approved' && !problems.length
                    ? r.linkId
                      ? 'Link existing'
                      : 'Reviewed'
                    : m.length
                      ? 'Possible duplicate'
                      : titles[r.kind]
              return (
                <div className="im-row" key={a.id} data-selected={r.selected}>
                  <button
                    className="im-trigger"
                    data-import-row={a.id}
                    data-date={a.date}
                    data-amount={a.amountCents ?? ''}
                    data-merchant={a.merchant}
                    data-direction={a.direction || ''}
                    onClick={() => edit(a.id, index)}
                  >
                    <span className="im-text">
                      <span className="im-merchant">
                        <b>{a.merchant || 'Missing merchant'}</b>
                        <strong className="mono" data-credit={a.direction === 'credit'}>
                          {printed(r)}
                        </strong>
                      </span>
                      <small className="im-location">
                        <span>{a.date || 'Missing date'} · {title}</span>
                        <span>{'Page ' + a.page + ', row ' + a.line}
                        {a.ocr ? ' · Scan' : ''}
                        {!!r.corrections.length ? ' · Corrected' : ''}</span>
                      </small>
                      {r.decision !== 'skipped' && (
                        <small className={problems.length ? 'im-warning' : ''}>{problems[0] || r.hint}</small>
                      )}
                    </span>
                    {r.decision !== 'approved' && <ChevronRight size={16} aria-hidden />}
                  </button>
                  {r.decision === 'approved' && (
                    <label className="im-pick">
                      <input
                        type="checkbox"
                        aria-label={'Select ' + a.merchant}
                        checked={r.selected}
                        onChange={(e) => toggle([a.id], e.target.checked)}
                      />
                    </label>
                  )}
                </div>
              )
            })}
          </div>
          {!!visible.length && !approved.length && filter !== 'skipped' && (
            <p>Open a row to review it. Only approved rows can be selected for import.</p>
          )}
        </>
      )}
      <p className="muted">
        Your choices stay in this tab until reload, discard or confirmation. No bookings have been posted.
      </p>
      <button className="btn danger" onClick={discard}>
        Discard or choose another file
      </button>
    </>
  )
}

export function ImpactPanel({ impact }: { impact: Impact }) {
  return (
    <section className="im-overview stack">
      <h3>Household cash</h3>
      {impact.cash.map((c) => (
        <div key={c.month}>
          <div className="between im-wrap">
            <span>{c.month}</span>
            <strong className="mono">{signed(c.delta)}</strong>
          </div>
          <small className="mono im-balance-change">
            {fmt(c.before)} → {fmt(c.after)} {c.before === null && '· Set opening cash to see a balance'}
          </small>
        </div>
      ))}
      <h3>Weekly envelopes</h3>
      {impact.envelopes.length ? (
        <div className="im-lines">
          {impact.envelopes.map((e, i) => (
            <div className="between im-wrap" key={i}>
              <span>
                {e.label} · {prettyDate(e.start)} – {prettyDate(e.end)}
              </span>
              <span className="mono">
                {money(e.before)} → {money(e.after)}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p>No envelope changes</p>
      )}
    </section>
  )
}

export function ImportReceiptPanel({
  receipt: r,
  preview = false,
}: {
  receipt: ImportReceipt
  preview?: boolean
}) {
  const { s } = usePlanner()
  const tx = transactions(s)
  return (
    <>
      <p>
        {r.from === r.to ? r.from : r.from + ' – ' + r.to} · {r.account || 'Account unknown'}
      </p>
      <div className="im-stats">
        {[
          [r.posted, preview ? 'To post' : 'Posted'],
          [r.linked, preview ? 'To link' : 'Linked'],
          [r.skipped.length, 'Skipped'],
          [r.unresolved, 'Unresolved'],
        ].map(([n, label]) => (
          <span key={label}>
            <b className="mono">{n}</b> {label}
          </span>
        ))}
      </div>
      {r.reversedAt && <p>Historical impact before reversal</p>}
      <ImpactPanel impact={r} />
      <section className="im-lines">
        <h3>{preview ? 'Selected statement rows' : 'Transaction links'}</h3>
        {r.evidence.map((e) => {
          const t = tx.find((t) => t.id === e.transactionId)
          const category = s.data.budgetCategories.find((c) => c.id === e.categoryId)
          return (
            <details className="im-details" key={e.rowId}>
              <summary>
                {e.merchant} · {money(e.amountCents)} · {e.action === 'linked' ? 'Link' : titles[e.kind]}
              </summary>
              <div className="stack">
                <p>
                  {e.date} · page {e.page}, row {e.line} · {e.direction}
                  {e.reference ? ' · ' + e.reference : ''}
                </p>
                <p>
                  {e.owner
                    ? e.owner === 'other'
                      ? 'Other income'
                      : s.finance.labels[e.owner]
                    : category?.label || titles[e.kind]}{' '}
                  {e.note}
                </p>
                {e.resolution && <small>{e.resolution}</small>}
                {!!e.correctionFields.length && (
                  <small>Edited fields · {e.correctionFields.join(', ')}</small>
                )}
                {!preview && (
                  <div className="im-notice" data-transaction-id={e.transactionId}>
                    <div>
                      <h3>{t ? 'Current budget record' : 'Reversed or voided'}</h3>
                      {t && (
                        <p>
                          {t.date} · {t.merchant} · {money(t.amountCents)} · Revision {t.revision}
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </details>
          )
        })}
        {!!r.skipped.length && (
          <details className="im-details">
            <summary>Skipped rows</summary>
            {r.skipped.map((row) => (
              <p key={row.rowId}>
                {row.rowId} · {row.reason}
              </p>
            ))}
          </details>
        )}
      </section>
    </>
  )
}
