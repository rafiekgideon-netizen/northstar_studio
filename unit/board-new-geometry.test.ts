import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSession } from '@/session/repository'
import { row } from '@/session/model'
import type { BoardItem, BoardPhoto } from '@/types/planner'
import { validateBoardResize } from '@/contract/board'
import { changeItems, cropRect, degrees, fillLayout, localDelta, move, resize, shiftLayer, sorted } from '@/features/board/geometry'

const session = createSession('2027-01-04T12:00:00.000Z')
const photo: BoardPhoto = {
  ...row(session, 'a'), month: '2027-01', kind: 'photo', mediaId: 'media', alt: 'Lighthouse',
  rotationDeg: 17, layer: 3, frame: { cx: .3, cy: .7, width: .55, height: .37 },
  crop: { zoom: 2, focalX: 0, focalY: 0 },
}
const note: BoardItem = {
  ...row(session, 'Z'), month: photo.month, kind: 'note', text: 'Practice',
  rotationDeg: -56, layer: 3, frame: { cx: .7, cy: .2, width: .45, height: .45 },
}
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9)

test('Board isolates live months, breaks layer ties by binary ID and reorders clipped objects', () => {
  const items = sorted([photo, { ...photo, id: 'gone', deletedAt: session.now }, note,
    { ...note, id: 'later', month: '2027-02' }], photo.month)
  assert.deepEqual(items, [note, photo])
  assert.deepEqual(shiftLayer(items, 1, 1), [])
  assert.deepEqual(shiftLayer(items, 1, -1).map(item => [item.id, item.layer]), [['a', 0], ['Z', 1]])
  assert.equal(photo.layer, 3)
  const edge = move(photo, -4, 1)
  assert.deepEqual([edge.frame.cx, edge.frame.cy], [0, 1])
  assert.deepEqual(edge.kind === 'photo' && edge.crop, photo.crop)
})

test('Board tilt wraps exactly and pointer movement inverts tilt at every supported viewport zoom', () => {
  assert.deepEqual([-541, -180, 0, 179, 180, 378, 540].map(degrees), [179, -180, 0, 179, -180, 18, -180])
  for (const width of [288, 360, 1366]) for (const zoom of [.5, 1, 1.5, 2]) {
    for (let deg = -180; deg < 180; deg++) {
      const side = width * zoom
      const a = deg * Math.PI / 180
      const x = side * (.1 * Math.cos(a) - .35 * Math.sin(a))
      const y = side * (.1 * Math.sin(a) + .35 * Math.cos(a))
      const local = localDelta(x / side, y / side, deg)
      near(local.dx, .1)
      near(local.dy, .35)
    }
  }
})

test('Photo crop always covers the frame, including extreme shapes, zoom and corners', () => {
  for (const widthPx of [1, 640, 1600]) for (const heightPx of [1, 880, 1600]) {
    for (const zoom of [1, 2.25, 8]) for (const focalX of [0, .5, 1]) for (const focalY of [0, .5, 1]) {
      const r = cropRect({ ...photo, crop: { zoom, focalX, focalY } }, { widthPx, heightPx })
      assert.ok(r.left <= 1e-10 && r.left + r.width >= photo.frame.width - 1e-10)
      assert.ok(r.top <= 1e-10 && r.top + r.height >= photo.frame.height - 1e-10)
      near(r.width / r.height, widthPx / heightPx)
      if (!focalX) near(r.left, 0)
      if (!focalY) near(r.top, 0)
    }
  }
})

test('Resizing stays within both limits and preserves the original photo proportions', () => {
  for (const factor of [.00001, .25, 1, 1.25, 28]) {
    const next = { ...photo, frame: resize(photo.frame, factor) }
    validateBoardResize(photo, next)
    near(next.frame.width / next.frame.height, photo.frame.width / photo.frame.height)
    assert.deepEqual(next.crop, photo.crop)
  }
})

test('Fill preview is deterministic, preserves every asset and keeps all frames visible', () => {
  for (const n of [0, 1, 2, 3, 4, 5, 13, 49]) {
    const input: BoardItem[] = Array.from({ length: n }, (_, i) => ({ ...[photo, note][i % 2], layer: i, id: String(i) }))
    const filled = fillLayout(input)
    assert.deepEqual(filled, fillLayout(input))
    for (const [i, item] of filled.entries()) {
      const { frame: f } = item
      validateBoardResize(input[i], item)
      assert.ok(f.cx >= f.width / 2 && f.cx <= 1 - f.width / 2)
      assert.ok(f.cy >= f.height / 2 && f.cy <= 1 - f.height / 2)
      assert.deepEqual(item, { ...input[i], frame: f, rotationDeg: 0 })
    }
  }
})

test('Fill and Undo share one operation per layout, reject stale revisions and foreign edits', () => {
  const draft = structuredClone(session)
  const before = [photo, note]
  draft.data.boardItems = [...before]
  draft.opId = 'arrange'
  changeItems(draft, fillLayout(before))
  assert.ok(draft.data.boardItems.every(item => item.lastOpId === 'arrange' && item.revision === 2))
  assert.throws(() => changeItems(draft, before))
  assert.throws(() => changeItems(draft, before, 'unrelated'))
  draft.opId = 'undo'
  changeItems(draft, before, 'arrange')
  assert.deepEqual(draft.data.boardItems, before.map(item => ({ ...item, revision: 3, lastOpId: 'undo' })))
  assert.throws(() => changeItems(draft, before, 'arrange'))
  draft.ownerId = 'other'
  assert.throws(() => changeItems(draft, before, 'undo'))
})
