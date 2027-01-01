import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Crop,
  FileText,
  FolderOpen,
  Maximize,
  Minimize2,
  MoveHorizontal,
  Pause,
  Play,
  Square,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import {
  getPageBaseSize,
  getVisibleSpread,
  renderPageToCanvas,
} from '../lib/pdfViewer'
import { getMarginCropInsets } from '../lib/readerStorage'

const NORMAL_PADDING_PX = 16 // p-2 (8px * 2)
const FULLSCREEN_PADDING_PX = 8 // p-1 (4px * 2)
const SPREAD_GUTTER_WIDTH = 6 // slim spine border + frame padding in Book mode
const FIT_ROUNDING_MARGIN = 4
const MIN_SCALE = 0.2
const MAX_SCALE = 4.0

function supportsFineHover() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(hover: hover) and (pointer: fine)').matches
  )
}

function clampFitScale(value) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number(value.toFixed(4))))
}

function isPdfFile(file) {
  if (!file) {
    return false
  }
  return (
    file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
  )
}

function PageCanvasSlot({
  pdfDocument,
  pageNumber,
  scale,
  baseSize,
  cropInsets,
  position,
  onError,
}) {
  const canvasRef = useRef(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!pdfDocument || !canvas || !pageNumber) {
      return undefined
    }

    let cancelled = false

    const renderHandle = renderPageToCanvas({
      pdfDocument,
      pageNumber,
      canvas,
      scale,
    })

    renderHandle.promise
      .then((completed) => {
        if (!cancelled && completed) {
          onError('')
        }
      })
      .catch((error) => {
        if (!cancelled) {
          onError(error?.message || `Failed to render page ${pageNumber}.`)
        }
      })

    return () => {
      cancelled = true
      renderHandle.cancel()
    }
  }, [pdfDocument, pageNumber, scale, onError])

  const frameClass =
    position === 'left'
      ? 'relative overflow-hidden rounded-l-sm bg-white shadow-[-2px_0_6px_rgba(15,23,42,0.12)] dark:shadow-[-2px_0_8px_rgba(0,0,0,0.45)]'
      : position === 'right'
        ? 'relative overflow-hidden rounded-r-sm bg-white shadow-[2px_0_6px_rgba(15,23,42,0.12)] dark:shadow-[2px_0_8px_rgba(0,0,0,0.45)]'
        : 'relative overflow-hidden rounded-md border border-slate-300 bg-white shadow-md dark:border-slate-700'

  const hasCrop =
    Boolean(baseSize) && (cropInsets.h > 0 || cropInsets.v > 0)
  const fullW = hasCrop ? Math.floor(baseSize.width * scale) : 0
  const fullH = hasCrop ? Math.floor(baseSize.height * scale) : 0
  const visibleW = hasCrop
    ? Math.max(1, Math.floor(fullW * (1 - 2 * cropInsets.h)))
    : undefined
  const visibleH = hasCrop
    ? Math.max(1, Math.floor(fullH * (1 - 2 * cropInsets.v)))
    : undefined

  const outerStyle = hasCrop ? { width: visibleW, height: visibleH } : undefined
  const innerStyle = hasCrop
    ? {
        position: 'relative',
        left: -Math.floor(fullW * cropInsets.h),
        top: -Math.floor(fullH * cropInsets.v),
      }
    : undefined

  return (
    <div className={frameClass} style={outerStyle}>
      <div style={innerStyle}>
        <canvas ref={canvasRef} className="block bg-white" />
      </div>
      {position === 'left' && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 w-5 bg-gradient-to-l from-slate-900/15 to-transparent dark:from-slate-950/35"
        />
      )}
      {position === 'right' && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 w-5 bg-gradient-to-r from-slate-900/15 to-transparent dark:from-slate-950/35"
        />
      )}
    </div>
  )
}

function PdfCanvasView({
  pdfDocument,
  numPages,
  currentPage,
  viewMode,
  showCoverPage,
  fitMode,
  marginCrop,
  scale,
  isFullscreen,
  controlsVisible = true,
  onRevealControls,
  onToggleControls,
  onControlsPointerEnter,
  onControlsPointerLeave,
  hasMobileBottomBar = false,
  pageMatchCounts,
  resumeBanner,
  speechSupported,
  speechStatus,
  speechPage,
  speechChunkIndex,
  speechChunkTotal,
  speechNotice,
  isOcrRunning,
  ocrProgress,
  isLoadingDocument,
  errorMessage,
  onDropFile,
  onRequestOpenFile,
  onComputedScale,
  onPrevSpread,
  onNextSpread,
  onFitPage,
  onFitWidth,
  onCycleMarginCrop,
  onZoomIn,
  onZoomOut,
  onGoToFirstPage,
  onDismissResumeBanner,
  onSpeechTogglePlay,
  onSpeechStop,
  onExitFullscreen,
}) {
  const containerRef = useRef(null)
  const swipeStartRef = useRef(null)

  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 })
  const [spreadMetrics, setSpreadMetrics] = useState({
    key: '',
    totalW: 0,
    maxH: 0,
    pageSizes: {},
  })
  const [isDragging, setIsDragging] = useState(false)
  const [renderError, setRenderError] = useState('')

  const spread = useMemo(
    () => getVisibleSpread(currentPage, numPages, viewMode, showCoverPage),
    [currentPage, numPages, viewMode, showCoverPage],
  )
  const spreadKey = spread.join('-')

  useEffect(() => {
    const container = containerRef.current
    if (!container) {
      return undefined
    }

    const updateSize = () => {
      setContainerSize({
        width: container.clientWidth,
        height: container.clientHeight,
      })
    }

    updateSize()
    const observer = new ResizeObserver(updateSize)
    observer.observe(container)

    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!pdfDocument || spread.length === 0) {
      return undefined
    }

    let cancelled = false

    Promise.all(spread.map((pageNum) => getPageBaseSize(pdfDocument, pageNum)))
      .then((sizes) => {
        if (cancelled) {
          return
        }
        const totalW = sizes.reduce((sum, item) => sum + item.width, 0)
        const maxH = sizes.reduce(
          (maxHeight, item) => Math.max(maxHeight, item.height),
          0,
        )
        const pageSizes = {}
        for (let index = 0; index < spread.length; index += 1) {
          pageSizes[spread[index]] = sizes[index]
        }
        setSpreadMetrics({
          key: spreadKey,
          totalW,
          maxH,
          pageSizes,
        })
      })
      .catch((error) => {
        if (!cancelled) {
          setRenderError(error?.message || 'Unable to measure page size.')
        }
      })

    return () => {
      cancelled = true
    }
  }, [pdfDocument, spread, spreadKey])

  const hasReadyMetrics =
    Boolean(pdfDocument) &&
    spreadMetrics.key === spreadKey &&
    spreadMetrics.totalW > 0 &&
    spreadMetrics.maxH > 0 &&
    containerSize.width > 0 &&
    containerSize.height > 0

  const cropInsets = getMarginCropInsets(marginCrop)
  const cropVisibleW = 1 - 2 * cropInsets.h
  const cropVisibleH = 1 - 2 * cropInsets.v

  let effectiveScale = scale
  if (hasReadyMetrics && fitMode !== 'manual') {
    const outerPadding = isFullscreen ? FULLSCREEN_PADDING_PX : NORMAL_PADDING_PX
    const gutter = spread.length === 2 ? SPREAD_GUTTER_WIDTH : 0
    const availableW = Math.max(
      120,
      containerSize.width - outerPadding - gutter - FIT_ROUNDING_MARGIN,
    )
    const availableH = Math.max(
      120,
      containerSize.height - outerPadding - FIT_ROUNDING_MARGIN,
    )
    const croppedTotalW = spreadMetrics.totalW * cropVisibleW
    const croppedMaxH = spreadMetrics.maxH * cropVisibleH

    if (fitMode === 'fit-page') {
      effectiveScale = clampFitScale(
        Math.min(availableW / croppedTotalW, availableH / croppedMaxH),
      )
    } else if (fitMode === 'fit-width') {
      effectiveScale = clampFitScale(availableW / croppedTotalW)
    }
  }

  useEffect(() => {
    if (fitMode !== 'manual' && hasReadyMetrics && onComputedScale) {
      onComputedScale(effectiveScale)
    }
  }, [fitMode, hasReadyMetrics, effectiveScale, onComputedScale])

  function handleDragOver(event) {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    if (!isDragging) {
      setIsDragging(true)
    }
  }

  function handleDragLeave(event) {
    if (!event.currentTarget.contains(event.relatedTarget)) {
      setIsDragging(false)
    }
  }

  function handleDrop(event) {
    event.preventDefault()
    setIsDragging(false)
    const droppedFile = event.dataTransfer.files?.[0]
    if (isPdfFile(droppedFile)) {
      onDropFile(droppedFile)
    }
  }

  const displayError = errorMessage || renderError
  const spreadMatches = spread.reduce(
    (sum, pageNum) => sum + (pageMatchCounts?.[pageNum] ?? 0),
    0,
  )
  const isTwoPageBook = viewMode === 'book' && spread.length === 2
  const canGoPrev = Boolean(pdfDocument) && spread.length > 0 && spread[0] > 1
  const canGoNext =
    Boolean(pdfDocument) &&
    spread.length > 0 &&
    spread[spread.length - 1] < numPages
  const spreadLabel =
    spread.length === 2 ? `${spread[0]}–${spread[1]}` : String(currentPage)
  const zoomPercent = Math.round(effectiveScale * 100)
  const showFloatingControls = isFullscreen && controlsVisible

  function handleTouchStart(event) {
    if (!pdfDocument || event.touches.length !== 1) {
      swipeStartRef.current = null
      return
    }
    const targetEl =
      event.target instanceof HTMLElement ? event.target : null
    if (
      targetEl?.closest?.('button, input, select, textarea, a, [role="button"]')
    ) {
      swipeStartRef.current = null
      return
    }
    const container = containerRef.current
    const canHorizontallyPan = container
      ? container.scrollWidth > container.clientWidth + 4
      : false
    const touch = event.touches[0]
    swipeStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      scrollLeft: container?.scrollLeft ?? 0,
      scrollTop: container?.scrollTop ?? 0,
      canPan: canHorizontallyPan,
    }
  }

  function handleTouchEnd(event) {
    const start = swipeStartRef.current
    swipeStartRef.current = null
    if (!start || !pdfDocument || event.changedTouches.length !== 1) {
      return
    }
    const container = containerRef.current
    const scrolledX = container
      ? Math.abs(container.scrollLeft - start.scrollLeft) > 4
      : false
    const scrolledY = container
      ? Math.abs(container.scrollTop - start.scrollTop) > 4
      : false
    const touch = event.changedTouches[0]
    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    if (!start.canPan && !scrolledX && Math.abs(dx) > 60 && Math.abs(dy) < 45) {
      if (dx < 0 && canGoNext) {
        onNextSpread()
      } else if (dx > 0 && canGoPrev) {
        onPrevSpread()
      }
      return
    }
    // Kindle-style tap-to-toggle in Read Mode (clean tap, never on swipe or scroll).
    if (
      isFullscreen &&
      !scrolledX &&
      !scrolledY &&
      Math.abs(dx) < 12 &&
      Math.abs(dy) < 12
    ) {
      onToggleControls?.()
    }
  }

  function handleTouchCancel() {
    swipeStartRef.current = null
  }

  function handleMouseMove() {
    if (isFullscreen && supportsFineHover()) {
      onRevealControls?.()
    }
  }

  return (
    <main
      ref={containerRef}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onMouseMove={isFullscreen ? handleMouseMove : undefined}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
      className={`relative flex flex-1 overflow-auto bg-slate-100 transition-colors dark:bg-slate-950 ${
        isFullscreen
          ? 'p-1'
          : hasMobileBottomBar
            ? 'p-2 pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:pb-2'
            : 'p-2'
      } ${isFullscreen && !controlsVisible ? 'cursor-none' : ''} ${
        isDragging ? 'ring-2 ring-inset ring-indigo-500' : ''
      }`}
    >
      {isDragging && (
        <div className="pointer-events-none absolute inset-4 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-indigo-500 bg-indigo-50/90 dark:bg-indigo-950/80">
          <div className="flex flex-col items-center gap-2 text-indigo-700 dark:text-indigo-200">
            <Upload className="h-8 w-8" />
            <span className="text-sm font-semibold">Drop PDF to open</span>
          </div>
        </div>
      )}

      {pdfDocument && spreadMatches > 0 && (
        <div
          className={`pointer-events-none fixed left-1/2 z-10 -translate-x-1/2 rounded-full border border-amber-300 bg-amber-50/95 px-3 py-0.5 text-xs font-medium text-amber-800 shadow-sm dark:border-amber-700 dark:bg-amber-950/90 dark:text-amber-200 ${
            isFullscreen
              ? 'top-3'
              : 'top-[calc(3.5rem+env(safe-area-inset-top))] md:top-14'
          }`}
        >
          {spreadMatches} {spreadMatches === 1 ? 'match' : 'matches'} in view
        </div>
      )}

      {pdfDocument && resumeBanner && (
        <div
          className={`fixed left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full border border-indigo-300 bg-indigo-50/95 px-3 py-1 text-xs font-medium text-indigo-800 shadow-sm dark:border-indigo-700 dark:bg-indigo-950/95 dark:text-indigo-200 ${
            isFullscreen
              ? spreadMatches > 0
                ? 'top-10'
                : 'top-3'
              : spreadMatches > 0
                ? 'top-[calc(5.5rem+env(safe-area-inset-top))] md:top-22'
                : 'top-[calc(3.5rem+env(safe-area-inset-top))] md:top-14'
          }`}
        >
          <span>Resumed at p. {resumeBanner.page}</span>
          <button
            type="button"
            onClick={onGoToFirstPage}
            className="cursor-pointer rounded-full bg-indigo-600 px-2 py-0.5 text-[11px] font-medium text-white transition hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
          >
            Go to p. 1
          </button>
          <button
            type="button"
            onClick={onDismissResumeBanner}
            aria-label="Dismiss resume notice"
            className="cursor-pointer rounded-full p-0.5 text-indigo-600 transition hover:bg-indigo-200/70 dark:text-indigo-300 dark:hover:bg-indigo-900/70"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {isFullscreen && pdfDocument && speechNotice && (
        <div className="pointer-events-none fixed top-11 left-1/2 z-30 hidden -translate-x-1/2 rounded-full border border-amber-300 bg-amber-50/95 px-3 py-1 text-xs font-medium text-amber-800 shadow-sm md:block dark:border-amber-700 dark:bg-amber-950/90 dark:text-amber-200">
          {speechNotice}
        </div>
      )}

      {isFullscreen && pdfDocument && (
        <>
          <button
            type="button"
            disabled={!canGoPrev}
            onClick={(event) => {
              event.stopPropagation()
              onRevealControls?.()
              onPrevSpread()
            }}
            aria-label="Previous spread edge button"
            className="group fixed inset-y-0 left-0 z-20 hidden w-12 items-center justify-start pl-2 focus:outline-none disabled:pointer-events-none md:flex"
          >
            <span className="rounded-full bg-slate-900/45 p-1.5 text-white opacity-0 shadow-sm backdrop-blur-xs transition-opacity group-hover:opacity-100 dark:bg-slate-800/70">
              <ChevronLeft className="h-4 w-4" />
            </span>
          </button>

          <button
            type="button"
            disabled={!canGoNext}
            onClick={(event) => {
              event.stopPropagation()
              onRevealControls?.()
              onNextSpread()
            }}
            aria-label="Next spread edge button"
            className="group fixed inset-y-0 right-4 z-20 hidden w-12 items-center justify-end pr-2 focus:outline-none disabled:pointer-events-none md:flex"
          >
            <span className="rounded-full bg-slate-900/45 p-1.5 text-white opacity-0 shadow-sm backdrop-blur-xs transition-opacity group-hover:opacity-100 dark:bg-slate-800/70">
              <ChevronRight className="h-4 w-4" />
            </span>
          </button>
        </>
      )}

      {!pdfDocument ? (
        <div className="m-auto flex max-w-md flex-col items-center rounded-xl border-2 border-dashed border-slate-300 bg-white/90 px-8 py-12 text-center shadow-xs dark:border-slate-700 dark:bg-slate-900/90">
          <FileText className="mb-3 h-11 w-11 text-indigo-500/80 dark:text-indigo-400" />
          <h1 className="text-base font-semibold text-slate-800 dark:text-slate-100">
            {isLoadingDocument ? 'Loading PDF...' : 'Open a PDF locally'}
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            Drag and drop a PDF file here, or choose one from your device. Files
            stay in browser memory with zero server uploads.
          </p>

          <button
            type="button"
            disabled={isLoadingDocument}
            onClick={onRequestOpenFile}
            className="mt-5 inline-flex cursor-pointer items-center gap-2 rounded-md bg-indigo-600 px-4 py-2 text-xs font-medium text-white shadow-xs transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-indigo-500 dark:hover:bg-indigo-400"
          >
            <FolderOpen className="h-4 w-4" />
            <span>Open PDF</span>
          </button>

          {displayError && (
            <p className="mt-4 rounded-md bg-rose-50 px-3 py-2 text-xs text-rose-600 dark:bg-rose-950/60 dark:text-rose-300">
              {displayError}
            </p>
          )}
        </div>
      ) : (
        <div className="m-auto flex flex-col items-center">
          {displayError ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-300">
              {displayError}
            </div>
          ) : isTwoPageBook ? (
            <div className="flex items-center justify-center rounded-md border border-slate-300 bg-slate-200/90 p-0.5 shadow-xl dark:border-slate-700 dark:bg-slate-800/90">
              <PageCanvasSlot
                pdfDocument={pdfDocument}
                pageNumber={spread[0]}
                scale={effectiveScale}
                baseSize={spreadMetrics.pageSizes[spread[0]]}
                cropInsets={cropInsets}
                position="left"
                onError={setRenderError}
              />
              <div
                aria-hidden="true"
                className="w-px self-stretch bg-slate-400/70 dark:bg-slate-950/80"
              />
              <PageCanvasSlot
                pdfDocument={pdfDocument}
                pageNumber={spread[1]}
                scale={effectiveScale}
                baseSize={spreadMetrics.pageSizes[spread[1]]}
                cropInsets={cropInsets}
                position="right"
                onError={setRenderError}
              />
            </div>
          ) : (
            <PageCanvasSlot
              pdfDocument={pdfDocument}
              pageNumber={spread[0]}
              scale={effectiveScale}
              baseSize={spreadMetrics.pageSizes[spread[0]]}
              cropInsets={cropInsets}
              position="single"
              onError={setRenderError}
            />
          )}
        </div>
      )}

      {isFullscreen && (
        <div
          onPointerEnter={onControlsPointerEnter}
          onPointerLeave={onControlsPointerLeave}
          onClick={(event) => event.stopPropagation()}
          className={`fixed bottom-4 left-1/2 z-30 hidden -translate-x-1/2 items-center gap-1.5 rounded-full border border-slate-200/80 bg-white/88 px-3 py-1.5 text-xs text-slate-800 shadow-lg backdrop-blur-md transition-all duration-300 md:flex dark:border-slate-700/80 dark:bg-slate-900/88 dark:text-slate-100 ${
            showFloatingControls
              ? 'translate-y-0 opacity-100'
              : 'pointer-events-none translate-y-2 opacity-0'
          }`}
        >
          <button
            type="button"
            disabled={!canGoPrev}
            onClick={onPrevSpread}
            aria-label="Previous spread"
            title="Previous (Left Arrow)"
            className="cursor-pointer rounded-full p-1 text-slate-600 transition hover:bg-slate-200/70 disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          <span className="min-w-14 px-1 text-center font-medium tabular-nums">
            {pdfDocument ? `${spreadLabel} / ${numPages}` : '0 / 0'}
          </span>

          <button
            type="button"
            disabled={!canGoNext}
            onClick={onNextSpread}
            aria-label="Next spread"
            title="Next (Right Arrow)"
            className="cursor-pointer rounded-full p-1 text-slate-600 transition hover:bg-slate-200/70 disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            <ChevronRight className="h-4 w-4" />
          </button>

          <div className="mx-0.5 h-4 w-px bg-slate-300/80 dark:bg-slate-700" />

          <button
            type="button"
            disabled={!pdfDocument}
            onClick={onFitPage}
            aria-pressed={fitMode === 'fit-page'}
            title="Fit Screen"
            className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-1 font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
              fitMode === 'fit-page'
                ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                : 'text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            <Maximize className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Fit Screen</span>
          </button>

          <button
            type="button"
            disabled={!pdfDocument}
            onClick={onFitWidth}
            aria-pressed={fitMode === 'fit-width'}
            title="Fit Width"
            className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-1 font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
              fitMode === 'fit-width'
                ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                : 'text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            <MoveHorizontal className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Fit Width</span>
          </button>

          <button
            type="button"
            disabled={!pdfDocument}
            onClick={onCycleMarginCrop}
            aria-pressed={marginCrop !== 'off'}
            title="Cycle display-only margin crop (Off / Light / Medium)"
            className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-1 font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
              marginCrop !== 'off'
                ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                : 'text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            <Crop className="h-3.5 w-3.5" />
            <span className="hidden md:inline">{cropInsets.label}</span>
          </button>

          <div className="mx-0.5 h-4 w-px bg-slate-300/80 dark:bg-slate-700" />

          <button
            type="button"
            disabled={!pdfDocument}
            onClick={onZoomOut}
            aria-label="Zoom out"
            className="cursor-pointer rounded-full p-1 text-slate-600 transition hover:bg-slate-200/70 disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>

          <span className="min-w-10 text-center font-medium tabular-nums">
            {pdfDocument ? `${zoomPercent}%` : '100%'}
          </span>

          <button
            type="button"
            disabled={!pdfDocument}
            onClick={onZoomIn}
            aria-label="Zoom in"
            className="cursor-pointer rounded-full p-1 text-slate-600 transition hover:bg-slate-200/70 disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>

          <div className="mx-0.5 h-4 w-px bg-slate-300/80 dark:bg-slate-700" />

          {speechSupported && (
            <>
              <button
                type="button"
                disabled={!pdfDocument || isOcrRunning}
                onClick={onSpeechTogglePlay}
                aria-label={
                  isOcrRunning
                    ? 'Running OCR'
                    : speechStatus === 'playing'
                      ? 'Pause read aloud'
                      : speechStatus === 'paused'
                        ? 'Resume read aloud'
                        : 'Read aloud'
                }
                title={
                  isOcrRunning
                    ? 'Running page OCR...'
                    : speechStatus === 'playing'
                      ? 'Pause Read Aloud'
                      : speechStatus === 'paused'
                        ? 'Resume Read Aloud'
                        : 'Read Aloud'
                }
                className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-1 font-medium transition disabled:cursor-not-allowed disabled:opacity-45 ${
                  speechStatus !== 'idle' || isOcrRunning
                    ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                    : 'text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {speechStatus === 'playing' ? (
                  <Pause className="h-3.5 w-3.5" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                {isOcrRunning ? (
                  <span className="tabular-nums text-[11px]">
                    {ocrProgress.reason === 'vision'
                      ? `AI Vision p.${ocrProgress.page}`
                      : `${
                          ocrProgress.reason === 'broken-font'
                            ? 'Broken font · '
                            : ''
                        }OCR p.${ocrProgress.page} · ${Math.round(
                          (ocrProgress.progress || 0) * 100,
                        )}%`}
                  </span>
                ) : (
                  speechStatus !== 'idle' && (
                    <span className="tabular-nums text-[11px]">
                      p.{speechPage} · {speechChunkIndex + 1}/{speechChunkTotal}
                    </span>
                  )
                )}
              </button>

              {(speechStatus !== 'idle' || isOcrRunning) && (
                <button
                  type="button"
                  onClick={onSpeechStop}
                  aria-label="Stop read aloud"
                  title="Stop Read Aloud"
                  className="cursor-pointer rounded-full p-1 text-slate-600 transition hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700"
                >
                  <Square className="h-3 w-3" />
                </button>
              )}

              <div className="mx-0.5 h-4 w-px bg-slate-300/80 dark:bg-slate-700" />
            </>
          )}

          <button
            type="button"
            onClick={onExitFullscreen}
            title="Exit Fullscreen (Esc / F)"
            className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-slate-200/80 px-2.5 py-1 font-medium text-slate-800 transition hover:bg-slate-300/80 dark:bg-slate-700/80 dark:text-slate-100 dark:hover:bg-slate-600"
          >
            <Minimize2 className="h-3.5 w-3.5" />
            <span>Exit</span>
          </button>
        </div>
      )}
    </main>
  )
}

export default PdfCanvasView
