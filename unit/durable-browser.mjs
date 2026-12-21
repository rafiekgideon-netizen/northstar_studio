// Exercise the production adapter in two tabs on an intercepted synthetic origin.
// All requests are fulfilled locally. No login, real data or running app needed.
import { build } from 'esbuild'
import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'

const result = await build({
  bundle: true,
  format: 'iife',
  write: false,
  platform: 'browser',
  target: 'chrome128',
  tsconfig: 'tsconfig.json',
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    import { openDurable, openDurableKey } from './src/session/durable'
    import { openPlanner, databaseName } from './src/db/planner-db'
    import { syncStatus, syncNow } from './src/session/sync'
    import { saveEntry, draftTiming, triage, toggleEntry, undoCalendar } from './src/features/today/calendar'
    import { resultForm, applyResult } from './src/features/goal/events'
    import { replayGoal } from './src/contract/goal'
    import { plannerDate } from './src/contract/calendar'
    import { identity } from './src/session/model'
    Object.assign(window,{openDurable,openDurableKey,openPlanner,databaseName,syncStatus,syncNow,identity,
      saveEntry,draftTiming,triage,toggleEntry,undoCalendar,resultForm,applyResult,replayGoal,plannerDate})
  `,
  },
})
const script = result.outputFiles[0].text
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--disable-dev-shm-usage'],
})
try {
  const context = await browser.newContext()
  const pages = [await context.newPage(), await context.newPage()]
  const [one, two] = pages
  const runtime = []
  const synthetic = 'https://ns27-fixture.invalid/'
  await context.route('**/*', (route) =>
    route.request().url() === synthetic
      ? route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><title>Synthetic local data test</title>',
        })
      : route.abort(),
  )
  async function ready(page) {
    await page.goto(synthetic)
    await page.addScriptTag({ content: script })
    await page.evaluate(() => {
      Object.defineProperty(navigator.storage, 'persist', { configurable: true, value: async () => false })
    })
  }
  for (const page of pages) {
    page.on('pageerror', (e) => runtime.push(e.name))
    await ready(page)
  }
  console.log('Native Chromium ' + browser.version() + ' · isolated browser context, intercepted origin')
  const result = await one.evaluate(async () => {
    const k = { mode: 'local', purpose: 'planner', ownerId: identity(), deviceId: identity() }
    const old = await openPlanner(k)
    await old.budgetCategories.update(k.ownerId + ':category:1', { label: 'Custom household' })
    old.close()
    const hold = await new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName(k))
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    let warned = false
    const repo = await openDurableKey(k, false, () => {
      warned = true
      hold.close()
    })
    const checks = [
      warned,
      repo.db.verno,
      repo.db.tables.length,
      repo.getSnapshot().data.budgetCategories.some((r) => r.label === 'Custom household'),
    ]
    await repo.db.delete()
    return checks
  })
  assert.deepEqual(result, [true, 2, 48, true])
  console.log('PASS · blocked v1 tab released, data retained across v2 upgrade, all 48 stores open')
  const checks = await one.evaluate(async () => {
    const key = { mode: 'local', purpose: 'planner', ownerId: identity(), deviceId: identity() }
    const open = (day) => openDurableKey(key, false, undefined, () => day + 'T12:00:00.000Z')
    const days = new Set(Array.from({ length: 365 }, (_, i) => plannerDate(i))).size
    const phases = []
    for (const day of ['2026-12-19', '2027-01-01']) {
      const r = await open(day)
      phases.push(r.getSnapshot().phase)
      r.close()
    }
    const r = await open('2027-05-05')
    await r.commit((d) =>
      saveEntry(d, {
        kind: 'task',
        pillar: 'lais',
        title: 'Synthetic pitch',
        notes: '',
        heavy: false,
        timing: draftTiming('2027-05-04', 1020, 25),
        busy: true,
        action: 'pitch',
        commit: true,
        repeat: { weekdays: [2], until: '2027-05-25' },
      }),
    )
    const [first, ...later] = r.getSnapshot().data.occurrences
    await r.commit((d) => triage(d, first, 'today'))
    const done = await r.commit((d) =>
      toggleEntry(
        d,
        d.data.occurrences.find((x) => x.id === first.id),
      ),
    )
    const completed = r.getSnapshot().data.occurrences.find((x) => x.id === first.id)
    if (
      completed.status !== 'completed' ||
      completed.startDate !== '2027-05-05' ||
      completed.timing.startMinute !== 1020
    )
      throw Error('Pitch did not move and complete at 17:00')
    await r.commit((d) => undoCalendar(d, done.opId))
    const rows = r.getSnapshot().data.occurrences
    const stable = later.every((o) => JSON.stringify(rows.find((x) => x.id === o.id)) === JSON.stringify(o))
    const reopened = rows.find((x) => x.id === first.id).status
    const goal = (repo) => {
      const s = repo.getSnapshot()
      const g = replayGoal(s.data.goalResults, s.ownerId, s.today)
      return [g.mrrCents, g.activeClients]
    }
    const checkpoints = [goal(r)]
    const active = (name, rate) => {
      const form = { ...resultForm(r.getSnapshot()), clientName: name, rate, signed: true, paid: true }
      return r.prepare((s) => applyResult(s, form), { kind: 'paid' })
    }
    const claim = active('Synthetic A', '7500')
    const paid = await r.commitPrepared(claim)
    await r.commitPrepared(active('Synthetic B', '2500'))
    checkpoints.push(goal(r))
    const id = r.getSnapshot().data.agreements[0].id
    for (const [kind, sequence] of [
      ['renew', '2'],
      ['churn', '3'],
    ]) {
      const form = { ...resultForm(r.getSnapshot(), kind, id), sequence }
      await r.commit((d) => applyResult(d, form), { kind: 'paid' })
      checkpoints.push(goal(r))
    }
    r.close()
    const final = await open('2028-01-01')
    phases.push(final.getSnapshot().phase)
    const replay = await final.commitPrepared(claim)
    checkpoints.push(goal(final))
    const seeds = await final.db.seedReceipts.count()
    await final.db.delete()
    return {
      days,
      phases,
      seeds,
      stable,
      reopened,
      checkpoints,
      feedback: paid.feedback,
      replay: replay.status,
    }
  })
  assert.deepEqual(checks, {
    days: 365,
    phases: ['preview', 'active', 'review'],
    seeds: 1,
    stable: true,
    reopened: 'open',
    checkpoints: [
      [0, 0],
      [1000000, 2],
      [1000000, 2],
      [250000, 1],
      [250000, 1],
    ],
    feedback: 'paid',
    replay: 'duplicate',
  })
  console.log('PASS · A01 three SAST phases, 365 civil dates, one seed and cold restart')
  console.log('PASS · A03 recurring pitch at 17:00 moved, completed and undone, future entries unchanged')
  console.log('PASS · A04 two signed and paid agreements, renewal, churn and neutral replay after restart')
  const matches = await Promise.all(
    pages.map((p) =>
      p.evaluate(async () => {
        window.repo = await openDurable()
        return repo.db.workspace
      }),
    ),
  )
  assert.deepEqual(matches[0], matches[1])
  assert.notEqual(matches[0].deviceId, matches[0].ownerId)
  await two.evaluate(() => {
    window.stale = repo.prepare((s) => {
      s.capacity = 13
    })
  })
  await one.evaluate(async () => {
    const receipt = await repo.commit(
      (s) => {
        s.capacity = 6
      },
      {
        undo: (d) => {
          d.capacity = null
        },
      },
    )
    if (receipt.status !== 'committed') throw Error('Missing receipt')
    await repo.savePreferences({ theme: 'light', haptics: true })
  })
  await two.waitForFunction(() => repo.getSnapshot().capacity === 6 && repo.preferences.theme === 'light')
  assert.equal(
    await two.evaluate(async () => {
      try {
        await repo.commitPrepared(stale)
        return false
      } catch {
        return true
      }
    }),
    true,
  )
  assert.deepEqual(
    await one.evaluate(async () => [
      await repo.db.commits.count(),
      await repo.db.undoFrames.count(),
      await repo.db.outbox.count(),
    ]),
    [1, 1, 0],
  )
  console.log(
    'PASS · two-tab profile identity, external refresh, no stale overwrite, one local receipt and no queue',
  )
  await one.evaluate(() => repo.close())
  await ready(one)
  await context.setOffline(true)
  assert.deepEqual(
    await one.evaluate(async () => {
      window.repo = await openDurable()
      return [
        repo.getSnapshot().capacity,
        repo.preferences.theme,
        repo.preferences.haptics,
        await repo.db.seedReceipts.count(),
      ]
    }),
    [6, 'light', true, 1],
  )
  await one.evaluate(async () =>
    repo.commit((s) => {
      s.capacity = 7
    }),
  )
  await two.waitForFunction(() => repo.getSnapshot().capacity === 7)
  console.log('PASS · offline re-open and local write with denied persistence permission')
  const owner = await one.evaluate(() => identity())
  for (const page of pages)
    await page.evaluate(async (id) => {
      repo.close()
      window.repo = await openDurable(id, true)
      repo.onLock = () => {
        window.locked = true
      }
    }, owner)
  await one.evaluate(async () =>
    repo.commit((s) => {
      s.capacity = 9
    }),
  )
  await two.waitForFunction(() => repo.getSnapshot().capacity === 9)
  assert.equal(await two.evaluate(async () => (await syncStatus(repo)).pending), 1)
  await one.evaluate(async () => repo.lock())
  await two.waitForFunction(() => window.locked && !repo.active)
  assert.deepEqual(
    await two.evaluate(async (id) => {
      let blocked = false
      try {
        await openDurable(id, false)
      } catch {
        blocked = true
      }
      const unlocked = await openDurable(id, true)
      const state = [
        blocked,
        unlocked.getSnapshot().capacity,
        await unlocked.db.commits.count(),
        await unlocked.db.outbox.count(),
      ]
      unlocked.close()
      return state
    }, owner),
    [true, 9, 1, 1],
  )
  console.log(
    'PASS · synthetic linked owner lock propagated, automatic reopen denied, same-owner unlock preserved pending work',
  )
  await context.setOffline(false)
  await one.waitForFunction(() => navigator.onLine)
  const renewal = await one.evaluate(async (ownerId) => {
    let refreshes = 0,
      accounts = 0,
      pushes = 0,
      wrong = false
    const original = window.fetch
    const replies = new Set([1, 4])
    window.fetch = async (url, init) => {
      if (url === '/api/auth' && init?.method === 'POST' && JSON.parse(init.body).action === 'refresh') {
        if (init.credentials !== 'same-origin' || init.cache !== 'no-store' || init.redirect !== 'error')
          throw Error('Unsafe refresh')
        refreshes++
        return Response.json({ ok: true })
      }
      if (url === '/api/planner?action=account') {
        accounts++
        if (replies.has(accounts)) return Response.json({ error: 'expired' }, { status: 401 })
        return Response.json({ ownerId: wrong ? 'foreign' : ownerId })
      }
      if (url === '/api/planner' && init.body) {
        const body = JSON.parse(init.body)
        if (body.action === 'push') {
          pushes++
          const b = body.batch
          return Response.json({
            ownerId,
            opId: b.opId,
            serverTime: new Date().toISOString(),
            revisions: b.changes.map((c) => ({
              store: c.store,
              id: c.row.id,
              serverRevision: c.base.serverRevision + 1,
            })),
          })
        }
        if (body.action === 'pull')
          return Response.json({ ownerId, after: body.after, next: '0', hasMore: false, batches: [] })
      }
      throw Error('Unexpected request')
    }
    try {
      const r = await openDurable(ownerId, true)
      const sent = await syncNow(r, true)
      await r.commit((d) => {
        d.capacity = 5
      })
      wrong = true
      const denied = await syncNow(r, true)
      return [sent.state, denied.state, r.active, accounts, pushes, refreshes]
    } finally {
      window.fetch = original
    }
  }, owner)
  assert.deepEqual(renewal, ['synced', 'auth', false, 5, 1, 2])
  console.log('PASS · simulated 401 recheck and wrong-owner response block the next send')
  assert.deepEqual(runtime, [])
  console.log('No unhandled page errors. This verifies browser IndexedDB, not hosted authentication.')
} finally {
  await browser.close()
}
