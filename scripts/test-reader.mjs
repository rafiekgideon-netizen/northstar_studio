/** Test the shipped reader against actual local PDFs. Fixtures go through an input,
 * never through the HTTP server. Use CHROMIUM_PATH to select a local Chromium.
 */
import { chromium } from '@playwright/test'
import { build } from 'esbuild'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { resolve, extname } from 'node:path'

const dir = 'fixtures/statements/'
const truth = JSON.parse(await readFile(dir + 'expected.json', 'utf8'))
const script = (
  await build({
    stdin: {
      contents: `
  import {readStatement} from './src/features/budget/statements/reader'
  import {remap,reconcile} from './src/features/budget/statements/parser'
  window.run=async function(options) {
    const ac=new AbortController(), stages=[]
    const start=performance.now()
    try {
      const input=document.querySelector('input')
      const raw=await readStatement(input.files[0],{signal:ac.signal,password:options.password,
        onProgress: event=>{
          stages.push(event.stage)
          if(options.cancel===event.stage)setTimeout(()=>ac.abort(),10)
        }})
      let data=raw
      if(options.map)data=remap(data,options.map)
      const check=reconcile(data)
      return {rows:data.rows.map(row=>[row.date,row.merchant,
          row.direction==='debit'?-row.amountCents:row.direction==='credit'?row.amountCents:null]),
        ocr:data.ocrPages,account:data.account,currency:data.currency,period:data.period,
        warnings:data.warnings,check,columns:data.columns,stages,ms:Math.round(performance.now()-start)}
    } catch(error) { return {error:error.message,name:error.name,stages} }
  }
  `,
      resolveDir: process.cwd(),
    },
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
).outputFiles[0].contents
const mime = {
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.wasm': 'application/wasm',
}
const seen = []
const server = createServer(async (req, res) => {
  const url = req.url
  seen.push([req.method, url])
  if (req.method !== 'GET') return res.writeHead(403).end()
  if (url === '/')
    return res
      .writeHead(200, { 'Content-Type': 'text/html' })
      .end('<input type=file><script type=module src="/entry.js"></script>')
  if (url === '/entry.js') return res.writeHead(200, { 'Content-Type': 'application/javascript' }).end(script)
  if (!/^\/reader\/(?:standard_fonts\/)?[\w.-]+$/.test(url)) return res.writeHead(404).end()
  try {
    const data = await readFile('public' + url)
    res.writeHead(200, { 'Content-Type': mime[extname(url)] || 'application/octet-stream' }).end(data)
  } catch {
    res.writeHead(404).end()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = `http://127.0.0.1:${server.address().port}`
let browser
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, isMobile: true })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 3 })
  const external = [],
    logs = [],
    uncaught = []
  await page.context().route('**/*', (route) => {
    if (
      !route
        .request()
        .url()
        .startsWith(origin + '/')
    ) {
      external.push(new URL(route.request().url()).origin)
      return route.abort()
    }
    return route.continue()
  })
  page.on('console', (msg) => { if (/Salary|Checkers|Fuel|local-demo|4242/.test(msg.text())) logs.push('private content') })
  page.on('pageerror', (e) => uncaught.push(e.name))
  await page.goto(origin)
  await page.waitForFunction(() => typeof window.run === 'function')
  async function run(name, options = {}) {
    await page.setInputFiles('input', resolve(dir + name + '.pdf'))
    return page.evaluate((options) => window.run(options), options)
  }
  const failures = []
  const report = [
    '# Local PDF reader · measured synthetic fixture results',
    '',
    'Run `node scripts/prepare-reader.mjs` then `node scripts/test-reader.mjs` from the project root. Optional `CHROMIUM_PATH` selects a browser. The included PDFs and `expected.json` were made with `python scripts/generate-statements.py` using PyMuPDF 1.26.6. Rebuilding fixtures is optional. Password case uses `local-demo`.',
    '',
    'Headless Chromium ' +
      browser.version() +
      ', 360 × 780 CSS px, 3× DevTools CPU throttling. These elapsed times measure the reader in this virtual browser, including module and worker startup. Worker threads and real mobile thermal constraints can differ. Matching uses exact field strings in printed order and integer signed cents. Unknown dates must stay empty. A correct empty date counts as safe abstention and still requires user correction. OCR rows always need confirmation.',
    '',
    '| Synthetic PDF | Found / expected | Missed / extra | Date | Signed cents | Merchant | Reconciliation | Required check | ms |',
    '|---|---:|---:|---:|---:|---:|---|---|---:|',
  ]
  const notes = {
    unfamiliar: 'Map the five columns first',
    ambiguous: 'Supply dates and currency',
    'no-year': 'Supply three dates',
    inferred: 'Confirm statement year',
    swapped: 'Correct reversed columns',
    mismatch: 'Resolve one cent',
    'missing-line': 'Missing movement',
    'duplicate-page': 'Repeated page excluded',
    foreign: 'Exclude USD',
    'flag-dates': 'Outside period or future',
    twins: 'Verify both purchases',
    overlap: 'Compare with prior import',
    password: 'Enter synthetic password',
    blank: 'Choose another export',
    unsafe: 'Inert text and link',
    'no-totals': 'Review individually',
  }
  for (const [name, expected] of Object.entries(truth)) {
    const got = await run(name, {
      password: name === 'password' ? 'local-demo' : undefined,
      map: expected.map,
    })
    try {
      if (expected.error) {
        assert.match(
          got.error,
          {
            'page-limit': /24 pages/,
            damaged: /Damaged/,
            signature: /signature/,
            restricted: /restricts copying/,
          }[expected.error],
        )
        report.push('| ' + name + ' | — | — | — | — | — | Rejected | ' + expected.error + ' | — |')
        continue
      }
      assert.deepEqual(got.rows, expected.rows)
      assert.equal(got.check.status, expected.status)
      assert.equal(got.currency, expected.currency)
      assert.deepEqual(got.ocr, expected.ocr)
      if (name === 'digital') {
        assert.equal(got.period, 'May 2027')
        assert.equal(got.account, '•••• 4242')
        assert.equal(got.check.debitsCents, 97000)
      }
      if (name === 'mismatch') assert.equal(got.check.differenceCents, 1)
      if (name === 'duplicate-page') assert.match(got.warnings.join(' '), /repeats/)
      const n = got.rows.length,
        exact = n ? n + '/' + n : '—'
      const note = notes[name] || (got.ocr.length ? 'Verify scan' : 'Review')
      report.push(
        `| ${name} | ${n} / ${n} | 0 / 0 | ${exact} | ${exact} | ${exact} | ${expected.status} | ${note} | ${got.ms} |`,
      )
      console.log(name, n, got.check.status, got.ms, 'ms')
    } catch (error) {
      failures.push(name)
      console.error(name, 'fixture failed', error.name, '· received row count', got?.rows?.length ?? 0)
    }
  }
  if (failures.length) console.error('Console event count', logs.length, '· uncaught errors', uncaught.length)
  assert.deepEqual(failures, [])
  for (const password of [undefined, 'wrong']) {
    assert.equal((await run('password', { password })).name, 'PasswordError')
  }
  assert.equal((await run('scan', { cancel: 'ocr' })).name, 'AbortError')
  await page.route('**/reader/pdf.worker.mjs', (route) => route.abort())
  assert.match((await run('digital')).error, /worker unavailable/)
  await page.unroute('**/reader/pdf.worker.mjs')
  await page.route('**/reader/ocr.worker.js', (route) => route.abort())
  assert.match((await run('scan')).error, /OCR could not start/)
  await page.unroute('**/reader/ocr.worker.js')
  assert.equal((await run('digital')).check.status, 'balanced')
  assert.deepEqual(external, [])
  assert.equal(seen.filter(([method]) => method !== 'GET').length, 0)
  assert.ok(seen.some(([, url]) => url.endsWith('eng.traineddata.gz')))
  assert.ok(seen.some(([, url]) => url.endsWith('tesseract-core-lstm.wasm')))
  assert.ok(
    seen.every(
      ([, url]) =>
        ['/', '/entry.js', '/favicon.ico'].includes(url) ||
        /^\/reader\/(?:standard_fonts\/)?[\w.-]+$/.test(url),
    ),
  )
  assert.deepEqual(
    await page.evaluate(async () => [
      ...(await indexedDB.databases()),
      ...(await caches.keys()),
      ...Object.keys(localStorage),
      ...Object.keys(sessionStorage),
    ]),
    [],
  )
  assert.deepEqual(
    logs,
    [],
  )
  assert.deepEqual(uncaught, [])
  report.push(
    '',
    'Password rejection with missing and wrong passwords, OCR cancellation, unavailable PDF and OCR workers followed by a fresh file, local-only GET paths and empty browser storage were checked. The test page deliberately has no service worker. It isolates the reader from application shell caching.',
    '',
    'The signed fixture uses a separate value date, booked date, bank reference, reverse chronology, DR/CR, grouping spaces, parentheses and decimal commas. The swapped case expects the signs printed in the wrong columns and a blocked mismatch. The unfamiliar result is measured after explicit column mapping. All scenarios are synthetic. No bank, handwriting, multilingual or arbitrary scan accuracy is implied.',
    '',
    '',
  )
  await writeFile(dir + 'LATEST.md', report.join('\n'))
  console.log('Reader fixtures, worker cancellation, password retries and storage checks passed.')
} finally {
  await browser?.close()
  server.close()
}
