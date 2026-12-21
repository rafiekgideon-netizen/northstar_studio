import { expenseCandidates } from '@/contract/budget'
import { dayNumber } from '@/contract/calendar'
import type { Session } from '@/session/model'
import { row } from '@/session/model'
import type { DateKey } from '@/types/planner'
import type { StatementBatch, ReviewItem, Match } from './imports'
import { graph, transactions } from '../selectors'

export const normal = (text: string | null) =>
  (text ?? '')
    .normalize('NFKC')
    .toLocaleLowerCase('en-ZA')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
const reliable = (text: string | null) =>
  !!text && !text.includes('•') && text.length >= 6 && /\d/.test(text) && new Set(text).size >= 4

/** Caller may reuse the index for all the rows in a view or approval. */
export function matchIndex(s: Session, b: StatementBatch) {
  const tx = transactions(s)
  const peers = graph(s).expenses
  const receipts = s.imports.receipts.filter((r) => !r.reversedAt)
  const key = (r: ReviewItem) => [r.item.date, r.item.direction, r.item.amountCents].join('|')
  const related = new Map<string, ReviewItem[]>()
  for (const row of b.items) {
    const id = key(row)
    const group = related.get(id)
    if (group) group.push(row)
    else related.set(id, [row])
  }
  return function matches(r: ReviewItem): Match[] {
    const a = r.item,
      candidates = new Map<string, Match>()
    const add = (id: string, reason: string, hard = false, external = true, linkable = false) => {
      if (!candidates.has(id) || hard) candidates.set(id, { id, reason, hard, external, linkable })
    }
    const same = (other: { amountCents: number | null; date: string; direction: string | null }) =>
      other.date === a.date && other.amountCents === a.amountCents && a.direction === other.direction
    const sameReference = (ref: string | null) => reliable(ref) && normal(ref) === normal(a.reference)
    for (const receipt of receipts) {
      for (const e of receipt.evidence) {
        const sameFile = receipt.fingerprint === b.extraction.fingerprint
        const scope = !!receipt.account && receipt.account === b.extraction.account
        const exact = sameFile && e.rowId === a.id
        const bank = scope && sameReference(e.reference) && same(e)
        if (
          exact ||
          bank ||
          (same(e) && (sameReference(e.reference) || normal(e.merchant) === normal(a.merchant)))
        ) {
          const existing = tx.find((t) => t.id === e.transactionId)
          add(
            e.transactionId,
            exact
              ? 'Already imported from this file'
              : bank
                ? 'Same account, reference and booking'
                : 'Overlapping statement',
            exact || bank,
            true,
            !!existing && existing.revision === e.revision && same(e),
          )
        }
      }
    }
    let expenseIds: string[] = []
    if (r.kind === 'expense' && a.amountCents && a.amountCents > 0 && Number.isSafeInteger(a.amountCents)) {
      let valid = true
      try {
        dayNumber(a.date as DateKey)
      } catch {
        valid = false
      }
      if (valid)
        expenseIds = expenseCandidates(
          {
            ...row(s, 'review:' + a.id),
            date: a.date as DateKey,
            amountCents: a.amountCents,
            categoryId: r.categoryId,
            billId: r.billId || null,
            merchant: a.merchant,
            note: null,
          },
          peers,
        )
    }
    for (const t of tx) {
      const sound =
        t.date === a.date &&
        t.amountCents === a.amountCents &&
        (t.kind === 'internal' || (t.delta < 0 ? 'debit' : 'credit') === a.direction)
      const occurrence =
        (r.owner &&
          t.source === r.owner &&
          t.planId &&
          s.data.incomePlans.some((p) => p.id === t.planId && p.month === r.period)) ||
        (r.billId && t.billId === r.billId)
      const internal = t.kind === 'internal'
      if (sound || expenseIds.includes(t.id) || (occurrence && t.date === a.date)) {
        add(
          t.id,
          occurrence
            ? 'Same budget occurrence'
            : normal(t.merchant) === normal(a.merchant)
              ? 'Same merchant, amount and date'
              : 'Same date and signed amount',
          false,
          true,
          sound &&
            (r.kind === t.kind ||
              (r.kind === 'transfer' && (internal || t.kind === 'reserve')) ||
              r.kind === 'unknown'),
        )
      }
    }
    for (const p of related.get(key(r)) ?? []) {
      if (p.item.id === a.id || p.decision === 'skipped' || !same(p.item)) continue
      if (
        sameReference(p.item.reference) ||
        normal(p.item.merchant) === normal(a.merchant) ||
        (r.categoryId && p.categoryId === r.categoryId)
      )
        add(p.item.id, 'Similar statement row · page ' + p.item.page + ', row ' + p.item.line, false, false)
    }
    return [...candidates.values()]
  }
}
