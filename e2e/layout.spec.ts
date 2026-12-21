import { expect, test, type Page } from '@playwright/test'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const row = (p: Page, id: string) => p.locator('[data-layout-id="' + id + '"]')
const editIds = (p: Page) =>
  p.locator('[data-layout-id]').evaluateAll((items) => items.map((i) => i.getAttribute('data-layout-id')))
const dayIds = (p: Page) =>
  p.locator('[data-section]').evaluateAll((items) => items.map((i) => i.getAttribute('data-section')))

async function trySample(p: Page) {
  await p.goto('/')
  await button(p, 'Try sample day').click()
  await expect(p.locator('[data-section="score"]')).toContainText('12 500')
}

async function open(p: Page) {
  await button(p, 'Edit layout').click()
  await expect(p.locator('.arrange-list')).toBeVisible()
}

async function save(p: Page) {
  await button(p, 'Done').click()
  await expect(p.locator('.arrange-list')).toHaveCount(0)
}

async function slide(p: Page, from: string, to: string) {
  await row(p, from).locator('.arrange-grip').dragTo(row(p, to), { steps: 14 })
}

test('Drag, tap, position and keyboard moves respect Undo, Cancel and daily reset', async ({ page }) => {
  await trySample(page)
  const baseline = await dayIds(page)
  expect(baseline.slice(0, 4)).toEqual(['score', 'funds', 'quick', 'actions'])
  const titles = await page.locator('[data-section="actions"]').innerText()
  await open(page)
  await slide(page, 'funds', 'actions')
  expect((await editIds(page)).slice(0, 4)).toEqual(['score', 'quick', 'actions', 'funds'])
  await slide(page, 'funds', 'actions')
  expect((await editIds(page)).slice(0, 4)).toEqual(['score', 'quick', 'funds', 'actions'])
  await button(page, 'Undo move').click()
  expect((await editIds(page))[3]).toBe('funds')
  await button(page, 'Weekly funds').tap()
  await button(page, 'Up').tap()
  await expect(page.locator('.arrange-announce')).toContainText('Weekly funds, 3 of')
  await page.getByRole('combobox', { name: 'Move to position' }).selectOption('1')
  await expect(button(page, 'Up')).toBeDisabled()
  await expect(button(page, 'Weekly funds')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(button(page, 'Weekly funds')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await expect(page.locator('.arrange-list')).toHaveCount(0)
  await expect(page.locator('[data-section]').first()).toHaveAttribute('data-section', 'funds')
  await button(page, 'Undo').click()
  expect(await dayIds(page)).toEqual(baseline)
  await open(page)
  await button(page, 'Weekly funds').click()
  await button(page, 'Up').click()
  await save(page)
  await open(page)
  await button(page, 'Reset this day').click()
  expect(await editIds(page)).toEqual(baseline)
  await button(page, 'Cancel').click()
  await expect(page.locator('[data-section]').first()).toHaveAttribute('data-section', 'funds')
  await open(page)
  await button(page, 'Reset this day').click()
  await save(page)
  expect(await dayIds(page)).toEqual(baseline)
  expect(await page.locator('[data-section="actions"]').innerText()).toBe(titles)
  await expect(page.locator('[data-section="score"]')).toContainText('12 500')
})

test('An edited order belongs to 5 May through navigation, day changes and a fresh launch', async ({
  page,
}) => {
  await trySample(page)
  await open(page)
  await button(page, 'Weekly funds').click()
  await button(page, 'Up').click()
  await save(page)
  await page.getByRole('link', { name: 'Goal', exact: true }).click()
  await expect(page).toHaveURL(/\/goal$/)
  await expect(page.locator('.route h1')).toHaveText('Goal')
  await page.getByRole('link', { name: 'Today', exact: true }).click()
  await expect(page.locator('[data-section]').first()).toHaveAttribute('data-section', 'funds')
  await page.locator('[data-date="2027-05-06"]').click()
  await expect(page.locator('[data-section]').first()).toHaveAttribute('data-section', 'score')
  await page.locator('[data-date="2027-05-05"]').click()
  await expect(page.locator('[data-section]').first()).toHaveAttribute('data-section', 'funds')
  page.once('dialog', (dialog) => dialog.accept())
  await page.reload()
  await button(page, 'Try sample day').click()
  await expect(page.locator('[data-section]').first()).toHaveAttribute('data-section', 'score')
})

test('A cancelled touch and an interrupted drag preserve the draft after edge scrolling and resize', async ({
  page,
}) => {
  await trySample(page)
  await open(page)
  const baseline = await editIds(page)
  const grip = row(page, 'funds').locator('.arrange-grip')
  await grip.hover()
  const box = (await grip.boundingBox())!
  const body = page.locator('dialog[open] .sheet-body')
  const area = (await body.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  const protocol = await page.context().newCDPSession(page)
  await protocol.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await expect(row(page, 'funds')).toHaveAttribute('data-lifted', 'true')
  await protocol.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ x, y: area.y + area.height - 3 }],
  })
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(16)
  await protocol.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
  await expect(row(page, 'funds')).not.toHaveAttribute('data-lifted', 'true')
  expect(await editIds(page)).toEqual(baseline)
  await grip.hover()
  await page.mouse.down()
  await expect(row(page, 'funds')).toHaveAttribute('data-lifted', 'true')
  await page.setViewportSize({ width: 768, height: 700 })
  await page.mouse.up()
  await expect(row(page, 'funds')).not.toHaveAttribute('data-lifted', 'true')
  expect(await editIds(page)).toEqual(baseline)
  await expect(button(page, 'Undo move')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(page.locator('.arrange-list')).toHaveCount(0)
  await expect(button(page, 'Edit layout')).toBeFocused()
})

test('The editing day stays pinned as SAST passes midnight', async ({ page }) => {
  await page.clock.install({ time: new Date('2027-05-05T21:59:40Z') })
  await page.goto('/')
  await open(page)
  await button(page, 'Weekly funds').click()
  await button(page, 'Up').click()
  await page.clock.fastForward(25_000)
  await expect(page.locator('.arrange-changed')).toContainText('5 May only')
  await save(page)
  await expect(page.locator('[data-section]').first()).toHaveAttribute('data-section', 'score')
  await page.locator('[data-date="2027-05-05"]').click()
  await expect(page.locator('[data-section]').first()).toHaveAttribute('data-section', 'funds')
})

test('Back offers a discard decision, then Forward cannot apply the abandoned layout', async ({ page }) => {
  await trySample(page)
  const baseline = await dayIds(page)
  await open(page)
  await button(page, 'Weekly funds').click()
  await button(page, 'Up').click()
  const prompts: string[] = []
  page.on('dialog', async (dialog) => {
    prompts.push(dialog.message())
    if (prompts.length === 1) await dialog.dismiss()
    else await dialog.accept()
  })
  await page.goBack()
  await expect.poll(() => prompts.length).toBe(1)
  expect((await editIds(page))[0]).toBe('funds')
  await page.goBack()
  await expect(page.locator('.arrange-list')).toHaveCount(0)
  expect(prompts).toEqual(['Discard unsaved changes?', 'Discard unsaved changes?'])
  await page.goForward()
  expect(await dayIds(page)).toEqual(baseline)
})
