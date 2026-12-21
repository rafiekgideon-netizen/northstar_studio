'use client'

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type KeyboardEvent } from 'react'
import { Move, ImageOff, Hand } from 'lucide-react'
import { usePlanner } from '@/session/Provider'
import type { BoardItem, BoardMedia, BoardViewport, BoardPhoto } from '@/types/planner'
import { clamp, cropRect, move } from './geometry'

type SessionContext = ReturnType<typeof usePlanner>
export type View = Pick<BoardViewport, 'zoom' | 'centreX' | 'centreY' | 'selectedItemId'>
export const fit: View = { zoom: 1, centreX: 0.5, centreY: 0.5, selectedItemId: null }
export const percent = (n: number) => (n * 100) + '%'

// A disposable sample workspace has no access to the owner's local media.
// Associate it with this workspace's stable date selector, never a global user ID.
export const sampleMedia = new WeakMap<SessionContext['selectDate'], Map<string, {full: Blob; small: Blob}>>()
export const sampleViews = new WeakMap<SessionContext['selectDate'], Map<string, BoardViewport>>()

export function useLocalUrl(bytes: Blob | undefined) {
  const [local, setLocal] = useState<{ source: Blob; path: string }>()
  useEffect(() => {
    if (!bytes) return
    const path = URL.createObjectURL(bytes)
    let active = true
    queueMicrotask(() => { if (active) setLocal({ source: bytes, path }) })
    return () => { active = false; URL.revokeObjectURL(path) }
  }, [bytes])
  return local && local.source === bytes ? local.path : undefined
}

// Several placements can share a photo. During a cold start they share one
// request too. Promise entries expire even when the device goes offline.
type Workspace = NonNullable<SessionContext['durable']>
const loading = new WeakMap<Workspace, Map<string, Promise<Blob | null>>>()
function readOnce(repo: Workspace, id: string, sha: string, small: boolean) {
  const requests = loading.get(repo) ?? new Map<string, Promise<Blob | null>>()
  const key = [id, sha, small].join('|')
  const current = requests.get(key)
  if (current) return current
  const task = repo.readMedia(id, small).finally(() => requests.delete(key))
  requests.set(key, task)
  loading.set(repo, requests)
  return task
}

function Photo({ item, media, small, retry }: {
  item: BoardPhoto; media: BoardMedia; small: boolean; retry: number
}) {
  const { durable, selectDate, s } = usePlanner()
  const { id, sha256 } = media
  const key = [s.ownerId, id, sha256, small, retry].join('|')
  const [cached, finish] = useState<{ key: string; bytes: Blob | undefined }>()
  useEffect(() => {
    let active = true
    async function load() {
      const file = s.demo
        ? sampleMedia.get(selectDate)?.get(id)?.[small ? 'small' : 'full']
        : durable && await readOnce(durable, id, sha256, small)
      if (active) finish({ key, bytes: file ?? undefined })
    }
    void load().catch(() => { if (active) finish({ key, bytes: undefined }) })
    return () => { active = false }
  }, [id, small, key, selectDate, durable, s.demo, sha256])
  const result = cached?.key === key ? cached : undefined
  const url = useLocalUrl(result?.bytes)
  if (!url) return (
    <span className="vb-missing" role="img" aria-label={item.alt}>
      {result && !result.bytes ? <><ImageOff aria-hidden size={20}/>Photo unavailable</> : 'Loading photo…'}
    </span>
  )
  const rect = cropRect(item, media)
  return <span className="vb-photo" role="img" aria-label={item.alt}
    style={{
      width: percent(rect.width / item.frame.width), height: percent(rect.height / item.frame.height),
      left: percent(rect.left / item.frame.width), top: percent(rect.top / item.frame.height),
      backgroundImage: 'url("' + url + '")',
    }} />
}

type CanvasProps = {
  items: readonly BoardItem[]
  view?: View
  small?: boolean
  retry?: number
  pan?: boolean
  editView?: (view: View) => void
  onMove?: (pose: BoardItem) => void
}
type Drag = {
  id: number; x: number; y: number; side: number; start: View
  item?: BoardItem; layer: HTMLElement; handle: HTMLElement; revision: number
}

export function panBy(view: View, x: number, y: number): View {
  const edge = Math.min(0.5, 0.5 / view.zoom)
  return { ...view, centreX: clamp(view.centreX + x, edge, 1 - edge), centreY: clamp(view.centreY + y, edge, 1 - edge) }
}
function panStyle(view: View): CSSProperties {
  return {
    width: percent(view.zoom),
    left: percent(0.5 - view.centreX * view.zoom),
    top: percent(0.5 - view.centreY * view.zoom),
  }
}
const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }

export default function Canvas({ items, small = false, view = fit, pan, editView, onMove, retry = 0 }: CanvasProps) {
  const { s } = usePlanner()
  const selected = items.find(i => i.id === view.selectedItemId)
  const drag = useRef<Drag | null>(null)
  const layer = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const canPan = pan && view.zoom > 1

  useEffect(() => {
    const escape = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') cancel() }
    function cancel() {
      const d = drag.current
      if (!d) return
      drag.current = null
      clear(d)
      if (d.handle.hasPointerCapture(d.id)) d.handle.releasePointerCapture(d.id)
    }
    window.addEventListener('blur', cancel)
    window.addEventListener('resize', cancel)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('blur', cancel)
      window.removeEventListener('resize', cancel)
      window.removeEventListener('keydown', escape)
      cancel()
    }
  }, [s.revision, view, pan])
  function start(e: PointerEvent<HTMLElement>) {
    const node = canPan ? layer.current : card.current
    const bounds = layer.current?.getBoundingClientRect()
    if (!editView || !node || !bounds || e.button !== 0 || !e.isPrimary || drag.current) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = {
      id: e.pointerId, x: e.clientX, y: e.clientY, side: bounds.width, start: view,
      item: canPan ? undefined : selected, layer: node, handle: e.currentTarget, revision: s.revision,
    }
  }
  // Pointer coordinates never enter React or the database. Translate the
  // parent frame along board axes so the child rotation cannot skew a drag.
  function position(e: PointerEvent<HTMLElement>) {
    const d = drag.current
    if (!d || e.pointerId !== d.id) return
    const dx = (e.clientX - d.x) / d.side, dy = (e.clientY - d.y) / d.side
    const pose = d.item && move(d.item, dx, dy)
    const shifted = panBy(d.start, -dx, -dy)
    const x = d.item && pose ? pose.frame.cx - d.item.frame.cx : d.start.centreX - shifted.centreX
    const y = d.item && pose ? pose.frame.cy - d.item.frame.cy : d.start.centreY - shifted.centreY
    if (e.type === 'pointermove') {
      const translation = x * d.side + 'px ' + y * d.side + 'px'
      d.layer.style.translate = translation
      if (pose) {
        d.handle.style.translate = translation
        const parent = d.layer.parentElement!
        parent.toggleAttribute('data-guide-x', Math.abs(pose.frame.cx - 0.5) < .015)
        parent.toggleAttribute('data-guide-y', Math.abs(pose.frame.cy - 0.5) < .015)
      }
      return
    }
    drag.current = null
    clear(d)
    if (e.type !== 'pointerup' || (!x && !y) || d.revision !== s.revision) return
    if (pose) onMove?.(pose)
    else editView?.(shifted)
  }
  function keyboard(e: KeyboardEvent<HTMLButtonElement>) {
    if (!Object.hasOwn(directions, e.key) || drag.current) return
    e.preventDefault()
    const [x, y] = directions[e.key as keyof typeof directions]
    const step = e.shiftKey ? .1 : .01
    if (canPan) editView?.(panBy(view, step * x, step * y))
    else if (selected) onMove?.(move(selected, step * x, step * y))
  }
  const handlers = {
    onPointerDown: start, onPointerMove: position, onPointerUp: position,
    onPointerCancel: position, onLostPointerCapture: position,
  }
  const x = selected ? (selected.frame.cx - view.centreX) * view.zoom + .5 : 0
  const y = selected ? (selected.frame.cy - view.centreY) * view.zoom + .5 : 0
  return (
    <div className="vb-mat" data-editable={!!editView} data-pan={!!canPan}
      {...(canPan ? handlers : {})}>
      <div className="vb-square" style={panStyle(view)} ref={layer}>
        {items.map(item => {
          const { frame, rotationDeg } = item
          const media = item.kind === 'photo' && s.data.boardMedia.find(m => m.id === item.mediaId && m.ownerId === s.ownerId && !m.deletedAt)
          return (
            <div key={item.id} className="vb-frame" data-kind={item.kind} data-rotation={rotationDeg}
              ref={item === selected ? card : null} data-selected={item === selected}
              style={{
                width: percent(frame.width), height: percent(frame.height),
                left: percent(frame.cx - frame.width / 2), top: percent(frame.cy - frame.height / 2),
                transform: 'rotate(' + rotationDeg + 'deg)',
              }}
              onClick={editView && !canPan ? () => editView({ ...view, selectedItemId: item.id }) : undefined}>
              {item.kind === 'note'
                ? <span className="vb-copy" style={{ fontSize: Math.min(5, 70 * Math.sqrt(frame.width * frame.height / Math.max(1, item.text.length))) + 'cqw' }}>{item.text}</span>
                : media ? <Photo item={item} media={media} small={small} retry={retry} />
                  : <span className="vb-missing">{item.alt}</span>}
            </div>
          )
        })}
      </div>
      {editView && canPan && <button type="button" className="vb-grab" onKeyDown={keyboard}
        title="Drag or use arrow keys to pan" aria-label="Pan board with arrow keys or drag"><Hand aria-hidden size={20}/></button>}
      {editView && !canPan && selected && onMove && x >= 0 && x <= 1 && y >= 0 && y <= 1 &&
        <button type="button" className="vb-grab" {...handlers} onKeyDown={keyboard}
          title="Drag or use arrow keys to move" aria-label="Move selected layer with arrow keys or drag"
          style={{
            left: 'clamp(var(--half), ' + percent(x) + ', 100% - var(--half))',
            top: 'clamp(var(--half), ' + percent(y + selected.frame.height * view.zoom / 2) + ', 100% - var(--half))',
          }}>
          <Move aria-hidden size={20} />
        </button>}
    </div>
  )
}

function clear(d: Drag) {
  d.layer.style.removeProperty('translate')
  d.handle.style.removeProperty('translate')
  d.layer.parentElement?.removeAttribute('data-guide-x')
  d.layer.parentElement?.removeAttribute('data-guide-y')
}
