'use client'
import {
  memo,
  useRef,
  useLayoutEffect,
  useMemo,
  useState,
  type PointerEvent,
  type KeyboardEvent,
  type RefObject,
  type CSSProperties,
} from 'react'
import { Check, GripVertical } from 'lucide-react'
import { dayNumber, isLightDay, mondayWeekday } from '@/contract/calendar'
import type { DateKey, DatedTiming, Occurrence } from '@/types/planner'
import { clock } from '@/ui/format'
import {
  dates,
  order,
  lanes,
  monthOf,
  numeral,
  week,
  shifted,
  fmtRange,
  type Item,
  type VisibleIndex,
  type Filters,
} from './indexing'
import { dayLabel, dayKeys, ink, SymbolName } from './Calendar'

type Position = { left: number; top: number; date: DateKey }
export type MatrixMemory = RefObject<Position | null>
type Props = {
  memory: MatrixMemory
  date: DateKey
  today: DateKey | null
  index: VisibleIndex
  filters: Filters
  readOnly: boolean
  select: (day: DateKey) => void
  drill: (day: DateKey) => void
  edit: (item: Item) => void
  move: (o: Occurrence, timing: DatedTiming, resize: boolean) => void
}
type Preview = { o: Occurrence; timing: DatedTiming | null; delta: number; resize: boolean }
type Grip = {
  anchor: HTMLElement
  id: number
  x: number
  left: number
  clientX: number
  frame: number
  o: Occurrence
  resize: boolean
  delta: number
}
const STEP = 132
// Leave room for the next three days when the inspector narrows the visible time window.
const center = (pixels: number) =>
  Math.max(
    0,
    Math.min(Math.floor((pixels - STEP * 4 - 12) / STEP), Math.round(((pixels - STEP) * 0.4) / STEP)),
  ) * STEP
function caption(t: Item) {
  if (t.start !== t.end || t.title.length <= 9) return t.title
  const words = t.title.split(/\s+/)
  const keyword = words.find(
    (word) =>
      !/^(a|an|the|send|to|finish|prepare|outline|with|for|do|make|book|review|call|family|our|my)$/i.test(
        word,
      ),
  )
  return keyword ?? words[0]
}
const origin = (x: number) => `calc(var(--p27-label) + ${x * STEP}px)`
const guide = (day: DateKey) => ({ left: origin(dayNumber(day)), width: STEP })
function proposal(o: Occurrence, delta: number, resize: boolean): Preview {
  let timing: DatedTiming | null = null
  if (o.timing.kind !== 'undated')
    try {
      timing = shifted(o.timing, delta, resize)
    } catch {
      timing = null
    }
  return { o, delta, timing, resize }
}
const stamps = dates.map((d) => ({
  d,
  day: mondayWeekday(d),
  light: isLightDay(d),
  short: numeral(d) + ' ' + monthOf(d).name.slice(0, 3),
}))
const Ruler = memo(function Ruler({
  date,
  today,
  index,
  select,
  drill,
}: Pick<Props, 'date' | 'today' | 'index' | 'select' | 'drill'>) {
  return (
    <div className="p27-ruler">
      <div className="p27-corner">
        2027
        <br />
        <small>365 days</small>
      </div>
      {stamps.map(({ d, day, light, short }) => {
        const list = index.days.get(d) ?? []
        return (
          <button
            key={d}
            data-ruler-date={d}
            className="p27-stamp"
            data-monday={day === 1}
            data-light={light}
            aria-label={'Open ' + dayLabel(d, list)}
            aria-pressed={d === date}
            aria-current={d === today ? 'date' : undefined}
            tabIndex={date === d ? 0 : -1}
            onClick={() => drill(d)}
            onKeyDown={(e) => dayKeys(e, d, select, 'data-ruler-date')}
          >
            <span>
              {week[day - 1]} {list.length > 0 && <b>· {list.length}</b>}
            </span>
            {short}
          </button>
        )
      })}
    </div>
  )
})
const Marks = memo(function Marks() {
  return (
    <>
      {dates
        .filter((d) => d.endsWith('-01') || mondayWeekday(d) === 1)
        .map((d) => (
          <div
            className="p27-boundary"
            key={d}
            style={{ left: origin(dayNumber(d)) }}
            data-month-start={d === monthOf(d).first}
          />
        ))}
    </>
  )
})

export default function Matrix({
  memory,
  date,
  today,
  index,
  filters,
  readOnly,
  select,
  drill,
  edit,
  move,
}: Props) {
  const box = useRef<HTMLDivElement>(null)
  const grip = useRef<Grip | null>(null)
  const stopped = useRef(false)
  const [preview, show] = useState<Preview | null>(null)
  const tracks = useMemo(
    () =>
      order
        .filter((k) => !filters.only || filters.only === k)
        .map((pillar) => ({
          pillar,
          ...lanes(index.items.filter((item) => item.pillar === pillar)),
        })),
    [index, filters],
  )
  const visible = useRef<DateKey | null>(null)
  useLayoutEffect(() => {
    const node = box.current!
    const prior = memory.current
    if (visible.current === null && prior?.date === date) {
      node.scrollLeft = prior.left
      node.scrollTop = prior.top
    } else {
      const label = parseFloat(getComputedStyle(node).getPropertyValue('--p27-label'))
      const w = node.clientWidth - label
      const x = dayNumber(date) * STEP
      if (!visible.current || x < node.scrollLeft || x + STEP > node.scrollLeft + w)
        node.scrollLeft = x - center(w)
    }
    visible.current = date
    return () => {
      memory.current = { left: node.scrollLeft, top: node.scrollTop, date }
    }
  }, [date, memory])
  useLayoutEffect(() => {
    function abort() {
      if (grip.current) {
        stopped.current = true
        release(grip.current)
        show(null)
      }
    }
    function escape(e: globalThis.KeyboardEvent) {
      if (e.key === 'Escape') {
        abort()
        show(null)
      }
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('resize', abort)
    window.addEventListener('blur', abort)
    document.addEventListener('visibilitychange', abort)
    return () => {
      if (grip.current) release(grip.current)
      window.removeEventListener('keydown', escape)
      window.removeEventListener('resize', abort)
      window.removeEventListener('blur', abort)
      document.removeEventListener('visibilitychange', abort)
    }
  }, [])
  function release(g: Grip) {
    grip.current = null
    cancelAnimationFrame(g.frame)
    if (g.anchor.hasPointerCapture(g.id)) g.anchor.releasePointerCapture(g.id)
  }
  function stop(e: PointerEvent) {
    if (grip.current?.id !== e.pointerId) return
    stopped.current = true
    release(grip.current)
    show(null)
  }
  function snap(g: Grip) {
    const node = box.current!
    const delta = Math.round((g.clientX - g.x + node.scrollLeft - g.left) / STEP)
    if (delta !== g.delta) {
      g.delta = delta
      show(proposal(g.o, g.delta, g.resize))
    }
  }
  function grab(e: PointerEvent<HTMLElement>, o: Occurrence, resize: boolean) {
    if (readOnly || o.status !== 'open' || grip.current || e.button !== 0 || !e.isPrimary) return
    const node = box.current!
    stopped.current = false
    const anchor = e.currentTarget
    anchor.setPointerCapture(e.pointerId)
    const g: Grip = {
      anchor,
      id: e.pointerId,
      x: e.clientX,
      left: node.scrollLeft,
      clientX: e.clientX,
      frame: 0,
      o,
      resize,
      delta: 0,
    }
    grip.current = g
    show(proposal(o, 0, resize))
    const rect = node.getBoundingClientRect()
    const edge = rect.left + parseFloat(getComputedStyle(node).getPropertyValue('--p27-label'))
    // Wait for a deliberate edge hold instead of adding another day on a quick release.
    let edgeSince = 0
    let edgeDirection = 0
    function scroll(now: number) {
      if (grip.current !== g) return
      if (Math.abs(g.x - g.clientX) > 5) {
        const speed =
          g.clientX > rect.right - 32
            ? Math.min(15, Math.ceil((g.clientX - rect.right + 32) * 0.5))
            : g.clientX < edge + 26
              ? -Math.min(15, Math.ceil((edge + 26 - g.clientX) * 0.5))
              : 0
        if (Math.sign(speed) !== edgeDirection) {
          edgeSince = now
          edgeDirection = Math.sign(speed)
        }
        if (speed && now - edgeSince >= 220) {
          node.scrollLeft += speed
          snap(g)
        }
      } else edgeDirection = 0
      g.frame = requestAnimationFrame(scroll)
    }
    g.frame = requestAnimationFrame(scroll)
  }
  function drag(e: PointerEvent) {
    const g = grip.current
    if (!g || g.id !== e.pointerId) return
    g.clientX = e.clientX
    snap(g)
  }
  function apply(change: Preview) {
    show(null)
    if (change.delta && change.timing) move(change.o, change.timing, change.resize)
  }
  function drop(e: PointerEvent) {
    const g = grip.current
    if (!g || e.pointerId !== g.id) return
    if (!g.anchor.hasPointerCapture(g.id)) {
      stop(e)
      return
    }
    drag(e)
    release(g)
    stopped.current = !!g.delta || Math.abs(g.x - e.clientX) > 5
    apply(proposal(g.o, g.delta, g.resize))
  }
  function keyboard(e: KeyboardEvent, o: Occurrence, resize: boolean) {
    if (grip.current || o.status !== 'open' || readOnly) return
    const pending = preview?.o.id === o.id && preview.resize === resize ? preview : null
    if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault()
      const change = proposal(o, (pending?.delta ?? 0) + (e.key === 'ArrowRight' ? 1 : -1), resize)
      show(change)
      if (change.timing) {
        const x = dayNumber(resize ? change.timing.endDate : change.timing.startDate) * STEP
        const node = box.current!,
          w = node.clientWidth - parseFloat(getComputedStyle(node).getPropertyValue('--p27-label'))
        if (x < node.scrollLeft || x + STEP > node.scrollLeft + w) node.scrollLeft = x - center(w)
      }
    }
    if (pending && e.key === 'Enter') {
      e.preventDefault()
      apply(pending)
    }
  }
  function click(item: Item, detail: number) {
    if (detail && stopped.current) {
      stopped.current = false
      return
    }
    show(null)
    edit(item)
  }
  const selected = preview?.timing
  return (
    <section className="panel p27-matrix stack">
      <div className="p27-matrix-tip" data-preview={!!preview}>
        <div className="p27-instructions">
          {readOnly ? 'Select a date to open Month.' : (
            <>
              <span>Tap to edit. Drag the entry to move or the grip to resize.</span>
              <span>Use left or right arrows, <kbd>Enter</kbd> to apply or <kbd>Esc</kbd> to cancel.</span>
            </>
          )}
        </div>
        <div role="status" aria-live="polite">
          {preview && (selected ? (
            <>
              <b>{preview.resize ? 'Resize' : 'Move'}</b> · {fmtRange(selected.startDate, selected.endDate)} ·{' '}
              {preview.delta > 0 ? '+' : ''}
              {preview.delta} d
            </>
          ) : (
            <span className="error">Keep a positive range inside 2027. Release to cancel.</span>
          ))}
        </div>
      </div>
      <div
        ref={box}
        className="p27-matrix-scroll"
        role="region"
        tabIndex={0}
        aria-label="2027 timeline"
        onPointerDownCapture={() => {
          if (!grip.current) stopped.current = false
        }}
        onPointerMove={drag}
        onPointerUp={drop}
        onPointerCancel={stop}
        onLostPointerCapture={stop}
      >
        <div className="p27-tape" style={{ width: origin(365), '--p27-step': STEP + 'px' } as CSSProperties}>
          <Ruler date={date} today={today} select={select} drill={drill} index={index} />
          <Marks />
          {today && <div className="p27-current" style={guide(today)} />}
          <div className="p27-highlight" style={guide(date)} />
          {tracks.map((track) => (
            <div
              key={track.pillar}
              className="p27-track"
              style={{ height: `calc(${track.height} * var(--p27-lane) + 8px)`, ...ink(track.pillar) }}
              data-track={track.pillar}
            >
              <div className="p27-lane-label">
                <SymbolName p={track.pillar} />
              </div>
              {track.rows.map(({ item, lane }) => {
                const canEdit = item.type === 'event' && !item.done && !readOnly
                const active = preview?.o.id === item.id
                const start = dayNumber(item.start),
                  end = dayNumber(item.end)
                const left = origin(start)
                const width = STEP * (end - start + 1) - 4
                const top = `calc(${lane} * var(--p27-lane) + 6px)`
                return (
                  <div key={item.id}>
                    <div
                      className="p27-span"
                      data-span={item.id}
                      data-done={item.done}
                      data-drag={active}
                      style={{ top, left, width }}
                    >
                      <button
                        className="p27-block"
                        data-move={canEdit}
                        aria-label={'Open ' + item.title + ', ' + fmtRange(item.start, item.end)}
                        title={item.title + ' · ' + fmtRange(item.start, item.end)}
                        onPointerDown={(e) => {
                          if (canEdit) grab(e, item.o, false)
                        }}
                        onClick={(e) => click(item, e.detail)}
                        onBlur={() => {
                          if (!grip.current) show(null)
                        }}
                        onKeyDown={(e) => {
                          if (canEdit) keyboard(e, item.o, false)
                        }}
                      >
                        <small>
                          {item.type === 'marker'
                            ? item.mark.kind === 'bill'
                              ? 'Bill'
                              : 'Payday'
                            : item.minute < 0
                              ? 'All day'
                              : clock(item.minute)}
                          {item.done && <Check size={16} aria-label="Done" />}
                        </small>
                        <span>{caption(item)}</span>
                      </button>
                      {canEdit && (
                        <button
                          className="p27-resize"
                          aria-label={'Resize ' + item.title}
                          title="Resize or edit dates"
                          onPointerDown={(e) => grab(e, item.o, true)}
                          onClick={(e) => click(item, e.detail)}
                          onBlur={() => {
                            if (!grip.current) show(null)
                          }}
                          onKeyDown={(e) => keyboard(e, item.o, true)}
                        >
                          <GripVertical size={16} />
                        </button>
                      )}
                    </div>
                    {active && selected && (
                      <div
                        className="p27-snap"
                        style={{
                          left: origin(dayNumber(selected.startDate)),
                          width: STEP * (dayNumber(selected.endDate) - dayNumber(selected.startDate) + 1) - 4,
                          top,
                        }}
                      />
                    )}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
