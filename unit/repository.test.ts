import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Dexie } from 'dexie'
import { openPlanner, makeRow } from '../src/db/planner-db'
import { MemoryRepository, createSession, demoStart, type Prepared } from '../src/session/repository'
import { goalRack, replayGoal } from '../src/contract/goal'
import { weekly } from '../src/features/today/weekly'
import { row } from '../src/session/model'
import type { Session } from '../src/session/model'
import type { DateKey } from '../src/types/planner'

function agreement(s: Session) {
  const c = { ...row(s, 'studio'), displayName: 'Synthetic studio' }
  const a = { ...row(s, 'a1'), reference: 'AG-101', clientId: c.id }
  const fact = {
    ...row(s, 'p1'),
    deletedAt: null,
    clientId: c.id,
    agreementId: a.id,
    date: s.today,
    sequence: 1,
    kind: 'activate' as const,
    rateCents: 750000,
    signedOn: s.today,
    firstPaidOn: s.today,
    signedConfirmed: true as const,
    paymentConfirmed: true as const,
    auditOccurrenceId: null,
  }
  s.data.agreements.push(a)
  s.data.clients.push(c)
  s.data.goalResults.push(fact)
}
test('Memory and Dexie v1 agree on atomic paid commit, duplicate, stale rejection and forced rollback', async () => {
  const repo = new MemoryRepository(createSession(demoStart))
  const actor = repo.getSnapshot().ownerId
  const db = await openPlanner(
    { ownerId: actor, deviceId: 'node', purpose: 'diagnostics', mode: 'local' },
    () => demoStart,
  )
  const seen: number[] = []
  const unsubscribe = repo.subscribe(() => seen.push(repo.getSnapshot().revision))
  const applyDb = (op: Prepared, fail = false) =>
    db.transaction('rw', [db.workspaces, db.commits, db.clients, db.agreements, db.goalResults], async () => {
      await db.assertReady(actor)
      const prior = await db.commits.get(op.opId)
      if (prior) {
        assert.equal(prior.requestDigest, op.digest)
        return 'duplicate'
      }
      if ((await db.commits.count()) !== op.expectedRevision) throw Error('Stale')
      const { clients, agreements, goalResults } = op.next.data
      await db.clients.bulkPut(clients)
      await db.agreements.bulkPut(agreements)
      await db.goalResults.bulkPut(goalResults)
      await db.commits.add({
        ...makeRow(actor, op.opId, demoStart, op.opId),
        source: 'manual',
        reversesId: null,
        requestDigest: op.digest,
        changes: [{ store: 'goalResults', id: goalResults[0].id }],
      })
      if (fail) throw Error('Forced rollback')
      return 'committed'
    })
  const same = async () => {
    const snapshot = repo.getSnapshot()
    assert.deepEqual(
      replayGoal(await db.goalResults.toArray(), actor, snapshot.today),
      replayGoal(snapshot.data.goalResults, actor, snapshot.today),
    )
    assert.deepEqual(await db.clients.toArray(), snapshot.data.clients)
    assert.deepEqual(await db.agreements.toArray(), snapshot.data.agreements)
    assert.equal(await db.commits.count(), snapshot.revision)
  }
  try {
    const command = repo.prepare(agreement, { opId: 'add1', kind: 'paid' })
    const stale = repo.prepare(agreement, { opId: 'another' })
    await assert.rejects(applyDb(command, true), /Forced rollback/)
    assert.throws(
      () =>
        repo.prepare((s) => {
          agreement(s)
          throw Error('Forced rollback')
        }),
      /Forced rollback/,
    )
    await same()
    const paid = repo.apply(command)
    assert.equal(paid.feedback, 'paid')
    assert.equal(paid.newCents, 750000)
    assert.equal(await applyDb(command), paid.status)
    await same()
    const again = repo.apply(command)
    assert.equal(again.status, await applyDb(command))
    assert.equal(again.feedback, 'neutral')
    assert.throws(() => repo.apply(stale), /Stale/)
    await assert.rejects(applyDb(stale), /Stale/)
    await same()
    assert.deepEqual(seen, [1])
    assert.equal(await db.outbox.count(), 0)
  } finally {
    unsubscribe()
    await db.delete()
    assert.equal(await Dexie.exists(db.name), false)
  }
})
test('Snapshot, operation identity, owner, digest, duplicate and reference guards', () => {
  const r = new MemoryRepository(createSession(demoStart))
  const orig = r.getSnapshot()
  assert.throws(() => {
    orig.capacity = 1
  })
  assert.throws(() => r.apply(r.prepare(agreement, { opId: '' })), /Invalid operation/)
  const tamper = r.prepare(agreement)
  tamper.next.data.clients[0].displayName = 'Edited after validation'
  assert.throws(() => r.apply(tamper), /digest/)
  assert.throws(
    () =>
      r.apply(
        r.prepare((s) => {
          agreement(s)
          s.data.agreements[0].ownerId = 'elsewhere'
        }),
      ),
    /owner/,
  )
  assert.throws(() =>
    r.apply(
      r.prepare((s) => {
        agreement(s)
        s.data.clients = []
      }),
    ),
  )
  assert.throws(
    () =>
      r.apply(
        r.prepare((s) => {
          agreement(s)
          agreement(s)
        }),
      ),
    /Duplicate/,
  )
  assert.equal(r.getSnapshot(), orig)
  r.apply(r.prepare(agreement, { opId: 'add' }))
  assert.throws(
    () =>
      r.apply(
        r.prepare(
          (s) => {
            s.capacity = 1
          },
          { opId: 'add' },
        ),
      ),
    /different inputs/,
  )
})
test('SAST cutovers, independent selections, check overdrive and exact sample envelope selector', () => {
  const r = new MemoryRepository(createSession('2026-12-31T21:59:59.000Z'))
  assert.equal(r.getSnapshot().phase, 'preview')
  r.tick('2026-12-31T22:00:00.000Z')
  assert.equal(r.getSnapshot().phase, 'active')
  assert.equal(weekly(r.getSnapshot()), null)
  r.tick('2027-12-31T22:00:00.000Z')
  assert.equal(r.getSnapshot().phase, 'review')
  assert.equal(r.getSnapshot().date, '2027-12-31')
  assert.throws(() => r.selectDate('2028-01-01' as DateKey))
  assert.deepEqual(weekly(createSession(demoStart, true)), {
    start: '2027-05-03',
    end: '2027-05-09',
    planned: 200000,
    spent: 76000,
    left: 124000,
  })
  assert.deepEqual(
    goalRack({ asOf: '2027-12-31', activeClients: 9, mrrCents: 5200000, activeAgreementIds: [] }),
    { revenueBays: 10, clientMarkers: 9, overdriveCents: 200000, mrrMet: true, clientsMet: false },
  )
})
