import { expect, test, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'

test('A01 · SAST preview, first active day and post-year review follow local dates across time zones', async ({
  browser,
}) => {
  for (const [instant, title, caption] of [
    ['2026-12-18T22:00:01Z', 'Planning 2027', '19 December 2026'],
    ['2026-12-31T22:00:01Z', 'Today', '1 January 2027'],
    ['2027-12-14T22:00:01Z', 'Today', '15 December 2027'],
    ['2027-12-31T22:00:01Z', '2027 review', '1 January 2028'],
  ]) {
    const page = await browser.newPage({ timezoneId: 'America/Los_Angeles' })
    await page.clock.setFixedTime(new Date(instant))
    await page.goto('/')
    await expect(page.locator('h1')).toHaveText(title)
    await expect(page.locator('.day-subtitle')).toContainText(caption)
    await expect(page.locator('main')).toContainText('Use on this device')
    await expect(page.locator('[data-section=funds]')).toContainText('No budget set')
    await expect(page.locator('.power-rack')).toHaveAttribute('data-bays', '0')
    if (title === 'Planning 2027') {
      await expect(page.locator('.day-flags')).toContainText('1 January 2027')
      await page.locator('[data-log-result]').click()
      await expect(page.getByRole('dialog')).toContainText('Paid results open')
    }
    if (caption === '15 December 2027')
      await expect(page.locator('.day-flags')).toContainText('Hold & Protect')
    await page.close()
  }
})
test('Edits never enter URLs, navigation state, external requests or browser storage. Reset is deliberate.', async ({
  page,
  baseURL,
}) => {
  const suspect: string[] = []
  const token = 'STUDIO-TEST-6173'
  page.on('request', (r) => {
    if (!r.url().startsWith(baseURL + '/') || r.url().includes(token) || r.method() !== 'GET')
      suspect.push(r.url())
  })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'vibrate', { value: undefined })
  })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await page.getByText('Try sample day', { exact: true }).click()
  await page.locator('[data-section=quick] [data-capture]').click()
  await page.locator('[name=title]').fill(token)
  await page.getByRole('button', { name: 'Save task' }).click()
  await expect(page.locator('dialog')).toHaveCount(0)
  await expect(page.locator('[data-section=actions]')).toContainText(token)
  await page.getByRole('link', { name: 'Goal', exact: true }).click()
  await expect(page).toHaveURL(/\/goal$/)
  await page.goBack()
  await expect(page.locator('[data-section=actions]')).toContainText(token)
  expect(await page.evaluate(() => JSON.stringify(window.history.state))).not.toContain(token)
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie])).toEqual([
    0,
    0,
    '',
  ])
  const leaked=await page.evaluate(async marker=>{
    for(const info of await indexedDB.databases()){
      const db=await new Promise<IDBDatabase>((resolve,reject)=>{
        const request=indexedDB.open(info.name!)
        request.onsuccess=()=>resolve(request.result)
        request.onerror=()=>reject(request.error)
      })
      for(const store of Array.from(db.objectStoreNames)){
        const rows=await new Promise<unknown[]>((resolve,reject)=>{
          const request=db.transaction(store).objectStore(store).getAll()
          request.onsuccess=()=>resolve(request.result)
          request.onerror=()=>reject(request.error)
        })
        if(JSON.stringify(rows).includes(marker))return true
      }
      db.close()
    }
    return false
  },token)
  expect(leaked).toBe(false)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByLabel('Haptic feedback')).toBeDisabled()
  page.once('dialog', (d) => d.dismiss())
  await page.getByRole('button', { name: 'Leave sample and reset' }).click()
  await expect(page.locator('dialog')).toBeVisible()
  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: 'Leave sample and reset' }).click()
  await expect(page.locator('main')).not.toContainText(token)
  await expect(page.locator('.power-rack')).toHaveAttribute('data-bays', '0')
  expect(suspect).toEqual([])
  expect(errors).toEqual([])
})

async function noOverflow(page: Page) {
  const { w, actual } = await page.evaluate(() => ({
    w: innerWidth,
    actual: document.documentElement.scrollWidth,
  }))
  expect(actual, 'Page width at ' + w).toBeLessThanOrEqual(w + 1)
}

test('Both routes, editing and input sheets reflow on phones, landscape, large type and desktop', async ({
  page,
}) => {
  test.setTimeout(90000)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await page.getByText('Try sample day', { exact: true }).click()
  await expect(page.locator('[data-section=actions]')).toContainText('Audit a dental practice')
  await page.evaluate(() => document.fonts.ready)
  const captures = Boolean(process.env.CAPTURE_EVIDENCE)
  const dir = 'evidence/current'
  if (captures) mkdirSync(dir, { recursive: true })
  for (const [width, height, scale] of [
    [320, 640, 100],
    [360, 740, 100],
    [390, 844, 100],
    [412, 915, 100],
    [768, 1024, 100],
    [844, 390, 100],
    [1366, 920, 100],
    [1440, 900, 100],
    [320, 640, 200],
    [390, 844, 200],
  ]) {
    await page.setViewportSize({ width, height })
    await page.evaluate((value) => {
      document.documentElement.style.fontSize = value + '%'
      scrollTo(0, 0)
    }, scale)
    const snap = async (view: string) => {
      await noOverflow(page)
      if (captures) await page.screenshot({ path: dir + '/' + view + '-' + width + '-' + scale + '.png' })
    }
    await snap('Today')
    for (const [selector, screen] of [
      ['.arrange-open', 'Layout'],
      ['[data-section=quick] [data-capture]', 'Capture'],
      ['[data-log-result]', 'Result'],
    ]) {
      await page.locator(selector).first().click()
      await expect(page.getByRole('dialog')).toBeVisible()
      const overflow = await page.locator('.sheet-body').evaluate((el) => el.scrollWidth - el.clientWidth)
      expect(overflow, screen + ' at ' + width + ' and ' + scale + '% text').toBeLessThanOrEqual(1)
      if (width === 390 && scale === 100) await snap(screen)
      await page.keyboard.press('Escape')
      await expect(page.locator('dialog')).toHaveCount(0)
    }
    await page.getByRole('link', { name: 'Goal', exact: true }).click()
    await expect(page.locator('h1')).toHaveText('Goal')
    await snap('Goal')
    await page.getByRole('link', { name: 'Today', exact: true }).click()
    await expect(page.locator('h1')).toHaveText('Today')
  }
})

test('Record animation frame timing across sheet, reorder and route interactions', async ({
  page,
  browser,
}) => {
  await page.goto('/')
  await page.getByText('Try sample day', { exact: true }).click()
  await page.evaluate(() => {
    const data: number[] = []
    Object.assign(window, { frameSamples: data })
    let prev = performance.now()
    function sample(now: number) {
      data.push(now - prev)
      prev = now
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  await page.getByRole('button', { name: 'Edit layout' }).click()
  await page.getByRole('button', { name: 'Weekly funds', exact: true }).click()
  await page.keyboard.press('ArrowUp')
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByRole('link', { name: 'Goal', exact: true }).click()
  await expect(page.locator('h1')).toHaveText('Goal')
  await page.waitForTimeout(350)
  const samples = await page.evaluate(() =>
    (window as unknown as Window & { frameSamples: number[] }).frameSamples.slice(2).sort((a, b) => a - b),
  )
  expect(samples.length).toBeGreaterThan(2)
  console.log(
    'Chromium',
    browser.version(),
    'headless, 390 × 844 • frames',
    samples.length,
    '• median / p95 frame interval ms',
    samples[Math.floor(0.5 * samples.length)].toFixed(1),
    samples[Math.floor(0.95 * samples.length)].toFixed(1),
  )
})

test('Blocked browser storage gives safe recovery instead of an empty planner',async({page})=>{
  await page.addInitScript(()=>Object.defineProperty(IDBFactory.prototype,'open',{value(){throw Error('blocked')}}))
  await page.goto('/')
  await expect(page.getByText('Storage unavailable',{exact:true})).toBeVisible()
  await expect(page.getByRole('button',{name:'Retry local storage'})).toBeVisible()
  await expect(page.locator('[data-section]')).toHaveCount(0)
})
