"""FastAPI application entry point for PDF Studio."""

import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel

from . import gemini_tts_service, proofread_service, tts_service

STORAGE_DIR = Path(__file__).resolve().parent.parent / "storage"
MAX_TTS_TEXT_LENGTH = 3000
MAX_PROOFREAD_TEXT_LENGTH = 12000
_UVICORN_LOGGER = logging.getLogger("uvicorn.error")


class SpeakRequest(BaseModel):
    """Request payload for offline Tamil neural or online Gemini 3.8 TTS synthesis."""

    text: str
    voice: str = "female"
    speed: float = 1.0


class ProofreadRequest(BaseModel):
    """Request payload for opt-in AI OCR proofreading."""

    text: str
    lang: str = "tam"


class VisionOcrRequest(BaseModel):
    """Request payload for opt-in Gemini Vision OCR on a rendered page image."""

    image_base64: str
    mime_type: Literal["image/jpeg", "image/png"] = "image/jpeg"
    lang: str = "tam"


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


@app.get("/api/tts/status")
async def tts_status() -> dict:
    """Return availability and voice metadata for local and Gemini 3.8 neural TTS."""
    return tts_service.get_status()


@app.post("/api/tts/speak")
async def tts_speak(payload: SpeakRequest) -> Response:
    """Synthesize a speech chunk into 16-bit PCM WAV bytes."""
    cleaned_text = payload.text.strip()
    if not cleaned_text:
        raise HTTPException(status_code=400, detail="Text must not be empty.")
    if len(cleaned_text) > MAX_TTS_TEXT_LENGTH:
        raise HTTPException(
            status_code=400,
            detail=f"Text exceeds maximum length of {MAX_TTS_TEXT_LENGTH} characters.",
        )

    requested_voice = payload.voice.strip()
    if gemini_tts_service.is_gemini_voice_id(requested_voice):
        available, error = gemini_tts_service.is_available()
        if not available:
            raise HTTPException(
                status_code=503,
                detail=error or "GEMINI_API_KEY is not configured.",
            )
        try:
            wav_bytes = await asyncio.to_thread(
                gemini_tts_service.synthesize_wav_bytes,
                cleaned_text,
                requested_voice,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except gemini_tts_service.GeminiTtsConfigError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except gemini_tts_service.GeminiTtsRateLimitError as exc:
            raise HTTPException(status_code=429, detail=str(exc)) from exc
        except gemini_tts_service.GeminiTtsUpstreamError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
    else:
        local_voice_map = {
            "female": "female",
            "male": "male",
            "indic-tiny:female": "female",
            "indic-tiny:male": "male",
        }
        speaker = local_voice_map.get(requested_voice)
        if speaker is None:
            raise HTTPException(
                status_code=400,
                detail=f"Unsupported voice '{requested_voice}'.",
            )

        available, error = tts_service.is_available()
        if not available:
            raise HTTPException(
                status_code=503,
                detail=error or "Local Tamil neural TTS model is unavailable.",
            )

        try:
            wav_bytes = await asyncio.to_thread(
                tts_service.synthesize_wav_bytes,
                cleaned_text,
                speaker,
                payload.speed,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    if not wav_bytes:
        return Response(status_code=204)

    return Response(
        content=wav_bytes,
        media_type="audio/wav",
        headers={"Cache-Control": "no-store"},
    )


@app.get("/api/ocr/proofread/status")
async def ocr_proofread_status() -> dict:
    """Return availability and provider metadata for opt-in AI OCR proofreading."""
    return proofread_service.get_status()


@app.post("/api/ocr/proofread")
async def ocr_proofread(payload: ProofreadRequest) -> dict:
    """Proofread OCR text via the configured external LLM provider with safe fallback."""
    if not payload.text.strip():
        raise HTTPException(status_code=400, detail="Text must not be empty.")
    if len(payload.text) > MAX_PROOFREAD_TEXT_LENGTH:
        raise HTTPException(
            status_code=400,
            detail=f"Text exceeds maximum length of {MAX_PROOFREAD_TEXT_LENGTH} characters.",
        )

    return await asyncio.to_thread(
        proofread_service.proofread_ocr_text,
        payload.text,
        payload.lang,
    )


@app.post("/api/ocr/vision")
async def ocr_vision(payload: VisionOcrRequest) -> dict:
    """Transcribe a rendered PDF page image via Gemini Vision OCR."""
    raw_b64 = payload.image_base64.strip()
    cleaned_b64 = proofread_service._DATA_URL_PREFIX_REGEX.sub("", raw_b64).strip()
    if not cleaned_b64:
        raise HTTPException(status_code=400, detail="image_base64 must not be empty.")
    if len(cleaned_b64) > proofread_service.MAX_VISION_IMAGE_BASE64_LENGTH:
        raise HTTPException(
            status_code=400,
            detail=(
                "image_base64 exceeds maximum length of "
                f"{proofread_service.MAX_VISION_IMAGE_BASE64_LENGTH} characters."
            ),
        )

    try:
        result = await asyncio.to_thread(
            proofread_service.vision_ocr_page,
            cleaned_b64,
            payload.mime_type,
            payload.lang,
        )
        _UVICORN_LOGGER.info(
            "POST /api/ocr/vision ok (model=%s, chars_out=%d)",
            result.get("model"),
            len(result.get("text") or ""),
        )
        return result
    except ValueError as exc:
        _UVICORN_LOGGER.warning("POST /api/ocr/vision 400: %s", exc)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except proofread_service.VisionOcrConfigError as exc:
        _UVICORN_LOGGER.warning("POST /api/ocr/vision 503: %s", exc)
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except proofread_service.VisionOcrRateLimitError as exc:
        _UVICORN_LOGGER.warning("POST /api/ocr/vision 429: %s", exc)
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    except proofread_service.VisionOcrUpstreamError as exc:
        _UVICORN_LOGGER.warning("POST /api/ocr/vision 502: %s", exc)
        raise HTTPException(status_code=502, detail=str(exc)) from exc
