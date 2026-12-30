import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import PdfCanvasView from './components/PdfCanvasView'
import ThumbnailSidebar from './components/ThumbnailSidebar'
import Toolbar from './components/Toolbar'
import {
  clearOcrCache,
  getCachedOcrText,
  ocrPdfPage,
  terminateOcrWorker,
} from './lib/pdfOcr'
import {
  chunkTextForSpeech,
  createSpeechController,
  getAvailableVoices,
  isSpeechSupported,
  resolveVoiceForText,
  subscribeToVoicesChanged,
} from './lib/pdfSpeech'
import {
  destroyPdfDocument,
  extractDocumentText,
  extractPageText,
  getNextSpreadPage,
  getPrevSpreadPage,
  getVisibleSpread,
  loadPdfDocument,
} from './lib/pdfViewer'
import { detectGarbledText, joinCrossPageHyphen } from './lib/speechText'

const MIN_SCALE = 0.2
const MAX_SCALE = 4.0
const SCALE_STEP = 0.25
const SPEECH_RATE_STORAGE_KEY = 'pdf-studio.speechRateV2'
const LEGACY_SPEECH_RATE_STORAGE_KEY = 'pdf-studio.speechRate'
const OCR_LANG_STORAGE_KEY = 'pdf-studio.ocrLang'
const OCR_MODE_STORAGE_KEY = 'pdf-studio.ocrMode'
const VALID_SPEECH_RATES = new Set([0.75, 0.9, 1, 1.15, 1.25, 1.35, 1.5, 1.75, 2])
const VALID_OCR_LANGS = new Set(['tam', 'tam+eng', 'eng'])
const VALID_OCR_MODES = new Set(['auto', 'always', 'text-only'])
const EMPTY_OCR_NOTICE =
  'No readable text found on this page (even after OCR).'
const TEXT_ONLY_EMPTY_NOTICE =
  'No readable text on this page (OCR disabled in Text only mode).'
const MISSING_TAMIL_VOICE_NOTICE = 'No Tamil voice installed in Windows/browser.'

function readStoredSpeechRate() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return 1
    }
    const raw = window.localStorage.getItem(SPEECH_RATE_STORAGE_KEY)
    if (!raw) {
      // Clear legacy pre-calibration speed key once so a saved 1.5x does not stack with localTamil 1.5x.
      window.localStorage.removeItem(LEGACY_SPEECH_RATE_STORAGE_KEY)
      return 1
    }
    const parsed = Number.parseFloat(raw)
    return VALID_SPEECH_RATES.has(parsed) ? parsed : 1
  } catch {
    return 1
  }
}

function readStoredOcrLang() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return 'tam+eng'
    }
    const raw = window.localStorage.getItem(OCR_LANG_STORAGE_KEY)
    return raw && VALID_OCR_LANGS.has(raw) ? raw : 'tam+eng'
  } catch {
    return 'tam+eng'
  }
}

function readStoredOcrMode() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return 'auto'
    }
    const raw = window.localStorage.getItem(OCR_MODE_STORAGE_KEY)
    return raw && VALID_OCR_MODES.has(raw) ? raw : 'auto'
  } catch {
    return 'auto'
  }
}

function clampScale(value) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number(value.toFixed(2))))
}

function isEditableTarget(target) {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  return (
    target.isContentEditable ||
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT'
  )
}

function findMatches(pagesText, rawQuery) {
  const query = rawQuery.trim().toLowerCase()
  if (!query || pagesText.length === 0) {
    return { matches: [], pageMatchCounts: {} }
  }

  const matches = []
  const pageMatchCounts = {}

  for (let index = 0; index < pagesText.length; index += 1) {
    const pageNumber = index + 1
    const haystack = pagesText[index].toLowerCase()
    let position = 0
    let pageCount = 0

    while (true) {
      const foundAt = haystack.indexOf(query, position)
      if (foundAt === -1) {
        break
      }
      matches.push({ pageNumber, offset: foundAt })
      pageCount += 1
      position = foundAt + query.length
    }

    if (pageCount > 0) {
      pageMatchCounts[pageNumber] = pageCount
    }
  }

  return { matches, pageMatchCounts }
}

function App() {
  const rootContainerRef = useRef(null)
  const fileInputRef = useRef(null)
  const pdfDocumentRef = useRef(null)
  const loadRequestIdRef = useRef(0)
  const isFullscreenRef = useRef(false)
  const priorSidebarOpenRef = useRef(true)

  const speechControllerRef = useRef(null)
  const pageTextCacheRef = useRef(new Map())
  const speechSessionRef = useRef(0)
  const ocrAbortControllerRef = useRef(null)
  const prefetchAbortControllerRef = useRef(null)
  const activeSpeechChunksRef = useRef([])
  const activeSpeechPageRef = useRef(1)
  const activeSpeechChunkIndexRef = useRef(0)
  const copyTimerRef = useRef(null)

  const [theme, setTheme] = useState('light')
  const [healthStatus, setHealthStatus] = useState('checking')
  const [fileName, setFileName] = useState('')
  const [fileFingerprint, setFileFingerprint] = useState('')
  const [pdfBytes, setPdfBytes] = useState(null)
  const [pdfDocument, setPdfDocument] = useState(null)
  const [numPages, setNumPages] = useState(0)
  const [currentPage, setCurrentPage] = useState(1)
  const [viewMode, setViewMode] = useState('single')
  const [showCoverPage, setShowCoverPage] = useState(true)
  const [fitMode, setFitMode] = useState('fit-page')
  const [scale, setScale] = useState(1)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [fullscreenSession, setFullscreenSession] = useState(0)
  const [searchQuery, setSearchQuery] = useState('')
  const [pagesText, setPagesText] = useState([])
  const [hasExtractedText, setHasExtractedText] = useState(false)
  const [textExtractError, setTextExtractError] = useState(false)
  const [activeMatchIndex, setActiveMatchIndex] = useState(0)
  const [isLoadingDocument, setIsLoadingDocument] = useState(false)
  const [loadError, setLoadError] = useState('')

  const speechSupported = isSpeechSupported()
  const [speechVoices, setSpeechVoices] = useState(() => getAvailableVoices())
  const [speechPanelOpen, setSpeechPanelOpen] = useState(false)
  const [speechStatus, setSpeechStatus] = useState('idle')
  const [selectedVoiceUri, setSelectedVoiceUri] = useState('')
  const [speechRate, setSpeechRate] = useState(() => readStoredSpeechRate())
  const [ocrLang, setOcrLang] = useState(() => readStoredOcrLang())
  const [ocrMode, setOcrMode] = useState(() => readStoredOcrMode())
  const [autoTurnPage, setAutoTurnPage] = useState(true)
  const [speechPage, setSpeechPage] = useState(1)
  const [speechChunkIndex, setSpeechChunkIndex] = useState(0)
  const [speechChunkTotal, setSpeechChunkTotal] = useState(0)
  const [speechNotice, setSpeechNotice] = useState('')
  const [isOcrRunning, setIsOcrRunning] = useState(false)
  const [ocrProgress, setOcrProgress] = useState({
    page: 1,
    progress: 0,
    reason: null,
  })
  const [copiedSuccess, setCopiedSuccess] = useState(false)
  const [speechPreviewOpen, setSpeechPreviewOpen] = useState(false)
  const [speechPreviewChunks, setSpeechPreviewChunks] = useState([])

  const spread = useMemo(
    () => getVisibleSpread(currentPage, numPages, viewMode, showCoverPage),
    [currentPage, numPages, viewMode, showCoverPage],
  )

  const getSpeechController = useCallback(() => {
    if (!speechControllerRef.current) {
      speechControllerRef.current = createSpeechController()
    }
    return speechControllerRef.current
  }, [])

  const abortActiveOcr = useCallback(() => {
    if (ocrAbortControllerRef.current) {
      ocrAbortControllerRef.current.abort()
      ocrAbortControllerRef.current = null
    }
    if (prefetchAbortControllerRef.current) {
      prefetchAbortControllerRef.current.abort()
      prefetchAbortControllerRef.current = null
    }
    setIsOcrRunning(false)
  }, [])

  const stopSpeech = useCallback(
    ({ clearNotice = false } = {}) => {
      speechSessionRef.current += 1
      abortActiveOcr()
      activeSpeechChunksRef.current = []
      activeSpeechChunkIndexRef.current = 0
      speechControllerRef.current?.stop()
      setSpeechStatus('idle')
      setSpeechChunkIndex(0)
      setSpeechChunkTotal(0)
      if (clearNotice) {
        setSpeechNotice('')
      }
    },
    [abortActiveOcr],
  )

  // Preserve backend /api/health status indicator in the toolbar.
  useEffect(() => {
    const controller = new AbortController()

    fetch('/api/health', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          setHealthStatus('offline')
          return
        }
        const data = await response.json()
        setHealthStatus(data?.status === 'ok' ? 'online' : 'offline')
      })
      .catch((error) => {
        if (error?.name !== 'AbortError') {
          setHealthStatus('offline')
        }
      })

    return () => controller.abort()
  }, [])

  // Load browser speech synthesis voices and subscribe to async voice updates.
  useEffect(() => {
    if (!speechSupported) {
      return undefined
    }
    return subscribeToVoicesChanged((voices) => {
      setSpeechVoices(voices)
    })
  }, [speechSupported])

  // Release active pdf.js document, OCR worker, timers, and speech on unmount.
  useEffect(() => {
    return () => {
      speechControllerRef.current?.stop()
      ocrAbortControllerRef.current?.abort()
      prefetchAbortControllerRef.current?.abort()
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      terminateOcrWorker()
      if (pdfDocumentRef.current) {
        destroyPdfDocument(pdfDocumentRef.current)
        pdfDocumentRef.current = null
      }
    }
  }, [])

  // Sync reader mode state when browser native fullscreen exits (e.g., Esc).
  useEffect(() => {
    function handleFullscreenChange() {
      if (!document.fullscreenElement && isFullscreenRef.current) {
        isFullscreenRef.current = false
        setIsFullscreen(false)
        setSidebarOpen(priorSidebarOpenRef.current)
      }
    }

    document.addEventListener('fullscreenchange', handleFullscreenChange)
    return () =>
      document.removeEventListener('fullscreenchange', handleFullscreenChange)
  }, [])

  // Pre-extract text for only the 1-2 visible pages in the current spread.
  useEffect(() => {
    if (!pdfDocument || spread.length === 0) {
      return undefined
    }

    let cancelled = false

    for (const pageNum of spread) {
      if (pageTextCacheRef.current.has(pageNum)) {
        continue
      }
      extractPageText(pdfDocument, pageNum)
        .then((text) => {
          if (!cancelled) {
            pageTextCacheRef.current.set(pageNum, text)
          }
        })
        .catch((error) => {
          if (!cancelled) {
            console.error(`Failed to extract text for page ${pageNum}:`, error)
          }
        })
    }

    return () => {
      cancelled = true
    }
  }, [pdfDocument, spread])

  // Lazily extract searchable page text across the full PDF only when the user enters a search query.
  useEffect(() => {
    if (
      !pdfDocument ||
      searchQuery.trim().length === 0 ||
      hasExtractedText ||
      textExtractError
    ) {
      return undefined
    }

    const controller = new AbortController()

    extractDocumentText(pdfDocument, controller.signal)
      .then((extracted) => {
        if (!controller.signal.aborted) {
          for (let index = 0; index < extracted.length; index += 1) {
            pageTextCacheRef.current.set(index + 1, extracted[index])
          }
          setPagesText(extracted)
          setHasExtractedText(true)
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          console.error('Text extraction failed:', error)
          setTextExtractError(true)
        }
      })

    return () => controller.abort()
  }, [pdfDocument, searchQuery, hasExtractedText, textExtractError])

  const getOrExtractPageText = useCallback(async (doc, pageNumber) => {
    if (pageTextCacheRef.current.has(pageNumber)) {
      return pageTextCacheRef.current.get(pageNumber)
    }
    const text = await extractPageText(doc, pageNumber)
    pageTextCacheRef.current.set(pageNumber, text)
    return text
  }, [])

  const resolvePageReadableText = useCallback(
    async (
      doc,
      pageNumber,
      {
        ocrLang: activeOcrLang,
        ocrMode: activeOcrMode,
        fingerprint: activeFingerprint,
        allowInteractiveOcr = true,
        onCheckActive = () => true,
      },
    ) => {
      const nativeText = await getOrExtractPageText(doc, pageNumber)
      if (!onCheckActive()) {
        return { text: '', usedOcr: false }
      }

      if (activeOcrMode === 'text-only') {
        return { text: nativeText, usedOcr: false }
      }

      const garbleCheck = detectGarbledText(nativeText)
      const hasUsableNative =
        !garbleCheck.isGarbled &&
        chunkTextForSpeech(nativeText, undefined, { ocrLang: activeOcrLang })
          .length > 0

      const shouldRunOcr = activeOcrMode === 'always' || !hasUsableNative
      if (!shouldRunOcr) {
        return { text: nativeText, usedOcr: false }
      }

      const cachedOcr = getCachedOcrText(
        activeFingerprint,
        activeOcrLang,
        pageNumber,
      )
      if (cachedOcr !== undefined) {
        return { text: cachedOcr, usedOcr: true }
      }

      if (!allowInteractiveOcr) {
        return { text: '', usedOcr: false }
      }

      if (ocrAbortControllerRef.current) {
        ocrAbortControllerRef.current.abort()
      }
      const ocrController = new AbortController()
      ocrAbortControllerRef.current = ocrController

      const progressReason = garbleCheck.isGarbled ? 'broken-font' : 'scan'
      setIsOcrRunning(true)
      setOcrProgress({ page: pageNumber, progress: 0, reason: progressReason })
      setSpeechNotice('')

      try {
        const ocrText = await ocrPdfPage(doc, pageNumber, {
          lang: activeOcrLang,
          fileFingerprint: activeFingerprint,
          isDigitalPage: garbleCheck.isGarbled,
          signal: ocrController.signal,
          onProgress: ({ progress }) => {
            if (onCheckActive() && !ocrController.signal.aborted) {
              setOcrProgress({
                page: pageNumber,
                progress,
                reason: progressReason,
              })
            }
          },
        })
        return { text: ocrText, usedOcr: true }
      } finally {
        setIsOcrRunning(false)
      }
    },
    [getOrExtractPageText],
  )

  const scheduleSingleNextPageOcrPrefetch = useCallback(
    async ({ doc, nextPage, lang, mode, fingerprint, session }) => {
      if (!doc || !nextPage || nextPage > doc.numPages || mode === 'text-only') {
        return
      }
      if (speechSessionRef.current !== session) {
        return
      }

      if (prefetchAbortControllerRef.current) {
        prefetchAbortControllerRef.current.abort()
      }
      const controller = new AbortController()
      prefetchAbortControllerRef.current = controller

      try {
        const nativeText = await getOrExtractPageText(doc, nextPage)
        if (controller.signal.aborted || speechSessionRef.current !== session) {
          return
        }
        const garbleCheck = detectGarbledText(nativeText)
        const hasUsableNative =
          !garbleCheck.isGarbled &&
          chunkTextForSpeech(nativeText, undefined, { ocrLang: lang }).length >
            0
        if (mode !== 'always' && hasUsableNative) {
          return
        }
        if (getCachedOcrText(fingerprint, lang, nextPage) !== undefined) {
          return
        }
        await ocrPdfPage(doc, nextPage, {
          lang,
          fileFingerprint: fingerprint,
          isDigitalPage: garbleCheck.isGarbled,
          signal: controller.signal,
        })
      } catch (error) {
        if (error?.name !== 'AbortError') {
          console.error(`OCR prefetch failed on page ${nextPage}:`, error)
        }
      }
    },
    [getOrExtractPageText],
  )

  const speakSpreadQueue = useCallback(
    (
      pageQueue,
      {
        rateOverride = speechRate,
        voiceUriOverride = selectedVoiceUri,
        ocrLangOverride = ocrLang,
        ocrModeOverride = ocrMode,
        autoTurnOverride = autoTurnPage,
        viewModeOverride = viewMode,
        showCoverOverride = showCoverPage,
        fingerprintOverride = fileFingerprint,
        startChunkIndex = 0,
      } = {},
    ) => {
      const activeDoc = pdfDocumentRef.current
      if (!activeDoc || !speechSupported) {
        return
      }

      const session = speechSessionRef.current + 1
      speechSessionRef.current = session
      const speechPageOverrides = new Map()

      const resolveReadableText = async (
        targetPage,
        { allowInteractiveOcr = true } = {},
      ) => {
        if (speechPageOverrides.has(targetPage)) {
          return speechPageOverrides.get(targetPage)
        }

        const resolved = await resolvePageReadableText(activeDoc, targetPage, {
          ocrLang: ocrLangOverride,
          ocrMode: ocrModeOverride,
          fingerprint: fingerprintOverride,
          allowInteractiveOcr,
          onCheckActive: () => speechSessionRef.current === session,
        })
        return resolved.text
      }

      const runQueue = async (remainingPages, chunkOffset) => {
        if (speechSessionRef.current !== session || remainingPages.length === 0) {
          return
        }

        const [targetPage, ...restPages] = remainingPages
        let rawText = ''
        try {
          rawText = await resolveReadableText(targetPage, {
            allowInteractiveOcr: true,
          })
        } catch (error) {
          if (
            error?.name === 'AbortError' ||
            speechSessionRef.current !== session
          ) {
            return
          }
          console.error(
            `Read aloud text preparation failed on page ${targetPage}:`,
            error,
          )
          setSpeechStatus('idle')
          setSpeechNotice(
            error?.message || `Failed to read page ${targetPage}.`,
          )
          return
        }

        if (speechSessionRef.current !== session) {
          return
        }

        // Check for a trailing hyphen split across targetPage -> next sequential page.
        const nextSequentialPage =
          restPages.length > 0
            ? restPages[0]
            : autoTurnOverride && targetPage < activeDoc.numPages
              ? targetPage + 1
              : null

        if (
          nextSequentialPage !== null &&
          /[-‐‑\u00AD](?:\s*(?:\r?\n)[ \t]*\d{1,4}[ \t]*)?$/.test(
            rawText.trimEnd(),
          )
        ) {
          try {
            const nextRawText = await resolveReadableText(nextSequentialPage, {
              allowInteractiveOcr: restPages.length > 0,
            })
            if (speechSessionRef.current !== session) {
              return
            }
            if (nextRawText) {
              const joined = joinCrossPageHyphen(rawText, nextRawText)
              if (joined.merged) {
                rawText = joined.prevText
                speechPageOverrides.set(nextSequentialPage, joined.nextText)
              }
            }
          } catch (error) {
            if (error?.name !== 'AbortError') {
              console.error(
                `Cross-page hyphen merge skipped for page ${nextSequentialPage}:`,
                error,
              )
            }
          }
        }

        if (speechSessionRef.current !== session) {
          return
        }

        const speechOptions = { ocrLang: ocrLangOverride }
        const chunks = chunkTextForSpeech(rawText, undefined, speechOptions)

        if (chunks.length === 0) {
          if (restPages.length > 0) {
            runQueue(restPages, 0)
            return
          }
          setSpeechStatus('idle')
          setSpeechChunkIndex(0)
          setSpeechChunkTotal(0)
          setSpeechNotice(
            ocrModeOverride === 'text-only'
              ? TEXT_ONLY_EMPTY_NOTICE
              : EMPTY_OCR_NOTICE,
          )
          return
        }

        const { voice, isTamil, missingTamilVoice } = resolveVoiceForText(
          speechVoices,
          rawText,
          voiceUriOverride,
        )

        if (missingTamilVoice) {
          setSpeechStatus('idle')
          setSpeechChunkIndex(0)
          setSpeechChunkTotal(0)
          setSpeechNotice(MISSING_TAMIL_VOICE_NOTICE)
          return
        }

        // For local desktop Tamil voices, allow wider chunks so full clauses read smoothly.
        const finalChunks =
          isTamil && voice?.localService
            ? chunkTextForSpeech(rawText, 300, speechOptions)
            : chunks

        activeSpeechChunksRef.current = finalChunks
        activeSpeechPageRef.current = targetPage
        activeSpeechChunkIndexRef.current = chunkOffset

        setSpeechPreviewChunks(finalChunks)
        setSpeechNotice('')
        setSpeechPage(targetPage)
        setSpeechChunkTotal(finalChunks.length)
        setSpeechChunkIndex(chunkOffset)
        setSpeechStatus('playing')

        getSpeechController().start(
          finalChunks,
          {
            rate: rateOverride,
            voice,
            lang: isTamil ? voice?.lang || 'ta-IN' : voice?.lang,
            startIndex: chunkOffset,
          },
          {
            onChunkChange: (idx, total) => {
              if (speechSessionRef.current !== session) {
                return
              }
              activeSpeechChunkIndexRef.current = idx
              setSpeechChunkIndex(idx)
              setSpeechChunkTotal(total)
            },
            onEnd: () => {
              if (speechSessionRef.current !== session) {
                return
              }
              if (restPages.length > 0) {
                runQueue(restPages, 0)
                return
              }

              const currentSpread = getVisibleSpread(
                targetPage,
                activeDoc.numPages,
                viewModeOverride,
                showCoverOverride,
              )
              const lastInSpread =
                currentSpread[currentSpread.length - 1] ?? targetPage

              if (autoTurnOverride && lastInSpread < activeDoc.numPages) {
                const nextStartPage = getNextSpreadPage(
                  currentSpread,
                  activeDoc.numPages,
                )
                const nextSpread = getVisibleSpread(
                  nextStartPage,
                  activeDoc.numPages,
                  viewModeOverride,
                  showCoverOverride,
                )
                setCurrentPage(nextStartPage)
                runQueue(nextSpread, 0)
                return
              }

              setSpeechStatus('idle')
              setSpeechChunkIndex(0)
              setSpeechChunkTotal(0)
            },
            onError: (message) => {
              if (speechSessionRef.current !== session) {
                return
              }
              setSpeechStatus('idle')
              setSpeechNotice(message)
            },
          },
        )

        // Prefetch OCR for only the single next page when Auto-turn is enabled.
        if (autoTurnOverride) {
          const currentSpread = getVisibleSpread(
            targetPage,
            activeDoc.numPages,
            viewModeOverride,
            showCoverOverride,
          )
          const lastInSpread =
            currentSpread[currentSpread.length - 1] ?? targetPage
          const nextPageToPrefetch =
            restPages.length > 0
              ? restPages[0]
              : lastInSpread < activeDoc.numPages
                ? getNextSpreadPage(currentSpread, activeDoc.numPages)
                : null

          if (nextPageToPrefetch) {
            scheduleSingleNextPageOcrPrefetch({
              doc: activeDoc,
              nextPage: nextPageToPrefetch,
              lang: ocrLangOverride,
              mode: ocrModeOverride,
              fingerprint: fingerprintOverride,
              session,
            })
          }
        }
      }

      runQueue(pageQueue, startChunkIndex)
    },
    [
      speechSupported,
      speechVoices,
      speechRate,
      selectedVoiceUri,
      ocrLang,
      ocrMode,
      autoTurnPage,
      viewMode,
      showCoverPage,
      fileFingerprint,
      resolvePageReadableText,
      getSpeechController,
      scheduleSingleNextPageOcrPrefetch,
    ],
  )

  const handleSpeechTogglePlay = useCallback(() => {
    if (!pdfDocument || !speechSupported || isOcrRunning) {
      return
    }
    const controller = getSpeechController()
    if (speechStatus === 'playing') {
      controller.pause()
      setSpeechStatus('paused')
      return
    }
    if (speechStatus === 'paused') {
      controller.resume()
      setSpeechStatus('playing')
      return
    }
    setSpeechNotice('')
    speakSpreadQueue(spread)
  }, [
    pdfDocument,
    speechSupported,
    isOcrRunning,
    speechStatus,
    spread,
    getSpeechController,
    speakSpreadQueue,
  ])

  const handleCopyPageText = useCallback(async () => {
    const activeDoc = pdfDocumentRef.current
    if (!activeDoc || isOcrRunning) {
      return
    }

    setSpeechNotice('')
    setCopiedSuccess(false)

    try {
      const { text } = await resolvePageReadableText(activeDoc, currentPage, {
        ocrLang,
        ocrMode,
        fingerprint: fileFingerprint,
        allowInteractiveOcr: true,
      })

      if (!text.trim()) {
        setSpeechNotice(
          ocrMode === 'text-only' ? TEXT_ONLY_EMPTY_NOTICE : EMPTY_OCR_NOTICE,
        )
        return
      }

      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text)
      }
      setSpeechPreviewChunks(chunkTextForSpeech(text, undefined, { ocrLang }))
      setCopiedSuccess(true)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedSuccess(false)
        copyTimerRef.current = null
      }, 2500)
    } catch (error) {
      setIsOcrRunning(false)
      if (error?.name !== 'AbortError') {
        console.error('Copy page text failed:', error)
        setSpeechNotice(error?.message || 'Failed to copy page text.')
      }
    }
  }, [
    isOcrRunning,
    resolvePageReadableText,
    currentPage,
    fileFingerprint,
    ocrLang,
    ocrMode,
  ])

  const handleToggleSpeechPreview = useCallback(async () => {
    const nextOpen = !speechPreviewOpen
    setSpeechPreviewOpen(nextOpen)
    if (!nextOpen || !pdfDocumentRef.current || speechStatus !== 'idle') {
      return
    }
    try {
      const nativeText = await getOrExtractPageText(
        pdfDocumentRef.current,
        currentPage,
      )
      if (ocrMode === 'text-only') {
        setSpeechPreviewChunks(
          chunkTextForSpeech(nativeText, undefined, { ocrLang }),
        )
        return
      }
      const garbleCheck = detectGarbledText(nativeText)
      const needsOcr =
        ocrMode === 'always' ||
        garbleCheck.isGarbled ||
        chunkTextForSpeech(nativeText, undefined, { ocrLang }).length === 0

      if (!needsOcr) {
        setSpeechPreviewChunks(
          chunkTextForSpeech(nativeText, undefined, { ocrLang }),
        )
        return
      }

      const cachedOcr = getCachedOcrText(
        fileFingerprint,
        ocrLang,
        currentPage,
      )
      setSpeechPreviewChunks(
        cachedOcr !== undefined
          ? chunkTextForSpeech(cachedOcr, undefined, { ocrLang })
          : [],
      )
    } catch (error) {
      console.error('Failed to prepare speech preview:', error)
    }
  }, [
    speechPreviewOpen,
    speechStatus,
    getOrExtractPageText,
    currentPage,
    fileFingerprint,
    ocrLang,
    ocrMode,
  ])

  const handleSpeechRateChange = useCallback(
    (nextRate) => {
      setSpeechRate(nextRate)
      try {
        window.localStorage?.setItem(SPEECH_RATE_STORAGE_KEY, String(nextRate))
      } catch {
        // Ignore storage errors in restricted browsing contexts.
      }
      if (
        (speechStatus === 'playing' || speechStatus === 'paused') &&
        activeSpeechChunksRef.current.length > 0
      ) {
        const currentSpread = getVisibleSpread(
          activeSpeechPageRef.current,
          numPages,
          viewMode,
          showCoverPage,
        )
        const remainingInSpread = currentSpread.filter(
          (pageNum) => pageNum >= activeSpeechPageRef.current,
        )
        speakSpreadQueue(remainingInSpread, {
          rateOverride: nextRate,
          startChunkIndex: activeSpeechChunkIndexRef.current,
        })
      }
    },
    [speechStatus, numPages, viewMode, showCoverPage, speakSpreadQueue],
  )

  const handleVoiceChange = useCallback(
    (nextVoiceUri) => {
      setSelectedVoiceUri(nextVoiceUri)
      setSpeechNotice('')
      if (
        (speechStatus === 'playing' || speechStatus === 'paused') &&
        activeSpeechChunksRef.current.length > 0
      ) {
        const currentSpread = getVisibleSpread(
          activeSpeechPageRef.current,
          numPages,
          viewMode,
          showCoverPage,
        )
        const remainingInSpread = currentSpread.filter(
          (pageNum) => pageNum >= activeSpeechPageRef.current,
        )
        speakSpreadQueue(remainingInSpread, {
          voiceUriOverride: nextVoiceUri,
          startChunkIndex: activeSpeechChunkIndexRef.current,
        })
      }
    },
    [speechStatus, numPages, viewMode, showCoverPage, speakSpreadQueue],
  )

  const handleOcrLangChange = useCallback(
    (nextLang) => {
      setOcrLang(nextLang)
      try {
        window.localStorage?.setItem(OCR_LANG_STORAGE_KEY, nextLang)
      } catch {
        // Ignore storage errors in restricted browsing contexts.
      }
      setSpeechNotice('')
      if (speechStatus !== 'idle' || isOcrRunning) {
        stopSpeech({ clearNotice: true })
      }
    },
    [speechStatus, isOcrRunning, stopSpeech],
  )

  const handleOcrModeChange = useCallback(
    (nextMode) => {
      setOcrMode(nextMode)
      try {
        window.localStorage?.setItem(OCR_MODE_STORAGE_KEY, nextMode)
      } catch {
        // Ignore storage errors in restricted browsing contexts.
      }
      setSpeechNotice('')
      if (speechStatus !== 'idle' || isOcrRunning) {
        stopSpeech({ clearNotice: true })
      }
    },
    [speechStatus, isOcrRunning, stopSpeech],
  )

  const enterFullscreen = useCallback(() => {
    if (isFullscreenRef.current) {
      return
    }
    priorSidebarOpenRef.current = sidebarOpen
    isFullscreenRef.current = true
    setSidebarOpen(false)
    setFullscreenSession((prev) => prev + 1)
    setIsFullscreen(true)

    const target = rootContainerRef.current
    if (target && typeof target.requestFullscreen === 'function') {
      try {
        const result = target.requestFullscreen()
        if (result && typeof result.catch === 'function') {
          result.catch(() => {
            // Keep fixed inset-0 fallback active if fullscreen is unavailable or rejected.
          })
        }
      } catch {
        // Keep fixed inset-0 fallback active.
      }
    }
  }, [sidebarOpen])

  const exitFullscreen = useCallback(() => {
    if (!isFullscreenRef.current) {
      return
    }
    isFullscreenRef.current = false
    setIsFullscreen(false)
    setSidebarOpen(priorSidebarOpenRef.current)

    if (
      document.fullscreenElement &&
      typeof document.exitFullscreen === 'function'
    ) {
      try {
        const result = document.exitFullscreen()
        if (result && typeof result.catch === 'function') {
          result.catch(() => {})
        }
      } catch {
        // Ignore if native fullscreen already exited.
      }
    }
  }, [])

  const handlePageChange = useCallback(
    (nextPage) => {
      if (!numPages) {
        return
      }
      const clamped = Math.min(Math.max(nextPage, 1), numPages)
      if (clamped !== currentPage) {
        stopSpeech({ clearNotice: true })
        setSpeechPreviewChunks([])
      }
      setCurrentPage(clamped)
    },
    [numPages, currentPage, stopSpeech],
  )

  const handlePrevSpread = useCallback(() => {
    if (!numPages) {
      return
    }
    handlePageChange(getPrevSpreadPage(spread))
  }, [numPages, spread, handlePageChange])

  const handleNextSpread = useCallback(() => {
    if (!numPages) {
      return
    }
    handlePageChange(getNextSpreadPage(spread, numPages))
  }, [numPages, spread, handlePageChange])

  // Keyboard shortcuts: F for Fullscreen Reader Mode, Esc fallback exit, arrows/PageUp/PageDown for spreads.
  useEffect(() => {
    function handleKeyDown(event) {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return
      }
      if (isEditableTarget(event.target)) {
        return
      }

      if (event.key === 'f' || event.key === 'F') {
        event.preventDefault()
        if (isFullscreenRef.current) {
          exitFullscreen()
        } else {
          enterFullscreen()
        }
        return
      }

      if (
        event.key === 'Escape' &&
        isFullscreenRef.current &&
        !document.fullscreenElement
      ) {
        event.preventDefault()
        exitFullscreen()
        return
      }

      if (!pdfDocument) {
        return
      }

      if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault()
        handlePrevSpread()
      } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
        event.preventDefault()
        handleNextSpread()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    pdfDocument,
    enterFullscreen,
    exitFullscreen,
    handlePrevSpread,
    handleNextSpread,
  ])

  const openFile = useCallback(
    async (file) => {
      if (!file) {
        return
      }

      stopSpeech({ clearNotice: true })
      pageTextCacheRef.current.clear()
      clearOcrCache()
      terminateOcrWorker()

      const requestId = loadRequestIdRef.current + 1
      loadRequestIdRef.current = requestId

      setIsLoadingDocument(true)
      setLoadError('')

      try {
        const loaded = await loadPdfDocument(file)

        if (loadRequestIdRef.current !== requestId) {
          await destroyPdfDocument(loaded.pdfDocument)
          return
        }

        const previousDocument = pdfDocumentRef.current
        pdfDocumentRef.current = loaded.pdfDocument

        // Keep raw PDF bytes in state so later organize/annotate tools can modify them cleanly.
        setPdfBytes(loaded.bytes)
        setPdfDocument(loaded.pdfDocument)
        setFileName(file.name)
        setFileFingerprint(
          `${file.name}:${loaded.bytes.byteLength}:${loaded.numPages}`,
        )
        setNumPages(loaded.numPages)
        setCurrentPage(1)
        setFitMode('fit-page')
        setSearchQuery('')
        setPagesText([])
        setHasExtractedText(false)
        setTextExtractError(false)
        setActiveMatchIndex(0)

        if (previousDocument && previousDocument !== loaded.pdfDocument) {
          await destroyPdfDocument(previousDocument)
        }
      } catch (error) {
        if (loadRequestIdRef.current === requestId) {
          setLoadError(error?.message || 'Unable to open PDF file.')
        }
      } finally {
        if (loadRequestIdRef.current === requestId) {
          setIsLoadingDocument(false)
        }
      }
    },
    [stopSpeech],
  )

  const { matches, pageMatchCounts } = useMemo(
    () => findMatches(pagesText, searchQuery),
    [pagesText, searchQuery],
  )

  const hasAnyExtractableText = useMemo(
    () => pagesText.some((text) => text.trim().length > 0),
    [pagesText],
  )
  const isScannedNoText =
    Boolean(pdfDocument) && hasExtractedText && !hasAnyExtractableText

  function handleSearchChange(nextQuery) {
    setSearchQuery(nextQuery)
    setActiveMatchIndex(0)
    const { matches: nextMatches } = findMatches(pagesText, nextQuery)
    if (nextMatches.length > 0) {
      handlePageChange(nextMatches[0].pageNumber)
    }
  }

  function handleFileInputChange(event) {
    const selectedFile = event.target.files?.[0]
    if (selectedFile) {
      openFile(selectedFile)
    }
    event.target.value = ''
  }

  const handleZoomIn = useCallback(() => {
    setFitMode('manual')
    setScale((prev) => clampScale(prev + SCALE_STEP))
  }, [])

  const handleZoomOut = useCallback(() => {
    setFitMode('manual')
    setScale((prev) => clampScale(prev - SCALE_STEP))
  }, [])

  const handleFitPage = useCallback(() => {
    setFitMode('fit-page')
  }, [])

  const handleFitWidth = useCallback(() => {
    setFitMode('fit-width')
  }, [])

  const handleComputedScale = useCallback((computed) => {
    setScale(computed)
  }, [])

  function handlePrevMatch() {
    if (matches.length === 0) {
      return
    }
    const prevIndex = (activeMatchIndex - 1 + matches.length) % matches.length
    setActiveMatchIndex(prevIndex)
    handlePageChange(matches[prevIndex].pageNumber)
  }

  function handleNextMatch() {
    if (matches.length === 0) {
      return
    }
    const nextIndex = (activeMatchIndex + 1) % matches.length
    setActiveMatchIndex(nextIndex)
    handlePageChange(matches[nextIndex].pageNumber)
  }

  return (
    <div
      ref={rootContainerRef}
      className={`${theme === 'dark' ? 'dark' : ''} ${
        isFullscreen ? 'fixed inset-0 z-50 h-screen w-screen' : ''
      }`}
    >
      <div
        className="flex h-screen flex-col bg-slate-100 text-slate-900 dark:bg-slate-950 dark:text-slate-100"
        data-has-bytes={pdfBytes ? 'true' : 'false'}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="application/pdf,.pdf"
          onChange={handleFileInputChange}
          className="hidden"
          aria-label="Open PDF file"
        />

        {!isFullscreen && (
          <Toolbar
            fileName={fileName}
            hasDocument={Boolean(pdfDocument)}
            currentPage={currentPage}
            numPages={numPages}
            spread={spread}
            viewMode={viewMode}
            showCoverPage={showCoverPage}
            fitMode={fitMode}
            scale={scale}
            sidebarOpen={sidebarOpen}
            searchQuery={searchQuery}
            matchCount={matches.length}
            activeMatchIndex={activeMatchIndex}
            isSearching={
              Boolean(pdfDocument) &&
              searchQuery.trim().length > 0 &&
              !hasExtractedText &&
              !textExtractError
            }
            isScannedNoText={isScannedNoText}
            speechSupported={speechSupported}
            speechPanelOpen={speechPanelOpen}
            speechStatus={speechStatus}
            speechVoices={speechVoices}
            selectedVoiceUri={selectedVoiceUri}
            speechRate={speechRate}
            autoTurnPage={autoTurnPage}
            speechPage={speechPage}
            speechChunkIndex={speechChunkIndex}
            speechChunkTotal={speechChunkTotal}
            speechNotice={speechNotice}
            ocrLang={ocrLang}
            ocrMode={ocrMode}
            isOcrRunning={isOcrRunning}
            ocrProgress={ocrProgress}
            copiedSuccess={copiedSuccess}
            speechPreviewOpen={speechPreviewOpen}
            speechPreviewChunks={speechPreviewChunks}
            healthStatus={healthStatus}
            theme={theme}
            onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
            onRequestOpenFile={() => fileInputRef.current?.click()}
            onPageChange={handlePageChange}
            onPrevSpread={handlePrevSpread}
            onNextSpread={handleNextSpread}
            onViewModeChange={(nextMode) => {
              stopSpeech({ clearNotice: true })
              setViewMode(nextMode)
            }}
            onToggleCoverPage={() => {
              stopSpeech({ clearNotice: true })
              setShowCoverPage((prev) => !prev)
            }}
            onZoomIn={handleZoomIn}
            onZoomOut={handleZoomOut}
            onFitPage={handleFitPage}
            onFitWidth={handleFitWidth}
            onSearchChange={handleSearchChange}
            onPrevMatch={handlePrevMatch}
            onNextMatch={handleNextMatch}
            onToggleSpeechPanel={() => setSpeechPanelOpen((prev) => !prev)}
            onSpeechTogglePlay={handleSpeechTogglePlay}
            onSpeechStop={() => stopSpeech({ clearNotice: true })}
            onSelectVoice={handleVoiceChange}
            onChangeSpeechRate={handleSpeechRateChange}
            onChangeOcrLang={handleOcrLangChange}
            onChangeOcrMode={handleOcrModeChange}
            onToggleAutoTurn={() => setAutoTurnPage((prev) => !prev)}
            onCopyPageText={handleCopyPageText}
            onToggleSpeechPreview={handleToggleSpeechPreview}
            onDismissSpeechNotice={() => setSpeechNotice('')}
            onEnterFullscreen={enterFullscreen}
            onToggleTheme={() =>
              setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))
            }
          />
        )}

        <div className="flex min-h-0 flex-1">
          {!isFullscreen && (
            <ThumbnailSidebar
              isOpen={sidebarOpen}
              pdfDocument={pdfDocument}
              numPages={numPages}
              currentPage={currentPage}
              spread={spread}
              onSelectPage={handlePageChange}
            />
          )}

          <PdfCanvasView
            pdfDocument={pdfDocument}
            numPages={numPages}
            currentPage={currentPage}
            viewMode={viewMode}
            showCoverPage={showCoverPage}
            fitMode={fitMode}
            scale={scale}
            isFullscreen={isFullscreen}
            fullscreenSession={fullscreenSession}
            pageMatchCounts={pageMatchCounts}
            speechSupported={speechSupported}
            speechStatus={speechStatus}
            speechPage={speechPage}
            speechChunkIndex={speechChunkIndex}
            speechChunkTotal={speechChunkTotal}
            speechNotice={speechNotice}
            isOcrRunning={isOcrRunning}
            ocrProgress={ocrProgress}
            isLoadingDocument={isLoadingDocument}
            errorMessage={loadError}
            onDropFile={openFile}
            onRequestOpenFile={() => fileInputRef.current?.click()}
            onComputedScale={handleComputedScale}
            onPrevSpread={handlePrevSpread}
            onNextSpread={handleNextSpread}
            onFitPage={handleFitPage}
            onFitWidth={handleFitWidth}
            onZoomIn={handleZoomIn}
            onZoomOut={handleZoomOut}
            onSpeechTogglePlay={handleSpeechTogglePlay}
            onSpeechStop={() => stopSpeech({ clearNotice: true })}
            onExitFullscreen={exitFullscreen}
          />
        </div>
      </div>
    </div>
  )
}

export default App
