import { useState } from 'react'
import { money } from '@/ui/format'
import { usePlanner } from '@/session/Provider'
import { graph, parseCents, transactions } from '../selectors'
import { eligibleBills, refundable, changed, issues, similar, decide } from './review'
import { matchIndex } from './matches'
import { printed } from './ReviewList'
import type { StatementBatch, ReviewItem, ImportKind } from './imports'
import type { ExtractedRow } from './parser'

function Amount({
  label,
  amount,
  set,
  signed = false,
}: {
  label: string
  amount: number | null
  set: (n: number | null) => void
  signed?: boolean
}) {
  const [value, edit] = useState(amount === null ? '' : (amount / 100).toFixed(2))
  const [error, say] = useState('')
  return (
    <label className="field">
      {label}
      <input
        type="text"
        inputMode={signed ? 'text' : 'decimal'}
        autoComplete="off"
        maxLength={32}
        value={value}
        onChange={(e) => {
          const v = e.target.value
          edit(v)
          try {
            set(v.trim() ? parseCents(v, signed) : null)
            say('')
          } catch {
            set(null)
            say('Check the rand amount and cents.')
          }
        }}
      />
      {error && <small className="error">{error}</small>}
    </label>
  )
}
type Props = {
  b: StatementBatch
  r: ReviewItem
  onChange: (b: StatementBatch) => void
  done: (b: StatementBatch) => void
  report: (s: string) => void
}
export function RowEditor({ b, r, onChange, done, report }: Props) {
  const { s } = usePlanner()
  const [search, filter] = useState('')
  const [create, showCreate] = useState(!!r.newCategory)
  const [copy, ask] = useState(r.reuse)
  const x = r.item,
    src = b.extraction.rows.find((a) => a.id === x.id)!
  const g = graph(s)
  function change(patch: Partial<ReviewItem>) {
    onChange(changed(b, { ...r, ...patch }))
  }
  function correct(patch: Partial<ExtractedRow>) {
    change({ item: { ...x, ...patch }, linkId: '', distinct: false, reuse: false })
  }
  const matches = matchIndex(s, b)(r),
    errors = issues(s, b, r, matches)
  const allowDistinct = matches.length && !matches.some((m) => m.hard)
  const tx = transactions(s)
  const categories = g.budgetCategories.filter(
    (c) =>
      !c.archived && (c.id === r.categoryId || c.label.toLowerCase().includes(search.trim().toLowerCase())),
  )
  const bills = eligibleBills(s, r),
    eligible = refundable(s, r)
  const pairs = b.items.filter(
    (i) =>
      i.item.id !== x.id &&
      i.item.direction &&
      i.item.direction !== x.direction &&
      i.item.amountCents === x.amountCents &&
      i.item.date === x.date,
  )
  const plans = g.incomePlans.filter((p) => p.source === r.owner)
  const targets = similar(b, r)
  const category = g.budgetCategories.find((c) => c.id === r.categoryId)
  const canCopy =
    r.kind === 'expense' && !r.linkId && !!category && !!x.merchant.trim() && x.direction === 'debit'
  return (
    <form
      id="im-booking"
      autoComplete="off"
      className="stack"
      onSubmit={(e) => {
        e.preventDefault()
        try {
          done(decide(s, b, r, matches, canCopy && copy))
        } catch (error) {
          report(error instanceof Error ? error.message : 'Check the row again.')
        }
      }}
    >
      <div>
        <h3 className="im-heading">{x.merchant || 'Missing merchant'}</h3>
        <div className="between im-wrap">
          <span className="mono">
            {x.date || 'Missing date'} · {x.direction || 'Check sign'}
          </span>
          <strong className="mono">{printed(r)}</strong>
        </div>
        <small>
          Page {x.page} · row {x.line} · {x.ocr ? 'Scanned' : 'PDF text'} ·{' '}
        </small>
        <small>
          {x.ocr || x.warnings.length ? 'Verify against the PDF' : 'Text evidence'} · {r.hint}
        </small>
        {x.warnings.map((item, i) => (
          <p key={i} className="im-warning">
            {item}
          </p>
        ))}
      </div>
      <details className="im-details" open>
        <summary>Check or correct booking details</summary>
        <div className="im-grid">
          <label className="field">
            Booked date
            <input type="date" value={x.date} onChange={(e) => correct({ date: e.target.value })} />
          </label>
          <Amount label="Amount" amount={x.amountCents} set={(v) => correct({ amountCents: v })} />
          <label className="field">
            Merchant or payer
            <input
              maxLength={180}
              value={x.merchant}
              onChange={(e) => correct({ merchant: e.target.value })}
            />
          </label>
          <label className="field">
            Direction
            <select
              value={x.direction ?? ''}
              onChange={(e) => correct({ direction: (e.target.value as ExtractedRow['direction']) || null })}
            >
              <option value="">Choose a sign</option>
              <option value="debit">Debit · out</option>
              <option value="credit">Credit · in</option>
            </select>
          </label>
          {src.currency !== 'ZAR' && (
            <label className="field">
              Currency
              <select
                value={x.currency || ''}
                disabled={!!src.currency}
                onChange={(e) => correct({ currency: e.target.value || null })}
              >
                <option value="">Check original</option>
                <option value="ZAR">ZAR</option>
                {src.currency && <option value={src.currency}>{src.currency}</option>}
              </select>
            </label>
          )}
        </div>
      </details>
      <details className="im-details">
        <summary>Source excerpt and corrections</summary>
        <div className="stack">
          <p>{src.excerpt}</p>
          <label className="field">
            Source excerpt
            <textarea
              rows={2}
              maxLength={300}
              value={x.excerpt}
              onChange={(e) => correct({ excerpt: e.target.value })}
            />
          </label>
          <div className="im-grid">
            <label className="field">
              Reference
              <input
                maxLength={160}
                value={x.reference ?? ''}
                onChange={(e) => correct({ reference: e.target.value || null })}
              />
            </label>
            <Amount
              signed
              label="Running balance"
              amount={x.balanceCents}
              set={(v) => correct({ balanceCents: v })}
            />
          </div>
          {!!r.corrections.length && <small>Edited fields · {r.corrections.join(', ')}</small>}
        </div>
      </details>

      <label className="field">
        What is this?
        <select
          value={r.kind}
          onChange={(e) => {
            ask(false)
            change({
              kind: e.target.value as ImportKind,
              linkId: '',
              split: false,
              distinct: false,
              reason: '',
            })
          }}
        >
          <option value="unknown">Needs review</option>
          <option value="income">Income</option>
          <option value="expense">Expense</option>
          <option value="refund">Refund</option>
          <option value="transfer">Transfer</option>
          <option value="skip">Skip</option>
        </select>
      </label>

      {r.kind !== 'skip' && !!matches.length && (
        <section className="im-overview stack">
          <h3>Possible duplicate</h3>
          {matches.map((m) => {
            const t = tx.find((t) => t.id === m.id)
            return (
              <div key={m.id}>
                <p>{m.reason}</p>
                {t && (
                  <small>
                    {t.merchant} · {t.date} · {money(t.amountCents)}
                  </small>
                )}
                {m.linkable && (
                  <label className="im-check">
                    <input
                      type="radio"
                      name="resolve"
                      value={m.id}
                      checked={r.linkId === m.id}
                      onChange={() => change({ linkId: m.id, distinct: false })}
                    />
                    Link existing
                  </label>
                )}
              </div>
            )
          })}
          {allowDistinct ? (
            <label className="im-check">
              <input
                type="radio"
                name="resolve"
                checked={r.distinct}
                onChange={() => change({ linkId: '', distinct: true, reason: '' })}
              />
              Separate booking
            </label>
          ) : null}
          {r.distinct && (
            <label className="field">
              Why is this separate?
              <input value={r.reason} maxLength={160} onChange={(e) => change({ reason: e.target.value })} />
            </label>
          )}
          {r.linkId && (
            <p>Attaches evidence only. The existing budget record and totals will stay as they are.</p>
          )}
        </section>
      )}

      {!r.linkId && r.kind === 'income' && (
        <>
          <label className="field">
            Whose income is it?
            <select
              value={r.owner}
              onChange={(e) => change({ owner: e.target.value as ReviewItem['owner'], split: false })}
            >
              <option value="">Choose a recipient</option>
              {(['ownerSalary', 'partnerSalary', 'laisDraw'] as const).map((k) => (
                <option value={k} key={k}>
                  {s.finance.labels[k]}
                </option>
              ))}
              <option value="other">Other</option>
            </select>
            <small>Confirm the recipient separately from the bank account and payer.</small>
          </label>
          {r.owner && r.owner !== 'other' && (
            <>
              <label className="field">
                Pay period
                <select value={r.period} onChange={(e) => change({ period: e.target.value, split: false })}>
                  <option value="">Choose a period</option>
                  {plans.map((p) => (
                    <option key={p.id} value={p.month}>
                      {p.month} · {p.expectedCents === null ? 'Plan unknown' : money(p.expectedCents)}
                      {g.incomeReceipts.some((i) => i.planId === p.id) ? ' · Received' : ''}
                    </option>
                  ))}
                </select>
              </label>
              <label className="im-check">
                <input
                  type="checkbox"
                  checked={r.split}
                  onChange={(e) => change({ split: e.target.checked })}
                />
                I verified this is one part of a split payment for this period.
              </label>
            </>
          )}
          {r.owner === 'other' && <small>One-off receipt only. Excluded from recurring income.</small>}
        </>
      )}

      {!r.linkId && r.kind === 'expense' && (
        <>
          <label className="field">
            Which category?
            <select
              value={create ? 'new' : r.categoryId}
              onChange={(e) => {
                const v = e.target.value
                ask(false)
                showCreate(v === 'new')
                change({ categoryId: v === 'new' ? '' : v, newCategory: '', billId: '' })
              }}
            >
              <option value="">Choose a category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
              <option value="new">Create variable category</option>
            </select>
          </label>
          {create ? (
            <label className="field">
              New category
              <input
                value={r.newCategory}
                maxLength={80}
                onChange={(e) => change({ newCategory: e.target.value })}
              />
              <small>The category starts without an allocation.</small>
            </label>
          ) : (
            <details className="im-details">
              <summary>Search categories</summary>
              <label className="field">
                Filter category list
                <input type="search" value={search} onChange={(e) => filter(e.target.value)} />
              </label>
              {categories.map((c) => (
                <button
                  type="button"
                  key={c.id}
                  className="btn ghost"
                  onClick={() => {
                    ask(false)
                    change({ categoryId: c.id, billId: '' })
                  }}
                >
                  {c.label}
                </button>
              ))}
            </details>
          )}
          {(!!bills.length || !!r.billId) && (
            <label className="field">
              Matching bill
              <select value={r.billId} onChange={(e) => change({ billId: e.target.value })}>
                <option value="">Standalone expense</option>
                {bills.map((bill) => (
                  <option key={bill.id} value={bill.id}>
                    {bill.label} · {bill.month} · {money(bill.amountCents)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {canCopy && (
            <div>
              <label className="im-check">
                <input type="checkbox" checked={copy} onChange={(e) => ask(e.target.checked)} />
                Use this choice for similar rows in this planner
              </label>
              {copy && (
                <>
                  <p>
                    Suggest {category?.label} for {targets.length} other matching debits from {x.merchant}.
                    After posting, the suggestion carries into later statements in this planner. Each row still
                    needs review.
                  </p>
                  {targets.map((t) => (
                    <p className="mono" key={t.item.id}>
                      Page {t.item.page}, row {t.item.line} · {t.item.date} · {t.item.merchant} · {printed(t)}
                    </p>
                  ))}
                </>
              )}
            </div>
          )}
        </>
      )}

      {!r.linkId && r.kind === 'refund' && (
        <label className="field">
          Original purchase
          <select value={r.expenseId} onChange={(e) => change({ expenseId: e.target.value })}>
            <option value="">Choose an eligible purchase</option>
            {eligible.map((p) => (
              <option key={p.id} value={p.id}>
                {p.date} · {p.merchant || 'Expense'} · {money(p.available)} left
              </option>
            ))}
          </select>
          <small>Restores cash on the refund date and corrects the original expense category.</small>
        </label>
      )}

      {!r.linkId && r.kind === 'transfer' && (
        <>
          <label className="field">
            Transfer route
            <select
              value={r.transfer}
              onChange={(e) => change({ transfer: e.target.value as ReviewItem['transfer'], pairId: '' })}
            >
              <option value="">Choose both accounts</option>
              <option value="internal">Between spending accounts</option>
              {x.direction === 'debit' && <option value="toReserve">Spending to reserves</option>}
              {x.direction === 'credit' && <option value="fromReserve">Reserves to spending</option>}
            </select>
          </label>
          {r.transfer === 'internal' && (
            <label className="field">
              Opposite booking
              <select value={r.pairId} onChange={(e) => change({ pairId: e.target.value })}>
                <option value="">Choose a matching row</option>
                {pairs.map((pair) => (
                  <option key={pair.item.id} value={pair.item.id}>
                    {pair.item.id} · {pair.item.merchant} · {printed(pair)}
                  </option>
                ))}
              </select>
              <small>Review and select both sides on this statement. Leave unmatched transfers out.</small>
            </label>
          )}
          <label className="field">
            Other account nickname
            <input
              value={r.counterparty}
              maxLength={60}
              placeholder="No account numbers"
              onChange={(e) => change({ counterparty: e.target.value })}
            />
          </label>
        </>
      )}
      {r.kind === 'skip' ? (
        <label className="field">
          Reason for skipping
          <input value={r.reason} maxLength={160} onChange={(e) => change({ reason: e.target.value })} />
        </label>
      ) : (
        <label className="field">
          Add a note?
          <input
            placeholder="Optional"
            value={r.note}
            maxLength={256}
            onChange={(e) => change({ note: e.target.value })}
          />
        </label>
      )}
      {!!errors.length && (
        <ul className="im-warning">
          {errors.map((error, i) => (
            <li key={i}>{error}</li>
          ))}
        </ul>
      )}
    </form>
  )
}
