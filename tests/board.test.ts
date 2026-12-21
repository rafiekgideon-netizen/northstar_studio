import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { PlannerDatabase } from '../src/db/planner-db.js'
import type { BoardMedia, BoardNote, BoardPhoto, BoardViewport } from '../src/types/planner.js'
import {
  boardFrameAt,
  validateBoardBytes,
  validateBoardItem,
  validateBoardMedia,
  validateBoardPhotoLink,
  validateBoardResize,
  validateBoardViewport,
} from '../src/contract/board.js'

const row = {
  ownerId: 'synthetic-a',
  revision: 1,
  lastOpId: 'draw-1',
  deletedAt: null,
  createdAt: '2027-05-05T15:00:00.000Z',
  updatedAt: '2027-05-05T15:00:00.000Z',
}
const media: BoardMedia = {
  ...row,
  id: 'asset-a',
  widthPx: 1600,
  heightPx: 1200,
  byteLength: 3,
  sha256: 'a'.repeat(64),
  mime: 'image/webp',
  privatePath: 'synthetic-a/asset-a.webp',
}
const photo: BoardPhoto = {
  ...row,
  id: 'photo-1',
  kind: 'photo',
  alt: 'Synthetic coastline',
  month: '2027-05',
  layer: 0,
  frame: { cx: 0.25, cy: 0.5, width: 0.5, height: 0.375 },
  mediaId: media.id,
  crop: { focalX: 0.2, focalY: 0.1, zoom: 1.25 },
  rotationDeg: 17,
}
const note: BoardNote = {
  ...row,
  id: 'note-1',
  kind: 'note',
  month: photo.month,
  layer: 1,
  frame: photo.frame,
  text: 'Review in May',
  rotationDeg: 0,
}

test('Board • one 17° photo behind a note keeps its crop after closing the database', async () => {
  const db = new PlannerDatabase(
    {
      ownerId: row.ownerId,
      deviceId: 'board-test',
      mode: 'local',
      purpose: 'diagnostics',
    },
    () => row.createdAt,
  )
  const view: BoardViewport = {
    ...row,
    id: 'view-local',
    month: photo.month,
    zoom: 1.5,
    centreX: 0.5,
    centreY: 0.5,
    selectedItemId: photo.id,
  }
  validateBoardViewport(view)
  validateBoardPhotoLink(photo, media)
  validateBoardItem(note)
  try {
    await db.open()
    await db.transaction('rw', db.boardItems, db.boardMedia, db.boardViewports, async () => {
      await db.boardMedia.add(media)
      await db.boardItems.bulkAdd([note, photo])
      await db.boardViewports.add(view)
    })
    db.close()
    await db.open()
    const layers = await db.boardItems
      .where('[ownerId+month+layer]')
      .between([row.ownerId, photo.month, 0], [row.ownerId, photo.month, 1], true, true)
      .toArray()
    assert.deepEqual(layers, [photo, note])
    const byAsset = await db.boardItems.where('[ownerId+mediaId]').equals([row.ownerId, media.id]).toArray()
    assert.deepEqual(byAsset, [photo])
    const restored = await db.boardViewports.get(view.id)
    assert.ok(restored)
    assert.deepEqual(boardFrameAt(photo.frame, 320, restored.zoom), {
      cx: 120,
      cy: 240,
      width: 240,
      height: 180,
    })
    assert.deepEqual(boardFrameAt(photo.frame, 960, restored.zoom), {
      cx: 360,
      cy: 720,
      width: 720,
      height: 540,
    })
    assert.equal(await db.boardBlobs.count(), 0)
    assert.equal(await db.boardItems.count(), 2)
  } finally {
    await db.delete()
  }
})

test('Board • reject invalid frames, fractional angles, stale media links and cross-owner assets', () => {
  for (const rotationDeg of [1.5, 180, -181, Infinity]) {
    assert.throws(() => validateBoardItem({ ...photo, rotationDeg }), /tilt/)
  }
  assert.throws(() => validateBoardItem({ ...photo, month: '2027-13' }), /month/)
  assert.throws(() => validateBoardItem({ ...photo, frame: { ...photo.frame, cx: NaN } }), /centre/)
  assert.throws(() => validateBoardItem({ ...photo, crop: { ...photo.crop, focalY: -0.1 } }), /crop/)
  assert.throws(() => validateBoardItem({ ...note, text: '  ' }), /note/)
  assert.throws(() => validateBoardMedia({ ...media, widthPx: 1601 }), /dimensions/)
  assert.throws(() => validateBoardMedia({ ...media, privatePath: 'synthetic-b/asset-a.webp' }), /path/)
  assert.throws(() => validateBoardMedia({ ...media, privatePath: 'https://example.invalid/signed' }), /path/)
  assert.throws(() => validateBoardPhotoLink({ ...photo, ownerId: 'synthetic-b' }, media), /ownership/)
  assert.throws(() => validateBoardPhotoLink(photo, { ...media, deletedAt: row.createdAt }), /removed/)
  assert.throws(
    () => validateBoardResize(photo, { ...photo, frame: { ...photo.frame, width: 0.25 } }),
    /aspect/,
  )
  validateBoardResize(photo, { ...photo, frame: { ...photo.frame, width: 0.25, height: 0.1875 } })
  validateBoardPhotoLink(photo, { ...media, privatePath: null })
})

test('Board • local file metadata binds both blobs to one immutable asset', () => {
  // Dummy bytes exercise references and metadata only. Decoder and digest checks are separate.
  const full = { ...row, id: media.id, bytes: new Blob(['abc'], { type: media.mime }) }
  const thumbnail = { ...full, widthPx: 320, heightPx: 240, sourceSha256: media.sha256 }
  validateBoardBytes(media, full, thumbnail)
  assert.throws(() => validateBoardBytes(media, full, { ...thumbnail, ownerId: 'synthetic-b' }), /identity/)
  assert.throws(() => validateBoardBytes(media, full, { ...thumbnail, widthPx: 321 }), /dimensions/)
  assert.throws(
    () => validateBoardBytes(media, full, { ...thumbnail, sourceSha256: 'b'.repeat(64) }),
    /obsolete/,
  )
})
