import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { A, B, harness, space, synthetic } from './helpers'
import { localPostgres } from './local-postgres'
import { privateStorage } from '../server/storage'
import { hash, transact } from '../server/core'
import { media } from '../server/media'

const ownerLog = '20261220000100_owner_log'
const mediaLog = '20261220000200_private_media'
const sql = (name: string) => readFileSync('supabase/migrations/' + name + '.sql', 'utf8')

test('Migration collision aborts atomically, preserves earlier state and starts production without an owner', async (t) => {
  const pg = await localPostgres()
  t.after(pg.close)
  await pg.migrate(ownerLog)
  const client = await pg.migration.connect()
  try {
    await client.query(sql(mediaLog))
    await client.query('CREATE POLICY isolated_fixture ON storage.objects FOR SELECT TO authenticated USING(false)')
    const binding = sql('20261220000300_supabase_binding')
    await client.query('BEGIN')
    await assert.rejects(client.query(binding), /Storage needs an isolated project/)
    await client.query('ROLLBACK')
    const result = await client.query(`
      SELECT to_regrole('ns27_app') IS NULL AS no_role,
        to_regclass('ns27.approved') IS NULL AS no_binding,
        to_regclass('ns27.planner_media') IS NOT NULL AS earlier_intact,
        EXISTS(SELECT 1 FROM pg_policy WHERE polname='isolated_fixture') AS original_policy`)
    assert.deepEqual(result.rows[0], { no_role: true, no_binding: true, earlier_intact: true, original_policy: true })
    await client.query('DROP POLICY isolated_fixture ON storage.objects')
    await client.query(binding)
    const roles = await client.query(`
      SELECT rolname, rolcanlogin OR rolinherit OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication AS unsafe
        FROM pg_roles WHERE rolname IN ('ns27_app','ns27_runtime')`)
    assert.equal(roles.rowCount, 2)
    assert.ok(roles.rows.every((r) => !r.unsafe))
    assert.equal((await client.query('SELECT 1 FROM ns27.approved')).rowCount, 0)
    assert.equal((await client.query('SELECT 1 FROM ns27.deployment')).rowCount, 0)
    for (const role of ['anon', 'authenticated']) {
      const allowed = await client.query(`
        SELECT has_schema_privilege($1::name,'ns27','USAGE') AS schema_access,
          has_function_privilege($1::name,'ns27.permitted(uuid,text,uuid)','EXECUTE') AS bind_access,
          has_table_privilege($1::name,'ns27.approved','SELECT,INSERT,UPDATE,DELETE') AS owner_access`, [role])
      assert.deepEqual(allowed.rows[0], { schema_access: false, bind_access: false, owner_access: false })
    }
    // This production label exists only in this throwaway PostgreSQL cluster.
    await client.query("INSERT INTO ns27.deployment(space) VALUES ('production')")
    await client.query("INSERT INTO ns27.approved(space,owner_id) VALUES ('production',$1)", [A])
    await assert.rejects(client.query("INSERT INTO ns27.approved(space,owner_id) VALUES ('production',$1)", [B]), { code: '23505' })
    assert.equal((await client.query('SELECT 1 FROM ns27.approved')).rowCount, 1)
    assert.equal((await client.query("SELECT ns27.permitted($1,'production',$1) AS ok", [A])).rows[0].ok, false)
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
})

test('Restricted transaction refuses extra membership, direct planner grants and a disabled owner', async (t) => {
  const pg = await localPostgres()
  t.after(pg.close)
  await pg.migrate(ownerLog)
  await pg.migrate(mediaLog)
  const { get } = harness(pg.app)
  const status = async () => (await get('account')).status
  assert.equal(await status(), 200)
  for (const [grant, revoke] of [
    ['GRANT authenticated TO ns27_app', 'REVOKE authenticated FROM ns27_app'],
    ['GRANT authenticated TO ns27_runtime', 'REVOKE authenticated FROM ns27_runtime'],
    ['GRANT SELECT ON ns27.planner_records TO ns27_app', 'REVOKE SELECT ON ns27.planner_records FROM ns27_app'],
    ['GRANT SELECT ON ns27.approved TO ns27_runtime', 'REVOKE SELECT ON ns27.approved FROM ns27_runtime'],
  ]) {
    await pg.migration.query(grant)
    try {
      assert.equal(await status(), 503)
    } finally {
      await pg.migration.query(revoke)
    }
    assert.equal(await status(), 200)
  }
  for (const change of ['email_confirmed_at=NULL', 'is_anonymous=true', 'deleted_at=now()', "banned_until=now()+interval '1 hour'"]) {
    await pg.migration.query('UPDATE auth.users SET ' + change + ' WHERE id=$1', [A])
    assert.equal(await status(), 403)
    await pg.migration.query('UPDATE auth.users SET email_confirmed_at=now(), is_anonymous=false, deleted_at=NULL, banned_until=NULL WHERE id=$1', [A])
    assert.equal(await status(), 200)
  }
})

test('One borrowed connection after rollback and commit has no residual owner or session', async (t) => {
  const pg = await localPostgres()
  t.after(pg.close)
  await pg.migrate(ownerLog)
  await pg.migrate(mediaLog)
  for (const owner of [A, B]) {
    await transact(pg.app, { owner, space, sessionId: owner }, async (tx) => tx.tail)
  }
  const c = await pg.app.connect()
  try {
    const begin = async () => {
      await c.query('BEGIN')
      await c.query('SET LOCAL ROLE ns27_runtime')
      const identity = await c.query(`
        SELECT coalesce(current_setting('ns27.owner',true),'') AS owner,
          coalesce(current_setting('ns27.space',true),'') AS space,
          coalesce(current_setting('ns27.session',true),'') AS session`)
      assert.deepEqual(identity.rows[0], { owner: '', space: '', session: '' })
      assert.equal((await c.query('SELECT 1 FROM ns27.planner_workspaces')).rowCount, 0)
    }
    const bind = async (id: string) => {
      await c.query("SELECT set_config('ns27.owner',$1,true),set_config('ns27.space',$2,true),set_config('ns27.session',$1,true)", [id,space])
      const rows = (await c.query('SELECT owner_id,tail FROM ns27.planner_workspaces')).rows
      assert.deepEqual(rows, [{ owner_id: id, tail: '0' }])
    }
    await begin()
    await bind(A)
    assert.equal((await c.query('UPDATE ns27.planner_workspaces SET tail=11')).rowCount, 1)
    await assert.rejects(c.query('DELETE FROM ns27.planner_workspaces'), { code: '42501' })
    await c.query('ROLLBACK')
    await begin()
    await bind(B)
    await c.query('COMMIT')
    await begin()
    await bind(A)
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
})

test('Private Storage adapter rejects an impossible part index and checks an empty deletion result', async (t) => {
  const storage = privateStorage(synthetic())
  const prefix = 'b'.repeat(64) + '/'
  const methods: string[] = []
  let exists = true
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    methods.push(init.method!)
    if (init.method === 'DELETE') return Response.json([])
    return exists ? new Response(new Uint8Array([1])) : new Response(null, { status: 404 })
  })
  await assert.rejects(storage.get(prefix + '32'), { status: 422 })
  assert.deepEqual(methods, [])
  await assert.rejects(storage.remove(prefix + '31'), { status: 503 })
  exists = false
  await storage.remove(prefix + '31')
  assert.deepEqual(methods, ['DELETE', 'GET', 'DELETE', 'GET'])
})

test('16 MiB JPEG in 32 parts, SQL receipts, damaged final object, retry and verified retention', async (t) => {
  const pg = await localPostgres()
  t.after(pg.close)
  await pg.migrate(ownerLog)
  await pg.migrate(mediaLog)
  const { post, files, services } = harness(pg.app)
  // A small generated image with JPEG fill bytes before the end marker exercises the exact transport limit.
  const base = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#342817' } }).jpeg().toBuffer()
  const size = 16 * 1024 * 1024
  const partSize = 524288
  const encoded = Buffer.concat([base.subarray(0, -2), Buffer.alloc(size - base.length, 0xff), base.subarray(-2)])
  const now = '2027-05-04T13:00:00.000Z'
  const meta = {
    ownerId: A, id: 'boundary', createdAt: now, updatedAt: now, deletedAt: null,
    revision: 1, lastOpId: 'place', widthPx: 32, heightPx: 32, mime: 'image/jpeg',
    sha256: hash(encoded), byteLength: size, privatePath: A + '/boundary.jpg',
  }
  const start = { action: 'mediaStart', meta }
  assert.equal((await post({ ...start, meta: { ...meta, byteLength: size + 1 } })).status, 422)
  const result = await post(start)
  assert.equal(result.status, 200)
  const { transfer } = await result.json()
  const ref = { transfer, id: meta.id }
  const part = (index: number) => {
    const bytes = encoded.subarray(index * partSize, (index + 1) * partSize)
    return { action: 'mediaChunk', ...ref, index, bytes: bytes.toString('base64'), sha256: hash(bytes) }
  }
  // On a storage side effect followed by a SQL failure the committed transfer
  // must survive. Re-sending the first part replaces its staged bytes only.
  const scope = { owner: A, space, sessionId: A }
  await assert.rejects(transact(pg.app, scope, async (tx) => {
    await media(tx, services.storage(synthetic()), part(0))
    throw new Error('Simulated interruption before commit')
  }), /Simulated interruption/)
  assert.equal(files.size, 1)
  const restart = await (await post(start)).json()
  assert.equal(restart.transfer, transfer)
  assert.equal(restart.ready, false)
  assert.deepEqual(restart.parts, {})
  let peak = 0
  for (let index = 0; index < 32; index++) {
    const body = part(index)
    peak = Math.max(peak, Buffer.byteLength(JSON.stringify(body)))
    assert.equal((await post(body)).status, 200)
  }
  assert.ok(peak < 710000)
  assert.equal(files.size, 32)
  const last = hash([space, A, transfer].join('/')) + '/31'
  assert.ok(files.has(last))
  const corrupt = new Uint8Array(files.get(last)!)
  corrupt[0] ^= 1
  const finish = { action: 'mediaFinish', ...ref }
  assert.equal((await post(finish)).status, 503)
  const resume = await (await post(start)).json()
  assert.equal(resume.ready, false)
  assert.equal(Object.keys(resume.parts).length, 31)
  assert.equal(resume.parts[31], undefined)
  assert.equal((await post(part(31))).status, 200)
  assert.equal((await post(finish, B)).status, 404)
  assert.equal((await post(finish)).status, 200)
  assert.equal((await post({ action: 'mediaAbandon', ...ref })).status, 409)
  assert.equal(files.size, 32)
  const stored = await transact(pg.app, { owner: A, space, sessionId: A }, async ({ client }) =>
    (await client.query('SELECT state,sha256,byte_length FROM ns27.planner_media')).rows)
  assert.deepEqual(stored, [{ state: 'verified', sha256: meta.sha256, byte_length: size }])
  t.diagnostic('Synthetic 16 MiB JPEG · 32 × 524288 bytes · largest application JSON body ' + peak + ' bytes · simulated object store')
})
