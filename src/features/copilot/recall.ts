import { dayNumber, mondayWeekday, plannerDate } from '@/contract/calendar'
import { budgetDate } from '@/contract/budget'
import type { DateKey, IncomeSource, MonthKey } from '@/types/planner'
import type { Session } from '@/session/model'
import { money, prettyDate, deviceTimeZone } from '@/ui/format'
import {
  byMonth,
  graph,
  monthlyRows,
  parseCents,
  summary,
  transactions,
  weeklyRows,
  type Transaction,
} from '../budget/selectors'

export type Query = {
  kind: 'spend' | 'income' | 'bill' | 'scenario'
  month: MonthKey
  week: DateKey | null
  merchant: string
  category: string
  source: IncomeSource | 'salaries' | ''
  amount: number | null
  compare: boolean
  issue: string
  invalidAmount?: boolean
}
export type Alias = { from: string; to: string }
export const maxTestRand = 999_999_999
export const amountHelp = 'Enter a positive amount up to ' + money(maxTestRand * 100) + ' with up to two decimal places.'
export const clean = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
export function isQuestion(text: string) {
  return /^(how (?:much|many|did|are)|can (?:we|i)|could (?:we|i)|what\b|which\b|have (we|i)|did (?:we|i)|who(?:se)?\b|compare\b|spending\b|spend at\b|show (?:my|our|spending)|is (?:my|our|there)|and (?:last|this|in|for|at)\b|last (?:week|month)\b)/i.test(
    text.trim(),
  )
}
const months = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
export function ask(s: Session, text: string, prior: Query | null): Query {
  const q = clean(text)
  const follow = /^(what about|and |how about|last |compare (?:that|with|it))/.test(q)
  const ref = follow ? prior : null
  const kind = /afford|what if|enough for|\b(?:can|could) (?:i|we) (?:spend|buy)\b/.test(q)
    ? 'scenario'
    : /after|bill|insurance|commitment/.test(q)
      ? 'bill'
      : /salary|salaries|income|pay cheque|paid us|payday|received|arrived/.test(q)
        ? 'income'
        : (ref?.kind ?? 'spend')
  const named = months.findIndex((n) => q.split(' ').includes(n.toLowerCase()))
  const week = !!(
    q.includes('week') ||
    (!q.includes('month') && named < 0 && (ref?.week || kind === 'scenario'))
  )
  let date = week && ref?.week ? ref.week : s.date
  let issue = ''
  if (/last week|previous week/.test(q)) {
    const n = dayNumber(date) - mondayWeekday(date)
    if (n < 0) issue = 'The previous week is outside 2027. Choose another period.'
    else date = plannerDate(n)
  }
  const offset =
    named >= 0
      ? named
      : Number((week ? byMonth(date) : (ref?.month ?? byMonth(s.date))).slice(-2)) -
        1 -
        Number(/last month|previous month/.test(q))
  if (offset < 0 || /\b20(?!27)\d\d\b/.test(q))
    issue = 'Choose a month in 2027. Earlier statements are outside this planner.'
  if (follow && !prior && !/compare/.test(q)) issue = 'What would you like to check? Choose the scope below.'
  const month = ('2027-' + String(Math.max(offset, 0) + 1).padStart(2, '0')) as MonthKey
  const known = graph(s).budgetCategories.find((c) => q.includes(clean(c.label)))
  const merchant =
    /\b(?:at|from|after|to)\s+(.+?)(?=\s+(?:last|this|in|during|for|compared|versus|vs|on|by|and)\b|$)/.exec(
      q,
    )?.[1] ?? ''
  const amount = text.match(
    /(?:\bR\s*|\b(?:afford|spend|buy)\s+(?:another\s+)?)([+-]?\d(?:[\d., ]*\d)?)/i,
  )?.[1]
  let value = ref?.amount ?? null
  let invalidAmount = false
  if (kind === 'scenario') {
    try {
      if (amount) value = parseCents(amount)
    } catch {
      value = null
    }
    if (amount && (!value || value > maxTestRand * 100)) {
      invalidAmount = true
      value = null
      issue = amountHelp
    } else if (!value) issue = 'How much would you like to spend? Enter a test amount below.'
  }
  const person = (Object.keys(s.finance.labels) as IncomeSource[]).find((k) =>
    q.includes(clean(s.finance.labels[k])),
  )
  if (
    kind === 'spend' &&
    !follow &&
    !known &&
    !merchant &&
    !/spend|spent|expense|purchase|grocer|transaction/.test(q)
  )
    issue =
      'I can compare spending, receipts, bills or a proposed purchase. Choose the question and period below.'
  if (week && month !== byMonth(date)) issue = 'Choose the week containing a date in this month.'
  const category = kind === 'spend' || kind === 'scenario' ? (known?.id ?? ref?.category ?? '') : ''
  if (kind === 'spend' && /\b(?:by|for) (?:person|salary|partner|me)\b/.test(q))
    issue = 'A purchase has no confirmed spender. Choose a merchant or a household category.'
  return {
    kind,
    month,
    week: week ? budgetDate(month, Number(date.slice(-2))) : null,
    category,
    source: kind === 'income' ? (person ?? ref?.source ?? (/salary|salaries/.test(q) ? 'salaries' : '')) : '',
    merchant:
      kind === 'income' || kind === 'scenario'
        ? ''
        : merchant || (kind === 'bill' && q.includes('insurance') ? 'insurance' : (ref?.merchant ?? '')),
    amount: kind === 'scenario' ? value : null,
    compare: /compare|compared|versus|\bvs\b/.test(q),
    issue,
    invalidAmount,
  }
}

function sum(cents: number[]) {
  const result = Number(cents.reduce((n, v) => n + BigInt(v), 0n))
  if (!Number.isSafeInteger(result)) throw new Error('The combined amount exceeds the supported cent range.')
  return result
}
export function withAlias(aliases: Alias[], from: string, to: string) {
  const a = clean(from),
    b = clean(to)
  if (!a || !b || a === b) throw new Error('Use two different merchant names.')
  if (aliases.some((x) => clean(x.from) === b || clean(x.to) === a))
    throw new Error('Use the final merchant name directly. Avoid chained mappings.')
  return [...aliases.filter((x) => clean(x.from) !== a), { from: from.trim(), to: to.trim() }]
}
function matches(aliases: Alias[], term: string, name: string) {
  const canonical = (value: string) => clean(aliases.find((a) => clean(a.from) === clean(value))?.to ?? value)
  return !clean(term) || (' ' + canonical(name) + ' ').includes(' ' + canonical(term) + ' ')
}
function bounds(q: Query) {
  if (!q.week) return { start: budgetDate(q.month, 1), end: budgetDate(q.month, 31) }
  const n = dayNumber(q.week) - mondayWeekday(q.week) + 1
  const start = plannerDate(Math.max(n, 0)),
    end = plannerDate(Math.min(n + 6, 364))
  return {
    start: start < budgetDate(q.month, 1) ? budgetDate(q.month, 1) : start,
    end: end > budgetDate(q.month, 31) ? budgetDate(q.month, 31) : end,
  }
}
export function previous(q: Query): Query | null {
  if (q.week) {
    const i = dayNumber(q.week) - mondayWeekday(q.week)
    if (i < 0) return null
    const date = plannerDate(i)
    return { ...q, week: date, month: byMonth(date), compare: false }
  }
  const m = Number(q.month.slice(-2))
  return m === 1
    ? null
    : { ...q, month: ('2027-' + String(m - 1).padStart(2, '0')) as MonthKey, compare: false }
}
export function answer(s: Session, q: Query, aliases: Alias[]) {
  const { start, end } = bounds(q)
  const interval = (t: Transaction) => t.date >= start && t.date <= end
  const g = graph(s)
  const tx = transactions(s)
  const info = summary(s, q.month)
  const period = prettyDate(start) + ' – ' + prettyDate(end) + ' 2027'
  const weekly = q.week ? weeklyRows(s, q.week) : null
  const rows = weekly ?? monthlyRows(s, q.month)
  const active = rows.filter((r) =>
    q.category ? r.category.id === q.category : r.category.group === 'variable',
  )
  const cat = g.budgetCategories.find((c) => c.id === q.category)?.label
  const label = cat || 'Variable envelopes'
  const funded = active.some((r) => r.allocation !== null)
  const remaining = funded || active.some((r) => r.spent) ? sum(active.map((r) => r.left)) : null
  const evidence: Transaction[] = []
  const facts: string[] = []
  const missing: string[] = []
  const estimates: string[] = []
  const bills: typeof info.bills = []
  let over = false
  let title = '',
    scope = '',
    step = ''
  if (q.issue) missing.push(q.issue)
  if (start > s.today || s.phase === 'preview')
    missing.push('This is a planning period. No future payments count as actuals.')
  if (q.kind === 'income') {
    const accepts = (source: IncomeSource | null) =>
      !q.source ||
      (q.source === 'salaries' ? source === 'ownerSalary' || source === 'partnerSalary' : source === q.source)
    scope = q.source === 'salaries' ? 'Both salaries' : q.source ? s.finance.labels[q.source] : 'All receipts'
    evidence.push(...tx.filter((t) => t.kind === 'income' && interval(t) && accepts(t.source)))
    title = money(sum(evidence.map((t) => t.delta))) + ' received'
    for (const [key, name] of Object.entries(s.finance.labels)) {
      const part = evidence.filter((t) => t.source === key)
      if (accepts(key as IncomeSource) && (key !== 'laisDraw' || part.length || info.month.drawEnabled))
        facts.push(
          name + ' · ' + (part.length ? money(sum(part.map((t) => t.delta))) : 'No receipt recorded'),
        )
    }
    facts.push(
      'Sum of ' + evidence.length + ' confirmed payments received in this period. Expected pay is excluded.',
    )
    if (!evidence.length) missing.push('No matching receipt. An expected payday cannot confirm a deposit.')
    step = 'Check the pay period and recipient before recording any missing deposit.'
  } else if (q.kind === 'bill') {
    scope = q.merchant ? 'After ' + q.merchant : 'After bills'
    bills.push(
      ...info.bills.filter(
        (b) =>
          matches(aliases, q.merchant, b.label) &&
          (!q.week || (!!b.dueDate && b.dueDate >= start && b.dueDate <= end)),
      ),
    )
    evidence.push(...tx.filter((t) => t.kind === 'expense' && bills.some((b) => b.id === t.billId)))
    const unpaid = bills.filter((b) => info.outstanding.some((x) => x.id === b.id))
    const cost = sum(unpaid.map((r) => r.amountCents))
    const balance = info.cash === null || !bills.length ? null : sum([info.cash, -cost])
    title = balance === null ? 'Balance unknown' : money(balance) + ' after bills'
    facts.push(
      money(cost) +
        ' outstanding across ' +
        unpaid.length +
        ' matching bills. Settled amounts have already left cash.',
    )
    if (!bills.length) missing.push('No matching bill. Check its name, month and due date.')
    if (balance !== null)
      estimates.push(
        money(info.cash!) +
          ' recorded cash − ' +
          money(cost) +
          ' outstanding = ' +
          money(balance) +
          '. Other bills and earmarks still apply.',
      )
    step = 'Check due dates and reserve the unpaid amount before optional spending.'
  } else {
    const expenses = tx.filter(
      (t) =>
        t.kind === 'expense' &&
        interval(t) &&
        (!q.category || q.category === t.categoryId) &&
        matches(aliases, q.merchant, t.merchant) &&
        (q.kind !== 'scenario' || !!q.category || active.some((r) => r.category.id === t.categoryId)),
    )
    const ids = new Set(expenses.map((t) => t.id))
    const refunds = new Set(g.refunds.filter((r) => ids.has(r.expenseId)).map((r) => r.id))
    evidence.push(...expenses, ...tx.filter((t) => t.kind === 'refund' && refunds.has(t.id)))
    const total = sum(expenses.map((t) => t.amountCents)),
      refund = sum(evidence.filter((t) => t.kind === 'refund').map((t) => t.amountCents))
    if (q.kind === 'spend') {
      scope = [q.merchant, cat].filter(Boolean).join(' · ') || 'All household spending'
      if (expenses.length) {
        title = money(total - refund) + ' net spending'
        facts.push(
          money(total) +
            ' purchases − ' +
            money(refund) +
            ' linked refunds. Later refunds correct the purchase period. Cash changes on the refund date.',
        )
        step = 'Check the supporting entries and compare their categories against the plan.'
      } else {
        title = 'Spending unknown'
        missing.push(
          tx.some(interval)
            ? 'No confirmed matching purchases for these filters.'
            : 'No confirmed matching purchases. Your planner has no transactions for that period.',
        )
        step = 'Check the period and merchant, or review a statement in Budget.'
      }
    } else {
      scope = (q.week ? 'Week · ' : 'Month · ') + label
      const due = info.outstanding.find((b) => b.dueDate && b.dueDate >= start && b.dueDate <= end)
      if (due?.dueDate) {
        const date = new Date(due.dueDate + 'T12:00:00Z').toLocaleDateString('en-ZA', {
          weekday: 'long',
          timeZone: deviceTimeZone(),
        })
        facts.push(
          due.label + ' · ' + money(due.amountCents) + ' due ' + date + ' ' + prettyDate(due.dueDate) + '.',
        )
      }
      title = 'Envelope unknown'
      step = 'Set the opening balance and check unpaid bills before deciding.'
      if (remaining === null)
        missing.push('No matching variable allocation. Set a limit before testing a purchase.')
      else if (q.amount) {
        const gap = sum([remaining, -q.amount])
        over = gap < 0
        title = gap < 0 ? money(-gap) + ' over the envelope' : money(gap) + ' would remain'
        // Keep the latest purchase visible in the calculation without counting a refund twice.
        const planned = sum(active.map((r) => r.planned))
        const spent = sum(active.map((r) => r.spent))
        const latest = expenses[0]
        const credits = g.refunds.filter((r) => r.expenseId === latest?.id)
        const net = (latest?.amountCents ?? 0) - sum(credits.map((r) => r.amountCents))
        const costs = net > 0 && spent > net ? money(spent - net) + ' − ' + money(net) : money(spent)
        facts.unshift(
          (q.week ? 'Weekly plan including any carry' : 'Monthly plan') +
            ' less net spending · ' +
            money(planned) + ' − ' + costs + ' = ' + money(remaining) + ' left.',
        )
        estimates.push(
          money(remaining) +
            ' − ' +
            money(q.amount) +
            ' = ' +
            money(gap) +
            ' in this envelope. No change has been posted.',
        )
        if (gap < 0)
          step =
            'Defer the purchase or reduce it by at least ' +
            money(Math.min(q.amount, -gap)) +
            '. Check actual cash first.'
        else step = 'Check recorded cash after commitments and keep enough for the rest of this period.'
        if (info.cash !== null)
          estimates.push(
            'After all known bills, earmarks and this purchase, recorded cash would be ' +
              money(sum([info.cash, -info.unpaid, -info.month.earmarkedCents, -q.amount])) +
              '.',
          )
      }
      for (const r of active) {
        if (r.left < 0 || (r.spent > 0 && r.planned === 0))
          facts.push(
            r.category.label +
              ' · ' +
              (r.planned === 0 ? 'Unbudgeted · ' : '') +
              money(Math.abs(r.left)) +
              ' over' +
              (r.shareDelta === null
                ? ''
                : ' · ' + r.shareDelta.toFixed(1) + ' percentage points from planned share'),
          )
        else if (weekly?.find((w) => w.category.id === r.category.id)?.burn.projectedOverrun)
          estimates.push(r.category.label + ' may run over at the pace of completed days.')
      }
      if (!q.category)
        missing.push('Choose a category for a tighter limit. Different envelopes are not interchangeable.')
    }
  }
  // Unrelated zero-valued plan fields must not imply that spending was observed.
  let cashLine = ''
  if (q.kind !== 'spend' || evidence.length) {
    const { cash, month, forecast, unpaid } = info
    cashLine =
      'Month cash · ' +
      (cash === null ? 'unknown' : money(cash)) +
      ' · ' +
      money(unpaid) +
      ' unpaid · ' +
      money(month.earmarkedCents) +
      ' earmarked'
    if (cash === null)
      missing.push('Opening cash is missing. Envelope room alone cannot establish affordability.')
    if (forecast.firstShortfall)
      estimates.push(
        'First forecast shortfall · ' +
          money(forecast.firstShortfall.amountCents) +
          ' · ' +
          (forecast.firstShortfall.date === 'opening'
            ? 'opening position'
            : prettyDate(forecast.firstShortfall.date)),
      )
    if (forecast.incomplete.length) missing.push('Some forecast dates or amounts are missing.')
  }
  return {
    period,
    scope,
    title,
    over,
    cashLine,
    facts,
    estimates,
    missing,
    evidence,
    bills,
    step,
    month: q.month,
    start,
  }
}
