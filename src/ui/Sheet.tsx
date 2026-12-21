'use client'
import { retireLayer, layerRetiring } from '@/shell/navigation'
import { useId, useLayoutEffect, useRef, type ReactNode, type SyntheticEvent } from 'react'
import { animate } from 'motion'
import { X } from 'lucide-react'
import { sheetSpring, sheetClose } from './motion'
type Props = {
  title: string
  onClose: () => void
  dirty?: boolean
  wide?: boolean
  footer?: ReactNode
  leading?: ReactNode
  onDismiss?: () => void
  children: ReactNode
}
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches
// The sole history marker identifies a disposable UI layer. No input, record ID or date is pushed.
const stack: HTMLDialogElement[] = []
/** Inert suppresses hit testing, but cannot retract an already queued
 * activation. Capture it on its own layer before React dispatches to a child.
 * Never swallow an event belonging to an active nested dialog. */
const lifetimes = new WeakMap<HTMLDialogElement,AbortController>()
export function sheetLifetime(){
  const active=stack.at(-1)
  return active ? lifetimes.get(active)?.signal : undefined
}
export function isActiveSheet(target: Element | null) {
  const layer = target?.closest('dialog')
  return !!layer?.open && layer.isConnected && !layer.inert &&
    layer.dataset.closing !== 'true' && stack.at(-1) === layer
}
function guardActivation(event: SyntheticEvent<HTMLDialogElement>) {
  const { target, currentTarget } = event
  if (!(target instanceof Element) || target.closest('dialog') !== currentTarget) return
  if (isActiveSheet(target) && !target.closest('[inert]')) return
  event.preventDefault()
  event.stopPropagation()
}
export function Sheet({ title, leading, onDismiss, onClose, dirty = false, wide, footer, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const label = useId()
  const close = useRef<() => void>(() => undefined)
  const options = useRef({ onClose, dirty, onDismiss })
  useLayoutEffect(() => {
    options.current = { onClose, dirty, onDismiss }
  })
  useLayoutEffect(() => {
    const el = ref.current!
    const prior = document.activeElement as HTMLElement | null
    const scroll = window.scrollY
    const oldStyle = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    el.inert = false
    delete el.dataset.closing
    el.showModal()
    stack.push(el)
    const life=new AbortController()
    lifetimes.set(el,life)
    let timeout: number | undefined
    let live = true,
      closing = false,
      consumed = false,
      ready = false
    const push = () => {
      history.pushState({ layer: true }, '', location.href)
      ready = true
    }
    // Defer the marker until after React's development-only effect rehearsal.
    queueMicrotask(() => {
      if (live) push()
    })
    const viewport = window.visualViewport
    let reposition = 0
    function ensureEditingSpace() {
      cancelAnimationFrame(reposition)
      reposition = requestAnimationFrame(() => {
        const field = document.activeElement
        if (!live || !(field instanceof HTMLElement) || !el.contains(field) ||
          !field.matches('input, textarea, select, [contenteditable]')) return
        const body = field.closest('.sheet-body, .sheet-foot')
        if (!body) return
        const rect = field.getBoundingClientRect()
        const bounds = body.getBoundingClientRect()
        if (rect.top < bounds.top || rect.bottom > bounds.bottom)
          field.scrollIntoView({block: 'center', inline: 'nearest', behavior: 'instant'})
      })
    }
    function resize() {
      if (!viewport || viewport.scale !== 1) return
      el.style.setProperty('--usable-height', viewport.height + 'px')
      el.style.setProperty('--viewport-top', viewport.offsetTop + 'px')
      el.style.setProperty('--viewport-bottom',
        Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + 'px')
      ensureEditingSpace()
    }
    resize()
    el.addEventListener('focusin', ensureEditingSpace)
    viewport?.addEventListener('resize', resize)
    viewport?.addEventListener('scroll', resize)

    // The handle alone owns drag. Keep pixel transforms outside React's render loop.
    // The layout editor has draggable targets on arrival. Keep those slots
    // stationary while it fades in, including on a slow or interrupted frame.
    let transition = reduced() ? null : el.querySelector('.arrange-list')
      ? animate(el, { opacity: [0.35, 1] }, { duration: .14 })
      : animate(el, { y: [Math.min(120, el.offsetHeight * .32), 0], opacity: [0.35, 1] }, sheetSpring)
    let pointer: number | null = null, origin = 0, previous = 0, lastTime = 0, speed = 0, delta = 0
    const grip = el.querySelector<HTMLElement>('.grip')!
    function settle() {
      transition?.stop()
      if (reduced()) {
        el.style.transform = 'none'
        el.style.opacity = '1'
      } else {
        transition = animate(el, { y: [delta, 0], opacity: 1 }, { ...sheetSpring, velocity: Math.max(-500, Math.min(0, speed)) })
      }
    }
    function down(e: PointerEvent) {
      if (!e.isPrimary || e.button !== 0 || closing || pointer !== null || stack.at(-1) !== el) return
      const transform = getComputedStyle(el).transform
      const y = transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42
      transition?.stop()
      delta = y
      pointer = e.pointerId
      origin = e.clientY - y
      previous = e.clientY
      speed = 0
      lastTime = e.timeStamp
      grip.setPointerCapture(pointer)
    }
    function drag(e: PointerEvent) {
      if (pointer !== e.pointerId || closing) return
      const dt = e.timeStamp - lastTime
      if (dt > 0) speed = Math.min(1600, Math.max(-1600, (e.clientY - previous) * 1000 / dt))
      lastTime = e.timeStamp
      previous = e.clientY
      const dy = e.clientY - origin
      delta = dy >= 0 ? dy : dy / (2 + Math.abs(dy) / 16)
      if (!reduced()) el.style.transform = 'translateY(' + delta + 'px)'
      el.style.opacity = '1'
    }
    function release(e: PointerEvent) {
      if (pointer !== e.pointerId) return
      pointer = null
      if (closing) return
      if (e.timeStamp - lastTime > 80) speed = 0
      if (e.type === 'pointerup' && delta > 10 && speed >= -100 &&
        (delta > Math.min(140, el.offsetHeight * .32) || delta + speed * .15 > el.offsetHeight * .3)) {
        request()
      } else settle()
    }
    function cancel() {
      if (pointer === null || closing) return
      pointer = null
      settle()
    }
    grip.addEventListener('pointerdown', down)
    grip.addEventListener('pointermove', drag)
    grip.addEventListener('pointerup', release)
    grip.addEventListener('pointercancel', release)
    grip.addEventListener('lostpointercapture', release)
    window.addEventListener('blur', cancel)
    window.addEventListener('resize', cancel)
    function request(back = false) {
      if (closing || !live || stack.at(-1) !== el) return
      if (options.current.dirty && !window.confirm('Discard unsaved changes?')) {
        settle()
        if (back) push()
        return
      }
      closing = true
      life.abort()
      // Retire before any callback, animation or focus transfer, even in still mode.
      el.dataset.closing = 'true'
      el.inert = true
      options.current.onDismiss?.()
      consumed = back
      transition?.stop()
      if (reduced()) options.current.onClose()
      else {
        // Also dismiss when the platform interrupts the compositor animation.
        let done = false
        const finish = () => {
          if (live && !done) {
            done = true
            options.current.onClose()
          }
        }
        timeout = window.setTimeout(finish, 220)
        const transform = getComputedStyle(el).transform
        const offset = transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42
        transition = animate(el, { y: [offset, offset + 64], opacity: 0 }, sheetClose)
        transition.then(finish)
      }
    }
    close.current = () => request()
    function onBack() {
      if (layerRetiring() || stack.at(-1) !== el) return
      if (closing) {
        consumed = true
        return
      }
      request(true)
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented && stack.at(-1) === el) {
        event.preventDefault()
        request()
      }
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('popstate', onBack)
    return () => {
      life.abort()
      live = false
      cancelAnimationFrame(reposition)
      el.removeEventListener('focusin', ensureEditingSpace)
      viewport?.removeEventListener('resize', resize)
      viewport?.removeEventListener('scroll', resize)
      window.removeEventListener('blur', cancel)
      window.removeEventListener('resize', cancel)
      grip.removeEventListener('pointerdown', down)
      grip.removeEventListener('pointermove', drag)
      grip.removeEventListener('pointerup', release)
      grip.removeEventListener('pointercancel', release)
      grip.removeEventListener('lostpointercapture', release)
      clearTimeout(timeout)
      window.removeEventListener('popstate', onBack)
      window.removeEventListener('keydown', escape)
      transition?.stop()
      stack.splice(stack.indexOf(el), 1)
      el.close()
      document.body.style.overflow = oldStyle
      if (!consumed && ready && history.state?.layer) retireLayer()
      if (prior?.isConnected) prior.focus({ preventScroll: true })
      window.scrollTo(0, scroll)
    }
  }, [])
  return (
    <dialog
      className={'sheet' + (wide ? ' wide' : '')}
      ref={ref}
      aria-labelledby={label}
      data-dirty={dirty}
      onClickCapture={guardActivation}
      onSubmitCapture={guardActivation}
      onPointerDownCapture={guardActivation}
      onPointerUpCapture={guardActivation}
      onKeyDownCapture={guardActivation}
      onKeyUpCapture={guardActivation}
      onCancel={(e) => {
        e.preventDefault()
        close.current()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect()
          if (e.clientY < r.top || e.clientX < r.left || e.clientX > r.right || e.clientY > r.bottom)
            close.current()
        }
      }}
    >
      <div className="sheet-head">
        <div className="grip" aria-hidden />
        {leading}
        <h2 id={label}>{title}</h2>
        <button type="button" className="icon-btn" aria-label="Close" onClick={() => close.current()}>
          <X size={21} />
        </button>
      </div>
      <div className="sheet-body">{children}</div>
      {footer && <div className="sheet-foot">{footer}</div>}
    </dialog>
  )
}
