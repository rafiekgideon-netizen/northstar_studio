import type { DateKey } from '@/types/planner'
import type { Session } from '@/session/model'
import { dayNumber } from '@/contract/calendar'
import { fields, saveEntry } from '@/features/today/calendar'

// Sample calendar only. No private names or private calendar file ships in the web shell.
export function seedMilestones(s: Session) {
  if (!s.demo || s.data.entries.some((e) => e.kind === 'milestone')) return
  addMilestones(s, [
    { date: '2027-07-30', title: 'Family birthday' },
    { date: '2027-03-05', title: 'Birthday lunch' },
    { date: '2027-11-17', title: 'Family anniversary' },
  ])
}
type Milestone = { date: DateKey; title: string }
export function parseMilestones(input: string): Milestone[] {
  const lines = input
    .trim()
    .split(/\r?\n/)
    .filter((l) => l.trim())
  if (!lines.length || lines.length > 50) throw new Error('Paste 1 to 50 dates, one per line.')
  return lines.map((line, i) => {
    const [, stamp, raw] = line.trim().match(/^(\d{4}-\d\d-\d\d)\s+(.+)$/) ?? []
    const date = stamp as DateKey
    try {
      dayNumber(date)
    } catch {
      throw new Error(`Line ${i + 1} needs a valid 2027 date followed by a title.`)
    }
    const title = raw.trim()
    if (!title || title.length > 140)
      throw new Error(`Check the title on line ${i + 1}. Use up to 140 characters.`)
    return { date, title }
  })
}
export function addMilestones(s: Session, items: Milestone[]) {
  const seen = new Set<string>()
  const key = (d: DateKey, t: string) => d + ' ' + t.trim().toLowerCase().replace(/\s+/g, ' ')
  for (const o of s.data.occurrences) {
    if (o.deletedAt || !o.startDate || !['open', 'completed'].includes(o.status)) continue
    const f = fields(s, o)
    if (f.kind === 'milestone') seen.add(key(o.startDate, f.title))
  }
  for (const { date, title } of items) {
    if (seen.has(key(date, title)))
      throw new Error(`Check the duplicate milestone on ${date}. No changes saved.`)
    seen.add(key(date, title))
  }
  for (const { date, title } of items)
    saveEntry(s, {
      title,
      kind: 'milestone',
      pillar: 'family',
      notes: '',
      busy: false,
      action: null,
      heavy: false,
      timing: { kind: 'allDay', startDate: date, endDate: date },
    })
}
