import { useState } from 'react'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FileText,
  FolderOpen,
  Maximize2,
  Moon,
  Search,
  Sun,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'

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
  scale,
  fitWidth,
  searchQuery,
  matchCount,
  activeMatchIndex,
  isSearching,
  healthStatus,
  theme,
  onRequestOpenFile,
  onPageChange,
  onZoomIn,
  onZoomOut,
  onFitWidth,
  onSearchChange,
  onPrevMatch,
  onNextMatch,
  onToggleTheme,
}) {
  const [isEditingPage, setIsEditingPage] = useState(false)
  const [pageDraft, setPageDraft] = useState(String(currentPage))

  function handlePageFocus() {
    setPageDraft(String(currentPage))
    setIsEditingPage(true)
  }

  function commitPageInput() {
    setIsEditingPage(false)
    if (!hasDocument) {
      return
    }
    const parsed = Number.parseInt(pageDraft, 10)
    if (Number.isNaN(parsed)) {
      return
    }
    const clamped = Math.min(Math.max(parsed, 1), numPages)
    if (clamped !== currentPage) {
      onPageChange(clamped)
    }
  }

  function handlePageKeyDown(event) {
    if (event.key === 'Enter') {
      event.preventDefault()
      commitPageInput()
      event.currentTarget.blur()
    } else if (event.key === 'Escape') {
      setIsEditingPage(false)
      event.currentTarget.blur()
    }
  }

  function handleSearchKeyDown(event) {
    if (event.key === 'Enter') {
      event.preventDefault()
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

  return (
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 text-slate-800 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100">
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex shrink-0 items-center gap-2 font-semibold tracking-tight">
          <FileText className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
          <span className="text-sm">PDF Studio</span>
        </div>

        <button
          type="button"
          onClick={onRequestOpenFile}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white shadow-xs transition hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
        >
          <FolderOpen className="h-3.5 w-3.5" />
          <span>Open PDF</span>
        </button>

        {fileName ? (
          <span
            className="max-w-44 truncate rounded border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            title={fileName}
          >
            {fileName}
          </span>
        ) : (
          <span className="hidden text-xs text-slate-400 sm:inline dark:text-slate-500">
            No file loaded
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800">
          <button
            type="button"
            disabled={!hasDocument || currentPage <= 1}
            onClick={() => onPageChange(currentPage - 1)}
            aria-label="Previous page"
            title="Previous page"
            className="rounded p-1 text-slate-600 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          <div className="flex items-center gap-1 px-1 text-xs">
            <input
              type="text"
              inputMode="numeric"
              aria-label="Current page"
              disabled={!hasDocument}
              value={hasDocument ? (isEditingPage ? pageDraft : String(currentPage)) : '-'}
              onFocus={handlePageFocus}
              onChange={(event) => setPageDraft(event.target.value)}
              onBlur={commitPageInput}
              onKeyDown={handlePageKeyDown}
              className="w-10 rounded border border-slate-200 bg-white px-1 py-0.5 text-center font-medium text-slate-800 focus:border-indigo-500 focus:outline-none disabled:bg-transparent disabled:text-slate-400 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
            />
            <span className="text-slate-500 dark:text-slate-400">
              / {hasDocument ? numPages : 0}
            </span>
          </div>

          <button
            type="button"
            disabled={!hasDocument || currentPage >= numPages}
            onClick={() => onPageChange(currentPage + 1)}
            aria-label="Next page"
            title="Next page"
            className="rounded p-1 text-slate-600 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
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

          <span className="min-w-12 px-1 text-center text-xs font-medium tabular-nums text-slate-700 dark:text-slate-200">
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
            onClick={onFitWidth}
            aria-label="Fit width"
            title="Fit width"
            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
              fitWidth && hasDocument
                ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                : 'text-slate-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            <Maximize2 className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Fit Width</span>
          </button>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 dark:border-slate-700 dark:bg-slate-800">
          <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <input
            type="text"
            aria-label="Search document"
            placeholder="Search text..."
            disabled={!hasDocument}
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            onKeyDown={handleSearchKeyDown}
            className="w-28 bg-transparent py-1 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none disabled:cursor-not-allowed sm:w-36 dark:text-slate-100 dark:placeholder:text-slate-500"
          />

          {hasQuery && (
            <>
              <span className="shrink-0 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                {isSearching
                  ? '...'
                  : matchCount > 0
                    ? `${activeMatchIndex + 1}/${matchCount}`
                    : '0/0'}
              </span>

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
          className="hidden items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium lg:inline-flex dark:border-slate-700 dark:bg-slate-800"
          title="Backend /api/health status"
        >
          <span className={`h-2 w-2 rounded-full ${badge.dot}`} />
          <span className={badge.text}>{badge.label}</span>
        </div>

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
    </header>
  )
}

export default Toolbar
