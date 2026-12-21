import { useLayoutEffect, useRef, useState } from 'react'
import type { NodeMotionEvent, createReceiptGate } from './controller'
import { mountNode } from './renderer'

export type Gate = ReturnType<typeof createReceiptGate>
export type Send = (event: NodeMotionEvent) => void
type SimpleCue = 'READY' | 'CLARIFY' | 'ERROR'

// Imperative only. Keep animation frames and cancellation outside React state.
// Even if no SVG can mount, intent identity still protects clipboard callbacks.
function director() {
  let motion: ReturnType<typeof mountNode> = null
  let active: Send | null = null
  let editing = false
  function dismiss() {
    active = null
    editing = false
    try {
      motion?.dismiss()
    } catch {
      /* Optional presentation. */
    }
  }
  function begin(): Send {
    editing = false
    let present: Send | undefined
    try {
      present = motion?.begin()
    } catch {
      /* Leave the original mark intact. */
    }
    const send: Send = (event) => {
      if (active !== send) return
      try {
        present?.(event)
      } catch {
        /* Text remains authoritative. */
      }
    }
    active = send
    return send
  }
  function input() {
    if (editing) return
    begin()({ state: 'INPUT' })
    editing = true
  }
  return {
    mount(svg: SVGSVGElement, gate: Gate) {
      try {
        motion = mountNode(svg, gate)
      } catch {
        motion = null
      }
      return () => {
        dismiss()
        try {
          motion?.dispose()
        } catch {
          /* Never obstruct sheet teardown. */
        }
        motion = null
      }
    },
    begin,
    dismiss,
    input,
    blur() {
      if (editing) dismiss()
    },
    isCurrent: (send: Send) => active === send,
    cue: (state: SimpleCue) => (active ?? begin())({ state }),
  }
}

export function useNode(gate: Gate) {
  const portrait = useRef<SVGSVGElement>(null)
  const [node] = useState(director)
  useLayoutEffect(() => {
    if (portrait.current) return node.mount(portrait.current, gate)
  }, [node, gate])
  return { node, portrait }
}
