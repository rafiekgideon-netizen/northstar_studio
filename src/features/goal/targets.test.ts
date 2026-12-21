import test from 'node:test'
import assert from 'node:assert/strict'
import { createSession } from '../../session/repository'
import { targetForMonth } from './targets'

test('targetForMonth returns exact match inside 2027', () => {
  const s = createSession('2027-06-15T10:00:00.000Z')
  assert.equal(targetForMonth(s.data.monthlyTargets, '2027-06-15').month, '2027-06')
  assert.equal(targetForMonth(s.data.monthlyTargets, '2027-01').month, '2027-01')
  assert.equal(targetForMonth(s.data.monthlyTargets, '2027-12-31').month, '2027-12')
})

test('targetForMonth clamps pre-2027 dates such as 2026-12-21 to 2027-01', () => {
  const s = createSession('2026-12-21T10:00:00.000Z')
  assert.equal(targetForMonth(s.data.monthlyTargets, s.today).month, '2027-01')
  assert.equal(targetForMonth(s.data.monthlyTargets, '2026-12').month, '2027-01')
})

test('targetForMonth clamps post-2027 dates to 2027-12', () => {
  const s = createSession('2028-02-10T10:00:00.000Z')
  assert.equal(targetForMonth(s.data.monthlyTargets, s.today).month, '2027-12')
  assert.equal(targetForMonth(s.data.monthlyTargets, '2029-05').month, '2027-12')
})

test('targetForMonth throws when no targets exist', () => {
  assert.throws(() => targetForMonth([], '2026-12-21'), /At least one monthly target/)
})
