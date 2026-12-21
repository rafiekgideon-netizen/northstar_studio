import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createNodeMotion,
  createReceiptGate,
  durations,
  type NodeDraw,
  type NodeMotionEvent,
  type NodeReceipt,
} from '../src/features/copilot/node/controller'

const review = (operationId: string) => ({ state: 'REVIEW', operationId }) as const
const confirmed = (opId: string, override: Partial<NodeReceipt> = {}): NodeMotionEvent => ({
  state: 'CONFIRMED',
  receipt: { opId, status: 'committed', feedback: 'neutral', ...override },
})

// A manual clock also lets us deliver a cancelled frame after its successor.
function rig(gate = createReceiptGate(), draw?: NodeDraw) {
  const calls: Parameters<NodeDraw>[] = []
  const media = Object.assign(new EventTarget(), { matches: false })
  let frame: FrameRequestCallback | undefined
  let resize = () => {}
  const win = Object.assign(new EventTarget(), {
    matchMedia: () => media,
    performance: { now: () => 0 },
    requestAnimationFrame(fn: FrameRequestCallback) { frame = fn; return 1 },
    cancelAnimationFrame() { frame = undefined },
    ResizeObserver: class {
      constructor(fn: () => void) { resize = fn }
      observe() {}
      disconnect() { resize = () => {} }
    },
  })
  const doc = Object.assign(new EventTarget(), { defaultView: win, hidden: false })
  const box = { ownerDocument: doc, isConnected: true, clientWidth: 56, clientHeight: 56 }
  const motion = createNodeMotion(box as unknown as SVGSVGElement, gate, (state, progress) => {
    calls.push([state, progress])
    draw?.(state, progress)
  })
  return {
    ...motion, doc, win, box, media, calls, resize: () => resize(),
    last: () => calls.at(-1),
    queued: () => frame,
    tick(time: number) {
      const next = frame
      frame = undefined
      assert.ok(next, 'missing animation frame')
      next(time)
    },
  }
}

test('NODE · stable READY, all seven one-shot cues, linear progress and no restart', () => {
  const r = rig()
  assert.deepEqual(r.calls, [['READY', 1]])
  assert.equal(r.queued(), undefined)
  const send = r.begin()
  const cues: [NodeMotionEvent, number][] = [
    [{ state: 'INPUT' }, 320],
    [{ state: 'PROCESSING' }, 600],
    [{ state: 'CLARIFY' }, 440],
    [{ state: 'SUGGEST', optionBelow: true }, 480],
    [review('change'), 280],
    [confirmed('change'), 540],
    [{ state: 'ERROR' }, 420],
  ]
  for (const [event, ms] of cues) {
    assert.equal(durations[event.state], ms)
    send(event)
    assert.deepEqual(r.last(), [event.state, 0])
    r.tick(ms / 2)
    assert.deepEqual(r.last(), [event.state, 0.5])
    const n = r.calls.length
    send(event)
    assert.equal(r.calls.length, n)
    r.tick(ms)
    assert.deepEqual(r.last(), [event.state, 1])
    assert.equal(r.queued(), undefined)
  }
  send({ state: 'SUGGEST', optionBelow: false })
  assert.deepEqual(r.last(), ['READY', 1])
  r.dispose()
})

test('NODE · supersession, late frames, cancellation, stale receipts and cleanup', () => {
  const r = rig()
  const first = r.begin()
  first({ state: 'PROCESSING' })
  const late = r.queued()!
  const send = r.begin()
  send(review('a'))
  send(review('b'))
  const n = r.calls.length
  late(600)
  first({ state: 'ERROR' })
  first(confirmed('b'))
  send(confirmed('a'))
  send({ state: 'CONFIRMED', receipt: undefined } as unknown as NodeMotionEvent)
  assert.equal(r.calls.length, n)
  send({ state: 'ERROR' })
  send(confirmed('b'))
  assert.deepEqual(r.last(), ['ERROR', 0])
  r.dismiss()
  send({ state: 'INPUT' })
  assert.deepEqual(r.last(), ['READY', 1])
  assert.equal(r.queued(), undefined)
  r.dispose()
  const end = r.calls.length
  r.doc.dispatchEvent(new Event('visibilitychange'))
  r.win.dispatchEvent(new Event('pagehide'))
  r.media.dispatchEvent(new Event('change'))
  r.box.clientWidth = 16
  r.resize()
  send(review('b'))
  assert.equal(r.calls.length, end)
})

test('NODE · matching fresh receipt once per session, including reopens and suppressed receipts', () => {
  const gate = createReceiptGate()
  const r = rig(gate)
  const send = r.begin()
  send(confirmed('no review'))
  for (const [id, fields] of [
    ['duplicate', { status: 'duplicate' }],
    ['paid', { feedback: 'paid' }],
    ['uncertain', { feedback: undefined }],
    ['missing status', { status: undefined }],
  ] as const) {
    send(review(id))
    send(confirmed(id, fields))
    send(review(id))
    send(confirmed(id))
  }
  assert.ok(!r.calls.some(([state]) => state === 'CONFIRMED'))
  send(review('valid'))
  send(confirmed('valid', { feedback: 'check' }))
  send(confirmed('valid'))
  assert.equal(r.calls.filter(([state]) => state === 'CONFIRMED').length, 1)
  r.dispose()
  for (const [owner, expected] of [[gate, 'READY'], [createReceiptGate(), 'CONFIRMED']] as const) {
    const next = rig(owner)
    const retry = next.begin()
    retry(review('valid'))
    retry(confirmed('valid'))
    assert.equal(next.last()?.[0], expected)
    next.dispose()
  }
})

test('NODE · reduced motion, hidden and compact displays never replay a transient cue', () => {
  const r = rig()
  const send = r.begin()
  send({ state: 'INPUT' })
  r.media.matches = true
  r.media.dispatchEvent(new Event('change'))
  assert.deepEqual(r.last(), ['INPUT', 1])
  assert.equal(r.queued(), undefined)
  send({ state: 'PROCESSING' })
  assert.deepEqual(r.last(), ['READY', 1])
  send(review('quiet'))
  assert.deepEqual(r.last(), ['REVIEW', 1])
  send(confirmed('quiet'))
  assert.deepEqual(r.last(), ['READY', 1])
  r.media.matches = false
  r.media.dispatchEvent(new Event('change'))
  send(review('hidden'))
  r.win.dispatchEvent(new Event('pagehide'))
  send(confirmed('hidden'))
  r.win.dispatchEvent(new Event('pageshow'))
  send(review('hidden'))
  send(confirmed('hidden'))
  assert.deepEqual(r.last(), ['READY', 1])
  assert.ok(!r.calls.some(([state]) => state === 'CONFIRMED'))
  send({ state: 'CLARIFY' })
  r.doc.hidden = true
  r.doc.dispatchEvent(new Event('visibilitychange'))
  assert.deepEqual(r.last(), ['READY', 1])
  r.doc.hidden = false
  r.doc.dispatchEvent(new Event('visibilitychange'))
  assert.deepEqual(r.last(), ['CLARIFY', 1])
  r.box.clientHeight = 39
  r.resize()
  assert.deepEqual(r.last(), ['READY', 1])
  r.box.clientHeight = 40
  r.resize()
  assert.deepEqual(r.last(), ['CLARIFY', 1])
  assert.equal(r.queued(), undefined)
  r.dispose()
})

test('NODE · a throwing renderer cannot escape or cause replay on a later sheet', () => {
  const gate = createReceiptGate()
  const r = rig(gate, () => { throw new Error('Synthetic draw failure') })
  const send = r.begin()
  send(review('saved'))
  send(confirmed('saved'))
  assert.equal(r.queued(), undefined)
  r.dispose()
  assert.equal(gate('saved', { opId: 'saved', status: 'committed', feedback: 'neutral' }), false)
})
