// Native IndexedDB and image decoder. The synthetic origin is intercepted,
// with no API, production credentials, user profile or live data.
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
    import { openDurableKey } from './src/session/durable'
    import { makeRow } from './src/db/planner-db'
    import { preparePhoto } from './src/features/board/media'
    import { readPortable, previewRestore } from './src/features/recovery/portable'
    import { applyRestore, latestPoint, manualRollback } from './src/features/recovery/restore'
    import { base64, fingerprint, sha } from './src/features/recovery/codec'
    import { runDiagnostics } from './src/features/recovery/diagnostics'
    import { cleanupTemporaryDatabases, temporaryId } from './src/features/recovery/temporary'
    Object.assign(window, { openDurableKey, makeRow, preparePhoto, readPortable, previewRestore,
      applyRestore, latestPoint, manualRollback, base64, fingerprint, sha, runDiagnostics, cleanupTemporaryDatabases, temporaryId })
    `,
  },
})

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--disable-dev-shm-usage'],
})
try {
  const context = await browser.newContext()
  const page = await context.newPage()
  const origin = 'https://recovery-ns27.invalid/'
  const network = []
  const errors = []
  await context.route('**/*', (route) => {
    if (route.request().url() === origin)
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Recovery test</title>' })
    network.push(route.request().resourceType())
    return route.abort()
  })
  page.on('pageerror', (err) => errors.push(err.name))
  await page.goto(origin)
  await page.addScriptTag({ content: result.outputFiles[0].text })
  console.log('Chromium ' + browser.version() + ' · intercepted origin, native storage and decoder')
  const checks = await page.evaluate(async () => {
    const key = {
      ownerId: crypto.randomUUID(),
      deviceId: crypto.randomUUID(),
      mode: 'linked',
      purpose: 'planner',
    }
    let repo = await openDurableKey(key, true)
    await repo.commit((draft) => {
      draft.capacity = 3
    })
    const owner = key.ownerId
    await repo.db.workspaces.update(owner, { pullCursor: 'synthetic-cursor' })
    const preserved = async () =>
      JSON.stringify([
        await repo.db.outbox.toArray(),
        await repo.db.commits.toArray(),
        (await repo.db.workspaces.get(owner)).pullCursor,
        await repo.db.remoteHeads.toArray(),
      ])
    if (!(await repo.db.outbox.count()) || !(await repo.db.commits.count()))
      throw Error('Missing pending fixture')
    const initial = await preserved()
    const { backup } = await readPortable(repo.db)
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 320
    canvas.getContext('2d').fillRect(0, 0, 320, 160)
    const image = await preparePhoto(await new Promise((done) => canvas.toBlob(done, 'image/png')))
    const row = (id) => makeRow(owner, id, backup.createdAt, 'synthetic')
    const frame = { cx: 0.5, cy: 0.5, width: 0.8, height: 0.4 }
    backup.rows.boardMedia.push({
      ...row('asset'),
      mime: image.mime,
      sha256: image.sha256,
      byteLength: image.bytes.size,
      widthPx: 640,
      heightPx: 320,
      privatePath: owner + '/asset.' + (image.mime === 'image/webp' ? 'webp' : 'jpg'),
    })
    backup.rows.boardItems.push(
      {
        ...row('photo'),
        kind: 'photo',
        mediaId: 'asset',
        alt: 'Synthetic quadrants',
        month: '2027-05',
        frame,
        rotationDeg: 17,
        layer: 0,
        crop: { focalX: 0.1, focalY: 0.1, zoom: 1.5 },
      },
      { ...row('note'), kind: 'note', text: 'Synthetic', month: '2027-05', frame, rotationDeg: 0, layer: 1 },
    )
    backup.assets.push({ mediaId: 'asset', sha256: image.sha256, base64: await base64(image.bytes) })
    backup.counts.boardMedia = 1
    backup.counts.boardItems = 2
    backup.contentSha256 = await fingerprint(backup)
    const prepare = () => previewRestore(repo.db, JSON.stringify(backup))
    const jpeg = await new Promise((done) => canvas.toBlob(done, 'image/jpeg'))
    const jpegBackup = structuredClone(backup)
    const hash = await sha(jpeg)
    Object.assign(jpegBackup.rows.boardMedia[0], {
      sha256: hash,
      privatePath: owner + '/asset.jpg',
      byteLength: jpeg.size,
      mime: 'image/jpeg',
    })
    jpegBackup.assets[0] = { mediaId: 'asset', base64: await base64(jpeg), sha256: hash }
    jpegBackup.contentSha256 = await fingerprint(jpegBackup)
    const jpegPlan = await previewRestore(repo.db, JSON.stringify(jpegBackup))
    if (jpegPlan.files.thumbs[0]?.widthPx !== 320) throw Error('JPEG did not round-trip')
    const first = await prepare()
    let quota = false,
      failed = false
    Object.defineProperty(navigator.storage, 'estimate', {
      configurable: true,
      value: async () => ({ usage: 1, quota: 1 }),
    })
    try {
      await applyRestore(repo.db, first, { confirm: true })
    } catch (e) {
      quota =
        e.message.includes('Not enough room') &&
        !(await repo.db.recoveryPoints.count()) &&
        initial === (await preserved())
    } finally {
      delete navigator.storage.estimate
    }
    const abort = () => {
      throw new DOMException('Synthetic quota fault', 'QuotaExceededError')
    }
    repo.db.boardBlobs.hook('creating', abort)
    try {
      await applyRestore(repo.db, first, { confirm: true })
    } catch (e) {
      failed =
        e.message.includes('recovered') &&
        !(await repo.db.boardItems.count()) &&
        initial === (await preserved())
    } finally {
      repo.db.boardBlobs.hook('creating').unsubscribe(abort)
    }
    const restored = []
    for (const damaged of [true, false]) {
      const plan = await prepare()
      const id = await applyRestore(repo.db, plan, { confirm: true })
      // Reconstruct a committed but not yet verified crash boundary.
      const db = repo.db
      await db.transaction('rw', db.tables, async () => {
        await db.recoveryPoints.update(id, { state: 'verifying' })
        await db.workspaces.update(owner, { access: 'restoring' })
        if (damaged)
          await db.boardBlobs.update('asset', { bytes: new Blob(['broken'], { type: image.mime }) })
      })
      repo.close()
      repo = await openDurableKey(key)
      if (damaged) {
        restored.push(
          !(await latestPoint(repo.db)) &&
            !(await repo.db.boardItems.count()) &&
            initial === (await preserved()),
        )
      } else {
        const point = await latestPoint(repo.db)
        const photo = await repo.db.boardItems.get('photo')
        const thumb = await repo.db.boardThumbnails.get('asset')
        const actual = await sha((await repo.db.boardBlobs.get('asset')).bytes)
        const note = await repo.db.boardItems.get('note')
        restored.push(
          point?.cloud?.missingUploads === 0 &&
            point.pending === 1 &&
            photo.rotationDeg === 17 &&
            photo.crop.focalX === 0.1 &&
            photo.crop.focalY === 0.1 &&
            photo.crop.zoom === 1.5 &&
            photo.layer < note.layer &&
            thumb.widthPx === 320 &&
            thumb.heightPx === 160 &&
            actual === image.sha256,
        )
        await manualRollback(repo.db, id)
        restored.push(initial === (await preserved()) && !(await repo.db.boardBlobs.count()))
      }
    }
    repo.close()
    return [quota, failed, ...restored]
  })
  assert.deepEqual(checks, [true, true, true, true, true])
  console.log(
    'PASS A08 · mocked low quota, injected write fault and interrupted verification with corrupt bytes',
  )
  console.log(
    'PASS A08 · JPEG fallback, valid 17° photo, crop, layers, 320×160 thumbnail and linked review on reopen',
  )
  console.log('PASS A08 · pending delivery, receipt, remote heads and pull cursor unchanged after rollback')
  const diagnostics = await page.evaluate(async () => {
    const results = []
    const retired = async () =>
      !(await indexedDB.databases()).some((d) => /:(diagnostics|staging):/.test(d.name))
    const name = 'northstar27:staging:local:' + temporaryId()
    await navigator.locks.request('northstar:' + name, async () => {
      await new Promise((resolve, reject) => {
        const request = indexedDB.open(name)
        request.onsuccess = () => {
          request.result.close()
          resolve()
        }
        request.onerror = () => reject(request.error)
      })
      await cleanupTemporaryDatabases()
      if (await retired()) throw Error('A live staging database was removed')
    })
    await cleanupTemporaryDatabases()
    if (!(await retired())) throw Error('Abandoned staging database still present')
    for (let i = 0; i < 2; i++) {
      const rows = await runDiagnostics(new AbortController().signal, () => {})
      results.push(
        rows.every((r) => r.status !== 'Failed') &&
          rows.some((r) => r.name === 'Photo recovery' && r.status === 'Passed') &&
          (await retired()),
      )
    }
    const stop = new AbortController()
    window.createImageBitmap = () => {
      queueMicrotask(() => stop.abort())
      return new Promise(() => {})
    }
    try {
      await runDiagnostics(stop.signal, () => {})
    } catch (error) {
      results.push(error.name === 'AbortError' && (await retired()))
    }
    return results
  })
  assert.deepEqual(diagnostics, [true, true, true])
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  console.log(
    'PASS A10 · live staging lock honoured, two complete runs and one cancelled during stalled decode, no transient databases or egress',
  )
} finally {
  await browser.close()
}
