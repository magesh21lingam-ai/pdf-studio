import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import PdfCanvasView from './components/PdfCanvasView'
import ThumbnailSidebar from './components/ThumbnailSidebar'
import Toolbar from './components/Toolbar'
import {
  destroyPdfDocument,
  extractDocumentText,
  loadPdfDocument,
} from './lib/pdfViewer'

const MIN_SCALE = 0.25
const MAX_SCALE = 4.0
const SCALE_STEP = 0.25

function clampScale(value) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number(value.toFixed(2))))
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
  const fileInputRef = useRef(null)
  const pdfDocumentRef = useRef(null)
  const loadRequestIdRef = useRef(0)

  const [theme, setTheme] = useState('light')
  const [healthStatus, setHealthStatus] = useState('checking')
  const [fileName, setFileName] = useState('')
  const [pdfBytes, setPdfBytes] = useState(null)
  const [pdfDocument, setPdfDocument] = useState(null)
  const [numPages, setNumPages] = useState(0)
  const [currentPage, setCurrentPage] = useState(1)
  const [scale, setScale] = useState(1)
  const [fitWidth, setFitWidth] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [pagesText, setPagesText] = useState([])
  const [isExtractingText, setIsExtractingText] = useState(false)
  const [activeMatchIndex, setActiveMatchIndex] = useState(0)
  const [isLoadingDocument, setIsLoadingDocument] = useState(false)
  const [loadError, setLoadError] = useState('')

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

  // Release any active pdf.js document on unmount.
  useEffect(() => {
    return () => {
      if (pdfDocumentRef.current) {
        destroyPdfDocument(pdfDocumentRef.current)
        pdfDocumentRef.current = null
      }
    }
  }, [])

  // Extract searchable page text incrementally when a PDF is loaded.
  useEffect(() => {
    if (!pdfDocument) {
      return undefined
    }

    const controller = new AbortController()

    extractDocumentText(pdfDocument, controller.signal)
      .then((extracted) => {
        if (!controller.signal.aborted) {
          setPagesText(extracted)
          setIsExtractingText(false)
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          console.error('Text extraction failed:', error)
          setIsExtractingText(false)
        }
      })

    return () => controller.abort()
  }, [pdfDocument])

  const openFile = useCallback(async (file) => {
    if (!file) {
      return
    }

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
      setNumPages(loaded.numPages)
      setCurrentPage(1)
      setFitWidth(true)
      setSearchQuery('')
      setPagesText([])
      setIsExtractingText(true)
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
  }, [])

  const { matches, pageMatchCounts } = useMemo(
    () => findMatches(pagesText, searchQuery),
    [pagesText, searchQuery],
  )

  function handleSearchChange(nextQuery) {
    setSearchQuery(nextQuery)
    setActiveMatchIndex(0)
    const { matches: nextMatches } = findMatches(pagesText, nextQuery)
    if (nextMatches.length > 0) {
      setCurrentPage(nextMatches[0].pageNumber)
    }
  }

  function handleFileInputChange(event) {
    const selectedFile = event.target.files?.[0]
    if (selectedFile) {
      openFile(selectedFile)
    }
    event.target.value = ''
  }

  function handlePageChange(nextPage) {
    if (!numPages) {
      return
    }
    setCurrentPage(Math.min(Math.max(nextPage, 1), numPages))
  }

  function handleZoomIn() {
    setFitWidth(false)
    setScale((prev) => clampScale(prev + SCALE_STEP))
  }

  function handleZoomOut() {
    setFitWidth(false)
    setScale((prev) => clampScale(prev - SCALE_STEP))
  }

  function handleFitWidth() {
    setFitWidth(true)
  }

  const handleComputedScale = useCallback((computed) => {
    setScale(computed)
  }, [])

  function handlePrevMatch() {
    if (matches.length === 0) {
      return
    }
    const prevIndex = (activeMatchIndex - 1 + matches.length) % matches.length
    setActiveMatchIndex(prevIndex)
    setCurrentPage(matches[prevIndex].pageNumber)
  }

  function handleNextMatch() {
    if (matches.length === 0) {
      return
    }
    const nextIndex = (activeMatchIndex + 1) % matches.length
    setActiveMatchIndex(nextIndex)
    setCurrentPage(matches[nextIndex].pageNumber)
  }

  return (
    <div className={theme === 'dark' ? 'dark' : ''}>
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

        <Toolbar
          fileName={fileName}
          hasDocument={Boolean(pdfDocument)}
          currentPage={currentPage}
          numPages={numPages}
          scale={scale}
          fitWidth={fitWidth}
          searchQuery={searchQuery}
          matchCount={matches.length}
          activeMatchIndex={activeMatchIndex}
          isSearching={isExtractingText && searchQuery.trim().length > 0}
          healthStatus={healthStatus}
          theme={theme}
          onRequestOpenFile={() => fileInputRef.current?.click()}
          onPageChange={handlePageChange}
          onZoomIn={handleZoomIn}
          onZoomOut={handleZoomOut}
          onFitWidth={handleFitWidth}
          onSearchChange={handleSearchChange}
          onPrevMatch={handlePrevMatch}
          onNextMatch={handleNextMatch}
          onToggleTheme={() =>
            setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))
          }
        />

        <div className="flex min-h-0 flex-1">
          <ThumbnailSidebar
            pdfDocument={pdfDocument}
            numPages={numPages}
            currentPage={currentPage}
            onSelectPage={handlePageChange}
          />

          <PdfCanvasView
            pdfDocument={pdfDocument}
            currentPage={currentPage}
            scale={scale}
            fitWidth={fitWidth}
            pageMatchCount={pageMatchCounts[currentPage] ?? 0}
            isLoadingDocument={isLoadingDocument}
            errorMessage={loadError}
            onDropFile={openFile}
            onRequestOpenFile={() => fileInputRef.current?.click()}
            onComputedScale={handleComputedScale}
          />
        </div>
      </div>
    </div>
  )
}

export default App
