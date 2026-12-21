import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import 'fake-indexeddb/auto'
import { DurableDatabase, enqueue, queue, requireWorkspace } from '../../src/session/durable-data'
import { localPostgres } from './local-postgres'
import { harness, A, B, space } from './helpers'
import { hash, transact } from '../server/core'
import { parseBatch, type Batch } from '../server/validation'
import { push } from '../server/sync'
import { uploadMedia, downloadMedia } from '../client/media'
import sharp from 'sharp'
import type { BoardMedia } from '../../src/types/planner'
import { randomBytes } from 'node:crypto'
import { createSession } from '../../src/session/repository'
import { saveBudget, setLabel } from '../../src/features/budget/commands'

async function seed(ownerId: string) {
  const db = new DurableDatabase({ purpose: 'planner', mode: 'linked', ownerId, deviceId: 'device' })
  try {
    await db.open()
    return await db.transaction('rw', db.tables, async () => {
      const ws = await requireWorkspace(db)
      ws.syncEnabled = true
      await enqueue(db, ws, 'seed', [], true)
      const out = (await queue(db).get('seed'))!
      return parseBatch(out.batch, ownerId)
    })
  } finally {
    await db.delete()
  }
}

test('Isolated PostgreSQL, real SQL transactions and synthetic Identity principals', async (t) => {
  const pg = await localPostgres()
  const { app, close, migrate } = pg
  t.after(close)
  t.diagnostic('PostgreSQL ' + pg.version + ' · isolated loopback · ephemeral SCRAM authentication')
  const { get, post, files } = harness(app)
  const scope = { owner: A, space, sessionId: A }
  await t.test('Fresh core migration and populated media upgrade', async () => {
    await migrate('20261220000100_owner_log')
    const c = await pg.migration.connect()
    try {
      await c.query('BEGIN')
      await c.query('SET LOCAL ROLE ns27_runtime')
      await c.query("SELECT set_config('ns27.owner',$1,true),set_config('ns27.space',$2,true)", [A, space])
      await c.query('INSERT INTO ns27.planner_workspaces(owner_id,space) values($1,$2)', [A, space])
      await c.query('COMMIT')
    } finally {
      c.release()
    }
    await migrate('20261220000200_private_media')
    const count = await transact(
      app,
      scope,
      async ({ client }) => (await client.query('SELECT * FROM ns27.planner_workspaces')).rowCount,
    )
    assert.equal(count, 1)
  })
  await t.test('Account, session and environment guards fail closed on a reused pool', async () => {
    const allowed = async () => {
      const r = await app.query('SELECT ns27.permitted($1,$2,$3) AS ok', [A, space, A])
      return r.rows[0].ok
    }
    assert.equal(await allowed(), true)
    await pg.migration.query('DELETE FROM ns27.approved WHERE owner_id=$1', [A])
    assert.equal(await allowed(), false)
    await pg.migration.query('INSERT INTO ns27.approved(space,owner_id) VALUES($1,$2)', [space, A])
    await pg.migration.query('UPDATE auth.sessions SET not_after=now() WHERE id=$1', [A])
    assert.equal(await allowed(), false)
    await pg.migration.query('UPDATE auth.sessions SET not_after=NULL WHERE id=$1', [A])
    await assert.rejects(transact(app, scope, async ({ client }) => {
      await client.query("UPDATE ns27.planner_workspaces SET tail=99")
      await pg.migration.query('DELETE FROM auth.sessions WHERE id=$1', [A])
    }), {status:403})
    await pg.migration.query('INSERT INTO auth.sessions(id,user_id) VALUES ($1,$1)', [A])
    assert.equal(await transact(app,scope,async tx => tx.tail),0)
  })
  await t.test('Postgres Storage policy model checks owner, bucket, transfer, index, session and state', async () => {
    const transfer = '33333333-3333-4333-8333-333333333333'
    const key = space + '/' + A + '/' + hash([space,A,transfer].join('/')) + '/0'
    const claims = (id:string) => ({sub:id,session_id:id,role:'authenticated',exp:Math.floor(Date.now()/1000)+120})
    const c = await pg.migration.connect()
    try {
      await c.query('BEGIN')
      await c.query('SET LOCAL ROLE ns27_runtime')
      await c.query("SELECT set_config('ns27.owner',$1,true),set_config('ns27.space',$2,true),set_config('ns27.session',$1,true)",[A,space])
      await c.query(`INSERT INTO ns27.planner_media(space,owner_id,media_id,transfer_id,sha256,mime,width_px,height_px,byte_length)
        VALUES($1,$2,'sample',$3,$4,'image/jpeg',1,1,42)`,[space,A,transfer,hash('sample')])
      await c.query('SET LOCAL ROLE authenticated')
      const set = (data:object) => c.query("SELECT set_config('request.jwt.claims',$1,true)",[JSON.stringify(data)])
      const count = async () => (await c.query("SELECT * FROM storage.objects")).rowCount
      await set(claims(A))
      for (const [bucket, name] of [['other',key],['planner-media',key+'1'],['planner-media',key.replace('/0','/1')],['planner-media',key.replace(space,'production')]]) {
        await c.query('SAVEPOINT denied')
        await assert.rejects(c.query("INSERT INTO storage.objects VALUES($1,$2)",[bucket,name]), { code:'42501' })
        await c.query('ROLLBACK TO SAVEPOINT denied')
      }
      await c.query("INSERT INTO storage.objects VALUES('planner-media',$1)",[key])
      assert.equal(await count(),1)
      for (const invalid of [claims(B),{...claims(A),session_id:B},{...claims(A),exp:1},{}]) {
        await set(invalid)
        assert.equal(await count(),0)
        assert.equal((await c.query('DELETE FROM storage.objects')).rowCount,0)
      }
      await set(claims(A))
      await c.query('SET LOCAL ROLE ns27_runtime')
      await c.query("UPDATE ns27.planner_media SET state='verified' WHERE media_id='sample'")
      await c.query('SET LOCAL ROLE authenticated')
      assert.equal(await count(),1)
      assert.equal((await c.query('UPDATE storage.objects SET name=name')).rowCount,0)
      assert.equal((await c.query('DELETE FROM storage.objects')).rowCount,0)
    } finally {
      await c.query('ROLLBACK')
      c.release()
    }
  })
  await t.test(
    'Reject a second permissive policy or a weakened owner filter before serving data',
    async () => {
      const query = (statement: string) => pg.migration.query(statement)
      await query('CREATE POLICY unexpected ON ns27.planner_media FOR SELECT TO ns27_runtime USING(true)')
      try {
        assert.equal((await get('account')).status, 503)
      } finally {
        await query('DROP POLICY unexpected ON ns27.planner_media')
      }
      await query('ALTER POLICY bound_owner ON ns27.planner_records WITH CHECK (true)')
      try {
        assert.equal((await get('account')).status, 503)
      } finally {
        await query(`ALTER POLICY bound_owner ON ns27.planner_records WITH CHECK
        (ns27.bound(owner_id, space))`)
      }
      assert.equal((await get('account')).status, 200)
    },
  )
  const batch = await seed(A)
  await t.test(
    'Concurrent first submissions, original acknowledgement after loss and changed digest',
    async () => {
      const at = '2027-06-15T12:00:00.000Z'
      const submit = () => transact(app, scope, (tx) => push(tx, batch, at))
      const [a, b] = await Promise.all([submit(), submit()])
      assert.equal(a.revisions.length, 92)
      assert.deepEqual(a, b)
      const retry = await post({ action: 'push', batch })
      assert.equal(retry.status, 200)
      assert.deepEqual(await retry.json(), a)
      assert.equal((await post({ action: 'push', batch: { ...batch, deviceId: 'other' } })).status, 409)
      const account = await get('account')
      assert.equal((await account.json()).revision, 1)
    },
  )
  await t.test(
    'Cross-owner SELECT, INSERT, UPDATE, reassignment, DELETE and same-connection reuse',
    async () => {
      const c = await app.connect()
      try {
        await c.query('BEGIN')
        await c.query('SET LOCAL ROLE ns27_runtime')
        assert.equal((await c.query('SELECT * FROM ns27.planner_records')).rowCount, 0)
        await c.query("SELECT set_config('ns27.owner',$1,true),set_config('ns27.space',$2,true),set_config('ns27.session',$1,true)", [B, space])
        assert.equal((await c.query('SELECT * FROM ns27.planner_records')).rowCount, 0)
        assert.equal(
          (
            await c.query(
              'UPDATE ns27.planner_records SET server_revision=server_revision+1 WHERE owner_id=$1',
              [A],
            )
          ).rowCount,
          0,
        )
        assert.equal((await c.query('DELETE FROM ns27.planner_media WHERE owner_id=$1', [A])).rowCount, 0)
        await c.query('SAVEPOINT s')
        await assert.rejects(
          c.query('INSERT INTO ns27.planner_workspaces(owner_id,space) values($1,$2)', [A, space]),
          { code: '42501' },
        )
        await c.query('ROLLBACK TO SAVEPOINT s')
        await assert.rejects(c.query('DELETE FROM ns27.planner_records WHERE owner_id=$1', [A]), {
          code: '42501',
        })
        await c.query('ROLLBACK TO SAVEPOINT s')
        await c.query("SELECT set_config('ns27.owner',$1,true),set_config('ns27.session',$1,true)", [A])
        assert.equal((await c.query('SELECT * FROM ns27.planner_records')).rowCount, 92)
        await assert.rejects(c.query('UPDATE ns27.planner_records SET owner_id=$1', [B]), { code: '42501' })
        await c.query('ROLLBACK TO SAVEPOINT s')
        await c.query('COMMIT')
        assert.equal(
          (
            await c.query(
              "SELECT current_user AS role,coalesce(current_setting('ns27.owner',true),'') AS owner",
            )
          ).rows[0].owner,
          '',
        )
        await assert.rejects(c.query('SELECT * FROM ns27.planner_records'), { code: '42501' })
      } finally {
        await c.query('ROLLBACK')
        c.release()
      }
      assert.equal((await post({ action: 'push', batch }, B)).status, 403)
      const other = await post({ action: 'pull', after: null }, B)
      assert.deepEqual((await other.json()).batches, [])
      await assert.rejects(transact(app, { ...scope, space: 'production' }, async () => 1), {status:403})
      await assert.rejects(transact(app, { ...scope, sessionId: B }, async () => 1), {status:403})
      await assert.rejects(app.query('SELECT * FROM ns27.approved'), {code:'42501'})
      await assert.rejects(app.query('SELECT * FROM auth.sessions'), {code:'42501'})
    },
  )
  const now = '2027-06-15T12:01:00.000Z'
  const operation = (opId: string, n: number, value: number): Batch => {
    const row = batch.changes.find((c) => c.store === 'plannerExtensions' && c.row.id === 'capacity')!.row
    return {
      protocol: 2,
      ownerId: A,
      deviceId: 'device',
      opId,
      requiredMediaIds: [],
      changes: [
        {
          store: 'plannerExtensions',
          row: { ...row, value, revision: n + 1, lastOpId: opId },
          base: { kind: 'known', serverRevision: n },
          intent: 'put',
        },
      ],
    }
  }
  await t.test(
    'Commit rollback after journal append, competing revisions and opaque cursor ownership',
    async () => {
      await assert.rejects(
        transact(app, scope, async (tx) => {
          await push(tx, operation('fault', 1, 1), now)
          throw new Error('simulated fault')
        }),
        /simulated fault/,
      )
      const latest = await post({ action: 'pull', after: null })
      assert.equal(latest.status, 200)
      const first = await latest.json()
      assert.equal(first.batches.length, 1)
      assert.equal(first.batches[0].changes.length, 92)
      const stale = await Promise.all(
        ['first', 'second'].map((op, i) => post({ action: 'push', batch: operation(op, 1, 30 + i) })),
      )
      assert.deepEqual(stale.map((r) => r.status).sort(), [200, 409])
      const replay = async () => await (await post({ action: 'pull', after: first.next })).json()
      const page = await replay()
      assert.deepEqual(page, await replay())
      assert.equal(page.batches.length, 1)
      assert.equal(page.batches[0].changes[0].serverRevision, 2)
      assert.equal((await post({ action: 'pull', after: first.next }, B)).status, 410)
      const empty = await post({ action: 'pull', after: page.next })
      assert.deepEqual((await empty.json()).batches, [])
      assert.equal((await post({ action: 'push', batch: operation('limit', 2, 101) })).status, 422)
    },
  )
  await t.test(
    'Reject protocol, foreign relationship, invalid cents, metadata substitution and raw import fields',
    async () => {
      const suspect = structuredClone(batch)
      const change = suspect.changes.find((c) => c.store === 'incomePlans')!
      suspect.opId = 'malformed'
      change.row.expectedCents = 0.5
      assert.equal((await post({ action: 'push', batch: suspect })).status, 422)
      change.row.expectedCents = null
      change.row.ownerId = B
      assert.equal((await post({ action: 'push', batch: suspect })).status, 403)
      change.row.ownerId = A
      const extensions = suspect.changes.find(
        (c) => c.store === 'plannerExtensions' && c.row.id === 'imports',
      )!
      Object.assign(extensions.row.value as object, { rawPdf: 'forbidden' })
      assert.equal((await post({ action: 'push', batch: suspect })).status, 422)
      const op = 'badlink'
      const bad = {
        ...operation(op, 2, 70),
        changes: [
          {
            store: 'agreements',
            row: {
              ownerId: A,
              id: 'x',
              clientId: 'foreign',
              reference: 'SYN',
              revision: 1,
              createdAt: now,
              updatedAt: now,
              deletedAt: null,
              lastOpId: op,
            },
            intent: 'put',
            base: { kind: 'known', serverRevision: 0 },
          },
        ],
      }
      assert.equal((await post({ action: 'push', batch: bad })).status, 422)
      assert.equal((await post({ action: 'push', batch: { ...batch, protocol: 3 } })).status, 422)
      assert.equal((await post({ action: 'push', batch: { ...batch, changes: [] } })).status, 422)
    },
  )
  await t.test('Invalid settings, fractions and invented history cannot poison a later restore', async () => {
    const original = batch.changes.find((c) => c.store === 'settings')!.row
    const send = async (fields: object) => {
      const opId = 'malformed-settings'
      return post({
        action: 'push',
        batch: {
          ...operation(opId, 1, 2),
          changes: [
            {
              store: 'settings',
              intent: 'put',
              base: { kind: 'known', serverRevision: 1 },
              row: { ...original, revision: 2, lastOpId: opId, ...fields },
            },
          ],
        },
      })
    }
    const before = (await (await get('account')).json()).revision
    for (const invalid of [
      { outboundMinute: 1440 },
      { capacityMinutes: -1 },
      { heavyMinutes: 12.5 },
      { protectedWindow: { start: '2027-11-11', end: '2027-11-10' } },
      { workWindows: [{ weekday: 1, startMinute: 630, endMinute: 600 }] },
    ])
      assert.equal((await send(invalid)).status, 422)
    const categories = batch.changes.filter((c) => c.store === 'budgetCategories')
    const opId = 'invented-audit'
    const audit = {
      id: 'move-money',
      ownerId: A,
      revision: 1,
      lastOpId: opId,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      sourceMonth: '2027-03',
      destinationMonth: '2027-03',
      reason: 'Synthetic',
      sourceCategoryId: categories[0].row.id,
      destinationCategoryId: categories[1].row.id,
      amountCents: 500,
      sourceBefore: 100,
      destinationBefore: 0,
    }
    const fakeAudit = {
      action: 'push',
      batch: {
        ...operation(opId, 1, 2),
        changes: [
          { store: 'reallocations', intent: 'put', base: { kind: 'known', serverRevision: 0 }, row: audit },
        ],
      },
    }
    assert.equal((await post(fakeAudit)).status, 422)
    const forged = await seed(B)
    const finance = forged.changes.find((c) => c.store === 'plannerExtensions' && c.row.id === 'finance')!.row
    const plan = forged.changes.find((c) => c.store === 'incomePlans')!.row
    const month = forged.changes.find((c) => c.store === 'budgetMonths')!.row
    const journal = (finance.value as { history: unknown[] }).history
    journal.push({
      id: month.id,
      opId: plan.lastOpId,
      at: plan.updatedAt,
      table: 'budgetMonths',
      before: null,
      after: { ...plan, id: month.id },
    })
    assert.equal((await post({ action: 'push', batch: forged }, B)).status, 422)
    assert.equal((await (await get('account')).json()).revision, before)
  })
  await t.test('Pagination preserves complete groups and sequence order', async () => {
    for (let n = 2; n <= 34; n++) {
      const result = await post({ action: 'push', batch: operation('seq' + n, n, n) })
      assert.equal(result.status, 200)
    }
    const a = await (await post({ action: 'pull', after: null })).json()
    assert.equal(a.batches.length, 32)
    assert.equal(a.hasMore, true)
    const b = await (await post({ action: 'pull', after: a.next })).json()
    assert.equal(b.batches.length, 3)
    assert.equal(b.hasMore, false)
    assert.deepEqual(
      b.batches.map((g: { opId: string }) => g.opId),
      ['seq32', 'seq33', 'seq34'],
    )
  })
  await t.test(
    'Real JPEG, interrupted upload, owner-only list, staged loss, immutable repair and digest',
    async () => {
      const input = randomBytes(3 * 900 * 900)
      const encoded = await sharp(input, { raw: { channels: 3, width: 900, height: 900 } })
        .jpeg({ quality: 96 })
        .toBuffer()
      assert.ok(encoded.length > 524288)
      const blob = new Blob([Uint8Array.from(encoded).buffer], { type: 'image/jpeg' })
      const m: BoardMedia = {
        id: 'photo',
        ownerId: A,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        revision: 1,
        lastOpId: 'place',
        widthPx: 900,
        heightPx: 900,
        mime: 'image/jpeg',
        sha256: hash(encoded),
        byteLength: encoded.length,
        privatePath: A + '/photo.jpg',
      }
      const payload = { action: 'mediaStart', meta: m }
      const original = globalThis.fetch
      let stopped = false,
        sent = 0
      globalThis.fetch = async (_, options) => {
        const body = JSON.parse(String(options!.body))
        if (body.action === 'mediaChunk') {
          if (body.index === 1 && !stopped) {
            stopped = true
            throw Error('radio off')
          }
          ++sent
        }
        return post(body)
      }
      try {
        await assert.rejects(uploadMedia(m, blob), /radio off/)
        assert.equal(files.size, 1)
        assert.equal((await post(payload, B)).status, 403)
        const session = await (await post(payload)).json()
        const transfer = session.transfer
        assert.equal((await post({ action: 'mediaFinish', id: 'photo', transfer })).status, 409)
        assert.equal((await post({ action: 'mediaAbandon', id: 'photo', transfer }, B)).status, 404)
        // Prove intact chunks are recognised, then model a gap between SQL
        // and object storage. Only missing or corrupt bytes need to be resent.
        assert.equal(session.parts[0], hash(encoded.subarray(0, 524288)))
        files.clear()
        const stale = await (await post(payload)).json()
        assert.equal(stale.transfer, transfer)
        assert.equal(stale.ready, false)
        assert.deepEqual(stale.parts, {})
        const firstSent = sent
        await uploadMedia(m, blob)
        assert.equal(sent - firstSent, Math.ceil(encoded.length / 524288))
        assert.equal((await post({ ...payload, meta: { ...m, sha256: '0'.repeat(64) } })).status, 409)
        const read = { action: 'mediaRead', id: m.id, sha256: m.sha256, index: 0 }
        assert.equal((await post(read)).status, 404)
        const change = {
          store: 'boardMedia',
          row: m,
          intent: 'put',
          base: { kind: 'known', serverRevision: 0 },
        }
        const frame = {
          store: 'boardItems',
          row: {
            ownerId: A,
            id: 'layer',
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
            revision: 1,
            lastOpId: 'place',
            month: '2027-05',
            kind: 'photo',
            mediaId: m.id,
            layer: 0,
            alt: 'Synthetic colour texture',
            rotationDeg: 17,
            frame: { cx: 0.5, cy: 0.5, width: 0.5, height: 0.5 },
            crop: { focalX: 0, focalY: 0, zoom: 1.5 },
          },
          intent: 'put',
          base: { kind: 'known', serverRevision: 0 },
        }
        const request = {
          action: 'push',
          batch: {
            protocol: 2,
            ownerId: A,
            deviceId: 'device',
            opId: 'place',
            changes: [change, frame],
            requiredMediaIds: [m.id],
          },
        }
        const placed = await post(request)
        assert.equal(placed.status, 200)
        assert.equal((await post(read, B)).status, 404)
        // Exercise actual SQL writes against an existing, referenced photo.
        const photoCount = (owner: string) =>
          transact(
            app,
            { owner, space, sessionId: owner },
            async ({ client }) =>
              (await client.query("SELECT 1 FROM ns27.planner_media WHERE media_id='photo'")).rowCount,
          )
        assert.equal(await photoCount(A), 1)
        await transact(app, { owner: B, space, sessionId: B }, async ({ client }) => {
          assert.equal(
            (await client.query("UPDATE ns27.planner_media SET state='removing' WHERE media_id='photo'"))
              .rowCount,
            0,
          )
          assert.equal(
            (await client.query("DELETE FROM ns27.planner_media WHERE media_id='photo'")).rowCount,
            0,
          )
        })
        assert.equal(await photoCount(A), 1)
        assert.equal((await (await post({ action: 'mediaList' }, B)).json()).media.length, 0)
        assert.equal((await (await post({ action: 'mediaList' })).json()).media.length, 1)
        const full = await downloadMedia(m)
        assert.equal(hash(new Uint8Array(await full.arrayBuffer())), m.sha256)
        assert.equal((await post({ action: 'mediaAbandon', id: m.id, transfer })).status, 409)
        const part = [...files.keys()][0]
        const originalBytes = files.get(part)!
        files.delete(part)
        assert.equal((await post(read)).status, 503)
        const beforeRepair = sent
        assert.equal((await post({ action: 'mediaFinish', id: m.id, transfer })).status, 503)
        const altered = Buffer.alloc(524288)
        const substitution = {
          action: 'mediaChunk',
          id: m.id,
          transfer,
          index: 0,
          bytes: altered.toString('base64'),
          sha256: hash(altered),
        }
        assert.equal((await post(substitution)).status, 409)
        assert.equal((await post(substitution, B)).status, 404)
        assert.ok(!files.has(part))
        await uploadMedia(m, blob)
        assert.equal(sent - beforeRepair, 1)
        assert.deepEqual(files.get(part), originalBytes)
        assert.equal((await post(read)).status, 200)
        assert.equal((await (await post(payload)).json()).ready, true)
        const fake = {
          ...m,
          id: 'decode',
          privatePath: null,
          widthPx: 1,
          heightPx: 1,
          byteLength: 3,
          sha256: hash('abc'),
        }
        const temp = await (await post({ action: 'mediaStart', meta: fake })).json()
        const ref = { id: fake.id, transfer: temp.transfer }
        assert.equal(
          (await post({ action: 'mediaChunk', ...ref, index: 0, bytes: 'YWJj', sha256: fake.sha256 })).status,
          200,
        )
        assert.equal((await post({ action: 'mediaFinish', ...ref })).status, 422)
        assert.equal((await post({ action: 'mediaAbandon', ...ref })).status, 200)
        assert.equal(files.size, Math.ceil(encoded.length / 524288))
      } finally {
        globalThis.fetch = original
      }
    },
  )
  await t.test(
    'Populated restore checks before and after images, journal continuity, labels, retries and duplicate purchases',
    async () => {
      const state = createSession(now, false, A)
      const original = batch.changes.find((c) => c.store === 'budgetMonths' && c.row.month === '2027-06')!.row
      const finance = batch.changes.find(
        (c) => c.store === 'plannerExtensions' && c.row.id === 'finance',
      )!.row
      const month = state.data.budgetMonths.find((r) => r.id === original.id)!
      // A backed-up copy of the same baseline can have a different creation instant.
      Object.assign(month, original, { createdAt: now, updatedAt: now })
      state.opId = 'historic-open'
      const opened = saveBudget(state, 'budgetMonths', { ...month, openingCashCents: 90000 }, month.id)
      state.opId = 'historic-revise'
      const revised = saveBudget(state, 'budgetMonths', { ...opened, openingCashCents: 100000 }, month.id)
      setLabel(state, 'ownerSalary', 'Primary salary')
      const fields = {
        date: state.today,
        categoryId: state.data.budgetCategories.find((r) => r.label === 'Groceries')!.id,
        merchant: 'Synthetic',
        note: null,
        billId: null,
        amountCents: 65000,
      }
      const sale = saveBudget(state, 'expenses', fields)
      const pack = (id: string, changes: unknown[]) => ({
        protocol: 2,
        ownerId: A,
        deviceId: 'restore-device',
        opId: id,
        snapshot: true,
        requiredMediaIds: [],
        changes,
      })
      const put = (store: string, row: object, n = 0) => ({
        store,
        row,
        intent: 'put',
        base: { kind: 'known', serverRevision: n },
      })
      const send = (data: unknown) => transact(app, scope, (tx) => push(tx, parseBatch(data, A), now))
      const candidate = () =>
        pack('restore-checked', [
          put('budgetMonths', { ...revised, createdAt: original.createdAt, updatedAt: now }, 1),
          put('expenses', sale),
          put('plannerExtensions', { ...finance, value: structuredClone(state.finance), revision: 2 }, 1),
        ])
      const before = (await (await get('account')).json()).revision
      const reject = async (input: unknown) =>
        assert.rejects(send(input), { status: 422, message: 'history' })
      await reject(pack('restore-no-journal', [put('expenses', sale)]))
      const revisedWithoutProof = candidate()
      revisedWithoutProof.changes[0] = put(
        'budgetMonths',
        { ...revised, createdAt: original.createdAt, openingCashCents: 1 },
        1,
      )
      await reject(revisedWithoutProof)
      for (const variant of ['before', 'gap', 'labels', 'new-posting']) {
        const altered = structuredClone(state.finance)
        if (variant === 'before') Object.assign(altered.history[0].before!, { openingCashCents: 42 })
        if (variant === 'gap') altered.history.splice(0, 1)
        if (variant === 'labels') altered.labelHistory.length = 0
        if (variant === 'new-posting') Object.assign(altered.history.at(-1)!.after, { amountCents: 1 })
        const bad = candidate()
        bad.changes[2] = put('plannerExtensions', { ...finance, value: altered, revision: 2 }, 1)
        await reject(bad)
      }
      assert.equal((await (await get('account')).json()).revision, before)
      const accepted = await send(candidate())
      assert.equal(accepted.revisions.length, 3)
      assert.deepEqual(await send(candidate()), accepted)
      state.opId = 'another-receipt'
      const repeated = saveBudget(state, 'expenses', fields, undefined, true)
      await assert.rejects(
        send(
          pack('possible-duplicate', [
            put('expenses', repeated),
            put('plannerExtensions', { ...finance, value: state.finance, revision: 3 }, 2),
          ]),
        ),
        { status: 409, message: 'duplicate' },
      )
      const account = await (await get('account')).json()
      assert.equal(account.revision, before + 1)
      assert.equal(account.counts.expenses, 1)
    },
  )
})
