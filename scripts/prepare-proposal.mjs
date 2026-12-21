// Generate the unchanged contract validator outside the browser. No dynamic
// function compilation is needed under the private site's script policy.
import { Ajv } from 'ajv'
import standalone from 'ajv/dist/standalone/index.js'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
const ajv = new Ajv({ strict: true, allowUnionTypes: true, ownProperties: true, code: { source: true } })
const validate = ajv.compile(JSON.parse(readFileSync('schemas/proposal-v1.json', 'utf8')))
const source = standalone(ajv, validate) + '\n'
const file = 'src/generated/proposal.cjs'
if (process.argv.includes('--check')) {
  if (readFileSync(file, 'utf8') !== source) throw Error('Proposal validator differs from approved schema')
} else {
  mkdirSync('src/generated', { recursive: true })
  writeFileSync(file, source)
}
