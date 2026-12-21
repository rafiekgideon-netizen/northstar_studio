'use client'
import type { ReactNode } from 'react'
import { useTools } from '@/shell/Tools'
import { usePlanner } from '@/session/Provider'

type LinkProps = { id: string; className?: string; children?: ReactNode }

export function TransactionLink({ id, className = 'btn', children }: LinkProps) {
  const { openBudget } = useTools()
  return (
    <button type="button" className={className} onClick={() => openBudget({ kind: 'transaction', id })}>
      {children ?? 'View transaction'}
    </button>
  )
}
export function MarkerLink({ id, className = 'btn', children }: LinkProps) {
  const { s } = usePlanner()
  const { openBudget } = useTools()
  const kind = s.data.incomePlans.some((p) => p.id === id) ? 'income' : 'bill'
  return (
    <button type="button" className={className} onClick={() => openBudget({ kind, id })}>
      {children ?? 'View in Budget'}
    </button>
  )
}
