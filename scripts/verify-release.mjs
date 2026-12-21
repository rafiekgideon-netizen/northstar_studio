import { strict as assert } from 'node:assert'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const read = (file) => readFileSync(file, 'utf8')
const pkg = JSON.parse(read('package.json'))
const deps = { ...pkg.dependencies, ...pkg.devDependencies }
for (const [name, pin] of Object.entries(deps)) {
  const installed = JSON.parse(read('node_modules/' + name + '/package.json')).version
  assert.equal(installed, pin)
}
assert.equal(deps.react, deps['react-dom'])
assert.match(deps.react, /^19\./)
assert.match(deps.next, /^\d+\.\d+\.\d+$/)
console.log(
  'Node',
  process.version,
  '·',
  Object.entries(pkg.dependencies)
    .map(([n, v]) => n + ' ' + v)
    .join(' · '),
)
let count = 0
for (const dir of ['.next/static', '.next/server', 'public']) {
  for (const file of readdirSync(dir, { recursive: true })) {
    if (!/\.(?:m?js|html|nft\.json)$/.test(file)) continue
    const data = read(join(dir, file))
    assert.doesNotMatch(
      data,
      /fake-indexeddb|postgres(?:ql)?:\/\/[^\s]+@|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----|sb_secret_[a-zA-Z0-9_-]{20,}/i,
      file,
    )
    if(dir!=='.next/server') assert.doesNotMatch(data, /NORTHSTAR_(?:OWNER_EMAIL|OWNER_ID|DB_POOL_URL)|SUPABASE_PUBLISHABLE_KEY|ns27_refresh/,file)
    count++
  }
}
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const manifest = JSON.parse(read('docs/contract-checksums.json'))
for (const [file, value] of Object.entries(manifest))
  assert.equal(hash(file), value, file + ' differs from Stage 2')
console.log(count, 'production files scanned. No test database shim, secret key markers, database URLs or owner configuration in the planner bundle.')
console.log(Object.keys(manifest).length, 'source, schema and test files match the approved Stage 2 archive.')
const css = read('app/globals.css')
function color(role) {
  const hex = css.match(new RegExp('--color-' + role + ':\\s*#([\\da-fA-F]{6,8})'))?.[1]
  assert.ok(hex, role)
  return hex.match(/../g).map((x) => parseInt(x, 16))
}
function luminance(rgb) {
  return rgb.slice(0, 3).reduce((l, c, i) => {
    const v = c / 255
    return l + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  }, 0)
}
function contrast(a, b) {
  const [low, high] = [a, b].map(luminance).sort((x, y) => x - y)
  return (high + 0.05) / (low + 0.05)
}
const base = color('surface-3'),
  edge = color('hairline')
const lifted = base.map((c, i) => c + ((edge[i] - c) * edge[3]) / 255)
for (const foreground of [
  'ink',
  'secondary',
  'muted',
  'budget',
  'trading',
  'star',
  'fitness',
  'family',
  'job',
]) {
  const ratio = contrast(color(foreground), lifted)
  assert.ok(ratio >= 4.5, foreground + ' fails contrast check')
  console.log(foreground.padEnd(12), ratio.toFixed(2), 'on composited Surface 3 + white hairline')
}
assert.ok(contrast([23, 16, 3], color('star')) > 4.5)
console.log('Primary button text and all tested ink roles exceed 4.5 to 1.')

// Keep the original composited test above, then resolve the actual day/night tokens.
// An absent light-mode override inherits the static @theme colour.
const day = css.match(/:root\[data-theme='light'\]\s*\{([^}]+)\}/)?.[1]
assert.ok(day, 'Light theme is missing')
for (const mode of ['dark', 'light']) {
  const get = (key) => {
    const override = mode === 'light' && day.match(new RegExp('--color-' + key + ':\\s*#([\\da-fA-F]{6,8})'))?.[1]
    return override ? override.match(/../g).map((hex) => parseInt(hex, 16)) : color(key)
  }
  const surfaces = ['void', 'surface-1', 'surface-2', 'surface-3', 'selected']
  const roles = ['ink', 'secondary', 'muted', 'negative', 'positive', 'star', 'budget', 'family', 'trading', 'fitness', 'job', 'control', 'focus']
  for (const role of roles) {
    const threshold = ['control', 'focus'].includes(role) ? 3 : 4.5
    const lowest = Math.min(...surfaces.map((base) => contrast(get(base), get(role))))
    assert.ok(lowest >= threshold, [mode, role, lowest].join(' '))
    console.log(mode, role, 'minimum', lowest.toFixed(2), 'over five surfaces')
  }
  for (const [ink, base] of [['inverse', 'ink'], ['on-accent', 'amber'], ['on-accent', 'teal']]) {
    assert.ok(contrast(get(ink), get(base)) >= 4.5, ink + ' on ' + base)
  }
}
const identity = JSON.parse(read('docs/brand-checksums.json'))
const offline = read('public/shell-release.js')
assert.equal(Object.keys(identity).length, 39)
for (const [file, expected] of Object.entries(identity)) {
  assert.equal(hash(file), expected, file + ' differs from the V2.1 source')
  assert.ok(offline.includes('"' + file.slice(6) + '"'), file + ' missing from offline shell')
}
console.log('39 approved identity assets verified and precached. Both themes meet tested role thresholds.')

assert.equal(pkg.dependencies.dexie, '4.4.7')
assert.ok(!pkg.dependencies['fake-indexeddb'])
assert.ok(read('src/session/Provider.tsx').includes('durable.commit('))
assert.ok(read('src/session/auth-client.ts').includes("'/api/auth'"))
assert.equal(JSON.parse(read('vercel.json')).framework, 'nextjs')
assert.ok(readdirSync('supabase/migrations').filter(x=>x.endsWith('.sql')).length>=3)
for(const key of ['auth','planner']) {
  assert.ok(read('app/api/'+key+'/route.ts').includes('nodejs'))
  assert.ok(read('.next/server/app/api/'+key+'/route.js').length>10)
}
assert.ok(offline.includes('/board'))
assert.ok(!readdirSync('.next/static',{recursive:true}).some(x=>x.endsWith('.map')))
console.log('Device persistence, hosted inputs, migration directory and source map checks passed.')

assert.equal(process.versions.node.split('.')[0], '24')
assert.equal(pkg.engines.node, '24.x')
const routes = JSON.parse(read('.next/prerender-manifest.json')).routes
for (const route of ['/auth/callback', '/api/auth', '/api/planner']) {
  assert.ok(!Object.hasOwn(routes,route), 'Private route must remain dynamic')
  assert.ok(!offline.includes('"'+route+'"'), 'Private route in precache')
}
const webmanifest = JSON.parse(read('.next/server/app/manifest.webmanifest.body'))
assert.deepEqual(webmanifest.shortcuts.map(item => item.url), ['/?launch=mrr','/?launch=expense','/?launch=capture','/','/board'])
assert.match(read('src/session/durable-data.ts'), /this\.version\(2\)/)
assert.match(read('src/session/durable-data.ts'), /of this\.tables/)
console.log('Node 24, five launcher entries, v2 owner hooks and dynamic private routes checked.')
