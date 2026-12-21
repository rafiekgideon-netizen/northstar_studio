import { test, expect, type Page } from '@playwright/test'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const digest = 'e'.repeat(64)
const first = '11111111-1111-4111-8111-111111111111'
const second = '22222222-2222-4222-8222-222222222222'
test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' })
test('On-device work and preferences survive reload and sample isolation', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-05-05T14:55:00Z'))
  await page.goto('/')
  await button(page, 'Use on this device').click()
  await page.locator('[data-section=quick] [data-capture]').click()
  await page.locator('[name=title]').fill('Personal test entry')
  await button(page, 'Save task').click()
  await expect(page.locator('dialog')).toHaveCount(0)
  await button(page, 'Settings').click()
  await button(page, 'Light').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await button(page, 'Try sample day').click()
  await expect(page.locator('[data-section=score]')).toContainText('12 500')
  await expect(page.locator('main')).not.toContainText('Personal test entry')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(page.locator('main')).toContainText('Personal test entry')
  await expect(page.locator('[data-section=score]')).not.toContainText('12 500')
  await expect(button(page, 'Use on this device')).toHaveCount(0)
})
test('Invitation and expired link are scrubbed before an account or worker is opened', async ({ page }) => {
  const authRequests: string[] = []
  await page.route('**/api/auth', (route) => {
    authRequests.push(route.request().method())
    return route.abort()
  })
  await page.goto('/auth/callback#token_hash=' + digest + '&type=invite')
  await expect(page.getByRole('heading', { name: 'Accept invitation' })).toBeVisible()
  await expect(page.locator('form')).toContainText('at least 12 characters')
  await expect(page.locator('form')).not.toContainText(/Vercel|site sign-in/i)
  await expect(page).toHaveURL(/\/auth\/callback$/)
  expect(await page.evaluate(async () => (await indexedDB.databases()).length)).toBe(0)
  await page.getByLabel('New password').fill('first-synthetic-value')
  await page.goto('/auth/callback#type=recovery&token_hash=' + digest)
  await expect(page.getByRole('heading', { name: 'Set a new password' })).toBeVisible()
  await expect(page).toHaveURL(/\/auth\/callback$/)
  await expect(page.getByLabel('New password')).toHaveValue('')
  await page.goto('/auth/callback#unexpected')
  await expect(page.getByRole('status')).toContainText('invalid or expired')
  await expect(page).toHaveURL(/\/auth\/callback$/)
  await page.goto('/auth/callback#token_hash=' + digest + '&type=invite&type=recovery')
  await expect(page.getByRole('status')).toContainText('invalid or expired')
  await expect(page).toHaveURL(/\/auth\/callback$/)
  expect(authRequests).toEqual([])
  await page.goto('/goal#token_hash=' + digest + '&type=invite')
  await expect(page.getByRole('status')).toContainText('invalid or expired')
  await page.goto('/plan#error=expired')
  await expect(page.getByRole('status')).toContainText('invalid or expired')
  await expect(page).toHaveURL(/\/plan$/)
  await button(page, 'Open on-device planner').click()
  await expect(page.locator('.route')).toBeVisible()
})
test('Two synthetic identities · separate saved work, multi-tab lock and denial on reconnect', async ({
  context,
  page,
  baseURL,
}) => {
  // Entire HTTPS origin is intercepted, including authentication. No external credentials or traffic.
  const origin = 'https://planner.invalid'
  let owner = first,
    authorised = true,
    mismatched = false,
    renewOnce = false,
    logoutBlocked = true
  const actions: string[] = []
  const outbound: string[] = []
  await context.route('**/*', async (route) => {
    const request = route.request()
    const { origin: host, pathname, search } = new URL(request.url())
    if (host !== origin) {
      outbound.push('external')
      return route.abort()
    }
    if (pathname === '/api/auth') {
      expect(request.method()).toBe('POST')
      expect(request.headers()['x-northstar']).toBe('1')
      expect(search).toBe('')
      const body = request.postDataJSON()
      actions.push(body.action)
      if (body.action === 'confirm')
        expect(body).toEqual({
          action: 'confirm', type: 'invite', tokenHash: digest, password: 'synthetic-invited-password',
        })
      if (body.action === 'logout' && logoutBlocked)
        return route.fulfill({ status: 503, json: { error: 'offline' } })
      if (body.action === 'logout') return route.fulfill({ json: { ok: true, remote: true } })
      return route.fulfill({ json: body.action === 'login' ? { ok: true, ownerId: owner } : { ok: true } })
    }
    if (pathname === '/api/planner') {
      if (!authorised) return route.fulfill({ status: 403, json: { error: 'denied' } })
      if (renewOnce) {
        renewOnce = false
        return route.fulfill({ status: 401, json: { error: 'expired' } })
      }
      if (request.method() === 'GET') return route.fulfill({ json: { ownerId: mismatched ? second : owner } })
      const body = request.postDataJSON()
      if (body.action === 'pull')
        return route.fulfill({
          json: { ownerId: owner, after: body.after, next: 'cursor1', hasMore: false, batches: [] },
        })
      return route.fulfill({ status: 503, json: { error: 'offline' } })
    }
    const response = await context.request.get(baseURL + pathname + search)
    await route.fulfill({ response })
  })
  await page.clock.setFixedTime(new Date('2027-05-05T14:55:00Z'))
  await page.goto(origin + '/auth/callback#token_hash=' + digest + '&type=invite')
  await page.getByLabel('New password').fill('synthetic-invited-password')
  await button(page, 'Save password').click()
  await expect(page.getByRole('status')).toContainText('Password saved')
  await expect(page).toHaveURL(origin + '/auth/callback')
  expect(await page.evaluate(async () => (await indexedDB.databases()).length)).toBe(0)
  await page.goto(origin + '/')
  await button(page, 'Connect account').click()
  await expect(page.locator('form')).toContainText('Only the planner owner can sign in.')
  await expect(page.locator('form')).toContainText('Use a trusted device.')
  await expect(page.locator('form')).toContainText('without encryption')
  await button(page, 'Forgot password?').click()
  await expect(page.locator('form')).toContainText('email address for your planner account')
  await button(page, 'Back to sign in').click()
  async function login() {
    await page.getByLabel('Email').fill('fixture@example.invalid')
    await page.getByLabel('Password', { exact: true }).fill('synthetic-test-entry')
    await button(page, 'Sign in').click()
  }
  mismatched = true
  await login()
  await expect(page.getByRole('status')).toContainText('Could not verify access')
  await expect(page.locator('main')).not.toContainText(/Vercel|private site login/i)
  await expect(page.locator('.route')).toHaveCount(0)
  mismatched = false
  renewOnce = true
  await login()
  await button(page, 'Open account without copying').click({ timeout: 12000 })
  expect(actions).toEqual(['confirm', 'login', 'login', 'refresh'])
  const peer = await context.newPage()
  await peer.goto(origin + '/goal')
  await expect(peer.locator('.route')).toBeVisible()
  await page.locator('[data-section=quick] [data-capture]').click()
  await page.locator('[name=title]').fill('First owner task')
  await button(page, 'Save task').click()
  await expect(page.locator('main')).toContainText('First owner task')
  await button(page, 'Settings').click()
  await expect(page.getByRole('dialog')).toContainText('Pending · 1')
  await page.getByText('Inspect changes', { exact: true }).click()
  await button(page, 'Compare saved versions').click()
  await expect(page.getByRole('dialog')).toContainText('Retry checks all eligible changes')
  await page.getByRole('dialog').locator('details details summary').first().click()
  await expect(page.getByRole('dialog')).toContainText('First owner task')
  page.once('dialog', (dialog) => dialog.accept())
  await button(page, 'Sign out and lock').click()
  for (const p of [page, peer])
    await expect(p.getByRole('heading', { name: 'Unlock your planner' })).toBeVisible()
  await expect(page.getByRole('status')).toContainText('sign-out is unconfirmed')
  await page.reload()
  await expect(page.locator('.route')).toHaveCount(0)
  logoutBlocked = false
  page.once('dialog', (dialog) => dialog.accept())
  await button(page, 'Finish account sign-out').click()
  await expect(page.getByRole('status')).toContainText('Signed out of the planner')
  await expect(page.getByRole('status')).toContainText('Saved records stay in this browser.')
  expect(actions.slice(-2)).toEqual(['logout', 'logout'])
  await expect(button(page, 'Finish account sign-out')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.route')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Unlock your planner' })).toBeVisible()
  owner = second
  await login()
  await expect(page.locator('.route')).toBeVisible()
  await expect(page.locator('main')).not.toContainText('First owner task')
  await button(page, 'Settings').click()
  await expect(page.getByRole('dialog')).toContainText('Pending · 0')
  // Simulate a direct account replacement without a preceding logout event.
  await peer.evaluate((id) => localStorage.setItem('ns27:account', id), first)
  await expect(page.locator('.route')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Unlock your planner' })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('ns27:account'))).toBe(first)
  await login()
  await expect(page.locator('.route')).toBeVisible()
  await expect(page.locator('main')).not.toContainText('First owner task')
  await page.evaluate((id) => {
    localStorage.setItem('ns27:account', id)
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  }, first)
  await expect(page.locator('.route')).toHaveCount(0)
  await login()
  await expect(page.locator('.route')).toBeVisible()
  await button(page, 'Settings').click()
  authorised = false
  await button(page, 'Retry now').click()
  await expect(page.getByRole('heading', { name: 'Unlock your planner' })).toBeVisible()
  expect(outbound).toEqual([])
})

test('A cold offline tab cannot unlock a saved account marker', async ({ page }) => {
  const seen: string[] = []
  await page.route('**/api/**', (route) => {
    seen.push(route.request().method())
    return route.abort()
  })
  await page.addInitScript((owner) => {
    localStorage.setItem('ns27:account', owner)
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
  }, first)
  await page.goto('/plan')
  await expect(page.getByRole('heading', { name: 'Unlock your planner' })).toBeVisible()
  await expect(page.getByRole('status')).toContainText('Reconnect to verify')
  expect(await page.evaluate(() => localStorage.getItem('ns27:account'))).toBe(first)
  expect(seen).toEqual([])
  await button(page, 'Open on-device planner').click()
  await expect(page.locator('.route')).toBeVisible()
})

test('A pending sign-out survives restart, blocks sign-in and completes once on reconnect', async ({ page }) => {
  let available = false
  const actions: string[] = []
  await page.route('**/api/**', (route) => {
    const request = route.request()
    const action = request.method() === 'POST' ? request.postDataJSON().action : 'read'
    actions.push(action)
    return route.fulfill(available && action === 'logout'
      ? { json: { ok: true, remote: true } }
      : { status: 503, json: { ok: false } })
  })
  await page.addInitScript((owner) => {
    localStorage.setItem('ns27:account', owner)
    localStorage.setItem('ns27:logout-pending', 'yes')
  }, first)
  await page.goto('/plan')
  await expect(page.getByRole('heading', { name: 'Unlock your planner' })).toBeVisible()
  await expect(page.locator('.route')).toHaveCount(0)
  expect(actions).toEqual([])
  await page.getByLabel('Email').fill('fixture@example.invalid')
  await page.getByLabel('Password', { exact: true }).fill('synthetic-test-entry')
  await button(page, 'Sign in').click()
  await expect(button(page, 'Sign in')).toBeEnabled()
  await expect(page.getByRole('status')).toContainText('sign-out is unconfirmed')
  expect(actions).toEqual(['logout'])
  expect(await page.evaluate(() => localStorage.getItem('ns27:logout-pending'))).toBe('yes')
  available = true
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.getByRole('status')).toContainText('Signed out of the planner')
  await expect(page.locator('.route')).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('ns27:logout-pending'))).toBeNull()
  expect(await page.evaluate(() => localStorage.getItem('ns27:account'))).toBe('locked')
  expect(actions).toEqual(['logout', 'logout'])
})
