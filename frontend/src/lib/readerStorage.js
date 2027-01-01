export const DOC_STATE_STORAGE_KEY = 'pdfStudio.docState.v1'
export const BOOKMARKS_STORAGE_KEY = 'pdfStudio.bookmarks.v1'
export const AUDIO_PREFS_STORAGE_KEY = 'pdfStudio.audioPrefs.v1'

const LEGACY_SPEECH_RATE_V2_KEY = 'pdf-studio.speechRateV2'
const LEGACY_SPEECH_RATE_V1_KEY = 'pdf-studio.speechRate'
const LEGACY_OCR_LANG_KEY = 'pdf-studio.ocrLang'
const LEGACY_OCR_MODE_KEY = 'pdf-studio.ocrMode'

export const MAX_RECENT_DOCS = 50
export const MAX_BOOKMARK_LABEL_LENGTH = 80

export const VALID_VIEW_MODES = new Set(['single', 'book'])
export const VALID_FIT_MODES = new Set(['fit-page', 'fit-width', 'manual'])
export const VALID_OCR_MODES = new Set(['auto', 'always', 'text-only'])
export const VALID_OCR_LANGS = new Set(['tam', 'tam+eng', 'eng'])
export const VALID_MARGIN_CROPS = new Set(['off', 'light', 'medium'])
export const VALID_SPEECH_RATES = new Set([
  0.75, 0.9, 1, 1.15, 1.25, 1.35, 1.5, 1.75, 2,
])

export const MARGIN_CROP_OPTIONS = [
  { id: 'off', label: 'Off', h: 0, v: 0 },
  { id: 'light', label: 'Light', h: 0.06, v: 0.04 },
  { id: 'medium', label: 'Medium', h: 0.12, v: 0.08 },
]

const TAMIL_CHAR_REGEX = /[\u0B80-\u0BFF]/
const LATIN_CHAR_REGEX = /[A-Za-z]/

export function getMarginCropInsets(cropMode) {
  return (
    MARGIN_CROP_OPTIONS.find((option) => option.id === cropMode) ||
    MARGIN_CROP_OPTIONS[0]
  )
}

function resolveStorage(explicitStorage) {
  if (explicitStorage !== undefined) {
    return explicitStorage || null
  }
  try {
    return typeof globalThis !== 'undefined' && globalThis.localStorage
      ? globalThis.localStorage
      : null
  } catch {
    return null
  }
}

function safeReadJson(storage, key, fallback) {
  if (!storage || typeof storage.getItem !== 'function') {
    return fallback
  }
  try {
    const raw = storage.getItem(key)
    if (!raw) {
      return fallback
    }
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : fallback
  } catch {
    return fallback
  }
}

function safeWriteJson(storage, key, value) {
  if (!storage || typeof storage.setItem !== 'function') {
    return false
  }
  try {
    storage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

function safeReadItem(storage, key) {
  if (!storage || typeof storage.getItem !== 'function') {
    return null
  }
  try {
    return storage.getItem(key)
  } catch {
    return null
  }
}

function safeRemoveItem(storage, key) {
  if (!storage || typeof storage.removeItem !== 'function') {
    return
  }
  try {
    storage.removeItem(key)
  } catch {
    // Ignore restricted storage errors.
  }
}

/**
 * Clamp a page number to [1, numPages] when numPages > 0 (otherwise >= 1).
 *
 * @param {number | string} page
 * @param {number} [numPages=0]
 * @returns {number}
 */
export function clampPage(page, numPages = 0) {
  const parsed = Number.parseInt(String(page), 10)
  const safe = Number.isFinite(parsed) && parsed >= 1 ? parsed : 1
  if (Number.isFinite(numPages) && numPages > 0) {
    return Math.min(Math.max(safe, 1), Math.trunc(numPages))
  }
  return safe
}

/**
 * Build a stable document key combining PDF trailer fingerprint, normalized filename, and byte size.
 *
 * @param {{ fingerprints?: Array<string | null> } | null | undefined} pdfDoc
 * @param {{ name?: string, size?: number } | null | undefined} fileMeta
 * @returns {string}
 */
export function getDocumentKey(pdfDoc, fileMeta) {
  const fingerprint = String(pdfDoc?.fingerprints?.[0] || '').trim()
  const normalizedName = String(fileMeta?.name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
  const rawSize = Number(fileMeta?.size)
  const normalizedSize =
    Number.isFinite(rawSize) && rawSize > 0 ? Math.trunc(rawSize) : 0
  return `doc:${fingerprint}|${normalizedName}|${normalizedSize}`
}

function normalizeDocStateRecord(raw, numPages = 0) {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  return {
    page: clampPage(raw.page, numPages),
    viewMode: VALID_VIEW_MODES.has(raw.viewMode) ? raw.viewMode : 'single',
    fitMode: VALID_FIT_MODES.has(raw.fitMode) ? raw.fitMode : 'fit-page',
    ocrMode: VALID_OCR_MODES.has(raw.ocrMode) ? raw.ocrMode : 'auto',
    ocrLang: VALID_OCR_LANGS.has(raw.ocrLang) ? raw.ocrLang : 'tam+eng',
    marginCrop: VALID_MARGIN_CROPS.has(raw.marginCrop) ? raw.marginCrop : 'off',
    updatedAt: Number.isFinite(Number(raw.updatedAt))
      ? Number(raw.updatedAt)
      : 0,
  }
}

/**
 * Load saved reader state for a document key, clamping page to [1, numPages].
 *
 * @param {string} docKey
 * @param {number} [numPages=0]
 * @param {Storage | null} [explicitStorage]
 * @returns {{ page: number, viewMode: string, fitMode: string, ocrMode: string, ocrLang: string, marginCrop: string, updatedAt: number } | null}
 */
export function loadDocState(docKey, numPages = 0, explicitStorage) {
  if (!docKey) {
    return null
  }
  const storage = resolveStorage(explicitStorage)
  const map = safeReadJson(storage, DOC_STATE_STORAGE_KEY, {})
  const entry = map[docKey]
  if (!entry || typeof entry !== 'object') {
    return null
  }
  return normalizeDocStateRecord(entry, numPages)
}

/**
 * Save reader state for a document key, evicting oldest documents beyond maxDocs.
 *
 * @param {string} docKey
 * @param {object} state
 * @param {Storage | null} [explicitStorage]
 * @param {{ maxDocs?: number, numPages?: number }} [options]
 */
export function saveDocState(docKey, state, explicitStorage, options = {}) {
  if (!docKey || !state || typeof state !== 'object') {
    return null
  }
  const storage = resolveStorage(explicitStorage)
  const maxDocs =
    Number.isFinite(options.maxDocs) && options.maxDocs >= 1
      ? Math.trunc(options.maxDocs)
      : MAX_RECENT_DOCS
  const existingMap = safeReadJson(storage, DOC_STATE_STORAGE_KEY, {})
  const updatedAt = Number.isFinite(Number(state.updatedAt))
    ? Number(state.updatedAt)
    : Date.now()
  const record = normalizeDocStateRecord(
    { ...state, updatedAt },
    options.numPages || 0,
  )

  const nextMap = { ...existingMap, [docKey]: record }
  const entries = Object.entries(nextMap)
  if (entries.length > maxDocs) {
    entries.sort((a, b) => {
      const timeA = Number(a[1]?.updatedAt) || 0
      const timeB = Number(b[1]?.updatedAt) || 0
      return timeB - timeA
    })
    const trimmed = {}
    for (const [key, value] of entries.slice(0, maxDocs)) {
      trimmed[key] = value
    }
    safeWriteJson(storage, DOC_STATE_STORAGE_KEY, trimmed)
  } else {
    safeWriteJson(storage, DOC_STATE_STORAGE_KEY, nextMap)
  }

  return record
}

function normalizeBookmarkList(rawList, numPages = 0) {
  if (!Array.isArray(rawList)) {
    return []
  }
  return rawList
    .filter((item) => item && typeof item === 'object' && item.id)
    .map((item) => ({
      id: String(item.id),
      page: clampPage(item.page, numPages),
      label: String(item.label || '')
        .trim()
        .slice(0, MAX_BOOKMARK_LABEL_LENGTH),
      createdAt: Number.isFinite(Number(item.createdAt))
        ? Number(item.createdAt)
        : 0,
    }))
    .sort((a, b) => a.page - b.page || a.createdAt - b.createdAt)
}

/**
 * Load bookmarks for a document key sorted by page ascending.
 *
 * @param {string} docKey
 * @param {number} [numPages=0]
 * @param {Storage | null} [explicitStorage]
 * @returns {Array<{ id: string, page: number, label: string, createdAt: number }>}
 */
export function loadBookmarks(docKey, numPages = 0, explicitStorage) {
  if (!docKey) {
    return []
  }
  const storage = resolveStorage(explicitStorage)
  const map = safeReadJson(storage, BOOKMARKS_STORAGE_KEY, {})
  return normalizeBookmarkList(map[docKey], numPages)
}

function writeBookmarksForDoc(docKey, bookmarks, numPages, explicitStorage) {
  const storage = resolveStorage(explicitStorage)
  const map = safeReadJson(storage, BOOKMARKS_STORAGE_KEY, {})
  const sorted = normalizeBookmarkList(bookmarks, numPages)
  const nextMap = { ...map }
  if (sorted.length === 0) {
    delete nextMap[docKey]
  } else {
    nextMap[docKey] = sorted
  }
  safeWriteJson(storage, BOOKMARKS_STORAGE_KEY, nextMap)
  return sorted
}

/**
 * Add (or update label for an existing page) bookmark for a document key.
 */
export function addBookmark(
  docKey,
  { page, label = '', id, createdAt } = {},
  numPages = 0,
  explicitStorage,
) {
  if (!docKey) {
    return []
  }
  const safePage = clampPage(page, numPages)
  const existing = loadBookmarks(docKey, numPages, explicitStorage)
  const matchIndex = existing.findIndex((item) => item.page === safePage)
  const trimmedLabel = String(label || '')
    .trim()
    .slice(0, MAX_BOOKMARK_LABEL_LENGTH)

  let nextList
  if (matchIndex !== -1) {
    nextList = existing.map((item, idx) =>
      idx === matchIndex && trimmedLabel
        ? { ...item, label: trimmedLabel }
        : item,
    )
  } else {
    const newId =
      id || `bm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    nextList = [
      ...existing,
      {
        id: String(newId),
        page: safePage,
        label: trimmedLabel,
        createdAt: Number.isFinite(Number(createdAt))
          ? Number(createdAt)
          : Date.now(),
      },
    ]
  }

  return writeBookmarksForDoc(docKey, nextList, numPages, explicitStorage)
}

/**
 * Toggle bookmark presence on a given page for a document key.
 *
 * @returns {{ bookmarks: Array<{ id: string, page: number, label: string, createdAt: number }>, added: boolean }}
 */
export function toggleBookmark(docKey, page, numPages = 0, explicitStorage) {
  if (!docKey) {
    return { bookmarks: [], added: false }
  }
  const safePage = clampPage(page, numPages)
  const existing = loadBookmarks(docKey, numPages, explicitStorage)
  const found = existing.find((item) => item.page === safePage)

  if (found) {
    const nextList = existing.filter((item) => item.id !== found.id)
    return {
      bookmarks: writeBookmarksForDoc(
        docKey,
        nextList,
        numPages,
        explicitStorage,
      ),
      added: false,
    }
  }

  return {
    bookmarks: addBookmark(docKey, { page: safePage }, numPages, explicitStorage),
    added: true,
  }
}

/**
 * Update the short label for an existing bookmark.
 */
export function updateBookmarkLabel(
  docKey,
  bookmarkId,
  label,
  numPages = 0,
  explicitStorage,
) {
  if (!docKey || !bookmarkId) {
    return loadBookmarks(docKey, numPages, explicitStorage)
  }
  const existing = loadBookmarks(docKey, numPages, explicitStorage)
  const trimmedLabel = String(label || '')
    .trim()
    .slice(0, MAX_BOOKMARK_LABEL_LENGTH)
  const nextList = existing.map((item) =>
    item.id === bookmarkId ? { ...item, label: trimmedLabel } : item,
  )
  return writeBookmarksForDoc(docKey, nextList, numPages, explicitStorage)
}

/**
 * Delete a bookmark by id for a document key.
 */
export function removeBookmark(docKey, bookmarkId, numPages = 0, explicitStorage) {
  if (!docKey || !bookmarkId) {
    return loadBookmarks(docKey, numPages, explicitStorage)
  }
  const existing = loadBookmarks(docKey, numPages, explicitStorage)
  const nextList = existing.filter((item) => item.id !== bookmarkId)
  return writeBookmarksForDoc(docKey, nextList, numPages, explicitStorage)
}

function normalizeAudioBucketPref(raw, fallbackRate = 1) {
  const rawRate = Number(raw?.uiRate)
  const uiRate = VALID_SPEECH_RATES.has(rawRate) ? rawRate : fallbackRate
  const voiceName = typeof raw?.voiceName === 'string' ? raw.voiceName : ''
  return { voiceName, uiRate }
}

/**
 * Load per-language audio preferences ({ ta, en, other }), migrating legacy
 * speechRateV2 once while discarding pre-calibration speechRate to avoid double-boost.
 *
 * @param {Storage | null} [explicitStorage]
 * @returns {{ ta: { voiceName: string, uiRate: number }, en: { voiceName: string, uiRate: number }, other: { voiceName: string, uiRate: number } }}
 */
export function loadAudioPrefs(explicitStorage) {
  const storage = resolveStorage(explicitStorage)
  const rawPrefs = safeReadJson(storage, AUDIO_PREFS_STORAGE_KEY, null)

  if (rawPrefs) {
    return {
      ta: normalizeAudioBucketPref(rawPrefs.ta, 1),
      en: normalizeAudioBucketPref(rawPrefs.en, 1),
      other: normalizeAudioBucketPref(rawPrefs.other, 1),
    }
  }

  // One-time safe migration from speechRateV2; discard legacy pre-calibration speechRate.
  const v2Raw = safeReadItem(storage, LEGACY_SPEECH_RATE_V2_KEY)
  const v2Parsed = v2Raw ? Number.parseFloat(v2Raw) : NaN
  const migratedRate = VALID_SPEECH_RATES.has(v2Parsed) ? v2Parsed : 1
  safeRemoveItem(storage, LEGACY_SPEECH_RATE_V1_KEY)

  const seeded = {
    ta: { voiceName: '', uiRate: migratedRate },
    en: { voiceName: '', uiRate: migratedRate },
    other: { voiceName: '', uiRate: migratedRate },
  }
  return seeded
}

/**
 * Update a single language bucket ('ta', 'en', or 'other') without disturbing the others.
 *
 * @param {'ta' | 'en' | 'other'} bucket
 * @param {{ voiceName?: string, uiRate?: number }} patch
 * @param {Storage | null} [explicitStorage]
 */
export function saveAudioPref(bucket, patch, explicitStorage) {
  const targetBucket =
    bucket === 'ta' || bucket === 'en' || bucket === 'other' ? bucket : 'other'
  const storage = resolveStorage(explicitStorage)
  const current = loadAudioPrefs(storage)
  const nextBucket = normalizeAudioBucketPref({
    ...current[targetBucket],
    ...patch,
  })
  const nextPrefs = {
    ...current,
    [targetBucket]: nextBucket,
  }
  safeWriteJson(storage, AUDIO_PREFS_STORAGE_KEY, nextPrefs)
  return nextPrefs
}

/**
 * Classify the active speech language bucket ('ta', 'en', or 'other')
 * from page text, selected OCR language, and optionally resolved voice.
 *
 * @param {{ text?: string, ocrLang?: string, voice?: { lang?: string } | null }} [context]
 * @returns {'ta' | 'en' | 'other'}
 */
export function getSpeechLanguageBucket({
  text = '',
  ocrLang = '',
  voice = null,
} = {}) {
  const sample = typeof text === 'string' ? text : ''
  if (TAMIL_CHAR_REGEX.test(sample)) {
    return 'ta'
  }
  if (!sample.trim()) {
    if (ocrLang === 'eng') {
      return 'en'
    }
    if (ocrLang === 'tam' || ocrLang === 'tam+eng') {
      return 'ta'
    }
  } else {
    if (LATIN_CHAR_REGEX.test(sample)) {
      return 'en'
    }
    if (ocrLang === 'tam') {
      return 'ta'
    }
    if (ocrLang === 'eng') {
      return 'en'
    }
  }
  const voiceLang = String(voice?.lang || '').toLowerCase()
  if (voiceLang.startsWith('ta')) {
    return 'ta'
  }
  if (voiceLang.startsWith('en')) {
    return 'en'
  }
  return 'other'
}

/**
 * Read global default OCR language (used for brand-new PDFs without saved doc state).
 */
export function loadDefaultOcrLang(explicitStorage) {
  const storage = resolveStorage(explicitStorage)
  const raw = safeReadItem(storage, LEGACY_OCR_LANG_KEY)
  return raw && VALID_OCR_LANGS.has(raw) ? raw : 'tam+eng'
}

/**
 * Read global default OCR mode (used for brand-new PDFs without saved doc state).
 */
export function loadDefaultOcrMode(explicitStorage) {
  const storage = resolveStorage(explicitStorage)
  const raw = safeReadItem(storage, LEGACY_OCR_MODE_KEY)
  return raw && VALID_OCR_MODES.has(raw) ? raw : 'auto'
}
