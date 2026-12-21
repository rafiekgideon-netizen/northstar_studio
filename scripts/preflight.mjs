import { strict as assert } from 'node:assert'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'

const read = file => readFileSync(file, 'utf8')
const pkg = JSON.parse(read('package.json'))
const lock = JSON.parse(read('package-lock.json'))
const config = JSON.parse(read('vercel.json'))
assert.equal(config.framework,'nextjs')
assert.equal(pkg.version,lock.version)
for(const [name,pin] of Object.entries({...pkg.devDependencies,...pkg.dependencies})){
  assert.equal(lock.packages['node_modules/'+name].version,pin)
}
assert.equal(pkg.dependencies.dexie,'4.4.7')
assert.equal(pkg.dependencies.pg,'8.23.1')
assert.equal(pkg.dependencies.next,'16.5.3')
assert.ok(!Object.keys(lock.packages).some(x=>x.includes('node_modules/@netlify/')))
assert.ok(!config.outputDirectory && !config.rewrites && !config.redirects)
for(const f of ['.vercel/project.json','netlify.toml','.env.local','.env.production','supabase/.temp/project-ref'])
  assert.ok(!existsSync(f),'Use an unlinked extraction without real configuration for preflight')
for(const f of ['docs/brand-checksums.json','docs/contract-checksums.json']){
  const set=JSON.parse(read(f))
  assert.equal(Object.keys(set).length, f.includes('brand-')?39:21)
  for(const [path,hash] of Object.entries(set))
    assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'),hash,path)
}
const names = readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).sort()
assert.equal(names.length,3)
const snapshot = '-- Review copy only. Apply the numbered migrations once instead.\n' +
  names.map(n=>'-- '+n+'\n'+read('supabase/migrations/'+n)).join('\n')
assert.equal(read('sql/supabase_schema.sql'),snapshot)
assert.match(read('.env.example'),/^NORTHSTAR_CLOUD_ENABLED=false$/m)
for(const n of ['planner','auth'])assert.match(read('app/api/'+n+'/route.ts'),/nodejs/)
console.log('Local input checks passed. No hosted account or remote configuration checked.')
assert.equal(pkg.engines.node, '24.x')
assert.equal(lock.packages[''].engines.node, '24.x')
assert.equal(process.versions.node.split('.')[0], '24', 'Use Node 24 for the verified release')
