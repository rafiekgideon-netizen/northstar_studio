/** Exercise the generated release contract without a server, account or browser.
 * Run after npm run build. The matching browser tests exercise real CacheStorage. */
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { runInNewContext } from 'node:vm'

const source = file => readFileSync(file, 'utf8')
const root = 'https://planner.invalid'
const self = { location: { origin: root } }
const events = {}
self.addEventListener = (name, fn) => { events[name] = fn }
let outbound = 0
const scope = {
  self, URL, Object, Uint8Array, crypto, Response, Request, atob, btoa,
  importScripts: path => assert.equal(path, '/shell-release.js'),
  fetch: () => { outbound++; throw Error('Unexpected request') },
}
runInNewContext(source('public/shell-release.js'), scope)
runInNewContext(source('public/sw.js'), scope)
const formats = runInNewContext('formats', scope)
const release = self.shellRelease
const { assets, frames, routes, build, bytes, version } = release
assert.equal(build, source('.next/BUILD_ID').trim())
assert.deepEqual(Object.keys(routes).sort(), ['/', '/board', '/budget', '/goal', '/plan', '/plan/month', '/plan/year'])
const files = Object.keys(assets)
for (const path of files) {
  let file = 'public' + path
  if (path === '/manifest.webmanifest') file = '.next/server/app/manifest.webmanifest.body'
  if (path.startsWith('/_next/static/')) file = '.next/' + decodeURIComponent(path.slice(7))
  const actual = readFileSync(file)
  assert.equal(bytes[path], actual.byteLength, path)
  assert.equal(assets[path], 'sha256-' + createHash('sha256').update(actual).digest('base64'), path)
  const mime = formats(path)[0]
  const response = await scope.verified(path, new Response(actual, {
    headers: { 'Content-Type': mime, 'X-Test-Private': 'synthetic' },
  }))
  assert.equal(response.headers.has('X-Test-Private'), false)
  assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive')
  if (path.endsWith('.html')) {
    assert.ok(Buffer.from(frames[path], 'base64').equals(actual))
    assert.ok(Buffer.from(await (await scope.obtain(path)).arrayBuffer()).equals(actual))
  }
}
for (const [path, options] of [
  ['/api/auth'], ['/auth/callback'], ['/api/planner'],
  ['/api/planner?action=account'], ['/api/media'], ['/media/private.jpg'],
  ['/board?code=fake', { mode: 'navigate' }], ['/?launch=mrr&token=fake', { mode: 'navigate' }],
  ['/?access_token=fake', { mode: 'navigate' }], ['/unknown', { mode: 'navigate' }],
  ['/reader/pdf.worker.mjs?private=1'], ['/reader/pdf.mjs', { method: 'POST' }],
  ...['Authorization', 'rsc', 'Range', 'next-router-state-tree', 'next-action'].map(key =>
    ['/reader/pdf.mjs', { headers: new Headers({ [key]: 'synthetic' }) }]),
  ['https://elsewhere.invalid/reader/pdf.worker.mjs'],
]) {
  events.fetch({
    request: { method: 'GET', headers: new Headers(), url: new URL(path, root).href, ...options },
    respondWith: () => assert.fail('Intercepted excluded path ' + path),
  })
}
const path = '/reader/pdf.mjs'
const valid = readFileSync('public' + path)
const wrong = Buffer.from(valid)
wrong[0] ^= 1
const js = { 'Content-Type': 'text/javascript' }
for (const invalid of [
  new Response(valid, { status: 403, headers: js }),
  new Response(valid, { status: 302, headers: js }),
  new Response(valid, { headers: { 'Content-Type': 'text/html' } }),
  new Response(valid.subarray(1), { headers: js }),
  new Response(wrong, { headers: js }),
  new Response('<html>Sign in</html>', { headers: js }),
]) await assert.rejects(scope.verified(path, invalid))
assert.equal(outbound, 0)
console.log('Verified', build, version, files.length, 'byte lengths and SHA-256 values,',
  Object.keys(frames).length, 'generic frames and all seven routes.')
console.log('Protected and non-static requests passed through. Six invalid responses were rejected.')
