import { useEffect, useState } from 'react'
import { FileText, FolderOpen, Layers, PanelLeft } from 'lucide-react'

const HEALTH_BADGES = {
  checking: {
    dot: 'bg-amber-400',
    text: 'text-slate-500',
    label: 'API checking...',
  },
  online: {
    dot: 'bg-emerald-500',
    text: 'text-emerald-700',
    label: 'API ok',
  },
  offline: {
    dot: 'bg-rose-400',
    text: 'text-slate-500',
    label: 'API offline',
  },
}

function App() {
  const [healthStatus, setHealthStatus] = useState('checking')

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

  const badge = HEALTH_BADGES[healthStatus]

  return (
    <div className="flex h-screen flex-col bg-slate-100 text-slate-900">
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 font-semibold tracking-tight text-slate-900">
            <FileText className="h-5 w-5 text-indigo-600" />
            <span className="text-sm">PDF Studio</span>
          </div>
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500">
            Phase 1
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            disabled
            className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-400"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            Open PDF
          </button>

          <div
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium"
            title="Backend /api/health status"
          >
            <span className={`h-2 w-2 rounded-full ${badge.dot}`} />
            <span className={badge.text}>{badge.label}</span>
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white">
          <div className="flex h-10 items-center gap-2 border-b border-slate-100 px-3 text-xs font-semibold uppercase tracking-wider text-slate-500">
            <PanelLeft className="h-3.5 w-3.5" />
            <span>Pages</span>
          </div>
          <div className="flex flex-1 flex-col items-center justify-center p-6 text-center text-xs text-slate-400">
            <Layers className="mb-2 h-6 w-6 text-slate-300" />
            <p>Sidebar placeholder</p>
          </div>
        </aside>

        <main className="flex flex-1 items-center justify-center overflow-auto p-8">
          <div className="flex max-w-sm flex-col items-center rounded-xl border border-dashed border-slate-300 bg-white/80 px-8 py-12 text-center shadow-xs">
            <FileText className="mb-3 h-10 w-10 text-slate-300" />
            <h1 className="text-sm font-semibold text-slate-700">
              Main Canvas Area
            </h1>
            <p className="mt-1 text-xs text-slate-500">
              PDF Studio Phase 1 shell ready.
            </p>
          </div>
        </main>
      </div>
    </div>
  )
}

export default App
