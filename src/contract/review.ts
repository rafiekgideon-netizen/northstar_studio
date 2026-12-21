import type {
  ApprovedCommand,
  DateKey,
  Entry,
  ProposalEnvelope,
  ReviewDraft,
  ProposedChange,
} from '../types/planner.js'
import { dayNumber, expandEntry } from './calendar.js'

function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}
const integer = (n: number) => Number.isSafeInteger(n) && n >= 0
const text = (s: string, max: number) =>
  !!s.trim() && s.length <= max && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(s)

function validateChange(change: ProposedChange): void {
  ensure(text(change.reason, 500), 'Missing or oversized reason')
  const a = change.action
  switch (a.kind) {
    case 'expense':
      ensure(a.merchant === null || text(a.merchant, 160), 'Invalid merchant')
      dayNumber(a.date)
      ensure(integer(a.amountCents) && a.amountCents > 0, 'Invalid expense')
      break
    case 'move':
      dayNumber(a.toDate)
      ensure(a.startMinute === null || (integer(a.startMinute) && a.startMinute < 1440), 'Invalid minute')
      break
    case 'entry': {
      ensure(text(a.title, 240), 'Invalid title')
      const now = '2027-01-01T00:00:00.000Z'
      const draft: Entry = {
        id: 'preview',
        ownerId: 'preview',
        lastOpId: 'preview',
        revision: 1,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
        notes: '',
        kind: 'task',
        title: a.title,
        pillar: a.pillar,
        heavy: false,
        busy: true,
        timing: a.timing,
        action: a.action,
        repeat: a.repeat,
      }
      expandEntry(draft)
      break
    }
    case 'result':
      dayNumber(a.date)
      ensure(integer(a.rateCents) && a.rateCents > 0, 'Invalid rate')
      break
    case 'month': {
      ensure(text(a.theme, 240) && text(a.priority, 500) && a.checkpoints.length <= 6, 'Invalid plan')
      const seen = new Set<number>()
      const ids = new Set<string>()
      for (const c of a.checkpoints) {
        const week = Math.floor((dayNumber(c.date) + 4) / 7)
        ensure(
          c.date.slice(0, 7) === a.month && !seen.has(week) && !ids.has(c.id) && text(c.label, 240),
          'Duplicate or invalid checkpoint',
        )
        seen.add(week)
        ids.add(c.id)
        ensure(c.plannedAudits === null || integer(c.plannedAudits), 'Invalid quota')
        ensure(
          c.expected === null || (integer(c.expected.mrrCents) && integer(c.expected.clients)),
          'Invalid targets',
        )
      }
      break
    }
    case 'review':
      dayNumber(a.startDate)
      ensure(text(a.summary, 4000), 'Invalid review')
      break
    case 'transferPlan':
      ensure(
        a.fromCategoryId !== a.toCategoryId && integer(a.amountCents) && a.amountCents > 0,
        'Invalid reallocation',
      )
      break
  }
}

/** Inject the exact proposal-v1 schema validator. All three input sources use this path. */
export function parseProposal(
  raw: string,
  matches: (data: unknown) => data is ProposalEnvelope,
): ProposalEnvelope {
  ensure(new TextEncoder().encode(raw).length <= 65536, 'Proposal exceeds 64 KiB')
  const data: unknown = JSON.parse(raw)
  ensure(matches(data), 'Invalid proposal shape')
  const seen = new Set<string>()
  for (const change of data.changes) {
    ensure(!seen.has(change.key), 'Duplicate key')
    ensure(
      new Set(change.dependsOn).size === change.dependsOn.length &&
        change.dependsOn.every((id) => seen.has(id)),
      'Dependencies must be earlier independent keys',
    )
    validateChange(change)
    seen.add(change.key)
  }
  return data
}

/** Pure review gate. The database transaction separately verifies scope, versions and collisions. */
export function approvedSubset(
  draft: ReviewDraft,
  approval: ApprovedCommand,
  digest: string,
  asOf: DateKey,
): ProposedChange[] {
  dayNumber(asOf)
  ensure(draft.ownerId === approval.ownerId, 'Foreign review')
  ensure(approval.reviewedDigest === digest, 'Changed since review')
  const keys = new Set(approval.selectedKeys)
  const changes = draft.proposal.changes.filter((c) => keys.has(c.key))
  ensure(
    changes.length === keys.size && keys.size === approval.selectedKeys.length,
    'Missing or duplicate selection',
  )
  for (const c of changes) {
    validateChange(c)
    ensure(
      !draft.unresolved.includes(c.key) && c.dependsOn.every((id) => keys.has(id)),
      'Unresolved dependency',
    )
    ensure(draft.readSet.filter((r) => r.key === c.key).length === 1, 'Missing or duplicate read set')
    if (c.action.kind === 'expense') ensure(c.action.date <= asOf, 'Expense has not occurred')
    if (c.action.kind === 'result') {
      const checks = approval.approvalChecks.filter((x) => x.key === c.key)
      const proof = checks[0]
      ensure(checks.length === 1 && proof?.confirmed, 'Explicit signature and first payment required')
      dayNumber(proof.signedOn)
      dayNumber(proof.paidOn)
      ensure(
        proof.signedOn <= c.action.date && proof.paidOn <= c.action.date && c.action.date <= asOf,
        'Unrecognised revenue',
      )
    }
  }
  return changes
}
