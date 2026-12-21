/** Client-only, presentation-only. Mount on a stable, decorative portrait element. */
export type NodeReceipt = Readonly<{
  opId: string
  status: 'committed' | 'duplicate'
  feedback: 'check' | 'neutral' | 'paid'
}>

export type NodeMotionEvent =
  | { state: 'READY' | 'INPUT' | 'PROCESSING' | 'CLARIFY' | 'ERROR' }
  | { state: 'SUGGEST'; optionBelow: boolean }
  | { state: 'REVIEW'; operationId: string }
  | { state: 'CONFIRMED'; receipt: NodeReceipt }

export type NodeMotionState = NodeMotionEvent['state']
export type NodeDraw = (state: NodeMotionState, progress: number) => void

export const durations = Object.freeze({
  READY: 0, INPUT: 320, PROCESSING: 600, CLARIFY: 440,
  SUGGEST: 480, REVIEW: 280, CONFIRMED: 540, ERROR: 420,
} satisfies Record<NodeMotionState, number>)

/** Share across sheet openings within one owner workspace. Never store on disk. */
export function createReceiptGate() {
  const observed = new Set<string>()
  return (reviewed: string, receipt: NodeReceipt): boolean => {
    if (!reviewed || receipt?.opId !== reviewed || observed.has(reviewed)) return false
    observed.add(reviewed)
    return receipt.status === 'committed' &&
      (receipt.feedback === 'neutral' || receipt.feedback === 'check')
  }
}

export function createNodeMotion(
  element: HTMLElement | SVGSVGElement,
  receiptGate: ReturnType<typeof createReceiptGate>,
  draw: NodeDraw,
) {
  const doc = element.ownerDocument
  const win = doc.defaultView
  const reduced = win?.matchMedia?.('(prefers-reduced-motion: reduce)')
  let frame: number | undefined
  let generation = 0
  let serial = 0
  let disposed = false
  let pageHidden = false
  let still = false
  let pose: NodeMotionState = 'READY'

  function largeEnough() {
    return element.isConnected && element.clientWidth >= 40 && element.clientHeight >= 40
  }

  function visible() {
    return !pageHidden && !doc.hidden && largeEnough()
  }

  function canMove() {
    return visible() && !still && reduced?.matches === false && !!win?.requestAnimationFrame
  }

  function cancel() {
    serial++
    if (frame !== undefined) win?.cancelAnimationFrame(frame)
    frame = undefined
  }

  // The character is decorative. A renderer failure cannot obstruct a transaction.
  function paint(state: NodeMotionState, progress: number) {
    try {
      draw(state, progress)
      return true
    } catch {
      return false
    }
  }

  function settle() {
    if (disposed) return
    cancel()
    const transient = pose === 'PROCESSING' || pose === 'CONFIRMED'
    paint(visible() && !transient ? pose : 'READY', 1)
  }

  function enter(state: NodeMotionState) {
    pose = state
    const ms = durations[state]
    if (!win || !ms || !canMove()) return settle()
    cancel()
    const ticket = serial
    const start = win.performance.now()
    const next = (time: number) => {
      if (ticket !== serial || disposed) return
      frame = undefined
      if (!canMove()) return settle()
      const progress = Math.min(1, Math.max(0, (time - start) / ms))
      if (progress > 0 && !paint(state, progress)) return
      if (progress < 1 && ticket === serial) frame = win.requestAnimationFrame(next)
    }
    if (paint(state, 0) && ticket === serial) frame = win.requestAnimationFrame(next)
  }

  let large = largeEnough()
  const observer = win?.ResizeObserver
    ? new win.ResizeObserver(() => {
        const next = largeEnough()
        if (next !== large) {
          large = next
          settle()
        }
      })
    : undefined
  function hide() { pageHidden = true; settle() }
  function show() { pageHidden = false; settle() }
  observer?.observe(element)
  doc.addEventListener('visibilitychange', settle)
  win?.addEventListener('pagehide', hide)
  win?.addEventListener('pageshow', show)
  reduced?.addEventListener?.('change', settle)
  settle()

  function dismiss() {
    generation++
    pose = 'READY'
    settle()
  }

  /** Capture this sender for the lifetime of one interaction, including its receipt. */
  function begin() {
    dismiss()
    const token = generation
    let current: NodeMotionState = 'READY'
    let review = ''
    return (event: NodeMotionEvent) => {
      if (disposed || token !== generation) return
      const state = event.state
      if (state === 'CONFIRMED') {
        if (current !== 'REVIEW' || !review || event.receipt?.opId !== review) return
        const fresh = receiptGate(review, event.receipt)
        review = ''
        current = fresh ? 'CONFIRMED' : 'READY'
        enter(current)
        return
      }
      review = state === 'REVIEW' ? event.operationId : ''
      if (state === current) return
      current = state
      enter(state === 'SUGGEST' && !event.optionBelow ? 'READY' : state)
    }
  }

  function setStill(value: boolean) {
    if (still === value) return
    still = value
    settle()
  }

  function dispose() {
    if (disposed) return
    dismiss()
    disposed = true
    observer?.disconnect()
    doc.removeEventListener('visibilitychange', settle)
    win?.removeEventListener('pagehide', hide)
    win?.removeEventListener('pageshow', show)
    reduced?.removeEventListener?.('change', settle)
  }

  return { begin, dismiss, setStill, dispose }
}
