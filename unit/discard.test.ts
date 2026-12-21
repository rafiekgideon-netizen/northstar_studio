import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSession, demoStart, MemoryRepository } from '@/session/repository'
import { interpret } from '@/features/copilot/planning'
import { approve, post, preparePilot } from '@/features/copilot/proposals'
import { weekly } from '@/features/budget/selectors'

test('G01 · an already captured approval loses authority on discard, independent of the sheet', () => {
  const repo = new MemoryRepository(createSession(demoStart, true))
  const before = repo.getSnapshot()
  function review() {
    const controller = new AbortController()
    const p = preparePilot(before, interpret(before, 'Log R650 Checkers groceries and move dental clinic pitch to Thu 5pm'))
    const approval = approve(p, ['c0'], before)
    const apply = () => repo.prepare((draft) => post(draft, p, approval, controller.signal), {
      opId: p.operationId, expectedRevision: p.revision,
    })
    return { controller, apply }
  }
  const retired = review()
  retired.controller.abort()
  const current = review()
  for (let i = 0; i < 24; i++) assert.throws(retired.apply, /review was closed/)
  assert.equal(repo.getSnapshot(), before)
  assert.equal(before.data.approvals.length, 0)
  assert.equal(weekly(before)?.left, 124000)
  const next = current.apply()
  assert.equal(repo.apply(next).status, 'committed')
  assert.equal(repo.apply(next).status, 'duplicate')
  const after = repo.getSnapshot()
  assert.equal(after.data.approvals.length, 1)
  assert.equal(weekly(after)?.left, 59000)
  assert.deepEqual(after.data.occurrences, before.data.occurrences)
})
