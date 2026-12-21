/** Coordinate-based English statement reader. No browser or storage dependencies. */
export type ExtractedRow = {
  id: string
  page: number
  line: number
  date: string
  amountCents: number | null
  direction: 'debit' | 'credit' | null
  merchant: string
  currency: string | null
  reference: string | null
  excerpt: string
  balanceCents: number | null
  ocr: boolean
  warnings: string[]
}
export type ColumnMap = Record<
  'date' | 'merchant' | 'amount' | 'debit' | 'credit' | 'balance' | 'reference',
  number
>
type Candidate = Pick<ExtractedRow, 'page' | 'line' | 'ocr'> & { fields: string[] }
export type Extraction = {
  fingerprint: string
  account: string | null
  period: string | null
  pages: number
  ocrPages: number[]
  rows: ExtractedRow[]
  openingCents: number | null
  closingCents: number | null
  printedCreditCents: number | null
  printedDebitCents: number | null
  currency: string | null
  warnings: string[]
  columns: string[]
  sample: string[]
  mapping: ColumnMap
  /** Masked, bounded cells only, discarded with the review. */
  candidates?: Candidate[]
}
export type Token = { text: string; x: number; y: number; width: number; height: number }
export type ReadPage = { page: number; ocr: boolean; words: Token[]; warning?: string }
type LocatedLine = { page: number; ocr: boolean; line: number; cells: Token[] }
const emptyMap = (): ColumnMap => ({
  date: -1,
  merchant: -1,
  amount: -1,
  debit: -1,
  credit: -1,
  balance: -1,
  reference: -1,
})
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const monthNumber = (name: string) =>
  months.findIndex((m) => m.toLowerCase() === name.slice(0, 3).toLowerCase()) + 1
const monthPattern =
  'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?'
const monthDate = new RegExp(`^(\\d{1,2})[ ./-]*(${monthPattern})(?:[ .\\/,-]*(\\d{4}|\\d{2}))?$`, 'i')
const moneyTail = /(?:^|\s)(?:[-+()]|R\s*)?\d[\d ,.'’]*[.,]\d{2}\)?\s*(?:CR|DR|[+-])?$/i

function text(s: string) {
  return s
    .normalize('NFKC')
    .replace(/[\p{Cf}\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
export function maskEvidence(value: string) {
  return text(value)
    .replace(
      /\b(\d{4}-\d{2}-\d{2})\b|(?<![.,\d])(?:\d[ -]?){7,}\d(?![.,\d])/g,
      (all, iso) => iso || '••••' + all.slice(-4),
    )
    .slice(0, 180)
}
function bare(s: string) {
  return text(s)
    .toLowerCase()
    .replace(/[^a-z]/g, '')
}
function currencyOf(s: string) {
  const codes = new Set<string>()
  for (const m of s.matchAll(/\b(ZAR|USD|EUR|GBP|NAD|BWP|AUD|CAD|CHF|JPY|ZMW|KES|MZN|INR|AED)\b/gi))
    codes.add(m[1].toUpperCase())
  if (/(?:^|[^a-z])R\s*(?:\d|[+-]|\)|$)|\bRand\b/i.test(s)) codes.add('ZAR')
  if (s.includes('€')) codes.add('EUR')
  if (s.includes('£')) codes.add('GBP')
  if (s.includes('$') && !codes.size) codes.add('$')
  return codes.size === 1 ? [...codes][0] : null
}

/** Do all financial arithmetic in integer cents. Reject unsupported precision and malformed groups. */
export function parseMoney(input: string) {
  let value = text(input)
    .toUpperCase()
    .replace(/[−–—]/g, '-')
    .replace(/(?:ZAR|USD|GBP|EUR|NAD|BWP|AUD|CAD|CHF|JPY|ZMW|KES|MZN|INR|AED|[€£$]|(?<![A-Z])R)/g, '')
    .trim()
  if (!value) return null
  const unwrapped = /^\(.*\)$/.test(value)
  if (unwrapped) value = value.slice(1, -1).trim()
  const prefix = value.match(/^(DR|CR|[+-])\s*/)?.[1]
  const suffix = value.match(/\s*(DR|CR|[+-])$/)?.[1]
  value = value.replace(/^(?:DR|CR|[+-])\s*|\s*(?:DR|CR|[+-])$/g, '').trim()
  const markers = [prefix, suffix, unwrapped ? '-' : null].filter(Boolean)
  const debit = markers.some((v) => v === '-' || v === 'DR'),
    credit = markers.some((v) => v === '+' || v === 'CR')
  if (credit && debit) return null
  const parts = /^(\d+|\d{1,3}(?:[ ,.'’]\d{3})+)(?:([.,])(\d{2}))?$/.exec(value)
  if (!parts || (parts[2] && parts[1].includes(parts[2]))) return null
  const separators = new Set(parts[1].replace(/\d/g, ''))
  if (separators.size > 1 || (!parts[2] && /^\d{1,3}[.,]\d{3}$/.test(parts[1]))) return null
  const cents = Number(parts[1].replace(/\D/g, '') + (parts[3] ?? '00'))
  if (!Number.isSafeInteger(cents)) return null
  return { cents, direction: debit ? ('debit' as const) : credit ? ('credit' as const) : null }
}

function remainder(s: string) {
  const value = parseMoney(s)
  return value ? (value.direction === 'debit' ? -1 : 1) * value.cents : null
}
export function detectPeriod(s: string) {
  const hits = [...s.matchAll(new RegExp(`\\b(${monthPattern})\\s+(20\\d{2})\\b`, 'ig'))]
  const unique = [...new Set(hits.map((hit) => months[monthNumber(hit[1]) - 1] + ' ' + hit[2]))]
  if (unique.length === 1) return unique[0]
  const range = /\b(20\d{2})[/-](\d{2})[/-]\d{2}\s+(?:to|until|[-–])\s+(20\d{2})[/-](\d{2})[/-]\d{2}\b/i.exec(
    s,
  )
  if (range && range[1] === range[3] && range[2] === range[4] && months[+range[2] - 1])
    return months[+range[2] - 1] + ' ' + range[1]
  return null
}

export function parseBooked(input: string, period: string | null) {
  const value = text(input).replace(/\s+\d{2}:\d{2}(?::\d{2})?$/, '')
  const iso = /^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/.exec(value)
  const named = monthDate.exec(value)
  const numeric = /^(\d{1,2})[./-](\d{1,2})(?:[./-](\d{4}|\d{2}))?$/.exec(value)
  const periodMonth = monthNumber(period ?? '')
  const day = Number(iso?.[3] ?? named?.[1] ?? numeric?.[1])
  const month = named ? monthNumber(named[2]) : Number(iso?.[2] ?? numeric?.[2])
  if (!month || !day || month > 12 || day > 31) return ''
  if (numeric && day !== month && day <= 12 && month !== periodMonth) return ''
  const yearText = iso?.[1] ?? named?.[3] ?? numeric?.[3]
  const inferred = periodMonth === month && period?.slice(-4)
  const year =
    yearText?.length === 4
      ? Number(yearText)
      : inferred && (!yearText || inferred.endsWith(yearText))
        ? Number(inferred)
        : 0
  if (year < 1900 || year > 2100 || new Date(Date.UTC(year, month, 0)).getUTCDate() < day) return ''
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function reconstruct(page: ReadPage): LocatedLine[] {
  const lines: Token[][] = []
  const words = page.words.filter((w) => w.text.trim()).sort((a, b) => a.y - b.y || a.x - b.x)
  for (const word of words) {
    const row = lines.at(-1)
    if (row && Math.abs(word.y - row[0].y) <= Math.max(2, Math.max(row[0].height, word.height) * 0.52))
      row.push(word)
    else lines.push([word])
  }
  return lines.map((tokens, i) => {
    const cells: Token[] = []
    for (const word of tokens.sort((a, b) => a.x - b.x)) {
      const prev = cells.at(-1)
      const gap = prev ? word.x - prev.x - prev.width : Infinity
      if (prev && gap < Math.max(4, Math.max(prev.height, word.height) * 0.74)) {
        prev.text += (gap < word.height * 0.08 ? '' : ' ') + text(word.text)
        prev.width = Math.max(prev.width, word.x + word.width - prev.x)
      } else cells.push({ ...word, text: text(word.text) })
    }
    return { page: page.page, ocr: page.ocr, line: i + 1, cells }
  })
}
function header(cells: Token[]) {
  const columns = cells.map((cell) => cell.text)
  const mapping = emptyMap()
  columns
    .map((name) => bare(name.replace(/\s*[(\[]?(?:ZAR|\bR)[)\]]?$/i, '')))
    .forEach((label, i) => {
      if (
        /^(booked|bookingdate|transactiondate|txn(?:date)?|posteddate|postingdate|bookeddate|transdate)$/.test(
          label,
        )
      )
        mapping.date = i
      if (label === 'date' && mapping.date < 0) mapping.date = i
      if (
        /^(description|details|transactiondetails|transactiondescription|narration|merchant|counterparty|particulars|payee|memo|narrative|transaction)$/.test(
          label,
        )
      )
        mapping.merchant = i
      if (/^(debits?|withdrawals?|outflows?|moneyout|payments?|charges?|debitamount|dr)$/.test(label))
        mapping.debit = i
      if (/^(credits?|deposits?|inflows?|moneyin|creditamount|cr)$/.test(label)) mapping.credit = i
      if (/^(amount|signedamount|transactionamount|amt|value|debitcredit|drcr)$/.test(label))
        mapping.amount = i
      if (/^(balance|balancebroughtforward|runningbalance|bal|bankbalance)$/.test(label)) mapping.balance = i
      if (/^(ref|reference|bankref|transactionid|bankreference)$/.test(label)) mapping.reference = i
    })
  return { columns, mapping, anchors: cells.map((c) => c.x) }
}
function supported(m: ColumnMap) {
  return m.date >= 0 && m.merchant >= 0 && (m.amount >= 0 || (m.debit >= 0 && m.credit >= 0))
}
function fieldsFor(cells: Token[], anchors: number[]) {
  const fields = anchors.map(() => '')
  for (const cell of cells) {
    const x = cell.x
    let best = 0
    for (let i = 1; i < anchors.length; i++)
      if (Math.abs(anchors[i] - x) < Math.abs(anchors[best] - x)) best = i
    fields[best] = maskEvidence((fields[best] + ' ' + cell.text).trim())
  }
  return fields
}
function classifyLine(
  line: Candidate,
  m: ColumnMap,
  currency: string | null,
  period: string | null,
): ExtractedRow {
  const { page, line: n, ocr, fields } = line
  const warnings: string[] = []
  const posted = fields[m.date] ?? ''
  const date = parseBooked(posted, period)
  if (!date) warnings.push('Missing or ambiguous booked date')
  else if (!/\b(?:19|20)\d{2}\b/.test(posted)) warnings.push('Year from statement period')
  const merchant = fields[m.merchant] ?? ''
  if (!merchant) warnings.push('Missing merchant')
  const signed = parseMoney(fields[m.amount] ?? '')
  const debit = parseMoney(fields[m.debit] ?? '')
  const credit = parseMoney(fields[m.credit] ?? '')
  const active = [signed, debit, credit].filter((v) => v?.cents)
  const amountCents = active.length === 1 && active[0] ? active[0].cents : null
  const guess = signed?.cents ? signed.direction : debit?.cents ? 'debit' : credit?.cents ? 'credit' : null
  const conflict = debit?.direction === 'credit' || credit?.direction === 'debit'
  const direction = amountCents !== null && !conflict ? guess : null
  if (!amountCents) warnings.push('Missing or ambiguous amount')
  if (!direction) warnings.push('Check debit or credit')
  const unit =
    currencyOf([fields[m.amount], fields[m.debit], fields[m.credit]].filter(Boolean).join(' ')) ?? currency
  if (!unit) warnings.push('Missing currency')
  const balanceCents = remainder(fields[m.balance] ?? '')
  if (fields[m.balance] && balanceCents === null) warnings.push('Unreadable running balance')
  if (ocr) warnings.push('OCR · verify against the original')
  const excerpt = maskEvidence(fields.filter(Boolean).join(' · '))
  const reference =
    fields[m.reference] ||
    merchant.match(/\b(?:ref(?:erence)?|txn)\s*[:#-]?\s*([a-z0-9-]{3,})\b/i)?.[1] ||
    null
  return {
    id: `p${page}l${n}`,
    page,
    line: n,
    date,
    direction,
    amountCents,
    merchant,
    currency: unit,
    reference,
    excerpt,
    balanceCents,
    ocr,
    warnings,
  }
}

export function remap(extraction: Extraction, mapping: ColumnMap): Extraction {
  const indexes = Object.values(mapping).filter((n) => n !== -1)
  if (
    indexes.some((n) => !Number.isInteger(n) || n < 0 || n >= extraction.columns.length) ||
    new Set(indexes).size !== indexes.length
  )
    throw Error('Choose a different column for every field.')
  if (!supported(mapping) || (mapping.amount >= 0 && (mapping.debit >= 0 || mapping.credit >= 0)))
    throw Error('Select date, merchant and either amount or debit and credit.')
  return {
    ...extraction,
    mapping,
    rows: (extraction.candidates ?? []).map((c) =>
      classifyLine(c, mapping, extraction.currency, extraction.period),
    ),
    warnings: extraction.warnings.filter((s) => s !== layoutWarning),
  }
}

const layoutWarning = 'Unfamiliar layout · map columns or edit each transaction.'
const headerText = (line: LocatedLine) => line.cells.map((c) => c.text).join(' ')
const looksDated = (s: string) => /^\d{1,4}\s*[./-]\s*\d{1,2}/.test(s) || monthDate.test(s)
const skipLine =
  /^(?:page\s+\d+|subtotal\b|account\b|statement\b|continued\b|carried forward|brought forward|terms and conditions|total\b)/i
const summaryTypes = [
  [
    'openingCents',
    /\b(?:opening(?:\s+balance)?|balance\s+(?:brought\s+forward|b\/f)|start(?:ing)?\s+balance)\b/i,
  ],
  [
    'closingCents',
    /\b(?:closing(?:\s+balance)?|balance\s+(?:carried\s+forward|c\/f)|end(?:ing)?\s+balance)\b/i,
  ],
  ['printedCreditCents', /\b(?:total\s+(?:credits?|deposits?)|credits?\s+total)\b/i],
  ['printedDebitCents', /\b(?:total\s+(?:debits?|withdrawals?)|debits?\s+total)\b/i],
] as const
function asSummary(line: LocatedLine) {
  const label = headerText(line)
  // A merchant can contain the word “opening” or “closing”. A booked
  // transaction with explicit details and a movement is never a summary.
  if (
    line.cells.some((c) => looksDated(c.text)) &&
    line.cells.filter((c) => moneyTail.test(c.text)).length > 1
  )
    return
  for (const [key, re] of summaryTypes) {
    const match = re.exec(label)
    if (!match) continue
    const value = label.slice((match.index ?? 0) + match[0].length).replace(/^\s*[:=]\s*/, '')
    const cents = remainder(value)
    if (cents === null && /^(?:opening|closing)$/i.test(match[0])) return
    return { key, cents }
  }
}

export function parsePages(pages: ReadPage[], fingerprint: string): Extraction {
  const candidates: Candidate[] = []
  const result: Extraction = {
    fingerprint,
    pages: pages.length,
    ocrPages: pages.filter((p) => p.ocr).map((p) => p.page),
    currency: null,
    period: null,
    account: null,
    openingCents: null,
    closingCents: null,
    printedCreditCents: null,
    printedDebitCents: null,
    rows: [],
    warnings: [],
    columns: [],
    sample: [],
    mapping: emptyMap(),
    candidates,
  }
  const seen = new Set<string>(),
    units = new Set<string>(),
    periods = new Set<string>(),
    accountSuffixes = new Set<string>()
  let layout: ReturnType<typeof header> | undefined
  for (const page of pages) {
    if (page.warning) result.warnings.push(page.warning)
    const lines = reconstruct(page)
    const signature = lines
      .map(headerText)
      .join('\n')
      .replace(/\bpage\s+\d+(?:\s*(?:\/|of)\s*\d+)?/gi, '')
      .trim()
    if (signature && seen.has(signature)) {
      result.warnings.push(
        `Page ${page.page} repeats a previous page and was excluded. Check its transactions.`,
      )
      continue
    }
    seen.add(signature)
    const firstData = lines.findIndex(
      (l) => l.cells.some((c) => looksDated(c.text)) && l.cells.some((c) => moneyTail.test(c.text)),
    )
    const metadata = lines
      .slice(0, firstData < 0 ? Math.min(6, lines.length) : firstData)
      .map(headerText)
      .join('\n')
    const period = detectPeriod(metadata)
    if (period) periods.add(period)
    const currency = currencyOf(metadata)
    if (currency) units.add(currency)
    const suffix =
      /\b(?:account|acc(?:ount)?\s*no|a\/c)\s*(?:(?:ending|number|no|nr)\.?)?\s*[:#-]?\s*[\d *xX•-]*?(\d{4})\b(?=\s*$|\s+[a-z])/im.exec(
        metadata,
      )?.[1]
    if (suffix) accountSuffixes.add(suffix)
    const firstHeader = lines.findIndex((l) => supported(header(l.cells).mapping))
    let unfamiliar = -1
    if (firstHeader < 0) {
      for (let i = firstData - 1; i >= 0; i--) {
        const c = lines[i].cells
        if (c.length >= 3 && c.every((t) => /[a-z]/i.test(t.text) && !/\d/.test(t.text))) {
          unfamiliar = i
          break
        }
      }
      if (unfamiliar < 0 && !layout && firstData >= 0) {
        const draft = lines[firstData].cells
        layout = {
          columns: draft.map((_, i) => 'Column ' + (i + 1)),
          mapping: emptyMap(),
          anchors: draft.map((c) => c.x),
        }
      }
    }
    const before = candidates.length
    let active = firstHeader < 0 && unfamiliar < 0
    let last: Candidate | undefined
    for (const [index, line] of lines.entries()) {
      const label = headerText(line)
      const summary = asSummary(line)
      if (summary) {
        if (summary.cents == null) result.warnings.push(`Check the printed total on page ${line.page}.`)
        if (summary.key === 'openingCents' && result.openingCents !== null) continue
        result[summary.key] =
          summary.key.startsWith('printed') && summary.cents !== null
            ? Math.abs(summary.cents)
            : summary.cents
        last = undefined
        continue
      }
      const possible = header(line.cells)
      if (supported(possible.mapping) || index === unfamiliar) {
        layout = possible
        active = true
        last = undefined
        continue
      }
      if (!active || !layout || skipLine.test(label)) continue
      const columns = layout.columns
      const fields = fieldsFor(line.cells, layout.anchors)
      const map = layout.mapping
      const hasDate = map.date >= 0 ? looksDated(fields[map.date]) : looksDated(line.cells[0]?.text ?? '')
      const hasMoney =
        line.cells.some((c) => moneyTail.test(c.text)) ||
        [map.amount, map.debit, map.credit].some((n) => n >= 0 && parseMoney(fields[n])?.cents)
      if (!hasDate && !hasMoney) {
        if (last && fields[map.merchant] && fields.filter(Boolean).length === 1) {
          last.fields[map.merchant] = maskEvidence(last.fields[map.merchant] + ' ' + fields[map.merchant])
        }
        continue
      }
      if (
        !hasDate &&
        hasMoney &&
        last &&
        supported(map) &&
        [map.amount, map.debit, map.credit, map.balance].every((i) => i < 0 || !last?.fields[i]) &&
        last.fields[map.date] &&
        !fields[map.date]
      ) {
        // A date and wrapped narration can precede their movement by one line.
        last.fields = last.fields.map((v, i) => maskEvidence(v + ' ' + fields[i]))
        continue
      }
      if (!result.columns.length) {
        result.columns = columns.map(maskEvidence)
        result.mapping = map
      }
      if (!supported(map) && !result.warnings.includes(layoutWarning)) result.warnings.push(layoutWarning)
      if (candidates.length >= 2000) throw Error('Over 2 000 rows. Choose a shorter statement.')
      last = { line: line.line, page: line.page, ocr: line.ocr, fields }
      candidates.push(last)
      if (JSON.stringify(map) !== JSON.stringify(result.mapping)) {
        result.warnings.push(`Column order changed on page ${page.page}. Verify each field.`)
        // Keep the same logical mapping across changing column order.
        last.fields = result.columns.map((_, i) => {
          const role = (Object.keys(result.mapping) as (keyof ColumnMap)[]).find(
            (key) => result.mapping[key] === i,
          )
          return role && map[role] >= 0 ? fields[map[role]] : ''
        })
      }
    }
    if (before === candidates.length)
      result.warnings.push(`No readable transactions on page ${page.page}. Check the original.`)
  }
  if (accountSuffixes.size > 1) throw Error('Multiple accounts. Choose a single-account statement.')
  if (accountSuffixes.size === 1) result.account = '•••• ' + [...accountSuffixes][0]
  result.currency = units.size === 1 ? [...units][0] : null
  result.period = periods.size === 1 ? [...periods][0] : null
  result.rows = candidates.map((c) => classifyLine(c, result.mapping, result.currency, result.period))
  result.sample = candidates[0]?.fields ?? []
  result.warnings = [...new Set(result.warnings)]
  return result
}

type BalanceCheck = {
  status: 'balanced' | 'mismatch' | 'unavailable'
  differenceCents: number | null
  creditsCents: number
  debitsCents: number
  issues: string[]
}

/** Run against the complete statement, including rows the user plans to skip. */
export function reconcile(doc: Extraction, rows: ExtractedRow[] = doc.rows): BalanceCheck {
  const issues: string[] = []
  const mismatches: number[] = []
  let creditsCents = 0,
    debitsCents = 0,
    unknown = 0,
    checks = 0
  const invalid = (cents: number) => !Number.isSafeInteger(cents)
  for (const row of rows) {
    if (!row.direction || row.amountCents === null || invalid(row.amountCents) || row.amountCents <= 0) {
      unknown++
      continue
    }
    if (row.direction === 'credit') creditsCents += row.amountCents
    else debitsCents += row.amountCents
  }
  if (unknown) issues.push('Correct ambiguous amounts and signs before comparing balances.')
  if ([creditsCents, debitsCents].some(invalid)) {
    return {
      status: 'unavailable',
      differenceCents: null,
      creditsCents: 0,
      debitsCents: 0,
      issues: ['Totals exceed the safe range. Choose a shorter statement.'],
    }
  }
  function compare(actual: number, expected: number, label: string) {
    checks++
    if (actual === expected && !invalid(actual)) return
    issues.push(label)
    mismatches.push(actual - expected)
  }
  const { openingCents, closingCents, printedCreditCents, printedDebitCents } = doc
  if (!unknown) {
    if (openingCents !== null && closingCents !== null)
      compare(
        openingCents + creditsCents - debitsCents,
        closingCents,
        'Opening and movements do not match the closing balance.',
      )
    if (printedCreditCents !== null)
      compare(creditsCents, printedCreditCents, 'Printed credit total differs.')
    if (printedDebitCents !== null) compare(debitsCents, printedDebitCents, 'Printed debit total differs.')
    const dates = rows.map((r) => r.date).filter(Boolean)
    const descending = dates.length > 1 && dates[0] > dates[dates.length - 1]
    let running = openingCents
    for (const row of descending ? [...rows].reverse() : rows) {
      if (running !== null) running += (row.direction === 'debit' ? -1 : 1) * (row.amountCents ?? 0)
      if (row.balanceCents !== null) {
        if (running !== null)
          compare(running, row.balanceCents, `Running balance differs on page ${row.page}, row ${row.line}.`)
        running = row.balanceCents
      }
    }
    if (running !== null && closingCents !== null && rows.some((r) => r.balanceCents !== null))
      compare(running, closingCents, 'Last running balance differs from the closing balance.')
  }
  const complete =
    (openingCents !== null && closingCents !== null) ||
    (printedCreditCents !== null && printedDebitCents !== null)
  if (!complete)
    issues.push('No complete opening and closing balances or printed totals. Review each transaction.')
  const status = mismatches.length
    ? 'mismatch'
    : checks && rows.length && complete
      ? 'balanced'
      : 'unavailable'
  return {
    status,
    differenceCents: mismatches[0] ?? (status === 'balanced' ? 0 : null),
    creditsCents,
    debitsCents,
    issues,
  }
}
