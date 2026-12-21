import { dayNumber, isLightDay, momentum, plannerDate, plannerPhase } from '@/contract/calendar'
import { budgetEnvelopes, budgetPortions, availableCash, freedomRunway } from '@/contract/budget'
import { replayGoal, goalRack, estimatePace } from '@/contract/goal'
import { retryAt } from '@/contract/outbox'
import { makeRow } from '@/db/planner-db'
import { DurableDatabase, readSession, utc } from '@/session/durable-data'
import { createSession, MemoryRepository } from '@/session/repository'
import { dayEntries, draftTiming, saveEntry, triage } from '@/features/today/calendar'
import type { Allocation, BoardMedia, BoardPhoto, Expense, GoalResult, Refund } from '@/types/planner'
import { cleanupTemporaryDatabases, disposable, temporaryId, interruptible } from './temporary'
import { applyRestore, manualRollback } from './restore'
import { previewRestore, readPortable } from './portable'
import { decode, expectSafe } from './codec'

type Status = 'Passed' | 'Failed' | 'Unsupported' | 'Blocked' | 'Untested'
export type Result = {
  name: string
  expected: string
  observed: string
  status: Status
  remedy: string
  at: string
}

const when = '2027-05-05T14:55:00.000Z'
const owner = 'diagnostic'
const row = (id: string) => makeRow(owner, id, when, 'synthetic')
function calendar() {
  const dates = Array.from({ length: 365 }, (_, i) => plannerDate(i))
  const crossing = createSession('2027-04-30T12:00:00.000Z', false, owner)
  const event = {
    title: 'Trip',
    kind: 'task',
    pillar: 'family',
    notes: '',
    heavy: false,
    busy: true,
    action: null,
    approved: true,
  } as const
  saveEntry(crossing, {
    ...event,
    timing: { kind: 'allDay', startDate: '2027-04-30', endDate: '2027-05-02' },
  })
  const original = crossing.data.occurrences[0]
  crossing.opId = 'move-span'
  saveEntry(
    crossing,
    { ...event, timing: { kind: 'allDay', startDate: '2027-05-01', endDate: '2027-05-03' } },
    original,
  )
  const session = createSession('2027-04-30T12:00:00.000Z', false, owner)
  saveEntry(session, {
    title: 'Weekly pitch',
    timing: draftTiming('2027-04-30', 1020, 25),
    pillar: 'lais',
    kind: 'task',
    notes: '',
    action: 'pitch',
    heavy: false,
    busy: true,
    repeat: { weekdays: [5], until: '2027-05-21' },
    commit: true,
    approved: true,
  })
  session.now = when
  session.today = session.date = '2027-05-05'
  session.opId = 'move'
  triage(session, session.data.occurrences[0], 'today', true)
  const [moved, next] = session.data.occurrences
  const score = momentum({
    ownerId: owner,
    asOf: when,
    commitments: session.data.commitments,
    occurrences: session.data.occurrences,
    protections: [],
    focus: [],
  })
  return (
    !dayEntries(crossing, '2027-04-30').length &&
    (['2027-05-01', '2027-05-02', '2027-05-03'] as const).every(
      (d) => dayEntries(crossing, d)[0]?.id === original.id,
    ) &&
    new Set(dates).size === 365 &&
    dates.every((d, n) => dayNumber(d) === n) &&
    isLightDay('2027-12-15') &&
    score.days.length === 14 &&
    score.eligible === 1 &&
    moved.exception &&
    moved.startDate === '2027-05-05' &&
    next.startDate === '2027-05-07' &&
    session.data.goalResults.length === 0 &&
    plannerPhase(when) === 'active' &&
    plannerPhase('2026-12-19T12:00:00.000Z') === 'preview' &&
    plannerPhase('2028-01-01T00:00:00.000Z') === 'review'
  )
}
function goal() {
  const first = {
    ...row('one'),
    deletedAt: null,
    clientId: 'first',
    agreementId: 'first',
    date: '2027-01-05',
    sequence: 1,
    kind: 'activate',
    rateCents: 750000,
    signedOn: '2027-01-02',
    firstPaidOn: '2027-01-05',
    signedConfirmed: true,
    paymentConfirmed: true,
    auditOccurrenceId: null,
  } as const
  const second = { ...first, id: 'two', clientId: 'second', agreementId: 'second', rateCents: 250000 }
  const history: GoalResult[] = [
    first,
    second,
    {
      ...row('renew'),
      deletedAt: null,
      clientId: 'first',
      agreementId: 'first',
      date: '2027-02-01',
      sequence: 1,
      kind: 'renew',
    },
    {
      ...row('end'),
      deletedAt: null,
      clientId: 'first',
      agreementId: 'first',
      date: '2027-03-01',
      sequence: 1,
      kind: 'churn',
    },
  ]
  const active = replayGoal(history, owner, '2027-02-28')
  const closed = replayGoal([...history, first], owner, '2027-03-01')
  const rate = {
    ...row('rate'),
    deletedAt: null,
    clientId: 'second',
    agreementId: 'second',
    date: '2027-03-03',
    sequence: 1,
    kind: 'rateChange',
    rateCents: 5400000,
    replacementConfirmed: true,
    increasePaidOn: '2027-03-03',
  } as const
  const corrected = replayGoal(
    [
      ...history,
      rate,
      {
        ...row('fix'),
        deletedAt: null,
        clientId: 'second',
        agreementId: 'second',
        date: '2027-03-03',
        kind: 'correct',
        originalResultId: 'rate',
        sequence: 1,
        reason: 'Synthetic',
        previousCorrectionId: null,
        replacement: {
          kind: 'rateChange',
          rateCents: 5200000,
          replacementConfirmed: true,
          increasePaidOn: '2027-03-03',
        },
      },
    ],
    owner,
    '2027-03-31',
  )
  const pace = estimatePace({
    ownerId: owner,
    cutoff: '2027-03-01',
    deadline: '2027-12-31',
    target: { clients: 10, mrrCents: 5000000 },
    results: history,
    completedAudits: [],
    eligibleDates: ['2027-03-02'],
    availableAuditSlots: null,
  })
  const rack = goalRack(corrected)
  return (
    pace.gaps.clients === 9 &&
    pace.gaps.mrrCents === 4750000 &&
    active.mrrCents === 1000000 &&
    active.activeClients === 2 &&
    closed.mrrCents === 250000 &&
    closed.activeClients === 1 &&
    rack.overdriveCents === 200000 &&
    rack.mrrMet &&
    !rack.clientsMet
  )
}
function money() {
  const a: Allocation = {
    ...row('budget'),
    month: '2027-05',
    categoryId: 'food',
    amountCents: 310000,
    essentialCents: 310000,
    rollover: true,
    rolloverOverrides: {},
  }
  const spend: Expense = {
    ...row('expense'),
    categoryId: 'food',
    date: '2027-05-01',
    amountCents: 30000,
    billId: null,
    merchant: null,
    note: null,
  }
  const refund: Refund = { ...row('refund'), date: '2027-06-01', expenseId: spend.id, amountCents: 15000 }
  const deficit = budgetEnvelopes(a, [spend], [])
  const portion = budgetEnvelopes(a, [spend], [refund])
  const session = createSession(when, false, owner)
  const month = { ...session.data.budgetMonths[4], essentialsReviewed: true }
  const plans = session.data.incomePlans
    .filter((p) => p.month === a.month)
    .map((p) => ({ ...p, expectedCents: 1000000, recurringConfirmed: true }))
  const estimate = freedomRunway(
    month,
    { ...session.data.runwayScenarios[4], draw: { mode: 'sustainable', netCents: 200000 } },
    3000000,
    [{ ...a, amountCents: 1800000, essentialCents: 1800000 }],
    plans,
  )
  const income = { ...row('salary'), planId: 'first', date: spend.date, amountCents: 750000 }
  return (
    budgetPortions('2027-02', 1).length === 4 &&
    budgetPortions('2027-04', 1).length === 5 &&
    portion.length === 6 &&
    portion.reduce((n, p) => n + p.baseCents, 0) === 310000 &&
    deficit[1].inboundCents === -10000 &&
    portion[1].inboundCents === 5000 &&
    availableCash(null, [income], [], [], []) === null &&
    availableCash(0, [income], [spend], [refund], []) === 735000 &&
    estimate.selected.state === 'months' &&
    estimate.selected.months === 5 &&
    estimate.withoutDraw.state === 'months' &&
    estimate.withoutDraw.months === 3.8
  )
}
function replay() {
  const repo = new MemoryRepository(createSession(when, false, owner))
  const c = repo.prepare(
    (d) => {
      d.capacity = 4
    },
    { opId: 'diagnostic-write' },
  )
  return (
    repo.apply(c).status === 'committed' &&
    repo.apply(c).status === 'duplicate' &&
    repo.getSnapshot().revision === 1 &&
    retryAt(when, 1, 1) === '2027-05-05T14:55:02.000Z'
  )
}

async function recovery(db: DurableDatabase) {
  const ownerId = db.workspace.ownerId
  await db.boardItems.add({
    ...makeRow(ownerId, 'trial', when, 'trial'),
    kind: 'note',
    month: '2027-05',
    frame: { cx: 0.5, cy: 0.5, width: 0.3, height: 0.3 },
    layer: 0,
    rotationDeg: 0,
    text: 'Synthetic trial',
  })
  const { backup } = await readPortable(db)
  await db.boardItems.delete('trial')
  const preview = await previewRestore(db, JSON.stringify(backup))
  const fail = () => {
    throw Error('Synthetic write failure')
  }
  let aborted = false
  db.boardItems.hook('creating', fail)
  try {
    await applyRestore(db, preview, { confirm: true })
  } catch {
    aborted = true
  } finally {
    db.boardItems.hook('creating').unsubscribe(fail)
  }
  return (
    aborted &&
    (await db.assertReady(ownerId)).access === 'ready' &&
    (await db.boardItems.count()) === 0 &&
    (await db.recoveryPoints.toArray()).some((r) => r.state === 'rolledBack')
  )
}
async function photos(db: DurableDatabase, signal: AbortSignal) {
  const { preparePhoto } = await import('@/features/board/media')
  const canvas = document.createElement('canvas')
  canvas.width = 24
  canvas.height = 12
  const ctx = canvas.getContext('2d')!
  ctx.fillRect(0, 0, 12, 6)
  const file = await interruptible(
    new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject()), 'image/png')),
    signal,
  )
  const image = await interruptible(preparePhoto(file), signal)
  signal.throwIfAborted()
  const ownerId = db.workspace.ownerId
  const full = makeRow(ownerId, 'image', when, 'add')
  const meta: BoardMedia = {
    ...full,
    byteLength: image.bytes.size,
    sha256: image.sha256,
    heightPx: 12,
    widthPx: 24,
    mime: image.mime,
    privatePath: null,
  }
  const photo: BoardPhoto = {
    ...makeRow(ownerId, 'photo', when, 'add'),
    kind: 'photo',
    month: '2027-05',
    layer: 0,
    rotationDeg: 17,
    mediaId: meta.id,
    alt: 'Synthetic square',
    frame: { cx: 0.5, cy: 0.5, width: 0.8, height: 0.4 },
    crop: { focalX: 0.1, focalY: 0.1, zoom: 1.5 },
  }
  await db.transaction('rw', db.tables, async () => {
    await db.boardMedia.add(meta)
    await db.boardBlobs.add({ ...full, bytes: image.bytes })
    await db.boardThumbnails.add({ ...full, ...image.thumb })
    await db.boardItems.add(photo)
    await db.boardItems.add({
      ...makeRow(ownerId, 'note', when, 'add'),
      kind: 'note',
      month: photo.month,
      frame: photo.frame,
      layer: 1,
      rotationDeg: 0,
      text: 'Synthetic note',
    })
  })
  const { backup } = await readPortable(db)
  let rejected = false
  try {
    await decode(JSON.stringify({ ...backup, contentSha256: 'invalid' }))
  } catch {
    rejected = true
  }
  await db.boardBlobs.delete(full.id)
  await db.boardThumbnails.delete(full.id)
  const plan = await previewRestore(db, JSON.stringify(backup), false, signal)
  const id = await applyRestore(db, plan, { confirm: true, signal })
  db.close()
  await db.open()
  const saved = await db.boardItems.get('photo')
  const thumb = await db.boardThumbnails.get(full.id)
  const layer = await db.boardItems.get('note')
  const ok =
    saved?.kind === 'photo' &&
    saved.rotationDeg === 17 &&
    saved.crop.zoom === 1.5 &&
    saved.crop.focalX === 0.1 &&
    layer?.layer === 1 &&
    thumb?.widthPx === 24 &&
    thumb.heightPx === 12 &&
    thumb.sourceSha256 === meta.sha256
  await manualRollback(db, id)
  return rejected && ok && !(await db.boardBlobs.get(full.id))
}
async function workerReady(worker: ServiceWorker, signal: AbortSignal) {
  const channel = new MessageChannel()
  return new Promise<boolean>((resolve) => {
    const expected = document.querySelector('meta[name="northstar-build"]')?.getAttribute('content')
    function done(ok: boolean) {
      signal.removeEventListener('abort', abort)
      clearTimeout(timer)
      channel.port1.close()
      resolve(ok)
    }
    const abort = () => done(false)
    const timer = setTimeout(abort, 15000)
    signal.addEventListener('abort', abort, { once: true })
    channel.port1.onmessage = ({ data }) =>
      done(!!expected && data?.ready === true && data.build === expected)
    try {
      worker.postMessage('CHECK_RELEASE', [channel.port2])
    } catch {
      done(false)
    }
  })
}

export async function runDiagnostics(signal: AbortSignal, onRow: (result: Result) => void) {
  const results: Result[] = []
  function add(name: string, expected: string, observed: string, status: Status, remedy: string) {
    signal.throwIfAborted()
    const row: Result = {
      name,
      expected,
      observed,
      status,
      remedy: status === 'Passed' ? 'No action needed.' : remedy,
      at: utc(),
    }
    results.push(row)
    onRow(row)
  }
  async function test(
    name: string,
    expected: string,
    check: () => boolean | Promise<boolean>,
    remedy = 'Retry after reopening. Keep a backup if the check still fails.',
  ) {
    signal.throwIfAborted()
    try {
      const pass = await check()
      add(name, expected, pass ? expected : 'Result differed', pass ? 'Passed' : 'Failed', remedy)
    } catch {
      add(name, expected, 'Check could not finish', 'Failed', remedy)
    }
  }
  await cleanupTemporaryDatabases()
  await test('Calendar', '365 dates, a moved span and pitch, unchanged repeats and 14 closed dates', calendar)
  await test(
    'Agency',
    'Two clients, one renewal, churn, a 9-client gap and a corrected rate above goal',
    goal,
  )
  await test('Household', 'Four to six portions, refund, receipt and both runway estimates', money)
  await test('Replay', 'One effect on two deliveries and a bounded retry', replay)
  signal.throwIfAborted()
  if (typeof indexedDB === 'undefined')
    add('Storage', 'IndexedDB', 'Unavailable', 'Unsupported', 'Use a browser with IndexedDB.')
  else {
    const db = new DurableDatabase({
      mode: 'local',
      purpose: 'diagnostics',
      ownerId: temporaryId(),
      deviceId: crypto.randomUUID(),
    })
    try {
      await disposable(db, async () => {
        await test('Local storage', '12 seeded targets and a failed write rolled back', async () => {
          let aborted = false
          try {
            await db.transaction('rw', db.settings, async () => {
              await db.settings.clear()
              throw Error('Synthetic rollback')
            })
          } catch {
            aborted = true
          }
          return (
            aborted &&
            (await db.settings.count()) === 1 &&
            (await readSession(db)).data.monthlyTargets.length === 12
          )
        })
        signal.throwIfAborted()
        await test('Restore failure', 'A failed commit restores the previous snapshot', () => recovery(db))
        if (typeof createImageBitmap !== 'function' || typeof document === 'undefined')
          add(
            'Photo recovery',
            'Image decode',
            'Unavailable',
            'Unsupported',
            'Test in a browser with image decoding.',
          )
        else
          await test(
            'Photo recovery',
            'A 17° photo, crop, layers, thumbnail, bad file rejection and rollback',
            () => photos(db, signal),
            'Check free space and image support before restoring a backup.',
          )
      })
    } catch {
      signal.throwIfAborted()
      add(
        'Test workspace',
        'Temporary storage',
        'Cannot open or clean up',
        'Blocked',
        'Allow site storage and try again.',
      )
    }
  }
  const storage = globalThis.navigator?.storage
  if (storage?.persisted) {
    try {
      const granted = await storage.persisted()
      add(
        'Storage retention',
        'Persistent storage',
        granted ? 'Granted' : 'Best effort',
        granted ? 'Passed' : 'Blocked',
        'Keep a backup outside this browser.',
      )
    } catch {
      add('Storage retention', 'Permission status', 'Unavailable', 'Blocked', 'Check browser permissions.')
    }
  } else
    add('Storage retention', 'Permission status', 'Unavailable', 'Unsupported', 'Keep a separate backup.')
  const sw = globalThis.navigator?.serviceWorker
  if (!sw)
    add('Offline shell', 'Service worker', 'Unavailable', 'Unsupported', 'Use a secure browser connection.')
  else if (!sw.controller)
    add(
      'Offline shell',
      'Active worker',
      'No controller',
      'Blocked',
      'Reconnect and reopen after installation.',
    )
  else
    await test(
      'Offline shell',
      'Worker controls this page and the release is cached',
      () => workerReady(sw.controller!, signal),
      'Reconnect and let the update finish.',
    )
  add(
    'Hosted privacy',
    'Separate authorised accounts',
    'Outside this device check',
    'Untested',
    'Verify hosted isolation in a private test deployment.',
  )
  expectSafe(results.length > 0, 'No checks ran.')
  return results
}
