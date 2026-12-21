import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSession, demoStart } from '../src/session/repository'
import { answer, canAnswer } from '../src/features/copilot/answers'
import { draftTiming, saveEntry, setProtection } from '../src/features/today/calendar'
import { target } from '../src/features/copilot/planning'

const sample = () => createSession(demoStart, true)
const call = 'Can a 20-minute call fit after the last task?'

test('the call suggestion checks the agency brief against the full day and never books a slot', () => {
  const s = sample()
  const before = structuredClone(s)
  assert.ok(canAnswer(call))
  const suggestion = answer(s, call)
  assert.equal(suggestion?.cue, 'SUGGEST')
  assert.match(suggestion!.text, /LAIS.*18:25 to 18:45.*15 minutes.*dinner at 19:00/)
  assert.deepEqual(s, before)
  assert.equal(answer(s, 'Can a 36-minute call fit after the last task?')?.cue, 'READY')
  assert.equal(answer(s, 'Can a call fit before dinner?')?.cue, 'CLARIFY')
  assert.equal(answer(s, 'Can a 20-minute call fit tomorrow?')?.cue, 'CLARIFY')
  assert.equal(answer(s, 'Can a 20-minute call fit at 17:00?')?.cue, 'READY')
  assert.equal(answer(s, 'Can a call of 1 hour and 20 minutes fit?')?.cue, 'CLARIFY')
  assert.equal(answer({ ...s, now: '2027-05-05T16:26:00.000Z' }, call)?.cue, 'READY')

  saveEntry(s, {
    title: 'Extra shift',
    notes: '',
    pillar: 'dayJob',
    action: null,
    kind: 'appointment',
    busy: true,
    heavy: false,
    timing: draftTiming(s.date, 1115, 10),
  })
  assert.equal(answer(s, call)?.cue, 'READY')
  assert.match(answer(s, 'Can a 10 min call fit before dinner?')!.text, /18:25 to 18:35.*0 minutes/)
})

test('availability honours owner protection, all-day blocks, overnight commitments and empty sessions', () => {
  const s = sample()
  setProtection(s, s.date, ['unavailable'], false)
  assert.match(answer(s, call)!.text, /protected/)
  assert.equal(answer(createSession(demoStart), call)?.cue, 'READY')
  for (const timing of [
    { kind: 'allDay', startDate: s.date, endDate: s.date } as const,
    draftTiming('2027-05-04', 1380, 1200),
  ]) {
    const day = sample()
    saveEntry(day, {
      timing,
      approved: true,
      title: 'Out of office',
      notes: '',
      pillar: 'dayJob',
      action: null,
      kind: 'boundary',
      busy: true,
      heavy: false,
    })
    assert.equal(answer(day, call)?.cue, 'READY')
  }
})

test('paid gaps track the current monthly and year-end plans independently of effort', () => {
  const s = sample()
  const before = structuredClone(s)
  const q = 'I finished an audit. What is left to reach the targets?'
  assert.equal(answer(s, q)?.cue, 'READY')
  assert.match(answer(s, q)!.text, /May.*R7 500 and 1 client\..*Annual.*R37 500 and 7 clients.*R12 500/)
  assert.deepEqual(s, before)
  target(s, '2027-12').mrrCents += 250000
  target(s).clients = 5
  assert.match(answer(s, q)!.text, /R7 500 and 2 clients.*R40 000 and 7 clients/)
  assert.match(answer(createSession('2026-12-04T16:00:00.000Z'), q)!.text, /preview/)
})

test('privacy, paid results and uncertain posting questions cannot act or infer an existing receipt', () => {
  const s = sample(),
    before = structuredClone(s)
  const privacy = answer(s, 'Do you remember my statement from last week? Are you a live AI?')
  assert.equal(privacy?.cue, 'READY')
  assert.match(privacy!.text, /Local.*tab.*Reloading.*live AI.*Copy \/ Paste/)
  const result = answer(s, 'Count the revenue immediately and send a message to the client.')
  assert.equal(result?.action, 'result')
  assert.equal(result?.cue, 'READY')
  assert.match(result!.text, /signed and paid.*can’t send/)
  const uncertain = answer(s, 'Did the expense post?')
  assert.equal(uncertain?.cue, 'ERROR')
  assert.equal(uncertain?.action, 'ledger')
  assert.match(uncertain!.text, /can’t confirm.*ledger.*before trying again/)
  assert.deepEqual(s, before)
})

test('read-only intents leave local commands, approvals and financial recall alone', () => {
  const s = sample()
  for (const q of [
    'Log R650 Checkers groceries and move dental clinic pitch to Thu 5pm',
    'Add call to reach targets tomorrow 5pm',
    'What about last month?',
    'Can I spend another R800?',
    'How much did we spend at Checkers this month?',
    'How much did we spend at Call Fit last month?',
    'What is left after insurance?',
    'Which salary arrived?',
    'Log MRR',
    'yes',
  ]) {
    assert.equal(canAnswer(q), false, q)
    assert.equal(answer(s, q), null, q)
  }
})
