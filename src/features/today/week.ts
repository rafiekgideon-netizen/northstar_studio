import { dayNumber, mondayWeekday, plannerDate } from '@/contract/calendar'
import type { DateKey } from '@/types/planner'

export const MIN_DAY_INDEX = 0
export const MAX_DAY_INDEX = 364

/**
 * Returns the valid 2027 days in the Monday–Sunday week containing `day`.
 * Opening/closing partial weeks (e.g., Fri–Sun of 2027-01-01) never step outside [0..364].
 */
export function weekDays2027(day: DateKey): DateKey[] {
  const start = dayNumber(day) - mondayWeekday(day) + 1
  const out: DateKey[] = []
  for (let i = 0; i < 7; i++) {
    const idx = start + i
    if (idx >= MIN_DAY_INDEX && idx <= MAX_DAY_INDEX) {
      out.push(plannerDate(idx))
    }
  }
  return out
}

/**
 * Clamps a relative day jump (such as -7 / +7 weeks) into valid 2027 bounds.
 */
export function clampStepDate2027(index: number, delta: number): DateKey {
  return plannerDate(Math.min(MAX_DAY_INDEX, Math.max(MIN_DAY_INDEX, index + delta)))
}

/**
 * Returns the previous calendar day within 2027, or `null` when `today` is 2027-01-01.
 */
export function previousDay2027(today: DateKey): DateKey | null {
  const idx = dayNumber(today)
  return idx > MIN_DAY_INDEX ? plannerDate(idx - 1) : null
}
