import { noSampleRecords } from './pwa-storage'
import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import path from 'node:path'

type Expected = {
  status?: string
  error?: string
  rows?: [string, string, number][]
  map?: Record<string, number>
  ocr?: number[]
}
const dir = path.resolve('fixtures/statements')
const fixtures = JSON.parse(readFileSync(path.join(dir, 'expected.json'), 'utf8')) as Record<string, Expected>
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const open = async (page: Page) => {
  await page.goto('/budget')
  await btn(page, 'Try sample day').click()
  await btn(page, 'Import statement').click()
  await expect(page.locator('[data-import="choose"]')).toBeVisible()
}
async function read(page: Page, name: string) {
  const f = page.waitForEvent('filechooser')
  await btn(page, 'Choose PDF').click()
  await (await f).setFiles(path.join(dir, name + '.pdf'))
}
async function checkRows(page: Page, name: string) {
  const expected = fixtures[name]
  if (expected.error) {
    await expect(page.locator('[data-import=error]'), name).toBeVisible({ timeout: 15000 })
    await btn(page, 'Cancel').click()
    return
  }
  if (name === 'password') {
    const pw = page.getByLabel('PDF password')
    await pw.fill('bad')
    await btn(page, 'Unlock PDF').click()
    await expect(page.locator('dialog').getByRole('alert')).toContainText('did not work')
    await expect(pw).toHaveValue('')
    await pw.fill('local-demo')
    await btn(page, 'Unlock PDF').click()
  }
  await expect(page.locator('[data-import="review"]'), name).toBeVisible({ timeout: 45000 })
  if (expected.map) {
    const selects = page.locator('.im-grid select')
    if (!(await selects.first().isVisible())) await page.getByText('Map columns', { exact: true }).click()
    for (const [i, key] of [
      'date',
      'merchant',
      'amount',
      'debit',
      'credit',
      'balance',
      'reference',
    ].entries())
      await selects.nth(i).selectOption(String(expected.map[key]))
    await btn(page, 'Apply mapping').click()
  }
  await expect(page.locator('[data-reconcile]'), name).toHaveAttribute('data-reconcile', expected.status!)
  const observed = await page.locator('[data-import-row]').evaluateAll((els) =>
    els.map((el) => {
      const d = (el as HTMLElement).dataset
      return [d.date, d.merchant, Number(d.amount) * (d.direction === 'credit' ? 1 : -1)]
    }),
  )
  expect(observed.sort(), name).toEqual([...(expected.rows ?? [])].sort())
  if (name === 'unsafe') await expect(page.locator('[data-import-row] b b')).toHaveCount(0)
  if (expected.ocr?.length) await expect(page.locator('[data-reconcile]')).toContainText('scanned')
  await btn(page, 'Discard or choose another file').click()
  await btn(page, 'Discard review').click()
  await expect(page.locator('[data-import=choose]')).toBeVisible()
}
test.use({ reducedMotion: 'reduce' })
test('Every synthetic statement through the application picker · scan, password, mapping and reconciliation', async ({
  page,
}) => {
  test.setTimeout(260000)
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.name))
  await open(page)
  let count = 0
  for (const name of Object.keys(fixtures)) {
    await read(page, name)
    await checkRows(page, name)
    count++
  }
  expect(problems).toEqual([])
  console.log(
    'Picker matrix ·',
    count,
    'fixtures · each expected date, merchant, signed amount and reconciliation state checked, or expected rejection',
  )
})
test('Cold OCR after offline boot · static allowlist, cancellation, no persisted statement data, manual posting with a broken worker', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(100000)
  const issues: string[] = [],
    workers: string[] = []
  page.on('pageerror', (e) => issues.push(e.name))
  page.on('console', (msg) => {
    if (/local-demo|Checkers|1820000|4242|%PDF/.test(msg.text())) issues.push('data in console')
  })
  const allowed = JSON.parse(readFileSync('public/shell-release.js', 'utf8').split(' = ')[1]).assets
  const traffic: Record<string, number> = {}
  context.on('request', (req) => {
    const type = req.resourceType()
    traffic[type] = (traffic[type] ?? 0) + 1
    const url = new URL(req.url())
    if (
      url.origin !== new URL(baseURL!).origin ||
      req.method() !== 'GET' ||
      req.postData() ||
      url.search ||
      (!Object.hasOwn(allowed, url.pathname) &&
        !['/sw.js', '/shell-release.js', '/budget', '/favicon.ico'].includes(url.pathname))
    )
      issues.push('unknown request ' + url.pathname)
  })
  page.on('worker', (worker) => workers.push(new URL(worker.url()).pathname))
  await page.goto('/budget')
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 25000 })
  await context.setOffline(true)
  await page.reload()
  await btn(page, 'Try sample day').click()
  await btn(page, 'Import statement').click()
  await read(page, 'scan')
  await expect(page.getByText('Reading a scanned page')).toBeVisible({ timeout: 15000 })
  await btn(page, 'Cancel').click()
  await expect(page.locator('[data-import=choose]')).toBeVisible()
  await read(page, 'scan')
  await checkRows(page, 'scan')
  await read(page, 'password')
  await checkRows(page, 'password')
  await page.keyboard.press('Escape')
  expect(workers).toContain('/reader/ocr.worker.js')
  expect(workers).toContain('/reader/pdf.worker.mjs')
  await expect.poll(() => page.workers().length).toBe(0)
  const audit = await page.evaluate(async () => {
    const cache = await caches.open((await caches.keys())[0])
    const paths = (await cache.keys()).map((e) => new URL(e.url).pathname)
    return {
      paths,
      local: localStorage.length,
      session: sessionStorage.length,
      url: location.pathname,
      history: JSON.stringify(history.state),
      cookie: document.cookie,
    }
  })
  expect(audit.paths.sort()).toEqual(Object.keys(allowed).sort())
  expect(audit).toMatchObject({ local: 0, session: 0, url: '/budget', cookie: '' })
  await noSampleRecords(page)
  expect(audit.history).not.toMatch(/local-demo|Checkers|1820000|4242|%PDF/)
  expect(issues).toEqual([])
  // Delete one static worker from this disposable browser profile only.
  await page.evaluate(async () => {
    const cache = await caches.open((await caches.keys())[0])
    await cache.delete('/reader/pdf.worker.mjs')
  })
  await btn(page, 'Import statement').click()
  await read(page, 'digital')
  await expect(page.locator('[data-import=error]')).toContainText(/unavailable|could not/i, {
    timeout: 10000,
  })
  await page.keyboard.press('Escape')
  await btn(page, 'Expense').first().click()
  await page.locator('dialog [name=amount]').fill('650')
  await page.locator('dialog [name=category]').selectOption({ label: 'Groceries' })
  await btn(page, 'Save expense').click()
  await page.getByRole('link', { name: 'Today' }).click()
  await expect(page.locator('[data-section=funds]')).toContainText('R590')
  await expect(page.locator('[data-section=score]')).toContainText('R12 500')
  expect(issues).toEqual([])
  const resources = await page.evaluate(() =>
    performance.getEntriesByType('resource').reduce((sum, entry) => {
      const resource = entry as PerformanceResourceTiming
      sum.encoded += resource.encodedBodySize
      sum.transferred += resource.transferSize
      return sum
    }, { encoded: 0, transferred: 0 }))
  console.log('Allowed origin', new URL(baseURL!).origin, 'GET by browser type', JSON.stringify(traffic),
    'Offline page resource timing bytes', JSON.stringify(resources))
  console.log(
    'Offline private document check ·',
    audit.paths.length,
    'static cache keys · no private requests, statement records, cookies or web storage · both workers closed',
  )
})
