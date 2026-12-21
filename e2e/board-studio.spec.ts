import { expect, test, type Page } from '@playwright/test'
import sharp from 'sharp'
import type { BoardItem, BoardMedia, BoardBlob, BoardThumbnail, BoardViewport } from '../src/types/planner'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function tap(page: Page, name: string) {
  const control = button(page, name)
  await control.evaluate(node => {
    if (node.closest('.vb-studio') && !node.closest('dialog'))
      node.scrollIntoView({ block: 'center', behavior: 'instant' })
  })
  await control.click()
}
const placement = (page: Page) => page.locator('.vb-holder [data-kind="photo"]')
const dialog = (page: Page) => page.getByRole('dialog')
const capture = async (page: Page, name: string) => {
  if (!process.env.BOARD_EVIDENCE) return
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.allSettled(document.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished))
  })
  await page.screenshot({ path: process.env.BOARD_EVIDENCE + '/' + name + '.png', animations: 'disabled' })
}
async function addNote(page: Page, text = 'Learn a new song') {
  await tap(page, 'Add note')
  await page.getByLabel('Note text').fill(text)
  await tap(page, 'Save note')
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('.vb-holder .vb-copy').last()).toHaveText(text)
}

// A portrait JPEG with synthetic EXIF and a 90-degree orientation tag.
// Upright it must be landscape and downscaled, with no source metadata.
async function pickPhoto(page: Page, width = 1500, height = 2400) {
  const buffer = await sharp({ create: { width, height, channels: 3, background: '#1b5148' } })
    .composite([
      { input: { create: { width: Math.floor(width * .55), height: Math.floor(height * .5),
        channels: 3, background: '#d47024' } }, left: 0, top: Math.floor(height * .5) },
      { input: Buffer.from('<svg width="360" height="360"><circle cx="180" cy="180" r="172" fill="#66c5d8"/></svg>'), gravity: 'centre' },
    ])
    .withExif({ IFD0: { Artist: 'FIXTURE_REMOVE_ME' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer()
  await page.getByLabel('Choose photo').setInputFiles({ name: 'synthetic.jpg', mimeType: 'image/jpeg', buffer })
  await expect(button(page, 'Save photo')).toBeDisabled()
  await page.getByLabel('Photo description').fill('A blue circle by the orange rectangle')
  await expect(button(page, 'Save photo')).toBeEnabled()
}

// Return only structural properties of the disposable local workspace.
async function inspect(page: Page) {
  return page.evaluate(async () => {
    const names = await indexedDB.databases()
    const selected = names.find(db => db.name?.startsWith('northstar27:planner:local:'))?.name
    if (!selected) throw new Error('Local test workspace unavailable')
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(selected)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const names = ['boardItems', 'boardMedia', 'boardBlobs', 'boardThumbnails', 'boardViewports']
      const tx = db.transaction(names)
      const readRows = <T,>(name: string) => new Promise<T[]>((resolve, reject) => {
        const request = tx.objectStore(name).getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const [items, media, full, thumbs, views] = await Promise.all([
        readRows<BoardItem>(names[0]), readRows<BoardMedia>(names[1]),
        readRows<BoardBlob>(names[2]), readRows<BoardThumbnail>(names[3]),
        readRows<BoardViewport>(names[4]),
      ])
      const summary = async (blob?: Blob) => {
        if (!blob) return null
        const bitmap = await createImageBitmap(blob)
        try {
          const data = await blob.arrayBuffer()
          const hash = await crypto.subtle.digest('SHA-256', data)
          return {
            w: bitmap.width, h: bitmap.height, type: blob.type, bytes: blob.size,
            stripped: !new TextDecoder().decode(data).includes('FIXTURE_REMOVE_ME'),
            matches: Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('') === media[0]?.sha256,
          }
        } finally { bitmap.close() }
      }
      return {
        counts: [items.length, media.length, full.length, thumbs.length],
        full: await summary(full[0]?.bytes), thumbnail: await summary(thumbs[0]?.bytes),
        items: items.filter(i => !i.deletedAt).sort((a, b) => a.layer - b.layer)
          .map(i => ({ kind: i.kind, frame: i.frame, rotation: i.rotationDeg, crop: i.kind === 'photo' ? i.crop : undefined, layer: i.layer, month: i.month })),
        zoom: views.find(v => v.month === items[0]?.month)?.zoom,
      }
    } finally { db.close() }
  })
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const instant = Date.parse('2027-05-05T14:55:00Z')
    window.Date = new Proxy(Date, {
      construct: (target, args) => Reflect.construct(target, args.length ? args : [instant]),
      get: (target, key) => (key === 'now' ? () => instant : Reflect.get(target, key)),
    })
  })
})

test('Board A02 · Year to Month to preview and Back retains focus, month, selected layer and scroll', async ({ page }) => {
  await page.goto('/plan/year')
  await page.locator('[data-month="2027-07"]').click()
  await page.locator('[data-plan-day="2027-07-30"]').click()
  const entry = button(page, 'Open July Vision Board')
  await entry.scrollIntoViewIfNeeded()
  const origin = await page.evaluate(() => window.scrollY)
  await entry.click()
  await expect(page.getByLabel('Board month')).toHaveValue('6')
  await tap(page, 'Add note')
  await page.getByLabel('Note text').fill('Finish a composition')
  await button(page, 'Save note').evaluate(b => { (b as HTMLButtonElement).click(); (b as HTMLButtonElement).click() })
  await expect(page.locator('.vb-layer')).toHaveCount(1)
  const preview = button(page, 'Full-screen preview')
  await preview.scrollIntoViewIfNeeded()
  const y = await page.evaluate(() => window.scrollY)
  await preview.click()
  await expect(dialog(page).locator('.vb-copy')).toHaveText('Finish a composition')
  await page.goBack()
  await expect(dialog(page)).toHaveCount(0)
  await expect(preview).toBeFocused()
  await expect(page.locator('.vb-layer')).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(y, 0)
  await page.goBack()
  await expect(entry).toBeFocused()
  await expect(page.locator('[data-plan-day="2027-07-30"]')).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(origin, 0)
  await expect(entry.locator('.vb-copy')).toHaveText('Finish a composition')
  await page.goBack()
  await expect(page.locator('[data-mini-date="2027-07-30"]')).toHaveAttribute('data-active', 'true')
})

test('Board A08 · upright photo, crop, tilt, layers, offline relaunch at 150%, Fill Undo and Month preview', async ({ page, context }) => {
  test.setTimeout(120000)
  await page.goto('/board')
  await tap(page, 'Use on this device')
  await page.getByLabel('Board month').selectOption('6')
  await expect(page.getByLabel('Board month')).toHaveValue('6')
  await addNote(page)
  await pickPhoto(page)
  await tap(page, 'Save photo')
  await expect(placement(page).locator('.vb-photo')).toBeVisible()
  await tap(page, 'Position and tilt')
  await page.getByLabel('Tilt (°)').fill('16')
  await tap(page, 'Rotate right one degree')
  await expect(page.getByLabel('Tilt (°)')).toHaveValue('17')
  await tap(page, 'Apply position')
  await tap(page, 'Crop')
  await tap(page, 'Upper left')
  await expect(dialog(page).locator('.vb-photo')).toBeVisible()
  await capture(page, 'crop')
  await tap(page, 'Apply crop')
  await tap(page, 'Backward')
  await expect(page.locator('.vb-layer').last()).toHaveAttribute('aria-pressed', 'true')
  await tap(page, 'Zoom in')
  await tap(page, 'Zoom in')
  await expect.poll(async () => (await inspect(page)).zoom).toBe(1.5)
  const saved = await inspect(page)
  expect(saved.counts).toEqual([2, 1, 1, 1])
  expect(saved.full).toMatchObject({ w: 1600, h: 1000, stripped: true, matches: true })
  expect(saved.full!.bytes).toBeLessThanOrEqual(16 * 1024 * 1024)
  expect(saved.full!.type).toMatch(/^image\/(webp|jpeg)$/)
  expect(saved.thumbnail).toMatchObject({ w: 320, h: 200, stripped: true })
  expect(saved.items).toMatchObject([
    { kind: 'photo', rotation: 17, crop: { focalX: 0, focalY: 0, zoom: 2 }, layer: 0 },
    { kind: 'note', layer: 1 },
  ])
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), undefined, { timeout: 30000 })
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByLabel('Board month')).toHaveValue('6')
  await expect(page.locator('.vb-zoom .mono')).toHaveText('150%')
  await expect(placement(page).locator('.vb-photo')).toBeVisible()
  await expect(placement(page)).toHaveAttribute('data-rotation', '17')
  expect(await inspect(page)).toEqual(saved)
  const shape = await placement(page).getAttribute('style')
  await capture(page, 'offline-mobile')
  await page.setViewportSize({ width: 1366, height: 900 })
  await expect(placement(page)).toHaveAttribute('style', shape!)
  await page.keyboard.press('Alt+Shift+l')
  await capture(page, 'offline-wide')
  await tap(page, 'Full-screen preview')
  await expect(page.locator('.vb-fullscreen .vb-photo')).toBeVisible()
  await capture(page, 'preview')
  await page.goBack()
  await expect(dialog(page)).toHaveCount(0)
  await tap(page, 'Fill Board')
  await expect(dialog(page).locator('[data-rotation="0"]')).toHaveCount(2)
  expect(await inspect(page)).toEqual(saved)
  await tap(page, 'Apply layout')
  await expect(placement(page)).toHaveAttribute('data-rotation', '0')
  await tap(page, 'Undo')
  await expect(placement(page)).toHaveAttribute('data-rotation', '17')
  expect(await inspect(page)).toEqual(saved)
  const notice = button(page, 'Dismiss message')
  if (await notice.isVisible()) await notice.click()
  await tap(page, 'Open July in Plan')
  const thumb = page.locator('[data-open-board="2027-07"]')
  await expect(thumb.locator('.vb-photo')).toBeVisible()
  await expect(thumb.locator('.vb-frame').first()).toHaveAttribute('data-rotation', '17')
  await expect(thumb.locator('.vb-frame').first()).toHaveAttribute('style', shape!)
  await expect(thumb.locator('.vb-frame').last()).toHaveText('Learn a new song')
  await thumb.scrollIntoViewIfNeeded()
  await capture(page, 'month')
  await context.setOffline(false)
  await thumb.click()
  await tap(page, 'Settings')
  await tap(page, 'Backup and recovery')
  const pending = page.waitForEvent('download')
  await tap(page, 'Download backup')
  const backup = await pending
  const backupPath = await backup.path()
  expect(backupPath).toBeTruthy()
  await page.goBack()
  await expect(dialog(page)).toHaveCount(1)
  await page.goBack()
  await expect(dialog(page)).toHaveCount(0)
  await tap(page, 'Position and tilt')
  await page.getByLabel('Tilt (°)').fill('34')
  await tap(page, 'Apply position')
  await expect(placement(page)).toHaveAttribute('data-rotation', '34')
  await tap(page, 'Settings')
  await tap(page, 'Backup and recovery')
  await page.getByLabel('Choose backup').setInputFiles(backupPath!)
  await expect(page.getByRole('heading', { name: 'Review changes' })).toBeVisible()
  await page.getByLabel('Use backup versions for editable conflicts').check()
  await tap(page, 'Confirm restore')
  await expect(page.getByText(/Restore verified/)).toBeVisible()
  const recovered = await inspect(page)
  expect(recovered.items).toEqual(saved.items)
  expect(recovered.full).toEqual(saved.full)
  expect(recovered.thumbnail).toEqual(saved.thumbnail)
  await backup.delete()
})

test('Board · picker cancellation, decode error, forced quota and missing bytes preserve prior content', async ({ page }) => {
  await page.goto('/board')
  await addNote(page)
  const before = await inspect(page)
  const chosen = page.waitForEvent('filechooser')
  await tap(page, 'Add photo')
  await (await chosen).setFiles([])
  await expect(dialog(page)).toHaveCount(0)
  const picker = page.getByLabel('Choose photo')
  await picker.setInputFiles({ name: 'not-real.png', mimeType: 'image/png', buffer: Buffer.from('No image') })
  await expect(dialog(page).getByRole('alert')).toContainText('could not be read')
  await tap(page, 'Close')
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  expect(await inspect(page)).toEqual(before)
  await pickPhoto(page, 400, 500)
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      if (this.name === 'boardBlobs') {
        IDBObjectStore.prototype.add = add
        throw new DOMException('Synthetic quota limit', 'QuotaExceededError')
      }
      return add.apply(this, args)
    }
  })
  await tap(page, 'Save photo')
  await expect(dialog(page).getByRole('alert')).toContainText('Could not save')
  expect(await inspect(page)).toEqual(before)
  await tap(page, 'Save photo')
  await expect(placement(page).locator('.vb-photo')).toBeVisible()
  const saved = await inspect(page)
  expect(saved.full).toMatchObject({ w: 500, h: 400 })
  await page.evaluate(async () => {
    const name = (await indexedDB.databases()).find(db => db.name?.startsWith('northstar27:planner:local:'))!.name!
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(name)
      open.onsuccess = () => {
        const db = open.result
        const tx = db.transaction('boardBlobs', 'readwrite')
        tx.objectStore('boardBlobs').clear()
        tx.oncomplete = () => { db.close(); resolve() }
        tx.onabort = () => reject(tx.error)
      }
    })
  })
  await page.reload()
  await expect(button(page, 'Retry photos')).toBeVisible()
  await tap(page, 'Retry photos')
  await expect(page.locator('.vb-holder .vb-missing')).toContainText('unavailable')
  await expect(page.locator('.vb-holder .vb-missing')).toHaveAccessibleName('A blue circle by the orange rectangle')
  expect((await inspect(page)).items).toEqual(saved.items)
})

test('Board · drag cancellation, one gesture Undo, arrow move, pan separation, editing and duplicate', async ({ page }) => {
  await page.goto('/board')
  await addNote(page)
  const grab = page.locator('.vb-holder .vb-grab')
  const frame = page.locator('.vb-holder [data-kind="note"]')
  const initial = await frame.getAttribute('style')
  const drag = async (cancel: boolean) => {
    await grab.scrollIntoViewIfNeeded()
    const r = (await grab.boundingBox())!
    const x = r.x + r.width / 2, y = r.y + r.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 40, y - 18, { steps: 8 })
    await expect(frame).toHaveCSS('translate', '40px -18px')
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(frame).toHaveCSS('translate', 'none')
  }
  await drag(true)
  await expect(frame).toHaveAttribute('style', initial!)
  await drag(false)
  await expect(frame).not.toHaveAttribute('style', initial!)
  await tap(page, 'Undo')
  await expect(frame).toHaveAttribute('style', initial!)
  await grab.press('ArrowRight')
  await expect.poll(async () => (await inspect(page)).items[0].frame.cx).toBe(.51)
  await tap(page, 'Zoom in')
  await tap(page, 'Pan board')
  const panGrip = (await grab.boundingBox())!
  const middle = panGrip.x + panGrip.width / 2
  await page.mouse.move(middle, panGrip.y + 18)
  await page.mouse.down()
  await page.mouse.move(middle - 22, panGrip.y + 18, { steps: 4 })
  await page.mouse.up()
  await expect.poll(async () => Number(await page.getByLabel('Pan X (%)').inputValue())).toBeGreaterThan(50)
  await tap(page, 'Pan left')
  await grab.press('ArrowUp')
  await tap(page, 'Fit')
  expect((await inspect(page)).items[0].frame.cx).toBe(.51)
  await tap(page, 'Duplicate')
  await expect(frame).toHaveCount(2)
  await tap(page, 'Edit note')
  await page.getByLabel('Note text').fill('A second milestone')
  await tap(page, 'Save changes')
  await expect(frame.last()).toHaveText('A second milestone')
  await tap(page, 'Remove')
  await expect(frame).toHaveCount(1)
  await tap(page, 'Undo')
  await expect(frame.last()).toHaveText('A second milestone')
  await tap(page, 'Next month')
  await expect(frame).toHaveCount(0)
  await tap(page, 'Previous month')
  await expect(frame).toHaveCount(2)
})

test('Board · responsive tray and sheet, OLED and light, reduced motion and text enlargement', async ({ page }) => {
  test.setTimeout(95000)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/board')
  await addNote(page, 'Finish the song for September. ' + 'Unbroken'.repeat(28))
  await pickPhoto(page, 390, 470)
  await tap(page, 'Save photo')
  await expect(placement(page).locator('.vb-photo')).toBeVisible()
  for (const theme of ['dark', 'light']) {
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    for (const width of [320, 360, 390, 412, 768, 844, 1366]) {
      const height = width === 844 ? 390 : 900
      await page.setViewportSize({ width, height })
      for (const size of [100, 200]) {
        await page.evaluate(n => { document.documentElement.style.fontSize = n + '%' }, size)
        await page.evaluate(async () => { await document.fonts.ready })
        const info = [theme, width, size].join(' ')
        expect(await page.evaluate(() => document.documentElement.scrollWidth), info).toBeLessThanOrEqual(width + 1)
        const offscreen = await page.locator('.vb-studio button').evaluateAll(nodes =>
          nodes.filter(node => {
            const r = node.getBoundingClientRect()
            return r.width > 0 && (r.left < -1 || r.right > innerWidth + 1 || r.width < 44 || r.height < 44)
          }).map(node => node.getAttribute('aria-label') || node.textContent))
        expect(offscreen, info).toEqual([])
        if ([320, 844, 1366].includes(width) && size === 200) {
          await tap(page, 'Position and tilt')
          await expect(dialog(page)).toBeVisible()
          expect(await dialog(page).evaluate(node => node.scrollWidth - node.clientWidth), info).toBeLessThanOrEqual(1)
          await page.keyboard.press('Escape')
          await expect(dialog(page)).toHaveCount(0)
        }
      }
    }
    await page.keyboard.press('Alt+Shift+l')
  }
})
