import { expect, test, type Page } from '@playwright/test'

test.use({ reducedMotion: 'reduce', serviceWorkers: 'block' })

const command = 'Log R650 Checkers groceries and move dental audit to Thu 5pm'
const sheet = (page: Page) => page.getByRole('dialog')
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const input = (page: Page) => page.getByLabel('Command or budget question')
const audit = (page: Page) => button(page, 'Edit Audit a dental practice')
const expense = (page: Page) => sheet(page).getByRole('checkbox', { name: /Select Checkers/ })
const move = (page: Page) => sheet(page).getByRole('checkbox', { name: /Select Audit a dental practice/ })
const funds = (page: Page) => page.locator('[data-section=funds]')

async function preview(page: Page) {
  await button(page, 'Co-Pilot').click()
  await input(page).fill(command)
  await input(page).press('Enter')
  await expect(button(page, 'Approve selected (0)')).toBeDisabled()
  await expect(sheet(page)).toContainText('Which occurrence')
  await expect(sheet(page).locator('svg[data-node-state]')).toHaveAttribute('data-node-state', 'CLARIFY')
  await sheet(page)
    .getByRole('button', { name: /Audit a dental practice.*Wednesday/ })
    .click()
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await button(page, 'Try sample day').click()
  await expect(funds(page)).toContainText('R1 240')
})

for (const both of [false, true]) {
  test(
    'Mixed command • ' + (both ? 'both in a single approval' : 'move only, no posting'),
    async ({ page }) => {
      await preview(page)
      await expect(sheet(page)).toContainText('Thursday, 6 May 2027 · 17:00 SAST · 25 min')
      await move(page).check()
      const display = sheet(page).locator('svg[data-node-state]')
      await expect(display).toHaveAttribute('data-node-state', 'REVIEW')
      await page.keyboard.press('Alt+Shift+l')
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
      await expect(display).toHaveAttribute('data-node-state', 'REVIEW')
      await expect(move(page)).toBeChecked()
      await expect(expense(page)).not.toBeChecked()
      if (both) await expense(page).check()
      const count = both ? 2 : 1
      await expect(funds(page)).toContainText('R1 240')
      await button(page, 'Approve selected (' + count + ')').click()
      await expect(sheet(page)).toContainText(count + ' of 2 applied')
      await button(page, 'Done').click()
      await expect(sheet(page)).toHaveCount(0)
      await expect(funds(page)).toContainText(both ? 'R590' : 'R1 240')
      await expect(page.locator('[data-section=score]')).toContainText('R12 500')
      await expect(audit(page)).toHaveCount(0)
      await page.getByLabel('Choose a 2027 date').fill('2027-05-06')
      await audit(page).click()
      await expect(sheet(page).locator('[name=time]')).toHaveValue('17:00')
      await expect(sheet(page).locator('[name=duration]')).toHaveValue('25')
      await sheet(page).getByText('Entry history').click()
      await expect(sheet(page)).toContainText('Original slot · 5 May')
    },
  )
}

test('Introduced GP Tyres overlap cannot be approved, rejection leaves both ledgers intact', async ({
  page,
}) => {
  await page.locator('[data-capture]:visible').first().click()
  const d = sheet(page)
  await d.locator('[name=title]').fill('GP Tyres handover')
  await d.locator('[name=pillar][value=dayJob]').check()
  await d.locator('[name=date]').fill('2027-05-06')
  await d.locator('[name=time]').fill('17:00')
  await button(page, 'Save task').click()
  await expect(d).toHaveCount(0)
  await page.getByLabel('Choose a 2027 date').fill('2027-05-05')
  await preview(page)
  await expect(d).toContainText('Overlaps “GP Tyres handover”')
  await expect(d.locator('svg[data-node-state]')).toHaveAttribute('data-node-state', 'ERROR')
  await expect(d.getByRole('checkbox').last()).toBeDisabled()
  await expense(page).check()
  await expect(d.locator('svg[data-node-state]')).toHaveAttribute('data-node-state', 'REVIEW')
  await expect(button(page, 'Approve selected (1)')).toBeEnabled()
  await button(page, 'Reject all').click()
  await expect(input(page)).toHaveValue(command)
  await button(page, 'Close').click()
  await expect(d).toHaveCount(0)
  await expect(funds(page)).toContainText('R1 240')
  await expect(audit(page)).toHaveCount(1)
})

test('Midnight invalidates acceptance and keeps the edited proposal for review', async ({ page }) => {
  await page.clock.install()
  await preview(page)
  await expense(page).check()
  const card = sheet(page).locator('.pilot-card').first()
  await card.getByRole('button', { name: 'Edit preview' }).click()
  await card.getByLabel('Merchant').fill('Checkers local')
  await card.getByRole('button', { name: 'Update preview' }).click()
  await page.clock.fastForward(8 * 60 * 60 * 1000)
  await expect(button(page, 'Approve selected (1)')).toHaveCount(0)
  await expect(sheet(page).locator('svg[data-node-state]')).toHaveAttribute('data-node-state', 'ERROR')
  await button(page, 'Refresh changed values').click()
  await expect(card).toContainText('Checkers local')
  await expect(button(page, 'Approve selected (0)')).toBeDisabled()
  await expect(funds(page)).toContainText('R1 240')
})

test('At 320 px and double text size, ambiguous recall asks for scope and preview edits reflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.addStyleTag({ content: 'html {font-size: 200% !important}' })
  await button(page, 'Co-Pilot').tap()
  await input(page).fill('What about last month?')
  await input(page).press('Enter')
  await expect(sheet(page).getByRole('alert')).toContainText('Choose the scope')
  await expect(sheet(page)).toHaveAccessibleName('Co-Pilot')
  await expect(button(page, 'Close')).toBeInViewport()
  await input(page).fill('How much did we spend at Checkers this month?')
  await input(page).press('Enter')
  await expect(page.locator('[data-recall]')).toContainText('No confirmed matching purchases')
  await input(page).fill(command)
  await input(page).press('Enter')
  await sheet(page).getByRole('button', { name: 'Edit preview' }).tap()
  await expect(sheet(page)).toHaveAccessibleName('Review changes')
  expect(await sheet(page).locator('.sheet-head').evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1)
  const card = sheet(page).locator('.pilot-card').first()
  await expect(card.getByLabel('Merchant')).toHaveValue('Checkers')
  const title = await card.locator('.pilot-select strong').boundingBox()
  expect(title!.width).toBeGreaterThan(120)
  expect(
    await sheet(page)
      .locator('.sheet-body')
      .evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBeLessThanOrEqual(1)
  await button(page, 'Reject all').tap()
  await expect(input(page)).toHaveValue(command)
  await expect(funds(page)).toContainText('R1 240')
})
