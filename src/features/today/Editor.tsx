'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, PointerEvent as ReactPointer } from 'react'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  CalendarDays,
  Check,
  ClipboardCheck,
  ClockAlert,
  GripVertical,
  Image as Picture,
  ListChecks,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sunrise,
  Timer,
  Undo2,
} from 'lucide-react'
import { usePlanner } from '@/session/Provider'
import { durations, ease } from '@/ui/motion'
import { prettyDate } from '@/ui/format'
import { PillarIcon } from '@/ui/PillarIcon'
import { Sheet } from '@/ui/Sheet'
import {
  applyLayout,
  beginLayout,
  defaultOrder,
  hasLayoutChanges,
  moveSection,
  resetLayout,
  sectionNames,
  undoMove,
  visibleOrder,
} from './layout'
import type { PendingLayout, SectionId } from './layout'
import './editor.css'

const timing = 'cubic-bezier(' + ease.join(',') + ')'
const settle = { '--settle-motion': durations.reorder + 'ms ' + timing } as CSSProperties
function LaisKey() {
  return <PillarIcon pillar="lais" size={20}/>
}
function BudgetKey() {
  return <PillarIcon pillar="budget" size={20}/>
}
const icons = {
  score: LaisKey,
  funds: BudgetKey,
  household: BudgetKey,
  quick: Plus,
  actions: LaisKey,
  commitments: ListChecks,
  outstanding: ClockAlert,
  focus: Timer,
  week: CalendarDays,
  brief: Sunrise,
  vision: Picture,
  review: ClipboardCheck,
  momentum: Activity,
}

interface EditorProps {
  visible: readonly SectionId[]
  summaries?: Partial<Record<SectionId, string>>
}

function rowsIn(list: HTMLOListElement) {
  return Array.from(list.querySelectorAll<HTMLLIElement>('li[data-layout-id]'))
}

/**
 * The preview uses transforms, so neighbouring cards can move without changing any
 * DOM order or hit targets. A release commits one move, a loss of capture commits none.
 */
function captureDrag(
  start: ReactPointer<HTMLButtonElement>,
  list: HTMLOListElement,
  onTarget: (target: number) => void,
  onFinish: (target: number | null) => void,
) {
  const body = list.closest<HTMLElement>('.sheet-body') ?? list
  const grip: HTMLButtonElement = start.currentTarget
  const rows = rowsIn(list)
  const from = rows.findIndex((row) => row.contains(grip))
  const lifted = rows[from]!
  const pointer = start.pointerId
  // A grip may be grabbed during the sheet spring or a prior row transition.
  // Measure against the current list, so sheet travel is never a reorder.
  for (const row of rows) for (const motion of row.getAnimations()) motion.cancel()
  const originY = start.clientY - list.getBoundingClientRect().top
  let y = start.clientY
  let to = from
  let frame = 0
  let lastTime = performance.now()
  const gap = parseFloat(getComputedStyle(list).rowGap) || 0
  const step = lifted.offsetHeight + gap
  const centres = rows.map((row) => row.offsetTop + row.offsetHeight / 2)
  const events = new AbortController()
  const { signal } = events

  function project() {
    const point = y - list.getBoundingClientRect().top
    const delta = point - originY
    // A finger can grab any part of the 48px handle. Use the slot under
    // the pointer to choose the destination, keeping its grab offset visual.
    const centre = Math.abs(delta) < 4 ? centres[from]! : point
    lifted.style.transform = 'translate3d(0,' + delta + 'px,0)'
    const next = centres.reduce(
      (best, at, i) => (Math.abs(at - centre) < Math.abs(centres[best]! - centre) ? i : best),
      from,
    )
    if (next === to && list.hasAttribute('data-insertion')) return
    to = next
    onTarget(to)
    rows.forEach((row, i) => {
      if (i === from) return
      const offset = i < from && i >= to ? step : i > from && i <= to ? -step : 0
      row.style.transform = offset ? 'translate3d(0,' + offset + 'px,0)' : ''
    })
    const slot = rows[to]!
    const top = slot.offsetTop + (to > from ? slot.offsetHeight - lifted.offsetHeight : 0)
    list.style.setProperty('--slot-top', top + 'px')
    list.style.setProperty('--slot-height', lifted.offsetHeight + 'px')
    list.dataset.insertion = 'Position ' + (to + 1)
  }

  function draw(time: number) {
    const bounds = body.getBoundingClientRect()
    const edge = Math.min(64, bounds.height * 0.28)
    const direction = y < bounds.top + edge ? y - bounds.top - edge : Math.max(0, y - bounds.bottom + edge)
    if (direction && edge > 0) {
      const speed = Math.max(-1, Math.min(1, direction / edge))
      body.scrollTop += speed * Math.min(32, Math.max(0, time - lastTime)) * 0.66
    }
    lastTime = time
    project()
    if (!signal.aborted) frame = requestAnimationFrame(draw)
  }

  function finish(drop: boolean) {
    if (signal.aborted) return
    events.abort()
    cancelAnimationFrame(frame)
    if (grip.hasPointerCapture(pointer)) grip.releasePointerCapture(pointer)
    delete list.dataset.insertion
    list.style.removeProperty('--slot-top')
    list.style.removeProperty('--slot-height')
    delete lifted.dataset.lifted
    for (const row of rows) row.style.removeProperty('transform')
    onFinish(drop ? to : null)
  }
  const cancel = () => finish(false)
  grip.setPointerCapture(pointer)
  lifted.dataset.lifted = 'true'
  project()
  frame = requestAnimationFrame(draw)
  grip.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerId === pointer) y = event.clientY
    },
    { signal },
  )
  grip.addEventListener(
    'pointerup',
    (event) => {
      if (event.pointerId !== pointer) return
      y = event.clientY
      project()
      finish(true)
    },
    { signal },
  )
  for (const type of ['lostpointercapture', 'pointercancel'] as const) {
    grip.addEventListener(
      type,
      (event) => {
        if (event.pointerId === pointer) cancel()
      },
      { signal },
    )
  }
  window.addEventListener('resize', cancel, { signal })
  window.addEventListener('blur', cancel, { signal })
  document.addEventListener('visibilitychange', cancel, { signal })
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancel()
      }
    },
    { capture: true, signal },
  )
  return cancel
}

function Arrange({ visible, summaries, close }: EditorProps & { close: () => void }) {
  const { s, commit } = usePlanner()
  const [edit, setEdit] = useState(() => beginLayout(s, s.date, visible))
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<number | null>(null)
  const list = useRef<HTMLOListElement>(null)
  const dragging = useRef<(() => void) | null>(null)
  const origins = useRef<Map<string, number> | null>(null)
  const order = visibleOrder(edit.order, edit.visible)
  const original = order.indexOf(edit.selected)
  const current = preview ?? original
  const projected = [...order]
  projected.splice(original, 1)
  projected.splice(current, 0, edit.selected)
  const dirty = hasLayoutChanges(edit)
  const onDefault = edit.order.every((id, i) => defaultOrder[i] === id)
  const date = prettyDate(edit.date)

  useEffect(
    () => () => {
      dragging.current?.()
    },
    [],
  )

  useLayoutEffect(() => {
    const offsets = origins.current
    if (!list.current || !offsets) return
    origins.current = null
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    for (const item of rowsIn(list.current)) {
      const key = item.dataset.layoutId!
      const previous = offsets.get(key)
      if (key === edit.selected) {
        item.querySelector('button')?.focus({ preventScroll: true })
        item.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      } else if (!reduce && previous !== undefined && previous !== item.offsetTop) {
        item.animate(
          [{ transform: 'translateY(' + (previous - item.offsetTop) + 'px)' }, { transform: 'none' }],
          { duration: durations.reorder, easing: timing },
        )
      }
    }
  }, [edit])

  function change(next: PendingLayout, animate = true) {
    if (dragging.current) return
    const items = list.current && animate ? rowsIn(list.current) : []
    origins.current = new Map(items.map((item) => [item.dataset.layoutId!, item.offsetTop]))
    setEdit(next)
    setError('')
  }

  function start(event: ReactPointer<HTMLButtonElement>, id: SectionId) {
    if (!event.isPrimary || event.button !== 0 || !list.current || dragging.current) return
    event.preventDefault()
    setEdit({ ...edit, selected: id })
    dragging.current = captureDrag(event, list.current, setPreview, (target) => {
      dragging.current = null
      setPreview(null)
      if (target !== null) change(moveSection(edit, id, target), false)
    })
  }

  async function done() {
    if (dragging.current) return
    if (!dirty) return close()
    try {
      const applied = await commit('Layout saved for ' + date, (draft) => applyLayout(draft, edit), {
        undo: (draft) => applyLayout(draft, edit, true),
        throwOnError: true,
      })
      if (applied) close()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not change this layout. Try again.')
    }
  }

  function keyboard(event: KeyboardEvent<HTMLButtonElement>, id: SectionId, index: number) {
    if (event.key === 'Enter' && edit.selected === id && dirty) {
      event.preventDefault()
      done()
      return
    }
    const positions: Record<string, number> = {
      ArrowUp: index - 1,
      ArrowDown: index + 1,
      Home: 0,
      End: order.length - 1,
    }
    const target = positions[event.key]
    if (target === undefined) return
    event.preventDefault()
    if (target >= 0 && target < order.length) change(moveSection(edit, id, target))
  }

  const footer = (
    <div className="arrange-toolbar">
      <div className="arrange-announce" role="status" aria-atomic="true">
        {sectionNames[edit.selected]}, {current + 1} of {order.length}
      </div>
      <div className="arrange-position">
        <button
          className="btn"
          disabled={!current}
          onClick={() => change(moveSection(edit, edit.selected, current - 1))}
        >
          <ArrowUp aria-hidden size={16} />
          Up
        </button>
        <button
          className="btn"
          disabled={current === order.length - 1}
          onClick={() => change(moveSection(edit, edit.selected, current + 1))}
        >
          <ArrowDown aria-hidden size={16} />
          Down
        </button>
        <label className="arrange-target">
          <span>Move to</span>
          <select
            aria-label="Move to position"
            value={current + 1}
            onChange={(event) => change(moveSection(edit, edit.selected, Number(event.target.value) - 1))}
          >
            {order.map((_, i) => (
              <option key={i} value={i + 1}>
                {i + 1}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="arrange-history">
        <button className="btn ghost" disabled={!edit.history.length} onClick={() => change(undoMove(edit))}>
          <Undo2 size={16} aria-hidden />
          Undo move
        </button>
        <button className="btn ghost" disabled={onDefault} onClick={() => change(resetLayout(edit))}>
          <RotateCcw size={16} aria-hidden />
          Reset this day
        </button>
      </div>
      <div className="arrange-confirm">
        <button className="btn" onClick={close}>
          Cancel
        </button>
        <button className="btn primary" onClick={done}>
          <Check size={18} aria-hidden />
          Done
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  )

  return (
    <Sheet
      title={'Edit layout · ' + date.replace(' ', '\u00a0')}
      onClose={close}
      dirty={dirty}
      footer={footer}
    >
      <p className="arrange-help" id="arrange-hint">
        <span>Drag a grip or select a section. Arrow keys move it too.</span>
        <span>Drag or select.</span>
      </p>
      {s.date !== edit.date && (
        <p className="arrange-changed" role="status">
          The day changed. Done will still update {date} only.
        </p>
      )}
      <ol className="arrange-list" style={settle} aria-label={'Sections for ' + date} ref={list}>
        {order.map((id, index) => {
          const Icon = icons[id]
          const name = sectionNames[id]
          const summary = summaries?.[id]
          return (
            <li key={id} data-layout-id={id} data-active={id === edit.selected}>
              <button
                type="button"
                className="arrange-choose"
                aria-label={name}
                aria-pressed={id === edit.selected}
                aria-describedby="arrange-hint"
                onKeyDown={(event) => keyboard(event, id, index)}
                onClick={() => setEdit({ ...edit, selected: id })}
              >
                <span className="arrange-index" aria-hidden>
                  {String(projected.indexOf(id) + 1).padStart(2, '0')}
                </span>
                <Icon size={18} strokeWidth={1.7} aria-hidden />
                <span className="arrange-name">
                  {name}
                  {summary && <small>{summary}</small>}
                </span>
              </button>
              <button
                type="button"
                className="arrange-grip"
                aria-label={'Drag ' + name}
                tabIndex={-1}
                onPointerDown={(event) => start(event, id)}
                onClick={() => setEdit((previous) => ({ ...previous, selected: id }))}
              >
                <GripVertical size={21} aria-hidden />
              </button>
            </li>
          )
        })}
      </ol>
    </Sheet>
  )
}

export default function Editor(props: EditorProps) {
  const { s } = usePlanner()
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="btn arrange-open"
        aria-haspopup="dialog"
        title={'Edit layout for ' + prettyDate(s.date)}
        onClick={() => setOpen(true)}
        disabled={!props.visible.length}
      >
        <SlidersHorizontal size={17} aria-hidden />
        Edit layout
      </button>
      {open && <Arrange {...props} close={() => setOpen(false)} />}
    </>
  )
}
