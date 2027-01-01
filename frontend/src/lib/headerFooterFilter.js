/**
 * Shared header/footer and page-number detection helpers used by
 * Tesseract OCR (pdfOcr.js), native pdf.js text extraction (pdfTextLayout.js),
 * and conservative line-level speech cleanup (speechText.js).
 */

const PROSE_OR_DIALOGUE_PUNCT_REGEX = /["'“”‘’?!,;…]/
const MULTI_DOT_REGEX = /\.{2,}/
const TRAILING_SENTENCE_PUNCT_REGEX = /[.?!]["'”’]?$/
const LETTER_REGEX = /[\u0B85-\u0BB9A-Za-z]/

const LONE_PAGE_WORD_REGEX = /^\s*Pages?\s*$/i

const DECOR_CHAR_CLASS = '[-–—−~=:;|•·*+_.()\\[\\]{}<>/\\\\₹\\s]'
const DECOR_EDGE_REGEX = new RegExp(`^(${DECOR_CHAR_CLASS}*)([\\s\\S]*?)(${DECOR_CHAR_CLASS}*)$`)
const DECORATIVE_ARTIFACT_REGEX = /^[-–—~=:;|•·*_.()[\]{}\s]{2,}$/
const PAGE_NUMBER_PREFIX_REGEX = /^(?:page|pg\.?|p\.?|பக்கம்)\s*[:.-]?\s*/i
const ARABIC_OR_TAMIL_PAGE_NUM_REGEX =
  /^(?:\d{1,4}|[\u0BE6-\u0BEF]{1,4})(?:\s*\/\s*(?:\d{1,4}|[\u0BE6-\u0BEF]{1,4}))?$/
const VALID_ROMAN_NUMERAL_REGEX =
  /^(?=[ivxlcdm]{1,6}$)m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/i

const HEADER_WITH_PREFIX_NUM_REGEX =
  /^(?:\d{1,4}|[\u0BE6-\u0BEF]{1,4})(?:\s+|\s*[|–—-]\s*)([^\n.?!"]{2,55})$/
const HEADER_WITH_SUFFIX_NUM_REGEX =
  /^([^\n.?!"]{2,55})(?:\s+|\s*[|–—-]\s*)(?:\d{1,4}|[\u0BE6-\u0BEF]{1,4})$/

const CHAPTER_OPENING_REGEX =
  /^[\s"'“”‘’]*(?:அத்தியாயம்|பாகம்|பகுதி|இயல்|chapter|part|section|book|volume|act|scene|epilogue|prologue)(?=$|[\s\-–—:.])/i

const MAX_TRACKED_DOCS = 10
const marginHistoryByDoc = new Map()

/**
 * Return true for chapter/part/section openings that must NEVER be stripped as headers.
 *
 * @param {string} line
 * @returns {boolean}
 */
export function isChapterOpeningLine(line) {
  return typeof line === 'string' && CHAPTER_OPENING_REGEX.test(line.trim())
}

/**
 * Return true when a line looks like body prose or dialogue and must NEVER be dropped.
 *
 * @param {string} line
 * @param {number} [maxHeaderLength=60]
 * @returns {boolean}
 */
export function isLikelyProseOrDialogue(line, maxHeaderLength = 60) {
  const trimmed = typeof line === 'string' ? line.trim() : ''
  if (!trimmed) {
    return false
  }
  if (trimmed.length > maxHeaderLength) {
    return true
  }
  if (PROSE_OR_DIALOGUE_PUNCT_REGEX.test(trimmed)) {
    return true
  }
  if (MULTI_DOT_REGEX.test(trimmed)) {
    return true
  }
  if (TRAILING_SENTENCE_PUNCT_REGEX.test(trimmed)) {
    return true
  }
  return false
}

/**
 * Return true for pure decorative separator/artifact lines with no letters or digits,
 * e.g., "---", "-:-", "* * *", "=== ".
 *
 * @param {string} line
 * @returns {boolean}
 */
export function isDecorativeArtifactLine(line) {
  if (typeof line !== 'string') {
    return false
  }
  const trimmed = line.trim()
  if (!trimmed || trimmed.length > 40) {
    return false
  }
  return DECORATIVE_ARTIFACT_REGEX.test(trimmed)
}

/**
 * Return true for pure or decorated page-number lines:
 * `-:3:-`, `-:32-`, `~ 12 ~`, `* 4 *`, `(12)`, `[12]`, `= 8 =`, `. 5 .`,
 * `:: 5 ::`, `— 102 —`, `3 -`, `Page 12`, `p. 12`, `பக்கம் 14`, `12 / 298`,
 * Tamil numerals, or Roman numerals (excluding bare `"I"`/`"i"` unless decorated/labeled).
 *
 * @param {string} line
 * @returns {boolean}
 */
export function isPageNumberLine(line) {
  if (typeof line !== 'string') {
    return false
  }
  const trimmed = line.trim()
  if (!trimmed || trimmed.length > 48) {
    return false
  }

  const edgeMatch = DECOR_EDGE_REGEX.exec(trimmed)
  if (!edgeMatch) {
    return false
  }
  const [, rawPrefix, rawCore, rawSuffix] = edgeMatch
  const hadDecoration =
    rawPrefix.trim().length > 0 || rawSuffix.trim().length > 0
  let core = rawCore.trim()
  if (!core) {
    return false
  }

  const hasPrefix = PAGE_NUMBER_PREFIX_REGEX.test(core)
  if (hasPrefix) {
    core = core.replace(PAGE_NUMBER_PREFIX_REGEX, '').trim()
    const innerEdge = DECOR_EDGE_REGEX.exec(core)
    if (innerEdge) {
      core = innerEdge[2].trim()
    }
  }
  if (!core) {
    return false
  }

  if (ARABIC_OR_TAMIL_PAGE_NUM_REGEX.test(core)) {
    return true
  }

  if (VALID_ROMAN_NUMERAL_REGEX.test(core)) {
    // Exclude bare "I" / "i" unless wrapped in decorative symbols or explicitly labeled.
    if (!hasPrefix && !hadDecoration && core.toLowerCase() === 'i') {
      return false
    }
    return true
  }

  return false
}

/**
 * Return true for short running headers carrying a page number at the start or end,
 * e.g., "24  விட்டு விடு கருப்பா" or "விட்டு விடு கருப்பா 24".
 *
 * @param {string} line
 * @param {{ maxLineLength?: number, maxTitleLength?: number }} [options]
 * @returns {boolean}
 */
export function isRunningHeaderWithPageNumber(
  line,
  { maxLineLength = 50, maxTitleLength = 45 } = {},
) {
  if (typeof line !== 'string') {
    return false
  }
  const trimmed = line.trim()
  if (!trimmed || trimmed.length > maxLineLength) {
    return false
  }
  if (isChapterOpeningLine(trimmed)) {
    return false
  }
  if (isLikelyProseOrDialogue(trimmed, maxLineLength)) {
    return false
  }

  const prefixMatch = HEADER_WITH_PREFIX_NUM_REGEX.exec(trimmed)
  const suffixMatch = HEADER_WITH_SUFFIX_NUM_REGEX.exec(trimmed)
  const titlePart = (prefixMatch?.[1] || suffixMatch?.[1] || '').trim()

  if (
    !titlePart ||
    titlePart.length < 2 ||
    titlePart.length > maxTitleLength
  ) {
    return false
  }
  if (!LETTER_REGEX.test(titlePart)) {
    return false
  }
  if (TRAILING_SENTENCE_PUNCT_REGEX.test(titlePart)) {
    return false
  }
  return true
}

/**
 * Conservative fallback check for first/last non-empty lines when bounding boxes
 * are unavailable (e.g., speechText.js line-level cleanup).
 *
 * @param {string} line
 * @returns {boolean}
 */
export function isFallbackHeaderFooterLine(line) {
  const trimmed = typeof line === 'string' ? line.trim() : ''
  if (!trimmed) {
    return false
  }
  if (LONE_PAGE_WORD_REGEX.test(trimmed)) {
    return true
  }
  if (isPageNumberLine(trimmed) || isDecorativeArtifactLine(trimmed)) {
    return true
  }
  return isRunningHeaderWithPageNumber(trimmed, {
    maxLineLength: 50,
    maxTitleLength: 45,
  })
}

/**
 * Normalize a margin candidate or PDF filename for fuzzy/prefix header matching.
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeHeaderText(text) {
  if (typeof text !== 'string') {
    return ''
  }
  return text
    .replace(/\.pdf$/i, '')
    .toLowerCase()
    .replace(/[\d\u0BE6-\u0BEF]+/g, ' ')
    .replace(/[_|–—\-•·[\](){}:./\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Check whether a normalized margin line fuzzy/prefix-matches the current PDF filename/title.
 *
 * @param {string} lineText
 * @param {string} docTitle
 * @returns {boolean}
 */
export function matchesDocumentTitle(lineText, docTitle) {
  const normLine = normalizeHeaderText(lineText)
  const normTitle = normalizeHeaderText(docTitle)
  if (normLine.length < 3 || normTitle.length < 3) {
    return false
  }
  if (normLine === normTitle) {
    return true
  }
  if (normLine.length >= 4 && normTitle.startsWith(normLine)) {
    return true
  }
  if (normTitle.length >= 4 && normLine.startsWith(normTitle)) {
    return true
  }
  return false
}

function getOrCreateDocHistory(docKey) {
  if (!docKey) {
    return null
  }
  if (marginHistoryByDoc.has(docKey)) {
    const existing = marginHistoryByDoc.get(docKey)
    marginHistoryByDoc.delete(docKey)
    marginHistoryByDoc.set(docKey, existing)
    return existing
  }
  const entry = { top: new Map(), bottom: new Map() }
  marginHistoryByDoc.set(docKey, entry)
  while (marginHistoryByDoc.size > MAX_TRACKED_DOCS) {
    const oldestKey = marginHistoryByDoc.keys().next().value
    marginHistoryByDoc.delete(oldestKey)
  }
  return entry
}

/**
 * Clear tracked per-document repeating margin headers/footers.
 *
 * @param {string} [docKey]
 */
export function clearHeaderFooterHistory(docKey) {
  if (docKey) {
    marginHistoryByDoc.delete(docKey)
  } else {
    marginHistoryByDoc.clear()
  }
}

/**
 * Decide whether a geometry-isolated top/bottom 8% margin candidate should be dropped,
 * while recording non-prose margin candidates for repeating-header detection across pages.
 *
 * @param {object} params
 * @param {string} params.text
 * @param {'top' | 'bottom'} params.position
 * @param {string} [params.docKey='']
 * @param {number} [params.pageNumber=0]
 * @param {string} [params.docTitle='']
 * @returns {boolean}
 */
export function shouldDropMarginCandidate({
  text,
  position,
  docKey = '',
  pageNumber = 0,
  docTitle = '',
}) {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  if (!trimmed) {
    return false
  }

  // Rule (a): pure page number or decorative artifact patterns.
  if (
    isPageNumberLine(trimmed) ||
    isDecorativeArtifactLine(trimmed) ||
    LONE_PAGE_WORD_REGEX.test(trimmed)
  ) {
    return true
  }

  // Strict safety rule: never drop chapter openings or prose/dialogue lines.
  if (isChapterOpeningLine(trimmed) || isLikelyProseOrDialogue(trimmed, 60)) {
    return false
  }

  // Rule (b): short single line with a page number at the start or end.
  if (
    isRunningHeaderWithPageNumber(trimmed, {
      maxLineLength: 60,
      maxTitleLength: 55,
    })
  ) {
    return true
  }

  // Rule (c1): fuzzy/prefix match against current PDF filename/title.
  if (docTitle && matchesDocumentTitle(trimmed, docTitle)) {
    return true
  }

  // Rule (c2): repeated identically in the top/bottom 8% margin of another page of the same doc.
  const norm = normalizeHeaderText(trimmed)
  if (docKey && pageNumber > 0 && norm.length >= 3) {
    const history = getOrCreateDocHistory(docKey)
    const bucket = position === 'bottom' ? history.bottom : history.top
    let pages = bucket.get(norm)
    if (!pages) {
      pages = new Set()
      bucket.set(norm, pages)
    }
    const seenOnOtherPage = [...pages].some((num) => num !== pageNumber)
    pages.add(pageNumber)
    if (seenOnOtherPage) {
      return true
    }
  }

  return false
}
