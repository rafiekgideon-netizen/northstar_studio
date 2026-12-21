'use client'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronLeft, ChevronRight, Copy, Crop, Grid2x2,
  Hand, ImagePlus, Layers, Maximize, Minus, NotebookPen, Pencil, Plus, Scan, SlidersHorizontal, Trash2,
} from 'lucide-react'
import { usePlanner } from '@/session/Provider'
import { identity, row } from '@/session/model'
import type { BoardItem, BoardMedia, BoardViewport } from '@/types/planner'
import { validateBoardBytes, validateBoardViewport } from '@/contract/board'
import { Sheet } from '@/ui/Sheet'
import { navigate } from '@/shell/navigation'
import { jump, monthOf, months, type Period } from '../plan/indexing'
import Canvas, { fit, panBy, sampleMedia, sampleViews, type View } from './Canvas'
import { ContentSheet, NumberField, PoseSheet, type Editing } from './Editor'
import { changeItems, clamp, fillLayout, move, nameOf, shiftLayer, sorted } from './geometry'
import type { ImageAsset } from './media'
import './board.css'

export function MonthBoard({ period }: { period: Period }) {
  const { s } = usePlanner()
  const items = sorted(s.data.boardItems, period.key)
  // Render directly from current placements. A changed layer or source digest
  // retires every in-flight thumbnail for the previous composition.
  const source = JSON.stringify(['month-v1', period.key, items.map(i => [
    i.id, i.revision, i.kind === 'photo' ? s.data.boardMedia.find(m => m.id === i.mediaId)?.sha256 : null,
  ])])
  return (
    <button className="vb-month" data-open-board={period.key}
      onClick={() => navigate('/board')} aria-label={'Open ' + period.name + ' Vision Board'}>
      <span className="vb-thumb" aria-hidden>
        {items.length ? <Canvas items={items} key={source} small retry={s.revision}/> : <Layers size={20}/>}
      </span>
      <span><strong>Vision Board</strong>
        <small>{items.length ? period.name + ' · ' + items.length + (items.length === 1 ? ' layer' : ' layers') : 'Add a note or photo for ' + period.name}</small>
      </span>
      <ChevronRight size={18} aria-hidden/>
    </button>
  )
}

type Modal =
  | Editing
  | { kind: 'pose' | 'crop'; item: BoardItem }
  | { kind: 'fill'; layout: BoardItem[] }
  | { kind: 'preview' }
type Review = { form: Modal; revision: number }

// Distinguish a direct /board launch from navigation from an active calendar.
// The only persisted selection comes from this owner's device-local viewports.
const opened = new WeakSet<object>()
export default function Board() {
  const { s, durable, selectDate, notify } = usePlanner()
  const { ownerId, date } = s
  const [resuming, setResuming] = useState(() => {
    if (!durable || s.demo || opened.has(durable) || date !== s.today || typeof window === 'undefined') return false
    const entry = performance.getEntriesByType('navigation')[0]
    return !!entry && new URL(entry.name).pathname === '/board'
  })
  useEffect(() => {
    if (!durable) return
    opened.add(durable)
    if (!resuming) return
    let active = true
    const { db } = durable
    void db.transaction('r', [db.workspaces, db.boardViewports], async () => {
      await db.assertReady(ownerId)
      return db.boardViewports.where('ownerId').equals(ownerId).sortBy('updatedAt')
    }).then(views => {
      const last = views.at(-1)
      if (!active || !last || last.ownerId !== ownerId || durable.getSnapshot().date !== date) return
      validateBoardViewport(last)
      selectDate(jump(date, Number(last.month.slice(-2)) - 1))
    }).catch(() => {
      if (active) notify('Could not reopen the previous month. Choose a month to continue.')
    }).finally(() => { if (active) setResuming(false) })
    return () => { active = false }
  }, [date, durable, notify, ownerId, resuming, selectDate])
  if (resuming && durable) return <p role="status">Opening your board…</p>
  const period = monthOf(s.date)
  return <Studio key={period.key} period={period}/>
}

function Studio({ period }: { period: Period }) {
  const { s, selectDate, commit, notify, durable } = usePlanner()
  const { ownerId, demo } = s
  const [review, setReview] = useState<Review>()
  const [view, setView] = useState<View>(fit)
  const [pan, setPan] = useState(false)
  const [retry, setRetry] = useState(0)
  const [fillError, setFillError] = useState(false)
  const moved = useRef(false)
  const writing = useRef<AbortController | null>(null)
  const abort = () => { writing.current?.abort() }
  useEffect(() => () => abort(), [])
  const picker = useRef<HTMLInputElement>(null)
  const layerHeading = useRef<HTMLHeadingElement>(null)
  const items = sorted(s.data.boardItems, period.key)
  const activeIndex = items.findIndex(i => i.id === view.selectedItemId)
  const active = items[activeIndex]
  const readOnly = s.phase === 'review'
  const form = review?.form
  const modal = (form: Modal) => { setReview({ form, revision: s.revision }); setFillError(false) }
  const close = () => setReview(undefined)
  const month = period.key

  useEffect(() => {
    let live = true
    async function restore() {
      const prior = demo ? sampleViews.get(selectDate)?.get(month)
        : await durable?.db.readOwned(ownerId, 'boardViewports', month)
      if (!live || moved.current) return
      if (prior) {
        if (prior.ownerId !== ownerId || prior.month !== month) return
        validateBoardViewport(prior)
        const { centreX, centreY, zoom, selectedItemId } = prior
        const valid = !durable || durable.getSnapshot().data.boardItems.some(i =>
          i.ownerId === ownerId && i.id === selectedItemId && !i.deletedAt && i.month === month)
        setView(panBy({ centreX, centreY, zoom, selectedItemId: valid ? selectedItemId : null }, 0, 0))
      }
      if (durable && !demo) {
        const state = durable.getSnapshot()
        const current = { ...row(state, month), ...fit, ...prior, updatedAt: new Date().toISOString(), month }
        await durable.saveViewport(current)
      }
    }
    void restore().catch(() => { if (live) notify('View reset to Fit. Your board is unchanged.') })
    return () => { live = false }
  }, [durable, ownerId, month, selectDate, demo, notify])

  function changeView(next: View) {
    moved.current = true
    setView(next)
    if (next.zoom <= 1) setPan(false)
    const viewport: BoardViewport = { ...row(s, month), ...next, month, updatedAt: new Date().toISOString() }
    validateBoardViewport(viewport)
    if (demo) {
      const cache = sampleViews.get(selectDate) ?? new Map<string, BoardViewport>()
      cache.set(month, viewport)
      sampleViews.set(selectDate, cache)
    } else if (durable) {
      void durable.saveViewport(viewport).catch(() => notify('Could not remember the view. Your layout is unchanged.'))
    }
  }

  function select(id: string | null) {
    const next = items.find(i => i.id === id)
    setPan(false)
    const centred = next && view.zoom > 1 ? { centreX: next.frame.cx, centreY: next.frame.cy } : {}
    changeView(panBy({ ...view, selectedItemId: id, ...centred }, 0, 0))
  }

  function zoomBy(delta: number) {
    changeView(panBy({ ...view, zoom: clamp(view.zoom + delta, .5, 2) }, 0, 0))
  }
  async function revise(label: string, poses: BoardItem[], expectedRevision = s.revision) {
    if (!poses.length || readOnly || writing.current) return false
    const ids = new Set(poses.map(item => item.id))
    const old = items.filter(item => ids.has(item.id))
    const opId = identity()
    const controller = writing.current = new AbortController()
    try {
      return await commit(label, draft => changeItems(draft, poses), {
        opId, signal: controller.signal, expectedRevision, undo: draft => changeItems(draft, old, opId),
      })
    } finally {
      writing.current = null
    }
  }

  async function add(text: string, asset?: ImageAsset, copy?: BoardItem) {
    if (readOnly || writing.current) return false
    const opId = identity(), id = identity()
    const base = { ...row(s, id), lastOpId: opId, month, rotationDeg: 0, layer: (items.at(-1)?.layer ?? -1) + 1 }
    const cx = [.5, .36, .64][items.length % 3]
    const cy = [.5, .64, .36][items.length % 3]
    const mediaRow = { ...row(s), lastOpId: opId }
    const media: BoardMedia | null = asset && {
      ...mediaRow, mime: asset.mime, widthPx: asset.widthPx, heightPx: asset.heightPx,
      byteLength: asset.bytes.size, sha256: asset.sha256,
      privatePath: durable?.db.workspace.mode === 'linked'
        ? ownerId + '/' + mediaRow.id + (asset.mime === 'image/webp' ? '.webp' : '.jpg') : null,
    } || null
    const files = asset && {
      full: { ...mediaRow, bytes: asset.bytes },
      thumbnail: { ...mediaRow, ...asset.thumb },
    }
    if (media && files) validateBoardBytes(media, files.full, files.thumbnail)
    const item: BoardItem = copy ? {
      ...move(copy, copy.frame.cx > .85 ? -.07 : .07, copy.frame.cy > .85 ? -.07 : .07),
      ...base, rotationDeg: copy.rotationDeg,
    } : media ? {
      ...base, kind: 'photo', alt: text, mediaId: media.id, crop: { focalX: .5, focalY: .5, zoom: 1 },
      frame: {
        cx, cy, width: clamp(.62 * media.widthPx / media.heightPx, 1 / 1024, .62),
        height: clamp(.62 * media.heightPx / media.widthPx, 1 / 1024, .62),
      },
    } : {
      ...base, kind: 'note', text, frame: { cx, cy, width: .56, height: .32 },
    }
    const controller = writing.current = new AbortController()
    try {
      const ok = await commit(copy ? 'Layer duplicated' : media ? 'Photo added' : 'Note added', draft => {
        if (draft.ownerId !== ownerId || !draft.date.startsWith(month)) throw new Error('Reopen this month and try again.')
        if (media) draft.data.boardMedia.push(media)
        draft.data.boardItems.push(item)
      }, {
        opId, signal: controller.signal, expectedRevision: review?.revision ?? s.revision, media: files,
        undo: draft => changeItems(draft, [{ ...item, deletedAt: draft.now }], opId),
      })
      if (ok && !controller.signal.aborted) {
        if (demo && files) {
          const cache = sampleMedia.get(selectDate) ?? new Map<string, { full: Blob; small: Blob }>()
          cache.set(mediaRow.id, { full: files.full.bytes, small: files.thumbnail.bytes })
          sampleMedia.set(selectDate, cache)
          setRetry(v => v + 1)
        }
        changeView(panBy({ ...view, centreX: item.frame.cx, centreY: item.frame.cy, selectedItemId: id }, 0, 0))
        setPan(false)
      }
      return ok
    } finally { writing.current = null }
  }

  const save = (text: string, asset?: ImageAsset) => {
    if (form?.kind !== 'edit') return add(text, asset)
    const item = form.item
    return revise(item.kind === 'photo' ? 'Description saved' : 'Note saved',
      [item.kind === 'photo' ? { ...item, alt: text } : { ...item, text }], review?.revision)
  }
  const activeText = active && nameOf(active)
  return (
    <div className="stack vb-studio">
      <div className="between vb-header">
        <h1>Vision Board</h1>
        <div className="vb-month-picker">
          <button className="icon-btn" aria-label="Previous month" disabled={!period.i}
            onClick={() => selectDate(jump(s.date, period.i - 1))}><ChevronLeft size={20}/></button>
          <select aria-label="Board month" value={period.i} onChange={event => selectDate(jump(s.date, Number(event.target.value)))}>
            {months.map(m => <option key={m.key} value={m.i}>{m.name} 2027</option>)}
          </select>
          <button className="icon-btn" aria-label="Next month" disabled={period.i === 11}
            onClick={() => selectDate(jump(s.date, period.i + 1))}><ChevronRight size={20}/></button>
        </div>
      </div>

      <div className="vb-workbench">
        <section className="stack vb-stage" aria-label={period.name + ' canvas'}>
          <div className="vb-tools vb-create">
            {!readOnly && <>
              <input ref={picker} type="file" hidden accept="image/jpeg,image/webp,image/png" aria-label="Choose photo"
                onChange={e => {
                  const file = e.currentTarget.files?.[0]
                  e.currentTarget.value = ''
                  if (file) modal({ kind: 'photo', file })
                }}/>
              <button className="btn primary" onClick={() => picker.current?.click()}>
                <ImagePlus size={19} aria-hidden/>Add photo
              </button>
              <button className="btn" onClick={() => modal({ kind: 'note' })}>
                <NotebookPen size={19} aria-hidden/>Add note
              </button>
            </>}
            {items.length > 0 && <button className="icon-btn vb-show-layers" aria-label="Go to layers" title="Go to layers"
              onClick={() => {
                layerHeading.current?.focus({ preventScroll: true })
                layerHeading.current?.scrollIntoView({ block: 'start', behavior: 'instant' })
              }}><Layers size={20}/></button>}
            {items.length > 0 && <button className="icon-btn" title="Full-screen preview" aria-label="Full-screen preview"
              onClick={() => modal({ kind: 'preview' })}><Maximize size={20}/></button>}
          </div>

          <div className="vb-holder">
            <Canvas items={items} view={view} editView={changeView} pan={pan} retry={retry}
              onMove={readOnly ? undefined : pose => void revise('Layer moved', [pose])}/>
            {items.length === 0 && (
              <div className="vb-empty">
                <h2>{period.name} is blank</h2>
                {!readOnly && <p>Start with a photo or note. Drag the move handle to position it, or use the arrow keys.</p>}
              </div>
            )}
          </div>
          {items.length > 0 && <div className="vb-tools vb-zoom" role="group" aria-label="Canvas view">
            <div className="vb-magnify">
              <button className="icon-btn" aria-label="Zoom out" disabled={view.zoom <= .5} onClick={() => zoomBy(-.25)}><Minus size={18}/></button>
              <span className="mono">{Math.round(view.zoom * 100)}%</span>
              <button className="icon-btn" aria-label="Zoom in" disabled={view.zoom >= 2} onClick={() => zoomBy(.25)}><Plus size={18}/></button>
            </div>
            <button className="btn ghost" onClick={() => changeView({ ...fit, selectedItemId: view.selectedItemId })}>
              <Scan size={18} aria-hidden/>Fit
            </button>
            <button className="btn ghost" title="Pan when zoomed in" aria-label="Pan board" disabled={view.zoom <= 1} aria-pressed={pan && view.zoom > 1}
              onClick={() => setPan(!pan)}><Hand size={19} aria-hidden/>Pan</button>
          </div>}
          {pan && <div className="vb-fields">
            <NumberField label="Pan X (%)" value={Number((view.centreX * 100).toFixed(2))}
              change={v => changeView(panBy({ ...view, centreX: v / 100 }, 0, 0))} />
            <NumberField label="Pan Y (%)" value={Number((view.centreY * 100).toFixed(2))}
              change={v => changeView(panBy({ ...view, centreY: v / 100 }, 0, 0))} />
          </div>}
          {pan && <div className="vb-tools">
            <button className="icon-btn" aria-label="Pan left" onClick={() => changeView(panBy(view, -.1, 0))}><ArrowLeft size={18}/></button>
            <button className="icon-btn" aria-label="Pan right" onClick={() => changeView(panBy(view, .1, 0))}><ArrowRight size={18}/></button>
            <button className="icon-btn" aria-label="Pan up" onClick={() => changeView(panBy(view, 0, -.1))}><ArrowUp size={18}/></button>
            <button className="icon-btn" aria-label="Pan down" onClick={() => changeView(panBy(view, 0, .1))}><ArrowDown size={18}/></button>
          </div>}
        </section>
        <section className="vb-tray stack" aria-label="Board tools">
          {readOnly && <p className="muted">2027 is in review. Explore your saved layout.</p>}
          {!!active && <div className="stack vb-selected">
            <div className="between vb-layer-title">
              <h2>{active.kind === 'photo' ? 'Photo' : 'Note'}</h2>
              <span className="mono">Layer {activeIndex + 1} · Tilt {active.rotationDeg}°</span>
            </div>
            <p className="vb-text">{activeText}</p>
            {!readOnly && <>
              <div className="vb-tools">
                <button className="btn" onClick={() => modal({ kind: 'edit', item: active })}>
                  <Pencil size={17} aria-hidden/>{active.kind === 'note' ? 'Edit note' : 'Edit description'}
                </button>
                <button className="btn" onClick={() => modal({ kind: 'pose', item: active })}>
                  <SlidersHorizontal size={17} aria-hidden/>Position and tilt
                </button>
                {active.kind === 'photo' && <button className="btn" onClick={() => modal({ kind: 'crop', item: active })}>
                  <Crop size={17} aria-hidden/>Crop
                </button>}
              </div>
              <div className="vb-tools">
                <button className="btn ghost" onClick={() => void add('', undefined, active)}><Copy size={17} aria-hidden/>Duplicate</button>
                <button className="btn danger ghost" onClick={() => void revise('Layer removed', [{ ...active, deletedAt: s.now }])}>
                  <Trash2 size={17} aria-hidden/>Remove
                </button>
              </div>
            </>}
          </div>}
          {items.length > 0 && <div className="vb-layers stack">
            <div className="between">
              <h2 ref={layerHeading} tabIndex={-1}>Layers</h2>
              {!readOnly && <button className="btn ghost" onClick={() => modal({ kind: 'fill', layout: fillLayout(items) })}>
                <Grid2x2 size={18} aria-hidden/>Fill Board
              </button>}
            </div>
            <ol aria-label="Layers from front to back">
              {items.slice().reverse().map((item, i) =>
                <li key={item.id}>
                  <button className="vb-layer" aria-pressed={item.id === active?.id} onClick={() => select(item.id)}>
                    <span className="mono" aria-hidden>{items.length - i}</span>
                    {item.kind === 'note' ? <NotebookPen size={18} aria-hidden/> : <ImagePlus size={18} aria-hidden/>}
                    <span>{nameOf(item)}</span>
                  </button>
                  {!readOnly && item === active && items.length > 1 && <div className="vb-tools">
                    <button className="btn ghost" disabled={activeIndex === items.length - 1}
                      onClick={() => void revise('Layer moved forward', shiftLayer(items, activeIndex, 1))}>
                      <ArrowUp size={16} aria-hidden/>Forward
                    </button>
                    <button className="btn ghost" disabled={activeIndex === 0}
                      onClick={() => void revise('Layer moved back', shiftLayer(items, activeIndex, -1))}>
                      <ArrowDown size={16} aria-hidden/>Backward
                    </button>
                  </div>}
                </li>)}
            </ol>
          </div>}
          {items.some(item => item.kind === 'photo') && <div className="vb-retry">
            <p className="error" role="status">A photo is missing on this device. Its position and crop are safe.</p>
            <button className="btn" onClick={() => setRetry(v => v + 1)}>Retry photos</button>
          </div>}
          <button className="btn ghost" onClick={() => navigate('/plan/month')}>Open {period.name} in Plan<ChevronRight size={18} aria-hidden/></button>
        </section>
      </div>
      {form && (form.kind === 'note' || form.kind === 'photo' || form.kind === 'edit') &&
        <ContentSheet edit={form} abort={abort} close={close} save={save}/>}
      {form && (form.kind === 'pose' || form.kind === 'crop') &&
        <PoseSheet item={form.item} abort={abort} cropOnly={form.kind === 'crop'} close={close}
          save={pose => revise(form.kind === 'crop' ? 'Crop saved' : 'Position saved', [pose], review?.revision)}/>}
      {form?.kind === 'preview' && <Sheet title={period.name + ' preview'} onClose={close}>
        <div className="vb-fullscreen"><Canvas items={items}/></div>
      </Sheet>}
      {form?.kind === 'fill' && <Sheet title="Fill Board preview" onClose={close} onDismiss={abort}
        footer={<button className="btn primary vb-wide" disabled={s.revision !== review?.revision}
          onClick={async () => {
            if (writing.current) return
            if (await revise('Board arranged', form.layout, review?.revision)) close()
            else setFillError(true)
          }}>Apply layout</button>}>
        <div className="stack">
          <p>Line up all {form.layout.length} layers and reset their tilt. Photos, crops and notes stay the same.</p>
          <Canvas items={form.layout}/>
          {s.revision !== review?.revision && <p role="alert" className="error">The board changed. Close this preview and check the latest layout.</p>}
          {fillError && <p role="alert" className="error">Layout unchanged. Check available storage and try again.</p>}
        </div>
      </Sheet>}
    </div>
  )
}
