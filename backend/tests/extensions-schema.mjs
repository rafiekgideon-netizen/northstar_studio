import { createGenerator } from 'ts-json-schema-generator'
import { readFileSync, writeFileSync } from 'node:fs'
const schema = createGenerator({
  path: 'backend/server/extension.ts',
  tsconfig: 'tsconfig.json',
  expose: 'export',
  topRef: true,
  additionalProperties: false,
  skipTypeCheck: true,
}).createSchema('Extension')
const original = JSON.parse(readFileSync('schemas/batch-v1.json', 'utf8'))
for (const key of ['Instant', 'Cents', 'DateKey', 'MonthKey', 'OwnerId', 'Id']) {
  if (schema.definitions[key]) schema.definitions[key] = original.definitions[key]
}
const path = 'backend/server/extension-v2.json'
const bytes = JSON.stringify(schema, null, 2) + '\n'
if (process.argv.includes('--check')) {
  if (readFileSync(path, 'utf8') !== bytes) throw Error('Extension schema needs review')
} else writeFileSync(path, bytes)
