import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Dexie } from 'dexie'
import { databaseName, type WorkspaceKey } from '@/db/planner-db'
import { openDurableKey } from '@/session/durable'
import { createSession, demoStart } from '@/session/repository'
import { identity } from '@/session/model'
import { answer } from '@/features/copilot/answers'
import { approve, post, preparePilot, undoPilot } from '@/features/copilot/proposals'
import { interpret } from '@/features/copilot/planning'
import { saveBudget } from '@/features/budget/commands'
import { weekly, weeklyRows } from '@/features/budget/selectors'
import { draftTiming, saveEntry } from '@/features/today/calendar'

test('NODE local recall distinguishes a disposable sample from saved records', () => {
  const q = 'Do you remember my statement from last week? Are you a live AI?'
  const personal = answer(createSession(demoStart), q)
  assert.equal(personal?.cue, 'READY')
  assert.match(personal!.text, /this device.*conversation and filters.*keeps saved records.*live AI/)
  assert.match(answer(createSession(demoStart, true), q)!.text, /this tab.*clears the session/)
})

test('A06 · 24 interrupted linked approvals leave no charges, receipts, undo or sync intents', async t => {
  const key: WorkspaceKey = { ownerId: identity(), mode: 'linked', purpose: 'planner', deviceId: identity() }
  const repo = await openDurableKey(key, true, undefined, () => demoStart)
  t.after(async () => {
    repo.close()
    await Dexie.delete(databaseName(key))
  })
  // Recreate just the fictional variable envelopes and spending via normal writers.
  await repo.commit(d => {
    const categoryId = (n: number) => d.ownerId + ':category:' + n
    for (const [n, amountCents] of [[9, 310000], [10, 248000], [11, 186000], [12, 124000]]) {
      saveBudget(d, 'allocations', {
        month: '2027-05', categoryId: categoryId(n), amountCents,
        essentialCents: n === 9 ? amountCents : n === 10 ? 200000 : 0,
        rollover: n === 10, rolloverOverrides: {},
      })
    }
    for (const [n, date, amountCents] of [
      [10, '2027-05-01', 12000], [10, '2027-05-03', 32000],
      [11, '2027-05-04', 26000], [12, '2027-05-05', 18000],
    ] as const) {
      saveBudget(d, 'expenses', {
        categoryId: categoryId(n), date, amountCents, merchant: 'Example ' + date, note: null, billId: null,
      })
    }
    saveEntry(d, {
      title: 'Audit a dental practice', notes: '', pillar: 'lais', action: 'pitch', kind: 'task',
      busy: true, heavy: false, timing: draftTiming('2027-05-05', 1020, 25),
    })
  })
  const before = repo.getSnapshot()
  assert.equal(weekly(before)?.left, 124000)
  const db = repo.db
  const counts = async () => Promise.all(
    [db.expenses, db.approvals, db.commits, db.undoFrames, db.outbox].map(table => table.count()),
  )
  const prior = await counts()
  function prepare() {
    const p = preparePilot(before, interpret(before, 'Log R650 Checkers groceries and move dental clinic pitch to Thu 5pm'))
    const a = approve(p, ['c0'], before)
    const controller = new AbortController()
    const options = {
      signal: controller.signal, opId: p.operationId, expectedRevision: p.revision,
      undo: (d: typeof before) => undoPilot(d, p.operationId),
    }
    const command = repo.prepare(d => post(d, p, a, controller.signal), options)
    return { controller, apply: () => repo.commitPrepared(command, options) }
  }
  for (let i = 0; i < 24; i++) {
    const candidate = prepare()
    const cancel = () => candidate.controller.abort()
    // Rotate between pre-dispatch, in-flight digest and late write after the receipt.
    if (i % 3 === 0) cancel()
    if (i % 3 === 2) db.outbox.hook('creating', cancel)
    try {
      const saving = candidate.apply()
      if (i % 3 === 1) cancel()
      await assert.rejects(saving)
      assert.equal(candidate.controller.signal.aborted, true)
    } finally {
      if (i % 3 === 2) db.outbox.hook('creating').unsubscribe(cancel)
    }
    assert.equal(repo.getSnapshot(), before)
    assert.deepEqual(await counts(), prior)
  }
  const deliberate = prepare()
  assert.equal((await deliberate.apply()).status, 'committed')
  assert.equal((await deliberate.apply()).status, 'duplicate')
  assert.deepEqual(await counts(), prior.map(n => n + 1))
  const after = repo.getSnapshot()
  assert.equal(weekly(after)?.left, 59000)
  assert.equal(weeklyRows(after).find(r => r.category.label === 'Groceries')?.left, 5000)
  assert.deepEqual(after.data.occurrences, before.data.occurrences)
  assert.deepEqual(after.data.approvals[0].selectedKeys, ['c0'])
})
