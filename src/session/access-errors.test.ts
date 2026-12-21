import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeAuthError, safeBoundaryMessage } from './access-errors'
import { clampStepDate2027, previousDay2027, weekDays2027 } from '../features/today/week'

test('describeAuthError maps known Firebase Auth error codes to clear guidance', () => {
  const cases: Array<[string, RegExp]> = [
    ['auth/popup-blocked', /blocked.*pop-up.*auth\/popup-blocked/i],
    ['auth/popup-closed-by-user', /closed.*auth\/popup-closed-by-user/i],
    ['auth/unauthorized-domain', /authorized domains.*auth\/unauthorized-domain/i],
    ['auth/network-request-failed', /network.*auth\/network-request-failed/i],
    ['auth/operation-not-allowed', /disabled.*auth\/operation-not-allowed/i],
    ['auth/web-storage-unsupported', /storage.*auth\/web-storage-unsupported/i],
  ]
  for (const [code, pattern] of cases) {
    assert.match(describeAuthError({ code }), pattern)
    assert.match(describeAuthError(new Error(`Firebase: Error (${code}).`)), pattern)
  }
})

test('describeAuthError handles missing Workspace access token and unknown errors', () => {
  assert.match(
    describeAuthError(new Error('Could not obtain Google Workspace access token.')),
    /Workspace access/i,
  )
  assert.match(describeAuthError({ code: 'auth/internal-error' }), /auth\/internal-error/)
  assert.match(describeAuthError(new Error('unexpected failure')), /pop-ups/i)
})

test('safeBoundaryMessage redacts emails and token-like values', () => {
  const redacted = safeBoundaryMessage(
    new Error('Failed for person@example.com with ya29.abcdefghijklmnopqrstuvwx'),
  )
  assert.ok(redacted)
  assert.doesNotMatch(redacted, /example\.com|ya29\./)
  assert.match(redacted, /\[redacted\]/)
  assert.equal(safeBoundaryMessage(null), null)
})

test('weekDays2027 clamps opening and closing partial weeks to valid 2027 dates', () => {
  assert.deepEqual(weekDays2027('2027-01-01'), ['2027-01-01', '2027-01-02', '2027-01-03'])
  assert.deepEqual(weekDays2027('2027-12-31'), [
    '2027-12-27',
    '2027-12-28',
    '2027-12-29',
    '2027-12-30',
    '2027-12-31',
  ])
  assert.equal(weekDays2027('2027-06-15').length, 7)
})

test('clampStepDate2027 and previousDay2027 never throw at 2027 boundaries', () => {
  assert.equal(clampStepDate2027(0, -7), '2027-01-01')
  assert.equal(clampStepDate2027(364, 7), '2027-12-31')
  assert.equal(clampStepDate2027(10, 7), '2027-01-18')
  assert.equal(previousDay2027('2027-01-01'), null)
  assert.equal(previousDay2027('2027-01-02'), '2027-01-01')
})
