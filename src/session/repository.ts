import { emptyBudget, emptyFinance } from '@/features/budget/model'
import { seedBudget } from '@/features/budget/seed'
import { validateBudget } from '@/features/budget/commands'
import { emptyImports } from '@/features/budget/statements/imports'
import { validateImports } from '@/features/budget/statements/ledger'
import { seedMilestones } from '@/features/plan/milestones'
import {
  validateBoardItem,
  validateBoardMedia,
  validateBoardPhotoLink,
  validateBoardResize,
} from '@/contract/board'
import { dayNumber, plannerDate, plannerPhase } from '@/contract/calendar'
import { replayGoal } from '@/contract/goal'
import { seedCalendar, validateCalendar } from '@/features/today/calendar'
import { seedGoal, validateGoal } from '@/features/goal/events'
import { validateTargets } from '@/features/goal/targets'
import { assertLayoutOrder } from '@/features/today/layout'
import type { BoardBlob, BoardThumbnail, DateKey, Instant, Row } from '@/types/planner'
import { identity, type Session, type Records } from './model'
import { localDate } from '@/ui/format'

export const demoStart = '2027-05-05T14:55:00.000Z'
export function dayAt(now: Instant): DateKey {
  const d = localDate(now)
  if (d < '2027-01-01') return '2027-01-01'
  if (d > '2027-12-31') return '2027-12-31'
  return d as DateKey
}
function freeze<T>(thing: T): T {
  if (thing && typeof thing === 'object' && !Object.isFrozen(thing)) {
    Object.freeze(thing)
    for (const x of Object.values(thing)) freeze(x)
  }
  return thing
}
export function createSession(at: Instant, demo = false, owner = 'local'): Session {
  const now = demo ? demoStart : at
  const today = dayAt(now)
  const s: Session = {
    ownerId: demo ? 'sample' : owner,
    opId: 'initial',
    demo,
    revision: 0,
    now,
    today,
    date: today,
    phase: plannerPhase(now),
    capacity: null,
    layouts: {},
    finance: emptyFinance(),
    imports: emptyImports(),
    reviewPlans: {},
    data: {
      ...emptyBudget(),
      approvals: [],
      boardMedia: [],
      boardItems: [],
      entries: [],
      occurrences: [],
      entryHistory: [],
      commitments: [],
      dayProtections: [],
      focusSessions: [],
      reviews: [],
      plannerPrompts: [],
      clients: [],
      agreements: [],
      goalResults: [],
      monthlyTargets: [],
      targetRevisions: [],
    },
  }
  seedCalendar(s)
  seedGoal(s)
  seedBudget(s)
  if (demo) seedMilestones(s)
  return s
}

export type Change = (draft: Session) => void
export type Feedback = 'paid' | 'check' | 'neutral'
export type CommitOptions = {
  opId?: string
  expectedRevision?: number
  kind?: Feedback
  undo?: Change
  throwOnError?: boolean
  signal?: AbortSignal
  media?: { full: BoardBlob; thumbnail: BoardThumbnail }
}
export type Prepared = {
  opId: string
  ownerId: string
  expectedRevision: number
  kind: Feedback
  next: Session
  digest: string
}
export type Receipt = {
  opId: string
  status: 'committed' | 'duplicate'
  feedback: Feedback
  oldCents: number
  newCents: number
}
export interface Repository {
  getSnapshot: () => Session
  subscribe: (listener: () => void) => () => void
  prepare(change: Change, options?: CommitOptions): Prepared
  apply(command: Prepared): Receipt
  selectDate(date: DateKey): void
  tick(instant: Instant): void
}
function requireThat(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason)
}
function validateRows(s: Session, before?: Session) {
  for (const table of Object.keys(s.data) as (keyof Records)[]) {
    const seen = new Set<string>()
    const prior = new Map<string, Row>((before?.data[table] ?? []).map((r) => [r.id, r] as const))
    for (const r of s.data[table]) {
      requireThat(
        /^[\w:-]{1,256}$/.test(r.id) && !seen.has(r.id),
        'Duplicate or missing identity in ' + table,
      )
      requireThat(r.ownerId === s.ownerId, 'Wrong owner')
      requireThat(Number.isSafeInteger(r.revision) && r.revision >= 1, 'Invalid revision')
      const old = prior.get(r.id)
      if (old && JSON.stringify(old) !== JSON.stringify(r)) {
        requireThat(
          old.createdAt === r.createdAt && old.revision + 1 === r.revision && r.lastOpId === s.opId,
          'Stale ' + table + ' revision',
        )
        requireThat(
          !['goalResults', 'entryHistory', 'targetRevisions', 'approvals'].includes(table),
          'History is append-only',
        )
      } else if (before && !old)
        requireThat(r.revision === 1 && r.lastOpId === s.opId, 'Invalid new ' + table + ' record')
      seen.add(r.id)
    }
    for (const id of prior.keys()) requireThat(seen.has(id), 'Cannot erase ' + table + ' history')
  }
}
export function validate(s: Session, before?: Session) {
  dayNumber(s.date)
  dayNumber(s.today)
  validateRows(s, before)
  for (const [key, order] of Object.entries(s.layouts)) {
    dayNumber(key as DateKey)
    assertLayoutOrder(order ?? [])
  }
  validateCalendar(s)
  validateGoal(s)
  validateTargets(s)
  validateBudget(s, before)
  validateImports(s)
  const media = new Map(s.data.boardMedia.map((record) => [record.id, record]))
  for (const record of media.values()) validateBoardMedia(record)
  for (const item of s.data.boardItems) {
    validateBoardItem(item)
    const old = before?.data.boardItems.find((r) => r.id === item.id)
    if (old) validateBoardResize(old, item)
    if (item.kind === 'photo') {
      const image = media.get(item.mediaId)
      requireThat(image, 'Missing board photo')
      validateBoardPhotoLink(item, image)
    }
  }
}
// The exact serialised command is the comparison key. No lossy hash or trust in a caller-supplied digest.
function digest(c: Omit<Prepared, 'digest'>) {
  return JSON.stringify([c.ownerId, c.opId, c.expectedRevision, c.kind, c.next])
}
// Retain only the write set per operation, even after months of work. Full draft
// equality is checked during apply. Playback never reapplies previous row values.
function recordKey(c: Prepared) {
  const { next, opId, ownerId, kind, expectedRevision } = c
  const writes = Object.entries(next.data).flatMap(([table, rows]) =>
    (rows as Row[]).filter((r) => r.lastOpId === opId).map((r) => [table, r]),
  )
  return JSON.stringify([
    ownerId,
    opId,
    kind,
    expectedRevision,
    next.date,
    next.layouts,
    next.capacity,
    next.finance.labels,
    next.finance.history.filter((item) => item.opId === opId),
    next.imports.choices,
    next.imports.receipts.filter((r) => r.id === opId || r.reversedAt === next.now),
    next.reviewPlans,
    writes,
  ])
}
const actual = (s: Session) => replayGoal(s.data.goalResults, s.ownerId, s.today).mrrCents
export class MemoryRepository implements Repository {
  private current: Session
  private listeners = new Set<() => void>()
  private receipts = new Map<string, string>()
  private busy = false
  constructor(start: Session) {
    validate(start)
    this.current = freeze(structuredClone(start))
  }
  getSnapshot = () => this.current
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  protected replace(snapshot: Session) {
    this.current = freeze(snapshot)
    for (const listener of this.listeners) listener()
  }
  selectDate = (date: DateKey) => {
    plannerDate(dayNumber(date))
    if (this.current.date !== date) this.replace({ ...this.current, date })
  }
  tick = (now: Instant) => {
    const old = this.current,
      today = dayAt(now)
    const phase = plannerPhase(now)
    if (now === old.now) return
    this.replace({ ...old, now, today, phase, date: old.date === old.today ? today : old.date })
  }
  prepare(change: Change, options: CommitOptions = {}): Prepared {
    requireThat(!this.busy, 'A change is already being prepared')
    const next = structuredClone(this.current)
    const opId = options.opId ?? identity()
    next.opId = opId
    next.revision++
    this.busy = true
    try {
      change(next)
    } finally {
      this.busy = false
    }
    const c = {
      opId,
      next,
      ownerId: this.current.ownerId,
      kind: options.kind ?? 'neutral',
      expectedRevision: options.expectedRevision ?? this.current.revision,
    }
    return { ...c, digest: digest(c) }
  }
  apply(c: Prepared): Receipt {
    const prev = this.current,
      n = c.next
    requireThat(
      !this.busy && c.ownerId === prev.ownerId && n.ownerId === prev.ownerId,
      'Wrong owner or nested change',
    )
    requireThat(
      c.opId === n.opId && /^[\w:-]{1,256}$/.test(c.opId) && c.opId !== 'initial',
      'Invalid operation',
    )
    requireThat(c.digest === digest(c), 'Invalid command digest')
    const prior = this.receipts.get(c.opId)
    const oldCents = actual(prev)
    if (prior !== undefined) {
      requireThat(prior === recordKey(c), 'Operation already used for different inputs')
      return { opId: c.opId, status: 'duplicate', feedback: 'neutral', oldCents, newCents: oldCents }
    }
    requireThat(
      c.expectedRevision === prev.revision && n.revision === prev.revision + 1,
      'Stale revision. Reopen and check the latest values.',
    )
    requireThat(n.date === prev.date, 'The selected day changed. Reopen the form.')
    requireThat(
      n.today === prev.today && n.phase === prev.phase && n.demo === prev.demo && n.now === prev.now,
      'Date changed. Please review.',
    )
    validate(n, prev)
    const newCents = actual(n)
    const paid =
      c.kind === 'paid' &&
      newCents > oldCents &&
      n.data.goalResults.some(
        (r) =>
          r.lastOpId === c.opId &&
          (r.kind === 'activate' || r.kind === 'reactivate' || (r.kind === 'rateChange' && r.increasePaidOn)),
      )
    const feedback = paid ? 'paid' : c.kind === 'check' ? 'check' : 'neutral'
    this.receipts.set(c.opId, recordKey(c))
    this.replace(structuredClone(n))
    return { opId: c.opId, status: 'committed', feedback, oldCents, newCents }
  }
}
