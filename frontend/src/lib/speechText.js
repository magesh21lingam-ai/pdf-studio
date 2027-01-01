import {
  isDecorativeArtifactLine,
  isFallbackHeaderFooterLine,
  isPageNumberLine,
} from './headerFooterFilter.js'

export { isPageNumberLine } from './headerFooterFilter.js'

/**
 * User-customizable spoken word replacements applied before sentence splitting.
 * Add book-specific abbreviations or pronunciations here without altering
 * displayed or copied PDF text.
 */
export const CUSTOM_SPOKEN_REPLACEMENTS = {
  // 'M.': 'Monsieur',
  // 'Mme.': 'Madame',
  // 'Mlle.': 'Mademoiselle',
}

const C1_AND_PUA_REGEX = /[\u0080-\u009F\uE000-\uF8FF]/g
const INVISIBLE_MARKS_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g
const SOFT_HYPHEN_REGEX = /\u00AD/g
const TAMIL_CHAR_REGEX = /[\u0B80-\u0BFF]/
const DOT_PLACEHOLDER = '\uE000'

/**
 * Detect corrupted/garbled text layers in typed PDFs (e.g., broken ToUnicode maps
 * leaking Greek/Greek Extended characters into Tamil, invalid visual-order pre-base
 * vowel signs, U+FFFD replacement runs, or elevated control/PUA junk) so callers
 * can fall back automatically to offline OCR.
 *
 * @param {string} text
 * @returns {{ isGarbled: boolean, reason: string | null }}
 */
export function detectGarbledText(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return { isGarbled: false, reason: null }
  }

  const nonSpace = text.replace(/\s+/g, '').length
  if (nonSpace === 0) {
    return { isGarbled: false, reason: null }
  }

  const tamilCount = (text.match(/[\u0B80-\u0BFF]/g) || []).length
  const greekExtCount = (text.match(/[\u1F00-\u1FFF]/g) || []).length
  const greekCount = (text.match(/[\u0370-\u03FF]/g) || []).length

  if (
    (tamilCount >= 5 &&
      (greekExtCount >= 2 ||
        (greekCount + greekExtCount) / nonSpace >= 0.02)) ||
    (greekExtCount >= 6 && greekExtCount / nonSpace >= 0.05)
  ) {
    return { isGarbled: true, reason: 'legacy-tamil-font-map' }
  }

  const visualOrderCount = (
    text.match(
      /(?:^|[\s"'([\u2013\u2014-])[\u0BC6\u0BC7\u0BC8][\u0B95-\u0BB9]/gm,
    ) || []
  ).length

  if (tamilCount >= 5 && visualOrderCount >= 2) {
    return { isGarbled: true, reason: 'visual-order-tamil' }
  }

  const replacementCount = (text.match(/\uFFFD/g) || []).length
  if (replacementCount >= 3 && replacementCount / nonSpace >= 0.01) {
    return { isGarbled: true, reason: 'replacement-chars' }
  }

  const junkCount = (text.match(/[\u0080-\u009F\uE000-\uF8FF]/g) || []).length
  if (junkCount >= 8 && junkCount / nonSpace >= 0.02) {
    return { isGarbled: true, reason: 'control-pua-junk' }
  }

  return { isGarbled: false, reason: null }
}

export const SPEECH_PAUSE_MS = {
  heading: 650,
  paragraph: 320,
  sentence: 80,
}

const EXPLICIT_HEADING_REGEX =
  /^(?:அத்தியாயம்|பாகம்|பகுதி|முன்னுரை|நூன்முகம்|மொழிப்பெயர்ப்பாசிரியரின்\s+உரை|பிற்சேர்க்கை|chapter|part|prologue|epilogue|preface|introduction)(?=$|[\s,\-–—:.])/i
const SECTION_SUB_NUMBER_REGEX =
  /^(?:\d{1,3}|(?=[IVXLCDM]+$)M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3}))\.?$/i
const HEADING_QUOTE_REGEX = /["'“”‘’]/
const HEADING_TRAILING_NON_TITLE_REGEX = /[.?!,;…:]$/
const HEADING_TRAILING_CONJUNCTION_REGEX =
  /(?:^|\s)(?:and|or|but|the|a|an|of|to|in|for|with|on|at|from|by|as|is|was|are|were|that|which|who|மற்றும்|அல்லது|ஆனால்|என்று|என்ற|அது|இது|ஒரு|இந்த|அந்த|என)$/i
const CHAPTER_NUMBER_EXTRACT_REGEX =
  /^(?:அத்தியாயம்|பாகம்|பகுதி|chapter|part)[\s,\-–—:]*(\d{1,3}|[IVXLCDM]{1,6})\.?$/i

/**
 * Identify standalone heading/title lines (chapter markers, short non-dialogue titles
 * followed by a break or another heading, and standalone section sub-numbers).
 *
 * @param {string} line
 * @param {{ followedByBreakOrHeading?: boolean }} [options]
 * @returns {boolean}
 */
export function isHeadingLine(line, { followedByBreakOrHeading = false } = {}) {
  const trimmed = typeof line === 'string' ? line.trim() : ''
  if (!trimmed) {
    return false
  }

  // (a) Explicit chapter/section markers.
  if (EXPLICIT_HEADING_REGEX.test(trimmed)) {
    return true
  }

  // (c) Standalone section sub-numbers (exclude lone "I"/"i" to avoid false hits on drop-cap pronoun).
  if (
    SECTION_SUB_NUMBER_REGEX.test(trimmed) &&
    trimmed.replace(/\.$/, '').toLowerCase() !== 'i'
  ) {
    return true
  }

  // (b) Short standalone title lines followed by a blank line or another heading.
  if (followedByBreakOrHeading) {
    if (trimmed.length <= 1 || trimmed.length > 65) {
      return false
    }
    const words = trimmed.split(/\s+/).filter(Boolean)
    if (words.length === 0 || words.length > 8) {
      return false
    }
    if (HEADING_QUOTE_REGEX.test(trimmed)) {
      return false
    }
    if (HEADING_TRAILING_NON_TITLE_REGEX.test(trimmed)) {
      return false
    }
    if (HEADING_TRAILING_CONJUNCTION_REGEX.test(trimmed)) {
      return false
    }
    return true
  }

  return false
}

function ensureHeadingTerminalPunctuation(text) {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  if (!trimmed) {
    return ''
  }
  if (/[.!?…]$/.test(trimmed)) {
    return trimmed
  }
  return `${trimmed}.`
}

function promoteAdjacentHeadingLines(lines) {
  const result = []
  let prevWasExplicitHeading = false

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed) {
      result.push('')
      prevWasExplicitHeading = false
      continue
    }

    const isExplicit = EXPLICIT_HEADING_REGEX.test(trimmed)
    const isSubNum =
      SECTION_SUB_NUMBER_REGEX.test(trimmed) &&
      trimmed.replace(/\.$/, '').toLowerCase() !== 'i'
    const isTitleAfterExplicit =
      prevWasExplicitHeading &&
      isHeadingLine(trimmed, { followedByBreakOrHeading: true })

    if (isExplicit || isSubNum || isTitleAfterExplicit) {
      if (result.length > 0 && result[result.length - 1] !== '') {
        result.push('')
      }
      result.push(trimmed)
      if (i + 1 < lines.length && lines[i + 1].trim() !== '') {
        result.push('')
      }
      prevWasExplicitHeading = isExplicit
    } else {
      result.push(trimmed)
      prevWasExplicitHeading = false
    }
  }

  return result
}

const STANDALONE_PAGE_LINE_REGEX =
  /^[\s*\u2022\u00B7\-—–~✦✧★☆§¶|]*\d{1,4}[\s*\u2022\u00B7\-—–~✦✧★☆§¶|]*$/
const PAGE_X_OF_Y_LINE_REGEX = /^Page\s+\d+\s*(?:of\s+\d+)?$/i
const PURE_ORNAMENT_LINE_REGEX =
  /^[\s*\u2022\u00B7\-—–~✦✧★☆§¶|=_.`'"“”‘’]+$/

const GLUED_HEADING_REGEX =
  /^(CHAPTER|PART|BOOK|SECTION|ACT|VOLUME)(ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE|TEN|ELEVEN|TWELVE|THIRTEEN|FOURTEEN|FIFTEEN|SIXTEEN|SEVENTEEN|EIGHTEEN|NINETEEN|TWENTY|[IVXLCDM]+|\d+)$/

const PRESERVE_ACRONYMS = new Set([
  'FBI',
  'CIA',
  'NSA',
  'NASA',
  'UK',
  'US',
  'USA',
  'UN',
  'EU',
  'AI',
  'API',
  'PDF',
  'OCR',
  'TTS',
  'TV',
  'DVD',
  'CD',
  'USB',
  'HTTP',
  'HTML',
  'CSS',
  'JSON',
  'SQL',
  'CPU',
  'GPU',
  'RAM',
  'ROM',
  'OS',
  'ID',
  'CEO',
  'CTO',
  'CFO',
  'DIY',
  'VIP',
  'AM',
  'PM',
  'BC',
  'AD',
  'II',
  'III',
  'IV',
  'VI',
  'VII',
  'VIII',
  'IX',
  'XI',
  'XII',
])

const SPACE_HYPHEN_PREFIXES = new Set([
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

const SKIP_FLAT_MERGE_WORDS = new Set([
  'and',
  'or',
  'nor',
  'to',
  'but',
  'yet',
  'so',
  'of',
  'in',
  'for',
])

const MONTH_ABBREVIATIONS = [
  [/\bJan\.(?=\s+\d)/g, 'January'],
  [/\bFeb\.(?=\s+\d)/g, 'February'],
  [/\bMar\.(?=\s+\d)/g, 'March'],
  [/\bApr\.(?=\s+\d)/g, 'April'],
  [/\bJun\.(?=\s+\d)/g, 'June'],
  [/\bJul\.(?=\s+\d)/g, 'July'],
  [/\bAug\.(?=\s+\d)/g, 'August'],
  [/\bSept?\.(?=\s+\d)/g, 'September'],
  [/\bOct\.(?=\s+\d)/g, 'October'],
  [/\bNov\.(?=\s+\d)/g, 'November'],
  [/\bDec\.(?=\s+\d)/g, 'December'],
]

const TITLE_ABBREVIATIONS = [
  [/\bMr\.?(?=\s+[A-Z]|\s*$)/g, 'Mister'],
  [/\bMr\.(?=\s|[,;:]|$)/g, 'Mister'],
  [/\bMrs\.(?=\s|[,;:]|$)/g, 'Missus'],
  [/\bMrs(?=\s+[A-Z])/g, 'Missus'],
  [/\bMs\.(?=\s|[,;:]|$)/g, 'Miz'],
  [/\bMx\.(?=\s|[,;:]|$)/g, 'Mix'],
  [/\bProf\.(?=\s|[,;:]|$)/g, 'Professor'],
  [/\bCapt\.(?=\s|[,;:]|$)/g, 'Captain'],
  [/\bSgt\.(?=\s|[,;:]|$)/g, 'Sergeant'],
  [/\bLt\.(?=\s|[,;:]|$)/g, 'Lieutenant'],
  [/\bCol\.(?=\s|[,;:]|$)/g, 'Colonel'],
  [/\bGen\.(?=\s|[,;:]|$)/g, 'General'],
  [/\bMaj\.(?=\s|[,;:]|$)/g, 'Major'],
  [/\bRev\.(?=\s|[,;:]|$)/g, 'Reverend'],
  [/\bHon\.(?=\s|[,;:]|$)/g, 'Honorable'],
  [/\bGov\.(?=\s|[,;:]|$)/g, 'Governor'],
  [/\bSen\.(?=\s|[,;:]|$)/g, 'Senator'],
  [/\bRep\.(?=\s|[,;:]|$)/g, 'Representative'],
  [/\bJr\.(?=\s|[,;:]|$)/g, 'Junior'],
  [/\bSr\.(?=\s|[,;:]|$)/g, 'Senior'],
  [/\bInsp\.(?=\s|[,;:]|$)/g, 'Inspector'],
  [/\bSupt\.(?=\s|[,;:]|$)/g, 'Superintendent'],
]

const PROSE_ABBREVIATIONS = [
  [/\b[Ee]tc\.(?=\s|[,;:]|$)/g, 'et cetera'],
  [/\b[Ee]\.g\.(?=\s|[,;:]|$)/g, 'for example'],
  [/\b[Ii]\.e\.(?=\s|[,;:]|$)/g, 'that is'],
  [/\b[Vv]s\.(?=\s|$)/g, 'versus'],
  [/(?<=[A-Za-z0-9])\s+v\.\s+(?=[A-Z0-9])/g, ' versus '],
  [/\b[Aa]pprox\.(?=\s|$)/g, 'approximately'],
  [/\b[Ee]sp\.(?=\s|$)/g, 'especially'],
  [/\bDept\.(?=\s|[,;:]|$)/g, 'Department'],
  [/\bInc\.(?=\s|[,;:]|$)/g, 'Incorporated'],
  [/\bLtd\.(?=\s|[,;:]|$)/g, 'Limited'],
  [/\bCorp\.(?=\s|[,;:]|$)/g, 'Corporation'],
  [/\bCo\.(?=\s|[,;:]|$)/g, 'Company'],
]

function escapeRegex(literal) {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function collapseSpacedUppercaseLine(line) {
  return line.replace(/\b[A-Z](?:[ \t]+[A-Z]){3,}\b/g, (run) => {
    if (/[ \t]{2,}/.test(run)) {
      return run
        .split(/[ \t]{2,}/)
        .map((group) => group.replace(/[ \t]+/g, ''))
        .join(' ')
    }
    const collapsed = run.replace(/[ \t]+/g, '')
    const gluedMatch = GLUED_HEADING_REGEX.exec(collapsed)
    if (gluedMatch) {
      return `${gluedMatch[1]} ${gluedMatch[2]}`
    }
    return collapsed
  })
}

function formatHeadingWord(word) {
  const match = /^([^A-Za-z]*)([A-Za-z]+)([^A-Za-z]*)$/.exec(word)
  if (!match) {
    return word
  }
  const [, prefix, core, suffix] = match
  if (PRESERVE_ACRONYMS.has(core)) {
    return word
  }
  return `${prefix}${core[0].toUpperCase()}${core.slice(1).toLowerCase()}${suffix}`
}

function convertAllCapsHeadingLine(line) {
  if (!line || TAMIL_CHAR_REGEX.test(line)) {
    return line
  }
  if (!/[A-Z]{2,}/.test(line) || /[a-z]/.test(line)) {
    return line
  }

  const words = line.trim().split(/\s+/)
  if (words.length >= 2) {
    return words.map(formatHeadingWord).join(' ')
  }

  const alphaOnly = words[0].replace(/[^A-Za-z]/g, '')
  if (alphaOnly.length >= 4 && !PRESERVE_ACRONYMS.has(alphaOnly)) {
    return formatHeadingWord(words[0])
  }

  return line
}

function isStandaloneFooterOrDivider(line) {
  const trimmed = line.trim()
  if (!trimmed) {
    return false
  }
  return (
    STANDALONE_PAGE_LINE_REGEX.test(trimmed) ||
    PAGE_X_OF_Y_LINE_REGEX.test(trimmed) ||
    PURE_ORNAMENT_LINE_REGEX.test(trimmed)
  )
}

/**
 * Join a hyphenated Latin word split across a page boundary when the continuation
 * begins with a lowercase ASCII letter. Ignores a single standalone page-number
 * line at the bottom of prevPageText or top of nextPageText. Never merges Tamil
 * words across page boundaries.
 *
 * @param {string} prevPageText
 * @param {string} nextPageText
 * @returns {{ prevText: string, nextText: string, merged: boolean }}
 */
export function joinCrossPageHyphen(prevPageText, nextPageText) {
  const rawPrev = typeof prevPageText === 'string' ? prevPageText : ''
  const rawNext = typeof nextPageText === 'string' ? nextPageText : ''

  const prevCandidate = rawPrev
    .replace(C1_AND_PUA_REGEX, ' ')
    .trimEnd()
    .replace(/(?:\r?\n)[ \t]*\d{1,4}[ \t]*$/, '')
    .trimEnd()
  const nextCandidate = rawNext
    .replace(C1_AND_PUA_REGEX, ' ')
    .trimStart()
    .replace(/^[ \t]*\d{1,4}[ \t]*(?:\r?\n)/, '')
    .trimStart()

  const prevMatch = /([A-Za-z]+)[-‐‑\u00AD]$/.exec(prevCandidate)
  const nextMatch = /^([a-z]+)([\s\S]*)$/.exec(nextCandidate)

  if (!prevMatch || !nextMatch) {
    return {
      prevText: rawPrev,
      nextText: rawNext,
      merged: false,
    }
  }

  const prefixWord = prevMatch[1]
  const suffixWord = nextMatch[1]
  const remainder = nextMatch[2].replace(/^[ \t]+/, '')
  const prevHead = prevCandidate.slice(0, prevMatch.index)

  const joiner = SPACE_HYPHEN_PREFIXES.has(prefixWord.toLowerCase()) ? ' ' : ''
  const mergedPrev = `${prevHead}${prefixWord}${joiner}${suffixWord}`.trim()
  const mergedNext = remainder.trimStart()

  return {
    prevText: mergedPrev,
    nextText: mergedNext,
    merged: true,
  }
}

function expandEnglishAbbreviations(text) {
  let out = text

  // Apply user-configured custom replacements first.
  for (const [token, spoken] of Object.entries(CUSTOM_SPOKEN_REPLACEMENTS)) {
    if (!token) {
      continue
    }
    const pattern = new RegExp(
      `(?<![A-Za-z])${escapeRegex(token)}(?=\\s|[,;:]|$)`,
      'g',
    )
    out = out.replace(pattern, spoken)
  }

  // Page references (handle ranges before dash-to-comma normalization).
  out = out.replace(/\bpp\.\s*(\d+)\s*[-–]\s*(\d+)/g, 'pages $1 to $2')
  out = out.replace(/\bpp\.(?=\s*\d)/g, 'pages')
  out = out.replace(/\bp\.(?=\s*\d)/g, 'page')
  out = out.replace(/\b[Nn]o\.(?=\s*\d)/g, 'Number')

  // Section / reference labels before digits or Roman numerals.
  out = out.replace(/\bCh\.(?=\s+(?:\d|[IVXLCDM]+\b))/g, 'Chapter')
  out = out.replace(/\bFig\.(?=\s+(?:\d|[IVXLCDM]+\b))/g, 'Figure')
  out = out.replace(/\bVol\.(?=\s+(?:\d|[IVXLCDM]+\b))/g, 'Volume')
  out = out.replace(/\bSec\.(?=\s+(?:\d|[IVXLCDM]+\b))/g, 'Section')
  out = out.replace(/\bEq\.(?=\s+(?:\d|[IVXLCDM]+\b))/g, 'Equation')

  // Context-safe Dr. and St. (Street/Drive after house number vs Doctor/Saint before name).
  out = out.replace(
    /(\b\d+\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\s+)Dr\.(?=\s|[,;:]|$)/g,
    '$1Drive',
  )
  out = out.replace(/\bDr\.(?=\s+[A-Z])/g, 'Doctor')

  out = out.replace(
    /(\b\d+\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\s+)St\.(?=\s|[,;:]|$)/g,
    '$1Street',
  )
  out = out.replace(/\bSt\.(?=\s+[A-Z])/g, 'Saint')

  for (const [pattern, replacement] of TITLE_ABBREVIATIONS) {
    out = out.replace(pattern, replacement)
  }

  for (const [pattern, replacement] of MONTH_ABBREVIATIONS) {
    out = out.replace(pattern, replacement)
  }

  for (const [pattern, replacement] of PROSE_ABBREVIATIONS) {
    out = out.replace(pattern, replacement)
  }

  // Common English prose symbols.
  out = out.replace(/(?<=\S)[ \t]+&[ \t]+(?=\S)/g, ' and ')
  out = out.replace(/(\d+(?:\.\d+)?)%/g, '$1 percent')

  return out
}

function repairTamilAuVowel(text) {
  return text.replace(
    /([\u0B95-\u0BB9])\u0BC6\u0BB3(?![\u0BBE-\u0BCD\u0BD7])/g,
    '$1\u0BCC',
  )
}

function healDetachedTamilMarks(text) {
  let healed = text
    .replace(/([\u0B85-\u0BB9])\s+([\u0BBE-\u0BCD\u0BD7\u0B82\u0B83])/g, '$1$2')
    .replace(
      /((?:[\u0B85-\u0BB9]|\u0BC6|\u0BC7))\s+([\u0BBE-\u0BCD\u0BD7\u0B82\u0B83])/g,
      '$1$2',
    )
  healed = repairTamilAuVowel(healed)
  return healed.normalize('NFC')
}

function stripTopBottomPageLabels(lines) {
  const nonEmptyIndices = []
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim()) {
      nonEmptyIndices.push(i)
    }
  }
  if (nonEmptyIndices.length === 0) {
    return []
  }

  // Strip any pure/decorated page-number or decorative-only artifact line
  // appearing in the first 2 or last 2 non-empty lines of the page.
  const dropIndices = new Set()
  const edgeCandidates = [
    ...nonEmptyIndices.slice(0, 2),
    ...nonEmptyIndices.slice(-2),
  ]
  for (const idx of edgeCandidates) {
    if (
      isPageNumberLine(lines[idx]) ||
      isDecorativeArtifactLine(lines[idx])
    ) {
      dropIndices.add(idx)
    }
  }

  const keptLines = lines.filter((_line, idx) => !dropIndices.has(idx))
  let start = 0
  let end = keptLines.length - 1

  while (
    start <= end &&
    (!keptLines[start].trim() || isFallbackHeaderFooterLine(keptLines[start]))
  ) {
    start += 1
  }
  while (
    end >= start &&
    (!keptLines[end].trim() || isFallbackHeaderFooterLine(keptLines[end]))
  ) {
    end -= 1
  }

  return keptLines.slice(start, end + 1)
}

/**
 * Clean Tamil Unicode text for both display/copy and speech:
 * strips zero-width/BOM and C1/PUA control chars, repairs OCR-confused ெள -> ௌ,
 * applies NFC normalization (preserving Tamil numerals and punctuation), heals
 * detached Tamil vowel/pulli marks, removes lone top/bottom "Page"/"Pages" labels,
 * and collapses single line breaks inside paragraphs without merging Tamil dashes across lines.
 *
 * @param {string} text
 * @returns {string}
 */
export function cleanTamilText(text) {
  if (typeof text !== 'string') {
    return ''
  }

  let cleaned = text
    .replace(C1_AND_PUA_REGEX, ' ')
    .replace(INVISIBLE_MARKS_REGEX, '')
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')

  cleaned = healDetachedTamilMarks(cleaned)

  // Drop lone "Page" / "Pages" header/footer lines at page top/bottom only.
  cleaned = stripTopBottomPageLabels(cleaned.split('\n')).join('\n')

  return cleaned
    .split(/\n[ \t]*\n+/)
    .map((paragraph) =>
      paragraph
        .replace(/\n+/g, ' ')
        .replace(/[ \t\u00A0]+/g, ' ')
        .trim(),
    )
    .filter(Boolean)
    .join('\n\n')
}

const tamilGraphemeSegmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('ta', { granularity: 'grapheme' })
    : null

function getTamilGraphemeCount(token) {
  if (!tamilGraphemeSegmenter) {
    return [...token.normalize('NFC')].length
  }
  let count = 0
  for (const _segment of tamilGraphemeSegmenter.segment(token)) {
    count += 1
  }
  return count
}

function isSingleTamilGraphemeToken(token) {
  if (!token || /[.,?!:;।'"()\-—–|]/.test(token)) {
    return false
  }
  if (!TAMIL_CHAR_REGEX.test(token)) {
    return false
  }
  return getTamilGraphemeCount(token) === 1
}

function collapseSpacedTamilGraphemes(line) {
  if (!TAMIL_CHAR_REGEX.test(line)) {
    return line
  }

  const parts = line.split(/([ \t]+)/)
  const output = []
  let index = 0

  while (index < parts.length) {
    const token = parts[index]
    if (!isSingleTamilGraphemeToken(token)) {
      output.push(token)
      index += 1
      continue
    }

    // Collect run of single-grapheme Tamil tokens separated by whitespace.
    const runTokens = [token]
    const runSeparators = []
    let cursor = index + 1

    while (cursor + 1 < parts.length) {
      const sep = parts[cursor]
      const nextToken = parts[cursor + 1]
      if (/^[ \t]+$/.test(sep) && isSingleTamilGraphemeToken(nextToken)) {
        runSeparators.push(sep)
        runTokens.push(nextToken)
        cursor += 2
      } else {
        break
      }
    }

    if (runTokens.length >= 4) {
      let wordBuffer = runTokens[0]
      const joinedWords = []
      for (let j = 0; j < runSeparators.length; j += 1) {
        if (runSeparators[j].length >= 2) {
          joinedWords.push(healDetachedTamilMarks(wordBuffer))
          wordBuffer = runTokens[j + 1]
        } else {
          wordBuffer += runTokens[j + 1]
        }
      }
      joinedWords.push(healDetachedTamilMarks(wordBuffer))
      output.push(joinedWords.join(' '))
      index = cursor
    } else {
      output.push(token)
      index += 1
    }
  }

  return output.join('')
}

function stripTamilAsciiNoise(line, forceTamMode = false) {
  if (!TAMIL_CHAR_REGEX.test(line)) {
    return line
  }

  const tamilMatches = line.match(/[\u0B80-\u0BFF]/g) || []
  const latinMatches = line.match(/[A-Za-z]/g) || []
  const totalLetters = tamilMatches.length + latinMatches.length
  const tamilRatio = totalLetters > 0 ? tamilMatches.length / totalLetters : 0

  const isTamilDominant =
    forceTamMode ||
    tamilRatio > 0.85 ||
    (tamilMatches.length >= 6 && latinMatches.length <= 2)

  if (!isTamilDominant) {
    return line
  }

  return line.replace(
    /(^|[ \t\u00A0]|(?<=[\u0B80-\u0BFF.,?!;:]))([A-Za-z]{1,2})([,;:]?)(?=$|[ \t\u00A0]|[\u0B80-\u0BFF.,?!;:])/g,
    (match, leading, token, _trailingPunct, offset, fullLine) => {
      if (PRESERVE_ACRONYMS.has(token)) {
        return match
      }
      if (/[0-9]$/.test(leading)) {
        return match
      }
      const before = fullLine.slice(0, offset + leading.length)
      const after = fullLine.slice(offset + match.length)
      // Never strip valid short English words (e.g., "I", "a", "to") adjacent to another ASCII word.
      if (/[A-Za-z]['"“”‘’.,?!;:]*[ \t\u00A0]+$/.test(before)) {
        return match
      }
      if (/^[ \t\u00A0]*['"“”‘’]*[A-Za-z]/.test(after)) {
        return match
      }
      return leading
    },
  )
}

/**
 * Normalize raw PDF or OCR text strictly for smooth Read Aloud synthesis,
 * without modifying displayed or copied document text.
 *
 * @param {string} rawText
 * @param {{ ocrLang?: string }} [options]
 * @returns {string}
 */
export function normalizeForSpeech(rawText, options = {}) {
  if (typeof rawText !== 'string') {
    return ''
  }

  const forceTamMode = options?.ocrLang === 'tam'

  let text = rawText
    .replace(C1_AND_PUA_REGEX, ' ')
    .replace(INVISIBLE_MARKS_REGEX, '')
    .replace(SOFT_HYPHEN_REGEX, '')
    .replace(/\u00A0/g, ' ')
    .normalize('NFC')
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/\uFB00/g, 'ff')
    .replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\r\n?/g, '\n')

  text = healDetachedTamilMarks(text)

  if (!text.trim()) {
    return ''
  }

  // Process per-line cleanup: drop top/bottom "Pages" labels, standalone page numbers/dividers,
  // spaced headings, and ensure "அத்தியாயம் <N>" headings pause cleanly before body/dialogue text.
  const rawLines = stripTopBottomPageLabels(text.split('\n'))
  const processedLines = []
  for (const line of rawLines) {
    if (isStandaloneFooterOrDivider(line)) {
      continue
    }
    let cleanedLine = collapseSpacedUppercaseLine(line)
    cleanedLine = collapseSpacedTamilGraphemes(cleanedLine)
    cleanedLine = convertAllCapsHeadingLine(cleanedLine)
    cleanedLine = cleanedLine.replace(
      /(?<=^|[\s\n])(அத்தியாயம்[ \t\u00A0]+\d+)(?![ \t\u00A0]*[.?!:,;—–-])(?=[ \t\u00A0]+\S|\n|$)/g,
      '$1.',
    )
    processedLines.push(cleanedLine.replace(/[ \t\u00A0]+/g, ' ').trim())
  }
  // Separate explicit chapter/section headings and adjacent title lines with blank lines
  // so single-newline wraps never merge headings into run-on body sentences.
  const promotedLines = promoteAdjacentHeadingLines(processedLines)
  text = promotedLines.join('\n')

  if (!text.trim()) {
    return ''
  }

  // Explicitly convert any trailing dash/hyphen at the end of a Tamil line
  // before a wrapped Tamil word into ", " so line breaks never merge Tamil words.
  if (TAMIL_CHAR_REGEX.test(text)) {
    text = text.replace(
      /(?<=[\u0B80-\u0BFF])[ \t\u00A0]*(?:--+|[-\u2010\u2011\u2012\u2013\u2014])[ \t\u00A0]*\n[ \t\u00A0]*(?=[\u0B80-\u0BFF])/g,
      ', ',
    )
  }

  // De-hyphenate wrapped Latin/English lines only before collapsing single newlines.
  text = text.replace(
    /([A-Za-z]+)[-‐‑][ \t]*\n[ \t]*([a-z]+)/g,
    (_match, prefix, suffix) =>
      SPACE_HYPHEN_PREFIXES.has(prefix.toLowerCase())
        ? `${prefix} ${suffix}`
        : `${prefix}${suffix}`,
  )

  // De-hyphenate already-flattened OCR splits unless suffix is a conjunction/preposition.
  text = text.replace(
    /([A-Za-z]{2,})[-‐‑][ \t]+([a-z]{2,})/g,
    (match, prefix, suffix) => {
      if (SKIP_FLAT_MERGE_WORDS.has(suffix.toLowerCase())) {
        return match
      }
      return SPACE_HYPHEN_PREFIXES.has(prefix.toLowerCase())
        ? `${prefix} ${suffix}`
        : `${prefix}${suffix}`
    },
  )

  // Strip noisy standalone OCR/layout symbols that TTS reads literally.
  text = text
    .replace(/[-=_]{3,}/g, ' ')
    .replace(/[|~^•◦▪▫‣⁃]/g, ' ')
    .replace(/\[\s*\]|\(\s*\)|\{\s*\}/g, ' ')

  // Preserve Tamil dialogue & terminal-punctuation line boundaries as separate chunks
  // before collapsing wrapped lines inside paragraphs.
  if (TAMIL_CHAR_REGEX.test(text)) {
    text = text
      .replace(/(?<=[\u0B80-\u0BFF]\s)['"`]+(?=\s[\u0B80-\u0BFF])/g, ' ')
      .replace(
        /((?:\.{2,}|…|[.!?])["'”’]?)[ \t\u00A0]*\n(?![ \t\u00A0]*\n)/g,
        '$1\n\n',
      )
      .replace(/\n(?=[ \t\u00A0]*["'“‘])/g, '\n\n')
  }

  // Collapse single line breaks inside paragraphs while preserving paragraph breaks.
  const paragraphs = text
    .split(/\n(?:[ \t\u00A0]*\n)+/)
    .map((paragraph) =>
      paragraph
        .replace(/\n+/g, ' ')
        .replace(/[ \t\u00A0]+/g, ' ')
        .trim(),
    )
    .filter(Boolean)

  if (paragraphs.length === 0) {
    return ''
  }

  const expandedParagraphs = paragraphs.map((paragraph) => {
    let spoken = expandEnglishAbbreviations(paragraph)

    if (TAMIL_CHAR_REGEX.test(spoken)) {
      // Remove tight word-attached single Tamil suffixes (e.g. கேட்-ஐப் -> கேட்ஐப்),
      // while collapsing spaced hyphenated compounds (e.g. பிளாக் - மெயில் -> பிளாக் மெயில்)
      // without altering "--", "—", "–", or leading "-word" dialogue dashes.
      spoken = spoken
        .replace(
          /(?<=[\u0B80-\u0BFF])(?<!-)[-\u2010\u2011](?!-)(?=[\u0B80-\u0BFF])/g,
          '',
        )
        .replace(
          /(?<=[\u0B80-\u0BFF])[ \t\u00A0]+-[ \t\u00A0]+(?=[\u0B80-\u0BFF])/g,
          ' ',
        )

      // Strip stray OCR ASCII punctuation specks (*, ~, |, ^, _, backticks) around/between Tamil words.
      spoken = spoken
        .replace(/(?:^|(?<=\s))[*~|^`_]+(?=\s|$)/g, ' ')
        .replace(/([\u0B80-\u0BFF][ \t\u00A0]*)[*~|^`_]+/g, '$1 ')
        .replace(/[*~|^`_]+([ \t\u00A0]*[\u0B80-\u0BFF])/g, ' $1')

      // Strip straight/curly quotes inside Tamil sentences so unmatched quotes do not stall speech.
      spoken = spoken
        .replace(/"/g, ' ')
        .replace(/(?<![A-Za-z])'|'(?![A-Za-z])/g, ' ')

      // Strip isolated 1-2 char ASCII OCR noise (e.g. "gw,") on Tamil-dominant lines.
      spoken = stripTamilAsciiNoise(spoken, forceTamMode)

      // Preserve Tamil dramatic pauses from ellipses:
      // strip ellipses immediately before !, ?, or a separate . (avoiding backtracking inside "..."),
      // turn end-of-dialogue/line ellipsis into ".", and mid-sentence ellipsis into ", ".
      spoken = spoken
        .replace(/(?:\.{2,}|…)[ \t\u00A0]*(?=[!?])/g, '')
        .replace(/(?:…[ \t\u00A0]*\.|(?:\.{2,}|…)[ \t\u00A0]+\.)/g, '.')
        .replace(/[ \t\u00A0]*(?:\.{2,}|…)[ \t\u00A0]*$/g, '.')
        .replace(/[ \t\u00A0]*(?:\.{2,}|…)[ \t\u00A0]*/g, ', ')

      // Handle "--", em/en/figure dashes, and leading attached "-word" dashes across optional spaces/newlines:
      // drop when already preceded by terminal punctuation/comma; otherwise use ", ".
      spoken = spoken
        .replace(
          /(?<=[.?!,])(?:[ \t\u00A0\n]*(?:--+|[\u2012\u2013\u2014])[ \t\u00A0\n]*|[ \t\u00A0]*-[ \t\u00A0]*(?=[\u0B80-\u0BFF]))/g,
          ' ',
        )
        .replace(
          /[ \t\u00A0\n]*(?:--+|[\u2012\u2013\u2014])[ \t\u00A0\n]*|[ \t\u00A0]*-[ \t\u00A0]*(?=[\u0B80-\u0BFF])/g,
          ', ',
        )
        .replace(/\.{2,}/g, '.')
    }

    // Convert remaining em/en dashes and spaced hyphens to pause commas and normalize punctuation.
    spoken = spoken
      .replace(/[ \t\u00A0]*[—–][ \t\u00A0]*/g, ', ')
      .replace(/[ \t\u00A0]+-[ \t\u00A0]+/g, ', ')
      .replace(/,[ \t\u00A0]*,+/g, ', ')
      .replace(/[ \t\u00A0]*,[ \t\u00A0]*([!?.])/g, '$1')
      .replace(/([!?])[ \t\u00A0]*\./g, '$1')
      .replace(/[ \t\u00A0]+([,?!;:]|\.(?!\d))/g, '$1')
      .replace(/[ \t\u00A0]+/g, ' ')
      .trim()

    return spoken
  })

  return expandedParagraphs.filter(Boolean).join('\n\n')
}

function protectDots(paragraph) {
  let protectedText = paragraph

  // Protect dots inside URLs / domains.
  protectedText = protectedText.replace(
    /(?:https?:\/\/\S+|\b[A-Za-z0-9-]+\.[A-Za-z]{2,}(?:\/\S*)?)/g,
    (match) => match.replace(/\./g, DOT_PLACEHOLDER),
  )

  // Protect decimal numbers and versions (e.g., 3.14).
  protectedText = protectedText.replace(/(?<=\d)\.(?=\d)/g, DOT_PLACEHOLDER)

  // Protect ellipses.
  protectedText = protectedText.replace(
    /\.{2,}/g,
    (dots) => DOT_PLACEHOLDER.repeat(dots.length),
  )

  // Protect single-letter initials before capitalized names/initials (e.g., J. K. Rowling).
  protectedText = protectedText.replace(
    /(?<![A-Za-z])([A-Z])\.(?=\s+[A-Z]\b)/g,
    `$1${DOT_PLACEHOLDER}`,
  )

  return protectedText
}

function restoreDots(text) {
  return text.replaceAll(DOT_PLACEHOLDER, '.')
}

function splitLongSentence(sentence, maxLength) {
  if (sentence.length <= maxLength) {
    return [sentence]
  }

  const clauseParts = sentence.split(/(?<=[,;:])\s+/)
  const pieces = []

  for (const part of clauseParts) {
    if (part.length <= maxLength) {
      pieces.push(part)
      continue
    }

    const words = part.split(/\s+/)
    let current = ''
    for (const word of words) {
      if (!word) {
        continue
      }
      if (word.length > maxLength) {
        if (current) {
          pieces.push(current)
          current = ''
        }
        for (let offset = 0; offset < word.length; offset += maxLength) {
          pieces.push(word.slice(offset, offset + maxLength))
        }
        continue
      }

      const candidate = current ? `${current} ${word}` : word
      if (candidate.length > maxLength) {
        pieces.push(current)
        current = word
      } else {
        current = candidate
      }
    }
    if (current) {
      pieces.push(current)
    }
  }

  return pieces
}

/**
 * Normalize text for speech and split into structured chunks with heading/paragraph/sentence
 * classification and silence pause metadata (`pauseAfterMs`).
 *
 * @param {string} text
 * @param {number} [maxChars]
 * @param {{ ocrLang?: string }} [options]
 * @returns {Array<{ text: string, kind: 'heading' | 'paragraph' | 'sentence', pauseAfterMs: number }>}
 */
export function splitIntoSpeechChunkItems(text, maxChars, options) {
  const normalized = normalizeForSpeech(text, options)
  if (!normalized) {
    return []
  }

  const isTamil = TAMIL_CHAR_REGEX.test(normalized)
  const effectiveMaxChars = Number.isFinite(maxChars)
    ? maxChars
    : isTamil
      ? 280
      : 200

  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)

  const items = []
  let lastHeadingChapterNum = null

  for (let pIndex = 0; pIndex < paragraphs.length; pIndex += 1) {
    const paragraph = paragraphs[pIndex]
    const hasFollowingBreak = pIndex < paragraphs.length - 1
    const isSingleLinePara = !paragraph.includes('\n')

    if (isSingleLinePara) {
      // Omit redundant bare section number immediately repeating the chapter number (e.g., "1" right after "அத்தியாயம் 1").
      const bareNumMatch = /^(\d{1,3}|[IVXLCDM]{1,6})\.?$/i.exec(paragraph)
      if (
        bareNumMatch &&
        lastHeadingChapterNum &&
        bareNumMatch[1].toLowerCase() === lastHeadingChapterNum.toLowerCase()
      ) {
        continue
      }

      if (
        isHeadingLine(paragraph, {
          followedByBreakOrHeading: hasFollowingBreak,
        })
      ) {
        const chapterMatch = CHAPTER_NUMBER_EXTRACT_REGEX.exec(paragraph)
        lastHeadingChapterNum = chapterMatch ? chapterMatch[1] : null
        items.push({
          text: ensureHeadingTerminalPunctuation(paragraph),
          kind: 'heading',
          pauseAfterMs: SPEECH_PAUSE_MS.heading,
        })
        continue
      }
    }

    lastHeadingChapterNum = null
    const protectedParagraph = protectDots(paragraph)
    const rawSentences = protectedParagraph.split(/(?<=[.!?।]+)(?=\s|$)/)

    const atomicSegments = []
    for (const rawSentence of rawSentences) {
      const restored = restoreDots(rawSentence).trim()
      if (!restored) {
        continue
      }
      atomicSegments.push(...splitLongSentence(restored, effectiveMaxChars))
    }

    const paragraphChunks = []
    let buffer = ''
    for (const segment of atomicSegments) {
      const candidate = buffer ? `${buffer} ${segment}` : segment
      if (candidate.length <= effectiveMaxChars) {
        buffer = candidate
      } else {
        if (buffer) {
          paragraphChunks.push(buffer)
        }
        buffer = segment
      }
    }

    if (buffer) {
      paragraphChunks.push(buffer)
    }

    // Merge tiny mid-paragraph trailing fragments (< 35 chars) into the previous chunk
    // when combined length stays <= 220 chars, preventing short bursts from spiking in TTS.
    if (paragraphChunks.length >= 2) {
      const trailing = paragraphChunks[paragraphChunks.length - 1]
      const previous = paragraphChunks[paragraphChunks.length - 2]
      const merged = `${previous} ${trailing}`
      if (trailing.length < 35 && merged.length <= 220) {
        paragraphChunks[paragraphChunks.length - 2] = merged
        paragraphChunks.pop()
      }
    }

    for (let cIndex = 0; cIndex < paragraphChunks.length; cIndex += 1) {
      const isLastInParagraph = cIndex === paragraphChunks.length - 1
      items.push({
        text: paragraphChunks[cIndex],
        kind: isLastInParagraph ? 'paragraph' : 'sentence',
        pauseAfterMs: isLastInParagraph
          ? SPEECH_PAUSE_MS.paragraph
          : SPEECH_PAUSE_MS.sentence,
      })
    }
  }

  return items
}

/**
 * Normalize text for speech and split into sentence-aware string chunks capped at maxChars.
 *
 * @param {string} text
 * @param {number} [maxChars=200]
 * @param {{ ocrLang?: string }} [options]
 * @returns {string[]}
 */
export function splitIntoSpeechChunks(text, maxChars, options) {
  return splitIntoSpeechChunkItems(text, maxChars, options).map(
    (item) => item.text,
  )
}
