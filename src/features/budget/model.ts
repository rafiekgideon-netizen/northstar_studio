import type { BudgetTables, DateKey, IncomeSource, Instant, Row } from '@/types/planner'

// These facts are private to the current session. A paired movement is one
// event (not two cash postings). No synthetic salary occurrence is persisted.
export interface CashEvent extends Row {
  kind: 'other' | 'split' | 'internal'
  date: DateKey
  amountCents: number
  merchant: string
  note: string | null
  planId: string | null
  pairRef: string | null
}

export type Ledger = BudgetTables & { extras: CashEvent }
export type BudgetData = { [K in keyof BudgetTables]: BudgetTables[K][] }
export type BudgetEdit = {
  opId: string
  at: Instant
  table: keyof Ledger
  id: string
  before: Ledger[keyof Ledger] | null
  after: Ledger[keyof Ledger]
}
export type LabelEdit = { opId: string; at: Instant; source: IncomeSource; before: string; after: string }
export interface FinanceState {
  labels: Record<IncomeSource, string>
  extras: CashEvent[]
  history: BudgetEdit[]
  labelHistory: LabelEdit[]
}
export const incomeSources = ['ownerSalary', 'partnerSalary', 'laisDraw'] as const

export function emptyFinance(): FinanceState {
  return {
    labels: { ownerSalary: 'Salary 1', partnerSalary: 'Salary 2', laisDraw: 'LAIS draw' },
    extras: [],
    history: [],
    labelHistory: [],
  }
}

export function emptyBudget(): BudgetData {
  return {
    budgetMonths: [],
    incomePlans: [],
    incomeReceipts: [],
    budgetCategories: [],
    allocations: [],
    billRules: [],
    bills: [],
    expenses: [],
    refunds: [],
    reserveSnapshots: [],
    reserveTransfers: [],
    runwayScenarios: [],
  }
}
