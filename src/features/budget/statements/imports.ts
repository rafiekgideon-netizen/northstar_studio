import type { DateKey, IncomeSource, MonthKey, Instant } from '@/types/planner'
import type { Extraction, ExtractedRow } from './parser'

/** Session-only models. None of this goes into the proposal codec or a browser store. */
export type ImportKind = 'unknown' | 'income' | 'expense' | 'refund' | 'transfer' | 'skip'
export interface Classification {
  kind: ImportKind
  categoryId: string
  hint: string
}
export type Correction = keyof Pick<
  ExtractedRow,
  'date' | 'direction' | 'merchant' | 'currency' | 'amountCents' | 'reference' | 'balanceCents' | 'excerpt'
>
export type Decision = 'pending' | 'approved' | 'skipped'
export type Match = { id: string; reason: string; hard: boolean; external: boolean; linkable: boolean }
export interface ReviewItem extends Classification {
  item: ExtractedRow
  corrections: Correction[]
  owner: IncomeSource | 'other' | ''
  period: string
  split: boolean
  reuse: boolean
  billId: string
  newCategory: string
  expenseId: string
  transfer: 'internal' | 'toReserve' | 'fromReserve' | ''
  pairId: string
  counterparty: string
  note: string
  reason: string
  distinct: boolean
  linkId: string
  decision: Decision
  selected: boolean
}
export interface StatementBatch {
  id: string
  ownerId: string
  extraction: Extraction
  items: ReviewItem[]
  acknowledge: boolean
}
export interface Evidence {
  rowId: string
  page: number
  line: number
  transactionId: string
  revision: number
  action: 'posted' | 'linked'
  date: DateKey
  amountCents: number
  direction: 'debit' | 'credit'
  reference: string | null
  merchant: string
  owner: ReviewItem['owner']
  categoryId: string | null
  planId: string | null
  note: string
  correctionFields: Correction[]
  resolution: string
  kind: ImportKind
}
export interface Impact {
  cash: { month: MonthKey; before: number | null; after: number | null; delta: number }[]
  envelopes: { label: string; start: DateKey; end: DateKey; before: number; after: number }[]
}
export interface ImportReceipt extends Impact {
  id: string
  ownerId: string
  batchId: string
  at: Instant
  fingerprint: string
  account: string | null
  from: string
  to: string
  total: number
  posted: number
  linked: number
  skipped: { rowId: string; reason: string }[]
  unresolved: number
  evidence: Evidence[]
  reversedAt: Instant | null
}
export type ImportState = { receipts: ImportReceipt[]; choices: string[] }
export function emptyImports(): ImportState {
  return { receipts: [], choices: [] }
}
export interface ReviewApproval {
  opId: string
  ownerId: string
  revision: number
  today: DateKey
  ids: string[]
  digest: string
  preview: ImportReceipt
}
