import { createGenerator } from 'ts-json-schema-generator'
import { readFileSync, writeFileSync } from 'node:fs'
import { Ajv } from 'ajv'
const roots = {
  backup: 'BackupV1',
  proposal: 'ProposalEnvelope',
  batch: 'SyncBatch',
  ack: 'SyncAck',
  pull: 'PullPage',
}
const build = createGenerator({
  path: 'src/types/planner.ts',
  expose: 'export',
  topRef: true,
  additionalProperties: false,
  skipTypeCheck: true,
})
const patterns = {
  DateKey:
    '^2027-(?:(?:01|03|05|07|08|10|12)-(?:0[1-9]|[12][0-9]|3[01])|(?:04|06|09|11)-(?:0[1-9]|[12][0-9]|30)|02-(?:0[1-9]|1[0-9]|2[0-8]))$',
  MonthKey: '^2027-(0[1-9]|1[0-2])$',
  Instant: '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$',
  OwnerId: '^[a-zA-Z0-9_-]{1,96}$',
  Id: '^[a-zA-Z0-9:_-]{1,256}$',
}
for (const [name, type] of Object.entries(roots)) {
  const s = build.createSchema(type)
  for (const [key, pattern] of Object.entries(patterns)) {
    if (s.definitions[key]) Object.assign(s.definitions[key], { type: 'string', pattern })
  }
  if (s.definitions.Cents)
    s.definitions.Cents = {
      type: 'integer',
      minimum: Number.MIN_SAFE_INTEGER,
      maximum: Number.MAX_SAFE_INTEGER,
    }
  if (name === 'batch') {
    // A dependency reference may exist in the device queue only.
    const resolved = s.definitions.RemoteBase.anyOf.find((x) => x.properties.kind.const === 'known')
    resolved.properties.serverRevision = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }
    s.definitions.RemoteBase = resolved
    s.definitions.SyncBatch.properties.changes.minItems = 1
  }
  if (name === 'proposal')
    Object.assign(s.definitions.ProposalEnvelope.properties.changes, { minItems: 1, maxItems: 100 })
  const ajv = new Ajv({ strict: true, allowUnionTypes: true })
  ajv.compile(s)
  const path = 'schemas/' + name + '-v1.json'
  const bytes = JSON.stringify(s, null, 2) + '\n'
  if (process.argv.includes('--check')) {
    if (bytes !== readFileSync(path, 'utf8').replaceAll('\r\n', '\n')) throw Error('Schema drift in ' + path)
  } else writeFileSync(path, bytes)
  console.log(path + ' verified')
}
