import { dayNumber } from '@/contract/calendar'
import { identity, type Session } from '@/session/model'
import type { DateKey } from '@/types/planner'
import { graph } from '../selectors'
import type { Extraction, ExtractedRow } from './parser'
import type { StatementBatch, ReviewItem, Match, Classification, Correction } from './imports'
import { normal } from './matches'

export function categoryChoices(s: Session) {
  const active = graph(s)
  const saved = new Set<string>()
  return s.imports.choices.flatMap((id) => {
    const e = active.expenses.find((x) => x.id === id)
    const key = normal(e?.merchant ?? null)
    const category = active.budgetCategories.find((c) => c.id === e?.categoryId && !c.archived)
    if (!e || !category || !key || saved.has(key)) return []
    saved.add(key)
    return [{ key, id, merchant: e.merchant, category }]
  })
}
function classify(
  s: Session,
  item: ExtractedRow,
  choices: ReturnType<typeof categoryChoices>,
): Classification {
  const merchant = normal(item.merchant)
  function hint(kind: Classification['kind'], hint: string, categoryId = '') {
    return { kind, hint, categoryId }
  }
  const choice = choices.find((c) => c.key === merchant)
  if (choice && item.direction === 'debit')
    return hint('expense', 'Your category choice for matching debits in this planner.', choice.category.id)
  if (/\b(transfer|trf|savings|inter account)\b/u.test(merchant))
    return hint('transfer', 'Possible account transfer. Check both sides.')
  if (item.direction === 'credit') {
    if (/\b(refund|reversal|returned|chargeback|reversed)\b/u.test(merchant))
      return hint('refund', 'Credit mentions a return or reversal.')
    if (/\b(payroll|salary|wage|wages|payslip|remuneration)\b/u.test(merchant))
      return hint('income', 'Pay reference found. Recipient unknown.')
  }
  if (item.direction === 'debit') {
    const categories = s.data.budgetCategories.filter((c) => !c.deletedAt && !c.archived)
    for (const [merchantPattern, categoryPattern, label] of [
      [/\b(pick n pay|checkers|shoprite|spar|pnp|grocer|groceries)\b/, /grocer|food/i, 'Grocery merchant'],
      [/\b(fuel|petrol|diesel|engen|sasol|shell|caltex)\b/, /fuel|petrol/i, 'Fuel or travel merchant'],
      [/\b(service fee|charges|fee|fees)\b/, /fees|bank/i, 'Bank charge'],
      [/\b(insurance|premium)\b/, /insurance/i, 'Possible insurance bill'],
    ] as const) {
      if (merchantPattern.test(merchant))
        return hint(
          'expense',
          label + ' and a debit.',
          categories.find((c) => categoryPattern.test(c.label))?.id,
        )
    }
  }
  return hint('unknown', 'No clear booking type. Check the original line.')
}

export function refundable(s: Session, r: ReviewItem) {
  const g = graph(s)
  return g.expenses
    .map((e) => ({
      ...e,
      available:
        e.amountCents - g.refunds.filter((f) => f.expenseId === e.id).reduce((n, f) => n + f.amountCents, 0),
    }))
    .filter((e) => e.date <= r.item.date && e.available >= (r.item.amountCents ?? 1))
}

export function eligibleBills(s: Session, r: ReviewItem) {
  const g = graph(s)
  return g.bills.filter(
    (b) =>
      b.categoryId === r.categoryId &&
      b.amountCents === r.item.amountCents &&
      !g.expenses.some((e) => e.billId === b.id),
  )
}

export function startReview(s: Session, extraction: Extraction): StatementBatch {
  const choices = categoryChoices(s)
  return {
    id: identity(),
    ownerId: s.ownerId,
    extraction,
    acknowledge: false,
    items: extraction.rows.map((item) => {
      const r: ReviewItem = {
        item: structuredClone(item),
        ...classify(s, item, choices),
        corrections: [],
        owner: '',
        period: item.date.startsWith('2027-') ? item.date.slice(0, 7) : '',
        split: false,
        reuse: false,
        billId: '',
        newCategory: '',
        expenseId: '',
        transfer: '',
        pairId: '',
        counterparty: '',
        note: '',
        reason: '',
        distinct: false,
        linkId: '',
        decision: 'pending',
        selected: false,
      }
      if (r.kind === 'expense' && r.categoryId) {
        const bills = eligibleBills(s, r).filter(
          (b) => b.month === r.period && normal(item.merchant).includes(normal(b.label)),
        )
        if (bills.length === 1) r.billId = bills[0].id
      } else if (r.kind === 'refund') {
        const matches = refundable(s, r).filter(
          (e) => e.merchant && normal(item.merchant).includes(normal(e.merchant)),
        )
        if (matches.length === 1) r.expenseId = matches[0].id
      }
      return r
    }),
  }
}
const fields: Correction[] = [
  'date',
  'merchant',
  'direction',
  'amountCents',
  'currency',
  'excerpt',
  'reference',
  'balanceCents',
]
export function correctionFields(b: StatementBatch, r: ReviewItem) {
  const src = b.extraction.rows.find((a) => a.id === r.item.id)
  return fields.filter((field) => r.item[field] !== src?.[field])
}
export function changed(b: StatementBatch, r: ReviewItem): StatementBatch {
  return {
    ...b,
    acknowledge: false,
    items: b.items.map((i) =>
      i.item.id === r.item.id
        ? { ...r, corrections: correctionFields(b, r), decision: 'pending', selected: false }
        : i,
    ),
  }
}
export function similar(b: StatementBatch, r: ReviewItem) {
  return b.items.filter(
    (i) =>
      i.item.id !== r.item.id &&
      i.decision === 'pending' &&
      i.item.direction === r.item.direction &&
      !!normal(r.item.merchant) &&
      normal(i.item.merchant) === normal(r.item.merchant),
  )
}

export function issues(s: Session, b: StatementBatch, r: ReviewItem, matches: Match[]): string[] {
  if (r.kind === 'skip') return r.reason.trim() ? [] : ['Explain why you are skipping this row.']
  const a = r.item,
    errors: string[] = []
  if (!a.date) errors.push('Enter the booked date.')
  else if (!a.date.startsWith('2027-')) errors.push('Outside 2027. Check the date or skip.')
  else {
    try {
      dayNumber(a.date as DateKey)
      if (a.date > s.today || s.phase === 'preview')
        errors.push('Future booking. Actuals require a past or current day.')
    } catch {
      errors.push('Check the booked date.')
    }
  }
  if (!a.amountCents || a.amountCents < 1 || !Number.isSafeInteger(a.amountCents))
    errors.push('Check the amount.')
  if (!a.merchant.trim()) errors.push('Add a merchant or payer.')
  if (!a.currency) errors.push('Confirm the original currency.')
  else if (
    a.currency !== 'ZAR' ||
    b.extraction.rows.some((x) => x.id === a.id && x.currency && x.currency !== 'ZAR')
  )
    errors.push('Non-ZAR booking. Skip it. No conversion is applied.')
  if (!a.direction) errors.push('Choose debit or credit.')
  if (r.linkId) {
    if (
      !matches.some((m) => m.id === r.linkId && m.external && m.linkable) ||
      matches.some((m) => m.hard && m.id !== r.linkId)
    )
      errors.push('Choose an eligible existing record or skip.')
    return errors
  }
  if (matches.some((m) => m.hard)) errors.push('Already imported. Link the existing record or skip.')
  else if (matches.length && (!r.distinct || !r.reason.trim()))
    errors.push('Check for duplicates and explain a separate booking or link it.')
  if (r.kind === 'unknown') errors.push('Choose a booking type.')
  if (
    (['income', 'refund'].includes(r.kind) && a.direction !== 'credit') ||
    (r.kind === 'expense' && a.direction !== 'debit')
  )
    errors.push('Check the debit or credit sign.')
  if (r.kind === 'expense') {
    const c = s.data.budgetCategories.find((c) => c.id === r.categoryId && !c.deletedAt && !c.archived)
    if (!c && !(!r.categoryId && r.newCategory.trim())) errors.push('Choose or create a category.')
    if (r.billId && !eligibleBills(s, r).some((bill) => bill.id === r.billId))
      errors.push('Bill already paid, changed or unavailable.')
  }
  if (r.kind === 'income') {
    if (!r.owner) errors.push('Confirm whose income this is.')
    else if (r.owner !== 'other') {
      const p = s.data.incomePlans.find((p) => !p.deletedAt && p.month === r.period && p.source === r.owner)
      if (!p) errors.push('Choose the matching pay period.')
      else if (
        p.source === 'laisDraw' &&
        !s.data.budgetMonths.find((m) => m.month === r.period && !m.deletedAt)?.drawEnabled
      )
        errors.push('Enable this draw in Budget before posting it.')
      else if (
        (s.data.incomeReceipts.some((e) => !e.deletedAt && e.planId === p.id) ||
          b.items.some(
            (i) =>
              i !== r &&
              i.item.id !== r.item.id &&
              i.selected &&
              !i.linkId &&
              i.kind === 'income' &&
              i.owner === r.owner &&
              i.period === r.period,
          )) &&
        !r.split
      )
        errors.push('Confirm a split salary or link the existing payment.')
    }
  }
  if (r.kind === 'refund' && !refundable(s, r).some((e) => e.id === r.expenseId))
    errors.push('Choose an original purchase with enough left to refund.')
  if (r.kind === 'transfer') {
    if (!r.transfer) errors.push('Identify both sides of this transfer.')
    else if (
      r.transfer === 'internal' &&
      !b.items.some(
        (i) =>
          i.item.id === r.pairId &&
          i.item.direction &&
          i.item.direction !== a.direction &&
          i.item.amountCents === a.amountCents &&
          i.item.date === a.date,
      )
    )
      errors.push('Choose an equal opposite booking on this date.')
    else if (
      r.transfer !== 'internal' &&
      r.transfer !== (a.direction === 'credit' ? 'fromReserve' : 'toReserve')
    )
      errors.push('Check reserve direction.')
    if (!r.counterparty.trim()) errors.push('Identify the other account using a private nickname.')
  }
  return errors
}
export function decide(
  s: Session,
  b: StatementBatch,
  r: ReviewItem,
  matches: Match[],
  applySimilar = false,
): StatementBatch {
  const problems = issues(s, b, r, matches)
  if (problems.length) throw new Error(problems[0])
  const targets = applySimilar && r.kind === 'expense' && r.categoryId ? similar(b, r) : []
  return {
    ...b,
    items: b.items.map((i): ReviewItem =>
      i.item.id === r.item.id
        ? {
            ...r,
            corrections: correctionFields(b, r),
            decision: r.kind === 'skip' ? 'skipped' : 'approved',
            selected: r.kind !== 'skip',
            reuse: applySimilar && r.kind === 'expense' && !r.linkId,
          }
        : targets.includes(i)
          ? {
              ...i,
              kind: r.kind,
              categoryId: r.categoryId,
              billId: '',
              newCategory: '',
              linkId: '',
              hint: 'Suggested from your choice for this merchant. Check this row.',
            }
          : i,
    ),
  }
}
