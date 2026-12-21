import { test, expect, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const click = (page: Page, name: string) => button(page, name).click()
const transient = (page: Page) =>
  page.evaluate(
    async () =>
      (await indexedDB.databases()).filter(
        (item) =>
          item.name?.startsWith('northstar27:diagnostics:') || item.name?.startsWith('northstar27:staging:'),
      ).length,
  )
async function setup(page: Page, panel: string) {
  await page.goto('/plan')
  await click(page, 'Settings')
  await click(page, panel)
  await expect(page.getByRole('heading', { name: panel, exact: true })).toBeVisible()
}
async function capture(page: Page, name: string) {
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...document.querySelectorAll('dialog[open] .sheet-body')].every(
          (el) => el.scrollWidth <= el.clientWidth + 1,
        ),
      ),
    )
    .toBe(true)
  if (process.env.RECOVERY_EVIDENCE)
    await page.screenshot({ path: process.env.RECOVERY_EVIDENCE + '/' + name + '.png' })
}
async function download(page: Page) {
  const pending = page.waitForEvent('download')
  await click(page, 'Download backup')
  const file = await pending
  expect(file.suggestedFilename()).toMatch(/^NORTHSTAR_27_\d{4}-\d{2}-\d{2}_complete_v2\.json$/)
  const value = JSON.parse(await readFile(await file.path(), 'utf8'))
  expect(value.counts.monthlyTargets).toBe(12)
  expect(Object.keys(value.rows)).toHaveLength(32)
  expect(value.extensions).toHaveLength(5)
  for (const key of ['outbox', 'remoteHeads', 'workspaces', 'boardBlobs', 'senderLeases', 'recoveryPoints'])
    expect(Object.hasOwn(value.rows, key)).toBe(false)
  await file.delete()
  return value
}
function seal(input: Record<string, unknown>) {
  const data = { ...input }
  delete data.contentSha256
  const json = JSON.stringify(data, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  )
  return { ...data, contentSha256: createHash('sha256').update(json).digest('hex') }
}
const inspect = (page: Page, data: unknown) =>
  page.locator('input[type=file][accept="application/json,.json"]').setInputFiles({
    name: 'fixture.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(data)),
  })

test('Recovery · self-contained export, corrupt file rejection, explicit restore and manual undo', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 684 })
  await setup(page, 'Backup and recovery')
  const value = await download(page)
  await inspect(page, value)
  await expect(page.getByText('No changes to apply.')).toBeVisible()
  await click(page, 'Cancel import')
  const id = 'synthetic-note'
  value.rows.boardItems.push({
    id,
    ownerId: value.sourceOwner,
    revision: 1,
    createdAt: value.createdAt,
    updatedAt: value.createdAt,
    deletedAt: null,
    lastOpId: 'trial',
    kind: 'note',
    text: '<script>Never run</script>',
    month: '2027-05',
    frame: { cx: 0.5, cy: 0.5, width: 0.6, height: 0.4 },
    rotationDeg: 17,
    layer: 0,
  })
  value.counts.boardItems++
  await inspect(page, value)
  await expect(page.getByRole('alert').filter({ hasText: 'integrity check failed' })).toBeVisible()
  await expect(button(page, 'Confirm restore')).toHaveCount(0)
  await inspect(page, seal(value))
  await expect(button(page, 'Confirm restore')).toBeEnabled()
  await capture(page, 'backup-320')
  await click(page, 'Confirm restore')
  await expect(page.getByText(/Restore verified/)).toBeVisible()
  expect((await download(page)).counts.boardItems).toBe(1)
  await click(page, 'Undo restore')
  await click(page, 'Confirm rollback')
  await expect(page.getByText(/pending work are back/)).toBeVisible()
  expect((await download(page)).counts.boardItems).toBe(0)
  await expect.poll(() => transient(page)).toBe(0)
  await page.keyboard.press('Escape')
  await expect(button(page, 'Backup and recovery')).toBeFocused()
})

test('A10 · run Diagnostics twice and recover the interrupted third workspace without touching saved contents', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await setup(page, 'Backup and recovery')
  const before = await download(page)
  await page.keyboard.press('Escape')
  await click(page, 'Diagnostics')
  for (const name of ['Run checks', 'Run again']) {
    await click(page, name)
    await expect(button(page, 'Copy report')).toBeVisible({ timeout: 25000 })
    await expect(page.locator('.ns-checks [data-status="Failed"]')).toHaveCount(0)
    for (const key of [
      'Calendar',
      'Agency',
      'Household',
      'Replay',
      'Local storage',
      'Restore failure',
      'Photo recovery',
    ])
      await expect(page.locator('.ns-checks summary').filter({ hasText: key })).toContainText('Passed')
    await expect(page.locator('.ns-checks summary').filter({ hasText: 'Hosted privacy' })).toContainText(
      'Untested',
    )
    await expect.poll(() => transient(page)).toBe(0)
    await click(page, 'Copy report')
    await expect(page.getByText('Report copied.')).toBeVisible()
    const report = await page.evaluate(() => navigator.clipboard.readText())
    expect(report.includes(before.sourceOwner)).toBe(false)
    for (const r of JSON.parse(report).checks)
      expect(Object.keys(r).sort()).toEqual(['at', 'expected', 'name', 'observed', 'remedy', 'status'])
  }
  await page.locator('.ns-checks summary').filter({ hasText: 'Photo recovery' }).click()
  await capture(page, 'diagnostics-390')
  await page.evaluate(() => {
    window.createImageBitmap = () => new Promise<ImageBitmap>(() => {})
  })
  await click(page, 'Run again')
  await expect(page.locator('.ns-checks summary').filter({ hasText: 'Restore failure' })).toContainText(
    'Passed',
  )
  await expect.poll(() => transient(page)).toBeGreaterThan(0)
  await page.reload()
  await expect(button(page, 'Settings')).toBeVisible()
  await expect.poll(() => transient(page)).toBe(0)
  await click(page, 'Settings')
  await click(page, 'Backup and recovery')
  const after = await download(page)
  expect(JSON.stringify(before.rows) === JSON.stringify(after.rows)).toBe(true)
  expect(JSON.stringify(before.extensions) === JSON.stringify(after.extensions)).toBe(true)
})
