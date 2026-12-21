import type { DateKey } from '@/types/planner'

export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

export function timeZoneLabel(instant?: string): string {
  const tz = deviceTimeZone()
  if (tz === 'Africa/Johannesburg') return 'SAST'
  try {
    const d = instant ? new Date(instant) : new Date()
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'short',
    }).formatToParts(d)
    return parts.find((p) => p.type === 'timeZoneName')?.value || tz
  } catch {
    return tz
  }
}

export function money(cents: number) {
  const whole = Math.floor(Math.abs(cents) / 100)
    .toLocaleString('en-US')
    .replaceAll(',', ' ')
  const tail = Math.abs(cents) % 100
  return (cents < 0 ? '−' : '') + 'R' + whole + (tail ? '.' + String(tail).padStart(2, '0') : '')
}

export function prettyDate(day: DateKey) {
  return new Date(day + 'T12:00:00Z').toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })
}

export const clock = (minutes: number) =>
  [Math.floor(minutes / 60), minutes % 60].map((n) => String(n).padStart(2, '0')).join(':')

export function localDate(instant: string): string {
  const d = new Date(instant)
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10)
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: deviceTimeZone(),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d)
}

export function localTime(instant: string): string {
  const d = new Date(instant)
  if (Number.isNaN(d.getTime())) return '00:00'
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: deviceTimeZone(),
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d)
  const h = parts.find((p) => p.type === 'hour')?.value ?? '00'
  const m = parts.find((p) => p.type === 'minute')?.value ?? '00'
  return `${h === '24' ? '00' : h}:${m}`
}

export function localDateTimeIso(instant: string): string {
  const d = new Date(instant)
  if (Number.isNaN(d.getTime())) return new Date().toISOString()
  return `${localDate(instant)}T${localTime(instant)}:00`
}

export const fullDate = (day: string) =>
  new Date(day + 'T12:00:00Z').toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })

export function formatLocalTimeFromIso(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return localTime(d.toISOString())
}

export function dayOfYear(day: string): number {
  const year = Number(day.slice(0, 4))
  if (!Number.isFinite(year)) return 1
  const start = Date.UTC(year, 0, 1)
  const target = Date.parse(day + 'T00:00:00.000Z')
  if (!Number.isFinite(target)) return 1
  return Math.floor((target - start) / 86_400_000) + 1
}

export function daysInYear(year: number): number {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 366 : 365
}

// Backwards-compatible alias that now uses the user's live device timezone.
export const sastTime = localTime
