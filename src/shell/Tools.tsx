'use client'
import { createContext, useContext } from 'react'

export type PilotMode = 'month' | 'daily' | 'goal' | 'budget' | 'review' | 'command'
export type BudgetMode = 'weekly' | 'monthly' | 'cash'
export type BudgetTarget = {
  kind: 'bill' | 'income' | 'transaction' | 'expense' | 'import' | BudgetMode
  id?: string
}
export interface Tools {
  openPilot(mode: PilotMode): void
  openBudget(target?: BudgetTarget): void
  budgetTarget: BudgetTarget | null
  clearBudgetTarget(): void
  budgetMode: BudgetMode
  setBudgetMode(mode: BudgetMode): void
  openCapture(): void
  openResult(): void
  openReview(period: 'week' | 'month'): void
}
export const ToolsContext = createContext<Tools | null>(null)
export function useTools() {
  const api = useContext(ToolsContext)
  if (!api) throw new Error('Open a planner workspace first.')
  return api
}
