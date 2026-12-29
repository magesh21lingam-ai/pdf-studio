import { useEffect, useRef, useState } from 'react'
import { FileText, FolderOpen, Upload } from 'lucide-react'
import { getPageBaseSize, renderPageToCanvas } from '../lib/pdfViewer'

const CANVAS_HORIZONTAL_PADDING = 48

function isPdfFile(file) {
  if (!file) {
    return false
  }
  return (
    file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
  )
}

function PdfCanvasView({
  pdfDocument,
  currentPage,
  scale,
  fitWidth,
  pageMatchCount,
  isLoadingDocument,
  errorMessage,
  onDropFile,
  onRequestOpenFile,
  onComputedScale,
}) {
  const containerRef = useRef(null)
  const canvasRef = useRef(null)
  const [containerWidth, setContainerWidth] = useState(0)
  const [baseWidth, setBaseWidth] = useState(0)
  const [isDragging, setIsDragging] = useState(false)
  const [renderError, setRenderError] = useState('')

  useEffect(() => {
    const container = containerRef.current
    if (!container) {
      return undefined
    }

    const updateWidth = () => {
      setContainerWidth(container.clientWidth)
    }

    updateWidth()
    const observer = new ResizeObserver(updateWidth)
    observer.observe(container)

    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!pdfDocument || !currentPage) {
      return undefined
    }

    let cancelled = false

    getPageBaseSize(pdfDocument, currentPage)
      .then((size) => {
        if (!cancelled) {
          setBaseWidth(size.width)
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setRenderError(error?.message || 'Unable to measure page size.')
        }
      })

    return () => {
      cancelled = true
    }
  }, [pdfDocument, currentPage])

  const effectiveScale =
    fitWidth && pdfDocument && containerWidth > 0 && baseWidth > 0
      ? Math.max(
          0.25,
          Math.min(4, (containerWidth - CANVAS_HORIZONTAL_PADDING) / baseWidth),
        )
      : scale

  useEffect(() => {
    if (fitWidth && onComputedScale && baseWidth > 0 && containerWidth > 0) {
      onComputedScale(effectiveScale)
    }
  }, [fitWidth, effectiveScale, baseWidth, containerWidth, onComputedScale])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!pdfDocument || !canvas || !currentPage) {
      return undefined
    }

    let cancelled = false

    const renderHandle = renderPageToCanvas({
      pdfDocument,
      pageNumber: currentPage,
      canvas,
      scale: effectiveScale,
    })

    renderHandle.promise
      .then((completed) => {
        if (!cancelled && completed) {
          setRenderError('')
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setRenderError(error?.message || 'Failed to render PDF page.')
        }
      })

    return () => {
      cancelled = true
      renderHandle.cancel()
    }
  }, [pdfDocument, currentPage, effectiveScale])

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

  return (
    <main
      ref={containerRef}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`relative flex flex-1 overflow-auto bg-slate-100 p-6 transition-colors dark:bg-slate-950 ${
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
        <div className="m-auto flex flex-col items-center gap-3">
          {pageMatchCount > 0 && (
            <div className="rounded-full border border-amber-300 bg-amber-50 px-3 py-0.5 text-xs font-medium text-amber-800 shadow-xs dark:border-amber-700 dark:bg-amber-950/70 dark:text-amber-200">
              {pageMatchCount} {pageMatchCount === 1 ? 'match' : 'matches'} on
              page {currentPage}
            </div>
          )}

          {displayError ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-300">
              {displayError}
            </div>
          ) : (
            <div className="relative rounded-md border border-slate-300 bg-white shadow-md dark:border-slate-700">
              <canvas ref={canvasRef} className="block rounded-md bg-white" />
            </div>
          )}
        </div>
      )}
    </main>
  )
}

export default PdfCanvasView
