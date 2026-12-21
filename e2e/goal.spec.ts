import { expect, test, type Page } from '@playwright/test'

const sheet = (page: Page) => page.getByRole('dialog', { name: 'Log MRR' })
const confirm = (page: Page) => sheet(page).getByRole('button', { name: 'Confirm result' })
const rack = (page: Page) => page.locator('.power-rack').first()

async function start(page: Page, url = '/goal') {
  await page.clock.setFixedTime(new Date('2027-05-05T14:55:00.000Z'))
  await page.goto(url)
  await expect(rack(page)).toBeVisible()
}

async function open(page: Page) {
  await page.getByRole('button', { name: 'Log MRR', exact: true }).first().click()
  await expect(sheet(page)).toBeVisible()
}

async function paid(page: Page, name: string, rate: string) {
  await open(page)
  const d = sheet(page)
  if (name) await d.getByLabel('Client name').fill(name)
  else await d.locator('[name=client]').selectOption({ index: 1 })
  await d.locator('[name=rate]').fill(rate)
  await d.getByLabel(/signed monthly retainer/).check()
  await d.getByLabel('First payment received.').check()
  await confirm(page).click()
  await expect(d).toHaveCount(0)
}

test('Effort leaves both tracks alone. Require signature and payment, count a second agreement once per client', async ({
  page,
}) => {
  await start(page, '/')
  await page.getByRole('button', { name: 'Try sample day', exact: true }).click()
  await page.getByRole('checkbox', { name: /Complete Audit a dental practice/i }).tap()
  await expect(rack(page)).toHaveAttribute('data-bays', '2.5')
  await expect(rack(page)).toHaveAttribute('data-markers', '3')
  await open(page)
  const d = sheet(page)
  await d.getByLabel('Client name').fill('Synthetic studio')
  await d.locator('[name=rate]').fill('5000')
  await confirm(page).click()
  await expect(d.getByRole('alert')).toContainText('signed')
  await d.getByLabel(/signed monthly retainer/).check()
  await confirm(page).click()
  await expect(d.getByRole('alert')).toContainText('payment')
  await d.getByLabel('First payment received.').check()
  await expect(d.locator('.res-preview')).toContainText('R17 500 MRR · 4 clients')
  // Two synchronous clicks must still produce one agreement, one receipt and one effect.
  await confirm(page).evaluate((b) => {
    if (b instanceof HTMLButtonElement) {
      b.click()
      b.click()
    }
  })
  await expect(d).toHaveCount(0)
  await expect(rack(page)).toHaveAttribute('data-bays', '3.5')
  await expect(rack(page)).toHaveAttribute('data-markers', '4')
  await page.getByRole('link', { name: 'Goal', exact: true }).click()
  await expect(page.locator('.ng-totals')).toContainText('R17 500')
  await paid(page, '', '2500')
  await expect(page.locator('.ng-totals')).toContainText('R20 000')
  await expect(rack(page)).toHaveAttribute('data-markers', '4')
  await expect(page.locator('.res-panel .res-row')).toHaveCount(5)
})

test('Two clients, one renewal and churn preserve exact fractional bays, remaining MRR and history', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await start(page)
  await paid(page, 'First synthetic client', '7 500')
  await expect(rack(page)).toHaveAttribute('data-bays', '1.5')
  await expect(rack(page)).toHaveAttribute('data-markers', '1')
  await paid(page, 'Another synthetic client', '2 500')
  await expect(page.locator('.ng-totals')).toContainText('R10 000')
  const first = page.locator('.res-panel .res-row').filter({ hasText: 'First synthetic client' })
  await first.click()
  await page.getByRole('dialog').getByRole('button', { name: 'Renewal' }).click()
  await confirm(page).click()
  await expect(sheet(page).getByRole('alert')).toContainText('order')
  await sheet(page).getByLabel('Order on this day').fill('2')
  await confirm(page).click()
  await expect(sheet(page)).toHaveCount(0)
  await expect(rack(page)).toHaveAttribute('data-bays', '2')
  await expect(rack(page)).toHaveAttribute('data-markers', '2')
  await first.click()
  await page.getByRole('dialog').getByRole('button', { name: 'Churn' }).click()
  await sheet(page).getByLabel('Order on this day').fill('3')
  await confirm(page).click()
  await expect(rack(page)).toHaveAttribute('data-bays', '0.5')
  await expect(rack(page)).toHaveAttribute('data-markers', '1')
  await expect(first).toContainText('Ended')
  await first.click()
  await expect(page.locator('.res-event')).toHaveCount(3)
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Reactivate' })).toBeVisible()
})

test('Correction shows month-end consequences, posts neutral receipt and exposes the original', async ({
  page,
}) => {
  await start(page, '/')
  await page.getByRole('button', { name: 'Try sample day', exact: true }).click()
  await page.getByRole('link', { name: 'Goal', exact: true }).click()
  const first = page.locator('.res-panel .res-row').filter({ hasText: 'Alto Dental' })
  await first.click()
  await page.getByRole('dialog').getByRole('button', { name: 'Correct' }).click()
  const d = sheet(page)
  await d.locator('[name=rate]').fill('7000')
  await d.getByLabel('Reason for correction').fill('Retainer reconciliation')
  await d.getByLabel(/signed monthly retainer/).check()
  await d.getByLabel('First payment received.').check()
  await expect(d.locator('.res-preview')).toContainText('Affected month ends')
  await expect(d.locator('.res-preview')).toContainText('31 Jan')
  await confirm(page).click()
  await expect(page.locator('.ng-totals')).toContainText('R14 500')
  await expect(page.locator('.toast')).toHaveAttribute('data-feedback', 'normal')
  await first.click()
  await expect(page.getByRole('dialog')).toContainText('Retainer reconciliation')
  await expect(page.getByRole('dialog')).toContainText('Superseded')
})

test('Haptics are opt-in. Reduced motion removes the paid sweep but keeps a single static receipt and the selected pulses', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const pulses: unknown[] = []
    Object.defineProperty(navigator, 'vibrate', {
      configurable: true,
      value: (pattern: unknown) => {
        pulses.push(pattern)
        document.documentElement.dataset.pulses = JSON.stringify(pulses)
        return true
      },
    })
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...args: Parameters<Element['animate']>) {
      const duration = args[1]
      if (this.closest('svg.power-rack') && typeof duration === 'object' && duration.duration === 520) {
        document.documentElement.dataset.paidSweep = 'seen'
      }
      return animate.apply(this, args)
    }
  })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await start(page, '/')
  await page.getByRole('button', { name: 'Try sample day', exact: true }).click()
  await page.getByRole('checkbox', { name: /Complete Audit a dental practice/i }).tap()
  await expect(page.getByRole('checkbox', { name: /Reopen Audit a dental practice/i })).toBeChecked()
  const root = page.locator('html')
  expect(await root.getAttribute('data-pulses')).toBeNull()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByLabel('Haptic feedback').check()
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('checkbox', { name: /Complete Send the HVAC pitch/i }).tap()
  await expect(root).toHaveAttribute('data-pulses', '[10]')
  await page.getByRole('link', { name: 'Goal', exact: true }).click()
  await paid(page, 'Pulse test', '5000')
  await expect(root).toHaveAttribute('data-pulses', '[10,[15,40,25]]')
  await expect(page.locator('.toast')).toHaveCount(1)
  await expect(page.locator('.toast')).toContainText('+R5 000 · R17 500 MRR · 4 clients')
  expect(await root.getAttribute('data-paid-sweep')).toBeNull()
  await page.getByRole('link', { name: 'Today', exact: true }).click()
  await expect(rack(page)).toHaveAttribute('data-bays', '3.5')
  await expect(root).toHaveAttribute('data-pulses', '[10,[15,40,25]]')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await paid(page, 'Motion test', '5000')
  await expect(root).toHaveAttribute('data-paid-sweep', 'seen')
  await expect(root).toHaveAttribute('data-pulses', '[10,[15,40,25],[15,40,25]]')
})

test('Nine clients and R52 000 show R2 000 overdrive with one client still missing', async ({ page }) => {
  await start(page)
  for (let i = 1; i <= 9; i++) await paid(page, 'Synthetic agency ' + i, i === 9 ? '12000' : '5000')
  await expect(rack(page)).toHaveAttribute('data-bays', '10')
  await expect(rack(page)).toHaveAttribute('data-markers', '9')
  await expect(page.locator('.ng-under')).toContainText('Overdrive +R2 000')
  await expect(page.locator('.ng-annual')).toContainText('1 client left')
  await expect(page.locator('.ng-annual')).toBeVisible()
})
