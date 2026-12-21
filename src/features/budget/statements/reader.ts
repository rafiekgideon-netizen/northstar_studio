import type { PDFDocumentLoadingTask, PDFWorker, RenderTask } from 'pdfjs-dist'
import { digitalWords, limits, LocalOCR, needsOCR, ReaderProblem, renderScale, toPNG } from './extraction'
import { detectPeriod, parsePages, type Extraction, type ReadPage } from './parser'

export { limits }
export type ReaderProgress = {
  page: number
  pages: number
  stage: 'loading' | 'text' | 'ocr' | 'review'
  period: string | null
}
type Options = { signal: AbortSignal; onProgress: (progress: ReaderProgress) => void; password?: string }

export async function validateDocument(file: File) {
  if (!file.size || file.size > limits.bytes) throw new ReaderProblem('Choose a non-empty PDF up to 12 MiB.')
  if (
    (file.type && !['application/pdf', 'application/octet-stream'].includes(file.type.toLowerCase())) ||
    (!file.type && !file.name.toLowerCase().endsWith('.pdf'))
  )
    throw new ReaderProblem('Choose a PDF bank statement.')
  const signature = await file.slice(0, 8).text()
  if (!/^%PDF-\d\.\d/.test(signature))
    throw new ReaderProblem('Missing PDF signature. Choose a readable PDF bank statement.')
}

/** No viewer or annotation layer, no script manager, no URL input and no server path.
 * PDF.js receives file bytes in a dedicated worker. OCR replaces a weak page's
 * layer as a unit. It is never appended as a second set of transactions. */
export async function readStatement(
  file: File,
  { signal, onProgress, password }: Options,
): Promise<Extraction> {
  const pages: ReadPage[] = []
  const progress: ReaderProgress = { page: 0, pages: 0, stage: 'loading', period: null }
  let stopped = false
  let timeout: number | undefined
  let bootstrap: number | undefined
  let port: Worker | undefined
  let worker: PDFWorker | undefined
  let task: PDFDocumentLoadingTask | undefined
  let ocr: LocalOCR | undefined
  let canvas: HTMLCanvasElement | undefined
  let render: RenderTask | undefined
  let source: Uint8Array<ArrayBuffer> | undefined
  const aborted = () => new DOMException('Reading cancelled.', 'AbortError')
  const check = () => {
    if (stopped || signal.aborted) throw aborted()
  }
  const update = (stage: ReaderProgress['stage']) => {
    check()
    progress.stage = stage
    onProgress({ ...progress })
    check()
  }
  function releaseCanvas() {
    if (canvas) canvas.width = canvas.height = 0
    canvas = undefined
  }
  const interrupt = Promise.withResolvers<never>()
  const cancel = () => interrupt.reject(aborted())
  const run = async () => {
    update('loading')
    await validateDocument(file)
    check()
    if (!crypto.subtle)
      throw new ReaderProblem('Open the installed app or a secure local connection to read files.')
    const moduleURL = `${'/reader'}/pdf.mjs`
    const pdf: typeof import('pdfjs-dist') = await import(/* @vite-ignore */ moduleURL).catch(() => {
      throw new ReaderProblem('The local PDF reader is unavailable. Retry or use manual entry.')
    })
    check()
    source = new Uint8Array(await file.arrayBuffer())
    if (stopped || signal.aborted) {
      source.fill(0)
      throw aborted()
    }
    check()
    const digest = await crypto.subtle.digest('SHA-256', source)
    const fingerprint = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
    check()
    // Supply the port directly. A missing worker must never trigger main-thread parsing.
    port = new Worker('/reader/pdf.worker.mjs', { type: 'module' })
    const fail = () =>
      interrupt.reject(new ReaderProblem('PDF worker unavailable. Retry or use manual entry.'))
    // Some WebViews silently drop a blocked worker without dispatching error.
    bootstrap = window.setTimeout(fail, 12000)
    port.addEventListener('message', () => window.clearTimeout(bootstrap), { once: true })
    port.onerror = (e) => {
      e.preventDefault()
      fail()
    }
    worker = pdf.PDFWorker.create({ port, verbosity: 0 })
    task = pdf.getDocument({
      worker,
      data: source,
      password,
      verbosity: 0,
      disableAutoFetch: true,
      disableRange: true,
      disableStream: true,
      enableXfa: false,
      disableWorkerRendering: true,
      useWasm: false,
      useWorkerFetch: false,
      useSystemFonts: false,
      disableFontFace: true,
      standardFontDataUrl: location.origin + '/reader/standard_fonts/',
      canvasMaxAreaInBytes: limits.pixels * 4,
      maxImageSize: limits.sourcePixels,
      stopAtErrors: true,
    })
    password = undefined
    const documentProxy = await task.promise
    check()
    const permissions = await documentProxy.getPermissions()
    check()
    if (permissions && !permissions.has(pdf.PermissionFlag.COPY))
      throw new ReaderProblem(
        'This PDF restricts copying. Choose an export that allows extraction or enter rows manually.',
      )
    progress.pages = documentProxy.numPages
    if (!progress.pages || progress.pages > limits.pages)
      throw new ReaderProblem('Choose a PDF with 1 to 24 pages.')
    for (let n = 1; n <= progress.pages; n++) {
      progress.page = n
      update('text')
      const page = await documentProxy.getPage(n)
      check()
      const words = await digitalWords(page, check)
      const item: ReadPage = { page: n, words, ocr: false }
      if (await needsOCR(page, pdf, words)) {
        update('ocr')
        const base = page.getViewport({ scale: 1, rotation: 0 })
        const scale = renderScale(base.width, base.height)
        const rotations = [...new Set([0, page.rotate, 90, 270, 180])]
        for (const rotation of rotations) {
          check()
          const viewport = page.getViewport({ scale, rotation })
          canvas = document.createElement('canvas')
          canvas.width = Math.floor(viewport.width)
          canvas.height = Math.floor(viewport.height)
          render = page.render({
            canvas,
            viewport,
            annotationMode: pdf.AnnotationMode.DISABLE,
            background: 'white',
          })
          await render.promise
          render = undefined
          check()
          const image = new Uint8Array(await (await toPNG(canvas)).arrayBuffer())
          releaseCanvas()
          try {
            check()
            ocr ??= new LocalOCR()
            const layer = await ocr.read(image, scale, check)
            if (layer.length > limits.words)
              throw new ReaderProblem('Page too dense for OCR. Choose a simpler export.')
            item.ocr = true
            if (rotation === 0 || layer.length > item.words.length) item.words = layer
            const readAmount = layer.some((w) => /\d[.,]\d{2}/.test(w.text))
            const lettering = layer.some((w) => /[A-Za-z]{3,}/.test(w.text))
            if (readAmount && lettering) {
              item.words = layer
              break
            }
          } finally {
            if (image.byteLength) image.fill(0)
          }
        }
      }
      check()
      progress.period ??= detectPeriod(
        item.words
          .slice(0, 35)
          .map((w) => w.text)
          .join(' '),
      )
      pages.push(item)
      page.cleanup()
    }
    update('review')
    return parsePages(pages, fingerprint)
  }
  try {
    signal.addEventListener('abort', cancel, { once: true })
    timeout = window.setTimeout(
      () => interrupt.reject(new ReaderProblem('Two-minute reading limit reached. Choose a shorter export.')),
      limits.timeoutMs,
    )
    return await Promise.race([run(), interrupt.promise])
  } catch (error) {
    if (signal.aborted) throw aborted()
    if (error instanceof ReaderProblem) throw error
    if (error instanceof Error && error.name === 'PasswordException') {
      const prompt = new Error('This PDF needs its correct password. Try again or choose an unlocked export.')
      prompt.name = 'PasswordError'
      throw prompt
    }
    throw new Error(
      'Damaged or unsupported PDF. Choose a readable bank export or enter transactions manually.',
    )
  } finally {
    stopped = true
    window.clearTimeout(timeout)
    window.clearTimeout(bootstrap)
    signal.removeEventListener('abort', cancel)
    render?.cancel()
    releaseCanvas()
    ocr?.destroy()
    if (source?.byteLength) source.fill(0)
    password = undefined
    pages.length = 0
    if (task) {
      const pending = task.destroy().catch(() => undefined)
      if (!signal.aborted)
        await Promise.race([pending, new Promise<void>((resolve) => window.setTimeout(resolve, 100))])
    }
    worker?.destroy()
    port?.terminate()
  }
}
