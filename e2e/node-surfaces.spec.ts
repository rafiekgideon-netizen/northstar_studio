import { expect, test, type Locator, type Page } from '@playwright/test'

test.use({ reducedMotion: 'reduce', serviceWorkers: 'block' })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const mark = (page: Page) => page.locator('.pilot-trigger .pilot-mark[data-node-mark]')
const display = (page: Page) => page.locator('dialog .sheet-head svg[data-node-state]')
const command = (page: Page) => page.getByLabel('Command or budget question')

async function target(control: Locator) {
  await expect(control).toBeInViewport()
  const box = (await control.boundingBox())!
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(48)
}

async function decorative(svg: Locator) {
  await expect(svg).toBeVisible()
  await expect(svg).toHaveAttribute('aria-hidden', 'true')
  await expect(svg).toHaveAttribute('focusable', 'false')
}

test('The same labelled keyboard trigger serves four routes, landscape and the collapsed rail', async ({ page }) => {
  await page.goto('/')
  await button(page, 'Try sample day').click()
  const trigger = button(page, 'Co-Pilot')
  for (const [route, scope] of [
    ['Today', 'daily'], ['Budget', 'budget'], ['Goal', 'goal'], ['Plan', 'month'],
  ]) {
    const link = page.getByRole('link', { name: route, exact: true })
    await link.click()
    await expect(link).toHaveAttribute('aria-current', 'page')
    await expect(trigger).toHaveCount(1)
    await target(trigger)
    await expect(trigger.locator('b')).toHaveText('Co-Pilot')
    await decorative(mark(page))
    await expect(mark(page)).toHaveAttribute('viewBox', '0 0 24 24')
    await trigger.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog')).toHaveAccessibleName(scope === 'month' ? 'AI Month Planner' : 'Co-Pilot')
    await expect(page.getByLabel('Workspace')).toHaveValue(scope)
    await expect(mark(page)).toBeHidden()
    await decorative(display(page))
    await expect(display(page)).toHaveAttribute('viewBox', '0 0 120 120')
    await expect(display(page).locator('[data-part=head] [data-part=optics]')).toHaveCount(1)
    await target(button(page, 'Close'))
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
    await expect(display(page)).toHaveCount(0)
  }
  await page.setViewportSize({ width: 812, height: 375 })
  await target(trigger)
  await decorative(mark(page))
  await page.setViewportSize({ width: 1366, height: 900 })
  await button(page, 'Collapse navigation').click()
  await target(trigger)
  await decorative(mark(page))
  await expect(trigger.locator('b')).toBeVisible()
  await expect(page.getByRole('navigation').getByRole('link')).toHaveCount(5)
})

test('Typing, a clock tick, theme and rotation preserve the portrait and draft. Back honours discard.', async ({ page }) => {
  await page.clock.install()
  await page.goto('/plan/month')
  await button(page, 'Try sample day').click()
  const trigger = button(page, 'Co-Pilot')
  await trigger.focus()
  await page.keyboard.press('Control+k')
  await command(page).focus()
  await expect(display(page)).toHaveAttribute('data-node-state', 'INPUT')
  const svg = display(page)
  const edge = svg.locator('[data-part=head] > path').first()
  await expect(edge).toHaveAttribute('stroke', '#CBD2DD')
  const gradients = await svg.locator('defs [id]').evaluateAll((els) => els.map(el => el.id))
  expect(new Set(gradients).size).toBe(5)
  // A reset would temporarily expose the original optics even in still mode.
  const changes = await svg.evaluateHandle((el) => {
    const mutations: string[] = []
    const observer = new MutationObserver(events => {
      for (const event of events) mutations.push(event.attributeName!)
    })
    observer.observe(el.querySelector('[data-part=optics]')!, { attributes: true, attributeFilter: ['display'] })
    return { el, mutations, observer }
  })
  await command(page).pressSequentially('Move the audit')
  await page.clock.fastForward(1200)
  await page.keyboard.press('Alt+Shift+l')
  await expect(edge).toHaveAttribute('stroke', '#364457')
  await expect(command(page)).toBeFocused()
  await page.setViewportSize({ width: 844, height: 390 })
  await page.setViewportSize({ width: 320, height: 700 })
  await expect(svg).toHaveAttribute('data-node-state', 'INPUT')
  expect(await changes.evaluate(({ el, mutations, observer }) => {
    observer.disconnect()
    return { retained: el.isConnected, mutations }
  })).toEqual({ retained: true, mutations: [] })
  await changes.dispose()
  await expect(command(page)).toHaveValue('Move the audit')
  // A real modal must keep keyboard focus away from the inert rail.
  await page.locator('.pilot-trigger').evaluate(el => (el as HTMLElement).focus())
  await expect(command(page)).toBeFocused()
  const prompts: string[] = []
  page.on('dialog', async d => {
    prompts.push(d.message())
    if (prompts.length === 1) await d.dismiss()
    else await d.accept()
  })
  await page.keyboard.press('Escape')
  await expect.poll(() => prompts.length).toBe(1)
  await expect(command(page)).toHaveValue('Move the audit')
  await page.goBack()
  await expect(trigger).toBeFocused()
  expect(prompts).toEqual(['Discard unsaved changes?', 'Discard unsaved changes?'])
  await expect(mark(page)).toBeVisible()
  await expect(mark(page).locator('path').first()).toHaveAttribute('stroke', '#364457')
  await page.keyboard.press('Meta+k')
  await expect(command(page)).toHaveValue('')
  await expect(svg).toHaveAttribute('data-node-state', 'READY')
})

test('A missing portrait and a failed renderer leave the same expense-only review and receipt usable', async ({ page }) => {
  // Test-only failure at the first renderer read. No production test hooks.
  await page.addInitScript(() => {
    const original = Object.getOwnPropertyDescriptor(SVGSVGElement.prototype, 'viewBox')!
    Object.defineProperty(SVGSVGElement.prototype, 'viewBox', {
      ...original,
      get(this: SVGSVGElement) {
        if (this.matches('.sheet-head svg[viewBox="0 0 120 120"]')) {
          document.documentElement.dataset.portraitFailed = 'true'
          throw new Error('No SVG renderer')
        }
        return original.get!.call(this)
      },
    })
  })
  await page.goto('/')
  await page.addStyleTag({ content: '.pilot-mark, .sheet-head svg[data-node-state] { display: none !important }' })
  await button(page, 'Try sample day').click()
  await button(page, 'Co-Pilot').click()
  await expect(page.locator('html')).toHaveAttribute('data-portrait-failed', 'true')
  await expect(display(page)).toBeHidden()
  await command(page).fill('Log R650 Checkers groceries and move dental clinic pitch to Thu 5pm')
  await command(page).press('Enter')
  const sheet = page.getByRole('dialog', { name: 'Review changes' })
  await expect(sheet).toContainText('Which occurrence')
  await expect(button(page, 'Approve selected (0)')).toBeDisabled()
  await sheet.getByRole('checkbox', { name: /Select Checkers/ }).check()
  await button(page, 'Approve selected (1)').click()
  await expect(sheet.getByRole('status')).toContainText('1 of 2 applied')
  await button(page, 'Done').click()
  await expect(page.locator('[data-section=funds]')).toContainText('R590')
  await expect(button(page, 'Edit Audit a dental practice')).toHaveCount(1)
  await expect(page.locator('[data-section=score]')).toContainText('R12 500')
})

test('Only the current clipboard request can replace its pending cue and status', async ({ page }) => {
  await page.clock.install()
  await page.goto('/')
  const requests = await page.evaluateHandle(() => {
    const pending: { resolve: () => void; reject: () => void }[] = []
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: () => new Promise<void>((resolve, reject) => pending.push({ resolve, reject })),
    } })
    return pending
  })
  await button(page, 'Co-Pilot').click()
  await button(page, 'Copy / Paste').click()
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 10000)))
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const status = page.getByRole('dialog').getByRole('status')
  const copy = button(page, 'Copy prompt')
  await copy.click()
  await expect(status).toContainText('Copying')
  await page.clock.runFor(300)
  await expect(display(page)).toHaveAttribute('data-node-state', 'PROCESSING')
  await page.clock.runFor(360)
  await expect(display(page)).toHaveAttribute('data-node-state', 'READY')
  await expect(status).toContainText('Copying')
  await page.getByLabel('Editable planning prompt').fill('Synthetic second request')
  await copy.click()
  await requests.evaluate(pending => pending[1].resolve())
  await expect(status).toContainText('Copied')
  await requests.evaluate(pending => pending[0].reject())
  await page.clock.runFor(500)
  await expect(display(page)).toHaveAttribute('data-node-state', 'READY')
  await expect(status).toContainText('Copied')
  await requests.dispose()
})

test('Replay a supported option, independent review and one verified lift. A repeated expense stays blocked.', async ({ page }) => {
  await page.clock.install()
  await page.goto('/goal')
  await button(page, 'Try sample day').click()
  await button(page, 'Co-Pilot').click()
  await page.getByLabel('Workspace').selectOption('review')
  await expect(page.getByRole('dialog')).toContainText('Next opening')
  await expect(display(page)).toHaveAttribute('data-node-state', 'SUGGEST')
  const expense = 'Log R650 Checkers groceries'
  await command(page).fill(expense + ' and move dental audit to Thu 5pm')
  await command(page).press('Enter')
  await expect(display(page)).toHaveAttribute('data-node-state', 'CLARIFY')
  await page.getByRole('checkbox', { name: /Select Checkers/ }).check()
  await expect(display(page)).toHaveAttribute('data-node-state', 'REVIEW')
  await button(page, 'Edit preview').click()
  await page.getByLabel('Amount in rand').fill('invalid')
  await button(page, 'Update preview').click()
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible()
  await expect(display(page)).toHaveAttribute('data-node-state', 'ERROR')
  await expect(button(page, 'Approve selected (1)')).toBeDisabled()
  await button(page, 'Cancel edits').click()
  await expect(display(page)).toHaveAttribute('data-node-state', 'REVIEW')
  await expect(button(page, 'Approve selected (1)')).toBeEnabled()
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 10000)))
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await button(page, 'Approve selected (1)').click()
  const receipt = page.getByRole('dialog').getByRole('status')
  await expect(receipt).toContainText('1 of 2 applied')
  await page.clock.runFor(270)
  await expect(display(page)).toHaveAttribute('data-node-state', 'CONFIRMED')
  await expect(display(page).locator('[data-part=head]')).toHaveAttribute('transform', /^translate\(0 -/)
  await page.clock.runFor(310)
  await expect(display(page)).toHaveAttribute('data-node-state', 'READY')
  await expect(receipt).toContainText('1 of 2 applied')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.clock.resume()
  await button(page, 'Done').click()
  await button(page, 'Co-Pilot').click()
  await command(page).fill(expense)
  await command(page).press('Enter')
  await expect(page.getByRole('dialog')).toContainText('Possible duplicate purchase')
  await expect(display(page)).toHaveAttribute('data-node-state', 'ERROR')
  await expect(button(page, 'Approve selected (0)')).toBeDisabled()
  await button(page, 'Reject all').click()
  await command(page).fill('How much did we spend at Checkers this month?')
  await command(page).press('Enter')
  await expect(page.locator('[data-recall]')).toContainText('R650 net spending')
})

test('An expired call option retires without a new question. Typing yes cannot approve.', async ({ page }) => {
  await page.clock.install()
  await page.goto('/')
  await button(page, 'Try sample day').click()
  await button(page, 'Co-Pilot').click()
  await command(page).fill('Can a 20-minute call fit after the last LAIS task?')
  await command(page).press('Enter')
  await expect(display(page)).toHaveAttribute('data-node-state', 'SUGGEST')
  await expect(page.locator('.pilot-answer')).toContainText('Nothing booked')
  await page.clock.fastForward(3 * 60 * 60 * 1000)
  await expect(page.locator('.pilot-answer')).toContainText('has passed')
  await expect(display(page)).toHaveAttribute('data-node-state', 'READY')
  await command(page).fill('yes')
  await command(page).press('Enter')
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('Try')
  await expect(display(page)).toHaveAttribute('data-node-state', 'ERROR')
  await expect(page.getByRole('button', { name: /Approve selected/ })).toHaveCount(0)
  await expect(page.locator('[data-section=funds]')).toContainText('R1 240')
})

test('Discard closes approval immediately even while its sheet is animating away', async ({ page }) => {
  await page.goto('/')
  await button(page, 'Try sample day').click()
  await button(page, 'Co-Pilot').click()
  await command(page).fill('Log R650 Checkers groceries')
  await command(page).press('Enter')
  await page.getByRole('checkbox', { name: /Select Checkers/ }).check()
  await button(page, 'Approve selected (1)').focus()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  page.once('dialog', dialog => dialog.accept())
  // Exercise the native dialog while its exit transition is pending.
  const inert = await page.locator('dialog[open]').evaluate(el => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    return el instanceof HTMLDialogElement && el.inert
  })
  expect(inert).toBe(true)
  await page.keyboard.press('Enter')
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await expect(page.locator('[data-section=funds]')).toContainText('R1 240')
  await expect(button(page, 'Co-Pilot')).toBeFocused()
})
