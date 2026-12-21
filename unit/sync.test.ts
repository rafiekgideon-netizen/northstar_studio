import 'fake-indexeddb/auto'
import { strict as assert } from 'node:assert'
import { test, type TestContext } from 'node:test'
import { Dexie } from 'dexie'
import { openPlanner, makeRow, type WorkspaceKey } from '@/db/planner-db'
import { compareLink, importLocal, openDurableKey } from '@/session/durable'
import { canon, heads, queue, ref, sha, type Batch, type RecordValue } from '@/session/durable-data'
import { syncNow, syncStatus } from '@/session/sync'
import { identity } from '@/session/model'
import { demoStart } from '@/session/repository'
import { resultForm, applyResult } from '@/features/goal/events'
import { saveEntry, draftTiming } from '@/features/today/calendar'

const now = () => demoStart
const config = (mode: WorkspaceKey['mode'] = 'linked'): WorkspaceKey => ({
  ownerId: identity(),
  deviceId: identity(),
  purpose: 'planner',
  mode,
})
async function workspace(t: TestContext, k = config()) {
  const repo = await openDurableKey(k, true, undefined, now)
  t.after(async () => {
    repo.close()
    await Dexie.delete(repo.db.name)
  })
  return repo
}
type Entry = { opId: string; changes: { record: RecordValue; serverRevision: number }[] }
function service(t: TestContext, ownerId: string, legacy = false) {
  const groups: Entry[] = []
  const bodies: string[] = []
  const state = {
    lose: false,
    mismatch: false,
    missing: false,
    expired: false,
    stale: false,
    corrupt: false,
    account: ownerId,
  }
  const old = globalThis.fetch
  t.after(() => {
    globalThis.fetch = old
  })
  globalThis.fetch = async (url, options) => {
    assert.equal(options?.credentials, 'same-origin')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.redirect, 'error')
    assert.equal(new Headers(options.headers).get('X-Northstar'), '1')
    if (url === '/api/planner?action=account') return Response.json({ ownerId: state.account })
    assert.equal(url, '/api/planner')
    assert.equal(options.method, 'POST')
    const data = JSON.parse(String(options.body))
    if (data.action === 'pull') {
      if (state.expired && data.after !== null) {
        state.expired = false
        return Response.json({ error: 'cursor' }, { status: 410 })
      }
      const offset = Number(data.after ?? '0')
      const batches = groups.slice(offset, offset + 1)
      const next = String(offset + batches.length)
      return Response.json({
        ownerId,
        after: data.after,
        batches,
        next,
        hasMore: Number(next) < groups.length,
      })
    }
    assert.equal(data.action, 'push')
    const b: Batch = data.batch
    assert.equal(b.ownerId, ownerId)
    assert.equal(b.protocol, legacy && !bodies.length ? 1 : 2)
    bodies.push(String(options.body))
    if (state.stale) return Response.json({ error: 'stale' }, { status: 409 })
    const revisions = b.changes.map((c) => {
      assert.equal(c.base.kind, 'known')
      return { id: c.row.id, store: c.store, serverRevision: c.base.serverRevision + 1 }
    })
    if (!groups.some((r) => r.opId === b.opId))
      groups.push({
        opId: b.opId,
        changes: b.changes.map(({ store, row }, i) => ({
          record: { store, row },
          serverRevision: revisions[i].serverRevision,
        })),
      })
    if (state.lose) {
      state.lose = false
      throw new TypeError('Lost reply')
    }
    if (state.missing) revisions.shift()
    return Response.json({
      ownerId: state.mismatch ? 'other' : ownerId,
      opId: b.opId,
      revisions,
      serverTime: demoStart,
    })
  }
  return { groups, bodies, state }
}

test('A07 · lost paid reply, owner switch, explicit unlock, identical retry and one receipt', async (t) => {
  const key = config()
  const repo = await workspace(t, key)
  const { groups, bodies, state } = service(t, key.ownerId)
  const form = {
    ...resultForm(repo.getSnapshot()),
    clientName: 'Synthetic',
    rate: '7500',
    signed: true,
    paid: true,
  }
  const receipt = await repo.commit((s) => applyResult(s, form), { kind: 'paid' })
  assert.equal(receipt.feedback, 'paid')
  state.lose = true
  const failure = await syncNow(repo)
  assert.equal(failure.state, 'offline')
  assert.equal(failure.pending, 1)
  assert.equal(groups.length, 1)
  const frozen = (await queue(repo.db).get(receipt.opId))!
  assert.equal(frozen.state, 'retry')
  assert.ok(frozen.nextAttemptAt)
  state.account = 'different'
  assert.equal((await syncNow(repo, true)).state, 'auth')
  assert.equal(repo.active, false)
  await assert.rejects(openDurableKey(key, false, undefined, now), /unlock/)
  const b = await workspace(t)
  assert.equal((await syncStatus(b)).pending, 0)
  assert.equal(b.getSnapshot().data.goalResults.length, 0)
  b.close()
  state.account = key.ownerId
  const original = await openDurableKey(key, true, undefined, now)
  assert.equal(original.getSnapshot().data.goalResults.length, 1)
  assert.equal((await syncNow(original, true)).state, 'synced')
  assert.equal(groups.length, 1)
  assert.equal(bodies.length, 2)
  assert.equal(bodies[0], bodies[1])
  assert.equal(await original.db.commits.count(), 1)
  assert.equal(await original.db.goalResults.count(), 1)
  assert.equal((await queue(original.db).get(receipt.opId))?.attempts, 2)
  original.close()
})

test('A07/A09 · predecessor tails, pagination, expired cursor rescan, competing tab and abandoned lease', async (t) => {
  const key = config()
  const repo = await workspace(t, key)
  const other = await openDurableKey(key, false, undefined, now)
  const { groups, bodies, state } = service(t, key.ownerId)
  const a = await repo.commit((s) => {
    s.capacity = 1
  })
  const b = await repo.commit((s) => {
    s.capacity = 2
  })
  const tail = await queue(repo.db).get(b.opId)
  assert.deepEqual(tail?.dependencies, [a.opId])
  assert.deepEqual(tail?.batch.changes[0].base, { kind: 'after', opId: a.opId })
  await repo.db.senderLeases.put({
    ...makeRow(key.ownerId, key.ownerId, demoStart, 'old'),
    holderId: 'other',
    epoch: 4,
    expiresAt: new Date(Date.now() + 30000).toISOString(),
  })
  assert.equal((await syncNow(repo, true)).pending, 2)
  assert.equal(bodies.length, 0)
  await repo.db.senderLeases.update(key.ownerId, { expiresAt: new Date(Date.now() - 1).toISOString() })
  await queue(repo.db).update(a.opId, { state: 'sending', leaseEpoch: 4, attempts: 1 })
  await Promise.all([syncNow(repo), syncNow(other)])
  assert.equal(bodies.length, 2)
  assert.equal(groups.length, 2)
  assert.equal(JSON.parse(bodies[1]).batch.changes[0].base.serverRevision, 1)
  assert.equal((await repo.db.senderLeases.get(key.ownerId))?.epoch, 5)
  assert.equal((await heads(repo.db).get(ref('plannerExtensions', 'capacity')))?.pendingTailId, null)
  state.expired = true
  assert.equal((await syncNow(repo)).state, 'synced')
  assert.equal(state.expired, false)
  assert.equal(await repo.db.commits.count(), 2)
  assert.equal((await repo.db.workspaces.get(key.ownerId))?.pullCursor, '2')
  assert.equal(bodies.length, 2)
  other.close()
})

test('Incomplete acknowledgement preserves unresolved batch, response cannot clear a newer edit', async (t) => {
  const key = config(),
    repo = await workspace(t, key)
  const { state, groups } = service(t, key.ownerId)
  state.missing = true
  const a = await repo.commit((s) => {
    s.capacity = 1
  })
  const status = await syncNow(repo, true)
  assert.equal(status.pending, 1)
  const b = await repo.commit((s) => {
    s.capacity = 2
  })
  assert.equal((await heads(repo.db).get(ref('plannerExtensions', 'capacity')))?.pendingTailId, b.opId)
  state.missing = false
  assert.equal((await syncNow(repo, true)).pending, 0)
  assert.equal((await queue(repo.db).get(a.opId))?.attempts, 2)
  assert.equal((await queue(repo.db).get(b.opId))?.attempts, 1)
  assert.equal(groups.length, 2)
  assert.equal(repo.getSnapshot().capacity, 2)
})

test('Linked import compares both plans, rejects a stale review and preserves all source identities on device', async (t) => {
  const local = await workspace(t, config('local'))
  const linked = await workspace(t)
  const { groups } = service(t, linked.getSnapshot().ownerId)
  assert.equal((await compareLink(local, linked)).canImport, false)
  assert.equal((await syncNow(linked)).state, 'synced')
  const first = await compareLink(local, linked)
  assert.equal(first.differences, 0)
  assert.equal(first.duplicates, first.localRows)
  assert.equal(first.canImport, true)
  await local.commit((s) =>
    saveEntry(s, {
      title: 'Synthetic',
      action: 'audit',
      kind: 'task',
      pillar: 'lais',
      busy: true,
      notes: '',
      timing: draftTiming('2027-05-05', 1020, 25),
      heavy: false,
    }),
  )
  await assert.rejects(importLocal(local, linked, first), /Review/)
  const plan = await compareLink(local, linked)
  assert.ok(plan.localRows > plan.linkedRows)
  await importLocal(local, linked, plan)
  assert.notEqual(linked.getSnapshot().data.entries[0].id, local.getSnapshot().data.entries[0].id)
  assert.equal(linked.getSnapshot().data.occurrences[0].entryId, linked.getSnapshot().data.entries[0].id)
  assert.equal(await local.db.outbox.count(), 0)
  assert.equal((await syncStatus(linked)).pending, 1)
  assert.equal((await compareLink(local, linked)).canImport, false)
  assert.equal((await syncNow(linked)).state, 'synced')
  assert.equal(groups.length, 1)
  assert.equal(JSON.stringify(groups).includes(local.getSnapshot().ownerId), false)
})

test('A07 · stale bases preserve both versions, block delivery and retain the disputed amount untouched', async (t) => {
  const repo = await workspace(t)
  const owner = repo.getSnapshot().ownerId
  const { groups, state } = service(t, owner)
  await repo.commit((s) => {
    s.capacity = 1
  })
  assert.equal((await syncNow(repo)).state, 'synced')
  await repo.commit((s) => {
    s.capacity = 2
  })
  const opId = identity()
  const ext = await repo.db.plannerExtensions.get('capacity')
  const remote = { ...ext!, lastOpId: opId, value: 8 }
  groups.push({ opId, changes: [{ record: { store: 'plannerExtensions', row: remote }, serverRevision: 2 }] })
  state.stale = true
  const status = await syncNow(repo)
  assert.equal(status.state, 'conflict')
  assert.ok(status.conflicts > 0)
  assert.equal(repo.getSnapshot().capacity, 2)
  const conflict = (await repo.db.conflicts.toArray())[0]
  assert.equal(canon(conflict.remote?.row), canon(remote))
  assert.equal(canon(conflict.local?.row), canon(ext))
  await assert.rejects(
    repo.commit((s) => {
      s.capacity = 4
    }),
    /review/,
  )
  state.expired = true
  assert.equal((await syncNow(repo, true)).pending, 1)
  assert.equal(state.expired, false)
  assert.equal(await repo.db.conflicts.count(), 1)
})

test('A07 · independent remote change and cursor are committed together, a foreign row is rejected before either', async (t) => {
  const repo = await workspace(t)
  const owner = repo.getSnapshot().ownerId
  const { groups } = service(t, owner)
  const row = { ...makeRow(owner, 'capacity', demoStart, identity()), value: 6 }
  groups.push({
    opId: row.lastOpId,
    changes: [{ record: { store: 'plannerExtensions', row }, serverRevision: 1 }],
  })
  assert.equal((await syncNow(repo, true)).state, 'synced')
  assert.equal(repo.getSnapshot().capacity, 6)
  const wrong = { ...row, ownerId: 'someone-else', lastOpId: identity(), value: 7 }
  groups.push({
    opId: wrong.lastOpId,
    changes: [{ record: { store: 'plannerExtensions', row: wrong }, serverRevision: 2 }],
  })
  assert.equal((await syncNow(repo, true)).state, 'offline')
  assert.equal(repo.getSnapshot().capacity, 6)
  assert.equal((await repo.db.workspaces.get(owner))?.pullCursor, '1')
  assert.equal(await repo.db.commits.count(), 1)
})

test('A v1 unsent payload survives migration and precedes the first extension snapshot', async (t) => {
  const key = config(),
    owner = key.ownerId
  const db = await openPlanner(key, now)
  const op = identity()
  const head = makeRow(owner, 'prior-head', now(), op)
  const settings = (await db.settings.get(owner))!
  const changed = { ...settings, revision: 2, haptics: true, lastOpId: op }
  await db.settings.put(changed)
  await db.workspaces.update(owner, { syncEnabled: true, nextSequence: 2, revision: 2, lastOpId: op })
  await db.remoteHeads.put({
    ...head,
    store: 'settings',
    recordId: owner,
    serverRevision: 1,
    localRevisionAtAck: 1,
    pendingTailId: op,
    lastRemoteOpId: settings.lastOpId,
  })
  await db.outbox.put({
    ...makeRow(owner, op, now(), op),
    sequence: 1,
    dependencies: [],
    state: 'retry',
    attempts: 1,
    leaseEpoch: null,
    lastFailure: 'network',
    acknowledgedAt: null,
    nextAttemptAt: null,
    batch: {
      protocol: 1,
      ownerId: owner,
      deviceId: key.deviceId,
      opId: op,
      requiredMediaIds: [],
      changes: [
        { store: 'settings', row: changed, intent: 'put', base: { kind: 'known', serverRevision: 1 } },
      ],
    },
  })
  const original = (await db.outbox.get(op))!.batch
  db.close()
  const repo = await workspace(t, key)
  const { bodies } = service(t, owner, true)
  assert.equal(repo.preferences.haptics, true)
  assert.deepEqual((await queue(repo.db).get(op))!.batch, original)
  const edit = await repo.commit((s) => {
    s.capacity = 3
  })
  const snapshot = (await queue(repo.db).get(edit.opId))!
  assert.ok(snapshot.batch.snapshot)
  assert.deepEqual(snapshot.dependencies, [op])
  assert.equal(snapshot.batch.changes.filter((c) => c.store === 'plannerExtensions').length, 5)
  assert.equal(
    snapshot.batch.changes.some((c) => c.store === 'settings'),
    false,
  )
  assert.equal((await syncNow(repo, true)).state, 'synced')
  assert.deepEqual(JSON.parse(bodies[0]).batch, original)
  assert.equal(JSON.parse(bodies[1]).batch.snapshot, true)
  assert.equal((await heads(repo.db).get(ref('settings', owner)))?.serverRevision, 2)
})

test('A07 · a suspended sender cannot overwrite the later acknowledgement after another tab takes over', async (t) => {
  const key = config()
  const first = await workspace(t, key)
  const second = await openDurableKey(key, false, undefined, now)
  const { bodies, groups } = service(t, key.ownerId)
  const send = globalThis.fetch
  const before = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  let suspended = true
  globalThis.fetch = async (url, options) => {
    const response = await send(url, options)
    if (suspended && options?.body && JSON.parse(String(options.body)).action === 'push') {
      suspended = false
      before.resolve()
      await release.promise
    }
    return response
  }
  const a = await first.commit((s) => {
    s.capacity = 3
  })
  const flight = syncNow(first)
  await before.promise
  const b = await first.commit((s) => {
    s.capacity = 4
  })
  const record = ref('plannerExtensions', 'capacity')
  assert.equal((await heads(first.db).get(record))?.pendingTailId, b.opId)
  await first.db.senderLeases.update(key.ownerId, { expiresAt: new Date(Date.now() - 1).toISOString() })
  try {
    assert.equal((await syncNow(second, true)).state, 'synced')
    assert.equal((await heads(first.db).get(record))?.lastRemoteOpId, b.opId)
  } finally {
    release.resolve()
    await flight
    second.close()
  }
  assert.equal(bodies[0], bodies[1])
  assert.equal(bodies.length, 3)
  assert.deepEqual(
    groups.map((g) => g.opId),
    [a.opId, b.opId],
  )
  assert.equal((await heads(first.db).get(record))?.serverRevision, 2)
  assert.equal((await heads(first.db).get(record))?.lastRemoteOpId, b.opId)
  assert.equal((await heads(first.db).get(record))?.pendingTailId, null)
  assert.equal((await syncStatus(first)).state, 'synced')
  assert.equal(await first.db.commits.count(), 2)
})

test('A08 · photo and thumbnail commit atomically and the metadata waits for verified transfer', async (t) => {
  const key = config(),
    repo = await workspace(t, key)
  const { bodies } = service(t, key.ownerId)
  const request = globalThis.fetch
  const op = identity(),
    id = identity()
  const img = (await import('sharp')).default
  const jpeg = await img({ create: { width: 32, height: 16, channels: 3, background: '#705AFC' } })
    .jpeg()
    .toBuffer()
  const bytes = new Blob([Uint8Array.from(jpeg)], { type: 'image/jpeg' })
  const digest = await sha(bytes)
  const base = makeRow(key.ownerId, id, demoStart, op)
  const meta = {
    ...base,
    mime: 'image/jpeg' as const,
    widthPx: 32,
    heightPx: 16,
    byteLength: bytes.size,
    sha256: digest,
    privatePath: key.ownerId + '/' + id + '.jpg',
  }
  const media = {
    full: { ...base, bytes },
    thumbnail: { ...base, bytes, sourceSha256: digest, widthPx: 32, heightPx: 16 },
  }
  const command = repo.prepare(
    (d) => {
      d.data.boardMedia.push(meta)
      d.data.boardItems.push({
        ...makeRow(key.ownerId, identity(), demoStart, op),
        month: '2027-05',
        frame: { cx: 0.5, cy: 0.5, width: 0.5, height: 0.25 },
        rotationDeg: 17,
        layer: 0,
        kind: 'photo',
        mediaId: id,
        crop: { focalX: 0, focalY: 0, zoom: 1.5 },
        alt: 'Synthetic colour',
      })
    },
    { opId: op },
  )
  const fail = () => {
    throw new DOMException('Synthetic quota', 'QuotaExceededError')
  }
  repo.db.boardThumbnails.hook('creating', fail)
  await assert.rejects(repo.commitPrepared(command, { media }), /quota/)
  repo.db.boardThumbnails.hook('creating').unsubscribe(fail)
  for (const table of [
    repo.db.boardMedia,
    repo.db.boardItems,
    repo.db.boardBlobs,
    repo.db.outbox,
    repo.db.commits,
  ])
    assert.equal(await table.count(), 0)
  await repo.commitPrepared(command, { media })
  assert.equal(await sha((await repo.readMedia(id))!), digest)
  assert.equal(await sha((await repo.readMedia(id, true))!), digest)
  const stages: string[] = []
  let held = true
  globalThis.fetch = async (url, options) => {
    const body = options?.body && JSON.parse(String(options.body))
    if (body?.action?.startsWith('media')) {
      stages.push(body.action)
      if (body.action === 'mediaStart')
        return Response.json({ ready: false, parts: {}, chunkSize: 512 * 1024, transfer: 'synthetic' })
      if (body.action === 'mediaChunk') {
        if (held) {
          held = false
          return Response.json({ error: 'retry' }, { status: 503 })
        }
        assert.equal(body.sha256, digest)
        return Response.json({ index: body.index, sha256: digest })
      }
      if (body.action === 'mediaFinish') return Response.json({ ready: true, transfer: 'synthetic' })
    }
    if (body?.action === 'push') stages.push('push')
    return request(url, options)
  }
  assert.equal((await syncNow(repo)).state, 'offline')
  assert.equal(bodies.length, 0)
  assert.equal((await repo.db.boardTransfers.get(id))?.state, 'failed')
  assert.equal((await syncNow(repo, true)).state, 'synced')
  assert.deepEqual(stages, ['mediaStart', 'mediaChunk', 'mediaStart', 'mediaChunk', 'mediaFinish', 'push'])
  assert.equal((await repo.db.boardTransfers.get(id))?.state, 'complete')
  assert.equal(bodies.length, 1)
  assert.equal(bodies[0].includes('bytes'), false)
  assert.equal(repo.getSnapshot().data.boardItems[0].rotationDeg, 17)
  assert.equal(await repo.db.commits.count(), 1)
})

test('A07 · a renewal waits for an unacknowledged agreement while independent work can sync', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(demoStart) })
  const repo = await workspace(t)
  const owner = repo.getSnapshot().ownerId
  const { state, bodies } = service(t, owner)
  await repo.commit((s) => {
    s.capacity = 1
  })
  assert.equal((await syncNow(repo)).state, 'synced')
  const form = {
    ...resultForm(repo.getSnapshot()),
    clientName: 'Synthetic A',
    rate: '7500',
    signed: true,
    paid: true,
  }
  const paid = await repo.commit((s) => applyResult(s, form))
  state.lose = true
  assert.equal((await syncNow(repo)).state, 'offline')
  const renewal = { ...resultForm(repo.getSnapshot(), 'renew'), sequence: '2' }
  const later = await repo.commit((s) => applyResult(s, renewal))
  const independent = await repo.commit((s) => {
    s.capacity = 2
  })
  assert.deepEqual((await queue(repo.db).get(later.opId))?.dependencies, [paid.opId])
  assert.equal((await syncNow(repo)).pending, 2)
  assert.deepEqual(
    bodies.slice(1).map((body) => JSON.parse(body).batch.opId),
    [paid.opId, independent.opId],
  )
  assert.equal((await syncNow(repo, true)).state, 'synced')
  assert.deepEqual(
    bodies.slice(-2).map((body) => JSON.parse(body).batch.opId),
    [paid.opId, later.opId],
  )
})

test('A07 · colliding offline agreement numbers retain both groups, hold dependent churn and accept unrelated updates', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(demoStart) })
  const repo = await workspace(t)
  const owner = repo.getSnapshot().ownerId
  const { state, groups } = service(t, owner)
  await repo.commit((s) => {
    s.capacity = 1
  })
  assert.equal((await syncNow(repo)).state, 'synced')
  const form = {
    ...resultForm(repo.getSnapshot()),
    clientName: 'Synthetic A',
    rate: '7500',
    signed: true,
    paid: true,
  }
  const remote = repo.prepare((s) =>
    applyResult(s, {
      ...form,
      clientName: 'Synthetic B',
      reference: 'LA001',
      rate: '5000',
    }),
  )
  const remoteRows = remote.next.data
  const paid = await repo.commit((s) => applyResult(s, form))
  const localAgreement = repo.getSnapshot().data.agreements[0]
  const churnOp = identity()
  const churn = {
    ...makeRow(owner, identity(), now(), churnOp),
    date: '2027-05-05',
    kind: 'churn',
    sequence: 2,
    agreementId: remoteRows.agreements[0].id,
    clientId: remoteRows.clients[0].id,
  }
  const capacityOp = identity()
  const capacity = { ...makeRow(owner, 'capacity', now(), capacityOp), revision: 3, value: 4 }
  groups.push(
    {
      opId: remote.opId,
      changes: (['clients', 'agreements', 'goalResults'] as const).map((store) => ({
        record: { store, row: remoteRows[store][0] },
        serverRevision: 1,
      })),
    },
    { opId: churnOp, changes: [{ record: { store: 'goalResults', row: churn }, serverRevision: 1 }] },
    {
      opId: capacityOp,
      changes: [{ record: { store: 'plannerExtensions', row: capacity }, serverRevision: 2 }],
    },
  )
  state.stale = true
  const result = await syncNow(repo)
  assert.equal(result.state, 'conflict')
  assert.equal((await repo.db.workspaces.get(owner))?.pullCursor, '4')
  assert.equal(repo.getSnapshot().capacity, 4)
  assert.equal(repo.getSnapshot().data.goalResults.length, 1)
  assert.equal(repo.getSnapshot().data.clients.length, 1)
  const conflicts = await repo.db.conflicts.toArray()
  assert.equal(conflicts.length, 4)
  const duplicate = conflicts.find((c) => c.store === 'agreements')!
  assert.equal(duplicate.local?.row.id, localAgreement.id)
  assert.equal(duplicate.remote?.row.id, remoteRows.agreements[0].id)
  assert.equal(duplicate.localOperationId, paid.opId)
  assert.equal(duplicate.cause, 'duplicate')
  assert.equal((await queue(repo.db).get(paid.opId))?.state, 'conflict')
  const related = { ...resultForm(repo.getSnapshot(), 'renew'), sequence: '2' }
  await assert.rejects(
    repo.commit((s) => applyResult(s, related)),
    /review/,
  )
  state.expired = true
  assert.equal((await syncNow(repo, true)).state, 'conflict')
  assert.equal(await repo.db.conflicts.count(), 4)
  assert.equal((await repo.db.workspaces.get(owner))?.pullCursor, '4')
})

test('A07 · reject unsolicited fields before storing either the remote row or its cursor', async (t) => {
  const repo = await workspace(t)
  const owner = repo.getSnapshot().ownerId
  const { groups } = service(t, owner)
  const extra = {
    ...makeRow(owner, identity(), now(), identity()),
    displayName: 'Synthetic',
    rawText: 'TRANSIENT_ONLY',
  }
  groups.push({
    opId: extra.lastOpId,
    changes: [{ record: { store: 'clients', row: extra }, serverRevision: 1 }],
  })
  assert.equal((await syncNow(repo)).state, 'offline')
  assert.equal(await repo.db.clients.count(), 0)
  assert.equal(await repo.db.commits.count(), 0)
  assert.equal((await repo.db.workspaces.get(owner))?.pullCursor, null)
})

test('A08 · a later removal cannot change the immutable photo transfer awaiting delivery', async (t) => {
  const k = config()
  const repo = await workspace(t, k)
  const { bodies } = service(t, k.ownerId)
  const id = identity(),
    opId = identity()
  const sharp = (await import('sharp')).default
  const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123456' } })
    .jpeg()
    .toBuffer()
  const bytes = new Blob([Uint8Array.from(jpeg)], { type: 'image/jpeg' })
  const sha256 = await sha(bytes)
  const base = makeRow(k.ownerId, id, now(), opId)
  const photo = {
    ...base,
    mime: 'image/jpeg' as const,
    widthPx: 8,
    heightPx: 8,
    byteLength: bytes.size,
    sha256,
    privatePath: k.ownerId + '/' + id + '.jpg',
  }
  await repo.commit(
    (d) => {
      d.data.boardMedia.push(photo)
      d.data.boardItems.push({
        ...makeRow(k.ownerId, identity(), now(), opId),
        month: '2027-05',
        frame: { cx: 0.5, cy: 0.5, width: 0.5, height: 0.5 },
        rotationDeg: 0,
        layer: 0,
        kind: 'photo',
        mediaId: id,
        crop: { focalX: 0.5, focalY: 0.5, zoom: 1 },
        alt: 'Synthetic',
      })
    },
    {
      opId,
      media: {
        full: { ...base, bytes },
        thumbnail: { ...base, bytes, widthPx: 8, heightPx: 8, sourceSha256: sha256 },
      },
    },
  )
  await repo.commit((d) => {
    for (const row of [d.data.boardItems[0], d.data.boardMedia[0]]) {
      row.lastOpId = d.opId
      row.deletedAt = d.now
      row.revision++
    }
  })
  const send = globalThis.fetch
  let staged
  globalThis.fetch = async (url, options) => {
    const body = options?.body && JSON.parse(String(options.body))
    if (body?.action === 'mediaStart') {
      staged = body.meta
      return Response.json({ ready: true })
    }
    return send(url, options)
  }
  assert.equal((await syncNow(repo)).state, 'synced')
  assert.deepEqual(staged, photo)
  assert.equal(bodies.length, 2)
  assert.equal((await repo.db.boardMedia.get(id))?.deletedAt, now())
  assert.equal((await heads(repo.db).get(ref('boardMedia', id)))?.serverRevision, 2)
})

test('A07 · a competing sender cannot postpone revocation or disclose a pending change', async (t) => {
  const key = config()
  const repo = await workspace(t, key)
  const { bodies, state } = service(t, key.ownerId)
  await repo.commit((s) => { s.capacity = 4 })
  await repo.db.senderLeases.put({
    ...makeRow(key.ownerId, key.ownerId, demoStart, 'peer'),
    holderId: 'other',
    epoch: 7,
    expiresAt: new Date(Date.now() + 30_000).toISOString(),
  })
  state.account = identity()
  assert.equal((await syncNow(repo, true)).state, 'auth')
  assert.equal(repo.active, false)
  assert.equal(bodies.length, 0)
  const same = await openDurableKey(key, true, undefined, now)
  try {
    assert.equal((await syncStatus(same)).pending, 1)
    assert.equal((await same.db.senderLeases.get(key.ownerId))?.epoch, 8)
  } finally {
    same.close()
  }
})
