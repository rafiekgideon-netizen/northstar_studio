import { validateBoardItem, validateBoardResize } from '@/contract/board'
import type { BoardFrame, BoardItem, BoardMedia, BoardPhoto, MonthKey } from '@/types/planner'
import type { Session } from '@/session/model'

export const clamp = (v: number, low = 0, high = 1) => Math.max(low, Math.min(high, v))
export const degrees = (angle: number) => ((Math.round(angle) + 180) % 360 + 360) % 360 - 180
export const nameOf = (item: BoardItem) => item.kind === 'note' ? item.text : item.alt
export const sorted = (all: readonly BoardItem[], month: MonthKey) =>
  all.filter(i => i.month === month && i.deletedAt === null)
    .sort((a, b) => a.layer - b.layer || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

export function resize(frame: BoardFrame, factor: number) {
  const scale = clamp(factor, (1 / 1024) / Math.min(frame.width, frame.height), 1 / Math.max(frame.width, frame.height))
  return { ...frame, width: clamp(frame.width * scale, 1 / 1024), height: clamp(frame.height * scale, 1 / 1024) }
}

// The photograph is positioned in unrotated artboard units inside its frame.
// Its focal point may move independently, without ever revealing a blank edge.
export function cropRect(photo: BoardPhoto, media: Pick<BoardMedia, 'widthPx' | 'heightPx'>) {
  const { frame, crop } = photo
  const scale = Math.max(frame.width / media.widthPx, frame.height / media.heightPx) * crop.zoom
  const width = scale * media.widthPx, height = scale * media.heightPx
  return {
    width, height,
    left: clamp(frame.width / 2 - width * crop.focalX, frame.width - width, 0),
    top: clamp(frame.height / 2 - height * crop.focalY, frame.height - height, 0),
  }
}

export function localDelta(x: number, y: number, rotation: number) {
  const a = rotation * Math.PI / 180
  return { dx: x * Math.cos(a) + y * Math.sin(a), dy: y * Math.cos(a) - x * Math.sin(a) }
}

export function move(item: BoardItem, x: number, y: number): BoardItem {
  return { ...item, frame: { ...item.frame, cx: clamp(item.frame.cx + x), cy: clamp(item.frame.cy + y) } }
}

export function fillLayout(items: readonly BoardItem[]): BoardItem[] {
  if (!items.length) return []
  const columns = Math.ceil(Math.sqrt(items.length)), rows = Math.ceil(items.length / columns)
  return items.map((item, i) => {
    const row = Math.floor(i / columns)
    const inRow = Math.min(columns, items.length - row * columns)
    const fit = Math.min(0.92 / (inRow * item.frame.width), 0.92 / (rows * item.frame.height))
    const frame = {
      ...resize(item.frame, fit),
      cx: (i % columns + 0.5) / inRow, cy: (row + 0.5) / rows,
    }
    return { ...item, frame, rotationDeg: 0 }
  })
}

export function shiftLayer(items: readonly BoardItem[], index: number, by: -1 | 1) {
  const order = items.slice()
  if (!order[index] || !order[index + by]) return []
  ;[order[index], order[index + by]] = [order[index + by], order[index]]
  return order.map((item, layer) => ({ ...item, layer })).filter((item, i) => order[i].layer !== item.layer)
}

// A gesture, a reorder and a complete layout all pass through the same writer.
// Every changed row gets exactly one fresh revision, including a reversal.
export function changeItems(s: Session, poses: readonly BoardItem[], priorOp?: string) {
  for (const pose of poses) {
    const i = s.data.boardItems.findIndex(item => item.id === pose.id)
    const old = s.data.boardItems[i]
    if (!old || old.month !== pose.month || old.ownerId !== s.ownerId ||
        (priorOp ? old.lastOpId !== priorOp : old.revision !== pose.revision || old.deletedAt !== null))
      throw new Error('This board changed. Check the current layout and try again.')
    const next: BoardItem = {
      ...pose, updatedAt: s.now, revision: old.revision + 1, lastOpId: s.opId,
    }
    validateBoardResize(old, next)
    validateBoardItem(next)
    s.data.boardItems[i] = next
  }
}
