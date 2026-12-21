/**
 * Run after a successful production build. Publish only seven generic HTML
 * frames and a list of content-checked, public build artefacts. No route
 * requests, RSC payloads, user inputs or data APIs enter the list.
 */
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import assert from 'node:assert/strict'
import './build-icons.mjs'

const digest = (value) => createHash('sha256').update(value).digest('base64')
const hash = (value) => createHash('sha256').update(value).digest('hex').slice(0, 20)
const build = readFileSync('.next/BUILD_ID', 'utf8').trim()
assert.match(build, /^[a-zA-Z0-9_-]+$/)
const assets = {}
const bytes = {}
const frames = {}

function record(path, source) {
  const content = readFileSync(source)
  assert.ok(content.length > 0 && !path.includes('..') && !path.includes('?'))
  assets[path] = 'sha256-' + digest(content)
  bytes[path] = content.length
  // Only build-time generic frames are eligible. Never copy a response that
  // could contain an intermediary login, a session callback or host toolbar.
  if (path.endsWith('.html')) frames[path] = content.toString('base64')
}
for (const name of readdirSync('public')) {
  if (/^offline-(index|goal|plan|plan-year|plan-month|budget|board)-[a-f0-9]{20}\.html$/.test(name))
    unlinkSync(join('public', name))
}
function shell(name) {
  const html = readFileSync(`.next/server/app/${name}.html`, 'utf8')
  assert.match(html, /<!doctype html>/i)
  assert.match(html, /\/_next\/static\//)
  assert.doesNotMatch(
    html,
    /<form\b|Alto Dental|Cape Airworks|Field Studio/i,
    'Only a generic, pre-hydration frame may be published',
  )
  assert.ok(html.includes('name="northstar-build" content="' + build + '"'), 'Build stamp missing from ' + name)
  assert.match(html, /rel="manifest"[^>]*crossorigin="use-credentials"/i)
  assert.match(html, /name="robots" content="noindex/)
  assert.doesNotMatch(html, /access_token=|refresh_token=|invite_token=|vercel-toolbar/i)
  const file = `offline-${name.replace('/', '-')}-${hash(html)}.html`
  writeFileSync(join('public', file), html)
  record('/' + file, join('public', file))
  return '/' + file
}
const routes = {
  '/': shell('index'),
  '/goal': shell('goal'),
  '/plan': shell('plan'),
  '/plan/year': shell('plan/year'),
  '/plan/month': shell('plan/month'),
  '/budget': shell('budget'),
  '/board': shell('board'),
}
for (const file of ['offline.html', 'split-vane.svg']) {
  record('/' + file, join('public', file))
}
for (const file of readdirSync('public/icons').sort()) {
  if (/^(any|maskable|monochrome|favicon|badge)(-\d+)?\.(svg|ico|png)$/.test(file)) {
    record('/icons/' + file, join('public/icons', file))
  }
}
// Keep public identity artwork in the integrity-checked offline shell.
for (const file of Object.keys(JSON.parse(readFileSync('docs/brand-checksums.json', 'utf8')))) {
  assert.match(file, /^public\/icons\/(pillar|wordmark)-[a-z0-9-]+\.svg$/)
  record(file.slice(6), file)
}
for (const file of readdirSync('public/reader', { recursive: true }).sort()) {
  if (!/\.(js|mjs|wasm|gz|ttf|pfb|bcmap)$/.test(file)) continue
  record('/reader/' + file.split(sep).map(encodeURIComponent).join('/'), join('public/reader', file))
}
record('/manifest.webmanifest', '.next/server/app/manifest.webmanifest.body')
for (const file of readdirSync('.next/static', { recursive: true }).sort()) {
  if (!/\.(js|css|woff2)$/.test(file)) continue
  record('/_next/static/' + file.split(sep).map(encodeURIComponent).join('/'), join('.next/static', file))
}
assert.equal(
  Object.keys(assets).filter((path) => path.endsWith('.woff2')).length,
  3,
  'The offline release needs all three local font families',
)
const version = hash(JSON.stringify({ assets, bytes, routes, build }) + digest(readFileSync('public/sw.js')))
const manifest = { version, build, routes, assets, bytes, frames }
writeFileSync('public/shell-release.js', `self.shellRelease = ${JSON.stringify(manifest, null, 2)}\n`)
console.log(
  `Generic offline release ${version} · ${Object.keys(assets).length} assets · Today, Plan, Goal, Budget, Board and local reader`,
)
