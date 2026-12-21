'use client'
import { memo, useId, useRef, type CSSProperties, type KeyboardEvent } from 'react'
import { ChevronLeft, ChevronRight, ArrowUpRight, ArrowDownLeft, CalendarDays, Check } from 'lucide-react'
import { PillarIcon, pillarLabels } from '@/ui/PillarIcon'
import { isLightDay, mondayWeekday, dayNumber } from '@/contract/calendar'
import type { DateKey, Pillar } from '@/types/planner'
import { dates, months, monthOf, week, numeral, jump, type Item, type VisibleIndex } from './indexing'

export const ink = (p: Pillar) =>
  ({
    '--p27-ink': `var(--color-${p === 'lais' ? 'star' : p === 'dayJob' ? 'job' : p})`,
  }) as CSSProperties
export function SymbolName({ p }: { p: Pillar }) {
  return (
    <span className="p27-symbol" style={ink(p)}>
      <PillarIcon pillar={p} size={20} />
      <span>{pillarLabels[p]}</span>
    </span>
  )
}
function Marker({ item }: { item: Item }) {
  if (item.type === 'marker')
    return item.mark.kind === 'income' ? <ArrowDownLeft size={16} /> : <ArrowUpRight size={16} />
  if (item.done) return <Check size={16} />
  return <PillarIcon pillar={item.pillar} size={16} />
}
// Reuse the fixed civil-date labels instead of constructing 365 locale formatters per matrix render.
const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const names = new Map(
  dates.map((d) => [d, weekdays[mondayWeekday(d) - 1] + ', ' + numeral(d) + ' ' + monthOf(d).name + ' 2027']),
)
export function dayLabel(d: DateKey, items: Item[]) {
  return (
    names.get(d)! +
    (items.length
      ? ', ' +
        items.length +
        ' ' +
        (items.length === 1 ? 'entry' : 'entries') +
        ', ' +
        items.map((t) => t.title).join(', ')
      : ', no entries')
  )
}
export const Plate = memo(function Plate({
  month,
  fraction,
  direction,
}: {
  month: number
  fraction: number | null
  direction: number
}) {
  const grid = useId()
  return (
    <svg
      className="p27-plate"
      data-plate={month}
      data-dir={direction}
      width="240"
      height="72"
      viewBox="0 0 240 72"
      aria-hidden
    >
      <defs>
        <pattern id={grid} width="9" height="9" patternUnits="userSpaceOnUse">
          <circle cx="4.5" cy="4.5" r=".75" fill="var(--color-control)" opacity=".68" />
        </pattern>
      </defs>
      <rect width="240" height="72" fill={`url(#${grid})`} />
      <text
        x="232"
        y="22"
        textAnchor="end"
        stroke="var(--color-surface-1)"
        strokeWidth="3"
        paintOrder="stroke"
        fill="var(--color-ink)"
        fontFamily="var(--font-mono)"
        fontSize="20"
        fontWeight="600"
      >
        {String(month).padStart(2, '0')}
      </text>
      <g fill="none" strokeWidth="1.35" stroke="var(--color-muted)">
        <path d="M8 55 H232 M12 59 H228" stroke="var(--color-control)" />
        {Array.from({ length: month }, (_, i) => {
          const x = 13 + 18 * i,
            y = i > 9 ? 30 + (i % 2) * 6 : 9 + ((month * 17 + i * 11) % 26)
          return (
            <g key={x} data-tap={i + 1}>
              <path d={`M${x} 55 V${y + 8} l8 -8 h5`} strokeLinejoin="round" />
              <circle cx={x + 13} cy={y} r="2.7" fill="var(--color-surface-1)" />
              <circle cx={x} cy={55} r="1.9" fill="var(--color-secondary)" />
            </g>
          )
        })}
      </g>
      {fraction !== null && (
        <>
          <rect x="8" y="65" width="224" rx="1.5" height="3" fill="var(--color-selected)" />
          <rect
            data-paid-strip
            x="8"
            y="65"
            width={Math.max(0, Math.min(fraction, 1)) * 224}
            rx="1.5"
            height="3"
            fill="var(--color-amber)"
          />
        </>
      )}
    </svg>
  )
})

type CalendarProps = {
  date: DateKey
  today: DateKey | null
  index: VisibleIndex
  select: (date: DateKey) => void
}
export function dayKeys(
  e: KeyboardEvent<HTMLElement>,
  day: DateKey,
  select: (day: DateKey) => void,
  attribute: string,
) {
  const jumpBy = ({ ArrowLeft: -1, ArrowRight: 1, ArrowDown: 7, ArrowUp: -7 } as Record<string, number>)[
    e.key
  ]
  if (!jumpBy) return
  e.preventDefault()
  const next = dates[dayNumber(day) + jumpBy]
  if (!next) return
  select(next)
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[${attribute}="${next}"]`)?.focus())
}
export function MonthGrid({ date, today, index, select }: CalendarProps) {
  const m = monthOf(date)
  return (
    <div className="panel p27-calendar">
      <div className="p27-grid" role="group" aria-label={m.name + ' dates'} key={m.key}>
        {week.map((day) => (
          <span key={day} className="p27-week">
            {day}
          </span>
        ))}
        {Array.from({ length: 7 * Math.ceil((m.offset + m.days.length) / 7) }, (_, i) => {
          const d = m.days[i - m.offset]
          if (!d) return <span className="p27-pad" key={'pad' + i} />
          const items = index.days.get(d) ?? []
          const label = dayLabel(d, items)
          return (
            <button
              key={d}
              type="button"
              aria-label={label}
              title={label}
              data-plan-day={d}
              className="p27-date"
              aria-current={d === today ? 'date' : undefined}
              aria-pressed={d === date}
              data-light={isLightDay(d)}
              tabIndex={d === date ? 0 : -1}
              onClick={() => {
                select(d)
                requestAnimationFrame(() => {
                  const agenda = document.getElementById('plan-agenda')
                  if (agenda && agenda.getBoundingClientRect().top > window.innerHeight * 0.55)
                    agenda.scrollIntoView({
                      block: 'center',
                      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
                    })
                })
              }}
              onKeyDown={(e) => dayKeys(e, d, select, 'data-plan-day')}
            >
              <span className="p27-date-head">
                <span className="p27-week-inline">{week[mondayWeekday(d) - 1]}</span>
                <span className="p27-daynum">{numeral(d)}</span>
                {items.length > 2 && <small>+{items.length - 2}</small>}
              </span>
              <span className="p27-date-events" aria-hidden>
                {items.slice(0, 2).map((item) => (
                  <span
                    key={item.id}
                    className="p27-ticket"
                    style={ink(item.pillar)}
                    data-left={item.start < d}
                    data-right={item.end > d}
                    data-done={item.done}
                  >
                    <Marker item={item} />
                    <span>{item.title}</span>
                  </span>
                ))}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
export const MonthTiles = memo(function MonthTiles({ date, today, index, select }: CalendarProps) {
  const active = monthOf(date)
  return (
    <div className="p27-tiles" aria-label="2027 month grid">
      {months.map((m) => {
        const list = index.items.filter((t) => t.start <= m.last && t.end >= m.first)
        const count = list.filter((t) => t.type === 'event' && t.f.action).length
        return (
          <button
            key={m.key}
            className="p27-tile"
            data-month={m.key}
            aria-current={m === active ? 'true' : undefined}
            onClick={() => select(jump(date, m.i))}
            aria-label={`Open ${m.name}, ${list.length} entries, ${count} North Star actions`}
          >
            <span className="between">
              <b>
                <span className="p27-tile-long">{m.name}</span>
                <span className="p27-tile-short">{m.name.slice(0, 3)}</span>
              </b>
              <ArrowUpRight size={16} aria-hidden />
            </span>
            <span className="p27-micro" aria-hidden>
              {week.map((name) => (
                <small key={name}>{name[0]}</small>
              ))}
              {m.days.map((day) => {
                const events = index.days.get(day) ?? []
                const top =
                  events.find((t) => t.type === 'event' && t.f.kind === 'milestone') ??
                  events.find((t) => t.pillar === 'lais') ??
                  events[0]
                return (
                  <span
                    key={day}
                    data-mini-date={day}
                    data-now={today === day}
                    data-work={!!top}
                    data-action={events.some((e) => e.type === 'event' && !!e.f.action)}
                    data-active={date === day}
                    style={{
                      ...(top ? ink(top.pillar) : {}),
                      gridColumn: day === m.first ? m.offset + 1 : undefined,
                    }}
                  >
                    <span>{numeral(day)}</span>
                  </span>
                )
              })}
            </span>
            <span className="p27-total between">
              <span title="Calendar entries">
                <CalendarDays className="p27-tile-short" size={16} aria-hidden />
                {list.length}
                <span className="p27-tile-long"> {list.length === 1 ? 'entry' : 'entries'}</span>
              </span>
              <span title="North Star actions">
                <PillarIcon pillar="lais" size={16} /> {count}
              </span>
            </span>
          </button>
        )
      })}
    </div>
  )
})

export function Quarter({ date, select }: Pick<CalendarProps, 'date' | 'select'>) {
  const active = monthOf(date)
  const q = Math.floor(active.i / 3)
  const origin = useRef<{ x: number; y: number; id: number } | null>(null)
  const change = (n: number) => {
    if (n >= 0 && n < 4) select(jump(date, n * 3 + (active.i % 3)))
  }
  return (
    <div
      className="p27-quarter panel"
      role="group"
      aria-label="Quarter timeline"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0 || !(e.target instanceof Element)) return
        origin.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
        const target = e.target.closest('button') ?? e.currentTarget
        target.setPointerCapture(e.pointerId)
      }}
      onPointerUp={(e) => {
        if (origin.current?.id !== e.pointerId) return
        const { x, y } = origin.current
        origin.current = null
        const dx = e.clientX - x,
          dy = e.clientY - y
        if (Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy) * 1.5) {
          change(q + (dx < 0 ? 1 : -1))
          // Swiping over a month must not also activate it on the synthetic click.
          const block = (e: MouseEvent) => {
            e.preventDefault()
            e.stopPropagation()
          }
          const el = e.currentTarget
          el.addEventListener('click', block, { capture: true, once: true })
          setTimeout(() => el.removeEventListener('click', block, true), 180)
        }
      }}
      onLostPointerCapture={() => {
        origin.current = null
      }}
      onPointerCancel={() => {
        origin.current = null
      }}
    >
      <button className="icon-btn" onClick={() => change(q - 1)} aria-label="Previous quarter" disabled={!q}>
        <ChevronLeft size={20} />
      </button>
      <strong className="mono" aria-live="polite">
        Q{q + 1}
      </strong>
      {months.slice(q * 3, q * 3 + 3).map((m) => (
        <button
          key={m.key}
          className="p27-quarter-month"
          onClick={() => select(jump(date, m.i))}
          aria-pressed={active === m}
          aria-label={m.name}
        >
          <span className="p27-tile-short">{m.name.slice(0, 3)}</span>
          <span className="p27-tile-long">{m.name}</span>
        </button>
      ))}
      <button className="icon-btn" onClick={() => change(q + 1)} aria-label="Next quarter" disabled={q === 3}>
        <ChevronRight size={20} />
      </button>
    </div>
  )
}
