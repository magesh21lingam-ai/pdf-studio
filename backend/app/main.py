"""FastAPI application entry point for PDF Studio."""

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI

STORAGE_DIR = Path(__file__).resolve().parent.parent / "storage"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Ensure runtime storage directory exists on startup."""
    STORAGE_DIR.mkdir(parents=True, exist_ok=True)
    yield


app = FastAPI(title="PDF Studio API", version="0.1.0", lifespan=lifespan)


@app.get("/api/health")
async def health_check() -> dict[str, str]:
    """Return service health status."""
    return {"status": "ok"}
