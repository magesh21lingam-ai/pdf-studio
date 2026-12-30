const C1_AND_PUA_REGEX = /[\u0080-\u009F\uE000-\uF8FF]/g
const TAMIL_CHAR_REGEX = /[\u0B80-\u0BFF]/

const STANDALONE_WORDS_AFTER_A_I = new Set([
  'was',
  'were',
  'had',
  'have',
  'has',
  'am',
  'can',
  'could',
  'will',
  'would',
  'shall',
  'should',
  'may',
  'might',
  'must',
  'did',
  'do',
  'does',
  'saw',
  'felt',
  'thought',
  'knew',
  'know',
  'went',
  'go',
  'got',
  'get',
  'made',
  'make',
  'said',
  'told',
  'asked',
  'looked',
  'stood',
  'sat',
  'kept',
  'took',
  'came',
  'heard',
  'found',
  'wanted',
  'needed',
  'liked',
  'loved',
  'hated',
  'tried',
  'used',
  'cold',
  'warm',
  'hot',
  'dark',
  'long',
  'short',
  'small',
  'little',
  'large',
  'great',
  'good',
  'bad',
  'new',
  'old',
  'young',
  'man',
  'woman',
  'boy',
  'girl',
  'child',
  'day',
  'night',
  'time',
  'year',
  'moment',
  'minute',
  'hour',
  'week',
  'month',
  'few',
  'lot',
  'bit',
  'single',
  'pair',
  'group',
  'kind',
  'sort',
  'type',
  'strange',
  'sudden',
  'quiet',
  'loud',
])

function fallbackLinearJoin(items) {
  const chunks = []
  for (const item of items) {
    if (!item || typeof item.str !== 'string') {
      continue
    }
    const cleaned = item.str.replace(C1_AND_PUA_REGEX, ' ')
    if (cleaned.trim().length > 0) {
      chunks.push(cleaned)
    }
    if (item.hasEOL) {
      chunks.push('\n')
    } else if (cleaned.trim().length > 0 && !cleaned.endsWith(' ')) {
      chunks.push(' ')
    }
  }
  return chunks.join('').replace(/[ \t]+/g, ' ').trim()
}

function median(numbers) {
  if (numbers.length === 0) {
    return 0
  }
  const sorted = [...numbers].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2
}

function isSingleUpperAscii(text) {
  return text.length === 1 && text >= 'A' && text <= 'Z'
}

function joinLineItems(lineItems) {
  if (lineItems.length === 0) {
    return ''
  }

  // Compute median kerning gap between adjacent single-letter uppercase runs.
  const singleLetterGaps = []
  for (let index = 0; index < lineItems.length - 1; index += 1) {
    const prev = lineItems[index]
    const next = lineItems[index + 1]
    if (isSingleUpperAscii(prev.trimmed) && isSingleUpperAscii(next.trimmed)) {
      const gap = next.x - (prev.x + prev.w)
      if (gap >= -prev.fontH * 0.25) {
        singleLetterGaps.push(Math.max(0, gap))
      }
    }
  }
  const medianSingleGap =
    singleLetterGaps.length >= 2 ? median(singleLetterGaps) : 0

  let lineText = lineItems[0].trimmed
  for (let index = 1; index < lineItems.length; index += 1) {
    const prev = lineItems[index - 1]
    const next = lineItems[index]
    const gap = next.x - (prev.x + prev.w)
    const minFontH = Math.max(1, Math.min(prev.fontH, next.fontH))

    let needsSpace = false

    if (
      singleLetterGaps.length >= 2 &&
      isSingleUpperAscii(prev.trimmed) &&
      isSingleUpperAscii(next.trimmed)
    ) {
      const wordGapThreshold = Math.max(
        medianSingleGap * 1.6,
        minFontH * 0.35,
      )
      needsSpace = gap > wordGapThreshold
    } else if (
      TAMIL_CHAR_REGEX.test(prev.trimmed) ||
      TAMIL_CHAR_REGEX.test(next.trimmed)
    ) {
      needsSpace =
        prev.rawEndsWithSpace ||
        next.rawStartsWithSpace ||
        gap > minFontH * 0.22
    } else {
      needsSpace =
        prev.rawEndsWithSpace ||
        next.rawStartsWithSpace ||
        gap > minFontH * 0.16
    }

    lineText += needsSpace ? ` ${next.trimmed}` : next.trimmed
  }

  return lineText.replace(/[ \t]+/g, ' ').trim()
}

function shouldInsertSpaceAfterAI(cap, targetLine, bodyFontH) {
  const text = targetLine.text
  if (!text) {
    return false
  }
  if (text.startsWith("'")) {
    return false
  }
  const firstTokenMatch = /^([A-Za-z']+)/.exec(text)
  const firstToken = firstTokenMatch ? firstTokenMatch[1] : ''
  if (
    /^(lmost|bout|round|cross|fter|gain|lready|lways|mong|nother|ny|way|s|t|n|nd|ll|ve|d|m)$/i.test(
      firstToken,
    )
  ) {
    return false
  }
  const gap = targetLine.minX - (cap.x + cap.w)
  if (
    gap > bodyFontH * 0.22 ||
    STANDALONE_WORDS_AFTER_A_I.has(firstToken.toLowerCase())
  ) {
    return true
  }
  return false
}

/**
 * Reconstruct natural reading order, spaced decorative headings, drop caps,
 * and paragraph boundaries from pdf.js textContent items.
 *
 * @param {Array<{ str?: string, transform?: number[], width?: number, height?: number, hasEOL?: boolean }>} items
 * @returns {string}
 */
export function reconstructPageTextFromItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return ''
  }

  // Fallback safely on pages with rotated or vertical text runs.
  for (const item of items) {
    if (!item || typeof item.str !== 'string') {
      continue
    }
    const transform = item.transform
    if (
      Array.isArray(transform) &&
      Math.abs(Number(transform[1]) || 0) > 0.01 &&
      item.str.trim().length > 0
    ) {
      return fallbackLinearJoin(items)
    }
  }

  const normalizedItems = []
  for (const item of items) {
    if (!item || typeof item.str !== 'string') {
      continue
    }
    const cleaned = item.str.replace(C1_AND_PUA_REGEX, ' ')
    const trimmed = cleaned.replace(/[ \t]+/g, ' ').trim()
    if (!trimmed) {
      continue
    }

    const transform = Array.isArray(item.transform) ? item.transform : [12, 0, 0, 12, 0, 0]
    const x = Number(transform[4]) || 0
    const y = Number(transform[5]) || 0
    const scaleY = Math.hypot(Number(transform[0]) || 0, Number(transform[1]) || 0)
    const fontH =
      Number(item.height) > 0 ? Number(item.height) : scaleY > 0 ? scaleY : 12
    const w = Math.max(0, Number(item.width) || 0)

    normalizedItems.push({
      trimmed,
      rawStartsWithSpace: /^[ \t]/.test(cleaned),
      rawEndsWithSpace: /[ \t]$/.test(cleaned),
      x,
      y,
      w,
      fontH,
    })
  }

  if (normalizedItems.length === 0) {
    return ''
  }

  const bodyFontH = median(normalizedItems.map((item) => item.fontH)) || 12

  // Identify confirmed drop-cap letters before clustering items into lines.
  const dropCapSet = new Set()
  const confirmedDropCaps = []

  for (let index = 0; index < normalizedItems.length; index += 1) {
    const candidate = normalizedItems[index]
    if (
      !isSingleUpperAscii(candidate.trimmed) ||
      candidate.fontH < bodyFontH * 1.7
    ) {
      continue
    }

    const minRightX = candidate.x + candidate.w - bodyFontH * 0.5
    const maxRightX = candidate.x + candidate.w + bodyFontH * 2.5
    const minBandY = candidate.y - bodyFontH * 0.5
    const maxBandY = candidate.y + candidate.fontH + bodyFontH * 0.5

    const nearbyBodyYs = []
    for (let j = 0; j < normalizedItems.length; j += 1) {
      if (j === index) {
        continue
      }
      const other = normalizedItems[j]
      if (other.fontH >= candidate.fontH * 0.85) {
        continue
      }
      if (
        other.x >= minRightX &&
        other.x <= maxRightX &&
        other.y >= minBandY &&
        other.y <= maxBandY
      ) {
        const hasSameLineY = nearbyBodyYs.some(
          (existingY) => Math.abs(existingY - other.y) <= bodyFontH * 0.55,
        )
        if (!hasSameLineY) {
          nearbyBodyYs.push(other.y)
        }
      }
    }

    if (nearbyBodyYs.length >= 2) {
      dropCapSet.add(index)
      confirmedDropCaps.push(candidate)
    }
  }

  const remainingItems = normalizedItems.filter(
    (_item, index) => !dropCapSet.has(index),
  )

  if (remainingItems.length === 0) {
    return confirmedDropCaps
      .sort((a, b) => b.y - a.y || a.x - b.x)
      .map((item) => item.trimmed)
      .join(' ')
  }

  remainingItems.sort((a, b) => b.y - a.y || a.x - b.x)

  const lines = []
  for (const item of remainingItems) {
    const currentLine = lines[lines.length - 1]
    if (
      currentLine &&
      Math.abs(item.y - currentLine.baselineY) <=
        Math.max(currentLine.fontH, item.fontH) * 0.45
    ) {
      currentLine.items.push(item)
      currentLine.fontH = Math.max(currentLine.fontH, item.fontH)
    } else {
      lines.push({
        baselineY: item.y,
        fontH: item.fontH,
        items: [item],
      })
    }
  }

  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x)
    line.minX = line.items[0].x
    line.text = joinLineItems(line.items)
  }

  // Attach each confirmed drop cap to the topmost overlapping body line.
  confirmedDropCaps.sort((a, b) => b.y - a.y || a.x - b.x)
  for (const cap of confirmedDropCaps) {
    const minRightX = cap.x + cap.w - bodyFontH * 0.5
    const maxRightX = cap.x + cap.w + bodyFontH * 2.5
    const minBandY = cap.y - bodyFontH * 0.5
    const maxBandY = cap.y + cap.fontH + bodyFontH * 0.5

    let topmostLine = null
    for (const line of lines) {
      if (
        line.baselineY >= minBandY &&
        line.baselineY <= maxBandY &&
        line.minX >= minRightX &&
        line.minX <= maxRightX
      ) {
        if (!topmostLine || line.baselineY > topmostLine.baselineY) {
          topmostLine = line
        }
      }
    }

    if (topmostLine) {
      const insertSpace =
        (cap.trimmed === 'A' || cap.trimmed === 'I') &&
        shouldInsertSpaceAfterAI(cap, topmostLine, bodyFontH)
      topmostLine.text = insertSpace
        ? `${cap.trimmed} ${topmostLine.text}`
        : `${cap.trimmed}${topmostLine.text}`
      topmostLine.minX = Math.min(topmostLine.minX, cap.x)
    } else {
      lines.push({
        baselineY: cap.y,
        fontH: cap.fontH,
        minX: cap.x,
        items: [cap],
        text: cap.trimmed,
      })
    }
  }

  lines.sort((a, b) => b.baselineY - a.baselineY || a.minX - b.minX)

  const outputParts = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (!line.text) {
      continue
    }
    if (outputParts.length > 0) {
      const prevLine = lines[index - 1]
      const verticalGap = prevLine.baselineY - line.baselineY
      const refFontH = Math.max(
        bodyFontH,
        Math.min(prevLine.fontH, line.fontH),
      )
      outputParts.push(verticalGap > refFontH * 1.45 ? '\n\n' : '\n')
    }
    outputParts.push(line.text)
  }

  return outputParts.join('').trim()
}
