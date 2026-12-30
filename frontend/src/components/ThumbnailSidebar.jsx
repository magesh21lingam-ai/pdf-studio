import { useEffect, useMemo, useRef, useState } from 'react'
import { Layers, PanelLeft } from 'lucide-react'
import { getPageBaseSize, renderPageToCanvas } from '../lib/pdfViewer'

const TARGET_THUMB_WIDTH = 140

function ThumbnailItem({
  pdfDocument,
  pageNumber,
  isPrimary,
  isPaired,
  isSidebarOpen,
  scrollRootRef,
  onSelectPage,
}) {
  const itemRef = useRef(null)
  const canvasRef = useRef(null)
  const [isIntersecting, setIsIntersecting] = useState(false)
  const [isRendered, setIsRendered] = useState(false)

  useEffect(() => {
    const node = itemRef.current
    const root = scrollRootRef.current
    if (!node || !root) {
      return undefined
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setIsIntersecting(entry.isIntersecting)
          if (!entry.isIntersecting) {
            setIsRendered(false)
          }
        }
      },
      {
        root,
        rootMargin: '250px 0px',
        threshold: 0.01,
      },
    )

    observer.observe(node)
    return () => observer.disconnect()
  }, [scrollRootRef])

  useEffect(() => {
    if (isPrimary && isSidebarOpen && itemRef.current) {
      itemRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [isPrimary, isSidebarOpen])

  const shouldRender = isIntersecting && isSidebarOpen

  useEffect(() => {
    const canvas = canvasRef.current
    if (!pdfDocument || !canvas) {
      return undefined
    }

    if (!shouldRender) {
      // Release off-screen or collapsed bitmap memory to keep large PDFs light on 8 GB RAM.
      canvas.width = 0
      canvas.height = 0
      return undefined
    }

    let disposed = false
    let renderHandle = null

    async function drawThumbnail() {
      try {
        const baseSize = await getPageBaseSize(pdfDocument, pageNumber)
        if (disposed) {
          return
        }
        const thumbScale = Math.min(
          0.5,
          TARGET_THUMB_WIDTH / Math.max(baseSize.width, 1),
        )
        renderHandle = renderPageToCanvas({
          pdfDocument,
          pageNumber,
          canvas,
          scale: thumbScale,
          maxDevicePixelRatio: 1.5,
        })
        const completed = await renderHandle.promise
        if (!disposed && completed) {
          setIsRendered(true)
        }
      } catch (error) {
        if (!disposed) {
          console.error(`Failed to render thumbnail for page ${pageNumber}:`, error)
        }
      }
    }

    drawThumbnail()

    return () => {
      disposed = true
      if (renderHandle) {
        renderHandle.cancel()
      }
    }
  }, [pdfDocument, pageNumber, shouldRender])

  return (
    <button
      ref={itemRef}
      type="button"
      onClick={() => onSelectPage(pageNumber)}
      aria-current={isPrimary ? 'page' : undefined}
      className={`group flex w-full cursor-pointer flex-col items-center gap-1.5 rounded-lg border p-2 text-center transition ${
        isPrimary
          ? 'border-indigo-500 bg-indigo-50/80 ring-2 ring-indigo-500/35 dark:border-indigo-400 dark:bg-indigo-950/60 dark:ring-indigo-400/35'
          : isPaired
            ? 'border-indigo-300 bg-indigo-50/35 ring-1 ring-indigo-300/60 dark:border-indigo-700 dark:bg-indigo-950/30 dark:ring-indigo-700/50'
            : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700 dark:hover:bg-slate-800/80'
      }`}
    >
      <div className="relative flex min-h-40 w-full items-center justify-center overflow-hidden rounded border border-slate-200 bg-slate-100 dark:border-slate-700 dark:bg-slate-800">
        <canvas
          ref={canvasRef}
          className={`max-w-full bg-white shadow-xs transition-opacity duration-150 ${
            isRendered && shouldRender ? 'opacity-100' : 'opacity-0'
          }`}
        />
        {(!isRendered || !shouldRender) && (
          <span className="absolute text-[11px] font-medium text-slate-400 dark:text-slate-500">
            Page {pageNumber}
          </span>
        )}
      </div>

      <span
        className={`rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums ${
          isPrimary
            ? 'bg-indigo-600 text-white dark:bg-indigo-500'
            : isPaired
              ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/70 dark:text-indigo-200'
              : 'text-slate-600 dark:text-slate-400'
        }`}
      >
        {pageNumber}
      </span>
    </button>
  )
}

function ThumbnailSidebar({
  isOpen,
  pdfDocument,
  numPages,
  currentPage,
  spread,
  onSelectPage,
}) {
  const scrollRootRef = useRef(null)

  const pageNumbers = useMemo(
    () => Array.from({ length: numPages }, (_, index) => index + 1),
    [numPages],
  )

  return (
    <aside
      aria-hidden={!isOpen}
      className={`flex shrink-0 flex-col overflow-hidden bg-slate-50 transition-[width,opacity] duration-200 dark:bg-slate-900/90 ${
        isOpen
          ? 'w-52 border-r border-slate-200 opacity-100 dark:border-slate-800'
          : 'pointer-events-none w-0 border-r-0 opacity-0'
      }`}
    >
      <div className="flex h-9 w-52 shrink-0 items-center justify-between border-b border-slate-200 px-3 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:text-slate-400">
        <span className="flex items-center gap-1.5">
          <PanelLeft className="h-3.5 w-3.5" />
          Pages
        </span>
        {numPages > 0 && (
          <span className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {numPages}
          </span>
        )}
      </div>

      <div
        ref={scrollRootRef}
        className="w-52 flex-1 space-y-2.5 overflow-y-auto p-3"
      >
        {!pdfDocument || numPages === 0 ? (
          <div className="flex h-full flex-col items-center justify-center p-4 text-center text-xs text-slate-400 dark:text-slate-500">
            <Layers className="mb-2 h-6 w-6 text-slate-300 dark:text-slate-700" />
            <p>Thumbnails appear when a PDF is open</p>
          </div>
        ) : (
          pageNumbers.map((pageNumber) => (
            <ThumbnailItem
              key={pageNumber}
              pdfDocument={pdfDocument}
              pageNumber={pageNumber}
              isPrimary={pageNumber === currentPage}
              isPaired={
                pageNumber !== currentPage && spread.includes(pageNumber)
              }
              isSidebarOpen={isOpen}
              scrollRootRef={scrollRootRef}
              onSelectPage={onSelectPage}
            />
          ))
        )}
      </div>
    </aside>
  )
}

export default ThumbnailSidebar
