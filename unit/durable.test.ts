import 'fake-indexeddb/auto'
import { strict as assert } from 'node:assert'
import { test, type TestContext } from 'node:test'
import { Dexie } from 'dexie'
import { openPlanner, databaseName, type WorkspaceKey } from '@/db/planner-db'
import { openDurable, openDurableKey, readSession, type DurableRepository } from '@/session/durable'
import { identity } from '@/session/model'
import { demoStart } from '@/session/repository'
import { replayGoal } from '@/contract/goal'
import { plannerDate } from '@/contract/calendar'
import { applyResult, resultForm, type ResultForm } from '@/features/goal/events'
import { draftTiming, saveEntry, toggleEntry, triage, undoCalendar } from '@/features/today/calendar'
import { saveBudget } from '@/features/budget/commands'
import { portions, summary, weekly } from '@/features/budget/selectors'
import { preparePilot, approve, post } from '@/features/copilot/proposals'
import { interpret } from '@/features/copilot/planning'
import type { Extraction, ExtractedRow } from '@/features/budget/statements/parser'
import { startReview, decide } from '@/features/budget/statements/review'
import { matchIndex } from '@/features/budget/statements/matches'
import {
  prepareReview,
  postStatement,
  reverseStatement,
  previewReversal,
} from '@/features/budget/statements/ledger'
import { exportBackup } from '@/features/recovery/portable'

const now = () => demoStart
const key = (mode: WorkspaceKey['mode'] = 'local'): WorkspaceKey => ({
  ownerId: identity(),
  mode,
  purpose: 'planner',
  deviceId: identity(),
})
const handles = new WeakMap<TestContext, DurableRepository[]>()
async function open(t: TestContext, k = key(), clock = now) {
  const repo = await openDurableKey(k, true, undefined, clock)
  if (!handles.has(t)) {
    const opened: DurableRepository[] = []
    handles.set(t, opened)
    t.after(async () => {
      for (const db of opened) db.close()
      for (const name of new Set(opened.map((r) => r.db.name))) await Dexie.delete(name)
    })
  }
  handles.get(t)!.push(repo)
  return repo
}
const goal = (repo: DurableRepository) => {
  const s = repo.getSnapshot()
  const result = replayGoal(s.data.goalResults, s.ownerId, s.today)
  return [result.mrrCents, result.activeClients]
}

test('A01 · random profile ids are stable and the 365 days, settings and one seed survive three cold starts', async (t) => {
  const profile = await openDurable()
  const id = profile.getSnapshot().ownerId
  assert.notEqual(id, 'local')
  assert.notEqual(id, profile.db.workspace.deviceId)
  profile.close()
  const again = await openDurable()
  assert.equal(again.getSnapshot().ownerId, id)
  await again.db.delete()
  await Dexie.delete('northstar27:installation')
  const days = Array.from({ length: 365 }, (_, n) => plannerDate(n))
  assert.equal(new Set(days).size, 365)
  const k = key()
  for (const [instant, phase] of [
    ['2026-12-19', 'preview'],
    ['2027-01-01', 'active'],
    ['2028-01-01', 'review'],
  ]) {
    const repo = await open(t, k, () => instant + 'T08:00:00.000Z')
    assert.equal(repo.getSnapshot().phase, phase)
    assert.equal(repo.db.tables.length, 48)
    assert.equal(await repo.db.seedReceipts.count(), 1)
    assert.equal(repo.getSnapshot().data.incomePlans.length, 36)
    assert.equal(summary(repo.getSnapshot()).cash, null)
    if (phase === 'preview') {
      await repo.commit((s) => {
        s.capacity = 5
      })
      await repo.savePreferences({ theme: 'light', haptics: true })
    }
    assert.equal(repo.getSnapshot().capacity, 5)
    assert.deepEqual(repo.preferences, { theme: 'light', haptics: true })
    assert.equal(await repo.db.outbox.count(), 0)
    repo.close()
  }
})
test('v1 · populated database upgrades in place and a rejected migration retains the v1 schema', async (t) => {
  const k = key()
  const v1 = await openPlanner(k, now)
  const id = k.ownerId + ':category:9'
  await v1.budgetCategories.update(id, { label: 'Family food' })
  v1.close()
  const v2 = await open(t, k)
  assert.equal(v2.db.verno, 2)
  assert.equal(v2.getSnapshot().data.budgetCategories.find((r) => r.id === id)?.label, 'Family food')
  const bad = key()
  const failed = await openPlanner(bad, now)
  await failed.seedReceipts.clear()
  failed.close()
  await assert.rejects(openDurableKey(bad), /receipt/)
  const old = new Dexie(databaseName(bad))
  await old.open()
  assert.equal(old.verno, 1)
  assert.equal(old.tables.length, 46)
  assert.equal(await old.table('monthlyTargets').count(), 12)
  await old.delete()
})
test('A03 · the 17:00 recurring pitch can move, complete and undo through a restart', async (t) => {
  const k = key()
  const repo = await open(t, k)
  await repo.commit((d) =>
    saveEntry(d, {
      kind: 'task',
      pillar: 'lais',
      title: 'Synthetic pitch',
      notes: '',
      heavy: false,
      timing: draftTiming('2027-05-04', 1020, 25),
      busy: true,
      action: 'pitch',
      commit: true,
      repeat: { weekdays: [2], until: '2027-05-25' },
    }),
  )
  const [first, ...later] = repo.getSnapshot().data.occurrences
  await repo.commit((d) => triage(d, first, 'today'))
  const moved = repo.getSnapshot().data.occurrences.find((o) => o.id === first.id)!
  assert.equal(moved.originalDate, '2027-05-04')
  assert.equal(moved.startDate, '2027-05-05')
  assert.equal(moved.timing.kind === 'timed' && moved.timing.startMinute, 1020)
  const completed = await repo.commit((d) =>
    toggleEntry(
      d,
      d.data.occurrences.find((o) => o.id === first.id)!,
    ),
  )
  repo.close()
  const fresh = await open(t, k)
  assert.equal(fresh.getSnapshot().data.occurrences.find((o) => o.id === first.id)?.status, 'completed')
  await fresh.commit((d) => undoCalendar(d, completed.opId))
  const rows = fresh.getSnapshot().data.occurrences
  assert.equal(rows.find((r) => r.id === first.id)?.status, 'open')
  for (const item of later)
    assert.deepEqual(
      rows.find((r) => r.id === item.id),
      item,
    )
  assert.deepEqual(goal(fresh), [0, 0])
})
test('A04 · committed paid increases only, neutral renewal, churn, replay and changed-digest rejection', async (t) => {
  const repo = await open(t)
  const add = (form: ResultForm) => repo.prepare((d) => applyResult(d, form), { kind: 'paid' })
  const active = (name: string, rate: string) =>
    add({ ...resultForm(repo.getSnapshot()), clientName: name, rate, signed: true, paid: true })
  const first = active('Synthetic A', '7500')
  assert.equal((await repo.commitPrepared(first)).feedback, 'paid')
  await repo.commitPrepared(active('Synthetic B', '2500'))
  assert.deepEqual(goal(repo), [1000000, 2])
  const id = repo.getSnapshot().data.agreements[0].id
  const renewal = add({ ...resultForm(repo.getSnapshot(), 'renew', id), sequence: '2' })
  assert.equal((await repo.commitPrepared(renewal)).feedback, 'neutral')
  assert.deepEqual(goal(repo), [1000000, 2])
  const churn = add({ ...resultForm(repo.getSnapshot(), 'churn', id), sequence: '3' })
  await repo.commitPrepared(churn)
  assert.equal((await repo.commitPrepared(first)).status, 'duplicate')
  assert.deepEqual(goal(repo), [250000, 1])
  assert.equal(await repo.db.commits.count(), 4)
  first.next.capacity = 9
  await assert.rejects(repo.commitPrepared(first), /digest/)
})
test('A05 · six May portions, June refund, no duplicate retry and no leakage after reopen', async (t) => {
  const k = key()
  const repo = await open(t, k)
  const cat = repo.getSnapshot().data.budgetCategories.find((r) => r.label === 'Groceries')!.id
  await repo.commit((d) => {
    const opening = summary(d, '2027-05').month
    saveBudget(d, 'budgetMonths', { ...opening, openingCashCents: 100000 }, opening.id)
    saveBudget(d, 'allocations', {
      categoryId: cat,
      amountCents: 310000,
      essentialCents: 310000,
      month: '2027-05',
      rollover: false,
      rolloverOverrides: {},
    })
    saveBudget(d, 'expenses', {
      date: '2027-05-05',
      categoryId: cat,
      merchant: 'Synthetic',
      note: null,
      billId: null,
      amountCents: 65000,
    })
  })
  const parts = portions(repo.getSnapshot(), cat, '2027-05')
  assert.equal(parts.length, 6)
  assert.equal(
    parts.reduce((a, b) => a + b.baseCents, 0),
    310000,
  )
  repo.tick('2027-06-06T12:00:00.000Z')
  const refund = repo.prepare((d) => {
    const opening = summary(d, '2027-06').month
    saveBudget(d, 'budgetMonths', { ...opening, openingCashCents: 35000 }, opening.id)
    saveBudget(d, 'refunds', { date: '2027-06-03', expenseId: d.data.expenses[0].id, amountCents: 20000 })
  })
  await repo.commitPrepared(refund)
  assert.equal((await repo.commitPrepared(refund)).status, 'duplicate')
  repo.close()
  const fresh = await open(t, k, () => refund.next.now)
  const s = fresh.getSnapshot()
  assert.equal(summary(s, '2027-05').cash, 35000)
  assert.equal(summary(s, '2027-06').cash, 55000)
  assert.equal(s.data.refunds.length, 1)
  assert.equal(portions(s, cat, '2027-05')[1].netSpentCents, 45000)
  assert.equal(weekly(s, '2027-06-03'), null)
})
test('A06 · stale and cancelled approvals leave no trace, cleartext proposal never reaches durable records', async (t) => {
  const repo = await open(t)
  const s = repo.getSnapshot()
  const offer = interpret(s, 'Log R650 Checkers groceries and move dentist to Thu 5pm')
  offer.changes[0].reason = 'UNREVIEWED_PROPOSAL_SECRET'
  const p = preparePilot(s, offer),
    a = approve(p, ['c0'], s)
  const c = repo.prepare((d) => post(d, p, a), { opId: p.operationId, expectedRevision: p.revision })
  const abort = new AbortController()
  const pending = repo.commitPrepared(c, { signal: abort.signal })
  abort.abort()
  await assert.rejects(pending)
  assert.equal(await repo.db.commits.count(), 0)
  await repo.commitPrepared(c, { undo: () => {} })
  const approval = (await repo.db.approvals.toArray())[0]
  assert.deepEqual(approval.selectedKeys, ['c0'])
  assert.match(approval.reviewedDigest, /^[0-9a-f]{64}$/)
  assert.equal(await repo.db.expenses.count(), 1)
  assert.equal(await repo.db.occurrences.count(), 0)
  for (const table of repo.db.tables)
    assert.doesNotMatch(JSON.stringify(await table.toArray()), /UNREVIEWED_PROPOSAL_SECRET/)
  assert.equal(await repo.db.undoFrames.count(), 1)
  const { json } = await exportBackup(repo.db)
  assert.doesNotMatch(json, /UNREVIEWED_PROPOSAL_SECRET|outbox|pendingTailId|deviceId/)
})
test('A07 · stale tab, forced quota failure and invalid records roll back all stores', async (t) => {
  const k = key('linked')
  const repo = await open(t, k)
  const other = await openDurableKey(k, false, undefined, now)
  handles.get(t)!.push(other)
  const stale = other.prepare((d) => {
    d.capacity = 4
  })
  const fail = () => {
    throw new DOMException('Synthetic quota', 'QuotaExceededError')
  }
  repo.db.outbox.hook('creating', fail)
  await assert.rejects(
    repo.commit((d) => {
      d.capacity = 1
    }),
    /quota/i,
  )
  repo.db.outbox.hook('creating').unsubscribe(fail)
  assert.equal((await readSession(repo.db, now())).capacity, null)
  assert.equal(await repo.db.commits.count(), 0)
  assert.equal(await repo.db.remoteHeads.count(), 0)
  assert.equal(await repo.db.outbox.count(), 0)
  await repo.commit((d) => {
    d.capacity = 2
  })
  await assert.rejects(other.commitPrepared(stale), /another tab/)
  await other.refresh()
  assert.equal(other.getSnapshot().capacity, 2)
  await assert.rejects(
    repo.commit((d) => {
      d.data.monthlyTargets[0].ownerId = 'elsewhere'
    }),
    /owner/,
  )
  assert.equal(await repo.db.outbox.count(), 1)
})

test('Statement approval persists selected facts only, rejects extra fields and reverses once after restart', async (t) => {
  const k = key('linked')
  const repo = await open(t, k)
  const s = repo.getSnapshot()
  const selected: ExtractedRow = {
    id: 'p1l2',
    page: 1,
    line: 2,
    date: '2027-05-03',
    amountCents: 65000,
    direction: 'debit',
    merchant: 'Checkers',
    currency: 'ZAR',
    reference: 'AAA123456',
    balanceCents: null,
    excerpt: 'OCR_NEVER_KEPT',
    ocr: false,
    warnings: [],
  }
  const x: Extraction = {
    fingerprint: 'a'.repeat(64),
    period: 'May 2027',
    pages: 1,
    account: '••••4242',
    ocrPages: [],
    rows: [
      selected,
      {
        ...selected,
        id: 'p1l3',
        line: 3,
        date: '2027-05-04',
        merchant: 'UNAPPROVED_BASKET',
        reference: 'AAA111111',
      },
    ],
    openingCents: 200000,
    closingCents: 70000,
    currency: 'ZAR',
    printedCreditCents: null,
    printedDebitCents: null,
    warnings: [],
    columns: [],
    sample: [],
    mapping: { date: -1, amount: -1, merchant: -1, debit: -1, credit: -1, reference: -1, balance: -1 },
  }
  const start = startReview(s, x)
  const b = decide(s, start, start.items[0], matchIndex(s, start)(start.items[0]))
  const approval = prepareReview(s, b)
  const command = repo.prepare((d) => postStatement(d, b, approval), {
    opId: approval.opId,
    expectedRevision: approval.revision,
  })
  assert.equal((await repo.commitPrepared(command)).feedback, 'neutral')
  assert.equal((await repo.commitPrepared(command)).status, 'duplicate')
  await assert.rejects(
    repo.commit((d) => {
      Object.assign(d.imports, { raw: 'OCR_NEVER_KEPT' })
    }),
    /history/,
  )
  assert.equal(await repo.db.commits.count(), 1)
  const never = /OCR_NEVER_KEPT|UNAPPROVED_BASKET|AAA111111/
  for (const table of repo.db.tables) assert.doesNotMatch(JSON.stringify(await table.toArray()), never)
  assert.doesNotMatch((await exportBackup(repo.db)).json, never)
  repo.close()
  const resumed = await open(t, k)
  assert.equal(resumed.getSnapshot().imports.receipts[0].unresolved, 1)
  assert.equal(resumed.getSnapshot().data.expenses.length, 1)
  assert.equal(previewReversal(resumed.getSnapshot(), approval.opId).cash[0].delta, 65000)
  await resumed.commit((d) => reverseStatement(d, approval.opId))
  await assert.rejects(resumed.commit((d) => reverseStatement(d, approval.opId)))
  assert.equal(await resumed.db.commits.count(), 2)
  assert.equal(await resumed.db.outbox.count(), 2)
  assert.deepEqual(goal(resumed), [0, 0])
})

test('A04 · a third correction after reopening follows the actual prior correction, independent of UUID order', async (t) => {
  const k = key()
  const first = await open(t, k)
  const form = {
    ...resultForm(first.getSnapshot()),
    clientName: 'Synthetic',
    rate: '7500',
    signed: true,
    paid: true,
  }
  await first.commit((d) => applyResult(d, form), { opId: 'initial-payment' })
  const id = first.getSnapshot().data.goalResults[0].id
  async function correct(repo: DurableRepository, opId: string, rate: string) {
    const next = {
      ...resultForm(repo.getSnapshot(), 'correct', id),
      rate,
      paid: true,
      signed: true,
      reason: 'Correct recorded amount',
    }
    const result = await repo.commit((d) => applyResult(d, next), { opId })
    assert.equal(result.feedback, 'neutral')
  }
  await correct(first, 'z-first', '6000')
  await correct(first, 'a-second', '5500')
  first.close()
  const resumed = await open(t, k)
  assert.deepEqual(goal(resumed), [550000, 1])
  await correct(resumed, 'm-third', '5000')
  assert.deepEqual(goal(resumed), [500000, 1])
  assert.equal(await resumed.db.goalResults.count(), 4)
})

test('A06 · unapproved fields and a shortened approval write set cannot reach storage or sync', async (t) => {
  const repo = await open(t, key('linked'))
  const form = {
    ...resultForm(repo.getSnapshot()),
    clientName: 'Synthetic A',
    rate: '7500',
    signed: true,
    paid: true,
  }
  await assert.rejects(
    repo.commit((d) => {
      applyResult(d, form)
      Object.assign(d.data.clients[0], { rawText: 'TRANSIENT_ONLY' })
    }),
    /fields/,
  )
  const s = repo.getSnapshot()
  const pilot = preparePilot(s, interpret(s, 'Log R650 Checkers groceries'))
  const chosen = approve(pilot, ['c0'], s)
  await assert.rejects(
    repo.commit(
      (d) => {
        post(d, pilot, chosen)
        d.data.approvals[0].changes = []
      },
      { opId: pilot.operationId },
    ),
    /approval/i,
  )
  assert.equal(await repo.db.commits.count(), 0)
  assert.equal(await repo.db.outbox.count(), 0)
  assert.equal(await repo.db.clients.count(), 0)
  assert.equal(await repo.db.approvals.count(), 0)
  assert.equal(await repo.db.expenses.count(), 0)
})
