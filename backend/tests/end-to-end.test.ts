import 'fake-indexeddb/auto'
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { Dexie } from 'dexie'
import { localPostgres } from './local-postgres'
import { harness, A, B, origin, synthetic } from './helpers'
import { serve } from '../server/api'
import type { Group } from '../server/validation'
import { databaseName } from '../../src/db/planner-db'
import { openDurableKey } from '../../src/session/durable'
import { syncNow, syncStatus } from '../../src/session/sync'
import { replayGoal } from '../../src/contract/goal'
import { resultForm, applyResult } from '../../src/features/goal/events'
import { saveEntry, draftTiming, toggleEntry } from '../../src/features/today/calendar'
import { saveBudget } from '../../src/features/budget/commands'
import { summary } from '../../src/features/budget/selectors'
import { preparePilot, approve, post } from '../../src/features/copilot/proposals'
import { interpret } from '../../src/features/copilot/planning'

// Client and Route Handler communicate via Request/Response in one process. Only
// auth, transport, object storage and browser IndexedDB are doubles.
// The schema, pooled transactions, SQL roles and PostgreSQL server are real.
test('Integrated owner sync · offline payment, lost reply, account switch, journal and new device', async (t) => {
  const pg = await localPostgres()
  t.after(pg.close)
  await pg.migrate('20261220000100_owner_log')
  await pg.migrate('20261220000200_private_media')
  t.diagnostic('Real isolated PostgreSQL ' + pg.version + ' with synthetic browser and auth principals')
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-06-04T11:00:00.000Z') })
  const { services } = harness(pg.app)
  const key = (ownerId = A, deviceId = 'original') => ({
    ownerId,
    deviceId,
    purpose: 'planner' as const,
    mode: 'linked' as const,
  })
  let owner = A
  let lose = true
  let submissions = 0
  const original = globalThis.fetch
  const errors: string[] = []
  globalThis.fetch = async (url, options) => {
    const request = new Request(new URL(String(url), origin), options)
    request.headers.set('Origin', origin)
    request.headers.set('Sec-Fetch-Site', 'same-origin')
    const response = await serve(request, { ...services, session: async () => synthetic(owner) })
    if (!response.ok) errors.push('HTTP ' + response.status + ' ' + (await response.clone().json()).error)
    if (options?.body && JSON.parse(String(options.body)).action === 'push') {
      submissions++
      if (response.ok && lose) {
        lose = false
        throw Error('Synthetic disconnect after the server committed')
      }
    }
    return response
  }
  t.after(() => {
    globalThis.fetch = original
  })
  const first = await openDurableKey(key(), true)
  const form = {
    ...resultForm(first.getSnapshot()),
    clientName: 'Synthetic A',
    rate: '7500',
    signed: true,
    paid: true,
  }
  const result = first.prepare((s) => applyResult(s, form), { kind: 'paid' })
  assert.equal((await first.commitPrepared(result)).feedback, 'paid')
  assert.equal((await syncNow(first)).state, 'offline', errors.join())
  assert.equal(lose, false)
  owner = B
  assert.equal((await syncNow(first, true)).state, 'auth')
  assert.equal(first.active, false)
  const other = await openDurableKey(key(B), true)
  assert.equal((await syncNow(other)).state, 'synced')
  assert.equal((await syncStatus(other)).pending, 0)
  assert.equal(other.getSnapshot().data.goalResults.length, 0)
  await other.db.delete()
  owner = A
  const retry = await openDurableKey(key(), true)
  assert.equal((await syncNow(retry, true)).state, 'synced', errors.join())
  assert.equal(submissions, 2)
  assert.equal((await retry.commitPrepared(result)).status, 'duplicate')
  assert.equal(await retry.db.commits.count(), 1)
  const account = await (
    await fetch('/api/planner?action=account', { headers: { 'X-Northstar': '1' } })
  ).json()
  assert.equal(account.revision, 1)
  assert.equal(account.counts.goalResults, 1)
  assert.equal(replayGoal(retry.getSnapshot().data.goalResults, A, '2027-06-04').mrrCents, 750000)
  await retry.commit((d) =>
    saveEntry(d, {
      kind: 'task',
      pillar: 'lais',
      title: 'Synthetic pitch',
      notes: '',
      heavy: false,
      timing: draftTiming('2027-06-04', 1020, 25),
      busy: true,
      action: 'pitch',
      commit: true,
      repeat: { weekdays: [5], until: '2027-06-25' },
    }),
  )
  await retry.commit((d) => toggleEntry(d, d.data.occurrences[0]))
  await retry.commit((d) => {
    const id = d.data.budgetCategories.find((r) => r.label === 'Groceries')!.id
    const month = summary(d, '2027-06').month
    saveBudget(d, 'budgetMonths', { ...month, openingCashCents: 100000 }, month.id)
    saveBudget(d, 'allocations', {
      month: '2027-06',
      amountCents: 310000,
      essentialCents: 310000,
      rollover: false,
      rolloverOverrides: {},
      categoryId: id,
    })
  })
  const s = retry.getSnapshot()
  const p = preparePilot(s, interpret(s, 'Log R650 Checkers groceries and move dentist to Thu 5pm'))
  const a = approve(p, ['c0'], s)
  await retry.commit((d) => post(d, p, a), { opId: p.operationId, expectedRevision: p.revision })
  const sent = await syncNow(retry, true)
  assert.equal(sent.state, 'synced', errors.join() + ' ' + sent.groups.join())
  assert.equal(sent.pending, 0)
  retry.close()
  // Remove this synthetic browser profile only. The next device has neither
  // the acknowledgement nor a local copy of any recurring or financial facts.
  await Dexie.delete(databaseName(key()))
  const second = await openDurableKey(key(A, 'second-device'), true)
  const downloaded = await syncNow(second)
  assert.equal(downloaded.state, 'synced', errors.join())
  const state = second.getSnapshot()
  assert.equal(state.data.occurrences.length, 4)
  assert.equal(state.data.occurrences.filter((r) => r.status === 'completed').length, 1)
  assert.equal(state.data.expenses.length, 1)
  assert.equal(state.data.approvals.length, 1)
  assert.equal(summary(state, '2027-06').cash, 35000)
  assert.equal(replayGoal(state.data.goalResults, A, '2027-06-04').activeClients, 1)
  assert.equal((await syncStatus(second)).pending, 0)
  assert.equal(await second.db.outbox.count(), 0)
  assert.deepEqual(errors, [])
  // Even an approved-restore envelope cannot replace an acknowledged financial journal.
  const rpc = (body: unknown) =>
    fetch('/api/planner', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Northstar': '1' },
      body: JSON.stringify(body),
    })
  const page: { batches: Group[] } = await (await rpc({ action: 'pull', after: null })).json()
  const finance = page.batches
    .flatMap((g) => g.changes)
    .filter((c) => c.record.store === 'plannerExtensions' && c.record.row.id === 'finance')
    .at(-1)!
  const saved = finance.record.row
  const rolledBack = { ...state.finance, history: [] }
  assert.ok(state.finance.history.length > 0)
  const rejected = await rpc({
    action: 'push',
    batch: {
      protocol: 2,
      snapshot: true,
      ownerId: A,
      deviceId: 'second-device',
      opId: 'replace-evidence',
      requiredMediaIds: [],
      changes: [
        {
          store: 'plannerExtensions',
          base: { kind: 'known', serverRevision: finance.serverRevision },
          intent: 'put',
          row: { ...saved, revision: saved.revision + 1, value: rolledBack },
        },
      ],
    },
  })
  assert.equal(rejected.status, 409)
  assert.equal(errors.pop(), 'HTTP 409 immutable')
  await second.db.delete()
})
