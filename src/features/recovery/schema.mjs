// Run from repository root after an intentional change to the extension contract.
import { createGenerator } from 'ts-json-schema-generator'
import { readFileSync, writeFileSync } from 'node:fs'
const source = createGenerator({
  path: 'src/features/recovery/format.ts',
  tsconfig: 'tsconfig.json',
  expose: 'export',
  additionalProperties: false,
  topRef: true,
  skipTypeCheck: true,
}).createSchema('ExtensionRow')
const { definitions: v1 } = JSON.parse(readFileSync('schemas/backup-v1.json', 'utf8'))
for (const k of Object.keys(source.definitions)) if (k in v1) delete source.definitions[k]
const file = 'src/features/recovery/extensions-v2.json',
  output = JSON.stringify(source, null, 2) + '\n'
if (process.argv.includes('--check')) {
  if (readFileSync(file, 'utf8') !== output) throw new Error('Extension schema drift')
} else writeFileSync(file, output)
