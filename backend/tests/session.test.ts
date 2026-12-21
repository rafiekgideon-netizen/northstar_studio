import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { localPostgres } from './local-postgres'
import { A, B, space } from './helpers'
import { runtimePool } from '../server/storage'
import { POST as authenticate } from '../../app/api/auth/route'
import { GET as planner } from '../../app/api/planner/route'

const origin = 'http://127.0.0.1:3200'
const url = 'http://127.0.0.1:54321'
const email = 'owner@example.invalid'
const key = 'sb_publishable_synthetic_only'
const login = { action: 'login', email, password: 'synthetic-only' }
const x = { 'X-Northstar': '1' }
const send = (body: object, cookie = '', site = origin) =>
  authenticate(
    new Request(origin + '/api/auth', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { ...x, 'Content-Type': 'application/json', Cookie: cookie, Origin: site },
    }),
  )
const profile = (cookie: string) =>
  planner(new Request(origin + '/api/planner?action=account', { headers: { ...x, Cookie: cookie } }))
function pair(owner: string, issuer: string = url) {
  const claims = {
    iss: issuer + '/auth/v1',
    aud: 'authenticated',
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
    sub: owner,
    session_id: owner,
  }
  return {
    access_token: 'test.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.synthetic',
    refresh_token: 'test-only-refresh',
  }
}
test('Auth route, real isolated DB owner check, mocked Auth REST, rotation, rejection and revocation', async (t) => {
  const pg = await localPostgres()
  t.after(async () => {
    try {
      await runtimePool(pg.connectionString).end()
    } finally {
      await pg.close()
    }
  })
  await pg.migrate('20261220000100_owner_log')
  await pg.migrate('20261220000200_private_media')
  const settings = {
    NORTHSTAR_ENV: 'local',
    NORTHSTAR_DB_POOL_URL: pg.connectionString,
    NORTHSTAR_ORIGIN: origin,
    NORTHSTAR_SPACE: space,
    NORTHSTAR_OWNER_ID: A,
    NORTHSTAR_OWNER_EMAIL: email,
    SUPABASE_URL: url,
    SUPABASE_PUBLISHABLE_KEY: key,
    NORTHSTAR_MEDIA_BUCKET: 'planner-media',
    NORTHSTAR_CLOUD_ENABLED: 'false',
    NEXT_PUBLIC_NORTHSTAR_DEVICE_ONLY: 'false',
  }
  Object.assign(process.env, settings)
  let owner = A,
    issuer = url,
    calls = 0,
    recover = 0
  const log: string[] = []
  const used = new Set<string>()
  let expiredRefresh = false
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    calls++
    assert.ok(input.startsWith(url + '/auth/v1/'))
    assert.equal(init.redirect, 'error')
    assert.equal(init.cache, 'no-store')
    const path = input.slice((url + '/auth/v1/').length)
    const headers = new Headers(init.headers)
    assert.equal(headers.get('apikey'), key)
    log.push(init.method + ' ' + path)
    if (path === 'token?grant_type=refresh_token' && expiredRefresh)
      return Response.json({ error_code: 'refresh_token_not_found' }, { status: 400 })
    if (path === 'verify') {
      const body = JSON.parse(String(init.body))
      assert.deepEqual(Object.keys(body).sort(), ['token_hash', 'type'])
      if (used.has(body.token_hash) || body.token_hash.startsWith('expired'))
        return Response.json({ error_code: 'otp_expired' }, { status: 403 })
      used.add(body.token_hash)
      return Response.json(pair(owner, issuer))
    }
    if (path.startsWith('token?')) return Response.json(pair(owner, issuer))
    if (path === 'recover') {
      recover++
      return Response.json({})
    }
    assert.ok(headers.get('Authorization')?.startsWith('Bearer test.'))
    if (path === 'logout?scope=local') return new Response(null, { status: 204 })
    if (path === 'user')
      return Response.json({
        id: owner,
        email,
        role: 'authenticated',
        email_confirmed_at: '2025-11-01T00:00:00Z',
      })
    throw Error('unexpected request')
  })
  assert.equal((await send(login)).status, 503)
  process.env.NORTHSTAR_CLOUD_ENABLED = 'true'
  assert.equal((await send(login, '', 'https://invalid.example')).status, 403)
  assert.equal((await send({ ...login, email: 'other@example.invalid' })).status, 401)
  assert.equal((await send({ ...login, owner: A })).status, 422)
  assert.equal((await send({ action: 'recover', email: 'other@example.invalid' })).status, 200)
  assert.equal(calls, 0)
  assert.equal((await send({ action: 'recover', email })).status, 200)
  assert.equal(recover, 1)
  owner = B
  assert.equal((await send(login)).status, 403)
  owner = A
  issuer = 'http://127.0.0.1:54322'
  assert.equal((await send(login)).status, 401)
  issuer = url
  const session = await send(login)
  assert.equal(session.status, 200)
  assert.deepEqual(await session.json(), { ok: true, ownerId: A })
  const cookies = session.headers.getSetCookie()
  assert.equal(cookies.length, 2)
  for (const cookie of cookies) {
    assert.match(cookie, /HttpOnly/)
    assert.match(cookie, /SameSite=Lax/)
    assert.doesNotMatch(cookie, /Domain=/)
  }
  assert.match(session.headers.get('cache-control')!, /no-store/)
  const jar = cookies.map((c) => c.split(';')[0]).join('; ')
  assert.equal((await profile(jar)).status, 200)
  assert.equal((await profile('')).status, 401)
  assert.equal((await send({ action: 'refresh' }, jar)).status, 200)
  const end = await send({ action: 'logout' }, jar)
  assert.ok(end.headers.getSetCookie().every((c) => c.includes('Max-Age=0')))
  assert.deepEqual(await end.json(), { ok: true, remote: true })
  await t.test('A missing or dead session clears cookies without claiming a remote sign-out', async () => {
    const logout = { action: 'logout' }
    const absent = await send(logout)
    assert.deepEqual(await absent.json(), { ok: true, remote: false })
    expiredRefresh = true
    const invalid = await send(logout, 'ns27_refresh=synthetic-expired')
    assert.deepEqual(await invalid.json(), { ok: true, remote: false })
    assert.equal(invalid.headers.getSetCookie().length, 2)
    assert.ok(invalid.headers.getSetCookie().every((c) => c.includes('Max-Age=0')))
    expiredRefresh = false
  })
  assert.equal(
    (await send({ action: 'confirm', tokenHash: 'x'.repeat(32), type: 'recovery', password: login.password }))
      .status,
    200,
  )
  assert.ok(
    log.includes('PUT user') && log.includes('POST verify') && log.includes('POST logout?scope=local'),
  )
  await t.test('Invite confirmation requires correct type and owner, rejects expiry and reuse and grants no planner cookie', async () => {
    const invite = { action: 'confirm', tokenHash: 'v'.repeat(32), type: 'invite', password: login.password }
    const count = () => log.filter((step) => step === 'PUT user').length
    const before = count()
    assert.equal((await send({ ...invite, type: 'other' })).status, 422)
    assert.equal((await send({ ...invite, tokenHash: 'expired' + 'e'.repeat(30) })).status, 401)
    owner = B
    assert.equal((await send({ ...invite, tokenHash: 'w'.repeat(32) })).status, 403)
    owner = A
    assert.equal(count(), before)
    const confirmed = await send(invite)
    assert.equal(confirmed.status, 200)
    assert.deepEqual(await confirmed.json(), { ok: true })
    assert.ok(confirmed.headers.getSetCookie().every((c) => c.includes('Max-Age=0')))
    assert.equal((await send(invite)).status, 401)
    assert.equal(count(), before + 1)
  })
  await pg.migration.query('DELETE FROM auth.sessions WHERE id=$1', [A])
  assert.equal((await send(login)).status, 403)
  assert.equal((await profile(jar)).status, 403)
})
