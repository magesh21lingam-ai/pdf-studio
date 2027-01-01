import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Bookmark,
  Check,
  Layers,
  PanelLeft,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react'
import { getPageBaseSize, renderPageToCanvas } from '../lib/pdfViewer'

const TARGET_THUMB_WIDTH = 140

function ThumbnailItem({
  pdfDocument,
  pageNumber,
  isPrimary,
  isPaired,
  isSidebarOpen,
  isTabActive,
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
    if (isPrimary && isSidebarOpen && isTabActive && itemRef.current) {
      itemRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [isPrimary, isSidebarOpen, isTabActive])

  const shouldRender = isIntersecting && isSidebarOpen && isTabActive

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
  activeTab,
  onTabChange,
  pdfDocument,
  numPages,
  currentPage,
  spread,
  bookmarks,
  onSelectPage,
  onToggleBookmark,
  onUpdateBookmarkLabel,
  onDeleteBookmark,
  onClose,
}) {
  const scrollRootRef = useRef(null)
  const [editingBookmarkId, setEditingBookmarkId] = useState(null)
  const [labelDraft, setLabelDraft] = useState('')

  const pageNumbers = useMemo(
    () => Array.from({ length: numPages }, (_, index) => index + 1),
    [numPages],
  )
  const isCurrentBookmarked = useMemo(
    () => bookmarks.some((item) => item.page === currentPage),
    [bookmarks, currentPage],
  )

  function beginEditLabel(bookmark) {
    setEditingBookmarkId(bookmark.id)
    setLabelDraft(bookmark.label || '')
  }

  function commitEditLabel(bookmarkId) {
    if (editingBookmarkId !== bookmarkId) {
      return
    }
    onUpdateBookmarkLabel(bookmarkId, labelDraft)
    setEditingBookmarkId(null)
    setLabelDraft('')
  }

  function cancelEditLabel() {
    setEditingBookmarkId(null)
    setLabelDraft('')
  }

  return (
    <>
      {isOpen && (
        <div
          aria-hidden="true"
          onClick={onClose}
          className="fixed inset-0 z-30 bg-black/40 md:hidden"
        />
      )}
      <aside
        aria-hidden={!isOpen}
        className={`fixed inset-y-0 left-0 z-40 flex w-72 max-w-[82vw] shrink-0 flex-col overflow-hidden bg-slate-50 pt-[env(safe-area-inset-top)] shadow-2xl transition-transform duration-200 dark:bg-slate-900/95 md:static md:z-auto md:max-w-none md:translate-x-0 md:pt-0 md:shadow-none md:transition-[width,opacity] dark:md:bg-slate-900/90 ${
          isOpen
            ? 'translate-x-0 border-r border-slate-200 opacity-100 dark:border-slate-800 md:w-52'
            : 'pointer-events-none -translate-x-full border-r-0 opacity-0 md:w-0'
        }`}
      >
        <div className="flex h-11 w-full shrink-0 items-center gap-1 border-b border-slate-200 px-2 md:h-9 md:w-52 md:gap-0 md:px-1.5 dark:border-slate-800">
          <div
            role="tablist"
            aria-label="Sidebar view"
            className="grid flex-1 grid-cols-2 gap-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'pages'}
              onClick={() => onTabChange('pages')}
              className={`inline-flex cursor-pointer items-center justify-center gap-1 rounded px-1.5 py-1 text-[11px] font-semibold uppercase tracking-wide transition ${
                activeTab === 'pages'
                  ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                  : 'text-slate-500 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-800'
              }`}
            >
              <PanelLeft className="h-3 w-3" />
              <span>Pages</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'bookmarks'}
              onClick={() => onTabChange('bookmarks')}
              className={`inline-flex cursor-pointer items-center justify-center gap-1 rounded px-1.5 py-1 text-[11px] font-semibold uppercase tracking-wide transition ${
                activeTab === 'bookmarks'
                  ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                  : 'text-slate-500 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-800'
              }`}
            >
              <Bookmark className="h-3 w-3" />
              <span>Marks</span>
              {bookmarks.length > 0 && (
                <span
                  className={`rounded-full px-1 text-[10px] tabular-nums ${
                    activeTab === 'bookmarks'
                      ? 'bg-white/25 text-white'
                      : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  {bookmarks.length}
                </span>
              )}
            </button>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close sidebar"
              className="shrink-0 cursor-pointer rounded-md p-1.5 text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-800 md:hidden dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div
          ref={scrollRootRef}
          className={`w-full flex-1 space-y-2.5 overflow-y-auto p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:w-52 md:pb-3 ${
            activeTab === 'pages' ? '' : 'hidden'
          }`}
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
              isTabActive={activeTab === 'pages'}
              scrollRootRef={scrollRootRef}
              onSelectPage={onSelectPage}
            />
          ))
        )}
      </div>

      {activeTab === 'bookmarks' && (
        <div className="flex w-full flex-1 flex-col overflow-y-auto p-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] md:w-52 md:pb-2.5">
          {!pdfDocument || numPages === 0 ? (
            <div className="flex h-full flex-col items-center justify-center p-4 text-center text-xs text-slate-400 dark:text-slate-500">
              <Bookmark className="mb-2 h-6 w-6 text-slate-300 dark:text-slate-700" />
              <p>Open a PDF to save bookmarks</p>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={onToggleBookmark}
                className={`mb-2.5 inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-xs font-medium transition ${
                  isCurrentBookmarked
                    ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-300 dark:hover:bg-amber-900/60'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-indigo-400 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-indigo-500 dark:hover:text-indigo-300'
                }`}
              >
                {isCurrentBookmarked ? (
                  <>
                    <Bookmark className="h-3.5 w-3.5 fill-current" />
                    <span>Remove p. {currentPage}</span>
                  </>
                ) : (
                  <>
                    <Plus className="h-3.5 w-3.5" />
                    <span>Bookmark p. {currentPage}</span>
                  </>
                )}
              </button>

              {bookmarks.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center p-3 text-center text-xs text-slate-400 dark:text-slate-500">
                  <Bookmark className="mb-2 h-5 w-5 text-slate-300 dark:text-slate-700" />
                  <p>No bookmarks yet.</p>
                  <p className="mt-1 text-[11px]">
                    Press <kbd className="rounded border border-slate-300 px-1 dark:border-slate-700">B</kbd> on any page.
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {bookmarks.map((bookmark) => {
                    const isPrimary = bookmark.page === currentPage
                    const isPaired =
                      !isPrimary && spread.includes(bookmark.page)
                    const isEditing = editingBookmarkId === bookmark.id

                    return (
                      <div
                        key={bookmark.id}
                        className={`rounded-md border p-2 text-xs transition ${
                          isPrimary
                            ? 'border-indigo-500 bg-indigo-50/80 dark:border-indigo-400 dark:bg-indigo-950/60'
                            : isPaired
                              ? 'border-indigo-300 bg-indigo-50/35 dark:border-indigo-700 dark:bg-indigo-950/30'
                              : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                        }`}
                      >
                        {isEditing ? (
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              autoFocus
                              maxLength={80}
                              value={labelDraft}
                              placeholder={`Page ${bookmark.page}`}
                              onChange={(event) =>
                                setLabelDraft(event.target.value)
                              }
                              onBlur={() => commitEditLabel(bookmark.id)}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') {
                                  event.preventDefault()
                                  commitEditLabel(bookmark.id)
                                } else if (event.key === 'Escape') {
                                  event.preventDefault()
                                  cancelEditLabel()
                                }
                              }}
                              className="min-w-0 flex-1 rounded border border-indigo-400 bg-white px-1.5 py-0.5 text-[11px] text-slate-800 focus:outline-none dark:border-indigo-500 dark:bg-slate-950 dark:text-slate-100"
                            />
                            <button
                              type="button"
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => commitEditLabel(bookmark.id)}
                              aria-label="Save bookmark label"
                              className="cursor-pointer rounded p-0.5 text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/60"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={cancelEditLabel}
                              aria-label="Cancel editing label"
                              className="cursor-pointer rounded p-0.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-start justify-between gap-1">
                            <button
                              type="button"
                              onClick={() => onSelectPage(bookmark.page)}
                              className="min-w-0 flex-1 cursor-pointer text-left"
                            >
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                                    isPrimary
                                      ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                                      : 'bg-slate-200/80 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                                  }`}
                                >
                                  p. {bookmark.page}
                                </span>
                              </div>
                              <p className="mt-1 truncate text-[11px] text-slate-700 dark:text-slate-200">
                                {bookmark.label || `Page ${bookmark.page}`}
                              </p>
                            </button>
                            <div className="flex shrink-0 items-center gap-0.5">
                              <button
                                type="button"
                                onClick={() => beginEditLabel(bookmark)}
                                aria-label={`Edit label for page ${bookmark.page}`}
                                title="Edit label"
                                className="cursor-pointer rounded p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onDeleteBookmark(bookmark.id)}
                                aria-label={`Delete bookmark for page ${bookmark.page}`}
                                title="Delete bookmark"
                                className="cursor-pointer rounded p-1 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/60 dark:hover:text-rose-300"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </aside>
    </>
  )
}

export default ThumbnailSidebar
