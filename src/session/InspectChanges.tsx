'use client'
import { useState } from 'react'
import { money } from '@/ui/format'
import { disputes, unsent, requireWorkspace, type RecordValue } from './durable-data'
import type { DurableRepository } from './durable'

// Only human-facing facts are shown in Settings. Never expose protocol bodies,
// operation IDs, review digests or private media handles in a device report.
function describe(value: RecordValue | null) {
  if (!value) return 'Absent'
  if (value.row.deletedAt) return 'Deleted'
  const facts = new Map<string, unknown>(Object.entries(value.row))
  const parts: string[] = []
  for (const key of [
    'title',
    'name',
    'merchant',
    'label',
    'date',
    'startDate',
    'month',
    'status',
    'amountCents',
    'mrrCents',
    'paidCents',
  ]) {
    const field = facts.get(key)
    if (typeof field === 'string' && field) parts.push(field.slice(0, 120))
    if (typeof field === 'number' && key.endsWith('Cents')) parts.push(money(field))
  }
  return (parts.length ? parts.join(' · ') : 'Saved record') + ' · revision ' + value.row.revision
}
function title(value: string) {
  const words = value.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}
const reasons = {
  auth: 'Sign in again',
  network: 'Waiting for a connection',
  stale: 'A newer version is available',
  media: 'Photo transfer interrupted',
  validation: 'Check the saved details',
  duplicate: 'Possible duplicate',
}
type Group = { name: string; rows: string[] }
async function inspect(repo: DurableRepository) {
  const db = repo.db
  return db.transaction('r', [db.workspaces, db.outbox, db.conflicts], async () => {
    const ws = await requireWorkspace(db, false)
    if (!repo.active || ws.mode !== 'linked' || ws.access === 'signedOut') throw Error()
    const groups: Group[] = []
    for (const item of await unsent(db).sortBy('sequence')) {
      if (item.ownerId !== ws.ownerId) throw Error()
      const rows = item.batch.changes.map((change) => {
        if (change.row.ownerId !== ws.ownerId) throw Error()
        return title(change.store) + ' · ' + describe(change)
      })
      const reason = item.lastFailure ? ' · ' + reasons[item.lastFailure] : ''
      groups.push({ name: 'Change ' + item.sequence + ' · ' + title(item.state) + reason, rows })
    }
    for (const item of await disputes(db)
      .filter((record) => !record.resolutionOpId)
      .toArray()) {
      if (
        item.ownerId !== ws.ownerId ||
        [item.local, item.remote].some((version) => version && version.row.ownerId !== ws.ownerId)
      )
        throw Error()
      groups.push({
        name: title(item.store) + ' · Needs review',
        rows: ['This device · ' + describe(item.local), 'Account · ' + describe(item.remote)],
      })
    }
    return groups
  })
}
export function InspectChanges({ repo }: { repo: DurableRepository }) {
  const [items, set] = useState<Group[]>([])
  const [status, say] = useState('')
  async function refresh() {
    say('Checking saved versions…')
    try {
      const groups = await inspect(repo)
      if (!repo.active) return
      set(groups)
      say(
        groups.length
          ? 'Retry checks all eligible changes. Conflicting records stay separate.'
          : 'All changes are clear.',
      )
    } catch {
      set([])
      say('Could not read this account. Reopen Settings after signing in.')
    }
  }
  return (
    <div className="stack pending-comparison">
      <button className="btn" onClick={refresh}>
        {items.length ? 'Refresh comparison' : 'Compare saved versions'}
      </button>
      {status && <p role="status">{status}</p>}
      {items.map((item, i) => (
        <details key={i}>
          <summary>{item.name}</summary>
          <ul>
            {item.rows.map((line, n) => (
              <li key={n}>{line}</li>
            ))}
          </ul>
        </details>
      ))}
    </div>
  )
}
