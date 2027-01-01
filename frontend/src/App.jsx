import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import PdfCanvasView from './components/PdfCanvasView'
import ThumbnailSidebar from './components/ThumbnailSidebar'
import Toolbar from './components/Toolbar'
import {
  clearOcrCache,
  getCachedOcrText,
  getCachedProofreadResult,
  getCachedVisionOcrText,
  ocrPdfPage,
  proofreadOcrText,
  terminateOcrWorker,
  visionOcrPdfPage,
} from './lib/pdfOcr'
import {
  chunkItemsForSpeech,
  chunkTextForSpeech,
  containsTamilText,
  createSpeechController,
  getAvailableVoices,
  isLocalNeuralVoiceId,
  isSpeechSupported,
  partitionVoicesForSelector,
  resolveDefaultLocalTamilVoiceId,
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
import {
  getDocumentKey,
  getSpeechLanguageBucket,
  loadAudioPrefs,
  loadBookmarks,
  loadDefaultOcrLang,
  loadDefaultOcrMode,
  loadDocState,
  MARGIN_CROP_OPTIONS,
  removeBookmark,
  saveAudioPref,
  saveDocState,
  toggleBookmark,
  updateBookmarkLabel,
} from './lib/readerStorage'
import { detectGarbledText, joinCrossPageHyphen } from './lib/speechText'

const MIN_SCALE = 0.2
const MAX_SCALE = 4.0
const SCALE_STEP = 0.25
const DOC_STATE_SAVE_DEBOUNCE_MS = 400
const OCR_LANG_STORAGE_KEY = 'pdf-studio.ocrLang'
const OCR_MODE_STORAGE_KEY = 'pdf-studio.ocrMode'
const EMPTY_OCR_NOTICE =
  'No readable text found on this page (even after OCR).'
const TEXT_ONLY_EMPTY_NOTICE =
  'No readable text on this page (OCR disabled in Text only mode).'
const MISSING_TAMIL_VOICE_NOTICE = 'No Tamil voice installed in Windows/browser.'

function clampScale(value) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number(value.toFixed(2))))
}

function isEditableTarget(target) {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  return Boolean(
    target.isContentEditable ||
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.closest?.('[contenteditable="true"], [contenteditable=""]'),
  )
}

const READ_MODE_HIDE_DELAY_MS = 2500
const READ_MODE_TAP_REVEAL_DELAY_MS = 3000

function isMobileViewport() {
  return (
    typeof window !== 'undefined' &&
    typeof window.innerWidth === 'number' &&
    window.innerWidth < 768
  )
}

function supportsFineHover() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(hover: hover) and (pointer: fine)').matches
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
  const readControlsVisibleRef = useRef(true)
  const readHideTimerRef = useRef(null)
  const isHoveringReadControlsRef = useRef(false)
  const isMobileOverlayOpenRef = useRef(false)
  const prevMobileOverlayOpenRef = useRef(false)

  const speechControllerRef = useRef(null)
  const pageTextCacheRef = useRef(new Map())
  const speechSessionRef = useRef(0)
  const ocrAbortControllerRef = useRef(null)
  const prefetchAbortControllerRef = useRef(null)
  const activeSpeechChunksRef = useRef([])
  const activeSpeechPageRef = useRef(1)
  const activeSpeechChunkIndexRef = useRef(0)
  const copyTimerRef = useRef(null)
  const docStateHydratedRef = useRef('')
  const docStateSaveTimerRef = useRef(null)
  const latestDocStateRef = useRef(null)

  const [theme, setTheme] = useState('light')
  const [healthStatus, setHealthStatus] = useState('checking')
  const [docKey, setDocKey] = useState('')
  const [fileName, setFileName] = useState('')
  const [fileFingerprint, setFileFingerprint] = useState('')
  const [pdfBytes, setPdfBytes] = useState(null)
  const [pdfDocument, setPdfDocument] = useState(null)
  const [numPages, setNumPages] = useState(0)
  const [currentPage, setCurrentPage] = useState(1)
  const [viewMode, setViewMode] = useState('single')
  const [showCoverPage, setShowCoverPage] = useState(true)
  const [fitMode, setFitMode] = useState(() =>
    isMobileViewport() ? 'fit-width' : 'fit-page',
  )
  const [marginCrop, setMarginCrop] = useState('off')
  const [scale, setScale] = useState(1)
  const [sidebarOpen, setSidebarOpen] = useState(() => !isMobileViewport())
  const [sidebarTab, setSidebarTab] = useState('pages')
  const [isMobileScreen, setIsMobileScreen] = useState(() => isMobileViewport())
  const [mobileToolsOpen, setMobileToolsOpen] = useState(false)
  const [mobileAudioSheetOpen, setMobileAudioSheetOpen] = useState(false)
  const [readControlsVisible, setReadControlsVisible] = useState(true)
  const [bookmarks, setBookmarks] = useState([])
  const [resumeBanner, setResumeBanner] = useState(null)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [pagesText, setPagesText] = useState([])
  const [hasExtractedText, setHasExtractedText] = useState(false)
  const [textExtractError, setTextExtractError] = useState(false)
  const [activeMatchIndex, setActiveMatchIndex] = useState(0)
  const [isLoadingDocument, setIsLoadingDocument] = useState(false)
  const [loadError, setLoadError] = useState('')

  const browserSpeechSupported = isSpeechSupported()
  const [speechVoices, setSpeechVoices] = useState(() => getAvailableVoices())
  const [localTtsStatus, setLocalTtsStatus] = useState({
    available: false,
    engine: 'indic-tiny-tts-tamil',
    voices: [],
    error: null,
  })
  const speechSupported = browserSpeechSupported || localTtsStatus.available
  const [speechPanelOpen, setSpeechPanelOpen] = useState(false)
  const [speechStatus, setSpeechStatus] = useState('idle')
  const [audioPrefs, setAudioPrefs] = useState(() => loadAudioPrefs())
  const [sessionVoiceByBucket, setSessionVoiceByBucket] = useState({})
  const [activePageSampleText, setActivePageSampleText] = useState('')
  const [ocrLang, setOcrLang] = useState(() => loadDefaultOcrLang())
  const [ocrMode, setOcrMode] = useState(() => loadDefaultOcrMode())
  const [proofreadStatus, setProofreadStatus] = useState({
    available: false,
    provider: null,
    model: null,
    visionAvailable: false,
    visionModel: null,
  })
  // Always default AI OCR Proofread to Off on fresh startup for privacy.
  const [aiFixEnabled, setAiFixEnabled] = useState(false)
  const [isProofreading, setIsProofreading] = useState(false)
  const [speechPreviewAiStatus, setSpeechPreviewAiStatus] = useState('off')
  const [speechPreviewAiError, setSpeechPreviewAiError] = useState('')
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

  const activeAudioBucket = useMemo(
    () => getSpeechLanguageBucket({ text: activePageSampleText, ocrLang }),
    [activePageSampleText, ocrLang],
  )

  const activeBucketPrefs = audioPrefs[activeAudioBucket] || {
    voiceName: '',
    uiRate: 1,
  }
  const speechRate = activeBucketPrefs.uiRate

  const defaultLocalTamilVoiceId = useMemo(
    () =>
      localTtsStatus.available
        ? resolveDefaultLocalTamilVoiceId(localTtsStatus.voices)
        : '',
    [localTtsStatus],
  )

  const resolveEffectiveVoiceUri = useCallback(
    (bucket, targetOcrLang) => {
      const effectiveBucket = targetOcrLang === 'eng' ? 'en' : bucket
      const isEnglishMode =
        targetOcrLang === 'eng' || effectiveBucket === 'en'

      // 1. Honor explicit user selection made during this session (including Auto '').
      if (Object.hasOwn(sessionVoiceByBucket, effectiveBucket)) {
        const sessionUri = sessionVoiceByBucket[effectiveBucket]
        if (!sessionUri) {
          return ''
        }
        if (isLocalNeuralVoiceId(sessionUri)) {
          const localAvailable =
            localTtsStatus.available &&
            localTtsStatus.voices.some((voice) => voice.id === sessionUri)
          if (localAvailable) {
            return sessionUri
          }
        } else if (
          speechVoices.some((voice) => voice.voiceURI === sessionUri)
        ) {
          return sessionUri
        }
      }

      // 2. Honor saved persistent preference if still supported (local Indic Tiny or ta*/en* browser voice).
      const saved = audioPrefs[effectiveBucket]?.voiceName || ''
      if (isLocalNeuralVoiceId(saved)) {
        const localAvailable =
          localTtsStatus.available &&
          localTtsStatus.voices.some((voice) => voice.id === saved)
        if (localAvailable) {
          return saved
        }
      } else if (saved) {
        const savedBrowser = speechVoices.find(
          (voice) => voice.name === saved,
        )
        if (savedBrowser) {
          return savedBrowser.voiceURI
        }
      }

      // 3. Default to offline Indic Tiny Tamil for Tamil / Tamil+English,
      //    or the first supported English voice (en-IN, en-US, en-GB prioritized) in English mode.
      if (!isEnglishMode && defaultLocalTamilVoiceId) {
        return defaultLocalTamilVoiceId
      }
      if (isEnglishMode) {
        const { englishVoices } = partitionVoicesForSelector(speechVoices)
        return englishVoices[0]?.voiceURI || ''
      }
      return ''
    },
    [
      sessionVoiceByBucket,
      localTtsStatus,
      speechVoices,
      audioPrefs,
      defaultLocalTamilVoiceId,
    ],
  )

  const selectedVoiceUri = useMemo(
    () => resolveEffectiveVoiceUri(activeAudioBucket, ocrLang),
    [resolveEffectiveVoiceUri, activeAudioBucket, ocrLang],
  )

  const isCurrentPageBookmarked = useMemo(
    () => bookmarks.some((item) => item.page === currentPage),
    [bookmarks, currentPage],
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

  // Check local offline Tamil neural TTS availability alongside /api/health.
  useEffect(() => {
    const controller = new AbortController()

    fetch('/api/tts/status', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          return
        }
        const data = await response.json()
        setLocalTtsStatus({
          available: Boolean(data?.available),
          engine: data?.engine || 'indic-tiny-tts-tamil',
          voices: Array.isArray(data?.voices) ? data.voices : [],
          error: data?.error || null,
        })
      })
      .catch((error) => {
        if (error?.name !== 'AbortError') {
          setLocalTtsStatus({
            available: false,
            engine: 'indic-tiny-tts-tamil',
            voices: [],
            error: 'Unable to reach /api/tts/status.',
          })
        }
      })

    return () => controller.abort()
  }, [])

  // Check opt-in AI OCR proofread provider availability on startup.
  useEffect(() => {
    const controller = new AbortController()

    fetch('/api/ocr/proofread/status', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          return
        }
        const data = await response.json()
        setProofreadStatus({
          available: Boolean(data?.available),
          provider: data?.provider || null,
          model: data?.model || null,
          visionAvailable: Boolean(data?.vision_available),
          visionModel: data?.vision_model || null,
        })
      })
      .catch((error) => {
        if (error?.name !== 'AbortError') {
          setProofreadStatus({
            available: false,
            provider: null,
            model: null,
            visionAvailable: false,
            visionModel: null,
          })
        }
      })

    return () => controller.abort()
  }, [])

  // Load browser speech synthesis voices and subscribe to async voice updates.
  useEffect(() => {
    if (!browserSpeechSupported) {
      return undefined
    }
    return subscribeToVoicesChanged((voices) => {
      setSpeechVoices(voices)
    })
  }, [browserSpeechSupported])

  // Release active pdf.js document, OCR worker, timers, and speech on unmount.
  useEffect(() => {
    const flushPendingDocState = () => {
      if (docStateSaveTimerRef.current !== null) {
        window.clearTimeout(docStateSaveTimerRef.current)
        docStateSaveTimerRef.current = null
      }
      const pending = latestDocStateRef.current
      if (pending?.docKey && docStateHydratedRef.current === pending.docKey) {
        saveDocState(pending.docKey, pending.state)
      }
    }

    window.addEventListener('beforeunload', flushPendingDocState)
    return () => {
      window.removeEventListener('beforeunload', flushPendingDocState)
      flushPendingDocState()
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

  // Debounce saving per-document reading state (page, view/fit mode, OCR mode/lang, margin crop).
  useEffect(() => {
    if (!docKey || !pdfDocument || docStateHydratedRef.current !== docKey) {
      return undefined
    }

    const nextState = {
      page: currentPage,
      viewMode,
      fitMode,
      ocrMode,
      ocrLang,
      marginCrop,
    }
    latestDocStateRef.current = { docKey, state: nextState }

    if (docStateSaveTimerRef.current !== null) {
      window.clearTimeout(docStateSaveTimerRef.current)
    }

    docStateSaveTimerRef.current = window.setTimeout(() => {
      saveDocState(docKey, nextState, undefined, { numPages })
      docStateSaveTimerRef.current = null
    }, DOC_STATE_SAVE_DEBOUNCE_MS)

    return () => {
      if (docStateSaveTimerRef.current !== null) {
        window.clearTimeout(docStateSaveTimerRef.current)
        docStateSaveTimerRef.current = null
      }
    }
  }, [
    docKey,
    pdfDocument,
    numPages,
    currentPage,
    viewMode,
    fitMode,
    ocrMode,
    ocrLang,
    marginCrop,
  ])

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
        if (pageNum === currentPage) {
          const cachedText = pageTextCacheRef.current.get(pageNum)
          queueMicrotask(() => {
            if (!cancelled) {
              setActivePageSampleText(cachedText)
            }
          })
        }
        continue
      }
      extractPageText(pdfDocument, pageNum, { docKey, docTitle: fileName })
        .then((text) => {
          if (!cancelled) {
            pageTextCacheRef.current.set(pageNum, text)
            if (pageNum === currentPage) {
              setActivePageSampleText(text)
            }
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
  }, [pdfDocument, spread, currentPage, docKey, fileName])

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

  const getOrExtractPageText = useCallback(
    async (doc, pageNumber) => {
      if (pageTextCacheRef.current.has(pageNumber)) {
        return pageTextCacheRef.current.get(pageNumber)
      }
      const text = await extractPageText(doc, pageNumber, {
        docKey,
        docTitle: fileName,
      })
      pageTextCacheRef.current.set(pageNumber, text)
      return text
    },
    [docKey, fileName],
  )

  const resolvePageReadableText = useCallback(
    async (
      doc,
      pageNumber,
      {
        ocrLang: activeOcrLang,
        ocrMode: activeOcrMode,
        fingerprint: activeFingerprint,
        aiFixOverride = false,
        docKeyOverride = '',
        allowInteractiveOcr = true,
        onCheckActive = () => true,
      },
    ) => {
      const nativeText = await getOrExtractPageText(doc, pageNumber)
      if (!onCheckActive()) {
        return {
          text: '',
          usedOcr: false,
          usedVision: false,
          visionFallback: false,
          visionError: '',
        }
      }

      if (activeOcrMode === 'text-only') {
        return {
          text: nativeText,
          usedOcr: false,
          usedVision: false,
          visionFallback: false,
          visionError: '',
        }
      }

      const garbleCheck = detectGarbledText(nativeText)
      const hasUsableNative =
        !garbleCheck.isGarbled &&
        chunkTextForSpeech(nativeText, undefined, { ocrLang: activeOcrLang })
          .length > 0

      const cachedOcrEarly = getCachedOcrText(
        activeFingerprint,
        activeOcrLang,
        pageNumber,
      )
      const shouldRunOcr =
        activeOcrMode === 'always' ||
        !hasUsableNative ||
        cachedOcrEarly !== undefined
      if (!shouldRunOcr) {
        return {
          text: nativeText,
          usedOcr: false,
          usedVision: false,
          visionFallback: false,
          visionError: '',
        }
      }

      const activeDocKey = docKeyOverride || docKey || activeFingerprint
      let visionFallback = false
      let visionError = ''

      if (aiFixOverride && proofreadStatus.visionAvailable) {
        const cachedVision = getCachedVisionOcrText(activeDocKey, pageNumber)
        if (cachedVision !== undefined) {
          return {
            text: cachedVision,
            usedOcr: true,
            usedVision: true,
            visionFallback: false,
            visionError: '',
          }
        }

        if (!allowInteractiveOcr) {
          return {
            text: '',
            usedOcr: false,
            usedVision: false,
            visionFallback: false,
            visionError: '',
          }
        }

        if (ocrAbortControllerRef.current) {
          ocrAbortControllerRef.current.abort()
        }
        const visionController = new AbortController()
        ocrAbortControllerRef.current = visionController

        setIsOcrRunning(true)
        setOcrProgress({ page: pageNumber, progress: 0.5, reason: 'vision' })
        setSpeechNotice('')

        try {
          const visionResult = await visionOcrPdfPage(doc, pageNumber, {
            docKey: activeDocKey,
            lang: activeOcrLang,
            signal: visionController.signal,
          })
          if (!onCheckActive()) {
            return {
              text: '',
              usedOcr: false,
              usedVision: false,
              visionFallback: false,
              visionError: '',
            }
          }
          if (!visionResult.fallback && visionResult.text.trim()) {
            return {
              text: visionResult.text,
              usedOcr: true,
              usedVision: true,
              visionFallback: false,
              visionError: '',
            }
          }
          visionFallback = true
          visionError = visionResult.status
            ? `AI Vision error (${visionResult.status})`
            : 'AI Vision error'
          if (visionResult.error) {
            visionError = `${visionError}: ${visionResult.error}`
          }
        } finally {
          setIsOcrRunning(false)
        }
      }

      const cachedOcr = getCachedOcrText(
        activeFingerprint,
        activeOcrLang,
        pageNumber,
      )
      if (cachedOcr !== undefined) {
        return {
          text: cachedOcr,
          usedOcr: true,
          usedVision: false,
          visionFallback,
          visionError,
        }
      }

      if (!allowInteractiveOcr) {
        return {
          text: '',
          usedOcr: false,
          usedVision: false,
          visionFallback,
          visionError,
        }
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
          docKey: activeDocKey,
          docTitle: fileName,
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
        return {
          text: ocrText,
          usedOcr: true,
          usedVision: false,
          visionFallback,
          visionError,
        }
      } finally {
        setIsOcrRunning(false)
      }
    },
    [getOrExtractPageText, docKey, fileName, proofreadStatus.visionAvailable],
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
          docKey: docKey || fingerprint,
          docTitle: fileName,
          isDigitalPage: garbleCheck.isGarbled,
          signal: controller.signal,
        })
      } catch (error) {
        if (error?.name !== 'AbortError') {
          console.error(`OCR prefetch failed on page ${nextPage}:`, error)
        }
      }
    },
    [getOrExtractPageText, docKey, fileName],
  )

  const maybeProofreadOcrText = useCallback(
    async ({
      text,
      usedOcr,
      targetPage,
      ocrLangOverride,
      aiFixOverride,
      docKeyOverride,
      signal,
    }) => {
      if (
        !aiFixOverride ||
        !usedOcr ||
        !proofreadStatus.available ||
        !text.trim()
      ) {
        return { text, aiStatus: 'off' }
      }

      const activeDocKey = docKeyOverride || docKey || fileFingerprint
      const cached = getCachedProofreadResult(
        activeDocKey,
        targetPage,
        ocrLangOverride,
        proofreadStatus.provider,
        proofreadStatus.model,
      )
      if (cached) {
        return {
          text: cached.text,
          aiStatus: cached.fallback
            ? 'fallback'
            : cached.changed
              ? 'fixed'
              : 'unchanged',
        }
      }

      setIsProofreading(true)
      setSpeechPreviewAiStatus('pending')
      try {
        const res = await proofreadOcrText({
          text,
          lang: ocrLangOverride,
          docKey: activeDocKey,
          pageNumber: targetPage,
          provider: proofreadStatus.provider || '',
          model: proofreadStatus.model || '',
          signal,
        })
        return {
          text: res.text,
          aiStatus: res.fallback
            ? 'fallback'
            : res.changed
              ? 'fixed'
              : 'unchanged',
        }
      } finally {
        setIsProofreading(false)
      }
    },
    [proofreadStatus, docKey, fileFingerprint],
  )

  const speakSpreadQueue = useCallback(
    (
      pageQueue,
      {
        rateOverride,
        voiceUriOverride,
        ocrLangOverride = ocrLang,
        ocrModeOverride = ocrMode,
        aiFixOverride = aiFixEnabled,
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
          aiFixOverride,
          docKeyOverride: docKey || fingerprintOverride,
          allowInteractiveOcr,
          onCheckActive: () => speechSessionRef.current === session,
        })
        return resolved
      }

      const runQueue = async (remainingPages, chunkOffset) => {
        if (speechSessionRef.current !== session || remainingPages.length === 0) {
          return
        }

        const [targetPage, ...restPages] = remainingPages
        let resolvedEntry = {
          text: '',
          usedOcr: false,
          usedVision: false,
          visionFallback: false,
        }
        try {
          resolvedEntry = await resolveReadableText(targetPage, {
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

        let rawText = resolvedEntry.text
        let pageAiStatus = resolvedEntry.usedVision ? 'vision' : 'off'
        let pageAiError = resolvedEntry.visionError || ''
        if (
          resolvedEntry.usedOcr &&
          !resolvedEntry.usedVision &&
          aiFixOverride &&
          proofreadStatus.available
        ) {
          try {
            const proofreadResult = await maybeProofreadOcrText({
              text: rawText,
              usedOcr: true,
              targetPage,
              ocrLangOverride,
              aiFixOverride,
              docKeyOverride: docKey || fingerprintOverride,
            })
            if (speechSessionRef.current !== session) {
              return
            }
            rawText = proofreadResult.text
            pageAiStatus = resolvedEntry.visionFallback
              ? 'vision-error'
              : proofreadResult.aiStatus
          } catch (error) {
            if (
              error?.name === 'AbortError' ||
              speechSessionRef.current !== session
            ) {
              return
            }
            pageAiStatus = resolvedEntry.visionFallback
              ? 'vision-error'
              : 'fallback'
          }
        } else if (resolvedEntry.visionFallback) {
          pageAiStatus = 'vision-error'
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
            const nextEntry = await resolveReadableText(nextSequentialPage, {
              allowInteractiveOcr: restPages.length > 0,
            })
            if (speechSessionRef.current !== session) {
              return
            }
            const nextRawText = nextEntry.text
            if (nextRawText) {
              const joined = joinCrossPageHyphen(rawText, nextRawText)
              if (joined.merged) {
                rawText = joined.prevText
                speechPageOverrides.set(nextSequentialPage, {
                  text: joined.nextText,
                  usedOcr: nextEntry.usedOcr,
                })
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

        if (rawText.trim()) {
          setActivePageSampleText(rawText)
        }

        const resolvedBucket = getSpeechLanguageBucket({
          text: rawText,
          ocrLang: ocrLangOverride,
        })
        const effectiveBucket =
          ocrLangOverride === 'eng' ? 'en' : resolvedBucket
        const bucketPrefs = audioPrefs[effectiveBucket] || {
          voiceName: '',
          uiRate: 1,
        }
        const effectiveRate =
          rateOverride !== undefined ? rateOverride : bucketPrefs.uiRate
        const savedVoiceUri = resolveEffectiveVoiceUri(
          resolvedBucket,
          ocrLangOverride,
        )
        const effectiveVoiceUri =
          voiceUriOverride !== undefined ? voiceUriOverride : savedVoiceUri

        const useLocalNeural = isLocalNeuralVoiceId(effectiveVoiceUri)
        const speechOptions = { ocrLang: ocrLangOverride }
        const chunks = useLocalNeural
          ? chunkItemsForSpeech(rawText, 220, speechOptions)
          : chunkItemsForSpeech(rawText, undefined, speechOptions)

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

        const { voice, isTamil, missingTamilVoice } = useLocalNeural
          ? {
              voice: null,
              isTamil: containsTamilText(rawText),
              missingTamilVoice: false,
            }
          : resolveVoiceForText(speechVoices, rawText, effectiveVoiceUri)

        if (missingTamilVoice) {
          setSpeechStatus('idle')
          setSpeechChunkIndex(0)
          setSpeechChunkTotal(0)
          setSpeechNotice(MISSING_TAMIL_VOICE_NOTICE)
          return
        }

        // For local desktop Tamil browser voices, allow wider chunks so full clauses read smoothly.
        const finalChunks =
          !useLocalNeural && isTamil && voice?.localService
            ? chunkItemsForSpeech(rawText, 300, speechOptions)
            : chunks

        const fallbackBrowserVoice = useLocalNeural
          ? resolveVoiceForText(speechVoices, 'English', '').voice
          : null

        activeSpeechChunksRef.current = finalChunks
        activeSpeechPageRef.current = targetPage
        activeSpeechChunkIndexRef.current = chunkOffset

        setSpeechPreviewChunks(finalChunks)
        setSpeechPreviewAiStatus(pageAiStatus)
        setSpeechPreviewAiError(pageAiError)
        setSpeechNotice('')
        setSpeechPage(targetPage)
        setSpeechChunkTotal(finalChunks.length)
        setSpeechChunkIndex(chunkOffset)
        setSpeechStatus('playing')

        getSpeechController().start(
          finalChunks,
          {
            rate: effectiveRate,
            voice,
            voiceId: useLocalNeural ? effectiveVoiceUri : undefined,
            fallbackBrowserVoice,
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
              console.error('Read Aloud error:', message)
              setSpeechStatus('idle')
              setSpeechNotice(message)
            },
          },
        )

        // Prefetch OCR for only the single next page when Auto-turn is enabled (skip Tesseract when Vision OCR is active).
        if (autoTurnOverride && !(aiFixOverride && proofreadStatus.visionAvailable)) {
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
      audioPrefs,
      resolveEffectiveVoiceUri,
      ocrLang,
      ocrMode,
      aiFixEnabled,
      proofreadStatus.available,
      proofreadStatus.visionAvailable,
      docKey,
      autoTurnPage,
      viewMode,
      showCoverPage,
      fileFingerprint,
      resolvePageReadableText,
      maybeProofreadOcrText,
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
    if (isLocalNeuralVoiceId(selectedVoiceUri)) {
      // Unlock the persistent HTMLAudioElement synchronously inside the Play tap gesture.
      controller.unlock()
    }
    speakSpreadQueue(spread)
  }, [
    pdfDocument,
    speechSupported,
    isOcrRunning,
    speechStatus,
    spread,
    selectedVoiceUri,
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
      const activeDocKey = docKey || fileFingerprint
      const {
        text: baseText,
        usedOcr,
        usedVision,
        visionFallback,
        visionError,
      } = await resolvePageReadableText(activeDoc, currentPage, {
        ocrLang,
        ocrMode,
        fingerprint: fileFingerprint,
        aiFixOverride: aiFixEnabled,
        docKeyOverride: activeDocKey,
        allowInteractiveOcr: true,
      })

      if (!baseText.trim()) {
        setSpeechNotice(
          ocrMode === 'text-only' ? TEXT_ONLY_EMPTY_NOTICE : EMPTY_OCR_NOTICE,
        )
        return
      }

      let text = baseText
      let aiStatus = usedVision ? 'vision' : 'off'
      const aiError = visionError || ''
      if (usedOcr && !usedVision) {
        const proofreadResult = await maybeProofreadOcrText({
          text: baseText,
          usedOcr: true,
          targetPage: currentPage,
          ocrLangOverride: ocrLang,
          aiFixOverride: aiFixEnabled,
          docKeyOverride: activeDocKey,
        })
        text = proofreadResult.text
        aiStatus = visionFallback
          ? 'vision-error'
          : proofreadResult.aiStatus
      } else if (visionFallback) {
        aiStatus = 'vision-error'
      }

      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text)
      }
      setActivePageSampleText(text)
      setSpeechPreviewChunks(chunkTextForSpeech(text, undefined, { ocrLang }))
      setSpeechPreviewAiStatus(aiStatus)
      setSpeechPreviewAiError(aiError)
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
    maybeProofreadOcrText,
    currentPage,
    docKey,
    fileFingerprint,
    ocrLang,
    ocrMode,
    aiFixEnabled,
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
        setSpeechPreviewAiStatus('off')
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
        setSpeechPreviewAiStatus('off')
        return
      }

      const activeDocKey = docKey || fileFingerprint
      if (aiFixEnabled && proofreadStatus.visionAvailable) {
        const cachedVision = getCachedVisionOcrText(activeDocKey, currentPage)
        if (cachedVision !== undefined) {
          setSpeechPreviewChunks(
            chunkTextForSpeech(cachedVision, undefined, { ocrLang }),
          )
          setSpeechPreviewAiStatus('vision')
          return
        }
      }

      const cachedOcr = getCachedOcrText(
        fileFingerprint,
        ocrLang,
        currentPage,
      )
      if (cachedOcr === undefined) {
        setSpeechPreviewChunks([])
        setSpeechPreviewAiStatus('off')
        setSpeechPreviewAiError('')
        return
      }

      const { text, aiStatus } = await maybeProofreadOcrText({
        text: cachedOcr,
        usedOcr: true,
        targetPage: currentPage,
        ocrLangOverride: ocrLang,
        aiFixOverride: aiFixEnabled,
        docKeyOverride: activeDocKey,
      })
      setSpeechPreviewChunks(chunkTextForSpeech(text, undefined, { ocrLang }))
      setSpeechPreviewAiStatus(aiStatus)
    } catch (error) {
      console.error('Failed to prepare speech preview:', error)
    }
  }, [
    speechPreviewOpen,
    speechStatus,
    getOrExtractPageText,
    maybeProofreadOcrText,
    currentPage,
    docKey,
    fileFingerprint,
    proofreadStatus.visionAvailable,
    ocrLang,
    ocrMode,
    aiFixEnabled,
  ])

  const handleToggleAiFix = useCallback(async () => {
    const nextEnabled = !aiFixEnabled
    setAiFixEnabled(nextEnabled)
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
        aiFixOverride: nextEnabled,
        startChunkIndex: activeSpeechChunkIndexRef.current,
      })
      return
    }

    // Idle: immediately refresh Speech text preview using Vision OCR cache / Vision OCR or Tesseract cache.
    const activeDocKey = docKey || fileFingerprint
    const cachedOcr = getCachedOcrText(fileFingerprint, ocrLang, currentPage)
    const cachedVision = getCachedVisionOcrText(activeDocKey, currentPage)

    if (!nextEnabled) {
      if (cachedOcr !== undefined) {
        setSpeechPreviewChunks(
          chunkTextForSpeech(cachedOcr, undefined, { ocrLang }),
        )
        setSpeechPreviewAiStatus('off')
        setSpeechPreviewAiError('')
        return
      }
      if (cachedVision !== undefined) {
        const activeDoc = pdfDocumentRef.current
        if (activeDoc) {
          try {
            const nativeText = await getOrExtractPageText(
              activeDoc,
              currentPage,
            )
            const garbleCheck = detectGarbledText(nativeText)
            const nativeChunks =
              ocrMode === 'text-only' || !garbleCheck.isGarbled
                ? chunkTextForSpeech(nativeText, undefined, { ocrLang })
                : []
            setSpeechPreviewChunks(nativeChunks)
          } catch {
            setSpeechPreviewChunks([])
          }
        } else {
          setSpeechPreviewChunks([])
        }
      }
      setSpeechPreviewAiStatus('off')
      setSpeechPreviewAiError('')
      return
    }

    if (proofreadStatus.visionAvailable) {
      if (cachedVision !== undefined) {
        setSpeechPreviewChunks(
          chunkTextForSpeech(cachedVision, undefined, { ocrLang }),
        )
        setSpeechPreviewAiStatus('vision')
        setSpeechPreviewAiError('')
        return
      }

      const activeDoc = pdfDocumentRef.current
      if (activeDoc && ocrMode !== 'text-only') {
        try {
          const nativeText = await getOrExtractPageText(activeDoc, currentPage)
          const garbleCheck = detectGarbledText(nativeText)
          const hasUsableNative =
            !garbleCheck.isGarbled &&
            chunkTextForSpeech(nativeText, undefined, { ocrLang }).length > 0
          // Always invoke Vision OCR even when raw Tesseract text is already cached for this page.
          const needsOcr =
            ocrMode === 'always' || !hasUsableNative || cachedOcr !== undefined

          if (needsOcr) {
            if (ocrAbortControllerRef.current) {
              ocrAbortControllerRef.current.abort()
            }
            const visionController = new AbortController()
            ocrAbortControllerRef.current = visionController
            setIsOcrRunning(true)
            setOcrProgress({
              page: currentPage,
              progress: 0.5,
              reason: 'vision',
            })
            setSpeechPreviewAiStatus('pending')
            setSpeechPreviewAiError('')
            let visionResult
            try {
              visionResult = await visionOcrPdfPage(activeDoc, currentPage, {
                docKey: activeDocKey,
                lang: ocrLang,
                signal: visionController.signal,
              })
            } finally {
              setIsOcrRunning(false)
            }
            if (!visionResult.fallback && visionResult.text.trim()) {
              setActivePageSampleText(visionResult.text)
              setSpeechPreviewChunks(
                chunkTextForSpeech(visionResult.text, undefined, { ocrLang }),
              )
              setSpeechPreviewAiStatus('vision')
              setSpeechPreviewAiError('')
              return
            }
            const errorLabel = visionResult.status
              ? `AI Vision error (${visionResult.status})${visionResult.error ? `: ${visionResult.error}` : ''}`
              : `AI Vision error${visionResult.error ? `: ${visionResult.error}` : ''}`
            setSpeechPreviewAiError(errorLabel)
            // Vision failed: fall back to cached Tesseract (+ text proofread if available) while keeping error visible.
            if (cachedOcr !== undefined) {
              const { text } = await maybeProofreadOcrText({
                text: cachedOcr,
                usedOcr: true,
                targetPage: currentPage,
                ocrLangOverride: ocrLang,
                aiFixOverride: true,
                docKeyOverride: activeDocKey,
              })
              setSpeechPreviewChunks(
                chunkTextForSpeech(text, undefined, { ocrLang }),
              )
            }
            setSpeechPreviewAiStatus('vision-error')
            return
          }
        } catch (error) {
          if (error?.name === 'AbortError') {
            return
          }
          console.error('Vision OCR toggle failed:', error)
          setSpeechPreviewAiError(
            `AI Vision error: ${error?.message || 'Unexpected error'}`,
          )
          setSpeechPreviewAiStatus('vision-error')
          return
        }
      }
    }

    if (cachedOcr === undefined) {
      return
    }

    try {
      const { text, aiStatus } = await maybeProofreadOcrText({
        text: cachedOcr,
        usedOcr: true,
        targetPage: currentPage,
        ocrLangOverride: ocrLang,
        aiFixOverride: true,
        docKeyOverride: activeDocKey,
      })
      setSpeechPreviewChunks(chunkTextForSpeech(text, undefined, { ocrLang }))
      setSpeechPreviewAiStatus(aiStatus)
    } catch (error) {
      console.error('AI proofread toggle failed:', error)
      setSpeechPreviewChunks(
        chunkTextForSpeech(cachedOcr, undefined, { ocrLang }),
      )
      setSpeechPreviewAiStatus('fallback')
    }
  }, [
    aiFixEnabled,
    speechStatus,
    numPages,
    viewMode,
    showCoverPage,
    speakSpreadQueue,
    fileFingerprint,
    ocrLang,
    ocrMode,
    currentPage,
    docKey,
    proofreadStatus.visionAvailable,
    getOrExtractPageText,
    maybeProofreadOcrText,
  ])

  const handleSpeechRateChange = useCallback(
    (nextRate) => {
      const nextPrefs = saveAudioPref(activeAudioBucket, { uiRate: nextRate })
      setAudioPrefs(nextPrefs)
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
    [
      activeAudioBucket,
      speechStatus,
      numPages,
      viewMode,
      showCoverPage,
      speakSpreadQueue,
    ],
  )

  const handleVoiceChange = useCallback(
    (nextVoiceUri) => {
      const targetBucket = ocrLang === 'eng' ? 'en' : activeAudioBucket

      setSessionVoiceByBucket((prev) => ({
        ...prev,
        [targetBucket]: nextVoiceUri,
      }))

      let nextVoiceName = ''
      if (isLocalNeuralVoiceId(nextVoiceUri)) {
        nextVoiceName = nextVoiceUri
      } else if (nextVoiceUri) {
        const matched = speechVoices.find(
          (item) => item.voiceURI === nextVoiceUri,
        )
        nextVoiceName = matched ? matched.name : ''
      }
      const nextPrefs = saveAudioPref(targetBucket, {
        voiceName: nextVoiceName,
      })
      setAudioPrefs(nextPrefs)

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
        if (isLocalNeuralVoiceId(nextVoiceUri)) {
          getSpeechController().unlock()
        }
        speakSpreadQueue(remainingInSpread, {
          voiceUriOverride: nextVoiceUri,
          startChunkIndex: activeSpeechChunkIndexRef.current,
        })
      }
    },
    [
      ocrLang,
      speechVoices,
      activeAudioBucket,
      speechStatus,
      numPages,
      viewMode,
      showCoverPage,
      getSpeechController,
      speakSpreadQueue,
    ],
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
    isHoveringReadControlsRef.current = false
    isMobileOverlayOpenRef.current = false
    setSidebarOpen(false)
    setMobileToolsOpen(false)
    setMobileAudioSheetOpen(false)
    setReadControlsVisible(true)
    readControlsVisibleRef.current = true
    setIsFullscreen(true)
    if (readHideTimerRef.current !== null) {
      window.clearTimeout(readHideTimerRef.current)
      readHideTimerRef.current = null
    }
    // Start the auto-hide timer immediately on entry (touch devices never emit mousemove).
    readHideTimerRef.current = window.setTimeout(() => {
      readHideTimerRef.current = null
      if (
        !isFullscreenRef.current ||
        isHoveringReadControlsRef.current ||
        isMobileOverlayOpenRef.current
      ) {
        return
      }
      readControlsVisibleRef.current = false
      setReadControlsVisible(false)
    }, READ_MODE_HIDE_DELAY_MS)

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
    isHoveringReadControlsRef.current = false
    if (readHideTimerRef.current !== null) {
      window.clearTimeout(readHideTimerRef.current)
      readHideTimerRef.current = null
    }
    readControlsVisibleRef.current = true
    setReadControlsVisible(true)
    setMobileToolsOpen(false)
    setMobileAudioSheetOpen(false)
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

  const clearReadHideTimer = useCallback(() => {
    if (readHideTimerRef.current !== null) {
      window.clearTimeout(readHideTimerRef.current)
      readHideTimerRef.current = null
    }
  }, [])

  const scheduleReadHide = useCallback(
    (delayMs = READ_MODE_HIDE_DELAY_MS) => {
      clearReadHideTimer()
      if (
        !isFullscreenRef.current ||
        isHoveringReadControlsRef.current ||
        isMobileOverlayOpenRef.current
      ) {
        return
      }
      readHideTimerRef.current = window.setTimeout(() => {
        readHideTimerRef.current = null
        if (
          !isFullscreenRef.current ||
          isHoveringReadControlsRef.current ||
          isMobileOverlayOpenRef.current
        ) {
          return
        }
        readControlsVisibleRef.current = false
        setReadControlsVisible(false)
      }, delayMs)
    },
    [clearReadHideTimer],
  )

  const revealReadControls = useCallback(
    (delayMs = READ_MODE_HIDE_DELAY_MS) => {
      readControlsVisibleRef.current = true
      setReadControlsVisible(true)
      scheduleReadHide(delayMs)
    },
    [scheduleReadHide],
  )

  const hideReadControlsNow = useCallback(() => {
    clearReadHideTimer()
    readControlsVisibleRef.current = false
    setReadControlsVisible(false)
  }, [clearReadHideTimer])

  const toggleReadControls = useCallback(() => {
    if (!isFullscreenRef.current) {
      return
    }
    if (readControlsVisibleRef.current) {
      hideReadControlsNow()
    } else {
      revealReadControls(READ_MODE_TAP_REVEAL_DELAY_MS)
    }
  }, [hideReadControlsNow, revealReadControls])

  const handleReadControlsPointerEnter = useCallback(
    (event) => {
      if (!supportsFineHover() || event?.pointerType !== 'mouse') {
        return
      }
      isHoveringReadControlsRef.current = true
      clearReadHideTimer()
      readControlsVisibleRef.current = true
      setReadControlsVisible(true)
    },
    [clearReadHideTimer],
  )

  const handleReadControlsPointerLeave = useCallback(
    (event) => {
      if (!supportsFineHover() || event?.pointerType !== 'mouse') {
        return
      }
      isHoveringReadControlsRef.current = false
      scheduleReadHide(READ_MODE_HIDE_DELAY_MS)
    },
    [scheduleReadHide],
  )

  const isMobileOverlayOpen =
    isMobileScreen && (sidebarOpen || mobileToolsOpen || mobileAudioSheetOpen)
  const effectiveReadControlsVisible =
    readControlsVisible || isMobileOverlayOpen

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return undefined
    }
    const mql = window.matchMedia('(max-width: 767px)')
    const onChange = (event) => setIsMobileScreen(event.matches)
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange)
      return () => mql.removeEventListener('change', onChange)
    }
    mql.addListener(onChange)
    return () => mql.removeListener(onChange)
  }, [])

  useEffect(() => {
    const wasOpen = prevMobileOverlayOpenRef.current
    isMobileOverlayOpenRef.current = isMobileOverlayOpen
    prevMobileOverlayOpenRef.current = isMobileOverlayOpen

    if (!isFullscreen) {
      return
    }
    if (isMobileOverlayOpen) {
      clearReadHideTimer()
      readControlsVisibleRef.current = true
    } else if (wasOpen) {
      scheduleReadHide(READ_MODE_HIDE_DELAY_MS)
    }
  }, [
    isFullscreen,
    isMobileOverlayOpen,
    clearReadHideTimer,
    scheduleReadHide,
  ])

  useEffect(() => () => clearReadHideTimer(), [clearReadHideTimer])

  const handlePageChange = useCallback(
    (nextPage) => {
      if (!numPages) {
        return
      }
      const clamped = Math.min(Math.max(nextPage, 1), numPages)
      if (clamped !== currentPage) {
        stopSpeech({ clearNotice: true })
        setSpeechPreviewChunks([])
        setSpeechPreviewAiStatus('off')
        setSpeechPreviewAiError('')
      }
      if (clamped === 1) {
        setResumeBanner(null)
      }
      setCurrentPage(clamped)
    },
    [numPages, currentPage, stopSpeech],
  )

  const handleSidebarSelectPage = useCallback(
    (nextPage) => {
      handlePageChange(nextPage)
      if (isMobileViewport()) {
        setSidebarOpen(false)
      }
    },
    [handlePageChange],
  )

  const handleToggleBookmark = useCallback(() => {
    if (!docKey || !numPages) {
      return
    }
    const result = toggleBookmark(docKey, currentPage, numPages)
    setBookmarks(result.bookmarks)
  }, [docKey, currentPage, numPages])

  const handleUpdateBookmarkLabel = useCallback(
    (bookmarkId, label) => {
      if (!docKey || !numPages) {
        return
      }
      setBookmarks(updateBookmarkLabel(docKey, bookmarkId, label, numPages))
    },
    [docKey, numPages],
  )

  const handleDeleteBookmark = useCallback(
    (bookmarkId) => {
      if (!docKey || !numPages) {
        return
      }
      setBookmarks(removeBookmark(docKey, bookmarkId, numPages))
    },
    [docKey, numPages],
  )

  const handleCycleMarginCrop = useCallback(() => {
    setMarginCrop((prev) => {
      const idx = MARGIN_CROP_OPTIONS.findIndex((item) => item.id === prev)
      const nextIdx = (idx + 1) % MARGIN_CROP_OPTIONS.length
      return MARGIN_CROP_OPTIONS[nextIdx].id
    })
  }, [])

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

  // Keyboard shortcuts: Arrow/j/k navigation, b bookmark, f fullscreen, Space play/pause.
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

      if (event.key === 'b' || event.key === 'B') {
        event.preventDefault()
        handleToggleBookmark()
        return
      }

      if (event.code === 'Space' || event.key === ' ') {
        const targetEl = event.target instanceof HTMLElement ? event.target : null
        if (targetEl?.closest?.('button, [role="button"], a')) {
          return
        }
        if (speechSupported && !isOcrRunning) {
          event.preventDefault()
          handleSpeechTogglePlay()
        }
        return
      }

      if (
        event.key === 'ArrowLeft' ||
        event.key === 'PageUp' ||
        event.key === 'k' ||
        event.key === 'K'
      ) {
        event.preventDefault()
        handlePrevSpread()
      } else if (
        event.key === 'ArrowRight' ||
        event.key === 'PageDown' ||
        event.key === 'j' ||
        event.key === 'J'
      ) {
        event.preventDefault()
        handleNextSpread()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    pdfDocument,
    speechSupported,
    isOcrRunning,
    enterFullscreen,
    exitFullscreen,
    handlePrevSpread,
    handleNextSpread,
    handleToggleBookmark,
    handleSpeechTogglePlay,
  ])

  const openFile = useCallback(
    async (file) => {
      if (!file) {
        return
      }

      // Flush any pending save for the previous document before replacing state.
      if (docStateSaveTimerRef.current !== null) {
        window.clearTimeout(docStateSaveTimerRef.current)
        docStateSaveTimerRef.current = null
      }
      const pending = latestDocStateRef.current
      if (pending?.docKey && docStateHydratedRef.current === pending.docKey) {
        saveDocState(pending.docKey, pending.state)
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

        const nextDocKey = getDocumentKey(loaded.pdfDocument, {
          name: file.name,
          size: file.size || loaded.bytes.byteLength,
        })
        const savedState = loadDocState(nextDocKey, loaded.numPages)
        const savedBookmarks = loadBookmarks(nextDocKey, loaded.numPages)

        const mobile = isMobileViewport()
        const restoredPage = savedState ? savedState.page : 1
        const restoredViewMode = mobile
          ? 'single'
          : savedState
            ? savedState.viewMode
            : viewMode
        const restoredFitMode = mobile
          ? 'fit-width'
          : savedState
            ? savedState.fitMode
            : 'fit-page'
        const restoredOcrMode = savedState
          ? savedState.ocrMode
          : loadDefaultOcrMode()
        const restoredOcrLang = savedState
          ? savedState.ocrLang
          : loadDefaultOcrLang()
        const restoredMarginCrop = savedState ? savedState.marginCrop : 'off'

        docStateHydratedRef.current = nextDocKey
        latestDocStateRef.current = {
          docKey: nextDocKey,
          state: {
            page: restoredPage,
            viewMode: restoredViewMode,
            fitMode: restoredFitMode,
            ocrMode: restoredOcrMode,
            ocrLang: restoredOcrLang,
            marginCrop: restoredMarginCrop,
          },
        }

        // Keep raw PDF bytes in state so later organize/annotate tools can modify them cleanly.
        setPdfBytes(loaded.bytes)
        setPdfDocument(loaded.pdfDocument)
        setDocKey(nextDocKey)
        setFileName(file.name)
        setFileFingerprint(
          `${file.name}:${loaded.bytes.byteLength}:${loaded.numPages}`,
        )
        setNumPages(loaded.numPages)
        setCurrentPage(restoredPage)
        setViewMode(restoredViewMode)
        setFitMode(restoredFitMode)
        if (mobile) {
          setSidebarOpen(false)
        }
        setOcrMode(restoredOcrMode)
        setOcrLang(restoredOcrLang)
        setMarginCrop(restoredMarginCrop)
        setBookmarks(savedBookmarks)
        setResumeBanner(
          savedState && restoredPage > 1 ? { page: restoredPage } : null,
        )
        setActivePageSampleText('')
        setSpeechPreviewChunks([])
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
    [stopSpeech, viewMode],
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
        isFullscreen
          ? 'fixed inset-0 z-50 h-dvh w-screen md:h-screen'
          : ''
      }`}
    >
      <div
        className="flex h-dvh flex-col bg-slate-100 text-slate-900 md:h-screen dark:bg-slate-950 dark:text-slate-100"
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

        <Toolbar
          fileName={fileName}
          hasDocument={Boolean(pdfDocument)}
          currentPage={currentPage}
          numPages={numPages}
          spread={spread}
          viewMode={viewMode}
          showCoverPage={showCoverPage}
          fitMode={fitMode}
          marginCrop={marginCrop}
          scale={scale}
          sidebarOpen={sidebarOpen}
          isFullscreen={isFullscreen}
          readControlsVisible={effectiveReadControlsVisible}
          mobileToolsOpen={mobileToolsOpen}
          mobileAudioSheetOpen={mobileAudioSheetOpen}
          onMobileToolsOpenChange={setMobileToolsOpen}
          onMobileAudioSheetOpenChange={setMobileAudioSheetOpen}
          onControlsPointerEnter={handleReadControlsPointerEnter}
          onControlsPointerLeave={handleReadControlsPointerLeave}
          onControlsActivity={() => {
            if (isFullscreen) {
              revealReadControls(READ_MODE_HIDE_DELAY_MS)
            }
          }}
          isCurrentPageBookmarked={isCurrentPageBookmarked}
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
          localTtsStatus={localTtsStatus}
          selectedVoiceUri={selectedVoiceUri}
          speechRate={speechRate}
          activeAudioBucket={activeAudioBucket}
          autoTurnPage={autoTurnPage}
          speechPage={speechPage}
          speechChunkIndex={speechChunkIndex}
          speechChunkTotal={speechChunkTotal}
          speechNotice={speechNotice}
          ocrLang={ocrLang}
          ocrMode={ocrMode}
          proofreadStatus={proofreadStatus}
          aiFixEnabled={aiFixEnabled}
          isProofreading={isProofreading}
          speechPreviewAiStatus={speechPreviewAiStatus}
          speechPreviewAiError={speechPreviewAiError}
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
          onToggleBookmark={handleToggleBookmark}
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
          onChangeMarginCrop={setMarginCrop}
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
          onToggleAiFix={handleToggleAiFix}
          onToggleAutoTurn={() => setAutoTurnPage((prev) => !prev)}
          onCopyPageText={handleCopyPageText}
          onToggleSpeechPreview={handleToggleSpeechPreview}
          onDismissSpeechNotice={() => setSpeechNotice('')}
          onEnterFullscreen={enterFullscreen}
          onExitFullscreen={exitFullscreen}
          onToggleTheme={() =>
            setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))
          }
        />

        <div className="flex min-h-0 flex-1">
          {(!isFullscreen || isMobileScreen) && (
            <ThumbnailSidebar
              isOpen={sidebarOpen}
              activeTab={sidebarTab}
              onTabChange={setSidebarTab}
              pdfDocument={pdfDocument}
              numPages={numPages}
              currentPage={currentPage}
              spread={spread}
              bookmarks={bookmarks}
              onSelectPage={handleSidebarSelectPage}
              onToggleBookmark={handleToggleBookmark}
              onUpdateBookmarkLabel={handleUpdateBookmarkLabel}
              onDeleteBookmark={handleDeleteBookmark}
              onClose={() => setSidebarOpen(false)}
            />
          )}

          <PdfCanvasView
            pdfDocument={pdfDocument}
            numPages={numPages}
            currentPage={currentPage}
            viewMode={viewMode}
            showCoverPage={showCoverPage}
            fitMode={fitMode}
            marginCrop={marginCrop}
            scale={scale}
            isFullscreen={isFullscreen}
            controlsVisible={effectiveReadControlsVisible}
            onRevealControls={() => revealReadControls(READ_MODE_HIDE_DELAY_MS)}
            onToggleControls={toggleReadControls}
            onControlsPointerEnter={handleReadControlsPointerEnter}
            onControlsPointerLeave={handleReadControlsPointerLeave}
            hasMobileBottomBar={Boolean(pdfDocument) && !isFullscreen}
            pageMatchCounts={pageMatchCounts}
            resumeBanner={resumeBanner}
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
            onCycleMarginCrop={handleCycleMarginCrop}
            onZoomIn={handleZoomIn}
            onZoomOut={handleZoomOut}
            onGoToFirstPage={() => handlePageChange(1)}
            onDismissResumeBanner={() => setResumeBanner(null)}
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
