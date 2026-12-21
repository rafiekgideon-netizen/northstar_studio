import { expect, test, type Page } from '@playwright/test'

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' })
const mixed = 'Log R650 Checkers groceries and move dental clinic pitch to Thu 5pm'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const funds = (page: Page) => page.locator('[data-section=funds]')
const approval = (page: Page) => button(page, 'Approve selected (1)')
async function openReview(page: Page) {
  await button(page, 'Co-Pilot').click()
  const command = page.getByLabel('Command or budget question')
  await command.fill(mixed)
  await command.press('Enter')
  await expect(button(page, 'Approve selected (0)')).toBeDisabled()
  const review = page.getByRole('dialog')
  await expect(review).toContainText('Which occurrence')
  await expect(review).toContainText('Groceries R700 · Week R1 240')
  await expect(review).toContainText('Groceries R50 · Week R590')
  await review.getByRole('checkbox', { name: /Select Checkers/ }).check()
  await approval(page).focus()
}

// A full native event loop turn would let Chromium update focus and hide the
// bug. Retain the actual outgoing button and issue queued input in the same turn.
for (const mode of ['no-preference', 'reduce'] as const) {
  test('G01 · discarded review ignores queued activations · ' + mode, async ({ page }) => {
    test.setTimeout(180_000)
    await page.goto('/')
    await button(page, 'Try sample day').click()
    let accepted = 0
    page.on('dialog', async dialog => {
      expect(dialog.message()).toBe('Discard unsaved changes?')
      accepted++
      await dialog.accept()
    })
    for (let i = 0; i < 12; i++) {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await openReview(page)
      await page.emulateMedia({ reducedMotion: mode })
      const method = (['Escape', 'Back', 'backdrop'] as const)[i % 3]
      const pointer = i % 2 === 0
      const observed = await approval(page).evaluate(async (target, opts) => {
        const button = target as HTMLButtonElement
        const dialog = button.closest('dialog')!
        const pose = dialog.querySelector('svg[data-node-state]')!
        const events = { receipt: false, confirmed: false }
        const watch = new MutationObserver(records => {
          if (records.some(record => record.oldValue === 'CONFIRMED') ||
            pose.getAttribute('data-node-state') === 'CONFIRMED') events.confirmed = true
          if (dialog.querySelector('.pilot-success') || document.querySelector('.toast')) events.receipt = true
        })
        watch.observe(dialog, { childList: true, subtree: true, attributes: true,
          attributeFilter: ['data-node-state'], attributeOldValue: true })
        const late = () => {
          // Emulate an activation queued for the previously focused element,
          // including a browser-synthesised click after the key press.
          const init = { bubbles: true, cancelable: true }
          button.dispatchEvent(new KeyboardEvent('keydown', { ...init, key: 'Enter' }))
          button.click()
          button.dispatchEvent(new KeyboardEvent('keyup', { ...init, key: ' ' }))
          if (opts.pointer) {
            button.dispatchEvent(new PointerEvent('pointerdown', init))
            button.dispatchEvent(new PointerEvent('pointerup', init))
            button.dispatchEvent(new MouseEvent('click', init))
          }
        }
        if (opts.method === 'Back') {
          await new Promise<void>(resolve => {
            window.addEventListener('popstate', () => { late(); resolve() }, { once: true })
            history.back()
          })
        } else {
          if (opts.method === 'backdrop') {
            dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: -10, clientY: -10 }))
          } else window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
          late()
        }
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        watch.disconnect()
        return events
      }, { pointer, method })
      await expect(page.locator('dialog[open]')).toHaveCount(0)
      expect(accepted).toBe(i + 1)
      expect(await funds(page).innerText()).toMatch(/R1\s240/)
      await expect(button(page, 'Co-Pilot')).toBeFocused()
      await expect(button(page, 'Edit Audit a dental practice')).toHaveCount(1)
      await expect(page.locator('[data-section=score]')).toContainText('R12 500')
      await expect(page.locator('.toast')).toHaveCount(0)
      expect(observed).toEqual({ receipt: false, confirmed: false })
      console.info('G01', mode, i + 1, method, pointer ? 'keys + pointer' : 'keys', 'unchanged')
    }
    // Re-opening checks the final before values as well as the earlier eleven.
    await openReview(page)
    await approval(page).evaluate(el => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click() })
    await expect(page.getByRole('dialog').getByRole('status')).toContainText('1 of 2 applied')
    await expect(page.locator('.pilot-receipt')).toHaveCount(1)
    await button(page, 'Done').click()
    await expect(funds(page)).toContainText('R590')
    await expect(button(page, 'Edit Audit a dental practice')).toHaveCount(1)
    await page.getByRole('link', { name: 'Budget', exact: true }).click()
    await expect(page.locator('.bu-cat').filter({ hasText: 'Groceries' }).locator('b')).toHaveText('R50')
    await expect(page.locator('.bu-hero-main')).toContainText('R1 410 spent')
  })
}

test('G01 · late submit cannot save a discarded expense, declined discard still permits a deliberate save', async ({ page }) => {
  await page.goto('/')
  await button(page, 'Try sample day').click()
  const fill = async () => {
    await button(page, 'Expense').click()
    await page.locator('[name=amount]').fill('650')
    await page.locator('[name=merchant]').fill('Checkers')
    await page.locator('[name=category]').selectOption({ label: 'Groceries' })
  }
  await fill()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  page.once('dialog', dialog => dialog.accept())
  const delivered = await button(page, 'Save expense').evaluate(target => {
    const form = (target as HTMLButtonElement).form!
    let reached = false
    form.addEventListener('submit', () => { reached = true }, { once: true })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    form.requestSubmit()
    return reached
  })
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  expect(await funds(page).innerText()).toMatch(/R1\s240/)
  expect(delivered).toBe(false)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await fill()
  page.once('dialog', dialog => dialog.dismiss())
  await page.keyboard.press('Escape')
  await expect(page.locator('[name=merchant]')).toHaveValue('Checkers')
  await button(page, 'Save expense').press('Enter')
  await expect(funds(page)).toContainText('R590')
})
