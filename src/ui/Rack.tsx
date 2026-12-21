'use client'
import { useId, useRef, useLayoutEffect } from 'react'
import type { GoalSnapshot, TargetLevels } from '@/types/planner'
import { goalRack } from '@/contract/goal'
import { usePlanner } from '@/session/Provider'
import { money } from './format'
import { durations } from './motion'

const bays = Array.from({ length: 10 }, (_, i) => i)
const units = (v: number) => Number(v.toFixed(3))

// Each 50-unit pitch has a 44-unit illuminated section. Exclude the gutter
// from the fractional calculation, including for a one-cent increase.
function edge(bays: number) {
  if (bays <= 0) return 3
  const index = Math.ceil(bays) - 1
  return 50 * index + 3 + 44 * (bays - index)
}

export function Rack({ snapshot, target }: { snapshot: GoalSnapshot; target: TargetLevels }) {
  const { win } = usePlanner()
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const fill = useRef<SVGGElement>(null)
  const tracer = useRef<SVGRectElement>(null)
  const first = useRef(win?.opId)
  const rack = goalRack(snapshot, target)
  const to = edge(rack.revenueBays)

  useLayoutEffect(() => {
    if (!win || first.current === win.opId || snapshot.mrrCents !== win.newCents) return
    first.current = win.opId
    const from = edge(Math.min(10, (win.oldCents / target.mrrCents) * 10))
    const preference = matchMedia('(prefers-reduced-motion: reduce)')
    if (preference.matches || from >= to) return
    const opts = { duration: durations.paid, easing: 'linear' }
    const latch = { offset: 100 / durations.paid, easing: 'cubic-bezier(.2,0,0,1)' }
    const sweep = { offset: 360 / durations.paid }
    const lit = (x: number) => ({ transform: 'scaleX(' + x / 500 + ')' })
    const line = (x: number) => ({ transform: 'translateX(' + (x - 4) + 'px)' })
    const band = fill.current?.animate(
      [lit(from), { ...lit(from), ...latch }, { ...lit(to), ...sweep }, lit(to)],
      opts,
    )
    const tip = tracer.current?.animate(
      [
        { ...line(from), opacity: 0 },
        { ...line(from), opacity: 0, ...latch },
        { ...line(to), opacity: 1, ...sweep },
        { ...line(to), opacity: 0 },
      ],
      opts,
    )
    const stop = () => {
      band?.cancel()
      tip?.cancel()
    }
    preference.addEventListener('change', stop)
    return () => {
      preference.removeEventListener('change', stop)
      stop()
    }
  }, [win, to, target.mrrCents, snapshot.mrrCents])

  const summary =
    money(snapshot.mrrCents) +
    ' of ' +
    money(target.mrrCents) +
    ' MRR, ' +
    units(rack.revenueBays) +
    ' of 10 bays. ' +
    snapshot.activeClients +
    ' of ' +
    target.clients +
    ' active clients, ' +
    units(rack.clientMarkers) +
    ' of 10 markers.' +
    (rack.overdriveCents ? ' ' + money(rack.overdriveCents) + ' over target.' : '')

  return (
    <svg
      role="img"
      aria-label={summary}
      className="power-rack"
      viewBox="0 0 500 68"
      preserveAspectRatio="none"
      data-bays={units(rack.revenueBays)}
      data-markers={units(rack.clientMarkers)}
    >
      <title>{summary}</title>
      <defs>
        <clipPath id={id + 'b'}>
          {bays.map((i) => (
            <rect key={i} x={i * 50 + 3} y={1} width={44} height={42} rx={7} />
          ))}
        </clipPath>
      </defs>
      <g clipPath={'url(#' + id + 'b)'}>
        <rect width="500" height="44" fill="var(--color-track)" />
        <g ref={fill} style={{ transform: 'scaleX(' + to / 500 + ')' }}>
          {/* The light palette adds high-contrast ink along the paid segment. */}
          <rect width="500" height="44" fill="var(--color-star)" />
          <rect y="4" width="500" height="36" fill="var(--color-amber)" />
        </g>
        <rect width="500" height="3" fill="var(--color-edge)" />
        <rect ref={tracer} width="4" height="44" fill="var(--color-ink)" opacity={0} />
      </g>
      {bays.map((i) => (
        <g key={i}>
          <rect
            x={i * 50 + 10}
            y={53}
            width={30}
            height={13}
            rx={6}
            fill="var(--color-track)"
          />
          <rect
            x={i * 50 + 10}
            y={53}
            width={30 * Math.min(1, Math.max(0, rack.clientMarkers - i))}
            height={13}
            rx={6}
            fill="var(--color-ink)"
          />
        </g>
      ))}
    </svg>
  )
}
