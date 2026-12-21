import type { Page } from 'tesseract.js'
import type { PDFPageProxy } from 'pdfjs-dist'
import type { Token } from './parser'

export const limits = {
  bytes: 12 * 1024 * 1024,
  pages: 24,
  pixels: 3_200_000,
  timeoutMs: 120_000,
  words: 12_000,
  sourcePixels: 12_000_000,
}

export class ReaderProblem extends Error {}

export function renderScale(width: number, height: number) {
  if (
    !Number.isFinite(width + height) ||
    width <= 0 ||
    height <= 0 ||
    Math.max(height, width) / Math.min(width, height) > 16
  )
    throw new ReaderProblem('Unusual page size. Choose a standard page export or use manual entry.')
  const scale = Math.min(3, Math.sqrt(limits.pixels / (width * height)), 4096 / Math.max(width, height))
  if (!Number.isFinite(scale) || Math.min(width, height) * scale < 10)
    throw new ReaderProblem('This page is too small to read. Choose a clearer statement.')
  return scale
}

/** A dedicated Tesseract.js worker per file. Own the worker from the first load
 * message so cancellation also terminates an in-flight WASM/model bootstrap.
 * Message names and payloads follow the pinned Tesseract.js 7 browser adapter. */
export class LocalOCR {
  private port = new Worker('/reader/ocr.worker.js')
  private sequence = 0
  private ready = false
  private bootstrap: number | undefined
  private request<T>(action: string, payload: object, transfer: Transferable[] = []) {
    const jobId = String(++this.sequence)
    return new Promise<T>((resolve, reject) => {
      const fail = () => reject(new ReaderProblem('Local OCR could not start. Retry or use manual entry.'))
      if (action === 'load') this.bootstrap = window.setTimeout(fail, 20000)
      this.port.onerror = (e) => {
        e.preventDefault()
        fail()
      }
      this.port.onmessage = ({ data }) => {
        window.clearTimeout(this.bootstrap)
        if (data.jobId !== jobId || data.status === 'progress') return
        if (data.status === 'resolve') resolve(data.data)
        else
          reject(
            new ReaderProblem(
              'Local OCR could not read this page. Retry with a clearer export or enter it manually.',
            ),
          )
      }
      this.port.postMessage({ workerId: 'device', jobId, action, payload }, transfer)
    })
  }
  async read(image: Uint8Array<ArrayBuffer>, scale: number, check: () => void) {
    if (!this.ready) {
      await this.request('load', {
        options: { lstmOnly: true, corePath: '/reader/tesseract-core-lstm.js', logging: false },
      })
      check()
      await this.request('loadLanguage', {
        langs: 'eng',
        options: {
          langPath: location.origin + '/reader',
          cacheMethod: 'none',
          gzip: true,
          lstmOnly: true,
        },
      })
      check()
      await this.request('initialize', {
        langs: 'eng',
        oem: 1,
        config: { tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' },
      })
      check()
      this.ready = true
    }
    const result = await this.request<Page>(
      'recognize',
      { image, options: {}, output: { blocks: true, text: false } },
      [image.buffer],
    )
    check()
    const words: Token[] = []
    for (const block of result.blocks ?? [])
      for (const p of block.paragraphs)
        for (const line of p.lines)
          for (const word of line.words) {
            const { x0, y0, x1, y1 } = word.bbox
            words.push({
              text: word.text,
              x: x0 / scale,
              y: (y0 + y1) / 2 / scale,
              width: (x1 - x0) / scale,
              height: (y1 - y0) / scale,
            })
          }
    return words
  }
  destroy() {
    window.clearTimeout(this.bootstrap)
    this.port.onmessage = null
    this.port.onerror = null
    this.port.terminate()
  }
}

export async function digitalWords(page: PDFPageProxy, check: () => void) {
  const stream = page.streamTextContent().getReader()
  const words: Token[] = []
  let chars = 0
  for (;;) {
    const packet = await stream.read()
    check()
    if (packet.done) break
    for (const item of packet.value.items) {
      if (!('str' in item) || !item.str.trim()) continue
      chars += item.str.length
      if (words.length >= limits.words || chars > 100000 || item.str.length > 1000)
        throw new ReaderProblem('Too much text on one page. Choose a simpler export.')
      const [a, b, , , x, y] = item.transform
      const height = Math.abs(item.height) || Math.hypot(a, b) || 10
      words.push({ text: item.str, x, y: -y - height * 0.5, width: Math.abs(item.width), height })
    }
  }
  return words
}

/** A large raster may contain rows even when the bank prints a digital header. */
export async function needsOCR(page: PDFPageProxy, pdf: typeof import('pdfjs-dist'), words: Token[]) {
  const layer = words.map((w) => w.text).join(' ')
  if (
    words.length < 4 ||
    !/\d[.,]\d{2}/.test(layer) ||
    /[\uFFFD\u0000]/.test(layer) ||
    !/\b[A-Z]{3,}\b/i.test(layer)
  )
    return true
  const ops = await page.getOperatorList({ annotationMode: pdf.AnnotationMode.DISABLE })
  return ops.fnArray.some((op, i) => {
    const [item, w, h] = ops.argsArray[i] ?? []
    if (op === pdf.OPS.paintImageXObject) return Number(w) * Number(h) > 240_000
    if (op === pdf.OPS.paintInlineImageXObject) return Number(item?.width) * Number(item?.height) > 240_000
    return false
  })
}

export function toPNG(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new ReaderProblem('Page image unavailable. Try a smaller export.'))
    }, 'image/png'),
  )
}
