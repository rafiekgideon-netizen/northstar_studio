import { test, expect, type Page, type Locator } from '@playwright/test'
import { mkdirSync } from 'node:fs'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const view = (page: Page, day: string) => page.locator(`[data-plan-day="2027-${day}"]`)
const date = (page: Page, day: string) => page.locator(`[data-ruler-date="2027-${day}"]`)
async function sample(page: Page, path = '/plan/month') {
  await page.goto(path)
  await button(page, 'Try sample day').click()
  await expect(page.locator('.p27')).toBeVisible()
}
async function bounds(el: Locator) {
  await el.scrollIntoViewIfNeeded()
  return (await el.boundingBox())!
}
async function drag(page: Page, el: Locator, cancel = false) {
  const { x, y, width, height } = await bounds(el)
  const [cx, cy] = [x + width / 2, y + height / 2]
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  const step = await page
    .locator('[data-ruler-date]')
    .first()
    .evaluate((el) => el.getBoundingClientRect().width)
  await page.mouse.move(cx + step, cy, { steps: 8 })
  await expect(page.locator('.p27-snap')).toHaveCount(1)
  if (cancel) await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(page.locator('.p27-snap')).toHaveCount(0)
}

test('Plan · 365 dates, sample birthday, quarter, month cutoff and filters across Back', async ({ page }) => {
  await sample(page, '/plan/year')
  const days = await page
    .locator('[data-mini-date]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-mini-date')))
  expect(days).toHaveLength(365)
  expect(new Set(days).size).toBe(365)
  await expect(page.locator('.p27-quarter')).toContainText('Q2')
  await button(page, 'Next quarter').click()
  await expect(page.locator('.p27-quarter')).toContainText('Q3')
  const { x, y, width, height } = await bounds(page.locator('.p27-quarter'))
  await page.mouse.move(x + width * 0.45, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + width * 0.8, y + height / 2, { steps: 7 })
  await page.mouse.up()
  await expect(page.locator('.p27-quarter')).toContainText('Q2')
  await button(page, 'Filter calendar').click()
  const sheet = page.getByRole('dialog')
  await sheet.getByRole('button', { name: /Family/ }).click()
  await sheet.getByLabel(/Hide routines/).check()
  await button(page, 'Apply filters').click()
  await page.locator('[data-month="2027-07"]').click()
  await view(page, '07-30').tap()
  await expect(page.locator('#plan-agenda')).toContainText('Family birthday')
  await expect(page.locator('[data-tap]')).toHaveCount(7)
  await expect(page.locator('[data-paid-strip]')).toHaveCount(0)
  await expect(page.locator('.p27-score')).toContainText('Targets only')
  await page.goBack()
  await expect(page.locator('.p27-tiles')).toBeVisible()
  await expect(page.locator('[data-mini-date="2027-07-30"]')).toHaveAttribute('data-active', 'true')
  await expect(button(page, 'Clear calendar filters')).toContainText('Family')
  await button(page, 'Clear calendar filters').click()
  await button(page, 'Matrix').click()
  await expect(page.locator('[data-ruler-date]')).toHaveCount(365)
  await date(page, '07-30').click()
  await expect(page.locator('#plan-agenda')).toContainText('Family birthday')
  await page.goBack()
  await expect(page.locator('.p27-matrix')).toBeVisible()
  await expect(date(page, '07-30')).toBeInViewport()
})
test('Plan · matrix cancellation, release, cross-month Undo, resize and keyboard equivalents', async ({
  page,
}) => {
  test.setTimeout(95000)
  await page.setViewportSize({ width: 1440, height: 930 })
  await sample(page)
  await button(page, 'New entry').click()
  const sheet = page.getByRole('dialog')
  await sheet.locator('[name=title]').fill('Training trip')
  await sheet.locator('[name=pillar][value=family]').check()
  await sheet.locator('[name=date]').fill('2027-04-30')
  await sheet.locator('[name=allDay]').check()
  await sheet.locator('[name=last]').fill('2027-05-02')
  await button(page, 'Save task').click()
  await expect(sheet).toHaveCount(0)
  await expect(view(page, '04-30')).toHaveAttribute('aria-label', /Training trip/)
  await button(page, 'Year').click()
  await button(page, 'Matrix').click()
  const item = page.locator('.p27-block').filter({ hasText: 'Training trip' })
  await expect(item).toHaveCount(1)
  const stamp = await item.locator('..').getAttribute('data-span')
  const handle = button(page, 'Resize Training trip')
  await drag(page, item, true)
  await expect(sheet).toHaveCount(0)
  await expect(item).toHaveAttribute('aria-label', /30 Apr – 2 May/)
  await drag(page, item)
  await expect(item).toHaveAttribute('aria-label', /1 May – 3 May/)
  await expect(item.locator('..')).toHaveAttribute('data-span', stamp!)
  await expect(date(page, '04-30')).not.toHaveAttribute('aria-label', /Training trip/)
  await date(page, '05-01').click()
  for (const n of ['01', '02', '03'])
    await expect(view(page, '05-' + n)).toHaveAttribute('aria-label', /Training trip/)
  await expect(page.locator('#plan-agenda')).toContainText('1 May – 3 May')
  await expect(page.locator('.p27-score')).toContainText('R12 500')
  await button(page, 'Undo').click()
  await expect(view(page, '05-03')).not.toHaveAttribute('aria-label', /Training trip/)
  await button(page, 'Previous month').click()
  await expect(view(page, '04-30')).toHaveAttribute('aria-label', /Training trip/)
  await view(page, '04-30').click()
  await button(page, 'Year').click()
  await expect(item).toHaveAttribute('aria-label', /30 Apr – 2 May/)
  await drag(page, handle)
  await expect(item).toHaveAttribute('aria-label', /30 Apr – 3 May/)
  await handle.press('ArrowLeft')
  await handle.press('Enter')
  await expect(item).toHaveAttribute('aria-label', /30 Apr – 2 May/)
  await item.press('ArrowRight')
  await item.press('Enter')
  await expect(item).toHaveAttribute('aria-label', /1 May – 3 May/)
  await expect(item.locator('..')).toHaveAttribute('data-span', stamp!)
  await item.click()
  await expect(sheet.locator('[name=date]')).toHaveValue('2027-05-01')
  await expect(sheet.locator('[name=last]')).toHaveValue('2027-05-03')
})
test('Plan · manual milestones, duplicate protection, all 12 plates and a reversible LAIS classification', async ({
  page,
}) => {
  await sample(page)
  const amount = await page.locator('.p27-score').innerText()
  const flag = page.locator('#plan-agenda [aria-label^="LAIS Goal Action"][aria-pressed=true]').first()
  const name = await flag.getAttribute('aria-label')
  await flag.click()
  await expect(button(page, name!)).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.p27-score')).toHaveText(amount, { useInnerText: true })
  await button(page, 'Undo').click()
  await expect(button(page, name!)).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Add family dates').click()
  const paste = page.getByRole('dialog').locator('textarea')
  await paste.fill('2027-02-29 Bad date')
  await button(page, 'Review dates').click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('valid 2027 date')
  await paste.fill('2027-01-08 Celebration\n2027-01-08 Celebration')
  await button(page, 'Review dates').click()
  await button(page, 'Confirm 2 dates').click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('duplicate milestone')
  await button(page, 'Edit').click()
  await paste.fill('2027-01-08 Celebration')
  await button(page, 'Review dates').click()
  await button(page, 'Confirm 1 dates').click()
  await expect(page.locator('#plan-agenda')).toContainText('Celebration')
  for (let i = 0; i < 12; i++) {
    await page.getByLabel('Jump to month').selectOption(String(i))
    await expect(page.locator('[data-tap]')).toHaveCount(i + 1)
    await expect(page.locator('[data-paid-strip]')).toHaveCount(i < 5 ? 1 : 0)
  }
})
test('Plan · bill and payday links open their precise Budget source', async ({ page }) => {
  await sample(page)
  for (const [day, title] of [
    ['05-07', 'Insurance'],
    ['05-25', 'Salary 1'],
    ['05-31', 'Salary 2'],
  ]) {
    await view(page, day).click()
    await page.locator('#plan-agenda .p27-inspect').filter({ hasText: title }).click()
    await expect(page).toHaveURL(/budget$/)
    const sheet = page.getByRole('dialog')
    await expect(sheet.locator('[name=label]')).toHaveValue(title)
    await page.goBack()
    await expect(sheet).toHaveCount(0)
    await page.goBack()
    await expect(page).toHaveURL(/plan\/month$/)
    await expect(view(page, day)).toHaveAttribute('aria-pressed', 'true')
  }
})
test('Plan · responsive grids, matrix and 200% text reflow', async ({ page }) => {
  test.setTimeout(85000)
  await sample(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const capture = Boolean(process.env.PLAN_EVIDENCE)
  if (capture) mkdirSync('evidence/current', { recursive: true })
  for (const screen of ['Month', 'Year', 'Matrix']) {
    await button(page, screen).click()
    for (const width of [320, 360, 390, 412, 768, 844, 1366, 1440]) {
      await page.setViewportSize({ width, height: width === 844 ? 390 : 900 })
      for (const scale of width === 320 || width === 390 ? [100, 200] : [100]) {
        await page.evaluate((n) => (document.documentElement.style.fontSize = n + '%'), scale)
        await page.evaluate(() => document.fonts.ready)
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
          screen + ' ' + width + ' ' + scale,
        ).toBeLessThanOrEqual(width + 1)
        if (capture && (width === 390 || width === 1366))
          await page.screenshot({
            path: `evidence/current/Plan-${screen}-${width}-${scale}.png`,
            fullPage: true,
          })
      }
    }
  }
})

test('Plan · measured 365-date render at 390 px using Chromium CPU throttling', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'The CPU throttle uses the Chromium protocol.')
  test.setTimeout(90000)
  await sample(page, '/plan/year')
  const inspector = await page.context().newCDPSession(page)
  try {
    await inspector.send('Emulation.setCPUThrottlingRate', { rate: 4 })
    const samples: number[] = []
    for (let i = 0; i < 3; i++) {
      const ms = await page.evaluate(async () => {
        const target = Array.from(document.querySelectorAll<HTMLButtonElement>('.p27-seg button')).find(
          (el) => el.textContent?.trim() === 'Matrix',
        )!
        const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        const start = performance.now()
        target.click()
        while (
          document.querySelectorAll('[data-ruler-date]').length !== 365 &&
          performance.now() - start < 10000
        )
          await frame()
        await frame()
        return Math.round(performance.now() - start)
      })
      await expect(page.locator('[data-ruler-date]')).toHaveCount(365)
      samples.push(ms)
      await button(page, 'Grid').click()
      await expect(page.locator('[data-mini-date]')).toHaveCount(365)
    }
    console.log(
      'Plan 365-day matrix · sample workspace · Chromium 390 × 844 · CPU 4x slowdown · click to 365 ruler dates plus one animation frame (ms)',
      samples,
    )
  } finally {
    await inspector.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    await inspector.detach()
  }
})
