'use client'

import { useEffect, useRef, useState, type PointerEvent } from 'react'
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, RotateCcw, RotateCw,
  ArrowDownLeft, ArrowUpRight, Move, Scan,
} from 'lucide-react'
import { Sheet } from '@/ui/Sheet'
import type { BoardItem, BoardPhoto } from '@/types/planner'
import { clamp, degrees, localDelta, move, nameOf, resize } from './geometry'
import { useLocalUrl } from './Canvas'
import { preparePhoto, type ImageAsset } from './media'
import Canvas from './Canvas'
import { usePlanner } from '@/session/Provider'

export type Editing =
  | { kind: 'photo'; file: File }
  | { kind: 'note' }
  | { kind: 'edit'; item: BoardItem }

export function ContentSheet({ edit, close, save, abort }: {
  edit: Editing; close: () => void; abort: () => void
  save: (text: string, asset?: ImageAsset) => Promise<boolean>
}) {
  const item = edit.kind === 'edit' ? edit.item : null
  const photo = (item?.kind ?? edit.kind) === 'photo'
  const original = item ? nameOf(item) : ''
  const [text, setText] = useState(original)
  const [asset, setAsset] = useState<ImageAsset>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const alive = useRef(true)
  const busy = useRef(false)
  const url = useLocalUrl(asset?.bytes)
  useEffect(() => {
    let active = true
    alive.current = true
    if (edit.kind === 'photo') {
      void preparePhoto(edit.file).then(value => {
        if (active && alive.current) setAsset(value)
      }).catch(() => {
        if (active && alive.current) setError('This image could not be read. Choose a JPEG, PNG or WebP up to 64 MiB.')
      })
    }
    return () => { active = false; alive.current = false }
  }, [edit])
  const ready = text.trim().length > 0 && text.trim() !== original && (edit.kind !== 'photo' || !!asset)
  async function submit() {
    if (!ready || !alive.current || busy.current) return
    busy.current = true
    setPending(true)
    try {
      if (await save(text.trim(), asset)) {
        if (alive.current) close()
      } else if (alive.current) {
        setError('Could not save the change. Check available storage and reopen the latest board.')
      }
    } finally {
      busy.current = false
      if (alive.current) setPending(false)
    }
  }
  return (
    <Sheet title={item ? photo ? 'Edit description' : 'Edit note' : photo ? 'Add photo' : 'Add note'}
      dirty={text !== original} onDismiss={() => { alive.current = false; abort() }} onClose={close}
      footer={<button type="submit" form="board-content" className="btn primary vb-wide" disabled={!ready || pending}>
        {pending ? 'Saving…' : item ? 'Save changes' : photo ? 'Save photo' : 'Save note'}
      </button>}>
      <form id="board-content" className="stack" onSubmit={event => { event.preventDefault(); void submit() }}>
        {edit.kind === 'photo' && (
          url ? <div className="vb-upload" style={{ backgroundImage: 'url("' + url + '")' }} role="img" aria-label="Photo preview" />
            : !error && <p role="status">Preparing the photo on this device…</p>
        )}
        <label className="field">
          {photo ? 'Photo description' : 'Note text'}
          <textarea value={text} onChange={e => setText(e.target.value)}
            maxLength={photo ? 512 : 8192} required rows={photo ? 2 : 4} />
          {photo && <small className="muted">Describe what matters in this photo for screen reader users.</small>}
        </label>
        {asset && <small className="muted">{asset.widthPx} × {asset.heightPx} px · Location metadata removed</small>}
        {error && <p role="alert" className="error">{error}</p>}
      </form>
    </Sheet>
  )
}

const units = (value: number) => Number((value * 100).toFixed(4))

export function NumberField({ label, value, change, min = 0, max = 100, step = 'any' }: {
  label: string; value: number; change: (n: number) => void; min?: number; max?: number; step?: string
}) {
  const [input, setInput] = useState<string | null>(null)
  return (
    <label className="field">{label}
      <input type="number" min={min} max={max} step={step} required value={input ?? value}
        onBlur={event => { if (event.currentTarget.validity.valid) setInput(null) }}
        onChange={event => {
          const field = event.currentTarget
          setInput(field.value)
          if (field.validity.valid) change(field.valueAsNumber)
        }} />
    </label>
  )
}

function CropControl({ item, set }: { item: BoardPhoto; set: (item: BoardPhoto) => void }) {
  const { s } = usePlanner()
  const media = s.data.boardMedia.find(m => m.id === item.mediaId)!
  const crop = item.crop
  const update = (values: Partial<BoardPhoto['crop']>) => set({ ...item, crop: { ...crop, ...values } })
  const gesture = useRef<null | {pointer: number; x: number; y: number; initial: BoardPhoto; side: number}>(null)
  const scheduled = useRef(0)
  useEffect(() => {
    function cancel() {
      const current = gesture.current
      if (!current) return
      cancelAnimationFrame(scheduled.current)
      gesture.current = null
      set(current.initial)
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && gesture.current) {
        e.preventDefault()
        cancel()
      }
    }
    window.addEventListener('blur', cancel)
    window.addEventListener('resize', cancel)
    window.addEventListener('keydown', escape, true)
    return () => {
      cancelAnimationFrame(scheduled.current)
      gesture.current = null
      window.removeEventListener('blur', cancel)
      window.removeEventListener('resize', cancel)
      window.removeEventListener('keydown', escape, true)
    }
  }, [set])
  function reposition(event: PointerEvent<HTMLButtonElement>) {
    const d = gesture.current
    if (!d || d.pointer !== event.pointerId) return
    cancelAnimationFrame(scheduled.current)
    if (event.type !== 'pointermove') gesture.current = null
    if (event.type !== 'pointermove' && event.type !== 'pointerup') {
      set(d.initial)
      return
    }
    const { dx, dy } = localDelta((event.clientX - d.x) / d.side, (event.clientY - d.y) / d.side, d.initial.rotationDeg)
    const scale = Math.max(item.frame.width / media.widthPx, item.frame.height / media.heightPx) * d.initial.crop.zoom
    const align = () => update({
      focalX: clamp(d.initial.crop.focalX - dx / (media.widthPx * scale)),
      focalY: clamp(d.initial.crop.focalY - dy / (media.heightPx * scale)),
    })
    if (event.type === 'pointermove') scheduled.current = requestAnimationFrame(align)
    else align()
  }
  return (
    <>
      <div className="vb-fields vb-crop-fields">
        <NumberField label="Focal X (%)" value={units(crop.focalX)} change={v => update({ focalX: v / 100 })}/>
        <NumberField label="Focal Y (%)" value={units(crop.focalY)} change={v => update({ focalY: v / 100 })}/>
        <NumberField label="Crop zoom (×)" value={crop.zoom} min={1} max={8} change={zoom => update({ zoom })}/>
      </div>
      <div className="vb-tools vb-nudges" role="group" aria-label="Shift the photo inside its frame">
        <button type="button" className="icon-btn" aria-label="Shift crop left"
          onClick={() => update({ focalX: clamp(crop.focalX - .05) })}><ArrowLeft size={18}/></button>
        <button type="button" className="icon-btn" aria-label="Shift crop right"
          onClick={() => update({ focalX: clamp(crop.focalX + .05) })}><ArrowRight size={18}/></button>
        <button type="button" className="icon-btn" aria-label="Shift crop up"
          onClick={() => update({ focalY: clamp(crop.focalY - .05) })}><ArrowUp size={18}/></button>
        <button type="button" className="icon-btn" aria-label="Shift crop down"
          onClick={() => update({ focalY: clamp(crop.focalY + .05) })}><ArrowDown size={18}/></button>
      </div>
      <div className="vb-tools">
        <button type="button" className="btn" onClick={() => update({ zoom: Math.max(crop.zoom, 2), focalX: 0, focalY: 0 })}>
          <ArrowUpRight className="vb-nw" size={18} aria-hidden/>Upper left
        </button>
        <button type="button" className="btn" onClick={() => update({ zoom: 1, focalX: .5, focalY: .5 })}>
          <Scan size={18} aria-hidden/>Reset crop
        </button>
      </div>
      <div className="vb-tools">
        <button type="button" className="btn vb-crop-grip"
          onPointerDown={e => {
            if (!e.isPrimary || e.button !== 0 || gesture.current) return
            const side = e.currentTarget.form!.querySelector('.vb-square')!.getBoundingClientRect().width
            e.currentTarget.setPointerCapture(e.pointerId)
            gesture.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, initial: item, side }
          }}
          onPointerMove={reposition} onPointerUp={reposition} onPointerCancel={reposition} onLostPointerCapture={reposition}
          onKeyDown={e => {
            if (e.key === 'ArrowUp') update({ focalY: clamp(crop.focalY - .05) })
            else if (e.key === 'ArrowDown') update({ focalY: clamp(crop.focalY + .05) })
            else if (e.key === 'ArrowLeft') update({ focalX: clamp(crop.focalX - .05) })
            else if (e.key === 'ArrowRight') update({ focalX: clamp(crop.focalX + .05) })
            else return
            e.preventDefault()
          }}>
          <Move size={18} aria-hidden/>Drag to reposition
        </button>
      </div>
      <small className="muted">Crop from 1× to 8×. Only this placement changes. Other copies keep their own crops.</small>
    </>
  )
}

export function PoseSheet({ item, close, save, cropOnly, abort }: {
  item: BoardItem; close: () => void; save: (pose: BoardItem) => Promise<boolean>; cropOnly: boolean; abort: () => void
}) {
  const [draft, set] = useState(item)
  const [error, fail] = useState(false)
  const busy = useRef(false)
  const stale = useRef(false)
  const changed = JSON.stringify(item) !== JSON.stringify(draft)
  const frame = draft.frame
  const enlarge = (factor: number) => set({ ...draft, frame: resize(frame, factor) })
  const tilt = (deg: number) => set({ ...draft, rotationDeg: degrees(deg) })
  return (
    <Sheet title={cropOnly ? 'Crop photo' : 'Position and tilt'} onClose={close}
      dirty={changed} onDismiss={() => { stale.current = true; abort() }}
      footer={<button type="submit" className="btn primary vb-wide" form="vb-pose" disabled={!changed}>
        {cropOnly ? 'Apply crop' : 'Apply position'}
      </button>}>
      <form id="vb-pose" className="stack" onSubmit={async e => {
        e.preventDefault()
        if (busy.current || !changed || stale.current) return
        busy.current = true
        try {
          const ok = await save(draft)
          if (stale.current) return
          if (ok) close()
          else fail(true)
        } finally { busy.current = false }
      }}>
        <div className="vb-edit-preview"><Canvas items={[draft]}/></div>
        {cropOnly && draft.kind === 'photo' ? <CropControl item={draft} set={set}/> : <>
          <div className="vb-fields">
            <NumberField label="Centre X (%)" value={units(frame.cx)} change={v => set({ ...draft, frame: { ...frame, cx: v / 100 } })}/>
            <NumberField label="Centre Y (%)" value={units(frame.cy)} change={v => set({ ...draft, frame: { ...frame, cy: v / 100 } })}/>
          </div>
          <div className="vb-tools vb-nudges" role="group" aria-label="Move the layer">
            <button type="button" className="icon-btn" aria-label="Nudge left" onClick={() => set(move(draft, -.01, 0))}><ArrowLeft size={20}/></button>
            <button type="button" className="icon-btn" aria-label="Nudge right" onClick={() => set(move(draft, .01, 0))}><ArrowRight size={20}/></button>
            <button type="button" className="icon-btn" aria-label="Nudge up" onClick={() => set(move(draft, 0, -.01))}><ArrowUp size={20}/></button>
            <button type="button" className="icon-btn" aria-label="Nudge down" onClick={() => set(move(draft, 0, .01))}><ArrowDown size={20}/></button>
          </div>
          <div className="vb-fields">
            <NumberField label="Width (%)" value={units(frame.width)} min={100 / 1024}
              max={Math.min(100, 100 * frame.width / frame.height)} change={v => enlarge(v / 100 / frame.width)} />
            <NumberField label="Tilt (°)" step="1" min={-360} max={360} value={draft.rotationDeg} change={tilt}/>
          </div>
          <div className="vb-tools vb-nudges" role="group" aria-label="Resize and rotate the layer">
            <button type="button" className="icon-btn" aria-label="Shrink" onClick={() => enlarge(.9)}><ArrowDownLeft size={20}/></button>
            <button type="button" className="icon-btn" aria-label="Enlarge" onClick={() => enlarge(1.1)}><ArrowUpRight size={20}/></button>
            <button type="button" className="icon-btn" aria-label="Rotate left one degree" onClick={() => tilt(draft.rotationDeg - 1)}><RotateCcw size={20}/></button>
            <button type="button" className="icon-btn" aria-label="Rotate right one degree" onClick={() => tilt(draft.rotationDeg + 1)}><RotateCw size={20}/></button>
          </div>
          <small className="muted">Use the arrows to move by 1%. Resizing keeps proportions locked.</small>
        </>}
        {error && <p className="error" role="alert">Could not save this change. Check the latest layout and available storage.</p>}
      </form>
    </Sheet>
  )
}
