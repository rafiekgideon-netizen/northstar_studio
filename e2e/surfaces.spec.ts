import { test, expect, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const link = (p: Page, name: string) => p.getByRole('link', { name, exact: true })
const sizes = [
  [390, 844, 100],
  [1366, 920, 100],
  [320, 640, 100],
  [360, 740, 100],
  [412, 915, 100],
  [768, 1024, 100],
  [844, 390, 100],
  [1440, 900, 100],
  [320, 640, 200],
  [390, 844, 200],
]
test.use({ reducedMotion: 'reduce', serviceWorkers: 'block' })

test('signed-out auth gate exposes accessible, touch-sized Google sign-in in both themes', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.name + ': ' + e.message))

  for (const theme of ['dark', 'light'] as const) {
    for (const [width, height] of [
      [390, 844],
      [1366, 920],
    ]) {
      await page.setViewportSize({ width, height })
      await page.goto('/')
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t
      }, theme)
      const signIn = button(page, 'Sign in with Google')
      await expect(signIn).toBeVisible()
      await signIn.focus()
      await expect(signIn).toBeFocused()
      const box = await signIn.boundingBox()
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(48)
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(48)
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(overflow, `${theme} ${width}x${height} horizontal overflow`).toBeLessThanOrEqual(1)
    }
  }
  expect(errors).toEqual([])
})

test.skip('Plan, Budget, import, Co-Pilot, settings and review reflow at phone, tablet, landscape and desktop sizes', async ({
  page,
}) => {
  // Blocked: Access.tsx requires Firebase Google sign-in and has no 'Try sample day' entry.
  // Enable once an approved, isolated synthetic auth fixture is configured.
  test.setTimeout(180000)
  const captures = !!process.env.CAPTURE_EVIDENCE
  const dir = 'evidence/pass2'
  if (captures) mkdirSync(dir, { recursive: true })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.name))
  await page.goto('/plan/month')
  await button(page, 'Try sample day').click()
  await page.evaluate(() => document.fonts.ready)
  async function check(label: string) {
    for (const [width, height, percent] of sizes) {
      await page.setViewportSize({ width, height })
      const overflow = await page.evaluate(async (scale) => {
        document.documentElement.style.fontSize = scale + '%'
        await new Promise(requestAnimationFrame)
        const dialog = document.querySelector('dialog[open]')
        if (!dialog) {
          const trigger = document.querySelector('.pilot-trigger')!.getBoundingClientRect(),
            link = document.querySelector('.nav-key')!.getBoundingClientRect()
          if (matchMedia('(max-width:939px) and (min-height:461px)').matches && trigger.bottom > link.top)
            return 1000
        }
        const el = dialog?.querySelector('.sheet-body') ?? document.documentElement
        const screen = dialog ?? document.documentElement
        return Math.max(screen.scrollWidth - screen.clientWidth, el.scrollWidth - el.clientWidth)
      }, percent)
      if (overflow > 1)
        errors.push(label + ' ' + width + ' × ' + height + ' at ' + percent + '% over by ' + overflow + 'px')
      if (captures && !['ReviewPDF', 'Groceries'].includes(label) && [390, 1366].includes(width) && percent === 100) {
        await page.screenshot({ path: dir + '/' + label + '-' + width + '.png' })
      }
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '100%'
    })
  }
  const close = async () => {
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  await check('Month')
  await button(page, 'Year').click()
  await expect(page).toHaveURL(/year$/)
  await check('Year')
  await page.setViewportSize({ width: 1366, height: 920 })
  await button(page, 'Matrix').click()
  await expect(page.locator('[data-ruler-date]')).toHaveCount(365)
  if (captures) await page.screenshot({ path: dir + '/Matrix-1366.png' })
  await link(page, 'Budget').click()
  await expect(page.locator('h1')).toHaveText('Budget')
  await check('Weekly')
  await button(page, 'Monthly').click()
  await check('Monthly')
  await button(page, 'Cash flow').click()
  await check('Cash')
  await button(page, 'Import statement').click()
  await check('Picker')
  await page.locator('input[type=file]').setInputFiles(path.resolve('fixtures/statements/digital.pdf'))
  await expect(page.locator('[data-reconcile=balanced]')).toBeVisible()
  await check('ReviewPDF')
  await page.locator('[data-merchant="Checkers"]').click()
  await check('Groceries')
  await page.setViewportSize({ width: 390, height: 415 })
  await page.getByLabel('Merchant or payer').focus()
  await page.getByLabel('Merchant or payer').scrollIntoViewIfNeeded()
  await expect(page.getByLabel('Merchant or payer')).toBeInViewport()
  await page.setViewportSize({ width: 390, height: 844 })
  await close()
  await link(page, 'Today').click()
  await button(page, 'Co-Pilot').click()
  await check('Command')
  await page.getByLabel('Command or budget question').fill('Can we afford R800 this week?')
  await button(page, 'Ask locally').click()
  await expect(page.locator('[data-recall]')).toBeVisible()
  await check('Recall')
  await close()
  await button(page, 'Settings').click()
  await check('Settings')
  await close()
  await page.locator('[data-review=month]').click()
  await check('Reflection')
  await close()
  expect(errors).toEqual([])
})
