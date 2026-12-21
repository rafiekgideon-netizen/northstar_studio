import v1 from '../../../schemas/backup-v1.json'
import extensions from './extensions-v2.json'
import type {
  BackupV1,
  BoardBlob,
  BoardMedia,
  BoardThumbnail,
  ContentStore,
  DateKey,
  Row,
} from '@/types/planner'
import {
  validateBoardItem,
  validateBoardMedia,
  validateBoardPhotoLink,
  validateBoardBytes,
} from '@/contract/board'
import { dayNumber } from '@/contract/calendar'
import { contentSchema, makeRow } from '@/db/planner-db'
import type { BackupV2, ExtensionRow } from './format'
import type { Ledger } from '@/features/budget/model'
import { interruptible } from './temporary'

export type Portable = BackupV1 | BackupV2
export type MediaFiles = { full: BoardBlob[]; thumbs: BoardThumbnail[] }
export const stores = Object.keys(contentSchema) as ContentStore[]
export const MAX_BYTES = 96 * 1024 * 1024
export const problem = (message: string) => new RecoveryError(message)
export class RecoveryError extends Error {}
export function expectSafe(condition: unknown, message: string): asserts condition {
  if (!condition) throw problem(message)
}
export function canonical(x: unknown): string {
  if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']'
  if (x && typeof x === 'object') {
    const record = x as Record<string, unknown>
    return (
      '{' +
      Object.keys(record)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(record[k]))
        .join(',') +
      '}'
    )
  }
  return JSON.stringify(x)
}
export async function sha(input: string | Blob) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : await input.arrayBuffer()
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
}
export async function fingerprint(backup: Portable) {
  const content = { ...backup } as Partial<Portable>
  delete content.contentSha256
  return sha(canonical(content))
}
export async function base64(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const pieces: string[] = []
  for (let i = 0; i < bytes.length; i += 16384)
    pieces.push(String.fromCharCode(...bytes.subarray(i, i + 16384)))
  return btoa(pieces.join(''))
}
export function fromBase64(data: string, type: string) {
  const binary = atob(data)
  expectSafe(btoa(binary) === data, 'Invalid image encoding.')
  return new Blob([Uint8Array.from(binary, (c) => c.charCodeAt(0))], { type })
}

// Interpret only the closed schema vocabulary used by the two checked-in
// contracts. Never compile or execute a schema supplied by a file.
interface Schema {
  $ref?: string
  properties?: Record<string, Schema>
  type?: string | string[]
  const?: unknown
  enum?: unknown[]
  required?: string[]
  anyOf?: Schema[]
  items?: Schema
  additionalProperties?: boolean | Schema
  pattern?: string
  minimum?: number
  maximum?: number
}
const schemas = { ...v1.definitions, ...extensions.definitions } as unknown as Record<string, Schema>
function matches(v: unknown, s: Schema): boolean {
  if (s.$ref) {
    const id = s.$ref.slice('#/definitions/'.length)
    if (
      id === 'Instant' &&
      (typeof v !== 'string' || !Number.isFinite(Date.parse(v)) || new Date(v).toISOString() !== v)
    )
      return false
    return matches(v, schemas[id])
  }
  if (s.anyOf) return s.anyOf.some((schema) => matches(v, schema))
  if ('const' in s && v !== s.const) return false
  if (s.enum && !s.enum.includes(v)) return false
  const t = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v
  if (s.type === 'integer') {
    if (!Number.isSafeInteger(v)) return false
  } else if (s.type && !(Array.isArray(s.type) ? s.type : [s.type]).includes(t)) return false
  if (typeof v === 'number')
    return (
      Number.isFinite(v) &&
      v >= (s.minimum ?? Number.MIN_SAFE_INTEGER) &&
      v <= (s.maximum ?? Number.MAX_SAFE_INTEGER)
    )
  if (typeof v === 'string') return !s.pattern || new RegExp(s.pattern).test(v)
  if (Array.isArray(v)) return !!s.items && v.every((row) => matches(row, s.items!))
  if (v && typeof v === 'object') {
    if (s.required?.some((k) => !Object.hasOwn(v, k))) return false
    for (const [k, value] of Object.entries(v)) {
      const prop = s.properties && Object.hasOwn(s.properties, k) ? s.properties[k] : s.additionalProperties
      if (typeof prop !== 'object' || !matches(value, prop)) return false
    }
  }
  return true
}
function limit(value: unknown, depth = 0, key = '') {
  expectSafe(depth < 40, 'Backup exceeds the nesting limit.')
  if (typeof value === 'number' && !['cx', 'cy', 'width', 'height', 'focalX', 'focalY', 'zoom'].includes(key))
    expectSafe(Number.isSafeInteger(value), 'A value must be a safe whole number.')
  if (typeof value === 'string') {
    expectSafe(value.length <= (key === 'base64' ? 22369624 : 65536), 'A field exceeds the size limit.')
    expectSafe(!value.includes('\u0000'), 'A field contains an unsupported control character.')
  }
  if (Array.isArray(value)) {
    expectSafe(value.length <= 50000, 'Too many records in the backup.')
    for (const child of value) limit(child, depth + 1)
  } else if (value && typeof value === 'object') {
    for (const [k, child] of Object.entries(value)) {
      expectSafe(
        !['__proto__', 'constructor', 'prototype'].includes(k) && k.length < 257,
        'Invalid field in backup.',
      )
      limit(child, depth + 1, k)
    }
  }
}
export function assertRows(rows: Row[], owner: string) {
  const ids = new Set<string>()
  for (const r of rows) {
    expectSafe(
      r.ownerId === owner && r.revision >= 1 && Number.isSafeInteger(r.revision),
      'Unexpected owner or revision.',
    )
    expectSafe(!ids.has(r.id), 'Duplicate record in backup.')
    ids.add(r.id)
  }
}
// Reuse the portable schema at the local transaction and sync boundaries.
// Only the closed content store set has rows that can cross devices.
export function validateContentRows(store: ContentStore, rows: Row[], owner: string): void {
  const fields = schemas.BackupRows.properties!
  expectSafe(Object.hasOwn(fields, store), 'Unknown content store.')
  limit(rows)
  expectSafe(matches(rows, fields[store]), 'Invalid content fields in ' + store + '.')
  assertRows(rows, owner)
}
export function validateExtensions(rows: ExtensionRow[], owner: string) {
  limit(rows)
  assertRows(rows, owner)
  for (const r of rows) {
    expectSafe(!r.deletedAt && matches(r, schemas.ExtensionRow), 'Invalid planning settings or history.')
    if (r.id === 'layouts') for (const k of Object.keys(r.value)) dayNumber(k as DateKey)
    if (r.id === 'reviewPlans')
      for (const [k, plan] of Object.entries(r.value)) {
        expectSafe(/^(week|month)2027-/.test(k) && plan.priority.length <= 3, 'Invalid review period.')
        dayNumber(k.replace(/^(week|month)/, '') as DateKey)
        for (const p of plan.priority) expectSafe(p.minute >= 0 && p.minute < 1440, 'Invalid review time.')
      }
    if (r.id === 'finance') {
      assertRows(r.value.extras, owner)
      for (const edit of r.value.history) {
        for (const value of [edit.before, edit.after])
          if (value)
            expectSafe(value.ownerId === owner && value.id === edit.id, 'Invalid budget history link.')
      }
    }
  }
}
export async function decode(input: string): Promise<Portable> {
  expectSafe(
    input.length <= MAX_BYTES && new TextEncoder().encode(input).byteLength <= MAX_BYTES,
    'Use a backup up to 96 MiB.',
  )
  const data: Portable = JSON.parse(input)
  limit(data)
  expectSafe(data && [1, 2].includes(data.version), 'Unsupported backup version.')
  if (data.version === 2) {
    expectSafe(Array.isArray(data.extensions) && data.extensions.length === 5, 'Missing planning extensions.')
    validateExtensions(data.extensions, data.sourceOwner)
    const { extensions: extra, ...v1Data } = data
    expectSafe(
      extra && matches({ ...v1Data, version: 1 }, schemas.BackupV1),
      'Invalid backup structure. Check dates and field types.',
    )
  } else expectSafe(matches(data, schemas.BackupV1), 'Invalid v1 structure. Check dates and field types.')
  expectSafe(!['sample', 'local'].includes(data.sourceOwner), 'A sample day cannot be restored.')
  expectSafe(
    data.contentSha256 === (await fingerprint(data)),
    'The integrity check failed. Try another copy.',
  )
  let count = 0
  for (const k of stores) {
    const rows = data.rows[k]
    count += rows.length
    expectSafe(count <= 50000 && rows.length === data.counts[k], 'Record count does not match the backup.')
    assertRows(rows, data.sourceOwner)
  }
  verifyLinks(data)
  return data
}
export function verifyLinks(file: Portable) {
  const { rows, sourceOwner } = file
  expectSafe(
    rows.settings.length === 1 &&
      rows.seedReceipts.filter((s) => s.pack === 'planner-2027' && !s.deletedAt).length === 1,
    'Missing planner setup.',
  )
  const settings = rows.settings[0]
  const seed = rows.seedReceipts.find((r) => r.pack === 'planner-2027')!
  const baseline = new Set([
    sourceOwner,
    ...rows.monthlyTargets.map((r) => r.id),
    ...Array.from({ length: 13 }, (_, i) => sourceOwner + ':category:' + i),
  ])
  expectSafe(
    settings.id === sourceOwner &&
      !settings.deletedAt &&
      seed.id === sourceOwner + ':seed:1' &&
      seed.version === 1 &&
      !seed.deletedAt &&
      seed.installedIds.length === 26 &&
      seed.installedIds.every((id) => baseline.has(id)) &&
      seed.installedIds.includes(settings.id) &&
      new Set(seed.installedIds).size === seed.installedIds.length,
    'Invalid planner setup or repeated starter record.',
  )
  expectSafe(
    settings.outboundMinute >= 0 &&
      settings.outboundMinute < 1440 &&
      settings.suggestedMinutes > 0 &&
      settings.heavyMinutes > 0 &&
      settings.protectedWindow.end >= settings.protectedWindow.start &&
      (settings.capacityMinutes === null || settings.capacityMinutes >= 0) &&
      settings.workWindows?.every(
        (w) => w.startMinute >= 0 && w.endMinute <= 1440 && w.startMinute < w.endMinute,
      ) !== false,
    'Check the work hours and protected dates in this backup.',
  )
  const all = new Map(stores.map((k) => [k, new Set(rows[k].map((r) => r.id))]))
  const link = (k: ContentStore, id: string | null) =>
    expectSafe(id === null || all.get(k)?.has(id), 'Missing linked record in ' + k + '.')
  for (const a of rows.approvals) {
    expectSafe(
      a.selectedKeys.length &&
        a.selectedKeys.length <= 100 &&
        new Set(a.selectedKeys).size === a.selectedKeys.length &&
        /^[a-f0-9]{64}$/.test(a.reviewedDigest),
      'A review contains unsupported evidence.',
    )
    for (const ref of a.changes) link(ref.store, ref.id)
  }
  for (const s of rows.seedReceipts)
    for (const id of s.installedIds)
      expectSafe(
        stores.some((k) => all.get(k)?.has(id)),
        'A starter record is missing.',
      )
  for (const o of rows.occurrences) {
    link('occurrences', o.mergedIntoId)
    expectSafe(o.id !== o.mergedIntoId, 'An occurrence cannot merge into itself.')
  }
  for (const h of rows.entryHistory)
    for (const snapshot of [h.before, h.after]) {
      if (!snapshot) continue
      link('entries', snapshot.entryId)
      link('occurrences', snapshot.mergedIntoId)
      expectSafe(snapshot.entryId === h.entryId, 'A calendar change refers to another entry.')
    }
  for (const m of rows.boardMedia) validateBoardMedia(m)
  const media = new Map(rows.boardMedia.map((m) => [m.id, m]))
  for (const i of rows.boardItems) {
    validateBoardItem(i)
    if (i.kind === 'photo') {
      link('boardMedia', i.mediaId)
      validateBoardPhotoLink(i, media.get(i.mediaId)!)
    }
  }
  for (const r of rows.cashReversals) {
    link(r.source, r.sourceId)
    expectSafe(r.sourceRevision > 0 && r.reason.trim(), 'Invalid cash correction history.')
    for (const item of [r.before, r.after])
      if (item) expectSafe(item.id === r.sourceId && item.ownerId === r.ownerId, 'Invalid cash correction.')
  }
  for (const r of rows.reallocations) {
    expectSafe(
      r.amountCents > 0 && r.sourceBefore >= 0 && r.destinationBefore >= 0 && r.reason.trim(),
      'Invalid reallocation.',
    )
    link('budgetCategories', r.sourceCategoryId)
    link('budgetCategories', r.destinationCategoryId)
  }
  link('budgetCategories', settings.preferredCategoryId)
  if (file.version === 2)
    for (const ext of file.extensions) {
      if (ext.id === 'finance') {
        const ledger = new Map<string, Ledger[keyof Ledger]>()
        const schemaByTable = {
          budgetMonths: 'BudgetMonth',
          incomePlans: 'IncomePlan',
          incomeReceipts: 'IncomeReceipt',
          budgetCategories: 'BudgetCategory',
          allocations: 'Allocation',
          billRules: 'BillRule',
          bills: 'Bill',
          expenses: 'Expense',
          refunds: 'Refund',
          reserveSnapshots: 'ReserveSnapshot',
          reserveTransfers: 'ReserveTransfer',
          runwayScenarios: 'RunwayScenario',
          extras: 'CashEvent',
        } satisfies Record<keyof Ledger, string>
        for (const k of Object.keys(schemaByTable) as (keyof Ledger)[]) {
          for (const r of k === 'extras' ? ext.value.extras : rows[k]) ledger.set(canonical([k, r.id]), r)
        }
        for (const extra of ext.value.extras) link('incomePlans', extra.planId)
        const labels = new Set<string>()
        for (const edit of ext.value.labelHistory) {
          const key = canonical([edit.opId, edit.source])
          expectSafe(!labels.has(key), 'Repeated salary label history.')
          labels.add(key)
        }
        const seenEdits = new Set<string>()
        for (const h of ext.value.history) {
          const current = ledger.get(canonical([h.table, h.id]))
          const schema = schemas[schemaByTable[h.table]]
          expectSafe(
            current &&
              schema &&
              matches(h.after, schema) &&
              (!h.before || matches(h.before, schema)) &&
              h.after.lastOpId === h.opId &&
              h.after.updatedAt === h.at &&
              h.after.revision === (h.before?.revision ?? 0) + 1 &&
              h.after.createdAt === (h.before?.createdAt ?? h.at),
            'Invalid financial history.',
          )
          // Restoring into a linked planner can advance its revision or stamp
          // the review time. The financial fact in the matching receipt cannot change.
          if (current.lastOpId === h.opId)
            expectSafe(
              canonical({
                ...h.after,
                createdAt: current.createdAt,
                updatedAt: current.updatedAt,
                revision: current.revision,
              }) === canonical(current),
              'The financial history and stored value disagree.',
            )
          const key = canonical([h.opId, h.table, h.id])
          expectSafe(!seenEdits.has(key), 'Repeated financial history.')
          seenEdits.add(key)
        }
      }
      if (ext.id === 'imports')
        for (const receipt of ext.value.receipts) {
          for (const item of receipt.evidence) {
            link('budgetCategories', item.categoryId)
            link('incomePlans', item.planId)
          }
        }
    }
}
// The declared dimensions and a matching digest are both supplied by the
// file. Read the actual frame size before asking the decoder to allocate
// pixels. Planner exports contain single, already stripped JPEG/WebP photos.
async function checkPhotoHeader(m: BoardMedia, bytes: Blob) {
  const data = new DataView(await bytes.arrayBuffer())
  const size = data.byteLength
  const invalid = 'Invalid photo header or dimensions.'
  const privateData = 'Photo metadata or animation is not supported. Re-export the original Board.'
  const matchesSize = (width: number, height: number) =>
    expectSafe(width === m.widthPx && height === m.heightPx, invalid)
  let frames = 0
  if (m.mime === 'image/jpeg') {
    expectSafe(size >= 4 && data.getUint16(0) === 0xffd8 && data.getUint16(size - 2) === 0xffd9, invalid)
    let offset = 2
    while (offset + 3 < size) {
      expectSafe(data.getUint8(offset) === 0xff, invalid)
      while (offset < size && data.getUint8(offset) === 0xff) offset++
      expectSafe(offset + 3 <= size, invalid)
      const code = data.getUint8(offset++)
      const length = data.getUint16(offset)
      expectSafe(length >= 2 && offset + length <= size, invalid)
      expectSafe(![0xe1, 0xed, 0xfe].includes(code), privateData)
      if (code === 0xda) break
      if ([0xc0, 0xc1, 0xc2].includes(code)) {
        expectSafe(length >= 8, invalid)
        matchesSize(data.getUint16(offset + 5), data.getUint16(offset + 3))
        frames++
      }
      offset += length
    }
  } else {
    const tag = (offset: number) => String.fromCharCode(...new Uint8Array(data.buffer, offset, 4))
    expectSafe(
      size >= 12 && tag(0) === 'RIFF' && tag(8) === 'WEBP' && data.getUint32(4, true) + 8 === size,
      invalid,
    )
    for (let offset = 12; offset < size;) {
      expectSafe(offset + 8 <= size, invalid)
      const code = tag(offset)
      const length = data.getUint32(offset + 4, true)
      const body = offset + 8
      offset = body + length + (length % 2)
      expectSafe(offset <= size, invalid)
      expectSafe(!['EXIF', 'XMP ', 'ANIM', 'ANMF'].includes(code), privateData)
      if (code === 'VP8X') {
        expectSafe(length === 10, invalid)
        expectSafe(!(data.getUint8(body) & 0x0e), privateData)
        const read24 = (at: number) => data.getUint16(at, true) + data.getUint8(at + 2) * 65536
        matchesSize(read24(body + 4) + 1, read24(body + 7) + 1)
      } else if (code === 'VP8 ') {
        expectSafe(length >= 10, invalid)
        matchesSize(data.getUint16(body + 6, true) & 0x3fff, data.getUint16(body + 8, true) & 0x3fff)
        frames++
      } else if (code === 'VP8L') {
        expectSafe(length >= 5 && data.getUint8(body) === 0x2f, invalid)
        const bits = data.getUint32(body + 1, true)
        matchesSize((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
        frames++
      }
    }
  }
  expectSafe(frames === 1, invalid)
}
export async function validateMedia(data: Portable, signal?: AbortSignal): Promise<MediaFiles> {
  const needed = new Map(data.rows.boardMedia.filter((m) => !m.deletedAt).map((m) => [m.id, m]))
  const files: MediaFiles = { full: [], thumbs: [] }
  for (const a of data.assets) {
    const m = needed.get(a.mediaId)
    expectSafe(
      m && needed.delete(a.mediaId) && m.sha256 === a.sha256,
      'Unknown, repeated or mismatched photo.',
    )
    const bytes = fromBase64(a.base64, m.mime)
    expectSafe(
      m.byteLength === bytes.size && m.sha256 === (await sha(bytes)),
      'Photo integrity check failed.',
    )
    await checkPhotoHeader(m, bytes)
    const { thumbnailFor } = await import('@/features/board/media')
    const full = { ...makeRow(m.ownerId, m.id, data.createdAt, data.snapshotId), bytes }
    const thumb = await interruptible(thumbnailFor(m, bytes), signal)
    validateBoardBytes(m, full, thumb)
    files.full.push(full)
    files.thumbs.push(thumb)
  }
  expectSafe(
    canonical([...needed.keys()].sort()) === canonical([...data.missingMediaIds].sort()) &&
      data.completeness === (needed.size ? 'partial' : 'complete'),
    'Missing photo list disagrees with content.',
  )
  return files
}
