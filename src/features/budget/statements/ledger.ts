import type { DateKey } from '@/types/planner'
import { identity, type Session } from '@/session/model'
import { dayNumber } from '@/contract/calendar'
import { saveBudget, addCategory, validateBudget, undoBudget } from '../commands'
import { byMonth, summary, graph, transactions, portions } from '../selectors'
import type { ImportReceipt, ReviewItem, StatementBatch, ReviewApproval, Evidence, Impact } from './imports'
import { reconcile, maskEvidence } from './parser'
import { matchIndex, normal } from './matches'
import { correctionFields, issues } from './review'

function check(value: unknown, msg: string): asserts value {
  if (!value) throw new Error(msg)
}
const selected = (b: StatementBatch) => b.items.filter((r) => r.selected)
const ids = (b: StatementBatch) => selected(b).map((r) => r.item.id)
function unique(list: string[]) {
  return list.every(Boolean) && new Set(list).size === list.length
}

export function validateImports(s: Session) {
  const receipts = s.imports.receipts
  check(
    unique(receipts.map((r) => r.id)) && unique(receipts.map((r) => r.batchId)),
    'Repeated statement operation.',
  )
  const rows = new Map(
    [
      ...s.data.expenses,
      ...s.data.incomeReceipts,
      ...s.data.refunds,
      ...s.data.reserveTransfers,
      ...s.finance.extras,
    ].map((t) => [t.id, t]),
  )
  check(
    unique(s.imports.choices) &&
      s.imports.choices.every((id) =>
        receipts.some(
          (r) =>
            !r.reversedAt &&
            r.evidence.some((e) => e.transactionId === id && e.action === 'posted' && e.kind === 'expense'),
        ),
      ),
    'Unrecognised category suggestion.',
  )
  const active = new Map(transactions(s).map((t) => [t.id, t]))
  const seen = new Set<string>()
  for (const r of receipts) {
    check(
      r.ownerId === s.ownerId &&
        r.fingerprint &&
        r.evidence.length &&
        unique([...r.evidence, ...r.skipped].map((e) => e.rowId)),
      'Invalid import receipt.',
    )
    check(
      r.skipped.every((x) => !!x.reason.trim()) &&
        r.posted === r.evidence.filter((e) => e.action === 'posted').length &&
        r.linked === r.evidence.filter((e) => e.action === 'linked').length &&
        r.total === r.posted + r.linked + r.unresolved + r.skipped.length &&
        r.unresolved >= 0,
      'Invalid import counts.',
    )
    const groups = new Map<string, Evidence[]>()
    for (const e of r.evidence) {
      const target = rows.get(e.transactionId)
      dayNumber(e.date)
      check(
        target?.ownerId === s.ownerId &&
          target.revision >= e.revision &&
          e.revision >= 1 &&
          e.page >= 1 &&
          e.line >= 1 &&
          e.merchant.trim() &&
          Number.isSafeInteger(e.amountCents) &&
          e.amountCents > 0 &&
          ['debit', 'credit'].includes(e.direction),
        'Missing or invalid posting evidence.',
      )
      if (e.action === 'posted' && !r.reversedAt) {
        const key = JSON.stringify([r.fingerprint, e.rowId])
        check(!seen.has(key), 'Statement row already posted.')
        seen.add(key)
        groups.set(e.transactionId, [...(groups.get(e.transactionId) ?? []), e])
      }
    }
    for (const [id, lines] of groups) {
      // A manual correction or void preserves the original receipt and its earlier revision.
      if (rows.get(id)!.revision !== lines[0].revision) continue
      const t = active.get(id)
      check(
        t &&
          rows.get(id)!.lastOpId === r.id &&
          lines.every(
            (e) =>
              e.date === t.date &&
              e.revision === t.revision &&
              e.planId === t.planId &&
              (t.kind === 'refund' || e.categoryId === t.categoryId),
          ),
        'Unmatched source booking.',
      )
      if (t.kind === 'internal') {
        check(
          lines.length === 2 &&
            lines[0].direction !== lines[1].direction &&
            lines.every((e) => e.kind === 'transfer' && e.amountCents === t.amountCents),
          'Unpaired internal transfer.',
        )
      } else {
        check(
          (lines.length === 1 || !!t.planId) &&
            lines.every(
              (e) =>
                e.kind === (t.kind === 'reserve' ? 'transfer' : t.kind) &&
                e.direction === (t.delta < 0 ? 'debit' : 'credit'),
            ) &&
            lines.reduce((n, e) => n + e.amountCents, 0) === t.amountCents,
          'Statement lines disagree with the settlement.',
        )
      }
    }
  }
}

/** Cash of the actual booking month and every changed weekly portion, including later carry. */
function impact(before: Session, after: Session, keys: Set<string>): Impact {
  const previous = transactions(before).filter((t) => keys.has(t.id)),
    next = transactions(after).filter((t) => keys.has(t.id))
  const changed = [...previous, ...next]
  const cash = [...new Set(changed.map((t) => byMonth(t.date)))].sort().map((month) => {
    const total = (tx: typeof previous) =>
      tx.reduce((n, t) => (byMonth(t.date) === month ? n + t.delta : n), 0)
    return {
      month,
      before: summary(before, month).cash,
      after: summary(after, month).cash,
      delta: total(next) - total(previous),
    }
  })
  const envelopes: Impact['envelopes'] = []
  for (const id of new Set(changed.map((t) => t.categoryId).filter(Boolean))) {
    const cat = (s: Session) =>
      s.data.budgetCategories.find((c) => !c.deletedAt && c.id === id && c.group === 'variable')
    const a = cat(before),
      z = cat(after)
    if (!a && !z) continue
    for (const month of graph(before).budgetMonths.map((m) => m.month)) {
      const left = (s: Session, active: boolean) => (active ? portions(s, id!, month) : [])
      const first = left(before, !!a),
        last = left(after, !!z)
      ;(first.length ? first : last).forEach(({ start, end }, i) => {
        const old = first[i]?.remainingCents ?? 0,
          now = last[i]?.remainingCents ?? 0
        if (old !== now) envelopes.push({ label: (a || z)!.label, start, end, before: old, after: now })
      })
    }
  }
  return { cash, envelopes }
}

function checkRows(s: Session, b: StatementBatch) {
  const x = b.extraction,
    items = selected(b)
  check(
    b.ownerId === s.ownerId &&
      b.id &&
      x.fingerprint &&
      !s.imports.receipts.some((r) => r.id === s.opId || r.batchId === b.id),
    'Already applied or no longer in this planner.',
  )
  check(items.length, 'Select a reviewed row first.')
  check(
    unique(b.items.map((r) => r.item.id)) &&
      b.items.length === x.rows.length &&
      b.items.every(
        (r, i) =>
          r.item.id === x.rows[i].id && r.item.page === x.rows[i].page && r.item.line === x.rows[i].line,
      ),
    'Statement rows changed. Start again.',
  )
  const balance = reconcile(
    x,
    b.items.map((r) => r.item),
  )
  check(
    !(balance.status === 'unavailable' && reconcile(x).status === 'mismatch'),
    'The original mismatch is unresolved. Correct the statement or use manual entry.',
  )
  check(
    !b.items.some((r, i) => x.rows[i].balanceCents !== null && r.item.balanceCents === null),
    'Restore or correct supplied running balances.',
  )
  check(balance.status !== 'mismatch', 'Balances disagree. Correct the statement or use manual entry.')
  check(balance.status !== 'unavailable' || b.acknowledge, 'Confirm you checked the original statement.')
  const lookup = matchIndex(s, b)
  for (const r of items) {
    check(r.decision === 'approved' && r.kind !== 'skip', 'Review each selected row.')
    const problems = issues(s, b, r, lookup(r))
    check(!problems.length, problems[0] ?? 'Review this row again.')
    check(
      JSON.stringify(correctionFields(b, r)) === JSON.stringify(r.corrections),
      'Review changed fields again.',
    )
  }
  check(
    unique(items.filter((i) => i.linkId).map((i) => i.linkId)),
    'One existing transaction was selected twice.',
  )
  return items
}

function applyGroup(s: Session, b: StatementBatch) {
  const rows = checkRows(s, b),
    before = structuredClone(s)
  const txMap = new Map<string, string>()
  const salary = new Map<string, ReviewItem[]>()
  const created = new Map<string, string>()
  for (const r of rows) {
    const a = r.item,
      date = a.date as DateKey,
      amountCents = a.amountCents!,
      merchant = maskEvidence(a.merchant),
      note = r.note.trim() || null
    function record(id: string) {
      txMap.set(a.id, id)
    }
    if (r.linkId) {
      record(r.linkId)
      continue
    }
    if (r.kind === 'income') {
      if (r.owner === 'other') {
        record(
          saveBudget(s, 'extras', {
            kind: 'other',
            amountCents,
            date,
            merchant,
            note,
            planId: null,
            pairRef: null,
          }).id,
        )
      } else {
        const plan = graph(s).incomePlans.find((p) => p.source === r.owner && p.month === r.period)
        check(plan, 'Pay occurrence unavailable.')
        salary.set(plan.id, [...(salary.get(plan.id) ?? []), r])
      }
    } else if (r.kind === 'expense') {
      let categoryId = r.categoryId
      if (!categoryId) {
        const key = normal(r.newCategory)
        categoryId = created.get(key) ?? addCategory(s, r.newCategory.trim()).id
        created.set(key, categoryId)
      }
      record(
        saveBudget(
          s,
          'expenses',
          { amountCents, date, merchant, note, categoryId, billId: r.billId || null },
          undefined,
          r.distinct && !!r.reason.trim(),
        ).id,
      )
    } else if (r.kind === 'refund') {
      record(saveBudget(s, 'refunds', { date, amountCents, expenseId: r.expenseId }).id)
    } else if (r.kind === 'transfer' && r.transfer === 'internal') {
      const other = rows.find((o) => o.item.id === r.pairId)
      check(
        other &&
          other.kind === 'transfer' &&
          other.transfer === 'internal' &&
          other.pairId === a.id &&
          !other.linkId,
        'Select and review both sides of this internal transfer.',
      )
      if (a.direction === 'debit') {
        const id = saveBudget(s, 'extras', {
          date,
          amountCents,
          kind: 'internal',
          planId: null,
          pairRef: identity(),
          merchant,
          note,
        }).id
        record(id)
        txMap.set(other.item.id, id)
      }
    } else if (r.kind === 'transfer' && (r.transfer === 'toReserve' || r.transfer === 'fromReserve')) {
      record(
        saveBudget(s, 'reserveTransfers', {
          amountCents,
          date,
          direction: r.transfer,
          categoryId: null,
          reversesId: null,
        }).id,
      )
    } else throw new Error('Unsupported booking type.')
  }
  for (const [planId, lines] of salary) {
    const existing = graph(s).incomeReceipts.find((t) => t.planId === planId)
    check(
      (lines.length === 1 && !existing) || lines.every((l) => l.split),
      'Verify every salary portion before posting.',
    )
    let hasPrimary = !!existing
    const dates = [...new Set(lines.map((r) => r.item.date as DateKey))].sort()
    for (const date of dates) {
      const parts = lines.filter((r) => r.item.date === date)
      check(
        !transactions(s).some((t) => t.planId === planId && t.date === date),
        'Payment already settled on this day. Link it or correct the existing settlement.',
      )
      const amountCents = parts.reduce((sum, r) => sum + r.item.amountCents!, 0)
      const { id } = hasPrimary
        ? saveBudget(s, 'extras', {
            kind: 'split',
            planId,
            pairRef: null,
            amountCents,
            date,
            merchant: maskEvidence(parts[0].item.merchant),
            note: parts[0].note || null,
          })
        : saveBudget(s, 'incomeReceipts', { planId, date, amountCents })
      hasPrimary = true
      for (const r of parts) txMap.set(r.item.id, id)
    }
  }
  validateBudget(s)
  const tx = new Map(transactions(s).map((t) => [t.id, t]))
  const evidence = rows.map((r): Evidence => {
    const a = r.item,
      t = tx.get(txMap.get(a.id)!)
    check(t, 'The selected transaction changed.')
    return {
      rowId: a.id,
      page: a.page,
      line: a.line,
      transactionId: t.id,
      revision: t.revision,
      action: r.linkId ? 'linked' : 'posted',
      date: a.date as DateKey,
      amountCents: a.amountCents!,
      direction: a.direction!,
      reference: a.reference ? maskEvidence(a.reference) : null,
      merchant: maskEvidence(a.merchant),
      owner: t.source ?? (t.kind === 'income' ? 'other' : ''),
      categoryId: t.categoryId,
      planId: t.planId,
      note: r.note,
      correctionFields: r.corrections,
      resolution: [r.reason, maskEvidence(r.counterparty)].filter(Boolean).join(' · '),
      kind: t.kind === 'reserve' || t.kind === 'internal' ? 'transfer' : t.kind,
    }
  })
  const skipped = b.items
    .filter((r) => r.decision === 'skipped')
    .map((r) => ({ rowId: r.item.id, reason: r.reason }))
  const dates = evidence.map((e) => e.date).sort()
  const posted = evidence.filter((e) => e.action === 'posted').length
  const receipt: ImportReceipt = {
    id: s.opId,
    ownerId: s.ownerId,
    batchId: b.id,
    at: s.now,
    fingerprint: b.extraction.fingerprint,
    account: b.extraction.account,
    from: dates[0],
    to: dates[dates.length - 1],
    total: b.items.length,
    posted,
    linked: evidence.length - posted,
    skipped,
    unresolved: b.items.length - evidence.length - skipped.length,
    evidence,
    reversedAt: null,
    ...impact(before, s, new Set(txMap.values())),
  }
  for (const r of rows)
    if (r.reuse && r.kind === 'expense' && !r.linkId) s.imports.choices.unshift(txMap.get(r.item.id)!)
  s.imports.receipts.unshift(receipt)
  validateImports(s)
  return receipt
}

// Compare the complete transient review, including all skipped lines and reconciliation inputs.
// Only minimal evidence leaves this call. The projection's temporary IDs are never written.
function reviewKey(b: StatementBatch, op: string, revision: number, preview: ImportReceipt) {
  return JSON.stringify([op, revision, b, preview])
}
export function prepareReview(s: Session, b: StatementBatch): ReviewApproval {
  const d = structuredClone(s)
  d.revision++
  d.opId = identity()
  const preview = applyGroup(d, b)
  return {
    ownerId: s.ownerId,
    opId: d.opId,
    today: s.today,
    revision: s.revision,
    ids: ids(b),
    digest: reviewKey(b, d.opId, s.revision, preview),
    preview,
  }
}
export function postStatement(d: Session, b: StatementBatch, a: ReviewApproval) {
  check(
    d.ownerId === a.ownerId &&
      a.opId === d.opId &&
      a.revision + 1 === d.revision &&
      a.today === d.today &&
      JSON.stringify(ids(b)) === JSON.stringify(a.ids) &&
      a.digest === reviewKey(b, a.opId, a.revision, a.preview),
    'Review expired. Check the latest values again.',
  )
  const actual = applyGroup(d, b)
  const projection = (r: ImportReceipt) => JSON.stringify([r.posted, r.linked, r.cash, r.envelopes])
  check(projection(actual) === projection(a.preview), 'Budget impacts changed. Review again.')
}
export function reverseStatement(d: Session, id: string) {
  const r = d.imports.receipts.find((a) => a.id === id)
  check(r && r.ownerId === d.ownerId && !r.reversedAt, 'This import is no longer active.')
  const created = new Set(r.evidence.filter((e) => e.action === 'posted').map((e) => e.transactionId))
  check(
    !d.imports.receipts.some(
      (i) => i.id !== id && !i.reversedAt && i.evidence.some((e) => created.has(e.transactionId)),
    ),
    'Another import links to these entries. Reverse that link first.',
  )
  if (created.size) undoBudget(d, id)
  d.imports.choices = d.imports.choices.filter((id) => !created.has(id))
  r.reversedAt = d.now
  validateBudget(d)
  validateImports(d)
}
export function previewReversal(s: Session, id: string) {
  const d = structuredClone(s)
  d.opId = identity()
  d.revision++
  reverseStatement(d, id)
  const r = d.imports.receipts.find((a) => a.id === id)!
  return impact(s, d, new Set(r.evidence.map((e) => e.transactionId)))
}
