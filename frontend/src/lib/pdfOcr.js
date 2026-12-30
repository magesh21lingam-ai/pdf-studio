import { createWorker, OEM, PSM } from 'tesseract.js'
import { cleanTamilText } from './speechText.js'

const OCR_RENDER_SCALE = 2.6
const MAX_OCR_CANVAS_SIDE = 2800
const MAX_OCR_CANVAS_PIXELS = 6_000_000
const GENTLE_CONTRAST_FACTOR = 1.18
const INVISIBLE_OCR_CHARS_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g

const rawBaseUrl = import.meta.env?.BASE_URL || '/'
const base = rawBaseUrl.endsWith('/') ? rawBaseUrl : `${rawBaseUrl}/`

const TESSERACT_OPTIONS = {
  workerPath: `${base}tesseract/worker.min.js`,
  corePath: `${base}tesseract/core`,
  langPath: `${base}tesseract/lang`,
  workerBlobURL: false,
  gzip: true,
  cacheMethod: 'write',
}

export const OCR_LANGUAGE_OPTIONS = [
  { id: 'tam', label: 'Tamil (tam)' },
  { id: 'tam+eng', label: 'Tamil + English (tam+eng)' },
  { id: 'eng', label: 'English (eng)' },
]

const ocrCache = new Map()
let activeWorkerState = null
let activeProgressCallback = null
let ocrJobChain = Promise.resolve()

function normalizeLangList(lang) {
  if (Array.isArray(lang)) {
    return lang.filter(Boolean)
  }
  if (typeof lang === 'string' && lang.includes('+')) {
    return lang
      .split('+')
      .map((item) => item.trim())
      .filter(Boolean)
  }
  if (typeof lang === 'string' && lang.trim()) {
    return [lang.trim()]
  }
  return ['tam', 'eng']
}

function getLangKey(lang) {
  return normalizeLangList(lang).join('+')
}

const COMPOUND_HYPHEN_PREFIXES = new Set([
  'self',
  'well',
  'non',
  'ex',
  'half',
  'vice',
  'all',
  'cross',
  'full',
  'part',
  'long',
  'short',
  'old',
  'new',
  'high',
  'low',
  'co',
  'anti',
  'semi',
  'multi',
  'ultra',
])

/**
 * Clean raw OCR output: remove invisible zero-width/bidi characters,
 * de-hyphenate wrapped lines before collapsing single newlines, and keep paragraph breaks.
 * Does NOT expand abbreviations so copied text preserves printed spelling.
 *
 * @param {string} rawText
 * @returns {string}
 */
export function cleanOcrText(rawText) {
  if (typeof rawText !== 'string') {
    return ''
  }

  let normalized = rawText
    .replace(INVISIBLE_OCR_CHARS_REGEX, '')
    .replace(/\u00AD/g, '')
    .replace(/\r\n?/g, '\n')
    .trim()

  if (!normalized) {
    return ''
  }

  normalized = normalized.replace(
    /([A-Za-z\u0B80-\u0BFF]+)[-‐‑][ \t]*\n[ \t]*([a-z\u0B80-\u0BFF]+)/g,
    (_match, prefix, suffix) =>
      COMPOUND_HYPHEN_PREFIXES.has(prefix.toLowerCase())
        ? `${prefix}-${suffix}`
        : `${prefix}${suffix}`,
  )

  return cleanTamilText(normalized)
}

function enhanceCanvasForOcr(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx || canvas.width === 0 || canvas.height === 0) {
    return
  }

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const pixels = imageData.data
  const pixelCount = canvas.width * canvas.height
  const histogram = new Uint32Array(256)
  const luminances = new Uint8Array(pixelCount)

  for (let p = 0, idx = 0; p < pixelCount; p += 1, idx += 4) {
    const lum = Math.min(
      255,
      Math.max(
        0,
        Math.round(
          0.299 * pixels[idx] +
            0.587 * pixels[idx + 1] +
            0.114 * pixels[idx + 2],
        ),
      ),
    )
    luminances[p] = lum
    histogram[lum] += 1
  }

  // Gentle percentile stretch (1st..98th) preserves faint Tamil pulli dots without hard binarization.
  const lowTarget = Math.floor(pixelCount * 0.01)
  const highTarget = Math.floor(pixelCount * 0.98)
  let cumulative = 0
  let pLow = 0
  let pHigh = 255

  for (let bin = 0; bin < 256; bin += 1) {
    cumulative += histogram[bin]
    if (cumulative >= lowTarget) {
      pLow = bin
      break
    }
  }

  cumulative = 0
  for (let bin = 0; bin < 256; bin += 1) {
    cumulative += histogram[bin]
    if (cumulative >= highTarget) {
      pHigh = bin
      break
    }
  }

  const usePercentileStretch = pHigh - pLow >= 32
  const span = Math.max(1, pHigh - pLow)

  for (let p = 0, idx = 0; p < pixelCount; p += 1, idx += 4) {
    const lum = luminances[p]
    const base = usePercentileStretch
      ? Math.min(255, Math.max(0, ((lum - pLow) * 255) / span))
      : lum
    const enhanced = Math.min(
      255,
      Math.max(0, Math.round((base - 128) * GENTLE_CONTRAST_FACTOR + 128)),
    )
    pixels[idx] = enhanced
    pixels[idx + 1] = enhanced
    pixels[idx + 2] = enhanced
  }

  ctx.putImageData(imageData, 0, 0)
}

async function renderPageForOcr(pdfDoc, pageNumber) {
  const page = await pdfDoc.getPage(pageNumber)
  const baseViewport = page.getViewport({ scale: 1 })

  const sideCap = Math.min(
    MAX_OCR_CANVAS_SIDE / Math.max(baseViewport.width, 1),
    MAX_OCR_CANVAS_SIDE / Math.max(baseViewport.height, 1),
  )
  const areaCap = Math.sqrt(
    MAX_OCR_CANVAS_PIXELS /
      Math.max(baseViewport.width * baseViewport.height, 1),
  )
  const scale = Math.max(0.75, Math.min(OCR_RENDER_SCALE, sideCap, areaCap))
  const viewport = page.getViewport({ scale })

  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.floor(viewport.width))
  canvas.height = Math.max(1, Math.floor(viewport.height))

  const canvasContext = canvas.getContext('2d', { willReadFrequently: true })
  await page.render({
    canvas,
    canvasContext,
    viewport,
  }).promise

  enhanceCanvasForOcr(canvas)
  return canvas
}

async function getReusableWorker(lang) {
  const langs = normalizeLangList(lang)
  const langKey = langs.join('+')

  if (activeWorkerState && activeWorkerState.langKey === langKey) {
    return activeWorkerState.worker
  }

  if (activeWorkerState) {
    const previousWorker = activeWorkerState.worker
    activeWorkerState = null
    await previousWorker.terminate()
  }

  const worker = await createWorker(langs, OEM.LSTM_ONLY, {
    ...TESSERACT_OPTIONS,
    logger: (message) => {
      if (activeProgressCallback && message) {
        activeProgressCallback(message)
      }
    },
  })

  activeWorkerState = { langKey, worker }
  return worker
}

/**
 * Terminate any active reusable Tesseract worker to free memory.
 */
export async function terminateOcrWorker() {
  activeProgressCallback = null
  if (!activeWorkerState) {
    return
  }
  const worker = activeWorkerState.worker
  activeWorkerState = null
  await worker.terminate()
}

/**
 * Clear the in-memory per-page OCR cache (e.g., when loading a new PDF).
 */
export function clearOcrCache() {
  ocrCache.clear()
}

/**
 * Retrieve cached OCR text for a page if already recognized.
 *
 * @param {string} fileFingerprint
 * @param {string | string[]} lang
 * @param {number} pageNumber
 * @returns {string | undefined}
 */
export function getCachedOcrText(fileFingerprint, lang, pageNumber) {
  const key = `${fileFingerprint}:${getLangKey(lang)}:${pageNumber}`
  return ocrCache.get(key)
}

/**
 * Run offline browser OCR on a single PDF page and return cleaned text.
 *
 * @param {import('pdfjs-dist').PDFDocumentProxy} pdfDoc
 * @param {number} pageNumber
 * @param {object} [options]
 * @param {string | string[]} [options.lang='tam+eng']
 * @param {string} [options.psm=PSM.SINGLE_BLOCK]
 * @param {string} [options.fileFingerprint='default']
 * @param {(progress: { status: string, progress: number }) => void} [options.onProgress]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<string>}
 */
export function ocrPdfPage(
  pdfDoc,
  pageNumber,
  {
    lang = 'tam+eng',
    psm = PSM.SINGLE_BLOCK,
    fileFingerprint = 'default',
    onProgress,
    signal,
  } = {},
) {
  const langKey = getLangKey(lang)
  const cacheKey = `${fileFingerprint}:${langKey}:${pageNumber}`

  if (ocrCache.has(cacheKey)) {
    return Promise.resolve(ocrCache.get(cacheKey))
  }

  const job = ocrJobChain
    .catch(() => {})
    .then(async () => {
      if (signal?.aborted) {
        const abortError = new Error('OCR aborted')
        abortError.name = 'AbortError'
        throw abortError
      }

      if (ocrCache.has(cacheKey)) {
        return ocrCache.get(cacheKey)
      }

      let tempCanvas = null
      activeProgressCallback = (message) => {
        if (onProgress && !signal?.aborted) {
          onProgress({
            status: message.status || 'recognizing text',
            progress: Number.isFinite(message.progress) ? message.progress : 0,
          })
        }
      }

      try {
        tempCanvas = await renderPageForOcr(pdfDoc, pageNumber)
        if (signal?.aborted) {
          const abortError = new Error('OCR aborted')
          abortError.name = 'AbortError'
          throw abortError
        }

        const worker = await getReusableWorker(langKey)
        if (signal?.aborted) {
          const abortError = new Error('OCR aborted')
          abortError.name = 'AbortError'
          throw abortError
        }

        // PSM.SINGLE_BLOCK (6) assumes uniform book text blocks (default);
        // callers can pass PSM.AUTO (3) for multi-region title pages or mixed columns.
        // Never apply tessedit_char_blacklist here — clean stray Latin leaks in post-processing.
        await worker.setParameters({
          tessedit_pageseg_mode: psm,
          user_defined_dpi: '300',
        })

        const { data } = await worker.recognize(tempCanvas)
        const cleaned = cleanOcrText(data?.text || '')

        if (!signal?.aborted) {
          ocrCache.set(cacheKey, cleaned)
        }
        return cleaned
      } finally {
        activeProgressCallback = null
        if (tempCanvas) {
          tempCanvas.width = 0
          tempCanvas.height = 0
        }
      }
    })

  ocrJobChain = job
  return job
}
