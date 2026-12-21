import { noSampleRecords } from './pwa-storage'
import { test, expect, type Page } from '@playwright/test'
import { createServer, request as forward } from 'node:http'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'

const sample = (page: Page) => page.getByRole('button', { name: /try sample day/i }).first()
const audit = (page: Page) => page.getByRole('checkbox', { name: /audit a dental practice/i }).first()
const shellKeys = (page: Page) =>
  page.evaluate(async () => (await caches.keys()).filter((name) => name.startsWith('northstar27-shell-')))
async function ready(page: Page) {
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), undefined, { timeout: 20000 })
  await expect.poll(() => shellKeys(page)).toHaveLength(1)
}

test('manifest and all advertised image paths resolve with exact purpose and dimensions', async ({
  page,
  request,
}) => {
  await page.goto('/')
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest')
  await expect(page.locator('link[rel=manifest]')).toHaveAttribute('crossorigin', 'use-credentials')
  await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', /noindex/)
  const response = await request.get('/manifest.webmanifest')
  expect(response.ok()).toBeTruthy()
  expect(response.headers()['content-type']).toMatch(/^application\/manifest\+json/i)
  for (const [path, mime] of [
    ['/sw.js', /javascript/], ['/shell-release.js', /javascript/],
    ['/reader/ocr.worker.js', /javascript/], ['/reader/pdf.worker.mjs', /javascript/],
    ['/reader/eng.traineddata.gz', /gzip/], ['/reader/tesseract-core-lstm.wasm', /application\/wasm/],
  ] as const) {
    const resource = await request.head(path)
    expect(resource.status(), path).toBe(200)
    expect(resource.headers()['content-type'], path).toMatch(mime)
    expect(resource.headers()['x-robots-tag'], path).toContain('noindex')
    if (path === '/sw.js' || path === '/shell-release.js')
      expect(resource.headers()['cache-control'], path).toContain('no-store')
  }
  const manifest = await response.json()
  expect(manifest).toMatchObject({
    id: '/',
    scope: '/',
    start_url: '/',
    display: 'standalone',
    name: 'NORTHSTAR 27',
    theme_color: '#050608',
    background_color: '#050608',
  })
  expect(manifest.shortcuts.map((item: { url: string }) => item.url)).toEqual([
    '/?launch=mrr',
    '/?launch=expense',
    '/?launch=capture',
    '/',
    '/board',
  ])
  for (const purpose of ['maskable', 'any', 'monochrome']) {
    for (const size of [192, 512]) {
      const path = `/icons/${purpose}-${size}.png`
      expect(manifest.icons).toContainEqual({
        src: path,
        type: 'image/png',
        sizes: `${size}x${size}`,
        purpose,
      })
      const png = await (await request.get(path)).body()
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size])
    }
  }
  for (const file of ['/icons/favicon.ico', '/icons/badge.png', '/sw.js']) {
    expect((await request.get(file)).status()).toBe(200)
  }
})

test('offline relaunch hydrates seven routes, resets only the sample and caches only the static release', async ({
  page,
  context,
}) => {
  // Override wall time alone. Playwright's clock also rebases performance.now()
  // across navigations, which can delay Web Animations on a fresh document.
  await page.addInitScript(() => {
    const instant = Date.parse('2027-05-05T14:55:00Z')
    window.Date = new Proxy(Date, {
      construct: (target, args) => Reflect.construct(target, args.length ? args : [instant]),
      get: (target, key) => (key === 'now' ? () => instant : Reflect.get(target, key)),
    })
  })
  await page.goto('/')
  await ready(page)
  await sample(page).click()
  await audit(page).click()
  await expect(audit(page)).toBeChecked()
  await noSampleRecords(page)
  const cache = await page.evaluate(async () => {
    const names = await caches.keys()
    const paths = (
      await Promise.all(
        names.map(async (name) =>
          (await (await caches.open(name)).keys()).map(
            (req) => new URL(req.url).pathname + new URL(req.url).search,
          ),
        ),
      )
    ).flat()
    return {
      paths,
      names,
      local: localStorage.length,
      session: sessionStorage.length,
      cookie: document.cookie,
    }
  })
  expect(cache.names).toHaveLength(1)
  expect(cache).toMatchObject({ local: 0, session: 0, cookie: '' })
  expect(cache.paths.filter((path) => path.endsWith('.woff2'))).toHaveLength(3)
  expect(cache.paths.filter((path) => /node[-_]|\.(?:apng|webp|zip)$/i.test(path))).toEqual([])
  for (const path of cache.paths) {
    expect(path).toMatch(
      /^\/(_next\/static\/[^?]+\.(js|css|woff2)|reader\/(?:standard_fonts\/)?[\w.-]+\.(?:m?js|wasm|gz|pfb|ttf)|icons\/[\w.-]+|manifest\.webmanifest|offline(-(?:index|goal|plan|plan-month|plan-year|budget|board)-[a-f0-9]+)?\.html|(?:split-vane|summit|lockup)\.svg)$/,
    )
  }
  page.on('dialog', (dialog) => (dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss()))
  await context.setOffline(true)
  await page.getByRole('link', { name: 'Goal', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Goal', exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Today', exact: true }).click()
  await expect(audit(page)).toBeChecked()
  await page.reload()
  await expect(sample(page)).toBeVisible()
  await expect(audit(page)).toHaveCount(0)
  await sample(page).click()
  await expect(audit(page)).toBeVisible()
  await expect(audit(page)).not.toBeChecked()
  // Hydrate the inline artwork without a network and enter a real input pose.
  await expect(page.locator('.pilot-trigger .pilot-mark[data-node-mark]')).toBeVisible()
  await page.keyboard.press('Control+k')
  const display = page.locator('dialog svg[data-node-state]')
  await expect(display).toBeVisible()
  await page.getByLabel('Command or budget question').focus()
  await expect(display).toHaveAttribute('data-node-state', 'INPUT')
  await expect(display.locator('[data-part="optics"]')).toHaveAttribute('display', 'none')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.goto('/goal')
  await expect(page.getByRole('heading', { name: /goal/i }).first()).toBeVisible()
  for (const path of ['/plan', '/plan/month', '/plan/year', '/budget', '/board']) {
    await page.goto(path)
    await expect(page.locator('.route h1').first()).toBeVisible()
    await expect(page.locator('nav [aria-current]')).toHaveText(path === '/budget' ? 'Budget' : path === '/board' ? 'Board' : 'Plan')
  }
  await page.goto('/board/')
  await expect(page.getByRole('heading', { name: 'Vision Board', exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/board$/)
  await page.goto('/?launch=capture')
  await expect(page.locator('input[name=title]')).toBeVisible()
  await expect(page).toHaveURL(/\/$/)
  await page.keyboard.press('Escape')
  await expect(page.locator('input[name=title]')).toHaveCount(0)
  await page.goto('/?launch=expense')
  await expect(page.getByRole('dialog', { name: 'Expense', exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/$/)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.goto('/?launch=mrr')
  await expect(page.getByRole('dialog', { name: 'Log MRR' })).toHaveCount(1)
  await expect(page).toHaveURL(/\/$/)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.reload()
  await expect(sample(page)).toBeVisible()
  await expect(page.locator('input[name=title]')).toHaveCount(0)
  await noSampleRecords(page)
  await context.setOffline(false)
})

test('A09 · missing service worker support leaves the planner usable', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'serviceWorker', { value: undefined }))
  await page.goto('/')
  await sample(page).click()
  await expect(audit(page)).toBeVisible()
  await page
    .getByRole('button', { name: /settings/i })
    .first()
    .click()
  await expect(page.getByTestId('offline-status')).toContainText('unavailable')
})

test('A09 · disabled optional APIs, damaged offline files and a typed change survive recovery', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2027-05-05T14:55:00Z'))
  await page.addInitScript(() => {
    for (const name of ['SpeechRecognition', 'webkitSpeechRecognition', 'SyncManager'])
      Object.defineProperty(window, name, { value: undefined })
    Object.defineProperty(ServiceWorkerRegistration.prototype, 'sync', { value: undefined })
    Object.defineProperty(navigator, 'vibrate', { value: undefined })
    Object.defineProperty(navigator.storage, 'persist', { value: async () => false })
  })
  await page.goto('/')
  await ready(page)
  const settings = page.getByRole('button', { name: 'Settings', exact: true })
  const status = page.getByTestId('offline-status')
  await settings.click()
  await expect(status).toContainText('Ready offline', { timeout: 20000 })
  await page.keyboard.press('Escape')
  await page.locator('[data-section=quick] [data-capture]').click()
  const label = 'Private synthetic typed task'
  await page.locator('input[name=title]').fill(label)
  await page.getByRole('button', { name: 'Save task' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('main')).toContainText(label)
  await page.evaluate(async () => {
    const name = (await caches.keys()).find(v => v.startsWith('northstar27-shell-'))!
    const cache = await caches.open(name)
    const path = '/reader/pdf.worker.mjs'
    const prior = await cache.match(path)
    const bytes = new Uint8Array(await prior!.arrayBuffer())
    bytes[0] ^= 1
    await cache.put(path, new Response(bytes, { headers: prior!.headers }))
  })
  await settings.click()
  await expect(status).toContainText('incomplete', { timeout: 20000 })
  await expect(page.getByRole('checkbox', { name: 'Haptic feedback' })).toBeDisabled()
  await context.setOffline(false)
  await page.getByRole('button', { name: 'Retry offline setup' }).click()
  await expect(status).toContainText('Ready offline', { timeout: 20000 })
  await page.keyboard.press('Escape')
  await expect(page.locator('main')).toContainText(label)
})

test('A09 · a blocked database never reports readiness or registers a worker', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(IDBFactory.prototype, 'open', {
      value() { throw new DOMException('Permission denied', 'SecurityError') },
    })
  })
  await page.goto('/')
  await expect(page.getByText(/Storage is unavailable/).first()).toBeVisible()
  await expect(page.getByTestId('offline-status')).toHaveCount(0)
  await expect.poll(() => shellKeys(page)).toEqual([])
  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(false)
})

test('A09 · failed private downloads preserve the old shell. A verified update never reloads a dirty tab', async ({
  page, baseURL, context,
}) => {
  test.setTimeout(130000)
  // With NORTHSTAR_LEGACY_ROOT, exercise the exact previous host bundle,
  // including its own worker, bootstrap, route manifest and older open tab.
  const previous = process.env.NORTHSTAR_LEGACY_ROOT
  const legacy = previous ? JSON.parse(readFileSync(previous + '/shell-release.js', 'utf8').split(' = ')[1]) : null
  const script = readFileSync('public/shell-release.js', 'utf8')
  const nextId: string = previous ? JSON.parse(script.split(' = ')[1]).version : 'b2b2b2b2b2b2b2b2b2b2'
  const failedId = 'a1a1a1a1a1a1a1a1a1a1'
  let version = ''
  let authorised = 0
  let challenged = 0
  const headers: Record<string, string> = {
    sw: 'text/javascript', js: 'text/javascript', mjs: 'text/javascript',
    css: 'text/css', woff2: 'font/woff2', svg: 'image/svg+xml',
    html: 'text/html', ico: 'image/x-icon', png: 'image/png',
    wasm: 'application/wasm', webmanifest: 'application/manifest+json', gz: 'application/gzip',
  }
  const server = createServer((request, response) => {
    const path = request.url!
    if (path === '/') response.setHeader('Set-Cookie', 'testgate=admitted; HttpOnly; SameSite=Strict; Path=/')
    if (path === '/reader/eng.traineddata.gz') {
      if (request.headers.cookie?.includes('testgate=admitted')) authorised++
      else {
        challenged++
        response.writeHead(403).end()
        return
      }
      if (version === failedId) {
        response.writeHead(200, { 'Content-Type': 'text/html' })
        response.end('<html>Login required</html>')
        return
      }
    }
    if (!version && previous && (path === '/' || path === '/sw.js' ||
        path === '/shell-release.js' || Object.hasOwn(legacy.assets, path))) {
      const file = path === '/' ? '/index.html' : path
      response.writeHead(200, {
        'Content-Type': headers[file.split('.').at(-1)!] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      })
      response.end(readFileSync(previous + file))
      return
    }
    if (path === '/shell-release.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' })
      response.end(version ? script.replace(/"version": "[^"]+"/, '"version": "' + version + '"') : script)
      return
    }
    const upstream = forward(new URL(baseURL! + path), { method: request.method }, incoming => {
      response.writeHead(incoming.statusCode || 502, incoming.headers)
      incoming.pipe(response)
    })
    upstream.on('error', () => response.writeHead(502).end())
    request.pipe(upstream)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    await page.goto(origin + '/')
    await ready(page)
    await sample(page).click()
    await audit(page).click()
    await expect(audit(page)).toBeChecked()
    const original = await shellKeys(page)
    if (legacy) expect(original).toEqual(['northstar27-shell-' + legacy.version])
    await page.evaluate(async () => { await caches.open('unrelated-app') })
    version = failedId
    const failed = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready
      const changed = new Promise<string>(resolve => {
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing!
          installing.addEventListener('statechange', () => {
            if (['installed', 'redundant'].includes(installing.state)) resolve(installing.state)
          })
        }, { once: true })
      })
      await reg.update()
      return changed
    })
    expect(failed).toBe('redundant')
    expect(await shellKeys(page)).toEqual(original)
    await expect(audit(page)).toBeChecked()
    version = nextId
    await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update() })
    const useUpdate = page.getByRole('button', { name: 'Use update on next launch' }).first()
    await expect(useUpdate).toBeVisible({ timeout: 25000 })
    const installed = 'northstar27-shell-' + nextId
    expect(await shellKeys(page)).toEqual(expect.arrayContaining([...original, installed]))
    await expect(audit(page)).toBeChecked()
    await useUpdate.click()
    await expect.poll(() => shellKeys(page)).toEqual([installed])
    expect(await page.evaluate(() => caches.has('unrelated-app'))).toBeTruthy()
    await expect(audit(page)).toBeChecked()
    await expect(useUpdate).toHaveCount(0)
    expect(challenged).toBe(0)
    expect(authorised).toBeGreaterThanOrEqual(3)
    await context.setOffline(true)
    const next = await context.newPage()
    await next.goto(origin + '/board')
    await expect(next.getByRole('heading', {name:'Vision Board', exact:true})).toBeVisible()
    await expect(audit(page)).toBeChecked()
    console.info('Replaced', original[0], 'with verified candidate while retaining the original tab')
  } finally {
    server.close()
    server.closeAllConnections()
  }
})

test('Installed desktop emulation opens the Board shortcut and suppresses a second install prompt', async ({ page, context }) => {
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.addInitScript(() => {
    const query = window.matchMedia.bind(window)
    window.matchMedia = rule => rule === '(display-mode: standalone)' ? query('all') : query(rule)
  })
  await page.goto('/board')
  await ready(page)
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Vision Board', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByTestId('offline-status')).toContainText('Ready offline', { timeout: 20000 })
  await expect(page.getByText('How to install', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', {name:'Install NORTHSTAR 27'})).toHaveCount(0)
})
