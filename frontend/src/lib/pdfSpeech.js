import {
  normalizeForSpeech,
  SPEECH_PAUSE_MS,
  splitIntoSpeechChunkItems,
  splitIntoSpeechChunks,
} from './speechText.js'

const TAMIL_UNICODE_REGEX = /[\u0B80-\u0BFF]/
export const INDIC_TINY_PREFIX = 'indic-tiny:'
export const GEMINI_TTS_PREFIX = 'gemini-tts:'
export const GEMINI_TTS_BATCH_MAX_CHARS = 560
const GEMINI_PREFETCH_LEAD_SECONDS = 8
const GEMINI_RATE_LIMIT_FALLBACK_MESSAGE =
  'Gemini TTS free-tier rate limit reached. Wait a moment or switch to offline Indic Tiny Tamil.'

/**
 * Extract spoken text from either a plain string chunk or a structured chunk item.
 *
 * @param {string | { text?: string }} chunk
 * @returns {string}
 */
export function getSpeechChunkText(chunk) {
  if (typeof chunk === 'string') {
    return chunk
  }
  return typeof chunk?.text === 'string' ? chunk.text : ''
}

/**
 * Extract pauseAfterMs from a structured chunk item (0 for plain strings).
 *
 * @param {string | { pauseAfterMs?: number }} chunk
 * @returns {number}
 */
export function getSpeechChunkPauseMs(chunk) {
  if (chunk && typeof chunk === 'object' && Number.isFinite(chunk.pauseAfterMs)) {
    return Math.max(0, Number(chunk.pauseAfterMs))
  }
  return 0
}

/**
 * Gently scale silence pauses by reading speed (clamped to [0.75, 1.5]).
 *
 * @param {number} pauseAfterMs
 * @param {number} [speed=1.0]
 * @returns {number}
 */
export function scalePauseMsForRate(pauseAfterMs, speed = 1.0) {
  const base = Number(pauseAfterMs)
  if (!Number.isFinite(base) || base <= 0) {
    return 0
  }
  const numericSpeed = Number(speed)
  const clampedFactor = Number.isFinite(numericSpeed)
    ? Math.max(0.75, Math.min(numericSpeed, 1.5))
    : 1.0
  return Math.round(base / clampedFactor)
}

/**
 * Detect whether a voice identifier refers to the local offline Indic Tiny Tamil neural engine.
 *
 * @param {string | null | undefined} voiceId
 * @returns {boolean}
 */
export function isLocalNeuralVoiceId(voiceId) {
  return typeof voiceId === 'string' && voiceId.startsWith(INDIC_TINY_PREFIX)
}

/**
 * Detect whether a voice identifier refers to a Google Gemini 3.8 cloud TTS voice.
 *
 * @param {string | null | undefined} voiceId
 * @returns {boolean}
 */
export function isGeminiTtsVoiceId(voiceId) {
  return typeof voiceId === 'string' && voiceId.startsWith(GEMINI_TTS_PREFIX)
}

/**
 * Detect whether a voice identifier is served by the backend /api/tts/speak endpoint.
 *
 * @param {string | null | undefined} voiceId
 * @returns {boolean}
 */
export function isBackendTtsVoiceId(voiceId) {
  return isLocalNeuralVoiceId(voiceId) || isGeminiTtsVoiceId(voiceId)
}

/**
 * Normalize text into structured Gemini TTS items, keeping heading chunks separate
 * (ending with terminal punctuation and 650 ms pause) while merging consecutive body
 * paragraphs into ~400-560 char batches (preserving '\n\n' breaks).
 *
 * @param {string} rawText
 * @param {{ ocrLang?: string }} [options]
 * @param {number} [maxBatchChars=GEMINI_TTS_BATCH_MAX_CHARS]
 * @returns {Array<{ text: string, kind: 'heading' | 'paragraph' | 'sentence', pauseAfterMs: number }>}
 */
export function batchItemsForGeminiSpeech(
  rawText,
  options,
  maxBatchChars = GEMINI_TTS_BATCH_MAX_CHARS,
) {
  const limit =
    Number.isFinite(maxBatchChars) && maxBatchChars >= 100
      ? Math.trunc(maxBatchChars)
      : GEMINI_TTS_BATCH_MAX_CHARS

  const items = splitIntoSpeechChunkItems(rawText, limit, options)
  if (items.length === 0) {
    return []
  }

  const batched = []
  let bufferText = ''
  let bufferPause = SPEECH_PAUSE_MS.paragraph
  let bufferKind = 'paragraph'

  const flushBuffer = () => {
    if (bufferText) {
      batched.push({
        text: bufferText,
        kind: bufferKind,
        pauseAfterMs: bufferPause,
      })
      bufferText = ''
      bufferPause = SPEECH_PAUSE_MS.paragraph
      bufferKind = 'paragraph'
    }
  }

  for (const item of items) {
    if (item.kind === 'heading') {
      // Never merge a heading chunk with a body paragraph chunk.
      flushBuffer()
      batched.push({ ...item })
      continue
    }

    const separator = bufferKind === 'sentence' ? ' ' : '\n\n'
    const candidate = bufferText ? `${bufferText}${separator}${item.text}` : item.text
    if (candidate.length <= limit) {
      bufferText = candidate
      bufferKind = item.kind
      bufferPause = item.pauseAfterMs
    } else {
      flushBuffer()
      bufferText = item.text
      bufferKind = item.kind
      bufferPause = item.pauseAfterMs
    }
  }

  flushBuffer()
  return batched
}

/**
 * Normalize text and merge consecutive short paragraphs/dialogue lines into
 * ~400-560 char string batches (keeping headings separate with terminal '.').
 *
 * @param {string} rawText
 * @param {{ ocrLang?: string }} [options]
 * @param {number} [maxBatchChars=GEMINI_TTS_BATCH_MAX_CHARS]
 * @returns {string[]}
 */
export function batchTextForGeminiSpeech(
  rawText,
  options,
  maxBatchChars = GEMINI_TTS_BATCH_MAX_CHARS,
) {
  return batchItemsForGeminiSpeech(rawText, options, maxBatchChars).map(
    (item) => item.text,
  )
}

/**
 * Extract the speaker name ('female' or 'male') from an indic-tiny voice id.
 *
 * @param {string | null | undefined} voiceId
 * @returns {'female' | 'male'}
 */
export function parseLocalNeuralVoiceSpeaker(voiceId) {
  return voiceId === 'indic-tiny:male' ? 'male' : 'female'
}

/**
 * Clamp speed strictly to the backend indic-tiny model range [0.6, 2.0].
 *
 * @param {number} uiRate
 * @returns {number}
 */
export function clampNeuralSpeechRate(uiRate) {
  const num = Number(uiRate)
  if (!Number.isFinite(num)) {
    return 1.0
  }
  return Math.min(2.0, Math.max(0.6, num))
}

/**
 * Detect Edge/browser Natural Online voices (e.g., Microsoft Pallavi Online (Natural)).
 *
 * @param {SpeechSynthesisVoice | null | undefined} voice
 * @returns {boolean}
 */
export function isNaturalOnlineVoice(voice) {
  return Boolean(
    voice && !voice.localService && /natural/i.test(voice.name || ''),
  )
}

/**
 * Feature-detect browser Web Speech synthesis support.
 *
 * @returns {boolean}
 */
export function isSpeechSupported() {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance !== 'undefined'
  )
}

/**
 * Detect whether text contains Tamil script characters.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function containsTamilText(text) {
  return typeof text === 'string' && TAMIL_UNICODE_REGEX.test(text)
}

/**
 * Sort voices so offline localService voices appear first.
 *
 * @param {SpeechSynthesisVoice[]} voices
 * @returns {SpeechSynthesisVoice[]}
 */
export function sortVoicesLocalFirst(voices) {
  return [...voices].sort((a, b) => {
    if (Boolean(a.localService) !== Boolean(b.localService)) {
      return a.localService ? -1 : 1
    }
    if (Boolean(a.default) !== Boolean(b.default)) {
      return a.default ? -1 : 1
    }
    const langCompare = (a.lang || '').localeCompare(b.lang || '')
    if (langCompare !== 0) {
      return langCompare
    }
    return (a.name || '').localeCompare(b.name || '')
  })
}

/**
 * Read currently available speech synthesis voices sorted local-first.
 *
 * @returns {SpeechSynthesisVoice[]}
 */
export function getAvailableVoices() {
  if (!isSpeechSupported()) {
    return []
  }
  return sortVoicesLocalFirst(window.speechSynthesis.getVoices())
}

/**
 * Subscribe to voice list population (Chromium loads voices asynchronously).
 *
 * @param {(voices: SpeechSynthesisVoice[]) => void} onVoices
 * @returns {() => void}
 */
export function subscribeToVoicesChanged(onVoices) {
  if (!isSpeechSupported()) {
    return () => {}
  }

  let active = true
  const emit = () => {
    if (active) {
      onVoices(getAvailableVoices())
    }
  }

  queueMicrotask(emit)

  const synth = window.speechSynthesis
  if (typeof synth.addEventListener === 'function') {
    synth.addEventListener('voiceschanged', emit)
    return () => {
      active = false
      synth.removeEventListener('voiceschanged', emit)
    }
  }

  const previousHandler = synth.onvoiceschanged
  synth.onvoiceschanged = emit
  return () => {
    active = false
    if (synth.onvoiceschanged === emit) {
      synth.onvoiceschanged = previousHandler ?? null
    }
  }
}

/**
 * Format a voice label clearly indicating language and Local / Natural · Online status.
 *
 * @param {SpeechSynthesisVoice} voice
 * @returns {string}
 */
export function formatVoiceLabel(voice) {
  const locality = voice.localService
    ? 'Local'
    : isNaturalOnlineVoice(voice)
      ? 'Natural · Online'
      : 'Online'
  const lang = voice.lang || 'unknown'
  return `${voice.name} (${lang}) · ${locality}`
}

/**
 * Partition voices into Tamil voices (with Natural · Online ranked at the top)
 * and remaining voices (local-first).
 *
 * @param {SpeechSynthesisVoice[]} voices
 * @returns {{ tamilVoices: SpeechSynthesisVoice[], otherVoices: SpeechSynthesisVoice[] }}
 */
export function partitionVoicesForSelector(voices) {
  const list = Array.isArray(voices) ? voices : []
  const tamilVoices = list
    .filter((voice) => voice.lang?.toLowerCase().startsWith('ta'))
    .sort((a, b) => {
      const aNat = isNaturalOnlineVoice(a)
      const bNat = isNaturalOnlineVoice(b)
      if (aNat !== bNat) {
        return aNat ? -1 : 1
      }
      if (Boolean(a.localService) !== Boolean(b.localService)) {
        return a.localService ? -1 : 1
      }
      return (a.name || '').localeCompare(b.name || '')
    })

  const otherVoices = sortVoicesLocalFirst(
    list.filter((voice) => !voice.lang?.toLowerCase().startsWith('ta')),
  )

  return { tamilVoices, otherVoices }
}

/**
 * Resolve the best matching voice for the active text and user selection.
 *
 * @param {SpeechSynthesisVoice[]} voices
 * @param {string} text
 * @param {string} [selectedVoiceUri='']
 * @returns {{ voice: SpeechSynthesisVoice | null, isTamil: boolean, missingTamilVoice: boolean }}
 */
export function resolveVoiceForText(voices, text, selectedVoiceUri = '') {
  const isTamil = containsTamilText(text)
  const list = Array.isArray(voices) ? voices : []

  if (isTamil) {
    const selected = selectedVoiceUri
      ? list.find((voice) => voice.voiceURI === selectedVoiceUri)
      : null
    if (selected && selected.lang?.toLowerCase().startsWith('ta')) {
      return { voice: selected, isTamil: true, missingTamilVoice: false }
    }

    const { tamilVoices } = partitionVoicesForSelector(list)
    if (tamilVoices.length > 0) {
      const localTamil = tamilVoices.find((voice) => voice.localService)
      const naturalOnlineTamil = tamilVoices.find(isNaturalOnlineVoice)
      const isOffline =
        typeof navigator !== 'undefined' && navigator.onLine === false

      const preferredTamil =
        isOffline && localTamil
          ? localTamil
          : naturalOnlineTamil || localTamil || tamilVoices[0]

      return {
        voice: preferredTamil,
        isTamil: true,
        missingTamilVoice: false,
      }
    }

    return {
      voice: null,
      isTamil: true,
      missingTamilVoice: true,
    }
  }

  if (selectedVoiceUri) {
    const chosen = list.find((voice) => voice.voiceURI === selectedVoiceUri)
    if (chosen) {
      return { voice: chosen, isTamil: false, missingTamilVoice: false }
    }
  }

  const localEnglish = list.find(
    (voice) =>
      voice.localService && voice.lang?.toLowerCase().startsWith('en'),
  )
  const localDefault = list.find((voice) => voice.localService && voice.default)
  const anyLocal = list.find((voice) => voice.localService)
  const anyEnglish = list.find((voice) =>
    voice.lang?.toLowerCase().startsWith('en'),
  )

  return {
    voice:
      localEnglish || localDefault || anyLocal || anyEnglish || list[0] || null,
    isTamil: false,
    missingTamilVoice: false,
  }
}

/**
 * Sanitize extracted PDF text for smooth speech output via speechText.js.
 *
 * @param {string} rawText
 * @param {{ ocrLang?: string }} [options]
 * @returns {string}
 */
export function sanitizeSpeechText(rawText, options) {
  return normalizeForSpeech(rawText, options)
}

/**
 * Normalize and split page text into structured chunks with `kind` and `pauseAfterMs`.
 *
 * @param {string} rawText
 * @param {number} [maxChunkLength]
 * @param {{ ocrLang?: string }} [options]
 * @returns {Array<{ text: string, kind: 'heading' | 'paragraph' | 'sentence', pauseAfterMs: number }>}
 */
export function chunkItemsForSpeech(rawText, maxChunkLength, options) {
  return splitIntoSpeechChunkItems(rawText, maxChunkLength, options)
}

/**
 * Normalize and split page text into sentence-boundary chunks capped at ~200 characters
 * (or ~280-300 characters for Tamil) to avoid Chromium's ~15-second utterance cutoff.
 *
 * @param {string} rawText
 * @param {number} [maxChunkLength]
 * @param {{ ocrLang?: string }} [options]
 * @returns {string[]}
 */
export function chunkTextForSpeech(rawText, maxChunkLength, options) {
  return splitIntoSpeechChunks(rawText, maxChunkLength, options)
}

export const VOICE_RATE_MULTIPLIERS = {
  localTamil: 1.5,
  default: 1.0,
}

/**
 * Calibrate the UI speech rate for the resolved SpeechSynthesisVoice.
 * Local desktop Tamil voices (e.g. Microsoft Valluvar) speak slowly at 1.0,
 * so apply the localTamil baseline multiplier while leaving English and
 * Online (Natural) voices unscaled.
 *
 * @param {number} uiRate
 * @param {SpeechSynthesisVoice | null | undefined} resolvedVoice
 * @returns {number}
 */
export function getEffectiveSpeechRate(uiRate, resolvedVoice) {
  const safeUiRate = Number.isFinite(Number(uiRate)) ? Number(uiRate) : 1
  const isLocalDesktopTamil =
    resolvedVoice?.localService === true &&
    resolvedVoice?.lang?.toLowerCase().startsWith('ta') &&
    !/online|natural/i.test(resolvedVoice?.name || '')

  const multiplier = isLocalDesktopTamil
    ? VOICE_RATE_MULTIPLIERS.localTamil
    : VOICE_RATE_MULTIPLIERS.default

  const scaled = Math.min(3.0, Math.max(0.1, safeUiRate * multiplier))
  return Number(scaled.toFixed(3))
}

/**
 * Clamp Web Speech API utterance numeric options to W3C specification ranges.
 *
 * @param {{ rate?: number, pitch?: number, volume?: number }} [options]
 * @returns {{ rate: number, pitch: number, volume: number }}
 */
export function clampSpeechParams({ rate = 1, pitch = 1, volume = 1 } = {}) {
  const safeRate = Number.isFinite(Number(rate))
    ? Math.min(10, Math.max(0.1, Number(rate)))
    : 1
  const safePitch = Number.isFinite(Number(pitch))
    ? Math.min(2, Math.max(0, Number(pitch)))
    : 1
  const safeVolume = Number.isFinite(Number(volume))
    ? Math.min(1, Math.max(0, Number(volume)))
    : 1

  return {
    rate: safeRate,
    pitch: safePitch,
    volume: safeVolume,
  }
}

/**
 * Create a sequential playback controller supporting browser Web Speech API,
 * local offline Indic Tiny neural Tamil WAV synthesis, and online Gemini 3.8 TTS.
 */
export function createSpeechController() {
  let sessionId = 0
  let activeUtterance = null
  let activeAudio = null
  let activeAudioUrl = null
  let activeBackendMode = 'browser' // 'browser' | 'neural' | 'gemini'
  let activeOptions = null
  let activeCallbacks = null
  let activeChunkIsFallbackBrowser = false
  let pendingPauseTimerId = null
  let pendingResumeAction = null
  let status = 'idle'
  const prefetchedByIndex = new Map()

  function clearPendingPause() {
    if (pendingPauseTimerId !== null) {
      clearTimeout(pendingPauseTimerId)
      pendingPauseTimerId = null
    }
  }

  function scheduleNextAfterPause(chunk, nextFn, activeSession, rate) {
    clearPendingPause()
    pendingResumeAction = null
    if (activeSession !== sessionId) {
      return
    }
    const scaledPause = scalePauseMsForRate(getSpeechChunkPauseMs(chunk), rate)
    if (scaledPause <= 0) {
      if (status === 'playing') {
        nextFn()
      } else {
        pendingResumeAction = nextFn
      }
      return
    }
    if (status === 'paused') {
      pendingResumeAction = nextFn
      return
    }
    if (status !== 'playing') {
      return
    }
    pendingResumeAction = nextFn
    pendingPauseTimerId = setTimeout(() => {
      pendingPauseTimerId = null
      if (activeSession !== sessionId || status !== 'playing') {
        return
      }
      const action = pendingResumeAction
      pendingResumeAction = null
      action?.()
    }, scaledPause)
  }

  function applyGeminiPlaybackRate(audio, rate) {
    const clampedRate = clampNeuralSpeechRate(rate)
    if ('preservesPitch' in audio) {
      audio.preservesPitch = true
    }
    audio.defaultPlaybackRate = clampedRate
    audio.playbackRate = clampedRate
  }

  function revokeBlobUrl(url) {
    if (
      url &&
      typeof URL !== 'undefined' &&
      typeof URL.revokeObjectURL === 'function'
    ) {
      try {
        URL.revokeObjectURL(url)
      } catch {
        // Ignore revoke errors.
      }
    }
  }

  function cleanupNeuralResources() {
    clearPendingPause()
    pendingResumeAction = null
    for (const entry of prefetchedByIndex.values()) {
      try {
        entry.abortController?.abort()
      } catch {
        // Ignore abort errors.
      }
      if (entry.url) {
        revokeBlobUrl(entry.url)
        entry.url = null
      }
    }
    prefetchedByIndex.clear()

    if (activeAudio) {
      activeAudio.onended = null
      activeAudio.onerror = null
      activeAudio.ontimeupdate = null
      try {
        activeAudio.pause()
        activeAudio.removeAttribute('src')
        activeAudio.load()
      } catch {
        // Ignore media reset errors.
      }
      activeAudio = null
    }

    if (activeAudioUrl) {
      revokeBlobUrl(activeAudioUrl)
      activeAudioUrl = null
    }

    activeChunkIsFallbackBrowser = false
  }

  function fetchNeuralChunk(chunks, index, options, activeSession, isGemini) {
    if (prefetchedByIndex.has(index)) {
      return prefetchedByIndex.get(index)
    }

    const chunkItem = chunks[index]
    const chunkText = getSpeechChunkText(chunkItem)
    if (!isGemini && !containsTamilText(chunkText)) {
      const skippedEntry = {
        abortController: null,
        url: null,
        promise: Promise.resolve({ kind: 'non-tamil' }),
      }
      prefetchedByIndex.set(index, skippedEntry)
      return skippedEntry
    }

    const abortController = new AbortController()
    const entry = {
      abortController,
      url: null,
      promise: null,
    }

    entry.promise = (async () => {
      try {
        const requestBody = isGemini
          ? {
              text: chunkText,
              voice: options.voiceId,
              speed: 1.0,
            }
          : {
              text: chunkText,
              voice: parseLocalNeuralVoiceSpeaker(options.voiceId),
              speed: clampNeuralSpeechRate(options.rate),
            }

        const response = await fetch('/api/tts/speak', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody),
          signal: abortController.signal,
        })

        if (abortController.signal.aborted || activeSession !== sessionId) {
          return { kind: 'aborted' }
        }

        if (response.status === 204) {
          return { kind: 'empty' }
        }

        if (!response.ok) {
          let detail =
            isGemini && response.status === 429
              ? GEMINI_RATE_LIMIT_FALLBACK_MESSAGE
              : isGemini
                ? `Gemini TTS failed (HTTP ${response.status}).`
                : `Local neural TTS failed (HTTP ${response.status}).`
          try {
            const rawErrorText = await response.text()
            if (rawErrorText) {
              try {
                const errJson = JSON.parse(rawErrorText)
                if (typeof errJson?.detail === 'string' && errJson.detail.trim()) {
                  detail = errJson.detail.trim()
                } else if (
                  Array.isArray(errJson?.detail) &&
                  errJson.detail.length > 0
                ) {
                  detail = errJson.detail
                    .map((item) => item?.msg || JSON.stringify(item))
                    .join('; ')
                } else if (
                  typeof errJson?.error === 'string' &&
                  errJson.error.trim()
                ) {
                  detail = errJson.error.trim()
                }
              } catch {
                detail = `${detail} (${rawErrorText.slice(0, 140)})`
              }
            }
          } catch {
            // Keep default HTTP status message.
          }
          console.error('[TTS] /api/tts/speak error:', {
            status: response.status,
            voice: requestBody.voice,
            detail,
          })
          return { kind: 'error', message: detail }
        }

        const contentType = (
          response.headers?.get?.('content-type') || ''
        ).toLowerCase()
        if (
          contentType &&
          !contentType.includes('audio') &&
          !contentType.includes('octet-stream')
        ) {
          const detail = isGemini
            ? `Gemini TTS returned unexpected content type (${contentType}).`
            : `Local neural TTS returned unexpected content type (${contentType}).`
          console.error('[TTS] /api/tts/speak unexpected content type:', {
            voice: requestBody.voice,
            contentType,
          })
          return { kind: 'error', message: detail }
        }

        const wavBlob = await response.blob()
        if (abortController.signal.aborted || activeSession !== sessionId) {
          return { kind: 'aborted' }
        }
        if (!wavBlob || wavBlob.size === 0) {
          return { kind: 'empty' }
        }

        const objectUrl = URL.createObjectURL(wavBlob)
        if (abortController.signal.aborted || activeSession !== sessionId) {
          revokeBlobUrl(objectUrl)
          return { kind: 'aborted' }
        }
        entry.url = objectUrl
        return { kind: 'audio', url: objectUrl }
      } catch (error) {
        if (
          error?.name === 'AbortError' ||
          abortController.signal.aborted ||
          activeSession !== sessionId
        ) {
          return { kind: 'aborted' }
        }
        const message =
          error?.message ||
          (isGemini
            ? 'Unable to reach Gemini TTS backend endpoint.'
            : 'Unable to reach local Tamil neural TTS server.')
        console.error('[TTS] /api/tts/speak request failed:', {
          voice: isGemini
            ? options.voiceId
            : parseLocalNeuralVoiceSpeaker(options.voiceId),
          error,
        })
        return {
          kind: 'error',
          message,
        }
      }
    })()

    prefetchedByIndex.set(index, entry)
    return entry
  }

  function speakFallbackBrowserChunk(
    chunkText,
    options,
    activeSession,
    onDone,
  ) {
    if (!isSpeechSupported() || !chunkText.trim()) {
      onDone()
      return
    }
    activeChunkIsFallbackBrowser = true
    const { rate, pitch, volume } = clampSpeechParams(options)
    const utterance = new window.SpeechSynthesisUtterance(chunkText)
    const fallbackVoice = options.fallbackBrowserVoice || null
    utterance.rate = getEffectiveSpeechRate(rate, fallbackVoice)
    utterance.pitch = pitch
    utterance.volume = volume
    if (fallbackVoice) {
      utterance.voice = fallbackVoice
      if (fallbackVoice.lang) {
        utterance.lang = fallbackVoice.lang
      }
    }
    activeUtterance = utterance

    utterance.onend = () => {
      if (activeSession !== sessionId) {
        return
      }
      if (activeUtterance === utterance) {
        activeUtterance = null
      }
      activeChunkIsFallbackBrowser = false
      onDone()
    }

    utterance.onerror = (event) => {
      if (activeSession !== sessionId) {
        return
      }
      if (event?.error === 'canceled' || event?.error === 'interrupted') {
        return
      }
      if (activeUtterance === utterance) {
        activeUtterance = null
      }
      activeChunkIsFallbackBrowser = false
      onDone()
    }

    window.speechSynthesis.speak(utterance)
  }

  function playNeuralChunkAt(
    chunks,
    index,
    options,
    callbacks,
    activeSession,
    isGemini,
  ) {
    if (activeSession !== sessionId) {
      return
    }
    if (index >= chunks.length) {
      cleanupNeuralResources()
      activeOptions = null
      activeCallbacks = null
      status = 'idle'
      callbacks.onEnd?.()
      return
    }

    const chunkItem = chunks[index]
    const chunkText = getSpeechChunkText(chunkItem)
    const advanceAfterChunk = (nextIsGemini = isGemini) => {
      const nextFn = () =>
        playNeuralChunkAt(
          chunks,
          index + 1,
          options,
          callbacks,
          activeSession,
          nextIsGemini,
        )
      if (index + 1 >= chunks.length) {
        nextFn()
        return
      }
      if (nextIsGemini) {
        fetchNeuralChunk(chunks, index + 1, options, activeSession, true)
      }
      scheduleNextAfterPause(
        chunkItem,
        nextFn,
        activeSession,
        activeOptions?.rate ?? options.rate,
      )
    }
    callbacks.onChunkChange?.(index, chunks.length)

    // For offline indic-tiny, prefetch chunk index + 1 right away.
    // For Gemini 3.8, defer prefetch until near the end of playback (or during pause) to avoid burst 429s.
    const prefetchNext = () => {
      if (
        !isGemini &&
        index + 1 < chunks.length &&
        containsTamilText(getSpeechChunkText(chunks[index + 1]))
      ) {
        fetchNeuralChunk(chunks, index + 1, options, activeSession, false)
      }
    }

    if (!isGemini && !containsTamilText(chunkText)) {
      prefetchNext()
      speakFallbackBrowserChunk(chunkText, options, activeSession, () => {
        advanceAfterChunk(false)
      })
      return
    }

    const entry = fetchNeuralChunk(
      chunks,
      index,
      options,
      activeSession,
      isGemini,
    )
    prefetchNext()

    entry.promise.then((result) => {
      if (activeSession !== sessionId || result.kind === 'aborted') {
        if (entry.url) {
          revokeBlobUrl(entry.url)
          entry.url = null
        }
        prefetchedByIndex.delete(index)
        return
      }

      prefetchedByIndex.delete(index)

      if (result.kind === 'empty') {
        if (!isGemini && /[A-Za-z0-9]/.test(chunkText)) {
          speakFallbackBrowserChunk(chunkText, options, activeSession, () => {
            advanceAfterChunk(false)
          })
        } else {
          playNeuralChunkAt(
            chunks,
            index + 1,
            options,
            callbacks,
            activeSession,
            isGemini,
          )
        }
        return
      }

      if (result.kind === 'error') {
        cleanupNeuralResources()
        activeOptions = null
        activeCallbacks = null
        status = 'idle'
        callbacks.onError?.(result.message)
        return
      }

      const audioUrl = result.url
      entry.url = null
      const audio = new window.Audio(audioUrl)
      activeAudio = audio
      activeAudioUrl = audioUrl
      activeChunkIsFallbackBrowser = false

      if (isGemini) {
        applyGeminiPlaybackRate(audio, activeOptions?.rate ?? options.rate)
      }

      let triggeredGeminiPrefetch = false
      const releaseCurrentAudio = () => {
        audio.onended = null
        audio.onerror = null
        audio.ontimeupdate = null
        if (activeAudio === audio) {
          activeAudio = null
        }
        if (activeAudioUrl === audioUrl) {
          activeAudioUrl = null
        }
        revokeBlobUrl(audioUrl)
      }

      if (isGemini && index + 1 < chunks.length) {
        audio.ontimeupdate = () => {
          if (
            triggeredGeminiPrefetch ||
            activeSession !== sessionId ||
            status !== 'playing'
          ) {
            return
          }
          const remaining =
            Number.isFinite(audio.duration) && audio.duration > 0
              ? audio.duration - audio.currentTime
              : Infinity
          if (remaining <= GEMINI_PREFETCH_LEAD_SECONDS) {
            triggeredGeminiPrefetch = true
            fetchNeuralChunk(chunks, index + 1, options, activeSession, true)
          }
        }
      }

      audio.onended = () => {
        releaseCurrentAudio()
        if (activeSession !== sessionId) {
          return
        }
        advanceAfterChunk(isGemini)
      }

      audio.onerror = () => {
        const mediaError = audio.error
        console.error('[TTS] Audio element playback error:', {
          voice: options.voiceId,
          code: mediaError?.code,
          message: mediaError?.message,
        })
        releaseCurrentAudio()
        if (activeSession !== sessionId) {
          return
        }
        cleanupNeuralResources()
        activeOptions = null
        activeCallbacks = null
        status = 'idle'
        callbacks.onError?.(
          isGemini
            ? `Gemini TTS audio playback failed${mediaError?.message ? `: ${mediaError.message}` : '.'}`
            : `Local neural audio playback failed${mediaError?.message ? `: ${mediaError.message}` : '.'}`,
        )
      }

      if (status === 'playing') {
        const playResult = audio.play()
        if (playResult && typeof playResult.catch === 'function') {
          playResult.catch((error) => {
            if (activeSession !== sessionId || error?.name === 'AbortError') {
              return
            }
            console.error('[TTS] audio.play() rejected:', {
              voice: options.voiceId,
              error,
            })
            releaseCurrentAudio()
            cleanupNeuralResources()
            activeOptions = null
            activeCallbacks = null
            status = 'idle'
            callbacks.onError?.(
              error?.message ||
                (isGemini
                  ? 'Unable to start Gemini TTS audio playback.'
                  : 'Unable to start local neural audio playback.'),
            )
          })
        }
      }
    })
  }

  function speakChunkAt(chunks, index, options, callbacks, activeSession) {
    if (activeSession !== sessionId) {
      return
    }
    if (index >= chunks.length) {
      activeUtterance = null
      status = 'idle'
      callbacks.onEnd?.()
      return
    }

    const chunkItem = chunks[index]
    const chunkText = getSpeechChunkText(chunkItem)
    const chunkIsTamil = containsTamilText(chunkText)
    const { rate, pitch, volume } = clampSpeechParams(options)
    const utterance = new window.SpeechSynthesisUtterance(chunkText)
    utterance.rate = getEffectiveSpeechRate(rate, options.voice)
    utterance.pitch = pitch
    utterance.volume = volume

    if (options.voice) {
      utterance.voice = options.voice
      utterance.lang =
        options.voice.lang || options.lang || (chunkIsTamil ? 'ta-IN' : '')
    } else if (options.lang) {
      utterance.lang = options.lang
    } else if (chunkIsTamil) {
      utterance.lang = 'ta-IN'
    }

    activeUtterance = utterance
    callbacks.onChunkChange?.(index, chunks.length)

    utterance.onend = () => {
      if (activeSession !== sessionId) {
        return
      }
      if (activeUtterance === utterance) {
        activeUtterance = null
      }
      const nextFn = () =>
        speakChunkAt(chunks, index + 1, options, callbacks, activeSession)
      if (index + 1 >= chunks.length) {
        nextFn()
        return
      }
      scheduleNextAfterPause(
        chunkItem,
        nextFn,
        activeSession,
        activeOptions?.rate ?? options.rate,
      )
    }

    utterance.onerror = (event) => {
      if (activeSession !== sessionId) {
        return
      }
      if (event?.error === 'canceled' || event?.error === 'interrupted') {
        return
      }
      if (activeUtterance === utterance) {
        activeUtterance = null
      }
      status = 'idle'
      callbacks.onError?.(
        event?.error
          ? `Speech playback failed (${event.error}).`
          : 'Speech playback failed.',
      )
    }

    window.speechSynthesis.speak(utterance)
  }

  return {
    getStatus() {
      return status
    },

    start(chunks, options = {}, callbacks = {}) {
      const useGemini = isGeminiTtsVoiceId(options.voiceId)
      const useLocalNeural = isLocalNeuralVoiceId(options.voiceId)
      const useBackend = useGemini || useLocalNeural
      if (!useBackend && !isSpeechSupported()) {
        callbacks.onError?.(
          'Read Aloud is not supported in this browser.',
        )
        return false
      }

      sessionId += 1
      const currentSession = sessionId
      activeUtterance = null
      cleanupNeuralResources()
      if (isSpeechSupported()) {
        window.speechSynthesis.cancel()
      }

      if (!Array.isArray(chunks) || chunks.length === 0) {
        activeOptions = null
        activeCallbacks = null
        status = 'idle'
        callbacks.onEnd?.()
        return true
      }

      const startIndex = Math.min(
        Math.max(0, Math.trunc(options.startIndex || 0)),
        chunks.length - 1,
      )
      activeOptions = { ...options }
      activeCallbacks = callbacks
      status = 'playing'

      if (useBackend) {
        activeBackendMode = useGemini ? 'gemini' : 'neural'
        playNeuralChunkAt(
          chunks,
          startIndex,
          activeOptions,
          callbacks,
          currentSession,
          useGemini,
        )
      } else {
        activeBackendMode = 'browser'
        speakChunkAt(chunks, startIndex, activeOptions, callbacks, currentSession)
      }
      return true
    },

    setLiveRate(nextRate) {
      if (activeBackendMode !== 'gemini' || status === 'idle') {
        return false
      }
      const clampedRate = clampNeuralSpeechRate(nextRate)
      if (activeOptions) {
        activeOptions.rate = clampedRate
      }
      if (activeAudio) {
        applyGeminiPlaybackRate(activeAudio, clampedRate)
      }
      return true
    },

    pause() {
      if (status !== 'playing') {
        return
      }
      status = 'paused'
      clearPendingPause()
      if (
        (activeBackendMode === 'neural' || activeBackendMode === 'gemini') &&
        !activeChunkIsFallbackBrowser
      ) {
        activeAudio?.pause()
        return
      }
      if (isSpeechSupported()) {
        window.speechSynthesis.pause()
      }
    },

    resume() {
      if (status !== 'paused') {
        return
      }
      status = 'playing'
      if (pendingResumeAction) {
        const action = pendingResumeAction
        pendingResumeAction = null
        action()
        return
      }
      if (
        (activeBackendMode === 'neural' || activeBackendMode === 'gemini') &&
        !activeChunkIsFallbackBrowser
      ) {
        const resumeSession = sessionId
        const isGemini = activeBackendMode === 'gemini'
        const playResult = activeAudio?.play()
        if (playResult && typeof playResult.catch === 'function') {
          playResult.catch((error) => {
            if (resumeSession !== sessionId || error?.name === 'AbortError') {
              return
            }
            console.error('[TTS] audio.play() rejected on resume:', error)
            const onError = activeCallbacks?.onError
            cleanupNeuralResources()
            activeOptions = null
            activeCallbacks = null
            status = 'idle'
            onError?.(
              error?.message ||
                (isGemini
                  ? 'Unable to resume Gemini TTS audio playback.'
                  : 'Unable to resume local neural audio playback.'),
            )
          })
        }
        return
      }
      if (isSpeechSupported()) {
        window.speechSynthesis.resume()
      }
    },

    stop() {
      sessionId += 1
      clearPendingPause()
      pendingResumeAction = null
      activeUtterance = null
      activeOptions = null
      activeCallbacks = null
      status = 'idle'
      activeBackendMode = 'browser'
      cleanupNeuralResources()
      if (isSpeechSupported()) {
        window.speechSynthesis.cancel()
      }
    },
  }
}
