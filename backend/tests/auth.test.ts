import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { serve } from '../server/api'
import { Problem } from '../server/core'
import { runtimePool, privateStorage } from '../server/storage'
import { harness, synthetic, A, B, origin } from './helpers'

test('Generic liveness discloses no configuration, owner or database status', async () => {
  const r = await harness().get('ready')
  assert.equal(r.status, 200)
  assert.match(r.headers.get('Cache-Control')!, /no-store/)
  assert.deepEqual(await r.json(), { ok: true })
})
test('An upstream site login or spoofed header never substitutes for a verified session', async () => {
  const { get, services } = harness()
  let calls = 0
  const database = () => {
    calls++
    throw Error('should not reach database')
  }
  for (const status of [401, 403, 429, 503]) {
    const session = async () => {
      throw new Problem(status, 'unavailable')
    }
    const response = await get('account', { ...services, session, database })
    assert.equal(response.status, status)
    assert.equal(response.headers.get('Vercel-CDN-Cache-Control'), 'no-store')
  }
  for (const patch of [
    { owner: '' },
    { space: 'preview' },
    { sessionId: '' },
    { origin: 'https://other.invalid' },
  ]) {
    const session = async () => ({ ...synthetic(), ...patch })
    assert.equal((await get('account', { ...services, session, database })).status, 403)
  }
  assert.equal(calls, 0)
  const response = await get('account', {
    ...services,
    session: async () => {
      throw Error('secret')
    },
  })
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: 'unavailable' })
})
test('Origin, fetch metadata, custom header, content type, method and body limits', async () => {
  const { post, services } = harness()
  const attempts: Record<string, string>[] = [
    { Origin: 'https://other.example' },
    { Origin: 'null' },
    { Origin: '' },
    { 'Sec-Fetch-Site': 'cross-site' },
    { 'Sec-Fetch-Site': 'same-site' },
    { 'x-northstar': '' },
  ]
  for (const headers of attempts) assert.equal((await post({}, A, headers)).status, 403)
  assert.equal((await serve(new Request(origin + '/api/planner?action=account'), services)).status, 403)
  assert.equal((await post({}, A, { 'Content-Type': 'text/plain' })).status, 415)
  assert.equal(
    (await serve(new Request(origin + '/api/planner', { method: 'DELETE' }), services)).status,
    405,
  )
  assert.equal((await post({ action: 'push', batch: 'a'.repeat(3 * 1024 * 1024) })).status, 413)
  assert.equal((await post({ action: 'pull', owner: A, after: null })).status, 422)
  assert.equal((await post({ action: 'push', batch: { ownerId: B } })).status, 403)
})
test('Pool refuses missing project scope, privileged role, alternate server, plaintext or TLS URL overrides', () => {
  const db = 'postgresql://ns27_app.abcdefghijklmnopqrst:dummy@aws-0-region.pooler.supabase.com:6543/postgres'
  for (const bad of [
    db.replace('ns27_app.', 'postgres.'),
    db.replace('.abcdefghijklmnopqrst', ''),
    db.replace('.supabase.com', '.supabase.com.invalid'),
    db + '?sslmode=disable',
    db.replace('6543', '5432'),
    db.replace('/postgres', '/other'),
  ])
    assert.throws(() => runtimePool(bad), Problem)
})
test('Private Storage scopes, rejects traversal, oversized bodies, revoked access and unsafe paths', async (t) => {
  let hits = 0
  const session = synthetic()
  const store = privateStorage(session)
  const file = 'a'.repeat(64) + '/0'
  const errors = [401, 403, 429, 404, 200]
  t.mock.method(globalThis, 'fetch', async () => {
    const status = errors[hits++]
    return new Response(status === 200 ? new Uint8Array(524289) : null, { status })
  })
  await assert.rejects(store.get('../x'), Problem)
  await assert.rejects(store.set(file, new ArrayBuffer(524289)), Problem)
  assert.throws(() => privateStorage({ ...session, url: 'https://third.invalid' }), Problem)
  assert.equal(hits, 0)
  for (const status of [401, 403, 429]) await assert.rejects(store.get(file), { status })
  assert.equal(await store.get(file), null)
  await assert.rejects(store.get(file), { status: 503 })
  assert.equal(hits, 5)
})
