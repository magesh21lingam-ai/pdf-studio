import { useEffect, useRef, useState } from 'react'
import {
  BookOpen,
  Bookmark,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Crop,
  FileText,
  FolderOpen,
  Maximize,
  Maximize2,
  Minimize2,
  Moon,
  MoveHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Search,
  SlidersHorizontal,
  Square,
  Sun,
  Volume2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { OCR_LANGUAGE_OPTIONS, OCR_MODE_OPTIONS } from '../lib/pdfOcr'
import {
  formatVoiceLabel,
  partitionVoicesForSelector,
} from '../lib/pdfSpeech'
import { MARGIN_CROP_OPTIONS } from '../lib/readerStorage'

const SPEECH_RATES = [0.75, 0.9, 1, 1.15, 1.25, 1.35, 1.5, 1.75, 2]

const HEALTH_BADGES = {
  checking: {
    dot: 'bg-amber-400',
    text: 'text-slate-500 dark:text-slate-400',
    label: 'API checking...',
  },
  online: {
    dot: 'bg-emerald-500',
    text: 'text-emerald-700 dark:text-emerald-400',
    label: 'API ok',
  },
  offline: {
    dot: 'bg-rose-400',
    text: 'text-slate-500 dark:text-slate-400',
    label: 'API offline',
  },
}

function Toolbar({
  fileName,
  hasDocument,
  currentPage,
  numPages,
  spread,
  viewMode,
  showCoverPage,
  fitMode,
  marginCrop,
  scale,
  sidebarOpen,
  isFullscreen = false,
  readControlsVisible = true,
  mobileToolsOpen = false,
  mobileAudioSheetOpen = false,
  onMobileToolsOpenChange,
  onMobileAudioSheetOpenChange,
  onControlsPointerEnter,
  onControlsPointerLeave,
  onControlsActivity,
  isCurrentPageBookmarked,
  searchQuery,
  matchCount,
  activeMatchIndex,
  isSearching,
  isScannedNoText,
  speechSupported,
  speechPanelOpen,
  speechStatus,
  speechVoices,
  localTtsStatus,
  selectedVoiceUri,
  speechRate,
  activeAudioBucket,
  autoTurnPage,
  speechPage,
  speechChunkIndex,
  speechChunkTotal,
  speechNotice,
  ocrLang,
  ocrMode,
  proofreadStatus,
  aiFixEnabled,
  isProofreading,
  speechPreviewAiStatus,
  speechPreviewAiError,
  isOcrRunning,
  ocrProgress,
  copiedSuccess,
  speechPreviewOpen,
  speechPreviewChunks,
  healthStatus,
  theme,
  onToggleSidebar,
  onRequestOpenFile,
  onPageChange,
  onPrevSpread,
  onNextSpread,
  onToggleBookmark,
  onViewModeChange,
  onToggleCoverPage,
  onZoomIn,
  onZoomOut,
  onFitPage,
  onFitWidth,
  onChangeMarginCrop,
  onSearchChange,
  onPrevMatch,
  onNextMatch,
  onToggleSpeechPanel,
  onSpeechTogglePlay,
  onSpeechStop,
  onSelectVoice,
  onChangeSpeechRate,
  onChangeOcrLang,
  onChangeOcrMode,
  onToggleAiFix,
  onToggleAutoTurn,
  onCopyPageText,
  onToggleSpeechPreview,
  onDismissSpeechNotice,
  onEnterFullscreen,
  onExitFullscreen,
  onToggleTheme,
}) {
  const pageInputRef = useRef(null)
  const mobilePageInputRef = useRef(null)
  const [isEditingPage, setIsEditingPage] = useState(false)
  const [mobileEditingPage, setMobileEditingPage] = useState(false)
  const [pageDraft, setPageDraft] = useState(String(currentPage))

  useEffect(() => {
    if (isEditingPage && pageInputRef.current) {
      pageInputRef.current.select()
    }
  }, [isEditingPage])

  useEffect(() => {
    if (mobileEditingPage && mobilePageInputRef.current) {
      mobilePageInputRef.current.select()
    }
  }, [mobileEditingPage])

  useEffect(() => {
    if (!mobileAudioSheetOpen && !mobileToolsOpen) {
      return undefined
    }
    function handleEscape(event) {
      if (event.key === 'Escape') {
        if (mobileAudioSheetOpen) {
          onMobileAudioSheetOpenChange?.(false)
        } else if (mobileToolsOpen) {
          onMobileToolsOpenChange?.(false)
        }
      }
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [
    mobileAudioSheetOpen,
    mobileToolsOpen,
    onMobileAudioSheetOpenChange,
    onMobileToolsOpenChange,
  ])

  function handlePageFocus() {
    setPageDraft(String(currentPage))
    setIsEditingPage(true)
  }

  function commitPageInput() {
    if (!isEditingPage) {
      return
    }
    setIsEditingPage(false)
    if (!hasDocument) {
      return
    }
    const trimmed = pageDraft.trim()
    if (!/^\d+$/.test(trimmed)) {
      return
    }
    const parsed = Number.parseInt(trimmed, 10)
    const clamped = Math.min(Math.max(parsed, 1), numPages)
    onPageChange(clamped)
  }

  function handleMobilePageOpen() {
    if (!hasDocument) {
      return
    }
    setPageDraft(String(currentPage))
    setMobileEditingPage(true)
  }

  function commitMobilePageInput() {
    if (!mobileEditingPage) {
      return
    }
    setMobileEditingPage(false)
    if (!hasDocument) {
      return
    }
    const trimmed = pageDraft.trim()
    if (!/^\d+$/.test(trimmed)) {
      return
    }
    const parsed = Number.parseInt(trimmed, 10)
    const clamped = Math.min(Math.max(parsed, 1), numPages)
    onPageChange(clamped)
  }

  function handleMobilePageKeyDown(event) {
    if (event.key === 'Enter') {
      event.preventDefault()
      commitMobilePageInput()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setMobileEditingPage(false)
    }
  }

  function handlePageKeyDown(event) {
    if (event.key === 'Enter') {
      event.preventDefault()
      commitPageInput()
      event.currentTarget.blur()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setIsEditingPage(false)
      event.currentTarget.blur()
    }
  }

  const trimmedQuery = searchQuery.trim()
  const parsedJumpPage =
    hasDocument && /^\d+$/.test(trimmedQuery)
      ? Number.parseInt(trimmedQuery, 10)
      : null
  const jumpPage =
    parsedJumpPage !== null && parsedJumpPage >= 1 && parsedJumpPage <= numPages
      ? parsedJumpPage
      : null

  function handleSearchKeyDown(event) {
    if (event.key === 'Enter') {
      event.preventDefault()
      if (matchCount === 0 && jumpPage !== null) {
        onPageChange(jumpPage)
        return
      }
      if (event.shiftKey) {
        onPrevMatch()
      } else {
        onNextMatch()
      }
    } else if (event.key === 'Escape' && searchQuery) {
      onSearchChange('')
    }
  }

  const zoomPercent = Math.round(scale * 100)
  const hasQuery = searchQuery.trim().length > 0
  const badge = HEALTH_BADGES[healthStatus] || HEALTH_BADGES.checking
  const canGoPrev = hasDocument && spread.length > 0 && spread[0] > 1
  const canGoNext =
    hasDocument && spread.length > 0 && spread[spread.length - 1] < numPages
  const spreadLabel =
    spread.length === 2 ? `${spread[0]}–${spread[1]}` : String(currentPage)
  const showSpeechBar =
    hasDocument &&
    (speechPanelOpen ||
      speechStatus !== 'idle' ||
      isOcrRunning ||
      Boolean(speechNotice))
  const { tamilVoices, englishVoices } =
    partitionVoicesForSelector(speechVoices)
  const hasAiCapability = Boolean(
    proofreadStatus?.available || proofreadStatus?.visionAvailable,
  )
  const aiFixActive = aiFixEnabled && hasAiCapability
  const backendVoices =
    localTtsStatus?.available && Array.isArray(localTtsStatus.voices)
      ? localTtsStatus.voices
      : []
  const localNeuralVoices = backendVoices
    .filter(
      (voice) =>
        voice?.id?.startsWith('indic-tiny:') ||
        voice?.group === 'local_neural',
    )
    .sort((a, b) => {
      if (a.id === 'indic-tiny:male') return -1
      if (b.id === 'indic-tiny:male') return 1
      return 0
    })

  const voiceOptions = (
    <>
      {localNeuralVoices.length === 0 && (
        <option value="">Auto (Browser Fallback)</option>
      )}
      {localNeuralVoices.length > 0 && (
        <optgroup label="Local Neural · Default (Offline)">
          {localNeuralVoices.map((voice) => (
            <option key={voice.id} value={voice.id}>
              {voice.label}
            </option>
          ))}
        </optgroup>
      )}
      {tamilVoices.length > 0 && (
        <optgroup label="Tamil Voices (Browser)">
          {tamilVoices.map((voice) => (
            <option key={voice.voiceURI} value={voice.voiceURI}>
              {formatVoiceLabel(voice)}
            </option>
          ))}
        </optgroup>
      )}
      {englishVoices.length > 0 && (
        <optgroup label="English Voices">
          {englishVoices.map((voice) => (
            <option key={voice.voiceURI} value={voice.voiceURI}>
              {formatVoiceLabel(voice)}
            </option>
          ))}
        </optgroup>
      )}
      {localNeuralVoices.length > 0 && (
        <option value="">Auto (Browser Fallback)</option>
      )}
    </>
  )

  const speechPreviewAiSuffix =
    speechPreviewAiStatus === 'vision'
      ? ' · AI Vision'
      : speechPreviewAiStatus === 'vision-error'
        ? ` · ${speechPreviewAiError || 'AI Vision error'} · using Tesseract`
        : speechPreviewAiStatus === 'fixed'
          ? ' · AI fixed'
          : speechPreviewAiStatus === 'fallback'
            ? ' · AI fallback'
            : speechPreviewAiStatus === 'pending'
              ? ' · AI fixing...'
              : ''

  const mobileStatusLabel = isOcrRunning
    ? ocrProgress.reason === 'vision'
      ? 'AI Vision'
      : `OCR ${Math.round((ocrProgress.progress || 0) * 100)}%`
    : speechStatus !== 'idle'
      ? `p. ${speechPage} · ${speechChunkIndex + 1}/${speechChunkTotal}`
      : speechPreviewAiStatus === 'vision'
        ? 'AI Vision'
        : speechPreviewAiStatus === 'vision-error'
          ? 'Vision err'
          : `p. ${currentPage}`

  const mobileTopBarContent = (
    <>
      <div className="flex h-12 items-center justify-between gap-1.5 px-2">
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => {
              onMobileToolsOpenChange?.(false)
              onMobileAudioSheetOpenChange?.(false)
              onToggleSidebar()
            }}
            aria-label={
              sidebarOpen ? 'Hide pages sidebar' : 'Show pages sidebar'
            }
            aria-pressed={sidebarOpen}
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            {sidebarOpen ? (
              <PanelLeftClose className="h-4 w-4" />
            ) : (
              <PanelLeftOpen className="h-4 w-4" />
            )}
          </button>

          {isFullscreen ? (
            <button
              type="button"
              onClick={onExitFullscreen}
              aria-label="Exit Read Mode"
              className="inline-flex h-9 cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-slate-100 px-2.5 text-xs font-medium text-slate-800 transition hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
            >
              <Minimize2 className="h-3.5 w-3.5" />
              <span>Exit</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onRequestOpenFile}
              aria-label="Open PDF"
              className="inline-flex h-9 cursor-pointer items-center gap-1 rounded-md bg-indigo-600 px-2.5 text-xs font-medium text-white shadow-xs transition hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span>Open</span>
            </button>
          )}
        </div>

        <div className="flex min-w-0 flex-1 items-center justify-center px-1">
          {hasDocument ? (
            mobileEditingPage ? (
              <div className="flex items-center gap-1 rounded-md border border-indigo-400 bg-white px-2 py-0.5 text-xs dark:border-indigo-500 dark:bg-slate-950">
                <input
                  ref={mobilePageInputRef}
                  type="text"
                  inputMode="numeric"
                  aria-label="Jump to page"
                  value={pageDraft}
                  onChange={(event) => {
                    onControlsActivity?.()
                    setPageDraft(event.target.value)
                  }}
                  onBlur={commitMobilePageInput}
                  onKeyDown={handleMobilePageKeyDown}
                  className="w-11 bg-transparent text-center font-medium tabular-nums text-slate-900 focus:outline-none dark:text-slate-100"
                />
                <span className="tabular-nums text-slate-500 dark:text-slate-400">
                  / {numPages}
                </span>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleMobilePageOpen}
                aria-label="Tap to jump to page"
                className="inline-flex h-9 max-w-full cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium tabular-nums text-slate-800 transition hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                <span className="truncate">
                  {spreadLabel} / {numPages}
                </span>
              </button>
            )
          ) : (
            <div className="flex items-center gap-1.5 font-semibold tracking-tight">
              <FileText className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              <span className="text-sm">PDF Studio</span>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={
              theme === 'dark'
                ? 'Switch to light theme'
                : 'Switch to dark theme'
            }
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            {theme === 'dark' ? (
              <Sun className="h-4 w-4 text-amber-400" />
            ) : (
              <Moon className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !mobileToolsOpen
              if (next) {
                onMobileAudioSheetOpenChange?.(false)
              }
              onMobileToolsOpenChange?.(next)
            }}
            aria-label="Reader tools"
            aria-expanded={mobileToolsOpen}
            className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-md border transition ${
              mobileToolsOpen
                ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-950/60 dark:text-indigo-300'
                : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            {mobileToolsOpen ? (
              <X className="h-4 w-4" />
            ) : (
              <SlidersHorizontal className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      {mobileToolsOpen && (
        <div className="space-y-2.5 border-t border-slate-200 bg-slate-50 px-3 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-800">
            <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <input
              type="text"
              aria-label="Search document"
              placeholder="Search or type page #..."
              disabled={!hasDocument}
              value={searchQuery}
              onChange={(event) => onSearchChange(event.target.value)}
              onKeyDown={handleSearchKeyDown}
              className="min-w-0 flex-1 bg-transparent text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none disabled:cursor-not-allowed dark:text-slate-100 dark:placeholder:text-slate-500"
            />
            {hasQuery && (
              <>
                {isSearching ? (
                  <span className="shrink-0 text-[11px] tabular-nums text-slate-500">
                    ...
                  </span>
                ) : matchCount > 0 ? (
                  <span className="shrink-0 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                    {activeMatchIndex + 1}/{matchCount}
                  </span>
                ) : isScannedNoText ? (
                  <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
                    Scanned
                  </span>
                ) : (
                  <span className="shrink-0 text-[11px] tabular-nums text-slate-500">
                    0/0
                  </span>
                )}
                {jumpPage !== null && (
                  <button
                    type="button"
                    onClick={() => {
                      onPageChange(jumpPage)
                      onMobileToolsOpenChange?.(false)
                    }}
                    className="shrink-0 cursor-pointer rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] font-medium text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300"
                  >
                    p. {jumpPage}
                  </button>
                )}
                <button
                  type="button"
                  disabled={matchCount === 0}
                  onClick={onPrevMatch}
                  aria-label="Previous match"
                  className="rounded p-1 text-slate-600 disabled:opacity-40 dark:text-slate-300"
                >
                  <ChevronUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={matchCount === 0}
                  onClick={onNextMatch}
                  aria-label="Next match"
                  className="rounded p-1 text-slate-600 disabled:opacity-40 dark:text-slate-300"
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  aria-label="Clear search"
                  className="rounded p-1 text-slate-400"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-0.5 rounded-md border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-800">
              <button
                type="button"
                disabled={!hasDocument}
                onClick={onZoomOut}
                aria-label="Zoom out"
                className="rounded p-1.5 text-slate-600 disabled:opacity-40 dark:text-slate-300"
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <span className="min-w-10 text-center text-xs font-medium tabular-nums text-slate-700 dark:text-slate-200">
                {hasDocument ? `${zoomPercent}%` : '100%'}
              </span>
              <button
                type="button"
                disabled={!hasDocument}
                onClick={onZoomIn}
                aria-label="Zoom in"
                className="rounded p-1.5 text-slate-600 disabled:opacity-40 dark:text-slate-300"
              >
                <ZoomIn className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={!hasDocument}
                onClick={() => {
                  onFitWidth()
                  onMobileToolsOpenChange?.(false)
                }}
                aria-pressed={fitMode === 'fit-width'}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1.5 text-xs font-medium disabled:opacity-40 ${
                  fitMode === 'fit-width' && hasDocument
                    ? 'border-indigo-600 bg-indigo-600 text-white dark:border-indigo-500 dark:bg-indigo-500'
                    : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                }`}
              >
                <MoveHorizontal className="h-3.5 w-3.5" />
                <span>Fit Width</span>
              </button>

              <button
                type="button"
                disabled={!hasDocument}
                onClick={() => {
                  onFitPage()
                  onMobileToolsOpenChange?.(false)
                }}
                aria-pressed={fitMode === 'fit-page'}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1.5 text-xs font-medium disabled:opacity-40 ${
                  fitMode === 'fit-page' && hasDocument
                    ? 'border-indigo-600 bg-indigo-600 text-white dark:border-indigo-500 dark:bg-indigo-500'
                    : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                }`}
              >
                <Maximize className="h-3.5 w-3.5" />
                <span>Fit Screen</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-0.5 rounded-md border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => {
                  onViewModeChange('single')
                  onMobileToolsOpenChange?.(false)
                }}
                aria-pressed={viewMode === 'single'}
                className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs font-medium ${
                  viewMode === 'single'
                    ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                <FileText className="h-3.5 w-3.5" />
                <span>Single</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onViewModeChange('book')
                  onMobileToolsOpenChange?.(false)
                }}
                aria-pressed={viewMode === 'book'}
                className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs font-medium ${
                  viewMode === 'book'
                    ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" />
                <span>Book</span>
              </button>
              {viewMode === 'book' && (
                <button
                  type="button"
                  onClick={onToggleCoverPage}
                  aria-pressed={showCoverPage}
                  className={`cursor-pointer rounded px-2 py-1 text-xs font-medium ${
                    showCoverPage
                      ? 'bg-slate-200 text-slate-900 dark:bg-slate-600 dark:text-white'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  Cover
                </button>
              )}
            </div>

            <label className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
              <Crop className="h-3.5 w-3.5 shrink-0" />
              <select
                aria-label="Margin crop"
                disabled={!hasDocument}
                value={marginCrop}
                onChange={(event) => onChangeMarginCrop(event.target.value)}
                className="bg-transparent text-xs font-medium text-slate-700 focus:outline-none disabled:opacity-40 dark:bg-slate-800 dark:text-slate-200"
              >
                {MARGIN_CROP_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              disabled={!hasDocument}
              onClick={onToggleBookmark}
              aria-pressed={isCurrentPageBookmarked}
              aria-label={
                isCurrentPageBookmarked ? 'Remove bookmark' : 'Bookmark page'
              }
              className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium disabled:opacity-40 ${
                isCurrentPageBookmarked && hasDocument
                  ? 'border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                  : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
              }`}
            >
              <Bookmark
                className={`h-3.5 w-3.5 ${
                  isCurrentPageBookmarked && hasDocument ? 'fill-current' : ''
                }`}
              />
              <span>{isCurrentPageBookmarked ? 'Saved' : 'Mark'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onMobileToolsOpenChange?.(false)
                if (isFullscreen) {
                  onExitFullscreen()
                } else {
                  onEnterFullscreen()
                }
              }}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              {isFullscreen ? (
                <>
                  <Minimize2 className="h-3.5 w-3.5" />
                  <span>Exit Read Mode</span>
                </>
              ) : (
                <>
                  <Maximize2 className="h-3.5 w-3.5" />
                  <span>Read Mode</span>
                </>
              )}
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-slate-200/80 pt-2 text-[11px] dark:border-slate-800">
            <span className="truncate text-slate-500 dark:text-slate-400">
              {fileName || 'No file loaded'}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1.5 font-medium">
              <span className={`h-2 w-2 rounded-full ${badge.dot}`} />
              <span className={badge.text}>{badge.label}</span>
            </span>
          </div>
        </div>
      )}
    </>
  )

  return (
    <>
    {isFullscreen ? (
      /* Mobile Read Mode overlay top bar (< 768px) — auto-hides with bottom bar */
      <div
        onPointerEnter={onControlsPointerEnter}
        onPointerLeave={onControlsPointerLeave}
        onClick={onControlsActivity}
        className={`fixed inset-x-0 top-0 z-30 border-b border-slate-200/90 bg-white/95 pt-[env(safe-area-inset-top)] text-slate-800 shadow-sm backdrop-blur-md transition-opacity duration-300 md:hidden dark:border-slate-800/90 dark:bg-slate-900/95 dark:text-slate-100 ${
          readControlsVisible
            ? 'opacity-100'
            : 'pointer-events-none opacity-0'
        }`}
      >
        {mobileTopBarContent}
      </div>
    ) : (
      <header className="border-b border-slate-200 bg-white text-slate-800 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100">
        {/* Mobile compact single-row top bar (< 768px) */}
        <div className="pt-[env(safe-area-inset-top)] md:hidden">
          {mobileTopBarContent}
        </div>

        {/* Desktop full toolbar (>= 768px) — unchanged */}
        <div className="hidden md:block">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={sidebarOpen ? 'Hide pages sidebar' : 'Show pages sidebar'}
          aria-pressed={sidebarOpen}
          title={sidebarOpen ? 'Hide pages sidebar' : 'Show pages sidebar'}
          className="cursor-pointer rounded-md border border-slate-200 bg-slate-50 p-1.5 text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
        >
          {sidebarOpen ? (
            <PanelLeftClose className="h-4 w-4" />
          ) : (
            <PanelLeftOpen className="h-4 w-4" />
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1.5 font-semibold tracking-tight">
          <FileText className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
          <span className="text-sm">PDF Studio</span>
        </div>

        <button
          type="button"
          onClick={onRequestOpenFile}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white shadow-xs transition hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
        >
          <FolderOpen className="h-3.5 w-3.5" />
          <span>Open</span>
        </button>

        {fileName ? (
          <span
            className="hidden max-w-36 truncate rounded border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-medium text-slate-600 xl:inline dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            title={fileName}
          >
            {fileName}
          </span>
        ) : (
          <span className="hidden text-xs text-slate-400 xl:inline dark:text-slate-500">
            No file loaded
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800">
          <button
            type="button"
            disabled={!canGoPrev}
            onClick={onPrevSpread}
            aria-label="Previous page or spread"
            title="Previous (Left Arrow / PageUp)"
            className="rounded p-1 text-slate-600 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          <div className="flex items-center gap-1 px-1 text-xs">
            <input
              ref={pageInputRef}
              type="text"
              inputMode="numeric"
              aria-label="Go to page"
              title="Type a page number and press Enter"
              disabled={!hasDocument}
              value={hasDocument ? (isEditingPage ? pageDraft : spreadLabel) : '-'}
              onFocus={handlePageFocus}
              onChange={(event) => setPageDraft(event.target.value)}
              onBlur={commitPageInput}
              onKeyDown={handlePageKeyDown}
              className={`rounded border border-slate-300 bg-white px-1.5 py-0.5 text-center font-medium text-slate-800 transition hover:border-indigo-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/25 focus:outline-none disabled:border-transparent disabled:bg-transparent disabled:text-slate-400 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:hover:border-indigo-400 ${
                spread.length === 2 ? 'w-14' : 'w-11'
              }`}
            />
            <span className="tabular-nums text-slate-500 dark:text-slate-400">
              / {hasDocument ? numPages : 0}
            </span>
          </div>

          <button
            type="button"
            disabled={!canGoNext}
            onClick={onNextSpread}
            aria-label="Next page or spread"
            title="Next (Right Arrow / PageDown)"
            className="rounded p-1 text-slate-600 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            <ChevronRight className="h-4 w-4" />
          </button>

          <button
            type="button"
            disabled={!hasDocument}
            onClick={onToggleBookmark}
            aria-label={
              isCurrentPageBookmarked ? 'Remove bookmark' : 'Bookmark page'
            }
            aria-pressed={isCurrentPageBookmarked}
            title={
              isCurrentPageBookmarked
                ? 'Remove bookmark for this page (B)'
                : 'Bookmark this page (B)'
            }
            className={`cursor-pointer rounded p-1 transition disabled:cursor-not-allowed disabled:opacity-40 ${
              isCurrentPageBookmarked && hasDocument
                ? 'bg-amber-100 text-amber-600 hover:bg-amber-200/80 dark:bg-amber-950/70 dark:text-amber-400 dark:hover:bg-amber-900/70'
                : 'text-slate-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            <Bookmark
              className={`h-3.5 w-3.5 ${
                isCurrentPageBookmarked && hasDocument ? 'fill-current' : ''
              }`}
            />
          </button>
        </div>

        <div className="flex items-center gap-0.5 rounded-md border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800">
          <button
            type="button"
            onClick={() => onViewModeChange('single')}
            aria-pressed={viewMode === 'single'}
            title="Single page view"
            className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs font-medium transition ${
              viewMode === 'single'
                ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                : 'text-slate-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Single</span>
          </button>

          <button
            type="button"
            onClick={() => onViewModeChange('book')}
            aria-pressed={viewMode === 'book'}
            title="Two-page book spread view"
            className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs font-medium transition ${
              viewMode === 'book'
                ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                : 'text-slate-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Book</span>
          </button>

          {viewMode === 'book' && (
            <button
              type="button"
              onClick={onToggleCoverPage}
              aria-pressed={showCoverPage}
              title="Show page 1 alone as a cover page"
              className={`cursor-pointer rounded px-2 py-1 text-xs font-medium transition ${
                showCoverPage
                  ? 'bg-slate-200 text-slate-900 dark:bg-slate-600 dark:text-white'
                  : 'text-slate-500 hover:bg-white dark:text-slate-400 dark:hover:bg-slate-700'
              }`}
            >
              Cover
            </button>
          )}
        </div>

        <div className="flex items-center gap-0.5 rounded-md border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800">
          <button
            type="button"
            disabled={!hasDocument}
            onClick={onZoomOut}
            aria-label="Zoom out"
            title="Zoom out"
            className="rounded p-1 text-slate-600 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            <ZoomOut className="h-4 w-4" />
          </button>

          <span className="min-w-11 px-1 text-center text-xs font-medium tabular-nums text-slate-700 dark:text-slate-200">
            {hasDocument ? `${zoomPercent}%` : '100%'}
          </span>

          <button
            type="button"
            disabled={!hasDocument}
            onClick={onZoomIn}
            aria-label="Zoom in"
            title="Zoom in"
            className="rounded p-1 text-slate-600 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            <ZoomIn className="h-4 w-4" />
          </button>

          <button
            type="button"
            disabled={!hasDocument}
            onClick={onFitPage}
            aria-label="Fit screen"
            aria-pressed={fitMode === 'fit-page'}
            title="Fit full page or spread to screen"
            className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
              fitMode === 'fit-page' && hasDocument
                ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                : 'text-slate-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            <Maximize className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Fit Screen</span>
          </button>

          <button
            type="button"
            disabled={!hasDocument}
            onClick={onFitWidth}
            aria-label="Fit width"
            aria-pressed={fitMode === 'fit-width'}
            title="Fit width"
            className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
              fitMode === 'fit-width' && hasDocument
                ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                : 'text-slate-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            <MoveHorizontal className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Fit Width</span>
          </button>

          <label
            className="inline-flex items-center gap-1 rounded border-l border-slate-200 pl-1.5 pr-1 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400"
            title="Display-only margin crop (OCR and text extraction always read the full page)"
          >
            <Crop className="h-3.5 w-3.5 shrink-0" />
            <select
              aria-label="Margin crop"
              disabled={!hasDocument}
              value={marginCrop}
              onChange={(event) => onChangeMarginCrop(event.target.value)}
              className="cursor-pointer rounded bg-transparent py-0.5 text-xs font-medium text-slate-700 focus:outline-none disabled:cursor-not-allowed disabled:opacity-40 dark:bg-slate-800 dark:text-slate-200"
            >
              {MARGIN_CROP_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 dark:border-slate-700 dark:bg-slate-800">
          <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <input
            type="text"
            aria-label="Search document"
            placeholder="Search..."
            disabled={!hasDocument}
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            onKeyDown={handleSearchKeyDown}
            className="w-24 bg-transparent py-1 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none disabled:cursor-not-allowed sm:w-32 dark:text-slate-100 dark:placeholder:text-slate-500"
          />

          {hasQuery && (
            <>
              {isSearching ? (
                <span className="shrink-0 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                  ...
                </span>
              ) : matchCount > 0 ? (
                <span className="shrink-0 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                  {activeMatchIndex + 1}/{matchCount}
                </span>
              ) : isScannedNoText ? (
                <span
                  className="shrink-0 rounded bg-amber-100/80 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/70 dark:text-amber-300"
                  title="No text layer (scanned PDF)"
                >
                  No text layer (scanned PDF)
                </span>
              ) : (
                <span className="shrink-0 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                  0/0
                </span>
              )}

              {jumpPage !== null && (
                <button
                  type="button"
                  onClick={() => onPageChange(jumpPage)}
                  title={`Jump directly to page ${jumpPage}`}
                  className="shrink-0 cursor-pointer rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] font-medium text-indigo-700 transition hover:bg-indigo-100 dark:bg-indigo-950/70 dark:text-indigo-300 dark:hover:bg-indigo-900/70"
                >
                  Go to p. {jumpPage}
                </button>
              )}

              <button
                type="button"
                disabled={matchCount === 0}
                onClick={onPrevMatch}
                aria-label="Previous match"
                title="Previous match (Shift+Enter)"
                className="rounded p-0.5 text-slate-600 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                disabled={matchCount === 0}
                onClick={onNextMatch}
                aria-label="Next match"
                title="Next match (Enter)"
                className="rounded p-0.5 text-slate-600 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label="Clear search"
                title="Clear search"
                className="rounded p-0.5 text-slate-400 transition hover:bg-white hover:text-slate-600 dark:hover:bg-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>

        <div
          className="hidden items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium xl:inline-flex dark:border-slate-700 dark:bg-slate-800"
          title="Backend /api/health status"
        >
          <span className={`h-2 w-2 rounded-full ${badge.dot}`} />
          <span className={badge.text}>{badge.label}</span>
        </div>

        <button
          type="button"
          disabled={!hasDocument || !speechSupported}
          onClick={onToggleSpeechPanel}
          aria-pressed={speechPanelOpen || speechStatus !== 'idle'}
          title={
            speechSupported
              ? 'Read Aloud (Web Speech)'
              : 'Read Aloud is not supported in this browser'
          }
          className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
            speechPanelOpen || speechStatus !== 'idle'
              ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-950/60 dark:text-indigo-300'
              : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
          }`}
        >
          <Volume2 className="h-3.5 w-3.5" />
          <span className="hidden lg:inline">
            {isOcrRunning
              ? 'OCR...'
              : speechStatus === 'playing'
                ? 'Reading'
                : 'Read'}
          </span>
        </button>

        <button
          type="button"
          onClick={onEnterFullscreen}
          aria-label="Enter fullscreen reader mode"
          title="Fullscreen Reader Mode (F)"
          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
        >
          <Maximize2 className="h-3.5 w-3.5" />
          <span className="hidden lg:inline">Read Mode</span>
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={
            theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'
          }
          title={
            theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'
          }
          className="cursor-pointer rounded-md border border-slate-200 bg-slate-50 p-1.5 text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
        >
          {theme === 'dark' ? (
            <Sun className="h-4 w-4 text-amber-400" />
          ) : (
            <Moon className="h-4 w-4" />
          )}
        </button>
      </div>
      </div>

      {showSpeechBar && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/80 px-3 py-1.5 text-xs dark:border-slate-800 dark:bg-slate-900/80">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!speechSupported || isOcrRunning}
              onClick={onSpeechTogglePlay}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              {speechStatus === 'playing' ? (
                <>
                  <Pause className="h-3.5 w-3.5" />
                  <span>Pause</span>
                </>
              ) : speechStatus === 'paused' ? (
                <>
                  <Play className="h-3.5 w-3.5" />
                  <span>Resume</span>
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" />
                  <span>Play</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={speechStatus === 'idle' && !isOcrRunning}
              onClick={onSpeechStop}
              aria-label="Stop read aloud"
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <Square className="h-3 w-3" />
              <span>Stop</span>
            </button>

            <label
              className="flex items-center gap-1.5"
              title={`Voice preference saved per language (${
                activeAudioBucket === 'ta'
                  ? 'Tamil'
                  : activeAudioBucket === 'en'
                    ? 'English'
                    : 'Other'
              })`}
            >
              <span className="text-slate-500 dark:text-slate-400">Voice</span>
              <select
                aria-label="Speech voice"
                value={selectedVoiceUri}
                onChange={(event) => onSelectVoice(event.target.value)}
                className="max-w-48 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                {voiceOptions}
              </select>
            </label>

            <label className="flex items-center gap-1.5">
              <span className="text-slate-500 dark:text-slate-400">OCR</span>
              <select
                aria-label="OCR language"
                value={ocrLang}
                onChange={(event) => onChangeOcrLang(event.target.value)}
                className="rounded-md border border-slate-300 bg-white px-1.5 py-1 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                {OCR_LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-1.5">
              <span className="text-slate-500 dark:text-slate-400">Mode</span>
              <select
                aria-label="OCR mode"
                title="Auto runs OCR on scanned or broken-font pages; Always OCR forces OCR on all pages; Text only skips OCR"
                value={ocrMode}
                onChange={(event) => onChangeOcrMode(event.target.value)}
                className="rounded-md border border-slate-300 bg-white px-1.5 py-1 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                {OCR_MODE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-1.5">
              <span className="text-slate-500 dark:text-slate-400">Speed</span>
              <select
                aria-label="Speech speed"
                title="Local Tamil voice is auto-calibrated so 1× plays at normal pace"
                value={String(speechRate)}
                onChange={(event) =>
                  onChangeSpeechRate(Number.parseFloat(event.target.value))
                }
                className="rounded-md border border-slate-300 bg-white px-1.5 py-1 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                {SPEECH_RATES.map((rateOption) => (
                  <option key={rateOption} value={String(rateOption)}>
                    {rateOption}×
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              disabled={!hasAiCapability || isOcrRunning}
              onClick={onToggleAiFix}
              aria-pressed={aiFixActive}
              title={
                hasAiCapability
                  ? aiFixActive
                    ? proofreadStatus?.visionAvailable
                      ? `AI Fix is On — scanned/broken-font pages use Gemini Vision OCR (${proofreadStatus.visionModel}) with Tesseract fallback`
                      : `AI OCR Proofread is On — OCR page text is sent to ${proofreadStatus.provider} (${proofreadStatus.model})`
                    : proofreadStatus?.visionAvailable
                      ? `Send scanned/broken-font page images to Gemini Vision OCR (${proofreadStatus.visionModel}) when turned On (Off by default for privacy)`
                      : `Send OCR page text to ${proofreadStatus.provider} (${proofreadStatus.model}) when turned On (Off by default for privacy)`
                  : 'Set GEMINI_API_KEY or GROQ_API_KEY in backend/.env to enable AI Fix'
              }
              className={`cursor-pointer rounded-md border px-2 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-45 ${
                aiFixActive
                  ? 'border-emerald-500 bg-emerald-50 text-emerald-700 dark:border-emerald-400 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
              }`}
            >
              {isProofreading
                ? 'AI Fix...'
                : `AI Fix: ${aiFixActive ? 'On' : 'Off'}`}
            </button>

            <button
              type="button"
              onClick={onToggleAutoTurn}
              aria-pressed={autoTurnPage}
              title="Automatically turn to the next page or spread when finished"
              className={`cursor-pointer rounded-md border px-2 py-1 text-xs font-medium transition ${
                autoTurnPage
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-950/60 dark:text-indigo-300'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              Auto-turn {autoTurnPage ? 'On' : 'Off'}
            </button>

            <button
              type="button"
              disabled={isOcrRunning}
              onClick={onCopyPageText}
              title="Extract (with OCR if scanned) and copy current page text"
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              {copiedSuccess ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>Copied p. {currentPage}</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy page text</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onToggleSpeechPreview}
              aria-pressed={speechPreviewOpen}
              title="Inspect normalized text passed to speechSynthesis"
              className={`cursor-pointer rounded-md border px-2 py-1 text-xs font-medium transition ${
                speechPreviewOpen
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-950/60 dark:text-indigo-300'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              Speech text
            </button>
          </div>

          <div className="flex items-center gap-2">
            {isOcrRunning ? (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-indigo-300 bg-indigo-50 px-2 py-0.5 font-medium tabular-nums text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-200">
                {ocrProgress.reason === 'vision' ? (
                  `AI Vision OCR p. ${ocrProgress.page}...`
                ) : (
                  <>
                    {ocrProgress.reason === 'broken-font'
                      ? 'Broken font layer · '
                      : ''}
                    OCR p. {ocrProgress.page} ·{' '}
                    {Math.round((ocrProgress.progress || 0) * 100)}%
                  </>
                )}
              </span>
            ) : speechNotice ? (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-amber-800 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200">
                <span>{speechNotice}</span>
                <button
                  type="button"
                  onClick={onDismissSpeechNotice}
                  aria-label="Dismiss speech notice"
                  className="cursor-pointer rounded p-0.5 hover:bg-amber-200/60 dark:hover:bg-amber-900/60"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ) : (
              <span className="tabular-nums text-slate-500 dark:text-slate-400">
                {speechStatus === 'idle'
                  ? 'Ready to read aloud'
                  : `${speechStatus === 'paused' ? 'Paused' : 'Reading'} p. ${speechPage} · ${speechChunkIndex + 1}/${speechChunkTotal}`}
              </span>
            )}
          </div>
        </div>
      )}
      {showSpeechBar && speechPreviewOpen && (
        <div className="border-t border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-950">
          <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
            <span>
              Speech synthesis text preview (p.{' '}
              {speechStatus !== 'idle' ? speechPage : currentPage} ·{' '}
              {speechPreviewChunks.length}{' '}
              {speechPreviewChunks.length === 1 ? 'chunk' : 'chunks'}
              {speechPreviewAiSuffix})
            </span>
          </div>
          <div className="max-h-28 overflow-y-auto rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 leading-relaxed whitespace-pre-wrap text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200">
            {speechPreviewChunks.length > 0
              ? speechPreviewChunks
                  .map((chunk) =>
                    typeof chunk === 'string' ? chunk : chunk.text,
                  )
                  .join('\n\n')
              : 'No normalized speech text loaded for this page yet. Click Play or Copy page text (OCR runs automatically on scanned pages).'}
          </div>
        </div>
      )}
      </div>
    </header>
    )}

    {/* Mobile sticky bottom audio bar (< 768px) */}
    {hasDocument && (
      <div
        onPointerEnter={onControlsPointerEnter}
        onPointerLeave={onControlsPointerLeave}
        onClick={onControlsActivity}
        className={`fixed inset-x-0 bottom-0 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_16px_rgba(15,23,42,0.08)] backdrop-blur-md transition-opacity duration-300 md:hidden dark:border-slate-800 dark:bg-slate-900/95 dark:shadow-[0_-4px_16px_rgba(0,0,0,0.35)] ${
          isFullscreen ? 'z-30' : 'z-20'
        } ${
          !isFullscreen || readControlsVisible
            ? 'opacity-100'
            : 'pointer-events-none opacity-0'
        }`}
      >
        {speechNotice && !mobileAudioSheetOpen && (
          <div className="flex items-center justify-between gap-2 border-b border-amber-200 bg-amber-50/95 px-3 py-1.5 text-[11px] text-amber-800 dark:border-amber-800 dark:bg-amber-950/90 dark:text-amber-200">
            <span className="min-w-0 flex-1 truncate">{speechNotice}</span>
            <button
              type="button"
              onClick={onDismissSpeechNotice}
              aria-label="Dismiss speech notice"
              className="shrink-0 rounded p-0.5"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        <div className="flex h-14 items-center justify-between gap-1.5 px-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={!canGoPrev}
              onClick={onPrevSpread}
              aria-label="Previous page"
              className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border border-slate-200 bg-slate-50 text-slate-700 transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>

            <button
              type="button"
              disabled={!speechSupported || isOcrRunning}
              onClick={onSpeechTogglePlay}
              aria-label={
                speechStatus === 'playing'
                  ? 'Pause read aloud'
                  : speechStatus === 'paused'
                    ? 'Resume read aloud'
                    : 'Play read aloud'
              }
              className="flex h-10 min-w-14 cursor-pointer items-center justify-center gap-1 rounded-full bg-indigo-600 px-3.5 text-xs font-semibold text-white shadow-sm transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-indigo-500"
            >
              {speechStatus === 'playing' ? (
                <Pause className="h-5 w-5" />
              ) : (
                <Play className="h-5 w-5" />
              )}
            </button>

            <button
              type="button"
              disabled={speechStatus === 'idle' && !isOcrRunning}
              onClick={onSpeechStop}
              aria-label="Stop read aloud"
              className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-slate-200 bg-slate-50 text-slate-700 transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Square className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              disabled={!canGoNext}
              onClick={onNextSpread}
              aria-label="Next page"
              className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border border-slate-200 bg-slate-50 text-slate-700 transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              const next = !mobileAudioSheetOpen
              if (next) {
                onMobileToolsOpenChange?.(false)
              }
              onMobileAudioSheetOpenChange?.(next)
            }}
            className={`inline-flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 truncate rounded-full border px-2.5 py-1.5 text-[11px] font-medium tabular-nums transition ${
              isOcrRunning
                ? 'border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-200'
                : speechPreviewAiStatus === 'vision'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : speechPreviewAiStatus === 'vision-error'
                    ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200'
                    : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            <span className="truncate">{mobileStatusLabel}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !mobileAudioSheetOpen
              if (next) {
                onMobileToolsOpenChange?.(false)
              }
              onMobileAudioSheetOpenChange?.(next)
            }}
            aria-label="Audio options"
            aria-expanded={mobileAudioSheetOpen}
            className={`flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full border transition ${
              mobileAudioSheetOpen
                ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-950/60 dark:text-indigo-300'
                : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
            }`}
          >
            <ChevronUp
              className={`h-4 w-4 transition-transform duration-200 ${
                mobileAudioSheetOpen ? 'rotate-180' : ''
              }`}
            />
          </button>
        </div>
      </div>
    )}

    {/* Mobile expandable Audio Settings bottom sheet (< 768px) */}
    {hasDocument && mobileAudioSheetOpen && (
      <>
        <div
          aria-hidden="true"
          onClick={() => onMobileAudioSheetOpenChange?.(false)}
          className="fixed inset-0 z-40 bg-black/40 md:hidden"
        />
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Audio options"
          className="fixed inset-x-0 bottom-0 z-50 flex max-h-[65vh] flex-col rounded-t-2xl border-t border-slate-200 bg-white pb-[max(1rem,env(safe-area-inset-bottom))] text-xs text-slate-800 shadow-2xl md:hidden dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
        >
          <div className="flex shrink-0 flex-col items-center border-b border-slate-200 px-4 pt-2 pb-2.5 dark:border-slate-800">
            <div className="mb-2 h-1 w-10 rounded-full bg-slate-300 dark:bg-slate-700" />
            <div className="flex w-full items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Volume2 className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <span className="text-sm font-semibold">Audio Options</span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium tabular-nums text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {mobileStatusLabel}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onMobileAudioSheetOpenChange?.(false)}
                aria-label="Close audio options"
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-slate-500 transition hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
            {speechNotice && (
              <div className="flex items-start justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-2 text-amber-800 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200">
                <span className="min-w-0 flex-1 leading-snug">
                  {speechNotice}
                </span>
                <button
                  type="button"
                  onClick={onDismissSpeechNotice}
                  aria-label="Dismiss speech notice"
                  className="shrink-0 rounded p-0.5"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Voice (
                {activeAudioBucket === 'ta'
                  ? 'Tamil'
                  : activeAudioBucket === 'en'
                    ? 'English'
                    : 'Other'}
                )
              </span>
              <select
                aria-label="Speech voice"
                value={selectedVoiceUri}
                onChange={(event) => onSelectVoice(event.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                {voiceOptions}
              </select>
            </label>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  OCR Language
                </span>
                <select
                  aria-label="OCR language"
                  value={ocrLang}
                  onChange={(event) => onChangeOcrLang(event.target.value)}
                  className="w-full rounded-md border border-slate-300 bg-white px-2 py-2 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  {OCR_LANGUAGE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  OCR Mode
                </span>
                <select
                  aria-label="OCR mode"
                  value={ocrMode}
                  onChange={(event) => onChangeOcrMode(event.target.value)}
                  className="w-full rounded-md border border-slate-300 bg-white px-2 py-2 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  {OCR_MODE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Speed
                </span>
                <select
                  aria-label="Speech speed"
                  value={String(speechRate)}
                  onChange={(event) =>
                    onChangeSpeechRate(Number.parseFloat(event.target.value))
                  }
                  className="w-full rounded-md border border-slate-300 bg-white px-2 py-2 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  {SPEECH_RATES.map((rateOption) => (
                    <option key={rateOption} value={String(rateOption)}>
                      {rateOption}×
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex flex-col justify-end">
                <button
                  type="button"
                  disabled={!hasAiCapability || isOcrRunning}
                  onClick={onToggleAiFix}
                  aria-pressed={aiFixActive}
                  className={`w-full cursor-pointer rounded-md border px-2.5 py-2 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-45 ${
                    aiFixActive
                      ? 'border-emerald-500 bg-emerald-50 text-emerald-700 dark:border-emerald-400 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                  }`}
                >
                  {isProofreading
                    ? 'AI Fix...'
                    : `AI Fix: ${aiFixActive ? 'On' : 'Off'}`}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onToggleAutoTurn}
                aria-pressed={autoTurnPage}
                className={`cursor-pointer rounded-md border px-3 py-1.5 text-xs font-medium transition ${
                  autoTurnPage
                    ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-950/60 dark:text-indigo-300'
                    : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                }`}
              >
                Auto-turn {autoTurnPage ? 'On' : 'Off'}
              </button>

              <button
                type="button"
                disabled={isOcrRunning}
                onClick={onCopyPageText}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 disabled:opacity-45 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                {copiedSuccess ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>Copied p. {currentPage}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy page text</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={onToggleSpeechPreview}
                aria-pressed={speechPreviewOpen}
                className={`cursor-pointer rounded-md border px-3 py-1.5 text-xs font-medium transition ${
                  speechPreviewOpen
                    ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-950/60 dark:text-indigo-300'
                    : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                }`}
              >
                Speech text
              </button>
            </div>

            {speechPreviewOpen && (
              <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-800 dark:bg-slate-950">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Speech text (p.{' '}
                  {speechStatus !== 'idle' ? speechPage : currentPage} ·{' '}
                  {speechPreviewChunks.length}{' '}
                  {speechPreviewChunks.length === 1 ? 'chunk' : 'chunks'}
                  {speechPreviewAiSuffix})
                </div>
                <div className="max-h-36 overflow-y-auto leading-relaxed whitespace-pre-wrap text-slate-700 dark:text-slate-200">
                  {speechPreviewChunks.length > 0
                    ? speechPreviewChunks
                        .map((chunk) =>
                          typeof chunk === 'string' ? chunk : chunk.text,
                        )
                        .join('\n\n')
                    : 'No normalized speech text loaded for this page yet. Tap Play or Copy page text.'}
                </div>
              </div>
            )}
          </div>
        </div>
      </>
    )}
    </>
  )
}

export default Toolbar
