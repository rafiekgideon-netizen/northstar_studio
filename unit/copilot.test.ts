import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSession, MemoryRepository, demoStart } from '../src/session/repository'
import { setProtection, dayEntries, fields } from '../src/features/today/calendar'
import { weekly, weeklyRows } from '../src/features/budget/selectors'
import {
  change,
  generate,
  openings,
  interpret,
  prompt,
  sample,
  target,
} from '../src/features/copilot/planning'
import {
  preparePilot,
  impacts,
  approve,
  post,
  undoPilot,
  parse,
  type Pending,
} from '../src/features/copilot/proposals'
import type { ProposalEnvelope } from '../src/types/planner'

const demo = () => createSession(demoStart, true)
function prepare(repo: MemoryRepository, p: Pending, keys: string[]) {
  const a = approve(p, keys, repo.getSnapshot())
  return repo.prepare((d) => post(d, p, a), { opId: p.operationId, expectedRevision: p.revision })
}

test('mixed local interpretation leaves the move unresolved and posts the independent expense only once', () => {
  const s = demo(),
    repo = new MemoryRepository(s)
  const p = preparePilot(s, interpret(s, sample))
  assert.deepEqual(p.unresolved, ['c1'])
  const move = p.proposal.changes[1].action
  assert.deepEqual(move, { kind: 'move', toDate: '2027-05-06', occurrenceId: 'choose', startMinute: 1020 })
  const rows = impacts(s, p, ['c0'])
  assert.equal(rows[0].impact?.before, 'Groceries R700 · Week R1 240')
  assert.equal(rows[0].impact?.after, 'Groceries R50 · Week R590')
  assert.match(rows[1].error, /Which occurrence/)
  assert.throws(() => prepare(repo, p, ['c0', 'c1']), /Unresolved/)
  assert.throws(() => prepare(repo, p, []))
  assert.equal(weekly(repo.getSnapshot())?.left, 124000)
  const command = prepare(repo, p, ['c0'])
  assert.equal(repo.apply(command).feedback, 'neutral')
  assert.equal(repo.apply(command).status, 'duplicate')
  assert.throws(() => prepare(repo, p, ['c0']))
  const after = repo.getSnapshot()
  assert.equal(weekly(after)?.left, 59000)
  assert.equal(weeklyRows(after).find((r) => r.category.label === 'Groceries')?.left, 5000)
  assert.deepEqual(after.data.occurrences, s.data.occurrences)
  assert.deepEqual(after.data.goalResults, s.data.goalResults)
  assert.deepEqual(after.data.approvals[0].selectedKeys, ['c0'])
  assert.throws(() => prepare(repo, preparePilot(after, interpret(after, sample)), ['c0']), /duplicate/i)
  repo.apply(repo.prepare((d) => undoPilot(d, p.operationId)))
  assert.equal(weekly(repo.getSnapshot())?.left, 124000)
})

test('resolved expense and move commit together, keep identity, and undo together', () => {
  const s = demo(),
    repo = new MemoryRepository(s)
  const p = preparePilot(s, interpret(s, 'Log R650 Checkers groceries and move dental to Thu 5pm'))
  const a = p.proposal.changes[1].action
  assert(a.kind === 'move')
  const row = impacts(s, p, ['c0', 'c1'])[1]
  assert.match(row.impact?.before ?? '', /Wednesday.*25 min/)
  assert.match(row.impact?.after ?? '', /Thursday.*17:00 SAST · 25 min/)
  repo.apply(prepare(repo, p, ['c0', 'c1']))
  const current = () => repo.getSnapshot().data.occurrences.find((o) => o.id === a.occurrenceId)
  assert.equal(current()?.startDate, '2027-05-06')
  assert.equal(weekly(repo.getSnapshot())?.left, 59000)
  repo.apply(repo.prepare((d) => undoPilot(d, p.operationId)))
  assert.equal(current()?.startDate, s.date)
  assert.equal(weekly(repo.getSnapshot())?.left, 124000)
})

test('tampered digest, owner, dependency, mismatched operation and stale data all leave the full group untouched', () => {
  const s = demo(),
    repo = new MemoryRepository(s)
  const plan = interpret(s, 'Log R650 Checkers groceries and add audit tomorrow 5pm')
  plan.changes[1].dependsOn = ['c0']
  const p = preparePilot(s, plan),
    a = approve(p, ['c0', 'c1'], s)
  assert.throws(() => prepare(repo, p, ['c1']), /Unresolved/)
  assert.throws(
    () => repo.prepare((d) => post(d, p, { ...a, selectedKeys: ['c0'] }), { opId: p.operationId }),
    /Changed/,
  )
  assert.throws(
    () => repo.prepare((d) => post(d, p, { ...a, ownerId: 'other' }), { opId: p.operationId }),
    /Foreign/,
  )
  assert.throws(() => repo.prepare((d) => post(d, p, a)), /Context/)
  const original = repo.getSnapshot()
  const modified = structuredClone(p)
  modified.proposal.changes[0].reason = 'Changed'
  assert.throws(() => repo.prepare((d) => post(d, modified, a), { opId: p.operationId }), /Changed/)
  const stale = prepare(repo, p, ['c0', 'c1'])
  repo.apply(
    repo.prepare((d) => {
      d.capacity = 0
    }),
  )
  assert.throws(() => repo.apply(stale), /Stale/)
  assert.throws(() => prepare(repo, p, ['c0', 'c1']), /Context/)
  assert.deepEqual(repo.getSnapshot().data, original.data)
})

test('redacted bridge excludes sensitive fields and validates schema, dates, count, UTF-8 bytes and dependencies', () => {
  const s = demo()
  target(s).priority = 'DO_NOT_COPY'
  s.data.entries[0].notes = 'SECRET'
  const text = prompt(s)
  assert.doesNotMatch(
    text,
    /DO_NOT_COPY|SECRET|Station forecourt|Checkers|R1 240|dental|sample:|sample-entry/i,
  )
  const reply = JSON.parse(text).reply as ProposalEnvelope
  assert.deepEqual(parse(JSON.stringify(reply)), reply)
  const one = reply.changes[0]
  const changes = Array.from({ length: 100 }, (_, i) => ({ ...one, key: 'item' + i }))
  assert.equal(parse(JSON.stringify({ version: 1, changes })).changes.length, 100)
  for (const bad of [
    { ...reply, approved: true },
    { version: 1, changes: [] },
    { version: 1, changes: changes.concat(one) },
    { ...reply, changes: [{ ...one, dependsOn: ['later'] }] },
    { ...reply, changes: [one, one] },
    { ...reply, changes: [{ ...one, approvalChecks: [] }] },
    { ...reply, changes: [{ ...one, action: { ...one.action, signed: true } }] },
  ]) {
    assert.throws(() => parse(JSON.stringify(bad)))
  }
  assert.throws(() => parse(JSON.stringify(reply).replaceAll('2027-05-05', '2027-02-30')))
  assert.throws(() => parse('€'.repeat(23000)), /64 KiB/)
})

test('monthly plans respect all work, protected dates, unknown vs zero capacity, and a selective replay', () => {
  const s = demo()
  setProtection(s, '2027-05-10', ['unavailable'], false)
  const slot = openings(s)[0]
  assert.equal(slot.date, s.date)
  assert.equal(slot.minute, 1105)
  const plan = generate(s)
  const first = plan.changes[0]
  assert(first.action.kind === 'entry' && first.action.timing.kind === 'timed')
  const title = first.action.title
  assert.equal(first.action.timing.startMinute, 1105)
  assert(!JSON.stringify(plan).includes('2027-05-10'))
  assert.throws(() => generate({ ...s, capacity: 0 }), /zero/)
  const repo = new MemoryRepository(s)
  for (const [time, issue] of [
    ['today 5pm', /Overlaps/],
    ['2027-05-10 5pm', /protected/],
    ['tomorrow 12pm', /GP Tyres/],
    ['2027-12-17 5pm', /protected/],
  ] as const) {
    const blocked = preparePilot(s, interpret(s, 'Add audit ' + time))
    assert.match(impacts(s, blocked, [])[0].error, issue)
    assert.throws(() => prepare(repo, blocked, ['c0']))
  }
  const p = preparePilot(s, plan)
  const op = prepare(repo, p, [first.key])
  assert.equal(repo.apply(op).feedback, 'neutral')
  assert.equal(repo.apply(op).status, 'duplicate')
  const after = repo.getSnapshot()
  assert.equal(after.data.occurrences.length, s.data.occurrences.length + 1)
  assert.equal(dayEntries(after).filter((o) => fields(after, o).title === title).length, 1)
  assert.deepEqual(after.data.goalResults, s.data.goalResults)
  assert.throws(() => prepare(repo, preparePilot(after, plan, 'paste'), [first.key]), /Overlaps/)
})

test('result proposals cannot bypass signed payment, plan transfer previews show both allocations and bills', () => {
  const s = demo(),
    repo = new MemoryRepository(s)
  const p = preparePilot(
    s,
    {
      version: 1,
      changes: [
        change('result', 'Proof needed', {
          kind: 'result',
          date: s.date,
          clientId: 'x',
          agreementId: 'y',
          rateCents: 500000,
        }),
      ],
    },
    'paste',
  )
  assert.match(impacts(s, p, [])[0].error, /first payment/)
  assert.throws(() => prepare(repo, p, ['result']))
  const alloc = preparePilot(s, interpret(s, 'Reallocate R100 from Fuel to Groceries'))
  const { impact } = impacts(s, alloc, ['c0'])[0]
  assert.match(impact?.before ?? '', /Groceries R3 100.*\nFuel R2 480.*\nBills outstanding R1 300/)
  assert.match(impact?.after ?? '', /Groceries R3 200.*\nFuel R2 380.*\nBills outstanding R1 300/)
  repo.apply(prepare(repo, alloc, ['c0']))
  assert.deepEqual(repo.getSnapshot().data.expenses, s.data.expenses)
  repo.apply(repo.prepare((d) => undoPilot(d, alloc.operationId)))
  assert.equal(weekly(repo.getSnapshot())?.left, 124000)
})

test('brief and review drafts are independent, reversible and never overwrite confirmed work', () => {
  const s = demo(),
    repo = new MemoryRepository(s)
  const p = preparePilot(s, {
    version: 1,
    changes: [
      generate(s, 'Launch', 'Follow up').changes[0],
      change('weekly', 'Wins', {
        kind: 'review',
        summary: 'Protected family time',
        period: 'week',
        startDate: '2027-05-03',
      }),
    ],
  })
  repo.apply(prepare(repo, p, ['brief', 'weekly']))
  assert.equal(target(repo.getSnapshot()).theme, 'Launch')
  assert.equal(repo.getSnapshot().data.reviews[0].approved, null)
  assert.equal(repo.getSnapshot().data.reviews[0].draft?.wins, 'Protected family time')
  assert.throws(() => prepare(repo, preparePilot(repo.getSnapshot(), p.proposal), ['weekly']), /exists/)
  repo.apply(repo.prepare((d) => undoPilot(d, p.operationId)))
  assert.equal(repo.getSnapshot().data.reviews[0].draft, null)
  assert.equal(target(repo.getSnapshot()).theme, target(s).theme)
})

test('South African grouped rand values and date words are interpreted without guessing a partial amount', () => {
  const s = demo()
  const a = interpret(s, 'Log R1 240,95 Checkers groceries').changes[0].action
  assert(a.kind === 'expense')
  assert.equal(a.amountCents, 124095)
  assert.equal(a.merchant, 'Checkers')
  assert.throws(() => interpret(s, 'Log R1 20 Checkers groceries'))
  assert.throws(() => interpret(s, 'Move pitch to Thunder 5pm'))
})
