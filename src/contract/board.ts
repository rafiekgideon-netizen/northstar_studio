import type {
  BoardBlob,
  BoardFrame,
  BoardItem,
  BoardMedia,
  BoardPhoto,
  BoardThumbnail,
  BoardViewport,
} from '../types/planner.js'

function check(valid: boolean, reason: string): void {
  if (!valid) throw new RangeError('Board: ' + reason)
}

function between(value: number, min: number, max: number): boolean {
  return Number.isFinite(value) && value >= min && value <= max
}

function validText(value: string, limit: number): boolean {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= limit
}

function validMonth(value: string): boolean {
  return typeof value === 'string' && /^2027-(0[1-9]|1[0-2])$/.test(value)
}

function exactKeys(object: object, keys: readonly string[]): void {
  check(
    Object.keys(object).length === keys.length && keys.every((k) => Object.hasOwn(object, k)),
    'unexpected or missing fields',
  )
}

const rowKeys = ['id', 'ownerId', 'revision', 'createdAt', 'updatedAt', 'deletedAt', 'lastOpId']

/** Domain checks supplement the shared Row and active owner checks. */
export function validateBoardItem(item: BoardItem): void {
  const fields = [...rowKeys, 'month', 'frame', 'rotationDeg', 'layer', 'kind']
  check(validMonth(item.month), 'invalid month')
  const f = item.frame
  exactKeys(f, ['cx', 'cy', 'width', 'height'])
  check(between(f.cx, 0, 1) && between(f.cy, 0, 1), 'frame centre must remain reachable')
  check(between(f.width, 1 / 1024, 1) && between(f.height, 1 / 1024, 1), 'invalid frame size')
  check(Number.isInteger(item.rotationDeg) && between(item.rotationDeg, -180, 179), 'invalid tilt')
  check(Number.isSafeInteger(item.layer) && item.layer >= 0, 'invalid layer')
  if (item.kind === 'note') {
    exactKeys(item, [...fields, 'text'])
    check(validText(item.text, 8192), 'invalid note')
  } else {
    check(item.kind === 'photo', 'unknown item kind')
    exactKeys(item, [...fields, 'mediaId', 'alt', 'crop'])
    check(validText(item.mediaId, 256) && validText(item.alt, 512), 'invalid media link or description')
    const c = item.crop
    exactKeys(c, ['focalX', 'focalY', 'zoom'])
    check(between(c.focalX, 0, 1) && between(c.focalY, 0, 1) && between(c.zoom, 1, 8), 'invalid photo crop')
  }
}

export function validateBoardMedia(media: BoardMedia): void {
  exactKeys(media, [...rowKeys, 'mime', 'widthPx', 'heightPx', 'byteLength', 'sha256', 'privatePath'])
  check(media.mime === 'image/webp' || media.mime === 'image/jpeg', 'unsupported encoding')
  check(
    [media.widthPx, media.heightPx].every((n) => Number.isInteger(n) && between(n, 1, 1600)),
    'invalid media dimensions',
  )
  check(
    Number.isSafeInteger(media.byteLength) && between(media.byteLength, 1, 16 * 1024 * 1024),
    'invalid byte length',
  )
  check(typeof media.sha256 === 'string' && /^[a-f0-9]{64}$/.test(media.sha256), 'invalid digest')
  if (media.privatePath !== null) {
    const ext = media.mime === 'image/webp' ? '.webp' : '.jpg'
    check(
      [media.ownerId, media.id].every((s) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,256}$/.test(s)) &&
        media.privatePath === media.ownerId + '/' + media.id + ext,
      'invalid private path',
    )
  }
}

/** A missing local file keeps the placement intact. A missing or foreign metadata row is invalid. */
export function validateBoardPhotoLink(photo: BoardPhoto, media: BoardMedia): void {
  validateBoardItem(photo)
  validateBoardMedia(media)
  check(
    photo.kind === 'photo' && photo.ownerId === media.ownerId && photo.mediaId === media.id,
    'media ownership or identity mismatch',
  )
  check(photo.deletedAt !== null || media.deletedAt === null, 'live photo points to removed media')
}

export function validateBoardBytes(media: BoardMedia, full: BoardBlob, thumbnail: BoardThumbnail): void {
  validateBoardMedia(media)
  for (const file of [full, thumbnail]) {
    check(
      file.ownerId === media.ownerId && file.id === media.id && file.deletedAt === null,
      'invalid local media identity',
    )
    check(file.bytes instanceof Blob && file.bytes.size > 0, 'empty or missing local media')
  }
  check(full.bytes.type === media.mime && media.byteLength === full.bytes.size, 'asset metadata mismatch')
  check(thumbnail.bytes.type === 'image/webp' || thumbnail.bytes.type === 'image/jpeg', 'thumbnail MIME')
  check(thumbnail.sourceSha256 === media.sha256, 'obsolete thumbnail')
  check(
    Number.isInteger(thumbnail.widthPx) &&
      Number.isInteger(thumbnail.heightPx) &&
      between(thumbnail.widthPx, 1, Math.min(320, media.widthPx)) &&
      between(thumbnail.heightPx, 1, Math.min(320, media.heightPx)),
    'invalid thumbnail dimensions',
  )
}

export function validateBoardViewport(view: BoardViewport): void {
  check(
    validMonth(view.month) &&
      between(view.zoom, 0.5, 2) &&
      between(view.centreX, 0, 1) &&
      between(view.centreY, 0, 1),
    'invalid device viewport',
  )
}

/** Width and height share one scale. A crop can change independently of the frame. */
export function validateBoardResize(old: BoardItem, next: BoardItem): void {
  validateBoardItem(old)
  validateBoardItem(next)
  check(
    old.id === next.id && old.ownerId === next.ownerId && old.kind === next.kind,
    'cannot resize a different item',
  )
  if (old.kind === 'photo') {
    const scaleX = next.frame.width / old.frame.width
    const scaleY = next.frame.height / old.frame.height
    check(Math.abs(scaleX - scaleY) <= Math.max(scaleX, scaleY) * 1e-8, 'photo aspect lock')
  }
}

/** Unrotated CSS dimensions. Fit a square within the available viewport and rotate about its centre. */
export function boardFrameAt(frame: BoardFrame, fittedSidePx: number, viewportZoom: number) {
  const side = fittedSidePx * viewportZoom
  check(Number.isFinite(side) && side > 0 && between(viewportZoom, 0.5, 2), 'invalid projection')
  return { cx: frame.cx * side, cy: frame.cy * side, width: frame.width * side, height: frame.height * side }
}
