import { validateBoardMedia } from '@/contract/board'
import type { BoardMedia, BoardMime, BoardThumbnail, Row } from '@/types/planner'

export const assetLimit = 16 * 1024 * 1024
export type ImageAsset = {
  bytes: Blob
  widthPx: number
  heightPx: number
  sha256: string
  mime: BoardMime
  thumb: Pick<BoardThumbnail, 'bytes' | 'widthPx' | 'heightPx' | 'sourceSha256'>
}

async function digest(blob: Blob) {
  const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('')
}

function verify(ok: boolean) {
  if (!ok) throw new Error('The image could not be verified. Choose another JPEG, PNG or WebP.')
}

async function decode(blob: Blob) {
  const data = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
  const head = String.fromCharCode(...data)
  const valid = (blob.type === 'image/jpeg' && head.startsWith('\xff\xd8\xff')) ||
    (blob.type === 'image/webp' && head.startsWith('RIFF') && head.slice(8) === 'WEBP') ||
    (blob.type === 'image/png' && head.startsWith('\x89PNG\r\n\x1a\n'))
  verify(valid)
  // The decoder bakes EXIF orientation into upright pixels. No original bytes
  // are copied to the output, including camera and location metadata.
  return createImageBitmap(blob, { imageOrientation: 'from-image' })
}

async function encode(image: ImageBitmap, limit: number) {
  const scale = Math.min(1, limit / Math.max(image.width, image.height))
  const canvas = document.createElement('canvas')
  const widthPx = canvas.width = Math.max(1, Math.round(image.width * scale))
  const heightPx = canvas.height = Math.max(1, Math.round(image.height * scale))
  try {
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Photos need canvas support. Try another browser.')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, 0, 0, widthPx, heightPx)
    const exportAs = (type: BoardMime) => new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, 0.87))
    let bytes = await exportAs('image/webp')
    if (bytes?.type !== 'image/webp') bytes = await exportAs('image/jpeg')
    if (!bytes || !['image/webp', 'image/jpeg'].includes(bytes.type) || bytes.size < 1 || bytes.size > assetLimit)
      throw new Error('The compressed image must fit in 16 MiB. Choose a smaller photo.')
    return { bytes, widthPx, heightPx }
  } finally {
    canvas.width = canvas.height = 0
  }
}

async function checkedThumbnail(width: number, height: number, sha256: string, bytes: Blob) {
  const image = await decode(bytes)
  try {
    verify(image.width === width && image.height === height)
    return { ...await encode(image, 320), sourceSha256: sha256 }
  } finally {
    image.close()
  }
}

export async function preparePhoto(file: Blob): Promise<ImageAsset> {
  if (!file.size || file.size > 64 * 1024 * 1024) throw new Error('Choose an image up to 64 MiB.')
  const source = await decode(file)
  try {
    verify(source.width * source.height <= 96_000_000)
    const full = await encode(source, 1600)
    const sha256 = await digest(full.bytes)
    const thumb = await checkedThumbnail(full.widthPx, full.heightPx, sha256, full.bytes)
    return { ...full, sha256, mime: full.bytes.type as BoardMime, thumb }
  } finally {
    source.close()
  }
}

export async function thumbnailFor(media: BoardMedia, bytes: Blob): Promise<BoardThumbnail> {
  validateBoardMedia(media)
  verify(bytes.size === media.byteLength && bytes.type === media.mime && await digest(bytes) === media.sha256)
  const { id, ownerId, createdAt, updatedAt, lastOpId, revision, deletedAt } = media
  const row: Row = { id, ownerId, createdAt, updatedAt, lastOpId, revision, deletedAt }
  return { ...row, ...await checkedThumbnail(media.widthPx, media.heightPx, media.sha256, bytes) }
}
