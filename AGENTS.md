# Project: PDF Studio (Local-First PDF Workbench)

## Environment & Hardware Constraints
- OS: Windows 11, shell: PowerShell.
- Hardware: HP 245 G10, AMD Ryzen 3 7320U (4C/8T), 8 GB RAM (7.24 GB usable), integrated graphics.
- Python: Use Python 3.14 ONLY (`py -V:3.14 -m venv backend\.venv`). Do NOT install another Python version and do NOT change the system default Python (3.11.9).
- Do NOT use Docker, Docker Compose, Ollama, or local LLMs. Keep all dev processes native and lightweight.
- Never load large multi-hundred-page PDFs wholly into memory on the backend; enforce upload size limits and clean up temporary files.

## Architecture & Licensing Rules
- Client-first: run viewing, thumbnails, search, merge, split, rotate, reorder, watermark, visual signature, and form fill directly in the browser using `pdfjs-dist` and `pdf-lib`.
- Backend (`backend/`): FastAPI + `uvicorn` + `python-multipart` + `pypdf` + `pikepdf` (Phase 1 only). Leave Phase 2/3 tools (`OCRmyPDF`, LibreOffice headless, `pdfplumber`, `pyHanko`, `groq`) out until requested.
- Permissive licensing ONLY: NEVER install or import `PyMuPDF` (`fitz`) or `pdf2docx`.
- Frontend (`frontend/`): React + Vite (JavaScript, no TypeScript overhead unless requested) + Tailwind CSS v4 (`tailwindcss` + `@tailwindcss/vite` plugin, `@import "tailwindcss";` in `src/index.css` — NEVER use `tailwindcss init` or `postcss.config.js`) + `lucide-react`.
- For `pdfjs-dist` in Vite, configure the worker using:
  `import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'`
  `pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker`
  Never use an external CDN URL for the PDF.js worker.

## Git & Security Hygiene
- `.gitignore` must exclude: `.env`, `.venv/`, `backend/.venv/`, `__pycache__/`, `*.pyc`, `*.db`, `node_modules/`, `dist/`, `backend/storage/`, `.DS_Store`.
- Bind backend dev server to `127.0.0.1:8000` and Vite dev server to `localhost:5173` with a Vite `/api` proxy to `http://127.0.0.1:8000`.
- Keep changes scoped to the active step. Always run a build/test check before reporting done.
