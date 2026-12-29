# PDF Studio

Local-first PDF workbench built with React + Vite + Tailwind CSS v4 on the frontend and FastAPI on the backend.

## Prerequisites (Windows 11 / PowerShell)
- Python 3.14 (`py -V:3.14`)
- Node.js & npm

## Backend Setup & Start
Run from the repository root (`pdf-studio`):

```powershell
# Create Python 3.14 virtual environment (skip if backend\.venv already exists)
py -V:3.14 -m venv backend\.venv

# Install Phase 1 dependencies
.\backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt

# Start the FastAPI server on 127.0.0.1:8000
.\backend\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000 --reload
```

## Frontend Setup & Start
Run in a second PowerShell terminal from the repository root:

```powershell
cd frontend
npm install
npm run dev
```

Vite serves the app at `http://localhost:5173` and proxies `/api` requests to `http://127.0.0.1:8000`.

## Verification Commands

```powershell
# Backend dependency check
.\backend\.venv\Scripts\python.exe -c "import fastapi, uvicorn, pypdf, pikepdf; print('OK')"

# Frontend production build check
cd frontend
npm run build
```
