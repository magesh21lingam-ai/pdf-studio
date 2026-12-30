import { normalizeForSpeech, splitIntoSpeechChunks } from './speechText.js'

const TAMIL_UNICODE_REGEX = /[\u0B80-\u0BFF]/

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
 * Create a sequential Web Speech playback controller with safe cancellation.
 */
export function createSpeechController() {
  let sessionId = 0
  let activeUtterance = null
  let status = 'idle'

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

    const chunkText = chunks[index]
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
      speakChunkAt(chunks, index + 1, options, callbacks, activeSession)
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
      if (!isSpeechSupported()) {
        callbacks.onError?.(
          'Read Aloud is not supported in this browser.',
        )
        return false
      }

      sessionId += 1
      const currentSession = sessionId
      activeUtterance = null
      window.speechSynthesis.cancel()

      if (!Array.isArray(chunks) || chunks.length === 0) {
        status = 'idle'
        callbacks.onEnd?.()
        return true
      }

      const startIndex = Math.min(
        Math.max(0, Math.trunc(options.startIndex || 0)),
        chunks.length - 1,
      )
      status = 'playing'
      speakChunkAt(chunks, startIndex, options, callbacks, currentSession)
      return true
    },

    pause() {
      if (!isSpeechSupported() || status !== 'playing') {
        return
      }
      window.speechSynthesis.pause()
      status = 'paused'
    },

    resume() {
      if (!isSpeechSupported() || status !== 'paused') {
        return
      }
      window.speechSynthesis.resume()
      status = 'playing'
    },

    stop() {
      sessionId += 1
      activeUtterance = null
      status = 'idle'
      if (isSpeechSupported()) {
        window.speechSynthesis.cancel()
      }
    },
  }
}
