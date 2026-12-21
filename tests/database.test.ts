import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { Ajv } from 'ajv'
import { Dexie } from 'dexie'
import {
  openPlanner,
  makeRow,
  ownerCheck,
  schemaV1,
  contentSchema,
  databaseName,
  type PlannerDatabase,
  type WorkspaceKey,
} from '../src/db/planner-db.js'
import { assertGoalLinks, replayGoal } from '../src/contract/goal.js'
import { availableCash, expenseCandidates } from '../src/contract/budget.js'
import { expandEntry, completeOccurrence, occurrenceSnapshot } from '../src/contract/calendar.js'
import { approvedSubset, parseProposal } from '../src/contract/review.js'
import type {
  AgreementEvent,
  ApprovedCommand,
  CommitOutcome,
  Entry,
  Expense,
  Occurrence,
  ProposalEnvelope,
  ReviewDraft,
  SyncBatch,
  StoreName,
  OutboxRecord,
} from '../src/types/planner.js'

const now = '2027-05-05T15:15:00.000Z'
const day = '2027-05-05'
const ajv = new Ajv({ strict: true, allowUnionTypes: true })
const matches = ajv.compile<ProposalEnvelope>(JSON.parse(readFileSync('schemas/proposal-v1.json', 'utf8')))
const batchMatches = ajv.compile<SyncBatch>(JSON.parse(readFileSync('schemas/batch-v1.json', 'utf8')))
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const key = (ownerId: string): WorkspaceKey => ({
  purpose: 'diagnostics',
  ownerId,
  mode: 'linked',
  deviceId: 'device-test',
})
async function isolated(owner: string, run: (db: PlannerDatabase) => Promise<void>) {
  const db = await openPlanner(key(owner), () => now)
  try {
    await run(db)
  } finally {
    await db.delete()
    assert.equal(await Dexie.exists(databaseName(key(owner))), false)
  }
}
test('A01 · schema, unique seed, deliberate edits and tombstones survive open, staging is empty', async () => {
  await isolated('seed', async (db) => {
    assert.deepEqual(db.tables.map((t) => t.name).sort(), Object.keys(schemaV1).sort())
    for (const k of Object.keys(schemaV1) as StoreName[]) {
      const table = db.store(k)
      assert.equal(table.schema.primKey.name, 'id')
      assert.equal(table.name, db[k].name)
      assert.equal(table.db, db[k].db)
      assert.ok(table.schema.indexes.some((i) => i.name === 'ownerId'))
      const actual = table.schema.indexes.map((i) => (i.unique ? '&' : '') + i.name).sort()
      assert.deepEqual(actual, schemaV1[k].split(',').slice(1).sort())
    }
    assert.ok(!('outbox' in contentSchema))
    const [jan, feb] = await db.monthlyTargets.orderBy('[ownerId+month]').toArray()
    assert.ok(jan && feb)
    await db.monthlyTargets.update(jan.id, { priority: 'Kept', revision: 2 })
    await db.monthlyTargets.update(feb.id, { deletedAt: now, revision: 2 })
    db.close()
    await db.open()
    assert.equal((await db.monthlyTargets.get(jan.id))?.priority, 'Kept')
    assert.equal((await db.monthlyTargets.get(feb.id))?.deletedAt, now)
    assert.equal(await db.monthlyTargets.count(), 12)
    assert.equal(await db.seedReceipts.count(), 1)
    assert.equal(await db.entries.count(), 0)
    assert.equal(await db.budgetCategories.count(), 13)
    await assert.rejects(db.monthlyTargets.add({ ...jan, id: 'duplicate' }), { name: 'ConstraintError' })
    await assert.rejects(openPlanner({ ...key('seed'), deviceId: 'wrong' }), /identity/)
    const stage = await openPlanner({ ...key('seed'), purpose: 'staging' }, () => now)
    try {
      assert.equal(await stage.monthlyTargets.count(), 0)
      await assert.rejects(stage.assertReady('seed'), /locked/)
    } finally {
      await stage.delete()
    }
  })
})

test('A07 · workspace and mutation checks reject foreign reads, inserts and reassignment', async () => {
  await isolated('ownerA', async (db) => {
    await assert.rejects(db.readOwned('ownerB', 'settings', 'ownerA'), /owner mismatch/)
    await assert.rejects(
      db.clients.add({ ...makeRow('ownerB', 'other', now, 'test'), displayName: 'Other' }),
      /owner mismatch/,
    )
    await assert.rejects(db.settings.update('ownerA', { ownerId: 'ownerB' }), /change workspace owner/)
    assert.equal((await db.settings.get('ownerA'))?.ownerId, 'ownerA')
    assert.equal(await db.clients.count(), 0)
    assert.notEqual(databaseName(key('ownerA')), databaseName({ ...key('ownerA'), mode: 'local' }))
  })
})

// A synthetic transaction witness for a single new event. No worker or network.
async function paidFixture(
  db: PlannerDatabase,
  actor: string,
  event: AgreementEvent,
  fail = false,
): Promise<CommitOutcome> {
  const op = event.lastOpId,
    requestDigest = digest(event)
  return db.transaction(
    'rw',
    [db.workspaces, db.commits, db.clients, db.agreements, db.goalResults, db.outbox],
    async (): Promise<CommitOutcome> => {
      const state = await db.assertReady(actor)
      ownerCheck(event.ownerId, actor)
      const prior = await db.commits.get(op)
      if (prior) {
        if (prior.requestDigest !== requestDigest) throw Error('Operation payload changed')
        return { status: 'unchanged', reason: 'duplicate' }
      }
      assertGoalLinks(
        event,
        await db.clients.get(event.clientId),
        await db.agreements.get(event.agreementId),
        actor,
      )
      const rows = await db.goalResults.where('ownerId').equals(actor).toArray()
      const before = replayGoal(rows, actor, day)
      if (event.date > day) throw Error('Future actual')
      replayGoal([...rows, event], actor, '2027-12-31')
      const after = replayGoal([...rows, event], actor, day)
      const stamp = makeRow(actor, op, now, op)
      await db.goalResults.add(event)
      await db.commits.add({
        ...stamp,
        source: 'manual',
        reversesId: null,
        requestDigest,
        changes: [{ store: 'goalResults', id: event.id }],
      })
      if (state.syncEnabled) {
        const out: OutboxRecord = {
          ...stamp,
          sequence: state.nextSequence,
          dependencies: [],
          batch: {
            protocol: 1,
            ownerId: actor,
            deviceId: state.deviceId,
            opId: op,
            requiredMediaIds: [],
            changes: [
              { intent: 'put', store: 'goalResults', row: event, base: { kind: 'known', serverRevision: 0 } },
            ],
          },
          state: 'pending',
          attempts: 0,
          nextAttemptAt: now,
          leaseEpoch: null,
          lastFailure: null,
          acknowledgedAt: null,
        }
        assert.ok(batchMatches(out.batch), ajv.errorsText(batchMatches.errors))
        await db.outbox.add(out)
        await db.workspaces.update(actor, { nextSequence: state.nextSequence + 1 })
      }
      if (fail) throw Error('Forced transaction abort')
      return {
        status: 'committed',
        opId: op,
        feedback: after.mrrCents > before.mrrCents ? 'paidIncrease' : 'none',
      }
    },
  )
}
test('A03/A04/A07 · abort all stores, race two submissions, reopen and retry without extra cash or win', async () => {
  await isolated('ledger', async (db) => {
    const actor = 'ledger',
      stamp = (id: string) => makeRow(actor, id, now, 'setup')
    await db.workspaces.update(actor, { syncEnabled: true })
    await db.clients.add({ ...stamp('client'), displayName: 'Synthetic client' })
    await db.agreements.add({ ...stamp('terms'), clientId: 'client', reference: 'test-001' })
    const event: AgreementEvent = {
      ...makeRow(actor, 'event', now, 'op-1'),
      deletedAt: null,
      kind: 'activate',
      clientId: 'client',
      agreementId: 'terms',
      date: day,
      sequence: 1,
      rateCents: 750000,
      signedOn: day,
      firstPaidOn: day,
      signedConfirmed: true,
      paymentConfirmed: true,
      auditOccurrenceId: null,
    }
    await assert.rejects(paidFixture(db, actor, event, true), /Forced/)
    assert.deepEqual(
      await Promise.all([db.goalResults.count(), db.commits.count(), db.outbox.count()]),
      [0, 0, 0],
    )
    assert.equal((await db.workspaces.get(actor))?.nextSequence, 1)
    const cash = async () =>
      availableCash(
        55000,
        await db.incomeReceipts.toArray(),
        await db.expenses.toArray(),
        await db.refunds.toArray(),
        await db.reserveTransfers.toArray(),
      )
    assert.equal(await cash(), 55000)
    const raced = await Promise.all([paidFixture(db, actor, event), paidFixture(db, actor, event)])
    assert.equal(raced.filter((r) => r.status === 'committed' && r.feedback === 'paidIncrease').length, 1)
    assert.equal(raced.filter((r) => r.status === 'unchanged').length, 1)
    const result = async () => replayGoal(await db.goalResults.toArray(), actor, day)
    assert.equal((await result()).mrrCents, 750000)
    assert.equal(await cash(), 55000)
    await assert.rejects(paidFixture(db, actor, { ...event, rateCents: 990000 }), /payload changed/)
    await assert.rejects(
      paidFixture(db, actor, { ...event, id: 'different', lastOpId: 'op-2', sequence: 2 }),
      /duplicate activation/,
    )
    await db.workspaces.update(actor, { access: 'signedOut' })
    db.close()
    await db.open()
    await assert.rejects(paidFixture(db, actor, event), /locked/)
    await assert.rejects(paidFixture(db, 'foreign', event), /owner mismatch/)
    await db.workspaces.update(actor, { access: 'ready' })
    assert.deepEqual(await paidFixture(db, actor, event), { status: 'unchanged', reason: 'duplicate' })
    const queue = await db.outbox.where('[ownerId+state+sequence]').equals([actor, 'pending', 1]).toArray()
    assert.equal(queue[0]?.batch.opId, 'op-1')
    assert.equal(await db.outbox.count(), 1)
    assert.equal(await db.goalResults.count(), 1)
    const entry: Entry = {
      ...stamp('entry'),
      title: 'Check sample',
      notes: '',
      kind: 'task',
      action: 'audit',
      busy: true,
      pillar: 'lais',
      heavy: false,
      timing: { kind: 'allDay', startDate: day, endDate: day },
      repeat: null,
    }
    const slot: Occurrence = {
      ...stamp('slot'),
      ...expandEntry(entry)[0]!,
      status: 'open',
      completedAt: null,
      mergedIntoId: null,
    }
    await db.entries.add(entry)
    await db.occurrences.add(slot)
    const balance = await result()
    // Isolate a completion on this local copy after sync has been explicitly paused.
    await db.workspaces.update(actor, { syncEnabled: false })
    await db.transaction('rw', [db.occurrences, db.entryHistory, db.commits, db.workspaces], async () => {
      await db.assertReady(actor)
      const finished = { ...completeOccurrence(slot, entry, now), revision: 2, lastOpId: 'check' }
      await db.occurrences.put(finished)
      await db.entryHistory.add({
        ...makeRow(actor, 'history', now, 'check'),
        entryId: entry.id,
        occurrenceId: slot.id,
        occurrenceRevision: 2,
        kind: 'complete',
        scope: 'one',
        triage: null,
        effectiveAt: now,
        reversesHistoryId: null,
        reason: null,
        before: occurrenceSnapshot(slot),
        after: occurrenceSnapshot(finished),
      })
      await db.commits.add({
        ...makeRow(actor, 'check', now, 'check'),
        source: 'manual',
        changes: [
          { store: 'occurrences', id: slot.id },
          { store: 'entryHistory', id: 'history' },
        ],
        reversesId: null,
        requestDigest: digest(slot),
      })
    })
    assert.equal((await db.occurrences.get('slot'))?.status, 'completed')
    assert.deepEqual(await result(), balance)
    assert.equal(await cash(), 55000)
  })
})

test('A06 · one review gate for local, paste and direct. Reject, commit expense only, block duplicates and stale reads', async () => {
  await isolated('review', async (db) => {
    const owner = 'review',
      categoryId = 'review:category:9'
    const data: ProposalEnvelope = {
      version: 1,
      changes: [
        {
          key: 'buy',
          dependsOn: [],
          reason: 'Receipt',
          action: { kind: 'expense', date: day, amountCents: 65000, categoryId, merchant: 'Test shop' },
        },
        {
          key: 'shift',
          dependsOn: [],
          reason: 'Change time',
          action: { kind: 'move', occurrenceId: 'pitch', toDate: '2027-05-06', startMinute: 1020 },
        },
      ],
    }
    const entry: Entry = {
      ...makeRow(owner, 'entry', now, 'seed'),
      kind: 'task',
      title: 'Synthetic pitch',
      action: 'pitch',
      pillar: 'lais',
      busy: true,
      heavy: false,
      notes: '',
      timing: { kind: 'timed', startDate: day, endDate: day, startMinute: 1020, endMinute: 1045 },
      repeat: null,
    }
    await db.entries.add(entry)
    await db.occurrences.add({
      ...makeRow(owner, 'pitch', now, 'seed'),
      ...expandEntry(entry)[0]!,
      status: 'open',
      completedAt: null,
      mergedIntoId: null,
    })
    const draft: ReviewDraft = {
      ownerId: owner,
      source: 'paste',
      referenceDate: day,
      unresolved: [],
      proposal: parseProposal(JSON.stringify(data), matches),
      readSet: [
        {
          key: 'buy',
          records: [{ ref: { store: 'budgetCategories', id: categoryId }, expectedRevision: 1 }],
        },
        { key: 'shift', records: [{ ref: { store: 'occurrences', id: 'pitch' }, expectedRevision: 1 }] },
      ],
    }
    const sign = (keys: string[], op: string): ApprovedCommand => ({
      ownerId: owner,
      operationId: op,
      selectedKeys: keys,
      approvedAt: now,
      reviewedDigest: digest([draft, keys]),
      approvalChecks: [],
    })
    const run = async (approval: ApprovedCommand) => {
      const selected = approvedSubset(draft, approval, digest([draft, approval.selectedKeys]), day)
      if (!selected.length) return
      await db.transaction(
        'rw',
        [db.workspaces, db.budgetCategories, db.approvals, db.expenses, db.commits, db.occurrences],
        async () => {
          await db.assertReady(approval.ownerId)
          const op = approval.operationId,
            stamp = makeRow(owner, op, now, op)
          for (const item of selected) {
            const reads = draft.readSet.find((x) => x.key === item.key)!.records
            for (const read of reads) {
              const current = await db.store(read.ref.store).get(read.ref.id)
              if (
                !current ||
                current.ownerId !== owner ||
                current.deletedAt ||
                current.revision !== read.expectedRevision
              )
                throw Error('Stale record')
            }
            // This fixture exercises one approved expense in a two-change suggestion.
            const a = item.action
            assert.equal(a.kind, 'expense')
            const e: Expense = {
              ...stamp,
              id: op + '-expense',
              date: a.date,
              amountCents: a.amountCents,
              categoryId: a.categoryId,
              merchant: a.merchant,
              billId: null,
              note: null,
            }
            if (expenseCandidates(e, await db.expenses.toArray()).length)
              throw Error('Review duplicate expense')
            await db.expenses.add(e)
          }
          const changes = [{ store: 'expenses' as const, id: op + '-expense' }]
          await db.approvals.add({
            ...stamp,
            source: draft.source,
            approvedAt: now,
            reviewedDigest: approval.reviewedDigest,
            selectedKeys: approval.selectedKeys,
            changes,
          })
          await db.commits.add({
            ...stamp,
            source: 'review',
            changes,
            reversesId: null,
            requestDigest: approval.reviewedDigest,
          })
        },
      )
    }
    const counts = () => Promise.all(db.tables.map((t) => t.count()))
    const initial = await counts()
    for (const source of ['local', 'paste', 'direct'] as const) {
      draft.source = source
      await run(sign([], 'cancel'))
      assert.deepEqual(await counts(), initial)
    }
    for (const invalid of [
      '{',
      '{"version":1,"changes":[]}',
      JSON.stringify(data).replace('expense', 'delete'),
      JSON.stringify(data).replace('2027-05-05', '2027-02-29'),
      JSON.stringify(data).replace('65000', '12.5'),
      JSON.stringify({ ...data, sql: 'forbidden' }),
    ])
      assert.throws(() => parseProposal(invalid, matches))
    assert.deepEqual(await counts(), initial)
    await run(sign(['buy'], 'post'))
    assert.equal((await db.expenses.toArray())[0]?.amountCents, 65000)
    assert.equal((await db.occurrences.get('pitch'))?.startDate, day)
    assert.equal(await db.outbox.count(), 0)
    await assert.rejects(run(sign(['buy'], 'retry')), /duplicate expense/)
    await db.budgetCategories.update(categoryId, { revision: 2 })
    await assert.rejects(run(sign(['buy'], 'stale')), /Stale/)
    assert.equal(await db.expenses.count(), 1)
    assert.equal(await db.approvals.count(), 1)
  })
})
test('A10 · clean up a cancelled disposable check and reopen without abandoned data', async () => {
  await assert.rejects(
    isolated('cancel', async (db) => {
      await db.clients.add({ ...makeRow('cancel', 'fake', now, 'setup'), displayName: 'Test only' })
      throw Error('Simulation cancelled')
    }),
    /Simulation cancelled/,
  )
  await isolated('cancel', async (db) => {
    assert.equal(await db.clients.count(), 0)
  })
})
