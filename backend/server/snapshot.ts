import { expenseCandidates } from '../../src/contract/budget'
import { emptyBudget, type Ledger } from '../../src/features/budget/model'
import type { Session } from '../../src/session/model'
import { canonical, check } from './core'

type Fact = Ledger[keyof Ledger]
const entryKey = (table: string, id: string) => JSON.stringify([table, id])

function ledger(s: Session) {
  const index = new Map<string, Fact>()
  const tables = { ...emptyBudget(), extras: [] }
  for (const name of Object.keys(tables) as (keyof Ledger)[]) {
    const rows = name === 'extras' ? s.finance.extras : s.data[name]
    for (const row of rows) index.set(entryKey(name, row.id), row)
  }
  return index
}

// A restore can retain the target's creation timestamp and stamp the review time.
// No other part of the fact, including owner, revision, source operation,
// effective date, deletion marker or amount, may differ from the recorded image.
function image(row: Fact | null) {
  return row && canonical({ ...row, createdAt: null, updatedAt: null })
}

// A first-link snapshot imports a complete pre-existing planner. For an already
// populated workspace, reconstruct its candidate ledger from only the newly
// appended evidence. Several offline commands may update the same fact.
export function validateRestoreLedger(previous: Session, next: Session) {
  const current = ledger(previous)
  const final = ledger(next)
  const touched = new Set<string>()
  for (const edit of next.finance.history.slice(previous.finance.history.length)) {
    const { table, id, before, after, opId, at } = edit
    const key = entryKey(table, id)
    const prior = current.get(key) ?? null
    check(
      image(prior) === image(before) &&
        after.id === id &&
        after.ownerId === next.ownerId &&
        after.revision === (prior?.revision ?? 0) + 1 &&
        after.lastOpId === opId &&
        after.updatedAt === at &&
        after.createdAt === (before?.createdAt ?? at),
      422,
      'history',
    )
    current.set(key, after)
    touched.add(key)
  }
  check(current.size === final.size, 422, 'history')
  for (const [key, row] of final) {
    const expected = current.get(key)
    check(
      expected &&
        (touched.has(key) ? image(expected) === image(row) : canonical(expected) === canonical(row)),
      422,
      'history',
    )
  }

  const labels = { ...previous.finance.labels }
  const sources = new Set<string>()
  for (const change of next.finance.labelHistory) {
    const key = entryKey(change.opId, change.source)
    check(!sources.has(key), 422, 'history')
    sources.add(key)
  }
  for (const change of next.finance.labelHistory.slice(previous.finance.labelHistory.length)) {
    check(labels[change.source] === change.before, 422, 'history')
    labels[change.source] = change.after
  }
  check(canonical(labels) === canonical(next.finance.labels), 422, 'history')

  // A new import identity may describe a purchase already on the account.
  // Keep it local for review instead of silently charging it twice.
  const existing = new Set(previous.data.expenses.map((r) => r.id))
  for (const purchase of next.data.expenses) {
    if (!purchase.deletedAt && !existing.has(purchase.id))
      check(!expenseCandidates(purchase, previous.data.expenses).length, 409, 'duplicate')
  }
}
