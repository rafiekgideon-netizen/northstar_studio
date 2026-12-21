import { expect, test, type Page } from '@playwright/test'
import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import postcss from 'postcss'
import tailwindcss from '@tailwindcss/postcss'

// Run after npm run build with npx playwright test e2e/long-ledger.spec.ts --workers=1.
// No diagnostic page or seed API is shipped. The loopback responses exist only
// in this intercepted browser context. React and the ledger are production code.
const harness = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import Provider, { usePlanner } from '@/session/Provider'
import { BudgetSheet } from '@/features/budget/BudgetSheet'
import { saveBudget } from '@/features/budget/commands'
import { summary, transactions } from '@/features/budget/selectors'

function Probe() {
 const {s,commit}=usePlanner()
 const [visible,show]=useState(false)
 function populate(){
   commit('Sample posted',draft=>{
     const month=summary(draft,'2027-05').month
     saveBudget(draft,'budgetMonths',{...month,openingCashCents:1000000},month.id)
     const ids=draft.data.budgetCategories.filter(c=>c.group==='variable').map(c=>c.id)
     for(let i=0;i<400;i++){
       saveBudget(draft,'expenses',{
         date:'2027-05-'+String(i%31+1).padStart(2,'0'),
         categoryId:ids[i%ids.length],
         amountCents:100+i,
         merchant:'Demo shop '+String(i).padStart(4,'0'),
         billId:null,note:null
       })
     }
   },{throwOnError:true})
 }
 const count=transactions(s).length
 return <main>
  {!count?<button onClick={populate}>Post batch</button>:<button onClick={()=>show(true)}>Open ledger</button>}
  <output data-count={count} data-cash={summary(s).cash} data-revision={s.revision} />
  {visible&&<BudgetSheet initial={{kind:'ledger'}} close={()=>show(false)}/>}
 </main>
}
createRoot(document.getElementById('app')).render(<Provider><Probe/></Provider>)
`

async function install(page: Page) {
  const from = resolve('app/globals.css')
  const [js, css, budget] = await Promise.all([
    build({
      stdin: { contents: harness, resolveDir: process.cwd(), loader: 'tsx' },
      write: false,
      tsconfig: 'tsconfig.json',
      bundle: true,
      platform: 'browser',
      format: 'iife',
      target: 'chrome120',
      jsx: 'automatic',
      minify: true,
      // This isolated esbuild harness does not run the Next.js env transform.
      define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_NORTHSTAR_DEVICE_ONLY': '"false"' },
    }),
    readFile(from, 'utf8').then((raw) => postcss([tailwindcss()]).process(raw, { from })),
    readFile('src/features/budget/budget.css', 'utf8'),
  ])
  const origin = 'http://127.0.0.1:3200'
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/profile.js')
      return route.fulfill({ contentType: 'application/javascript', body: js.outputFiles[0].text })
    if (url.pathname === '/profile.css')
      return route.fulfill({
        contentType: 'text/css',
        body: css.css + budget + ':root{--space:system-ui;--inter:system-ui;--jet:monospace}',
      })
    if (url.pathname === '/ledger-profile')
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html lang="en-ZA">
   <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
   <link rel="icon" href="data:,"><link rel="stylesheet" href="/profile.css">
   <div id="app"></div><script src="/profile.js"></script></html>`,
      })
    return route.abort()
  })
  // Only Date is fixed. The animation frames and performance clock run normally.
  await page.clock.setFixedTime(new Date('2027-05-31T18:00:00.000Z'))
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 3 })
  await page.goto(origin + '/ledger-profile')
}

// Timestamp inside Chromium, excluding Playwright actionability checks and
// transport. The second frame is a presentation proxy, not a frame-rate claim.
async function measure(
  page: Page,
  action: () => Promise<void>,
  selector: string,
  count: number,
  event: 'click' | 'input' = 'click',
) {
  await page.evaluate(
    ({ selector, count, event }) => {
      delete document.body.dataset.elapsed
      document.addEventListener(
        event,
        () => {
          const start = performance.now()
          const observer = new MutationObserver(() => {
            if (document.querySelectorAll(selector).length !== count) return
            observer.disconnect()
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                document.body.dataset.elapsed = String(Math.round(performance.now() - start))
              }),
            )
          })
          observer.observe(document.body, { childList: true, subtree: true, attributes: true })
        },
        { capture: true, once: true },
      )
    },
    { selector, count, event },
  )
  await action()
  await page.waitForFunction(() => document.body.dataset.elapsed !== undefined, undefined, { timeout: 15000 })
  return page.evaluate(() => Number(document.body.dataset.elapsed))
}

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  serviceWorkers: 'block',
  reducedMotion: 'reduce',
  timezoneId: 'Africa/Johannesburg',
  locale: 'en-ZA',
})
test('400 verified May expenses · real ledger pagination, search and correction at 3× CPU slowdown', async ({
  page,
}) => {
  test.setTimeout(100000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await install(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const items = 'dialog button.bu-item'
  const batch = await measure(page, () => button('Post batch').tap(), 'output[data-count="400"]', 1)
  // Arithmetic series R1.00 ... R4.99 = R1 198.00, opening balance R10 000.
  await expect(page.locator('output')).toHaveAttribute('data-cash', '880200')
  const open = await measure(page, () => button('Open ledger').tap(), items, 50)
  const pagination: number[] = []
  for (let limit = 100; limit <= 400; limit += 50) {
    pagination.push(await measure(page, () => button('Show more').tap(), items, limit))
  }
  await expect(button('Show more')).toHaveCount(0)
  expect(await page.locator('.sheet-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  const search = await measure(
    page,
    () => page.getByRole('searchbox').fill('Demo shop 0399'),
    items,
    1,
    'input',
  )
  await expect(page.locator(items)).toContainText('R4.99')
  await page.locator(items).tap()
  await button('Correct transaction').tap()
  await page.getByLabel('Amount (R)').fill('3.99')
  const correction = await measure(
    page,
    () => button('Save correction').tap(),
    'output[data-revision="2"]',
    1,
  )
  await expect(page.locator('output')).toHaveAttribute('data-cash', '880300')
  await expect(page.locator('output')).toHaveAttribute('data-count', '400')
  await expect(page.locator('[data-feedback="paid"]')).toHaveCount(0)
  expect(errors).toEqual([])
  console.log(
    'Long ledger · Chromium 390×844 · 3× CPU · reduced motion · event to second frame (ms)',
    JSON.stringify({ batch, open50: open, append50: pagination, search400: search, correction }),
  )
})
