/** Calendar commands operate only on the transaction's draft. All times are SAST minutes. */
import type {
  DateKey,
  DatedTiming,
  DayProtection,
  Entry,
  EntryFields,
  EntryHistory,
  FocusSession,
  Instant,
  Occurrence,
  Row,
  SeriesScope,
  WeeklyRule,
} from '@/types/planner'
import {
  completeOccurrence,
  dayNumber,
  expandEntry,
  focusElapsedMs,
  isLightDay,
  mondayWeekday,
  momentum,
  moveOccurrence,
  occurrenceSnapshot,
  occupiedMinutes,
  plannerDate,
  seriesEditScope,
  undoOccurrence,
} from '@/contract/calendar'
import { row, type Session } from '@/session/model'
import { localDateTimeIso } from '@/ui/format'

export type EntryInput = EntryFields & {
  timing: DatedTiming
  repeat?: WeeklyRule | null
  commit?: boolean
  scope?: SeriesScope
  approved?: boolean
}

type Destination = 'today' | 'tomorrow' | 'nextWeek'
export class ReviewRequired extends Error {}

function requireThat(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}
const local = (at: Instant) => localDateTimeIso(at)
const openOrDone = (o: Occurrence) => !o.deletedAt && (o.status === 'open' || o.status === 'completed')
const clock = (m: number) => [Math.floor(m / 60), m % 60].map((i) => String(i).padStart(2, '0')).join(':')
const touches = (o: Occurrence, date: DateKey) =>
  !!o.startDate && o.startDate <= date && !!o.endDate && date <= o.endDate

function revised<T extends Row>(s: Session, old: T): T {
  return { ...old, revision: old.revision + 1, lastOpId: s.opId, updatedAt: s.now }
}
function current(s: Session, ref: Occurrence): Occurrence {
  const found = s.data.occurrences.find((o) => o.id === ref.id)
  requireThat(
    found &&
      found.ownerId === s.ownerId &&
      !found.deletedAt &&
      ref.ownerId === s.ownerId &&
      found.revision === ref.revision &&
      found.entryId === ref.entryId,
    'This entry changed. Reopen it before editing.',
  )
  return found
}
function extract({ title, notes, action, kind, heavy, busy, pillar }: EntryFields): EntryFields {
  return { title: title.trim(), notes, action, kind, heavy, busy, pillar }
}
export function fields(s: Session, o: Occurrence): EntryFields {
  const base =
    o.override ?? s.data.entries.find((e) => e.id === o.entryId && e.ownerId === s.ownerId && !e.deletedAt)
  requireThat(base && o.ownerId === s.ownerId, 'Entry unavailable in this workspace.')
  return extract(base)
}
export function dayEntries(s: Session, date = s.date): Occurrence[] {
  const locked = new Set(s.data.reviews.flatMap((r) => r.approved?.summary.nextPriorityOccurrenceIds ?? []))
  const now = local(s.now).slice(11, 16)
  const start = (o: Occurrence) =>
    o.timing.kind === 'timed' ? (o.startDate === date ? o.timing.startMinute : 0) : 1440
  const rank = (o: Occurrence) => {
    if (o.status === 'completed') return 3
    if (start(o) < 1440 && (date > s.today || (date === s.today && clock(start(o)) >= now))) return 0
    return locked.has(o.id) ? 1 : 2
  }
  return s.data.occurrences
    .filter((o) => openOrDone(o) && touches(o, date))
    .sort((a, b) => rank(a) - rank(b) || start(a) - start(b) || a.createdAt.localeCompare(b.createdAt))
}
export function outstanding(s: Session): Occurrence[] {
  if (s.phase !== 'active') return []
  return s.data.occurrences
    .filter(
      (o) =>
        o.status === 'open' &&
        !o.deletedAt &&
        o.endDate &&
        o.endDate < s.today &&
        fields(s, o).kind === 'task',
    )
    .sort((a, b) => b.endDate!.localeCompare(a.endDate!))
}
export function momentumSummary(s: Session) {
  return momentum({
    ownerId: s.ownerId,
    asOf: s.now,
    commitments: s.data.commitments,
    occurrences: s.data.occurrences,
    protections: s.data.dayProtections,
    focus: s.data.focusSessions,
  })
}
/** Resolve closed days from dated commitments only. A midnight tick never adds a promise. */
export function onTick(s: Session, previous: DateKey) {
  dayNumber(previous)
  dayNumber(s.today)
  return momentumSummary(s)
}
export function activeProtection(s: Session, date = s.date): boolean {
  return (
    isLightDay(date) ||
    s.data.dayProtections.some((p) => p.date === date && p.reasons.length > 0 && !p.deletedAt)
  )
}
export function setProtection(s: Session, date: DateKey, reasons: DayProtection['reasons'], count: boolean) {
  dayNumber(date)
  requireThat(s.phase !== 'review' && date >= s.today, 'A closed day keeps its original protection.')
  requireThat(
    reasons.every((r) => ['recovery', 'leave', 'emergency', 'unavailable'].includes(r)),
    'Unknown protection.',
  )
  const index = s.data.dayProtections.findIndex((p) => p.date === date)
  const old = s.data.dayProtections[index]
  if (count && !old?.countForMomentumAt) {
    const worked =
      s.data.focusSessions.some((f) => local(f.startedAt).startsWith(date)) ||
      s.data.entryHistory.some((h) => h.kind === 'complete' && local(h.effectiveAt).startsWith(date))
    requireThat(!worked, 'Choose to count a protected day before starting work.')
  }
  const next: DayProtection = {
    ...(old ? revised(s, old) : row(s)),
    date,
    reasons: [...new Set(reasons)],
    countForMomentumAt: count ? (old?.countForMomentumAt ?? s.now) : null,
    note: old?.note ?? null,
    historicalLight: old?.historicalLight ?? null,
  }
  if (index < 0) s.data.dayProtections.push(next)
  else s.data.dayProtections[index] = next
}

export function draftTiming(date: DateKey, minute: number, duration: number): DatedTiming {
  requireThat(
    Number.isInteger(minute) &&
      minute >= 0 &&
      minute < 1440 &&
      Number.isSafeInteger(duration) &&
      duration > 0,
    'Choose a valid time and a positive duration in minutes.',
  )
  const endDay = Math.floor((minute + duration - 1) / 1440)
  return {
    kind: 'timed',
    startDate: date,
    startMinute: minute,
    endDate: plannerDate(dayNumber(date) + endDay),
    endMinute: minute + duration - endDay * 1440,
  }
}

function busy(s: Session, o: Occurrence) {
  return openOrDone(o) && fields(s, o).busy
}
/** Minute offsets relative to 1 January. End minute is exclusive, including all-day ranges. */
function range(t: DatedTiming): [number, number] {
  return [
    dayNumber(t.startDate) * 1440 + (t.kind === 'timed' ? t.startMinute : 0),
    dayNumber(t.endDate) * 1440 + (t.kind === 'timed' ? t.endMinute : 1440),
  ]
}
function overlaps(a: DatedTiming, b: Occurrence) {
  if (
    b.timing.kind === 'undated' ||
    !b.startDate ||
    !b.endDate ||
    b.endDate < a.startDate ||
    a.endDate < b.startDate
  )
    return false
  const [start, end] = range(a),
    [otherStart, otherEnd] = range(b.timing)
  return start < otherEnd && otherStart < end
}
function freeSlots(s: Session, date: DateKey): number[] {
  if (s.phase === 'review' || date < s.today || activeProtection(s, date)) return []
  const base = dayNumber(date) * 1440
  const slotsTaken = s.data.occurrences.flatMap((o) =>
    o.timing.kind !== 'undated' && touches(o, date) && busy(s, o) ? [range(o.timing)] : [],
  )
  const minute =
    date === s.today && s.phase === 'active'
      ? Math.ceil((Date.parse(s.now) - Date.parse(date + 'T00:00:00+02:00')) / 300000) * 5
      : 0
  const slots: number[] = []
  for (let m = Math.max(minute, 1020); m <= 1415;) {
    const start = base + m
    if (slotsTaken.some(([a, b]) => start < b && a < start + 25)) m += 5
    else {
      slots.push(m)
      m += 25
    }
  }
  return slots
}
export function suggestTime(s: Session, date = s.date) {
  return freeSlots(s, date)[0] ?? null
}
export function availableSlots(s: Session, date: DateKey) {
  return freeSlots(s, date).length
}

export function currentFocus(s: Session): FocusSession | undefined {
  return s.data.focusSessions.find((f) => !f.deletedAt && !f.endedAt)
}
export function elapsed(s: Session) {
  const f = currentFocus(s)
  return f ? focusElapsedMs(f, s.now) : 0
}
export function beginFocus(s: Session, ref: Occurrence, minutes: 25 | 50) {
  const o = current(s, ref)
  requireThat(
    s.phase === 'active' && touches(o, s.today) && o.status === 'open',
    'Choose an open entry for today.',
  )
  requireThat(!currentFocus(s), 'Another timer is active.')
  requireThat(minutes === 25 || minutes === 50, 'Choose a 25 or 50 minute block.')
  s.data.focusSessions.push({
    ...row(s),
    occurrenceId: o.id,
    startedAt: s.now,
    durationMinutes: minutes,
    state: 'running',
    endedAt: null,
    intervals: [{ start: s.now, end: null }],
  })
}
export function updateFocus(s: Session, choice: 'pause' | 'resume' | 'cancel' | 'finish') {
  const f = currentFocus(s)
  requireThat(f, 'The timer has already stopped.')
  const spent = focusElapsedMs(f, s.now)
  requireThat(
    choice === 'finish' || choice === 'cancel' || spent < f.durationMinutes * 60000,
    'Time is up. Confirm the outcome or cancel the timer.',
  )
  requireThat(choice !== 'pause' || f.state === 'running', 'Timer is already paused.')
  requireThat(choice !== 'resume' || f.state === 'paused', 'Timer is already running.')
  const intervals = f.intervals.map((i) => ({ ...i }))
  const last = intervals.at(-1)!
  if (last.end === null) {
    const previous = focusElapsedMs(f, last.start)
    last.end = new Date(Date.parse(last.start) + spent - previous).toISOString()
  }
  if (choice === 'resume') intervals.push({ start: s.now, end: null })
  const state = ({ pause: 'paused', resume: 'running', cancel: 'cancelled', finish: 'finished' } as const)[
    choice
  ]
  const next = {
    ...revised(s, f),
    intervals,
    state,
    endedAt: state === 'cancelled' || state === 'finished' ? s.now : null,
  }
  focusElapsedMs(next, s.now)
  s.data.focusSessions[s.data.focusSessions.indexOf(f)] = next
}
function assertFree(s: Session, o: Occurrence) {
  requireThat(o.id !== currentFocus(s)?.occurrenceId, 'Finish or cancel the active timer first.')
}
function record(
  s: Session,
  before: Occurrence | null,
  after: Occurrence,
  kind: EntryHistory['kind'],
  scope: SeriesScope = 'one',
  triage: EntryHistory['triage'] = null,
  reversed: EntryHistory | null = null,
) {
  if (before) {
    assertFree(s, before)
    const i = s.data.occurrences.indexOf(before)
    requireThat(i >= 0, 'This occurrence changed.')
    s.data.occurrences[i] = after
  } else s.data.occurrences.push(after)
  s.data.entryHistory.push({
    ...row(s),
    occurrenceId: after.id,
    entryId: after.entryId,
    occurrenceRevision: after.revision,
    kind,
    scope,
    triage,
    effectiveAt: s.now,
    reason: null,
    reversesHistoryId: reversed?.id ?? null,
    before: before && occurrenceSnapshot(before),
    after: occurrenceSnapshot(after),
  })
}
function promise(s: Session, o: Occurrence) {
  const date = o.startDate,
    { action } = fields(s, o)
  requireThat(action && date && date >= s.today && s.phase !== 'review', 'Commit an upcoming LAIS task only.')
  const previous = s.data.commitments.find((c) => c.occurrenceId === o.id && c.date === date)
  if (previous && !previous.voidedAt) return
  requireThat(
    !s.data.focusSessions.some((f) => f.occurrenceId === o.id && local(f.startedAt).startsWith(date)) &&
      !s.data.entryHistory.some(
        (h) => h.occurrenceId === o.id && h.kind === 'complete' && local(h.effectiveAt).startsWith(date),
      ),
    'Commit before the work begins.',
  )
  const basis = s.phase === 'active' && date === s.today ? ('sameDay' as const) : ('planned' as const)
  const next = {
    ...(previous ? revised(s, previous) : row(s)),
    date,
    action,
    occurrenceId: o.id,
    basis,
    committedAt: s.now,
    voidedAt: null,
    voidReason: null,
  }
  if (previous) s.data.commitments[s.data.commitments.indexOf(previous)] = next
  else s.data.commitments.push(next)
}

function editable(s: Session, old: Occurrence, scope: SeriesScope) {
  const anchor = current(s, old)
  const candidates = s.data.occurrences.filter((o) => o.entryId === anchor.entryId)
  const selected = seriesEditScope(anchor, scope, candidates)
  requireThat(selected.length, 'There are no open, unmodified occurrences in this range.')
  requireThat(
    selected.includes(anchor),
    'Edit a separate exception on its own, or start from an unchanged occurrence.',
  )
  return selected
}
function shifted(t: DatedTiming, by: number): DatedTiming {
  return {
    ...t,
    startDate: plannerDate(dayNumber(t.startDate) + by),
    endDate: plannerDate(dayNumber(t.endDate) + by),
  }
}
function review(s: Session, next: Occurrence, f: EntryFields, adjacent: Occurrence[]) {
  const t = next.timing
  requireThat(t.kind !== 'undated', 'Choose a date.')
  const warnings: string[] = []
  const repeated = adjacent.find((p) => p.entryId === next.entryId && p.startDate === next.startDate)
  requireThat(
    !repeated,
    'Another occurrence of this series is already scheduled on that date. Choose another slot.',
  )
  const clash = f.busy && adjacent.find((p) => overlaps(t, p) && busy(s, p))
  if (clash)
    warnings.push(
      `Overlaps “${fields(s, clash).title}” on ${next.startDate}. Choose another time or confirm the overlap.`,
    )
  if (f.pillar === 'lais' && next.startDate && next.endDate) {
    for (let i = dayNumber(next.startDate); i <= dayNumber(next.endDate); i++) {
      const day = plannerDate(i)
      if (!activeProtection(s, day)) continue
      const blocks = adjacent.filter(
        (o) => touches(o, day) && o.timing.kind === 'timed' && fields(s, o).pillar === 'lais',
      )
      const proposed = t.kind === 'timed' ? [t] : []
      const minutes = occupiedMinutes(day, [...blocks.map((o) => o.timing), ...proposed])
      const load = f.heavy || minutes >= 50 ? ' Heavy work is planned.' : ''
      warnings.push(
        `${day} is protected for family or recovery.${load} Shorten, move or explicitly keep this slot.${
          next.endDate > day ? ' This block also covers later days.' : ''
        }`,
      )
      next.protectedOverrideAt = s.now
      break
    }
  }
  return warnings
}
function validateFields(f: EntryFields) {
  requireThat(
    f.title.trim() && f.title.length <= 140 && typeof f.notes === 'string' && f.notes.length <= 1200,
    'Give the entry a title up to 140 characters and notes up to 1 200 characters.',
  )
  requireThat(
    ['lais', 'trading', 'family', 'fitness', 'dayJob', 'budget'].includes(f.pillar) &&
      ['task', 'appointment', 'milestone', 'routine', 'boundary'].includes(f.kind) &&
      (f.action === null ||
        (['audit', 'pitch', 'prototype', 'other'].includes(f.action) &&
          f.pillar === 'lais' &&
          f.kind === 'task')) &&
      typeof f.busy === 'boolean' &&
      typeof f.heavy === 'boolean',
    'Check the pillar, type and action.',
  )
}
export function saveEntry(s: Session, input: EntryInput, old?: Occurrence) {
  requireThat(s.phase !== 'review', '2027 is closed for new plans.')
  const f = extract(input)
  validateFields(f)
  const scope = input.scope ?? 'one'
  const entry: Entry = {
    ...row(s),
    ...f,
    timing: structuredClone(input.timing),
    repeat: structuredClone(input.repeat ?? null),
  }
  requireThat(
    !old || !entry.repeat,
    'A weekly pattern is set at creation. Edit an existing slot or series instead.',
  )
  const expanded = expandEntry(entry)
  const selection = old ? editable(s, old, scope) : []
  const other = s.data.occurrences.filter((o) => openOrDone(o) && !selection.includes(o))
  const pending: { before: Occurrence | null; after: Occurrence }[] = []
  if (!old) {
    for (const p of expanded)
      pending.push({
        before: null,
        after: {
          ...row(s),
          ...p,
          status: 'open',
          completedAt: null,
          mergedIntoId: null,
        },
      })
  } else {
    for (const before of selection) {
      const delta = dayNumber(before.startDate!) - dayNumber(old.startDate!)
      const timing = shifted(input.timing, delta)
      const plan = expandEntry({ ...entry, timing })[0]!
      const after: Occurrence = {
        ...revised(s, before),
        timing,
        startDate: plan.startDate,
        endDate: plan.endDate,
        override: f,
        exception: scope === 'one',
        protectedOverrideAt: null,
      }
      pending.push({ before, after })
    }
  }
  const warnings = new Set<string>()
  for (const { before, after } of pending) {
    const previous = before && fields(s, before)
    if (
      before &&
      previous &&
      JSON.stringify(before.timing) === JSON.stringify(after.timing) &&
      previous.busy === f.busy &&
      previous.pillar === f.pillar &&
      previous.heavy === f.heavy
    )
      after.protectedOverrideAt = before.protectedOverrideAt
    else for (const warning of review(s, after, f, other)) warnings.add(warning)
    other.push({ ...after, override: f })
  }
  if (warnings.size && !input.approved) throw new ReviewRequired([...warnings].join(' '))
  if (input.commit)
    requireThat(
      f.action && pending.some((p) => p.after.startDate! >= s.today),
      'Only current and future North Star actions can be committed.',
    )
  if (!old) s.data.entries.push(entry)
  for (const { before, after } of pending) {
    const changedTime = before && JSON.stringify(before.timing) !== JSON.stringify(after.timing)
    record(s, before, after, !before ? 'create' : changedTime ? 'move' : 'edit', scope)
    if (input.commit && after.startDate! >= s.today) promise(s, after)
  }
}

export function removeEntry(s: Session, old: Occurrence, scope: SeriesScope = 'one') {
  for (const before of editable(s, old, scope)) {
    const after: Occurrence = {
      ...revised(s, before),
      status: 'cancelled',
      completedAt: null,
      mergedIntoId: null,
      override: fields(s, before),
      exception: true,
    }
    record(s, before, after, 'cancel', scope)
  }
}
export function toggleEntry(s: Session, old: Occurrence) {
  const o = current(s, old)
  requireThat(
    s.phase === 'active' && o.startDate && o.startDate <= s.today && openOrDone(o),
    'Choose a current or past entry during 2027.',
  )
  if (o.status === 'completed') {
    const closed = s.data.entryHistory.find(
      (h) => h.occurrenceId === o.id && h.occurrenceRevision === o.revision,
    )
    const reopened: Occurrence = {
      ...revised(s, o),
      status: 'open',
      completedAt: null,
      mergedIntoId: null,
      override: closed?.before?.override ?? (o.exception ? o.override : null),
    }
    record(s, o, reopened, 'reopen')
  } else record(s, o, revised(s, completeOccurrence(o, fields(s, o), s.now)), 'complete')
}

/** A moved repeat keeps its original slot and all earlier dated promises. */
function previewMove(o: Occurrence, date: DateKey, minute: number | null = null) {
  return moveOccurrence(o, {
    occurrenceId: o.id,
    entryId: o.entryId,
    expectedRevision: o.revision,
    toDate: date,
    startMinute: minute,
  })
}
function neighbours(s: Session, o: Occurrence) {
  return s.data.occurrences.filter((p) => openOrDone(p) && p.id !== o.id)
}
function isFree(s: Session, o: Occurrence, others: Occurrence[]) {
  const t = o.timing
  return (
    t.kind !== 'undated' &&
    !others.some(
      (p) =>
        (p.entryId === o.entryId && p.startDate === o.startDate) ||
        (fields(s, o).busy && busy(s, p) && overlaps(t, p)),
    )
  )
}
export function triageDate(s: Session, old: Occurrence, choice: Destination): DateKey {
  const o = current(s, old)
  requireThat(
    s.phase === 'active' &&
      o.status === 'open' &&
      o.endDate &&
      o.endDate < s.today &&
      fields(s, o).kind === 'task',
    'Only unfinished work from an earlier day can be moved here.',
  )
  const n = dayNumber(s.today)
  if (choice !== 'nextWeek') {
    const date = plannerDate(n + Number(choice === 'tomorrow'))
    previewMove(o, date)
    return date
  }
  const others = neighbours(s, o)
  const start = n + 8 - mondayWeekday(s.today)
  for (let i = start; i < Math.min(365, start + 7); i++) {
    const day = plannerDate(i)
    const moved = previewMove(o, day)
    if (
      isFree(s, moved, others) &&
      Array.from({ length: dayNumber(moved.endDate!) - i + 1 }, (_, offset) => plannerDate(i + offset)).every(
        (d) => !activeProtection(s, d),
      )
    )
      return day
  }
  throw new Error('No eligible time next week within 2027. Choose another date or leave this open.')
}
export function triage(s: Session, old: Occurrence, choice: Destination | 'drop', approved = false) {
  const o = current(s, old)
  requireThat(
    s.phase === 'active' &&
      o.status === 'open' &&
      o.endDate &&
      o.endDate < s.today &&
      fields(s, o).kind === 'task',
    'Choose an unfinished task from an earlier day.',
  )
  const f = fields(s, o)
  if (choice === 'drop') {
    record(
      s,
      o,
      {
        ...revised(s, o),
        status: 'dropped',
        completedAt: null,
        mergedIntoId: null,
        exception: true,
        override: f,
      },
      'triage',
      'one',
      choice,
    )
    return
  }
  const date = triageDate(s, o, choice)
  const others = neighbours(s, o)
  let moved = previewMove(o, date)
  const notes: string[] = []
  const earliest =
    date === s.today ? Math.ceil((Date.parse(s.now) - Date.parse(date + 'T00:00:00+02:00')) / 300000) * 5 : 0
  const passed = moved.timing.kind === 'timed' && moved.timing.startMinute < earliest
  if (passed || !isFree(s, moved, others)) {
    const t = moved.timing
    if (t.kind !== 'timed' || others.some((p) => p.entryId === moved.entryId && p.startDate === date))
      throw new Error('The destination is already occupied. Choose another day or edit this entry.')
    const clash = others.find((p) => busy(s, p) && overlaps(t, p))
    for (let m = Math.max(earliest, t.startMinute + 5); m < 1440; m += 5) {
      const candidate = previewMove(o, date, m)
      if (isFree(s, candidate, others)) {
        moved = candidate
        break
      }
    }
    requireThat(
      isFree(s, moved, others) && moved.timing.kind === 'timed' && moved.timing.startMinute >= earliest,
      'No later opening. Edit the entry or choose another day.',
    )
    const reason = passed
      ? 'The original time has passed.'
      : (clash ? fields(s, clash).title : 'Another entry') + ' occupies this time.'
    notes.push(`${reason} Move to ${clock(moved.timing.startMinute)} instead?`)
  }
  notes.push(...review(s, moved, f, others))
  if (notes.length && !approved) throw new ReviewRequired(notes.join(' '))
  record(s, o, revised(s, moved), 'triage', 'one', choice)
}

export function undoCalendar(s: Session, opId: string) {
  const group = s.data.entryHistory.filter((h) => h.lastOpId === opId && h.ownerId === s.ownerId)
  requireThat(group.length && group.every((h) => h.kind !== 'undo'), 'This edit cannot be undone.')
  const replacements = group.map((h) => {
    const o = s.data.occurrences.find((p) => p.id === h.occurrenceId)
    requireThat(
      o && o.revision === h.occurrenceRevision && o.lastOpId === opId,
      'Undo unavailable. This entry has changed.',
    )
    assertFree(s, o)
    const restored: Occurrence = h.before
      ? undoOccurrence(o, h)
      : { ...o, status: 'cancelled', completedAt: null, mergedIntoId: null, override: fields(s, o) }
    return { o, restored, h }
  })
  for (const { o, restored, h } of replacements) record(s, o, revised(s, restored), 'undo', h.scope, null, h)
  for (const c of s.data.commitments)
    if (c.lastOpId === opId && !c.voidedAt) {
      Object.assign(c, revised(s, c), { voidedAt: s.now, voidReason: 'Undid the dated commitment.' })
    }
}

/** Synthetic fixtures enter through the same command and history paths as manual work. */
export function seedCalendar(s: Session) {
  if (!s.demo || s.data.entries.length) return
  const sample = { ...s }
  let serial = 0
  const at = (date: DateKey, time: string) => {
    sample.now = new Date(`${date}T${time}:00+02:00`).toISOString()
    sample.opId = `sample-entry-${++serial}`
    sample.date = date
    sample.today = date
    sample.phase = 'active'
  }
  const add = (
    day: DateKey,
    minute: number,
    title: string,
    pillar: EntryFields['pillar'],
    action: EntryFields['action'],
    duration = 25,
    notes = '',
    kind: EntryFields['kind'] = 'task',
    repeat?: WeeklyRule,
  ) => {
    saveEntry(sample, {
      title,
      pillar,
      kind,
      action,
      notes,
      busy: true,
      heavy: false,
      timing: draftTiming(day, minute, duration),
      repeat: repeat ?? null,
      commit: !!action,
      approved: true,
    })
    return sample.data.occurrences.at(-1)!
  }
  for (const d of ['01-12', '03-03', '04-01', '04-21', '04-22', '04-23', '04-26', '04-28', '04-30']) {
    const date = ('2027-' + d) as DateKey
    at(date, '08:30')
    const pitch = d === '04-22' || d === '04-28'
    const planned = add(
      date,
      1020,
      pitch ? 'Send two follow-ups' : 'Audit a booking flow',
      'lais',
      pitch ? 'pitch' : 'audit',
    )
    if (d === '04-30') {
      at('2027-05-03', '08:00')
      triage(sample, planned, 'drop')
    } else {
      at(date, '17:25')
      toggleEntry(sample, planned)
    }
  }
  at('2027-05-03', '08:30')
  const audit = add('2027-05-03', 1020, 'Audit the enquiry inbox', 'lais', 'audit')
  at('2027-05-03', '17:25')
  toggleEntry(sample, audit)
  at('2027-05-04', '08:00')
  add('2027-05-04', 990, 'Follow up on the salon demo', 'lais', 'pitch', 15)
  const day = '2027-05-05'
  at(day, '08:00')
  add(day, 1020, 'Audit a dental practice', 'lais', 'audit', 25, 'Map the gaps in its booking process.')
  at(day, '08:01')
  add(day, 1050, 'Send the HVAC pitch', 'lais', 'pitch', 25, 'Lead with the missed-call follow-up.')
  at(day, '08:02')
  add(day, 1080, 'Outline a Prototype Wedge', 'lais', 'prototype', 25, 'Sketch one workflow for a live demo.')
  at(day, '08:03')
  add(day, 1140, 'Family dinner', 'family', null, 60, 'Phones away.', 'appointment')
  at(day, '08:04')
  add(day, 1215, 'Review the trading journal', 'trading', null, 20, 'Compare entries with the rules.')
  at(day, '08:05')
  add(day, 1260, 'Stretch and recover', 'fitness', null, 15)
  at(day, '08:06')
  add('2027-05-06', 1080, 'Review outreach replies', 'lais', 'other')
  at(day, '08:07')
  add('2027-05-07', 1020, 'Audit a booking flow', 'lais', 'audit')
  at(day, '08:08')
  add('2027-05-08', 420, 'Trail run', 'fitness', null, 45, '', 'routine', {
    weekdays: [6],
    until: '2027-06-26',
  })
  at(day, '08:09')
  add('2027-05-09', 720, 'Family lunch', 'family', null, 90, '', 'appointment')
  at(day, '08:10')
  add('2027-05-10', 510, 'Team catch-up', 'dayJob', null, 30, '', 'routine', {
    weekdays: [1],
    until: '2027-05-31',
  })
  at(day, '08:11')
  add('2027-05-11', 1020, 'Audit an enquiry form', 'lais', 'audit')
  at(day, '08:12')
  add('2027-05-13', 1020, 'Prepare a prototype demo', 'lais', 'prototype')
}

/** Recheck references and mirror the unique occurrence, history and dated-commitment indexes. */
export function validateCalendar(s: Session) {
  const d = s.data
  const entries = new Map(d.entries.map((e) => [e.id, e]))
  const occurrences = new Map(d.occurrences.map((o) => [o.id, o]))
  const history = new Map(d.entryHistory.map((h) => [h.id, h]))
  const unique = new Set<string>()
  function reserve(key: string) {
    requireThat(!unique.has(key), 'Duplicate scheduled slot, transition or commitment.')
    unique.add(key)
  }
  for (const rows of [
    d.entries,
    d.occurrences,
    d.entryHistory,
    d.commitments,
    d.dayProtections,
    d.focusSessions,
    d.reviews,
    d.plannerPrompts,
  ]) {
    for (const r of rows) {
      requireThat(
        r.ownerId === s.ownerId && !r.deletedAt && r.id && Number.isSafeInteger(r.revision) && r.revision > 0,
        'Invalid version or owner in the calendar.',
      )
      reserve('row:' + r.id)
    }
  }
  for (const e of d.entries) {
    validateFields(e)
    expandEntry(e)
  }
  for (const h of d.entryHistory) {
    const o = occurrences.get(h.occurrenceId)
    requireThat(
      o &&
        h.entryId === o.entryId &&
        h.occurrenceRevision <= o.revision &&
        h.occurrenceRevision >= 1 &&
        h.after.entryId === o.entryId &&
        h.after.originalDate === o.originalDate,
      'Missing entry history link.',
    )
    reserve('history:' + o.id + ':' + h.occurrenceRevision)
    if (h.reversesHistoryId)
      requireThat(
        history.get(h.reversesHistoryId)?.occurrenceId === o.id,
        'This undo points to a different occurrence.',
      )
    if (h.occurrenceRevision === o.revision)
      requireThat(
        JSON.stringify(occurrenceSnapshot(o)) === JSON.stringify(h.after) && o.lastOpId === h.lastOpId,
        'The entry and its history disagree.',
      )
  }
  for (const o of d.occurrences) {
    requireThat(
      entries.has(o.entryId) && unique.has('history:' + o.id + ':' + o.revision),
      'Missing entry or transition.',
    )
    if (o.originalDate) dayNumber(o.originalDate)
    reserve('slot:' + o.entryId + ':' + String(o.originalDate))
    const projected = occurrenceSnapshot(o)
    requireThat(
      o.startDate === projected.startDate && o.endDate === projected.endDate,
      'Inconsistent scheduled range.',
    )
    if (o.status === 'completed')
      requireThat(
        o.completedAt && o.completedAt <= s.now && o.override,
        'Future or incomplete completion record.',
      )
    if (o.override) validateFields(o.override)
  }
  for (const p of d.dayProtections) {
    dayNumber(p.date)
    reserve('day:' + p.date)
  }
  for (const c of d.commitments) {
    dayNumber(c.date)
    reserve('commit:' + c.occurrenceId + ':' + c.date)
    const made = local(c.committedAt).slice(0, 10)
    requireThat(
      occurrences.has(c.occurrenceId) &&
        (c.basis === 'planned' ? made < c.date : made === c.date) &&
        Boolean(c.voidedAt) === Boolean(c.voidReason),
      'Invalid commitment or missing occurrence.',
    )
  }
  for (const review of d.reviews) {
    const a = dayNumber(review.startDate),
      b = dayNumber(review.endDate)
    reserve('review:' + review.period + ':' + review.startDate)
    if (review.period === 'week') {
      requireThat(
        (!a || mondayWeekday(review.startDate) === 1) &&
          b === Math.min(364, a + 7 - mondayWeekday(review.startDate)),
        'A weekly review must cover a Monday-first week.',
      )
    } else {
      requireThat(
        review.period === 'month' &&
          review.startDate.endsWith('-01') &&
          review.endDate.slice(0, 7) === review.startDate.slice(0, 7) &&
          (b === 364 || plannerDate(b + 1).endsWith('-01')),
        'A monthly review must cover one calendar month.',
      )
    }
    for (const summary of [review.draft, review.approved?.summary]) {
      if (!summary) continue
      const ids = summary.nextPriorityOccurrenceIds ?? []
      requireThat(
        ids.length <= 3 && new Set(ids).size === ids.length && ids.every((id) => occurrences.has(id)),
        'Select up to three distinct priority actions in this workspace.',
      )
    }
    if (review.approved) {
      const notes = review.approved.summary.pillarNotes
      requireThat(
        notes &&
          [notes.lais, notes.trading, notes.family, notes.fitness, notes.dayJob, notes.budget].every(
            (n) => typeof n === 'string' && n.length <= 300,
          ),
        'Each pillar needs a review field.',
      )
    }
  }
  for (const prompt of d.plannerPrompts) {
    dayNumber(prompt.periodStart)
    reserve('prompt:' + prompt.kind + ':' + prompt.periodStart)
  }
  for (const f of d.focusSessions) {
    const o = occurrences.get(f.occurrenceId)
    requireThat(o && (f.endedAt || o.status === 'open'), 'Missing or closed focus task.')
    if (!f.endedAt) reserve('live-focus')
    focusElapsedMs(f, s.now)
  }
  momentumSummary(s)
}
