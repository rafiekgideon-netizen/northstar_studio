import { dayNumber } from '@/contract/calendar'
import type { DateKey } from '@/types/planner'

/** The registry includes temporarily hidden sections. Its order is the day-one layout. */
export const sectionNames = {
  score: 'MRR and clients',
  funds: 'Weekly funds',
  quick: 'Quick actions',
  actions: 'North Star actions',
  commitments: 'Other commitments',
  outstanding: 'Outstanding work',
  focus: 'Focus timer',
  week: 'Week strip',
  household: 'Household',
  brief: 'Daily brief',
  vision: 'Vision preview',
  review: 'Review',
  momentum: 'Momentum',
} as const

export type SectionId = keyof typeof sectionNames
export type DayLayouts = Partial<Record<DateKey, SectionId[]>>
export const defaultOrder = Object.freeze(Object.keys(sectionNames) as SectionId[])
type LayoutWorkspace = { ownerId: string; layouts: DayLayouts }

const known = (key: string): key is SectionId => Object.hasOwn(sectionNames, key)
const equal = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => b[i] === id)

function unique(ids: readonly string[]) {
  if (ids.length !== new Set(ids).size) throw new Error('A section cannot appear twice.')
}

/** Read a prior registry version. Retain custom positions and append new sections in registry order. */
export function normaliseOrder(saved: readonly string[] = []): SectionId[] {
  const current = saved.filter(known)
  unique(current)
  return [...current, ...defaultOrder.filter((id) => !current.includes(id))]
}

/** The write boundary only accepts complete, duplicate-free orders. */
export function assertLayoutOrder(order: readonly string[]): asserts order is SectionId[] {
  if (!Array.isArray(order) || !equal(order, normaliseOrder(order))) {
    throw new Error('This layout has missing or unknown sections.')
  }
}

export function visibleOrder(
  saved: readonly string[] | undefined,
  visible: readonly SectionId[],
): SectionId[] {
  unique(visible)
  return normaliseOrder(saved).filter((id) => visible.includes(id))
}

type Step = { readonly order: SectionId[]; readonly selected: SectionId }

export interface PendingLayout extends Step {
  readonly ownerId: string
  readonly date: DateKey
  readonly initial: SectionId[]
  readonly wasCustom: boolean
  readonly visible: SectionId[]
  readonly history: readonly Step[]
}

export function beginLayout(s: LayoutWorkspace, date: DateKey, visible: readonly SectionId[]): PendingLayout {
  dayNumber(date)
  const saved = s.layouts[date]
  const order = normaliseOrder(saved)
  const active = visibleOrder(order, visible)
  const selected = active[0]
  if (!selected) throw new Error('There are no sections to arrange.')
  return {
    ownerId: s.ownerId,
    date,
    initial: [...order],
    order,
    wasCustom: saved !== undefined,
    visible: active,
    selected,
    history: [],
  }
}

export const hasLayoutChanges = (edit: PendingLayout) => !equal(edit.initial, edit.order)

function step(edit: PendingLayout, order: SectionId[], selected: SectionId): PendingLayout {
  if (equal(edit.order, order)) return { ...edit, selected }
  const history = [...edit.history, { order: edit.order, selected }]
  return { ...edit, order, selected, history }
}

/** Move between visible slots only. A temporarily dormant section keeps its canonical index. */
export function moveSection(edit: PendingLayout, id: SectionId, toIndex: number): PendingLayout {
  const ids = visibleOrder(edit.order, edit.visible)
  const from = ids.indexOf(id)
  if (from === -1 || !Number.isInteger(toIndex) || toIndex < 0 || toIndex >= ids.length) {
    throw new RangeError('Choose an available position.')
  }
  ids.splice(from, 1)
  ids.splice(toIndex, 0, id)
  let index = 0
  const order = edit.order.map((key) => (edit.visible.includes(key) ? ids[index++]! : key))
  return step(edit, order, id)
}

export function undoMove(edit: PendingLayout): PendingLayout {
  const previous = edit.history.at(-1)
  if (!previous) return edit
  return { ...edit, ...previous, history: edit.history.slice(0, -1) }
}

export function resetLayout(edit: PendingLayout): PendingLayout {
  return step(edit, [...defaultOrder], edit.selected)
}

/**
 * Commit into the repository's draft. The captured date is the sole write target,
 * even after midnight. The undo compares that date only and preserves other edits.
 */
export function applyLayout(s: LayoutWorkspace, edit: PendingLayout, undo = false): void {
  dayNumber(edit.date)
  if (s.ownerId !== edit.ownerId) throw new Error('The workspace has changed.')
  assertLayoutOrder(edit.order)
  assertLayoutOrder(edit.initial)
  const current = normaliseOrder(s.layouts[edit.date])
  if (!equal(current, undo ? edit.order : edit.initial)) {
    throw new Error('This layout has changed. Reopen the editor to see its current order.')
  }
  const order = undo ? edit.initial : edit.order
  if (undo ? !edit.wasCustom : equal(order, defaultOrder)) delete s.layouts[edit.date]
  else s.layouts[edit.date] = [...order]
}
