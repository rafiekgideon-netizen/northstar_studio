import 'fake-indexeddb/auto'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Dexie } from 'dexie'
import { makeRow, openPlanner } from '@/db/planner-db'
import { DurableDatabase, readSession } from '@/session/durable-data'
import { decode, fingerprint } from '@/features/recovery/codec'
import { inspect, exportBackup, previewRestore, readPortable, rekey } from '@/features/recovery/portable'
import { applyRestore, latestPoint, manualRollback, verifyInterrupted } from '@/features/recovery/restore'
import { cleanupTemporaryDatabases, temporaryId } from '@/features/recovery/temporary'
import type { BoardNote, Workspace } from '@/types/planner'
import { fixtureExport } from '../tests/backup-support'
const at = '2026-12-17T12:00:00.000Z'
const workspace = (ownerId: string, mode: Workspace['mode'] = 'local') => ({
  ownerId,
  deviceId: 'synthetic-device',
  mode,
  purpose: 'planner' as const,
})
async function setup(t: TestContext, mode: Workspace['mode'] = 'local') {
  const db = new DurableDatabase(workspace(crypto.randomUUID(), mode))
  await db.open()
  t.after(() => db.delete())
  const { ownerId } = db.workspace
  const note: BoardNote = {
    ...makeRow(ownerId, 'note', at, 'note-op'),
    kind: 'note',
    text: 'Synthetic',
    month: '2027-04',
    rotationDeg: 17,
    layer: 0,
    frame: { cx: 0.2, cy: 0.2, width: 0.37, height: 0.4 },
  }
  await db.boardItems.add(note)
  const { json } = await exportBackup(db)
  await db.boardItems.delete('note')
  return { db, json, ownerId, note }
}
const confirmed = { confirm: true }
test('Recovery · strict v1 fixture upgrade retains settings and fills absent baseline slots', async (t) => {
  const db = await openPlanner(workspace(crypto.randomUUID()))
  t.after(() => db.delete())
  const b = await fixtureExport(db, at)
  const upgraded = await inspect(JSON.stringify(b))
  assert.equal(upgraded.data.counts.budgetMonths, 12)
  assert.equal(upgraded.data.extensions.length, 5)
  assert.equal(upgraded.data.rows.settings[0].id, db.workspace.ownerId)
})
test('Recovery · untrusted inputs fail before writes including validly resealed invalid data', async (t) => {
  const { db, json } = await setup(t)
  const before = await readSession(db)
  await assert.rejects(inspect(json.replace('Synthetic', 'Altered')))
  for (const tamper of [
    (x: ReturnType<typeof JSON.parse>) => {
      x.rows.entries = [{}]
    },
    (x: ReturnType<typeof JSON.parse>) => {
      x.rows.boardItems.push(x.rows.boardItems[0])
      x.counts.boardItems++
    },
    (x: ReturnType<typeof JSON.parse>) => {
      x.rows.settings[0].ownerId = 'different'
    },
    (x: ReturnType<typeof JSON.parse>) => {
      x.rows.budgetMonths[0].openingCashCents = 0.01
    },
    (x: ReturnType<typeof JSON.parse>) => {
      x.rows.budgetMonths[0].createdAt = '2027-02-29T15:00:00.000Z'
    },
    (x: ReturnType<typeof JSON.parse>) => {
      x.rows.budgetMonths[0].openingCashCents = Number.MAX_SAFE_INTEGER + 1
    },
    (x: ReturnType<typeof JSON.parse>) => {
      x.extensions[0].rawPrompt = 'secret'
    },
    (x: ReturnType<typeof JSON.parse>) => {
      x.rows.workspaces = []
    },
    (x: ReturnType<typeof JSON.parse>) => {
      x.rows.settings[0].preferredCategoryId = 'missing'
    },
    (x: ReturnType<typeof JSON.parse>) => {
      x.rows.boardItems[0].rotationDeg = 280
    },
    (x: ReturnType<typeof JSON.parse>) => {
      x.rows.boardItems[0].text = ' '.repeat(65537)
    },
    (x: ReturnType<typeof JSON.parse>) => {
      x.rows.boardItems[0].frame.width = -1
    },
    (x: ReturnType<typeof JSON.parse>) => {
      x.assets = [{ mediaId: 'missing', base64: 'AA==', sha256: 'bogus' }]
    },
  ]) {
    const bad = JSON.parse(json)
    tamper(bad)
    bad.contentSha256 = await fingerprint(bad)
    await assert.rejects(previewRestore(db, JSON.stringify(bad)))
  }
  assert.deepEqual((await readSession(db)).data, before.data)
  assert.equal(await db.recoveryPoints.count(), 0)
})
test('Recovery · additions retain unmatched rows, stale or altered previews and unconfirmed writes fail', async (t) => {
  const { db, json, note, ownerId } = await setup(t)
  await db.boardItems.add({ ...note, id: 'keep' })
  const plan = await previewRestore(db, json)
  assert.equal(plan.retained, 1)
  await assert.rejects(applyRestore(db, plan, { confirm: false }))
  const modified = structuredClone(plan)
  Object.assign(modified.data.rows.boardItems[0], { text: 'different' })
  await assert.rejects(applyRestore(db, modified, confirmed))
  await db.workspaces.update(ownerId, { revision: 2 })
  await assert.rejects(applyRestore(db, plan, confirmed))
  const latest = await previewRestore(db, json)
  const id = await applyRestore(db, latest, confirmed)
  assert.equal(await db.boardItems.count(), 2)
  assert.equal(await db.commits.count(), 1)
  await manualRollback(db, id)
  assert.deepEqual(await db.boardItems.toCollection().primaryKeys(), ['keep'])
  assert.equal(await db.commits.count(), 0)
})
test('Recovery · other owners require approval and re-key every record link', async (t) => {
  const { ownerId, json } = await setup(t)
  const { db } = await setup(t)
  const plan = await previewRestore(db, json)
  await assert.rejects(applyRestore(db, plan, confirmed))
  await assert.rejects(applyRestore(db, plan, { ...confirmed, importOwner: 'wrong' }))
  await applyRestore(db, plan, { ...confirmed, importOwner: ownerId })
  const data = await readSession(db)
  assert.equal(data.data.boardItems.length, 1)
  assert.notEqual(data.data.boardItems[0].id, 'note')
  assert.equal(data.data.boardItems[0].ownerId, db.workspace.ownerId)
  const again = await previewRestore(db, json)
  assert.equal(again.added, 0)
  assert.equal(again.differences, 0)
  const b = await rekey((await readPortable(db)).backup, 'another-linked')
  assert.equal((await decode(JSON.stringify(b))).sourceOwner, 'another-linked')
})
test('A08 · quota abort preserves pending work, receipts, cursor and local contents', async (t) => {
  const { db, json, ownerId } = await setup(t, 'linked')
  const row = makeRow(ownerId, 'pending', at, 'pending')
  await db.workspaces.update(ownerId, { pullCursor: 'test-cursor', nextSequence: 2, syncEnabled: true })
  await db.commits.add({ ...row, source: 'manual', changes: [], reversesId: null, requestDigest: 'test' })
  await db.outbox.add({
    ...row,
    sequence: 1,
    state: 'pending',
    dependencies: [],
    attempts: 0,
    nextAttemptAt: null,
    leaseEpoch: null,
    lastFailure: null,
    acknowledgedAt: null,
    batch: {
      protocol: 1,
      ownerId,
      deviceId: 'synthetic-device',
      opId: row.id,
      requiredMediaIds: [],
      changes: [],
    },
  })
  const before = await db.outbox.toArray()
  const plan = await previewRestore(db, json)
  const quota = () => {
    throw new DOMException('Simulated quota', 'QuotaExceededError')
  }
  db.recoveryPoints.hook('creating', quota)
  await assert.rejects(applyRestore(db, plan, confirmed))
  db.recoveryPoints.hook('creating').unsubscribe(quota)
  assert.equal((await db.assertReady(ownerId)).pullCursor, 'test-cursor')
  assert.equal(await db.boardItems.count(), 0)
  assert.deepEqual(await db.outbox.toArray(), before)
  const fail = () => {
    throw Error('simulated write failure')
  }
  db.boardItems.hook('creating', fail)
  await assert.rejects(applyRestore(db, plan, confirmed), /recovered/)
  db.boardItems.hook('creating').unsubscribe(fail)
  assert.equal(await db.boardItems.count(), 0)
  assert.deepEqual(await db.outbox.toArray(), before)
  assert.equal(await db.commits.count(), 1)
  const retry = await previewRestore(db, json)
  const id = await applyRestore(db, retry, confirmed)
  assert.equal((await db.workspaces.get(ownerId))?.access, 'review')
  await manualRollback(db, id)
  assert.deepEqual(await db.outbox.toArray(), before)
  assert.equal((await db.assertReady(ownerId)).pullCursor, 'test-cursor')
})
test('A08 · committed verification interruption resumes on reopen, corrupt state rolls back', async (t) => {
  for (const damaged of [false, true]) {
    const { db, json, ownerId } = await setup(t)
    const plan = await previewRestore(db, json)
    const id = await applyRestore(db, plan, confirmed)
    await db.transaction('rw', db.tables, async () => {
      await db.workspaces.update(ownerId, { access: 'restoring' })
      await db.recoveryPoints.update(id, { state: 'verifying' })
      if (damaged) await db.boardItems.delete('note')
    })
    db.close()
    await db.open()
    await assert.rejects(db.assertReady(ownerId))
    await verifyInterrupted(db)
    assert.equal((await db.assertReady(ownerId)).access, 'ready')
    assert.equal(await db.boardItems.count(), damaged ? 0 : 1)
    assert.equal(!!(await latestPoint(db)), !damaged)
  }
})
test('A10 · only abandoned transient workspaces are eligible for cleanup', async (t) => {
  const { db } = await setup(t)
  const abandoned = new DurableDatabase({ ...workspace(temporaryId()), purpose: 'diagnostics' })
  await abandoned.open()
  abandoned.close()
  const later = Date.now() + 7200000
  t.mock.method(Date, 'now', () => later)
  await cleanupTemporaryDatabases()
  assert.ok(await Dexie.exists(db.name))
  assert.equal(await Dexie.exists(abandoned.name), false)
})

test('A10 · Diagnostics run twice, cancel during a disposable transaction, keep planner untouched', async (t) => {
  const { runDiagnostics } = await import('@/features/recovery/diagnostics')
  const { db, note } = await setup(t)
  await db.boardItems.add(note)
  const before = await readSession(db)
  const clean = async () =>
    assert.deepEqual(
      (await Dexie.getDatabaseNames()).filter((n) => n.includes(':diagnostics:') || n.includes(':staging:')),
      [],
    )
  for (let i = 0; i < 2; i++) {
    const report = await runDiagnostics(new AbortController().signal, () => {})
    for (const r of report) assert.ok(r.at && r.expected && r.observed && r.remedy)
    for (const key of ['Calendar', 'Agency', 'Household', 'Replay', 'Local storage', 'Restore failure'])
      assert.equal(report.find((r) => r.name === key)?.status, 'Passed', key)
    assert.equal(report.find((r) => r.name === 'Photo recovery')?.status, 'Unsupported')
    assert.equal(report.find((r) => r.name === 'Hosted privacy')?.status, 'Untested')
    assert.ok(!JSON.stringify(report).includes(db.workspace.ownerId))
    await clean()
  }
  const stop = new AbortController()
  await assert.rejects(
    runDiagnostics(stop.signal, (r) => {
      if (r.name === 'Local storage') stop.abort()
    }),
    { name: 'AbortError' },
  )
  await clean()
  assert.deepEqual((await readSession(db)).data, before.data)
})

test('Recovery · editable differences need explicit preference, pristine extensions keep incoming edits', async (t) => {
  const { db, note, json } = await setup(t)
  await db.boardItems.add({ ...note, text: 'Device edit', revision: 2 })
  const data = JSON.parse(json)
  const ext = data.extensions.find((r: { id: string }) => r.id === 'capacity')
  ext.value = 3
  ext.revision = 2
  ext.lastOpId = 'edit'
  data.contentSha256 = await fingerprint(data)
  const file = JSON.stringify(data)
  const preview = await previewRestore(db, file)
  assert.equal(preview.conflicts.boardItems, 1)
  assert.equal(preview.changes.length, 1)
  await applyRestore(db, preview, confirmed)
  assert.equal((await readSession(db)).capacity, 3)
  assert.equal(((await db.boardItems.get('note')) as BoardNote).text, 'Device edit')
  await applyRestore(db, await previewRestore(db, file, true), confirmed)
  assert.equal(((await db.boardItems.get('note')) as BoardNote).text, 'Synthetic')
})

test('Recovery · approved statement, calendar history, exception and posting evidence survive a new owner import', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-05-05T14:55:00.000Z') })
  const { DurableRepository } = await import('@/session/durable')
  const { startReview, decide } = await import('@/features/budget/statements/review')
  const { matchIndex } = await import('@/features/budget/statements/matches')
  const { prepareReview, postStatement, reverseStatement } =
    await import('@/features/budget/statements/ledger')
  const { saveEntry } = await import('@/features/today/calendar')
  const { saveBudget } = await import('@/features/budget/commands')
  const { db, ownerId } = await setup(t)
  const destination = await setup(t)
  const repo = new DurableRepository(db, await readSession(db, '2027-05-05T14:55:00.000Z'), {
    theme: 'dark',
    haptics: false,
  })
  t.after(() => repo.close())
  const event = {
    title: 'Test span',
    kind: 'task',
    notes: '',
    busy: true,
    heavy: false,
    pillar: 'family',
    action: null,
    approved: true,
  } as const
  await repo.commit((d) => {
    saveEntry(d, {
      ...event,
      timing: { kind: 'allDay', startDate: '2027-04-30', endDate: '2027-05-02' },
      repeat: { weekdays: [5], until: '2027-05-14' },
    })
    saveBudget(d, 'budgetMonths', { ...d.data.budgetMonths[4], openingCashCents: 70000 })
  })
  await repo.commit((d) =>
    saveEntry(
      d,
      { ...event, timing: { kind: 'allDay', startDate: '2027-05-01', endDate: '2027-05-03' } },
      d.data.occurrences[0],
    ),
  )
  const session = repo.getSnapshot()
  const batch = startReview(session, {
    fingerprint: 'synthetic-lab',
    period: 'May 2027',
    pages: 1,
    account: '••••4242',
    ocrPages: [],
    rows: [
      {
        id: 'p1l2',
        page: 1,
        line: 2,
        date: '2027-05-03',
        amountCents: 65000,
        direction: 'debit',
        merchant: 'Checkers',
        currency: 'ZAR',
        reference: 'ABC123456',
        balanceCents: null,
        excerpt: 'MUST_NOT_PERSIST',
        ocr: false,
        warnings: [],
      },
    ],
    openingCents: 70000,
    closingCents: 5000,
    currency: 'ZAR',
    printedCreditCents: null,
    printedDebitCents: null,
    warnings: [],
    columns: [],
    sample: [],
    mapping: { date: -1, amount: -1, merchant: -1, debit: -1, credit: -1, reference: -1, balance: -1 },
  })
  const item = { ...batch.items[0], reuse: true }
  const reviewed = decide(session, batch, item, matchIndex(session, batch)(item), true)
  const approval = prepareReview(session, reviewed)
  await repo.commit((d) => postStatement(d, reviewed, approval), {
    opId: approval.opId,
    expectedRevision: approval.revision,
  })
  const file = await exportBackup(db)
  assert.equal(file.json.includes('MUST_NOT_PERSIST'), false)
  const plan = await previewRestore(destination.db, file.json)
  assert.equal(plan.sums.cash.find((x) => x.month === '2027-05')?.cash, 5000)
  await applyRestore(destination.db, plan, { confirm: true, importOwner: ownerId })
  const result = await readSession(destination.db)
  assert.equal(result.data.entryHistory.length, session.data.entryHistory.length)
  assert.equal(
    result.data.occurrences.some((x) => x.exception && x.startDate === '2027-05-01'),
    true,
  )
  assert.equal(result.finance.history.length, 2)
  assert.equal(result.imports.receipts[0].evidence[0].rowId, 'p1l2')
  assert.equal(result.imports.receipts[0].evidence[0].transactionId, result.data.expenses[0].id)
  assert.equal(result.imports.choices[0], result.data.expenses[0].id)
  assert.equal(result.data.goalResults.length, 0)
  assert.equal((await previewRestore(destination.db, file.json)).changes.length, 0)
  await repo.commit((d) => reverseStatement(d, approval.opId))
  const retained = await previewRestore(db, file.json)
  assert.equal(retained.changes.length, 0)
  await assert.rejects(previewRestore(db, file.json, true), /reversed/)
  assert.ok((await readSession(db)).data.expenses[0].deletedAt)
})

test('Recovery · linked review compares pending, unchanged and changed rows before sync', async (t) => {
  const { DurableRepository } = await import('@/session/durable')
  const { db, json, ownerId } = await setup(t, 'linked')
  await db.workspaces.update(ownerId, { syncEnabled: true })
  const repo = new DurableRepository(db, await readSession(db), { theme: 'dark', haptics: false })
  t.after(() => repo.close())
  await repo.commit((d) => {
    d.capacity = 4
  })
  const file = JSON.parse(json)
  const original = await db.plannerExtensions.get('finance')
  assert.ok(original)
  const finance = file.extensions.find((r: { id: string }) => r.id === 'finance')
  finance.createdAt = '2026-01-22T12:00:00.000Z'
  finance.value.labels.ownerSalary = 'Edited salary'
  file.contentSha256 = await fingerprint(file)
  const plan = await previewRestore(db, JSON.stringify(file))
  const restored = plan.data.extensions.find((r) => r.id === 'finance')
  assert.equal(restored?.createdAt, original.createdAt)
  assert.equal(restored?.revision, original.revision + 1)
  assert.equal(plan.pending, 1)
  await assert.rejects(previewRestore(db, json, true))
  await applyRestore(db, plan, confirmed)
  const point = await latestPoint(db)
  assert.ok(point?.cloud)
  assert.ok(point.cloud.alreadyQueued > 0)
  assert.equal(point.cloud.newRecords, 1)
  assert.equal(point.cloud.updates, 1)
  assert.equal(point.cloud.removals, 0)
  await assert.rejects(
    repo.commit((d) => {
      d.capacity = 5
    }),
  )
  await repo.resumeSync()
  assert.equal(await latestPoint(db), null)
  assert.equal(await db.outbox.count(), 2)
})

test('Recovery · partial media inventory identifies missing assets and rejects invented bytes', async (t) => {
  const { db, ownerId } = await setup(t)
  const media = {
    ...makeRow(ownerId, 'pending-media', at, 'add'),
    widthPx: 24,
    heightPx: 12,
    byteLength: 1,
    sha256: '0'.repeat(64),
    mime: 'image/webp',
    privatePath: null,
  } as const
  await db.boardMedia.add(media)
  const partial = await exportBackup(db)
  assert.equal(partial.partial, true)
  assert.ok(partial.name.includes('partial'))
  assert.deepEqual(partial.missingMediaIds, ['pending-media'])
  const data = (await inspect(partial.json)).data
  const linked = await rekey(data, 'target')
  assert.equal(linked.rows.boardMedia[0].privatePath, 'target/' + linked.rows.boardMedia[0].id + '.webp')
  assert.deepEqual(linked.missingMediaIds, [linked.rows.boardMedia[0].id])
  data.completeness = 'complete'
  data.missingMediaIds = []
  data.contentSha256 = await fingerprint(data)
  await assert.rejects(inspect(JSON.stringify(data)), /Missing photo list/)
  data.assets.push({ mediaId: media.id, sha256: media.sha256, base64: 'AA==' })
  data.contentSha256 = await fingerprint(data)
  await assert.rejects(inspect(JSON.stringify(data)), /Photo integrity/)
})

test('Recovery · reject a shortened or substituted seed and invisible database control characters', async (t) => {
  const { db, json } = await setup(t)
  for (const replacement of [null, 'note', 'nul']) {
    const data = JSON.parse(json)
    const ids = data.rows.seedReceipts[0].installedIds
    if (replacement === 'nul') data.rows.boardItems[0].text = 'Hidden\u0000text'
    else if (replacement) ids[ids.length - 1] = replacement
    else ids.pop()
    data.contentSha256 = await fingerprint(data)
    await assert.rejects(previewRestore(db, JSON.stringify(data)))
  }
  assert.equal(await db.recoveryPoints.count(), 0)
})

test('A08 · a photo outside the reviewed rows cannot be staged by mutating the preview', async (t) => {
  const { db, json, ownerId } = await setup(t)
  const plan = await previewRestore(db, json)
  plan.files.full.push({
    ...makeRow(ownerId, 'unrelated', at, 'wrong'),
    bytes: new Blob(['unrelated'], { type: 'image/webp' }),
  })
  await assert.rejects(applyRestore(db, plan, confirmed))
  assert.equal(await db.boardBlobs.count(), 0)
  assert.equal(await db.recoveryPoints.count(), 0)
})

test('Recovery · reject a duplicate charge across workspaces and altered financial history', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-05-05T14:55:00.000Z') })
  const { DurableRepository } = await import('@/session/durable')
  const { saveBudget } = await import('@/features/budget/commands')
  const source = await setup(t)
  const destination = await setup(t)
  for (const { db, ownerId } of [source, destination]) {
    const repo = new DurableRepository(db, await readSession(db), { theme: 'light', haptics: false })
    t.after(() => repo.close())
    await repo.commit((s) => {
      saveBudget(s, 'expenses', {
        date: '2027-05-03',
        amountCents: 65000,
        billId: null,
        merchant: 'Example',
        note: null,
        categoryId: ownerId + ':category:9',
      })
    })
  }
  const file = await exportBackup(source.db)
  await assert.rejects(previewRestore(destination.db, file.json), /purchase/)
  const value = JSON.parse(file.json)
  const history = value.extensions.find((r: { id: string }) => r.id === 'finance').value.history
  history[0].after.amountCents = 66000
  value.contentSha256 = await fingerprint(value)
  await assert.rejects(inspect(JSON.stringify(value)), /history/)
  assert.equal(await destination.db.expenses.count(), 1)
  assert.equal(await destination.db.recoveryPoints.count(), 0)
})

test('A10 · cancellation releases the disposable database even if photo decoding never returns', async (t) => {
  const { runDiagnostics } = await import('@/features/recovery/diagnostics')
  const stop = new AbortController()
  const browser = {
    document: {
      createElement: () => ({
        getContext: () => ({ fillRect() {} }),
        toBlob: (done: (b: Blob) => void) =>
          done(new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' })),
      }),
    },
    createImageBitmap: () => {
      queueMicrotask(() => stop.abort())
      return new Promise<never>(() => {})
    },
  }
  for (const [key, value] of Object.entries(browser)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const timeout = AbortSignal.timeout(2_000)
  const run = runDiagnostics(stop.signal, () => {})
  await assert.rejects(
    Promise.race([
      run,
      new Promise<never>((_, reject) => {
        timeout.addEventListener('abort', () => reject(Error('Cancellation stalled')), { once: true })
      }),
    ]),
    { name: 'AbortError' },
  )
  assert.deepEqual(
    (await Dexie.getDatabaseNames()).filter((n) => n.includes(':diagnostics:')),
    [],
  )
})

test('A08 · an interrupted verification with a damaged rollback image remains locked', async (t) => {
  const { db, json, ownerId } = await setup(t)
  const id = await applyRestore(db, await previewRestore(db, json), confirmed)
  await db.transaction('rw', db.tables, async () => {
    await db.workspaces.update(ownerId, { access: 'restoring' })
    await db.recoveryPoints.update(id, { state: 'verifying', image: new Blob(['broken']) })
  })
  db.close()
  await db.open()
  await assert.rejects(verifyInterrupted(db), /Rollback copy failed/)
  await assert.rejects(db.assertReady(ownerId))
  assert.equal((await db.recoveryPoints.get(id))?.state, 'verifying')
})

test('A08 · embedded metadata and a forged photo size are rejected before browser decode', async (t) => {
  const { db, ownerId } = await setup(t)
  const { sha, base64 } = await import('@/features/recovery/codec')
  const { backup } = await readPortable(db)
  for (const [n, bytes] of [
    new Uint8Array([255, 216, 255, 225, 0, 8, 69, 120, 105, 102, 0, 0, 255, 217]),
    new Uint8Array([255, 216, 255, 192, 0, 8, 8, 32, 0, 32, 0, 3, 255, 217]),
  ].entries()) {
    const blob = new Blob([bytes], { type: 'image/jpeg' })
    const hash = await sha(blob)
    backup.rows.boardMedia = [
      {
        ...makeRow(ownerId, 'image', at, 'synthetic'),
        widthPx: 24,
        heightPx: 12,
        mime: 'image/jpeg',
        byteLength: blob.size,
        privatePath: null,
        sha256: hash,
      },
    ]
    backup.counts.boardMedia = 1
    backup.assets = [{ mediaId: 'image', base64: await base64(blob), sha256: hash }]
    backup.contentSha256 = await fingerprint(backup)
    await assert.rejects(inspect(JSON.stringify(backup)), n === 0 ? /metadata/ : /dimensions/)
  }
  assert.equal(await db.boardBlobs.count(), 0)
})
