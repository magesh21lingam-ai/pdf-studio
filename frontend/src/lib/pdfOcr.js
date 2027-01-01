import { createWorker, OEM, PSM } from 'tesseract.js'
import {
  clearHeaderFooterHistory,
  isDecorativeArtifactLine,
  shouldDropMarginCandidate,
} from './headerFooterFilter.js'
import { cleanTamilText, isPageNumberLine } from './speechText.js'

const SCAN_OCR_RENDER_SCALE = 2.6
const DIGITAL_OCR_RENDER_SCALE = 3.2
const MAX_SCAN_OCR_SIDE = 2800
const MAX_DIGITAL_OCR_SIDE = 3200
const MAX_SCAN_OCR_PIXELS = 6_000_000
const MAX_DIGITAL_OCR_PIXELS = 8_500_000
const VISION_OCR_TARGET_HEIGHT = 1280
const VISION_OCR_MAX_SIDE = 1440
const VISION_OCR_JPEG_QUALITY = 0.82
const VISION_FETCH_TIMEOUT_MS = 55_000
const OCR_CANVAS_PADDING_PX = 20
const ENG_SPAN_PADDING_PX = 16
const ENG_SPAN_QUOTE_INSET_PX = 2
const GENTLE_CONTRAST_FACTOR = 1.18
const INVISIBLE_OCR_CHARS_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g
const TAMIL_NUMERAL_REGEX = /[\u0BE6-\u0BEF]/
const TAMIL_LETTER_REGEX = /[\u0B85-\u0BB9]/
const ASCII_LETTER_REGEX = /[A-Za-z]/
const ASCII_ALNUM_REGEX = /[A-Za-z0-9]/
const NON_TAMIL_SPAN_CHAR_REGEX = /[A-Za-z0-9\u0BE6-\u0BEF]/
const LONE_PUNCT_REGEX = /^[\s.,?!;:'"“”‘’()[\]{}\-—–…।*•~|^_`]+$/
const LONE_PAGE_NUMBER_REGEX = /^[\s(*\-—–•[\]{}]*\d{1,4}[\s)*\-—–•[\]{}]*$/
const EDGE_WRAP_PUNCT_REGEX = /^['"“”‘’()[\]{}.,?!;:\-—–…]+|['"“”‘’()[\]{}.,?!;:\-—–…]+$/g
const NON_TAMIL_TOKEN_CHAR_REGEX = /[A-Za-z0-9\u0BE6-\u0BEF@#$%&*+=<>~^|\\`]/g
const UNEXPECTED_MIXED_CHAR_REGEX =
  /[^\u0B80-\u0BFF\s.,?!;:'"“”‘’()[\]{}\-—–…A-Za-z0-9]/
const DEFAULT_MAX_SPAN_GAP_PX = 40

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

export const OCR_MODE_OPTIONS = [
  { id: 'auto', label: 'Auto' },
  { id: 'always', label: 'Always OCR' },
  { id: 'text-only', label: 'Text only' },
]

const ocrCache = new Map()
const proofreadCache = new Map()
const visionCache = new Map()
const workersByLang = new Map()
let activeProgressCallback = null
let ocrJobChain = Promise.resolve()

function getSingleLangKey(lang) {
  return String(lang || '').trim().toLowerCase() === 'eng' ? 'eng' : 'tam'
}

/**
 * Determine whether a Pass-1 Tamil OCR word likely hides embedded English/non-Tamil text
 * rather than clean Tamil prose, standard punctuation, or a normal page number.
 *
 * @param {{ text?: string, confidence?: number } | string} word
 * @returns {boolean}
 */
export function isSuspiciousEnglishSpanWord(word) {
  const rawText = typeof word === 'string' ? word : String(word?.text || '')
  const trimmed = rawText.trim()
  if (!trimmed) {
    return false
  }

  if (LONE_PUNCT_REGEX.test(trimmed)) {
    return false
  }

  const confidence =
    typeof word === 'object' &&
    word !== null &&
    Number.isFinite(Number(word.confidence))
      ? Number(word.confidence)
      : 100

  // Keep high-confidence lone 1-4 digit page/chapter numbers untouched.
  if (
    LONE_PAGE_NUMBER_REGEX.test(trimmed) &&
    !TAMIL_NUMERAL_REGEX.test(trimmed) &&
    confidence >= 65
  ) {
    return false
  }

  const core = trimmed.replace(EDGE_WRAP_PUNCT_REGEX, '')
  if (!core) {
    return false
  }

  const hasTamilNumeral = TAMIL_NUMERAL_REGEX.test(core)
  const hasTamilLetter = TAMIL_LETTER_REGEX.test(core)
  const hasAsciiAlnum = ASCII_ALNUM_REGEX.test(core)

  // Rule 1: Tamil numerals (e.g. 11௬60௦) are strong legacy/English-garble signals in modern novels.
  if (hasTamilNumeral) {
    return true
  }

  // Rule 2: ASCII letters/digits mixed with unexpected non-Tamil junk.
  if (hasAsciiAlnum && UNEXPECTED_MIXED_CHAR_REGEX.test(core)) {
    return true
  }

  // Rule 3: No Tamil letters and 2+ Latin/digit/symbol characters (excluding lone page numbers).
  if (!hasTamilLetter && !/^\d{1,4}$/.test(core)) {
    const matches = core.match(NON_TAMIL_TOKEN_CHAR_REGEX) || []
    if (matches.length >= 2) {
      return true
    }
  }

  // Rule 4: Low confidence (< 65) combined with digits or non-Tamil characters.
  if (confidence < 65 && NON_TAMIL_SPAN_CHAR_REGEX.test(core)) {
    return true
  }

  return false
}

function unionBbox(a, b) {
  if (!a) {
    return b ? { ...b } : null
  }
  if (!b) {
    return { ...a }
  }
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  }
}

function hasValidBbox(bbox) {
  return (
    bbox &&
    Number.isFinite(Number(bbox.x0)) &&
    Number.isFinite(Number(bbox.y0)) &&
    Number.isFinite(Number(bbox.x1)) &&
    Number.isFinite(Number(bbox.y1)) &&
    Number(bbox.x1) > Number(bbox.x0) &&
    Number(bbox.y1) > Number(bbox.y0)
  )
}

function computeLineMaxGapPx(words, explicitMaxGapPx) {
  if (Number.isFinite(explicitMaxGapPx) && explicitMaxGapPx >= 0) {
    return explicitMaxGapPx
  }
  const heights = []
  for (const word of words) {
    if (hasValidBbox(word?.bbox)) {
      heights.push(word.bbox.y1 - word.bbox.y0)
    }
  }
  if (heights.length === 0) {
    return DEFAULT_MAX_SPAN_GAP_PX
  }
  heights.sort((a, b) => a - b)
  const medianHeight = heights[Math.floor(heights.length / 2)]
  return Math.max(24, Math.round(medianHeight * 1.15))
}

/**
 * Merge adjacent flagged words on a single line (bridging short gaps and lone wrapping
 * quotes) into bounding-box spans so multi-word English phrases stay intact.
 *
 * @param {Array<{ text?: string, confidence?: number, bbox?: { x0: number, y0: number, x1: number, y1: number } }>} words
 * @param {number} [maxGapPx]
 * @returns {Array<{ startIndex: number, endIndex: number, text: string, bbox: { x0: number, y0: number, x1: number, y1: number } | null, tamConf: number, wordCount: number }>}
 */
export function mergeFlaggedWordSpans(words, maxGapPx) {
  if (!Array.isArray(words) || words.length === 0) {
    return []
  }

  const gapLimit = computeLineMaxGapPx(words, maxGapPx)
  const spans = []
  let current = null

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]
    if (!isSuspiciousEnglishSpanWord(word)) {
      continue
    }

    const wordConf = Number.isFinite(Number(word?.confidence))
      ? Number(word.confidence)
      : 0
    const wordBbox = hasValidBbox(word?.bbox)
      ? {
          x0: Number(word.bbox.x0),
          y0: Number(word.bbox.y0),
          x1: Number(word.bbox.x1),
          y1: Number(word.bbox.y1),
        }
      : null

    if (!current) {
      current = {
        startIndex: index,
        endIndex: index,
        confSum: wordConf,
        flaggedCount: 1,
        bbox: wordBbox,
      }
      continue
    }

    const betweenWords = words.slice(current.endIndex + 1, index)
    const onlyPunctBetween = betweenWords.every((item) =>
      LONE_PUNCT_REGEX.test(String(item?.text || '').trim()),
    )

    const gapOk =
      current.bbox && wordBbox
        ? wordBbox.x0 - current.bbox.x1 <= gapLimit
        : index === current.endIndex + 1

    if (onlyPunctBetween && gapOk) {
      current.endIndex = index
      current.confSum += wordConf
      current.flaggedCount += 1
      current.bbox = unionBbox(current.bbox, wordBbox)
    } else {
      spans.push({
        startIndex: current.startIndex,
        endIndex: current.endIndex,
        text: words
          .slice(current.startIndex, current.endIndex + 1)
          .map((item) => String(item?.text || '').trim())
          .filter(Boolean)
          .join(' '),
        bbox: current.bbox,
        tamConf: Number((current.confSum / current.flaggedCount).toFixed(1)),
        wordCount: current.endIndex - current.startIndex + 1,
      })
      current = {
        startIndex: index,
        endIndex: index,
        confSum: wordConf,
        flaggedCount: 1,
        bbox: wordBbox,
      }
    }
  }

  if (current) {
    spans.push({
      startIndex: current.startIndex,
      endIndex: current.endIndex,
      text: words
        .slice(current.startIndex, current.endIndex + 1)
        .map((item) => String(item?.text || '').trim())
        .filter(Boolean)
        .join(' '),
      bbox: current.bbox,
      tamConf: Number((current.confSum / current.flaggedCount).toFixed(1)),
      wordCount: current.endIndex - current.startIndex + 1,
    })
  }

  return spans
}

/**
 * Decide whether an English Pass-2 OCR result should replace a flagged Tamil span.
 *
 * @param {{ engText?: string, engConf?: number, tamConf?: number, spanText?: string }} candidate
 * @returns {{ accepted: boolean, text: string }}
 */
export function shouldAcceptEnglishCandidate({
  engText = '',
  engConf = 0,
  tamConf = 0,
  spanText = '',
} = {}) {
  const trimmed = typeof engText === 'string' ? engText.trim() : ''
  if (!trimmed) {
    return { accepted: false, text: '' }
  }

  const cleaned = trimmed
    .replace(/^['"“”‘’]+\s*/g, '')
    .replace(/\s*['"“”‘’]+(?=[.?!,]*$)/g, '')
    .trim()

  if (!cleaned) {
    return { accepted: false, text: '' }
  }

  if (!ASCII_LETTER_REGEX.test(cleaned)) {
    return { accepted: false, text: cleaned }
  }

  // Reject candidates containing stray Tamil code points.
  if (/[\u0B80-\u0BFF]/.test(cleaned)) {
    return { accepted: false, text: cleaned }
  }

  const safeEngConf = Number.isFinite(Number(engConf)) ? Number(engConf) : 0
  const safeTamConf = Number.isFinite(Number(tamConf)) ? Number(tamConf) : 0
  const meetsConfidence =
    safeEngConf >= 65 || (safeEngConf >= 55 && safeEngConf >= safeTamConf + 10)

  if (!meetsConfidence) {
    return { accepted: false, text: cleaned }
  }

  const spanLen = Math.max(1, String(spanText || '').trim().length)
  if (cleaned.length > Math.max(24, spanLen * 3)) {
    return { accepted: false, text: cleaned }
  }

  return { accepted: true, text: cleaned }
}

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

  // Rejoin broken Latin/English wrapped words only (never merge Tamil wrapped lines).
  normalized = normalized.replace(
    /([A-Za-z]+)[-‐‑][ \t]*\n[ \t]*([a-z]+)/g,
    (_match, prefix, suffix) =>
      COMPOUND_HYPHEN_PREFIXES.has(prefix.toLowerCase())
        ? `${prefix}-${suffix}`
        : `${prefix}${suffix}`,
  )

  return cleanTamilText(normalized)
}

function enhanceCanvasForOcr(canvas, { isDigitalPage = false } = {}) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx || canvas.width === 0 || canvas.height === 0) {
    return
  }

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const pixels = imageData.data
  const pixelCount = canvas.width * canvas.height

  // Digital/typed PDFs with crisp vector glyphs need pure grayscale without contrast boost
  // so thin Tamil pulli dots (்) and tight curves stay sharp without haloing.
  if (isDigitalPage) {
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
      pixels[idx] = lum
      pixels[idx + 1] = lum
      pixels[idx + 2] = lum
    }
    ctx.putImageData(imageData, 0, 0)
    return
  }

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

async function renderPageForOcr(pdfDoc, pageNumber, { isDigitalPage = false } = {}) {
  const page = await pdfDoc.getPage(pageNumber)
  const baseViewport = page.getViewport({ scale: 1 })

  const targetScale = isDigitalPage
    ? DIGITAL_OCR_RENDER_SCALE
    : SCAN_OCR_RENDER_SCALE
  const maxSide = isDigitalPage ? MAX_DIGITAL_OCR_SIDE : MAX_SCAN_OCR_SIDE
  const maxPixels = isDigitalPage
    ? MAX_DIGITAL_OCR_PIXELS
    : MAX_SCAN_OCR_PIXELS

  const sideCap = Math.min(
    maxSide / Math.max(baseViewport.width, 1),
    maxSide / Math.max(baseViewport.height, 1),
  )
  const areaCap = Math.sqrt(
    maxPixels / Math.max(baseViewport.width * baseViewport.height, 1),
  )
  const scale = Math.max(0.75, Math.min(targetScale, sideCap, areaCap))
  const viewport = page.getViewport({ scale })

  const contentWidth = Math.max(1, Math.floor(viewport.width))
  const contentHeight = Math.max(1, Math.floor(viewport.height))
  const rawCanvas = document.createElement('canvas')
  rawCanvas.width = contentWidth
  rawCanvas.height = contentHeight

  try {
    const rawContext = rawCanvas.getContext('2d', { willReadFrequently: true })
    await page.render({
      canvas: rawCanvas,
      canvasContext: rawContext,
      viewport,
    }).promise

    enhanceCanvasForOcr(rawCanvas, { isDigitalPage })

    // Add a clean white border so Tesseract's line detector does not clip top/bottom edge lines.
    const padding = OCR_CANVAS_PADDING_PX
    const paddedCanvas = document.createElement('canvas')
    paddedCanvas.width = contentWidth + padding * 2
    paddedCanvas.height = contentHeight + padding * 2

    const paddedContext = paddedCanvas.getContext('2d', {
      willReadFrequently: true,
    })
    paddedContext.fillStyle = '#ffffff'
    paddedContext.fillRect(0, 0, paddedCanvas.width, paddedCanvas.height)
    paddedContext.drawImage(rawCanvas, padding, padding)
    return paddedCanvas
  } finally {
    rawCanvas.width = 0
    rawCanvas.height = 0
  }
}

function cropSpanForEngOcr(sourceCanvas, bbox, spanText = '') {
  if (!hasValidBbox(bbox)) {
    return null
  }
  const srcW = sourceCanvas.width
  const srcH = sourceCanvas.height
  const rawX0 = Math.floor(bbox.x0)
  const rawY0 = Math.floor(bbox.y0)
  const rawX1 = Math.ceil(bbox.x1)
  const rawY1 = Math.ceil(bbox.y1)
  const width = rawX1 - rawX0
  const height = rawY1 - rawY0
  if (width <= 0 || height <= 0) {
    return null
  }

  const insetLeft =
    width > 24 && /^['"“”‘’]/.test(spanText) ? ENG_SPAN_QUOTE_INSET_PX : 0
  const insetRight =
    width > 24 && /['"“”‘’]$/.test(spanText) ? ENG_SPAN_QUOTE_INSET_PX : 0
  const sx = Math.max(0, Math.min(srcW - 1, rawX0 + insetLeft))
  const sy = Math.max(0, Math.min(srcH - 1, rawY0))
  const sw = Math.max(1, Math.min(srcW - sx, width - insetLeft - insetRight))
  const sh = Math.max(1, Math.min(srcH - sy, height))

  const cropCanvas = document.createElement('canvas')
  cropCanvas.width = sw + ENG_SPAN_PADDING_PX * 2
  cropCanvas.height = sh + ENG_SPAN_PADDING_PX * 2

  const ctx = cropCanvas.getContext('2d', { willReadFrequently: true })
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, cropCanvas.width, cropCanvas.height)
  ctx.drawImage(
    sourceCanvas,
    sx,
    sy,
    sw,
    sh,
    ENG_SPAN_PADDING_PX,
    ENG_SPAN_PADDING_PX,
    sw,
    sh,
  )
  return cropCanvas
}

async function getReusableWorker(singleLang) {
  const key = getSingleLangKey(singleLang)
  if (workersByLang.has(key)) {
    return workersByLang.get(key)
  }

  const worker = await createWorker(key, OEM.LSTM_ONLY, {
    ...TESSERACT_OPTIONS,
    logger: (message) => {
      if (activeProgressCallback && message) {
        activeProgressCallback(message)
      }
    },
  })

  if (key === 'eng') {
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SINGLE_LINE,
      user_defined_dpi: '300',
      debug_file: '/dev/null',
    })
  }

  workersByLang.set(key, worker)
  return worker
}

function collectParagraphStructure(data) {
  if (!Array.isArray(data?.blocks) || data.blocks.length === 0) {
    return []
  }
  const paragraphs = []
  for (const block of data.blocks) {
    if (Array.isArray(block?.paragraphs) && block.paragraphs.length > 0) {
      for (const para of block.paragraphs) {
        if (Array.isArray(para?.lines) && para.lines.length > 0) {
          paragraphs.push({ lines: para.lines, text: para.text || '' })
        } else if (typeof para?.text === 'string' && para.text.trim()) {
          paragraphs.push({ lines: null, text: para.text.trim() })
        }
      }
    } else if (typeof block?.text === 'string' && block.text.trim()) {
      paragraphs.push({ lines: null, text: block.text.trim() })
    }
  }
  return paragraphs
}

function getLineBboxFromTesseract(line, words) {
  if (hasValidBbox(line?.bbox)) {
    return {
      x0: Number(line.bbox.x0),
      y0: Number(line.bbox.y0),
      x1: Number(line.bbox.x1),
      y1: Number(line.bbox.y1),
    }
  }
  let merged = null
  if (Array.isArray(words)) {
    for (const word of words) {
      if (hasValidBbox(word?.bbox)) {
        merged = unionBbox(merged, word.bbox)
      }
    }
  }
  return merged
}

function getLineTextFromTesseract(line) {
  if (typeof line?.text === 'string' && line.text.trim()) {
    return line.text.trim()
  }
  if (Array.isArray(line?.words)) {
    return line.words
      .map((w) => String(w?.text || '').trim())
      .filter(Boolean)
      .join(' ')
  }
  return ''
}

function getDroppedMarginLineSet(structuredParagraphs, filterOptions = {}) {
  const dropped = new Set()
  const pageHeight = Number(filterOptions?.pageHeight)
  if (!Number.isFinite(pageHeight) || pageHeight <= 0) {
    return dropped
  }
  const paddingPx = Number(filterOptions?.paddingPx) || 0
  const docKey = filterOptions?.docKey || ''
  const docTitle = filterOptions?.docTitle || ''
  const pageNumber = Number(filterOptions?.pageNumber) || 0

  const topHeaderLimit = pageHeight * 0.08
  const bottomHeaderLimit = pageHeight * 0.92
  const topPageNumLimit = pageHeight * 0.14
  const bottomPageNumLimit = pageHeight * 0.84
  const records = []
  const heights = []

  for (let pIdx = 0; pIdx < structuredParagraphs.length; pIdx += 1) {
    const para = structuredParagraphs[pIdx]
    if (!Array.isArray(para.lines) || para.lines.length === 0) {
      continue
    }
    const isIsolatedBlock = para.lines.length === 1
    for (let lIdx = 0; lIdx < para.lines.length; lIdx += 1) {
      const line = para.lines[lIdx]
      const text = getLineTextFromTesseract(line)
      if (!text) {
        continue
      }
      const rawBbox = getLineBboxFromTesseract(line, line?.words)
      if (!rawBbox) {
        continue
      }
      const y0 = rawBbox.y0 - paddingPx
      const y1 = rawBbox.y1 - paddingPx
      const height = Math.max(0, y1 - y0)
      if (height > 0) {
        heights.push(height)
      }
      records.push({
        key: `${pIdx}:${lIdx}`,
        text,
        y0,
        y1,
        isIsolatedBlock,
      })
    }
  }

  if (records.length === 0) {
    return dropped
  }

  heights.sort((a, b) => a - b)
  const medianLineH =
    heights.length > 0 ? heights[Math.floor(heights.length / 2)] : 24
  const minMarginGap = Math.max(medianLineH * 0.6, pageHeight * 0.015)

  const bodyRecords = records.filter(
    (rec) => rec.y1 >= topHeaderLimit && rec.y0 <= bottomHeaderLimit,
  )
  const bodyTopY =
    bodyRecords.length > 0
      ? Math.min(...bodyRecords.map((rec) => rec.y0))
      : null
  const bodyBottomY =
    bodyRecords.length > 0
      ? Math.max(...bodyRecords.map((rec) => rec.y1))
      : null

  for (const rec of records) {
    const isPageNumOrArtifact =
      isPageNumberLine(rec.text) || isDecorativeArtifactLine(rec.text)

    // Wide-margin scanned novels: allow pure/decorated page numbers & decorative artifacts
    // inside top 14% or bottom 16% regardless of tight line gaps.
    if (
      isPageNumOrArtifact &&
      (rec.y1 < topPageNumLimit || rec.y0 > bottomPageNumLimit)
    ) {
      dropped.add(rec.key)
      continue
    }

    if (rec.y1 < topHeaderLimit) {
      const hasGap =
        rec.isIsolatedBlock ||
        bodyTopY === null ||
        bodyTopY - rec.y1 >= minMarginGap
      if (
        hasGap &&
        shouldDropMarginCandidate({
          text: rec.text,
          position: 'top',
          docKey,
          pageNumber,
          docTitle,
        })
      ) {
        dropped.add(rec.key)
      }
    } else if (rec.y0 > bottomHeaderLimit) {
      const hasGap =
        rec.isIsolatedBlock ||
        bodyBottomY === null ||
        rec.y0 - bodyBottomY >= minMarginGap
      if (
        hasGap &&
        shouldDropMarginCandidate({
          text: rec.text,
          position: 'bottom',
          docKey,
          pageNumber,
          docTitle,
        })
      ) {
        dropped.add(rec.key)
      }
    }
  }

  return dropped
}

function extractTesseractParagraphText(data, filterOptions = {}) {
  const structured = collectParagraphStructure(data)
  if (structured.length > 0) {
    const droppedLineKeys = getDroppedMarginLineSet(structured, filterOptions)
    const texts = structured
      .map((para, pIdx) => {
        if (Array.isArray(para.lines) && para.lines.length > 0) {
          return para.lines
            .map((line, lIdx) => {
              if (droppedLineKeys.has(`${pIdx}:${lIdx}`)) {
                return ''
              }
              return getLineTextFromTesseract(line)
            })
            .filter(Boolean)
            .join('\n')
        }
        return para.text
      })
      .filter(Boolean)
    if (texts.length > 0) {
      return texts.join('\n\n')
    }
  }

  if (Array.isArray(data?.paragraphs) && data.paragraphs.length > 0) {
    const paragraphs = data.paragraphs
      .map((para) => (typeof para?.text === 'string' ? para.text.trim() : ''))
      .filter(Boolean)
    if (paragraphs.length > 0) {
      return paragraphs.join('\n\n')
    }
  }

  return typeof data?.text === 'string' ? data.text : ''
}

function createAbortError() {
  const abortError = new Error('OCR aborted')
  abortError.name = 'AbortError'
  return abortError
}

async function runDualPassTamEngOcr({
  preparedCanvas,
  pageNumber,
  docKey = '',
  docTitle = '',
  psm,
  signal,
  onProgress,
}) {
  const emitProgress = (status, progress) => {
    if (onProgress && !signal?.aborted) {
      onProgress({
        status,
        progress: Math.min(1, Math.max(0, Number(progress) || 0)),
      })
    }
  }

  // Pass 1 (tam only): maps progress 0..85%.
  activeProgressCallback = (message) => {
    const raw = Number.isFinite(message?.progress) ? message.progress : 0
    emitProgress(message?.status || 'recognizing tamil text', raw * 0.85)
  }

  const tamWorker = await getReusableWorker('tam')
  if (signal?.aborted) {
    throw createAbortError()
  }

  await tamWorker.setParameters({
    tessedit_pageseg_mode: psm,
    user_defined_dpi: '300',
  })

  const { data } = await tamWorker.recognize(
    preparedCanvas,
    {},
    { text: true, blocks: true },
  )
  if (signal?.aborted) {
    throw createAbortError()
  }

  const filterOptions = {
    pageHeight: Math.max(0, preparedCanvas.height - OCR_CANVAS_PADDING_PX * 2),
    paddingPx: OCR_CANVAS_PADDING_PX,
    docKey,
    pageNumber,
    docTitle,
  }
  const rawParagraphText = extractTesseractParagraphText(data, filterOptions)
  console.debug('[pdf-studio raw OCR]', {
    pageNumber,
    lang: 'tam+eng (pass1:tam)',
    text: rawParagraphText,
  })

  const structuredParagraphs = collectParagraphStructure(data)
  if (structuredParagraphs.length === 0) {
    emitProgress('done', 1)
    return rawParagraphText
  }

  const droppedLineKeys = getDroppedMarginLineSet(
    structuredParagraphs,
    filterOptions,
  )

  // Find all suspicious non-Tamil spans across kept body lines before loading the eng worker.
  const lineEntries = []
  const pendingSpans = []
  for (let pIdx = 0; pIdx < structuredParagraphs.length; pIdx += 1) {
    const para = structuredParagraphs[pIdx]
    if (!Array.isArray(para.lines) || para.lines.length === 0) {
      lineEntries.push({ pIdx, rawLineText: para.text, words: null, spans: [] })
      continue
    }
    for (let lIdx = 0; lIdx < para.lines.length; lIdx += 1) {
      if (droppedLineKeys.has(`${pIdx}:${lIdx}`)) {
        continue
      }
      const line = para.lines[lIdx]
      const words = Array.isArray(line?.words) ? line.words : []
      const spans = words.length > 0 ? mergeFlaggedWordSpans(words) : []
      const entry = {
        pIdx,
        rawLineText:
          typeof line?.text === 'string' ? line.text.trim() : '',
        words,
        spans,
        replacements: new Map(),
      }
      lineEntries.push(entry)
      for (const span of spans) {
        if (hasValidBbox(span.bbox)) {
          pendingSpans.push({ entry, span })
        }
      }
    }
  }

  // Only initialize the eng worker when at least one flagged span exists.
  if (pendingSpans.length === 0) {
    emitProgress('done', 1)
    return rawParagraphText
  }

  // Pass 2 (eng on cropped span canvases): maps progress 85..100%.
  activeProgressCallback = null
  emitProgress('loading english span ocr', 0.85)
  const engWorker = await getReusableWorker('eng')
  if (signal?.aborted) {
    throw createAbortError()
  }
  await engWorker.setParameters({
    tessedit_pageseg_mode: PSM.SINGLE_LINE,
    user_defined_dpi: '300',
    debug_file: '/dev/null',
  })

  for (let index = 0; index < pendingSpans.length; index += 1) {
    if (signal?.aborted) {
      throw createAbortError()
    }
    const { entry, span } = pendingSpans[index]
    let cropCanvas = null
    try {
      cropCanvas = cropSpanForEngOcr(preparedCanvas, span.bbox, span.text)
      if (!cropCanvas) {
        continue
      }

      const engResult = await engWorker.recognize(
        cropCanvas,
        {},
        { text: true },
      )
      if (signal?.aborted) {
        throw createAbortError()
      }

      const trimmed = String(engResult?.data?.text || '').trim()
      const engConf = Number.isFinite(Number(engResult?.data?.confidence))
        ? Number(engResult.data.confidence)
        : 0
      const decision = shouldAcceptEnglishCandidate({
        engText: trimmed,
        engConf,
        tamConf: span.tamConf,
        spanText: span.text,
      })

      console.debug('[pdf-studio dual-pass]', {
        pageNumber,
        spanText: span.text,
        bbox: span.bbox,
        tamConf: span.tamConf,
        engText: trimmed,
        engConf,
        replaced: decision.accepted,
      })

      if (decision.accepted) {
        entry.replacements.set(span.startIndex, {
          endIndex: span.endIndex,
          text: decision.text,
        })
      }
    } finally {
      if (cropCanvas) {
        cropCanvas.width = 0
        cropCanvas.height = 0
      }
      emitProgress(
        'recognizing english spans',
        0.85 + ((index + 1) / pendingSpans.length) * 0.15,
      )
    }
  }

  // Reconstruct paragraphs preserving \n between lines and \n\n between paragraphs.
  const paragraphBuckets = structuredParagraphs.map(() => [])
  for (const entry of lineEntries) {
    if (!entry.words || entry.words.length === 0) {
      if (entry.rawLineText) {
        paragraphBuckets[entry.pIdx].push(entry.rawLineText)
      }
      continue
    }
    if (!entry.replacements || entry.replacements.size === 0) {
      const intact =
        entry.rawLineText ||
        entry.words
          .map((w) => String(w?.text || '').trim())
          .filter(Boolean)
          .join(' ')
      if (intact) {
        paragraphBuckets[entry.pIdx].push(intact)
      }
      continue
    }

    const tokens = []
    for (let i = 0; i < entry.words.length; i += 1) {
      if (entry.replacements.has(i)) {
        const rep = entry.replacements.get(i)
        tokens.push(rep.text)
        i = rep.endIndex
      } else {
        const wordText = String(entry.words[i]?.text || '').trim()
        if (wordText) {
          tokens.push(wordText)
        }
      }
    }
    if (tokens.length > 0) {
      paragraphBuckets[entry.pIdx].push(tokens.join(' '))
    }
  }

  return paragraphBuckets
    .map((lines) => lines.filter(Boolean).join('\n'))
    .filter(Boolean)
    .join('\n\n')
}

/**
 * Terminate all cached reusable Tesseract workers to free memory.
 */
export async function terminateOcrWorker() {
  activeProgressCallback = null
  if (workersByLang.size === 0) {
    return
  }
  const activeWorkers = [...workersByLang.values()]
  workersByLang.clear()
  await Promise.allSettled(activeWorkers.map((worker) => worker.terminate()))
}

/**
 * Clear the in-memory per-page OCR, Vision OCR, and AI proofread caches (e.g., when loading a new PDF).
 */
export function clearOcrCache() {
  ocrCache.clear()
  proofreadCache.clear()
  visionCache.clear()
  clearHeaderFooterHistory()
}

function buildVisionCacheKey(docKey, pageNumber) {
  return `${docKey || 'default'}:${pageNumber}:vision`
}

/**
 * Retrieve cached Gemini Vision OCR text for a page without hitting the network.
 *
 * @param {string} docKey
 * @param {number} pageNumber
 * @returns {string | undefined}
 */
export function getCachedVisionOcrText(docKey, pageNumber) {
  return visionCache.get(buildVisionCacheKey(docKey, pageNumber))
}

async function renderPageForVisionOcr(pdfDoc, pageNumber) {
  const page = await pdfDoc.getPage(pageNumber)
  const baseViewport = page.getViewport({ scale: 1 })
  const heightScale =
    VISION_OCR_TARGET_HEIGHT / Math.max(baseViewport.height, 1)
  const maxSideScale = Math.min(
    VISION_OCR_MAX_SIDE / Math.max(baseViewport.width, 1),
    VISION_OCR_MAX_SIDE / Math.max(baseViewport.height, 1),
  )
  const scale = Math.max(0.75, Math.min(3.5, heightScale, maxSideScale))
  const viewport = page.getViewport({ scale })

  const width = Math.max(1, Math.floor(viewport.width))
  const height = Math.max(1, Math.floor(viewport.height))
  const renderCanvas = document.createElement('canvas')
  renderCanvas.width = width
  renderCanvas.height = height
  const jpegCanvas = document.createElement('canvas')
  jpegCanvas.width = width
  jpegCanvas.height = height

  try {
    const renderCtx = renderCanvas.getContext('2d', {
      willReadFrequently: false,
    })
    renderCtx.fillStyle = '#ffffff'
    renderCtx.fillRect(0, 0, width, height)
    await page.render({
      canvas: renderCanvas,
      canvasContext: renderCtx,
      viewport,
      background: 'rgb(255, 255, 255)',
    }).promise

    // Composite explicitly onto an opaque white canvas so transparent PDF areas never encode black in JPEG.
    const jpegCtx = jpegCanvas.getContext('2d', { alpha: false })
    jpegCtx.fillStyle = '#ffffff'
    jpegCtx.fillRect(0, 0, width, height)
    jpegCtx.drawImage(renderCanvas, 0, 0)

    const dataUrl = jpegCanvas.toDataURL('image/jpeg', VISION_OCR_JPEG_QUALITY)
    const commaIdx = dataUrl.indexOf(',')
    return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl
  } finally {
    renderCanvas.width = 0
    renderCanvas.height = 0
    jpegCanvas.width = 0
    jpegCanvas.height = 0
  }
}

/**
 * Transcribe a PDF page directly via Gemini Vision OCR (POST /api/ocr/vision),
 * caching successful results per (docKey, pageNumber, 'vision').
 *
 * @param {import('pdfjs-dist').PDFDocumentProxy} pdfDoc
 * @param {number} pageNumber
 * @param {{ docKey?: string, lang?: string, signal?: AbortSignal }} [options]
 * @returns {Promise<{ text: string, model: string | null, cached: boolean, fallback: boolean, status: number | null, error: string | null }>}
 */
export async function visionOcrPdfPage(
  pdfDoc,
  pageNumber,
  { docKey = 'default', lang = 'tam', signal } = {},
) {
  const cacheKey = buildVisionCacheKey(docKey, pageNumber)
  if (visionCache.has(cacheKey)) {
    return {
      text: visionCache.get(cacheKey),
      model: null,
      cached: true,
      fallback: false,
      status: 200,
      error: null,
    }
  }

  let timedOut = false
  let timeoutId = null
  const fetchController = new AbortController()
  const onExternalAbort = () => fetchController.abort()
  if (signal) {
    if (signal.aborted) {
      throw createAbortError()
    }
    signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  try {
    const rawImageBase64 = await renderPageForVisionOcr(pdfDoc, pageNumber)
    const imageBase64 = rawImageBase64.replace(/^data:[^;]+;base64,/i, '').trim()
    if (signal?.aborted) {
      throw createAbortError()
    }

    timeoutId = setTimeout(() => {
      timedOut = true
      fetchController.abort()
    }, VISION_FETCH_TIMEOUT_MS)

    const response = await fetch('/api/ocr/vision', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        image_base64: imageBase64,
        mime_type: 'image/jpeg',
        lang: getLangKey(lang),
      }),
      signal: fetchController.signal,
    })

    if (!response.ok) {
      let detail = `Vision OCR failed (HTTP ${response.status}).`
      try {
        const rawErr = await response.text()
        if (rawErr) {
          try {
            const errJson = JSON.parse(rawErr)
            if (typeof errJson?.detail === 'string' && errJson.detail.trim()) {
              detail = errJson.detail.trim()
            } else if (
              Array.isArray(errJson?.detail) &&
              errJson.detail.length > 0
            ) {
              detail = errJson.detail
                .map((item) => item?.msg || JSON.stringify(item))
                .join('; ')
            }
          } catch {
            detail = `${detail} (${rawErr.slice(0, 140)})`
          }
        }
      } catch {
        // Keep HTTP status fallback.
      }
      console.error('[pdf-studio vision OCR error]', {
        pageNumber,
        status: response.status,
        detail,
      })
      return {
        text: '',
        model: null,
        cached: false,
        fallback: true,
        status: response.status,
        error: detail,
      }
    }

    const result = await response.json()
    const rawText = typeof result?.text === 'string' ? result.text : ''
    const cleaned = cleanOcrText(rawText)
    if (!cleaned || result?.fallback) {
      const detail = result?.error || 'Vision OCR returned empty text.'
      console.error('[pdf-studio vision OCR error]', {
        pageNumber,
        status: response.status,
        detail,
      })
      return {
        text: '',
        model: result?.model || null,
        cached: false,
        fallback: true,
        status: response.status,
        error: detail,
      }
    }

    if (!signal?.aborted) {
      visionCache.set(cacheKey, cleaned)
    }
    return {
      text: cleaned,
      model: result?.model || null,
      cached: false,
      fallback: false,
      status: 200,
      error: null,
    }
  } catch (error) {
    if (!timedOut && (error?.name === 'AbortError' || signal?.aborted)) {
      throw error
    }
    const detail = timedOut
      ? `Gemini Vision OCR timed out after ${Math.round(VISION_FETCH_TIMEOUT_MS / 1000)}s.`
      : error?.message || 'Unable to reach Gemini Vision OCR.'
    console.error('[pdf-studio vision OCR error]', {
      pageNumber,
      detail,
    })
    return {
      text: '',
      model: null,
      cached: false,
      fallback: true,
      status: timedOut ? 504 : null,
      error: detail,
    }
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId)
    }
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort)
    }
  }
}

function buildProofreadCacheKey(docKey, pageNumber, lang, provider, model) {
  return `${docKey || 'default'}:${pageNumber}:${getLangKey(lang)}:${provider || ''}:${model || ''}`
}

/**
 * Retrieve a cached AI proofread result for a page without hitting the network.
 */
export function getCachedProofreadResult(
  docKey,
  pageNumber,
  lang,
  provider,
  model,
) {
  return proofreadCache.get(
    buildProofreadCacheKey(docKey, pageNumber, lang, provider, model),
  )
}

/**
 * Opt-in AI OCR proofreading via POST /api/ocr/proofread with per-page caching
 * and safe fallback to original OCR text on error/rate limit.
 */
export async function proofreadOcrText({
  text,
  lang = 'tam',
  docKey = 'default',
  pageNumber = 1,
  provider = '',
  model = '',
  signal,
} = {}) {
  const originalText = typeof text === 'string' ? text : ''
  if (!originalText.trim()) {
    return {
      text: originalText,
      changed: false,
      provider: provider || null,
      model: model || null,
      fallback: false,
      error: null,
    }
  }

  const cacheKey = buildProofreadCacheKey(
    docKey,
    pageNumber,
    lang,
    provider,
    model,
  )
  if (proofreadCache.has(cacheKey)) {
    return proofreadCache.get(cacheKey)
  }

  try {
    const response = await fetch('/api/ocr/proofread', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: originalText,
        lang: getLangKey(lang),
      }),
      signal,
    })

    if (!response.ok) {
      let detail = `Proofread failed (HTTP ${response.status}).`
      try {
        const errJson = await response.json()
        if (typeof errJson?.detail === 'string' && errJson.detail.trim()) {
          detail = errJson.detail.trim()
        }
      } catch {
        // Keep HTTP fallback message.
      }
      return {
        text: originalText,
        changed: false,
        provider: provider || null,
        model: model || null,
        fallback: true,
        error: detail,
      }
    }

    const result = await response.json()
    const normalized = {
      text: typeof result?.text === 'string' ? result.text : originalText,
      changed: Boolean(result?.changed),
      provider: result?.provider || provider || null,
      model: result?.model || model || null,
      fallback: Boolean(result?.fallback),
      error: result?.error || null,
    }

    if (!normalized.fallback && !signal?.aborted) {
      proofreadCache.set(cacheKey, normalized)
    }
    return normalized
  } catch (error) {
    if (error?.name === 'AbortError' || signal?.aborted) {
      throw error
    }
    return {
      text: originalText,
      changed: false,
      provider: provider || null,
      model: model || null,
      fallback: true,
      error: error?.message || 'Unable to reach AI OCR proofread service.',
    }
  }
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
 * @param {boolean} [options.isDigitalPage=false]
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
    docKey = '',
    docTitle = '',
    isDigitalPage = false,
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
        tempCanvas = await renderPageForOcr(pdfDoc, pageNumber, {
          isDigitalPage,
        })
        if (signal?.aborted) {
          throw createAbortError()
        }

        let rawParagraphText = ''
        if (langKey === 'tam+eng') {
          rawParagraphText = await runDualPassTamEngOcr({
            preparedCanvas: tempCanvas,
            pageNumber,
            docKey: docKey || fileFingerprint,
            docTitle,
            psm,
            signal,
            onProgress,
          })
        } else {
          const worker = await getReusableWorker(langKey)
          if (signal?.aborted) {
            throw createAbortError()
          }

          // PSM.SINGLE_BLOCK (6) assumes uniform book text blocks (default);
          // callers can pass PSM.AUTO (3) for multi-region title pages or mixed columns.
          // Never apply tessedit_char_blacklist here — clean stray Latin leaks in post-processing.
          await worker.setParameters({
            tessedit_pageseg_mode: psm,
            user_defined_dpi: '300',
          })

          const { data } = await worker.recognize(
            tempCanvas,
            {},
            { text: true, blocks: true },
          )
          rawParagraphText = extractTesseractParagraphText(data, {
            pageHeight: Math.max(
              0,
              tempCanvas.height - OCR_CANVAS_PADDING_PX * 2,
            ),
            paddingPx: OCR_CANVAS_PADDING_PX,
            docKey: docKey || fileFingerprint,
            pageNumber,
            docTitle,
          })
          console.debug('[pdf-studio raw OCR]', {
            pageNumber,
            lang: langKey,
            text: rawParagraphText,
          })
        }

        const cleaned = cleanOcrText(rawParagraphText)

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
