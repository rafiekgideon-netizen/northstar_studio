import type {
  BoardTables,
  CalendarTables,
  GoalTables,
  BudgetTables,
  ApprovalRecord,
  DateKey,
  Instant,
  Row,
} from '@/types/planner'
import type { SectionId } from '@/features/today/layout'

import type { FinanceState } from '@/features/budget/model'
import type { ImportState } from '@/features/budget/statements/imports'

export type Tables = CalendarTables &
  GoalTables &
  BudgetTables &
  Pick<BoardTables, 'boardItems' | 'boardMedia'> & { approvals: ApprovalRecord }
export type Records = { [T in keyof Tables]: Tables[T][] }
export interface Session {
  ownerId: string
  opId: string
  revision: number
  date: DateKey
  today: DateKey
  now: Instant
  phase: 'preview' | 'active' | 'review'
  demo: boolean
  data: Records
  finance: FinanceState
  imports: ImportState
  reviewPlans: Record<string, import('@/features/review/summary').ReviewPlan>
  layouts: Partial<Record<DateKey, SectionId[]>>
  capacity: number | null
}
export function identity() {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID()
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
}
export function row(s: Session, id = identity()): Row {
  return {
    id,
    ownerId: s.ownerId,
    revision: 1,
    createdAt: s.now,
    updatedAt: s.now,
    deletedAt: null,
    lastOpId: s.opId,
  }
}
