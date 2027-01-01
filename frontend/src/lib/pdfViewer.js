import * as pdfjsLib from 'pdfjs-dist'
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { reconstructPageTextFromItems } from './pdfTextLayout.js'

export {
  getNextSpreadPage,
  getPrevSpreadPage,
  getVisibleSpread,
} from './pdfSpread'
export { reconstructPageTextFromItems } from './pdfTextLayout.js'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker

const DEFAULT_MAX_DPR = 2
const MAX_CANVAS_SIDE = 4096
const MAX_CANVAS_PIXELS = 12_000_000
const TEXT_YIELD_PAGE_INTERVAL = 4

const baseUrl = import.meta.env.BASE_URL.endsWith('/')
  ? import.meta.env.BASE_URL
  : `${import.meta.env.BASE_URL}/`

const PDFJS_ASSET_URLS = {
  cMapUrl: `${baseUrl}pdfjs/cmaps/`,
  cMapPacked: true,
  standardFontDataUrl: `${baseUrl}pdfjs/standard_fonts/`,
  wasmUrl: `${baseUrl}pdfjs/wasm/`,
  iccUrl: `${baseUrl}pdfjs/iccs/`,
}

// Serialize render tasks per canvas so React StrictMode double-mounts or rapid
// page/zoom changes never overlap two page.render() calls on the same canvas.
const canvasRenderQueues = new WeakMap()
const documentLoadingTasks = new WeakMap()

/**
 * Convert a File, Blob, or Uint8Array into a Uint8Array without mutating an existing Uint8Array.
 *
 * @param {File | Blob | Uint8Array} source
 * @returns {Promise<Uint8Array>}
 */
export async function toPdfBytes(source) {
  if (source instanceof Uint8Array) {
    return source
  }
  const buffer = await source.arrayBuffer()
  return new Uint8Array(buffer)
}

/**
 * Load a PDF document from Uint8Array or File without detaching the caller's ArrayBuffer.
 *
 * @param {Uint8Array | File | Blob} source
 * @returns {Promise<{ pdfDocument: import('pdfjs-dist').PDFDocumentProxy, bytes: Uint8Array, numPages: number }>}
 */
export async function loadPdfDocument(source) {
  const bytes = await toPdfBytes(source)
  // Always clone before passing to pdf.js so worker transfer never detaches bytes.
  const loadingTask = pdfjsLib.getDocument({
    data: bytes.slice(),
    ...PDFJS_ASSET_URLS,
  })
  const pdfDocument = await loadingTask.promise
  documentLoadingTasks.set(pdfDocument, loadingTask)

  return {
    pdfDocument,
    bytes,
    numPages: pdfDocument.numPages,
  }
}

/**
 * Release a loaded PDF document and its worker resources.
 *
 * @param {import('pdfjs-dist').PDFDocumentProxy | null | undefined} pdfDocument
 * @returns {Promise<void>}
 */
export async function destroyPdfDocument(pdfDocument) {
  if (!pdfDocument) {
    return
  }

  const loadingTask = documentLoadingTasks.get(pdfDocument)
  documentLoadingTasks.delete(pdfDocument)

  if (typeof pdfDocument.destroy === 'function') {
    await pdfDocument.destroy()
    return
  }
  if (loadingTask && typeof loadingTask.destroy === 'function') {
    await loadingTask.destroy()
    return
  }
  if (typeof pdfDocument.cleanup === 'function') {
    await pdfDocument.cleanup(false)
  }
}

/**
 * Check whether an error originated from cancelling a pdf.js renderTask.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function isRenderCancelledError(error) {
  return (
    error instanceof pdfjsLib.RenderingCancelledException ||
    error?.name === 'RenderingCancelledException'
  )
}

/**
 * Measure a page's unscaled dimensions (at scale=1) for layout & Fit Width math.
 *
 * @param {import('pdfjs-dist').PDFDocumentProxy} pdfDocument
 * @param {number} pageNumber
 * @param {number} [rotation=0]
 * @returns {Promise<{ width: number, height: number }>}
 */
export async function getPageBaseSize(pdfDocument, pageNumber, rotation = 0) {
  const page = await pdfDocument.getPage(pageNumber)
  const viewport = page.getViewport({ scale: 1, rotation })
  return {
    width: viewport.width,
    height: viewport.height,
  }
}

function computeBoundedOutputScale(viewport, maxDevicePixelRatio) {
  const cappedDpr = Math.min(window.devicePixelRatio || 1, maxDevicePixelRatio)
  const sideCap = Math.min(
    MAX_CANVAS_SIDE / Math.max(viewport.width, 1),
    MAX_CANVAS_SIDE / Math.max(viewport.height, 1),
  )
  const areaCap = Math.sqrt(
    MAX_CANVAS_PIXELS / Math.max(viewport.width * viewport.height, 1),
  )
  return Math.max(0.5, Math.min(cappedDpr, sideCap, areaCap))
}

/**
 * Render a PDF page onto a canvas with bounded devicePixelRatio scaling and safe cancellation.
 *
 * @param {object} options
 * @param {import('pdfjs-dist').PDFDocumentProxy} options.pdfDocument
 * @param {number} options.pageNumber
 * @param {HTMLCanvasElement} options.canvas
 * @param {number} [options.scale=1]
 * @param {number} [options.rotation=0]
 * @param {number} [options.maxDevicePixelRatio=2]
 * @returns {{ promise: Promise<boolean>, cancel: () => void }}
 */
export function renderPageToCanvas({
  pdfDocument,
  pageNumber,
  canvas,
  scale = 1,
  rotation = 0,
  maxDevicePixelRatio = DEFAULT_MAX_DPR,
}) {
  let cancelled = false
  let activeRenderTask = null

  const previousQueue = canvasRenderQueues.get(canvas) ?? Promise.resolve()

  const currentRender = previousQueue
    .catch(() => {})
    .then(async () => {
      if (cancelled) {
        return false
      }

      const page = await pdfDocument.getPage(pageNumber)
      if (cancelled) {
        return false
      }

      const viewport = page.getViewport({ scale, rotation })
      const outputScale = computeBoundedOutputScale(viewport, maxDevicePixelRatio)

      canvas.width = Math.max(1, Math.floor(viewport.width * outputScale))
      canvas.height = Math.max(1, Math.floor(viewport.height * outputScale))
      canvas.style.width = `${Math.floor(viewport.width)}px`
      canvas.style.height = `${Math.floor(viewport.height)}px`

      const canvasContext = canvas.getContext('2d')
      const transform =
        outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined

      activeRenderTask = page.render({
        canvas,
        canvasContext,
        viewport,
        transform,
      })

      try {
        await activeRenderTask.promise
        return !cancelled
      } catch (error) {
        if (isRenderCancelledError(error) || cancelled) {
          return false
        }
        throw error
      } finally {
        activeRenderTask = null
      }
    })

  canvasRenderQueues.set(canvas, currentRender)

  return {
    promise: currentRender,
    cancel: () => {
      cancelled = true
      if (activeRenderTask) {
        activeRenderTask.cancel()
      }
    },
  }
}

/**
 * Extract plain searchable text for a single PDF page.
 *
 * @param {import('pdfjs-dist').PDFDocumentProxy} pdfDocument
 * @param {number} pageNumber
 * @param {{ docKey?: string, docTitle?: string }} [options]
 * @returns {Promise<string>}
 */
export async function extractPageText(pdfDocument, pageNumber, options = {}) {
  const page = await pdfDocument.getPage(pageNumber)
  const viewport = page.getViewport({ scale: 1 })
  const textContent = await page.getTextContent()
  return reconstructPageTextFromItems(textContent.items, {
    viewportHeight: viewport.height,
    docKey: options?.docKey || '',
    pageNumber,
    docTitle: options?.docTitle || '',
  })
}

/**
 * Extract searchable text across every page of a PDF document incrementally,
 * yielding periodically so large PDFs do not block page rendering or UI events.
 *
 * @param {import('pdfjs-dist').PDFDocumentProxy} pdfDocument
 * @param {AbortSignal} [signal]
 * @returns {Promise<string[]>}
 */
export async function extractDocumentText(pdfDocument, signal) {
  const pagesText = new Array(pdfDocument.numPages).fill('')

  for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber += 1) {
    if (signal?.aborted) {
      return pagesText
    }
    try {
      pagesText[pageNumber - 1] = await extractPageText(pdfDocument, pageNumber)
    } catch (error) {
      console.error(`Failed to extract text for page ${pageNumber}:`, error)
    }
    if (pageNumber % TEXT_YIELD_PAGE_INTERVAL === 0) {
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    }
  }

  return pagesText
}
