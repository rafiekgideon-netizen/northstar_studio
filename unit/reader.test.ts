import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import {
  parseMoney,
  parseBooked,
  maskEvidence,
  parsePages,
  reconcile,
  remap,
  type ReadPage,
} from '../src/features/budget/statements/parser'
import { renderScale, limits } from '../src/features/budget/statements/extraction'
import { readStatement, validateDocument } from '../src/features/budget/statements/reader'

function page(lines: string[][], number = 1): ReadPage {
  return {
    page: number,
    ocr: false,
    words: lines
      .flatMap((values, y) =>
        values.flatMap((text, x) =>
          text
            ? [
                {
                  x: x * 130,
                  y: y * 28,
                  width: text.length * 6,
                  height: 12,
                  text,
                },
              ]
            : [],
        ),
      )
      .reverse(),
  }
}
const title = ['Statement', 'May 2027', 'Account 999900004242', 'ZAR']
const header = ['Date', 'Description', 'Debit', 'Credit', 'Balance']
const start = ['', 'Opening balance', '', '', '10 000.00']
const end = ['', 'Closing balance', '', '', '27 230.00']
const transfers = [
  ['2027-05-02', 'Salary', '', 'R18 200,00', '28 200,00'],
  ['2027-05-03', 'Checkers', '650.00', '', '27 550.00'],
  ['2027-05-04', 'Fuel', '320.00', '', '27 230.00'],
]
const base = [title, header, start, ...transfers, end]
const sample = (lines: string[][] = base) => parsePages([page(lines)], 'fingerprint')

test('ZAR grouping, debit/credit signs, parentheses and integer cent limits', () => {
  for (const value of [
    '-R 18 200,03',
    'R18,200.03 DR',
    '(18.200,03)',
    '18 200.03-',
    'DR 18 200,03',
    'ZAR −18 200,03',
  ])
    assert.deepEqual(parseMoney(value), { cents: 1820003, direction: 'debit' }, value)
  for (const value of ['+R0.01', '0,01 Cr', 'CR R 0.01'])
    assert.deepEqual(parseMoney(value), { cents: 1, direction: 'credit' })
  for (const malformed of [
    '1,2',
    '12,34,56',
    '12.3.00',
    '(1250.00) CR',
    '9999999999999999.00',
    '1234,5678',
    '-',
    '0.0',
    '-7.00 CR',
  ])
    assert.equal(parseMoney(malformed), null, malformed)
  assert.deepEqual(parseMoney('0'), { cents: 0, direction: null })
})

test('strict dates never invent a year, ambiguous order or leap day', () => {
  assert.equal(parseBooked('2026/12/30', null), '2026-12-30')
  assert.equal(parseBooked('04 May', 'May 2027'), '2027-05-04')
  assert.equal(parseBooked('04 May', null), '')
  assert.equal(parseBooked('04/05/2027', null), '')
  assert.equal(parseBooked('04/05/2027', 'May 2027'), '2027-05-04')
  assert.equal(parseBooked('04/05/2027', 'Apr 2027'), '')
  assert.equal(parseBooked('29 Feb 2027', null), '')
  assert.equal(parseBooked('29 February 2028', null), '2028-02-29')
})

test('date, balance and signed movement are distinct while the source stays masked', () => {
  const result = sample()
  assert.deepEqual(
    result.rows.map((r) => [r.date, r.merchant, r.amountCents, r.direction, r.balanceCents]),
    [
      ['2027-05-02', 'Salary', 1820000, 'credit', 2820000],
      ['2027-05-03', 'Checkers', 65000, 'debit', 2755000],
      ['2027-05-04', 'Fuel', 32000, 'debit', 2723000],
    ],
  )
  assert.equal(result.period, 'May 2027')
  assert.equal(result.account, '•••• 4242')
  assert.equal(JSON.stringify(result).includes('99990000'), false)
  assert.equal(maskEvidence('A/c 9999 0000 4242  ·  2027-05-01'), 'A/c ••••4242 · 2027-05-01')
  assert.deepEqual(reconcile(result), {
    status: 'balanced',
    differenceCents: 0,
    creditsCents: 1820000,
    debitsCents: 97000,
    issues: [],
  })
})

test('check every line, running balance and total before selecting any rows', () => {
  const result = sample()
  assert.equal(reconcile({ ...result, openingCents: 1000001 }).differenceCents, 1)
  assert.equal(reconcile({ ...result, closingCents: 2722999 }).differenceCents, 1)
  assert.equal(reconcile({ ...result, printedDebitCents: 97001 }).differenceCents, -1)
  assert.equal(
    reconcile(
      result,
      result.rows.filter((r) => r.merchant !== 'Checkers'),
    ).status,
    'mismatch',
  )
  assert.equal(
    reconcile(
      result,
      result.rows.map((r, i) => (i === 1 ? { ...r, balanceCents: 2755001 } : r)),
    ).status,
    'mismatch',
  )
  assert.equal(reconcile({ ...result, openingCents: null, closingCents: null }).status, 'unavailable')
  assert.equal(
    reconcile({
      ...result,
      openingCents: null,
      closingCents: null,
      printedDebitCents: 97000,
      printedCreditCents: 1820000,
    }).status,
    'balanced',
  )
  assert.equal(
    reconcile(
      result,
      result.rows.map((r) => ({ ...r, direction: null })),
    ).status,
    'unavailable',
  )
})

test('repeated pages do not discard two identical purchases within a page', () => {
  const one = [title, header, ['2027-05-01', 'Bakery', '24.00'], ['2027-05-01', 'Bakery', '24.00']]
  const run = parsePages([page(one), page(one, 2)], 'digest')
  assert.equal(run.rows.length, 2)
  assert.notEqual(run.rows[0].id, run.rows[1].id)
  assert.match(run.warnings.join(' '), /Page 2 repeats/)
})

test('manual mappings reparse the captured cells without changing original estimates', () => {
  const un = sample([title, ['When', 'Where', 'Took', 'Added', 'After'], start, ...transfers, end])
  assert.match(un.warnings.join(' '), /Unfamiliar/)
  assert.ok(un.rows.every((r) => !r.direction && !r.date))
  const map = { date: 0, merchant: 1, amount: -1, debit: 2, credit: 3, balance: 4, reference: -1 }
  assert.deepEqual(remap(un, map).rows, sample().rows)
  assert.throws(() => remap(un, { ...map, credit: 2 }))
  assert.throws(() => remap(un, { ...map, amount: 9 }))
  assert.throws(() => remap(un, { ...map, merchant: -1 }))
})

test('no sign, owner or currency assumptions from a merchant or balance', () => {
  const result = sample([
    ['Date', 'Narration', 'Amount', 'Balance'],
    ['2027-05-02', 'Salary', '18200.00', '28200.00'],
  ])
  assert.equal(result.rows[0].currency, null)
  assert.equal(result.rows[0].direction, null)
  assert.equal(result.rows[0].amountCents, 1820000)
  assert.ok(result.rows[0].warnings.length >= 2)
  const bad = sample([title, header, ['2027-05-02', '', '230 CR', '12.00', '200.00']])
  assert.equal(bad.rows[0].direction, null)
  assert.equal(bad.rows[0].merchant, '')
})

test('reject unsupported types, false signatures, empty and oversized input before PDF.js', async () => {
  await validateDocument(new File(['%PDF-1.7\n'], 'demo.pdf', { type: 'application/pdf' }))
  await assert.rejects(
    validateDocument(new File(['%PDF-1.7'], 'demo.txt', { type: 'text/plain' })),
    /Choose a PDF/,
  )
  await assert.rejects(validateDocument(new File(['no'], 'demo.pdf')), /signature/)
  await assert.rejects(validateDocument(new File([], 'demo.pdf')), /12 MiB/)
  await assert.rejects(validateDocument(new File([new Uint8Array(limits.bytes + 1)], 'demo.pdf')), /12 MiB/)
})

test('rendering budgets enforce pixel area, long-edge bound and a two-minute timeout', () => {
  for (const [w, h] of [
    [480, 620],
    [1800, 2400],
    [5900, 6100],
    [12200, 900],
  ]) {
    const scale = renderScale(w, h)
    assert.ok(Math.floor(w * scale) * Math.floor(h * scale) <= limits.pixels)
    assert.ok(Math.max(w, h) * scale <= 4096)
  }
  assert.throws(() => renderScale(0, 99))
  assert.throws(() => renderScale(18000, 10))
  assert.equal(limits.timeoutMs, 120000)
  assert.equal(limits.pages, 24)
  assert.equal(limits.bytes, 12 * 1024 * 1024)
  assert.equal(typeof readStatement, 'function')
})

test('a hanging local read is interrupted by a virtual deadline or an abort', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
  let deadline = 0
  const timer = {
    setTimeout(fn: () => void, ms: number) {
      deadline = ms
      queueMicrotask(fn)
      return 1
    },
    clearTimeout() {},
  }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: timer })
  try {
    const input = new File(['%PDF-1.7'], 'short.pdf')
    const c = new AbortController()
    await assert.rejects(readStatement(input, { signal: c.signal, onProgress: () => {} }), /Two-minute/)
    assert.equal(deadline, 120000)
    c.abort()
    await assert.rejects(readStatement(input, { signal: c.signal, onProgress: () => {} }), {
      name: 'AbortError',
    })
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('R-labelled columns, same-page headings, and narration wrapping before the amount', () => {
  const names = ['Date', 'Description', 'Debit (R)', 'Credit (R)', 'Balance (R)']
  const input = [
    names,
    ['2027-05-03', 'Closing Party'],
    ['', 'Groceries', '25.03'],
    names,
    ['2027-05-03', 'Corner store', '45.90'],
  ]
  const data = sample(input)
  assert.deepEqual(
    data.rows.map((r) => [r.merchant, r.direction, r.amountCents, r.currency]),
    [
      ['Closing Party Groceries', 'debit', 2503, 'ZAR'],
      ['Corner store', 'debit', 4590, 'ZAR'],
    ],
  )
})
