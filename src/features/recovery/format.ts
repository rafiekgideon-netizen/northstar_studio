import type { FinanceState } from '@/features/budget/model'
import type { ImportState } from '@/features/budget/statements/imports'
import type { ReviewPlan } from '@/features/review/summary'
import type { SectionId } from '@/features/today/layout'
import type { Row, BackupV1 } from '@/types/planner'

export type ExtensionRow = Omit<Row, 'id'> &
  (
    | { id: 'finance'; value: FinanceState }
    | { id: 'imports'; value: ImportState }
    | { id: 'layouts'; value: Record<string, SectionId[]> }
    | { id: 'capacity'; value: number | null }
    | { id: 'reviewPlans'; value: Record<string, ReviewPlan> }
  )
export type BackupV2 = Omit<BackupV1, 'version'> & { version: 2; extensions: ExtensionRow[] }
