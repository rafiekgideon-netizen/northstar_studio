import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSession, demoStart, MemoryRepository } from '@/session/repository'
import { interpret } from '@/features/copilot/planning'
import { approve, fresh, impacts, post, preparePilot } from '@/features/copilot/proposals'
import { summary, weekly } from '@/features/budget/selectors'
import { draftTiming, saveEntry } from '@/features/today/calendar'

// The sample has several matches for “dental audit”. The exact title binds the
// same Wednesday occurrence the browser cases choose from the candidate list.
function review(selected = ['c0', 'c1']) {
  const repo = new MemoryRepository(createSession(demoStart, true))
  const before = repo.getSnapshot()
  const command = 'Log R650 Checkers groceries and move Audit a dental practice to Thu 5pm'
  const p = preparePilot(before, interpret(before, command))
  assert.deepEqual(p.unresolved, [])
  const consent = approve(p, selected, before)
  const prepared = repo.prepare((d) => post(d, p, consent), {
    opId: p.operationId,
    expectedRevision: p.revision,
  })
  return { repo, before, p, prepared }
}

test('NODE-08 · replay the exact expense-only operation once without posting or rescheduling twice', () => {
  const { repo, before, p, prepared } = review(['c0'])
  assert.equal(summary(before).cash, null)
  assert.equal(summary(before).unpaid, 130000)
  assert.equal(weekly(before)?.planned, 200000)
  assert.equal(weekly(before)?.spent, 76000)
  const receipt = repo.apply(prepared)
  assert.equal(receipt.status, 'committed')
  assert.equal(receipt.opId, p.operationId)
  const once = repo.getSnapshot()
  assert.equal(repo.apply(prepared).status, 'duplicate')
  assert.equal(repo.getSnapshot(), once)
  assert.equal(weekly(once)?.left, 59000)
  assert.equal(once.data.expenses.length, before.data.expenses.length + 1)
  assert.equal(once.data.approvals.length, 1)
  assert.deepEqual(once.data.occurrences, before.data.occurrences)
  assert.deepEqual(once.data.goalResults, before.data.goalResults)
})

test('NODE-11 · a new GP Tyres collision blocks both changes until a fresh subset review', () => {
  const { repo, before, p, prepared } = review()
  repo.apply(repo.prepare((d) => {
    saveEntry(d, {
      title: 'GP Tyres handover', kind: 'appointment', pillar: 'dayJob', action: null,
      busy: true, heavy: false, notes: '', timing: draftTiming('2027-05-06', 1020, 25),
    })
  }))
  const changed = repo.getSnapshot()
  assert.equal(fresh(changed, p), false)
  assert.throws(() => repo.apply(prepared), /Stale revision/)
  assert.equal(repo.getSnapshot(), changed)
  assert.deepEqual(changed.data.expenses, before.data.expenses)
  assert.match(impacts(changed, p, ['c0', 'c1'])[1].error, /Overlaps.*GP Tyres handover/)
  const retry = preparePilot(changed, p.proposal)
  assert.notEqual(retry.operationId, p.operationId)
  const both = approve(retry, ['c0', 'c1'], changed)
  const options = { opId: retry.operationId, expectedRevision: retry.revision }
  assert.throws(() => repo.prepare((d) => post(d, retry, both), options), /Overlaps/)
  assert.equal(repo.getSnapshot(), changed)
  const expense = approve(retry, ['c0'], changed)
  repo.apply(repo.prepare((d) => post(d, retry, expense), options))
  assert.equal(weekly(repo.getSnapshot())?.left, 59000)
  assert.deepEqual(repo.getSnapshot().data.occurrences, changed.data.occurrences)
})

for (const reason of ['owner', 'digest', 'revision']) {
  test('NODE-14 · independent ' + reason + ' mismatch rejects the entire group', () => {
    const { repo, p, prepared } = review()
    const current = reason === 'owner' ? new MemoryRepository(createSession(demoStart)) : repo
    if (reason === 'revision') current.apply(current.prepare((d) => { d.capacity = 2 }))
    const snapshot = current.getSnapshot()
    if (reason === 'digest') {
      const altered = approve(p, ['c0', 'c1'], snapshot)
      altered.reviewedDigest += '-changed'
      assert.throws(
        () => current.prepare((d) => post(d, p, altered), { opId: p.operationId }),
        /Changed since review/,
      )
    } else {
      assert.equal(fresh(snapshot, p), false)
      assert.throws(() => current.apply(prepared), reason === 'owner' ? /Wrong owner/ : /Stale revision/)
    }
    assert.equal(current.getSnapshot(), snapshot)
    assert.equal(snapshot.data.approvals.length, 0)
    if (reason === 'owner') assert.equal(snapshot.data.expenses.length, 0)
  })
}
