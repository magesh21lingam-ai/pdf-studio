"""Cloud neural TTS service powered by Google Gemini 3.8 TTS REST API (stdlib only)."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import logging
import os
import re
import threading
import urllib.error
import urllib.parse
import urllib.request
import wave
from collections import OrderedDict
from collections.abc import Mapping
from typing import Callable

from .proofread_service import load_env_file

logger = logging.getLogger(__name__)

ENGINE_NAME = "gemini-3.8-tts"
GEMINI_TTS_PREFIX = "gemini-tts:"
DEFAULT_LITE_MODEL = "gemini-3.8-flash-lite-tts"
DEFAULT_EXPRESSIVE_MODEL = "gemini-3.8-flash-tts"
REQUEST_TIMEOUT_SECONDS = 30
MAX_CACHE_ENTRIES = 60
DEFAULT_SAMPLE_RATE = 24000
RATE_LIMIT_MESSAGE = (
    "Gemini TTS free-tier rate limit reached. "
    "Wait a moment or switch to offline Indic Tiny Tamil."
)

GEMINI_TTS_VOICE_SPECS = (
    {
        "id": "gemini-tts:lite:Kore",
        "label": "Gemini 3.8 Lite · Kore (Female · Online)",
        "lang": "multi",
        "group": "cloud_neural",
        "tier": "lite",
        "voiceName": "Kore",
    },
    {
        "id": "gemini-tts:lite:Puck",
        "label": "Gemini 3.8 Lite · Puck (Male · Online)",
        "lang": "multi",
        "group": "cloud_neural",
        "tier": "lite",
        "voiceName": "Puck",
    },
    {
        "id": "gemini-tts:flash:Aoede",
        "label": "Gemini 3.8 Flash · Aoede (Female · Expressive)",
        "lang": "multi",
        "group": "cloud_neural",
        "tier": "flash",
        "voiceName": "Aoede",
    },
    {
        "id": "gemini-tts:flash:Charon",
        "label": "Gemini 3.8 Flash · Charon (Male · Expressive)",
        "lang": "multi",
        "group": "cloud_neural",
        "tier": "flash",
        "voiceName": "Charon",
    },
)

_VOICE_SPEC_BY_ID = {spec["id"]: spec for spec in GEMINI_TTS_VOICE_SPECS}
_RATE_REGEX = re.compile(r"rate=(\d+)", re.IGNORECASE)
_CACHE_LOCK = threading.Lock()
_WAV_CACHE: OrderedDict[tuple[str, str, str], bytes] = OrderedDict()


class GeminiTtsConfigError(RuntimeError):
    """Raised when GEMINI_API_KEY is missing."""


class GeminiTtsRateLimitError(RuntimeError):
    """Raised when Gemini TTS returns HTTP 429 rate-limit."""


class GeminiTtsUpstreamError(RuntimeError):
    """Raised when Gemini TTS returns an error or invalid audio response."""


def is_gemini_voice_id(voice_id: str | None) -> bool:
    """Return True when voice_id targets a Gemini 3.8 TTS voice."""
    return isinstance(voice_id, str) and voice_id.startswith(GEMINI_TTS_PREFIX)


def _get_env(env: Mapping[str, str] | None = None, *, refresh: bool = False) -> Mapping[str, str]:
    if env is not None:
        return env
    if refresh or not os.environ.get("GEMINI_API_KEY", "").strip():
        load_env_file()
    return os.environ


def _resolve_model(tier: str, env: Mapping[str, str]) -> str:
    if tier == "flash":
        return env.get("GEMINI_TTS_EXPRESSIVE_MODEL", "").strip() or DEFAULT_EXPRESSIVE_MODEL
    return env.get("GEMINI_TTS_MODEL", "").strip() or DEFAULT_LITE_MODEL


def is_available(env: Mapping[str, str] | None = None) -> tuple[bool, str | None]:
    """Check whether GEMINI_API_KEY is configured for Gemini 3.8 TTS."""
    source = _get_env(env, refresh=env is None)
    if source.get("GEMINI_API_KEY", "").strip():
        return True, None
    return False, "GEMINI_API_KEY is not configured in backend/.env."


def get_available_voices(env: Mapping[str, str] | None = None) -> list[dict]:
    """Return curated Gemini 3.8 voices when GEMINI_API_KEY is available."""
    available, _ = is_available(env)
    if not available:
        return []
    return [
        {
            "id": spec["id"],
            "label": spec["label"],
            "lang": spec["lang"],
            "group": spec["group"],
        }
        for spec in GEMINI_TTS_VOICE_SPECS
    ]


def clear_cache() -> None:
    """Clear the bounded in-memory Gemini TTS WAV cache."""
    with _CACHE_LOCK:
        _WAV_CACHE.clear()


def _cache_get(key: tuple[str, str, str]) -> bytes | None:
    with _CACHE_LOCK:
        cached = _WAV_CACHE.get(key)
        if cached is None:
            return None
        _WAV_CACHE.move_to_end(key)
        return cached


def _cache_set(key: tuple[str, str, str], wav_bytes: bytes) -> None:
    with _CACHE_LOCK:
        _WAV_CACHE[key] = wav_bytes
        _WAV_CACHE.move_to_end(key)
        while len(_WAV_CACHE) > MAX_CACHE_ENTRIES:
            _WAV_CACHE.popitem(last=False)


def pcm_or_wav_to_wav_bytes(raw_bytes: bytes, mime_type: str = "") -> bytes:
    """Return valid RIFF/WAVE bytes, wrapping raw 16-bit signed mono PCM when needed."""
    if not raw_bytes:
        raise GeminiTtsUpstreamError("Gemini TTS returned empty audio data.")

    normalized_mime = (mime_type or "").strip().lower()
    if normalized_mime.startswith("audio/wav") or raw_bytes.startswith(b"RIFF"):
        return raw_bytes

    sample_rate = DEFAULT_SAMPLE_RATE
    rate_match = _RATE_REGEX.search(normalized_mime)
    if rate_match:
        parsed_rate = int(rate_match.group(1))
        if 8000 <= parsed_rate <= 96000:
            sample_rate = parsed_rate

    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(sample_rate)
        wav_file.writeframes(raw_bytes)
    return buffer.getvalue()


def _extract_http_error_detail(exc: urllib.error.HTTPError, api_key: str) -> str:
    try:
        raw = exc.read().decode("utf-8", errors="replace").strip()
    except Exception:
        return ""
    if not raw:
        return ""
    message = ""
    try:
        parsed = json.loads(raw)
        err_obj = parsed.get("error") if isinstance(parsed, dict) else None
        if isinstance(err_obj, dict) and isinstance(err_obj.get("message"), str):
            message = err_obj["message"].strip()
    except ValueError:
        message = ""
    if not message:
        message = " ".join(raw.split())
    if api_key and api_key in message:
        message = message.replace(api_key, "[REDACTED]")
    return message[:180]


def _call_gemini_tts(text: str, model: str, voice_name: str, api_key: str) -> bytes:
    safe_model = urllib.parse.quote(model, safe=".-_")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{safe_model}:generateContent"
    # Pass text strictly verbatim: Gemini 3.8 TTS reads parts[0].text aloud.
    payload = {
        "contents": [{"parts": [{"text": text}]}],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "voiceConfig": {
                    "prebuiltVoiceConfig": {"voiceName": voice_name},
                },
            },
        },
    }
    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "x-goog-api-key": api_key,
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
            body = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code == 429:
            logger.warning("Gemini TTS free-tier rate limit hit (model=%s)", model)
            raise GeminiTtsRateLimitError(RATE_LIMIT_MESSAGE) from exc
        detail = _extract_http_error_detail(exc, api_key)
        logger.warning("Gemini TTS HTTP %s (model=%s): %s", exc.code, model, detail)
        if detail:
            raise GeminiTtsUpstreamError(
                f"Gemini TTS failed (HTTP {exc.code}): {detail}"
            ) from exc
        raise GeminiTtsUpstreamError(f"Gemini TTS failed (HTTP {exc.code}).") from exc
    except (urllib.error.URLError, TimeoutError) as exc:
        logger.warning("Gemini TTS network/timeout error (model=%s): %s", model, exc)
        raise GeminiTtsUpstreamError(
            "Gemini TTS request timed out or failed due to a network error."
        ) from exc
    except ValueError as exc:
        raise GeminiTtsUpstreamError("Gemini TTS returned invalid JSON.") from exc

    candidates = body.get("candidates") or []
    if not candidates:
        raise GeminiTtsUpstreamError("Gemini TTS response contained no candidates.")
    parts = (candidates[0].get("content") or {}).get("parts") or []
    inline_data = None
    for part in parts:
        if isinstance(part, dict):
            candidate_data = part.get("inlineData") or part.get("inline_data")
            if isinstance(candidate_data, dict) and candidate_data.get("data"):
                inline_data = candidate_data
                break

    if not inline_data:
        raise GeminiTtsUpstreamError("Gemini TTS response contained no audio data.")

    mime_type = str(inline_data.get("mimeType") or inline_data.get("mime_type") or "")
    try:
        raw_audio = base64.b64decode(inline_data["data"])
    except (ValueError, TypeError) as exc:
        raise GeminiTtsUpstreamError("Gemini TTS returned invalid base64 audio.") from exc

    return pcm_or_wav_to_wav_bytes(raw_audio, mime_type)


def synthesize_wav_bytes(
    text: str,
    voice_id: str,
    *,
    env: Mapping[str, str] | None = None,
    api_caller: Callable[[str, str, str, str], bytes] | None = None,
) -> bytes:
    """Synthesize verbatim text via Gemini 3.8 TTS into 16-bit mono WAV bytes with LRU cache."""
    if not isinstance(text, str):
        raise ValueError("Text must be a string.")
    cleaned_text = text.strip()
    if not cleaned_text:
        raise ValueError("Text must not be empty.")

    spec = _VOICE_SPEC_BY_ID.get(voice_id)
    if spec is None:
        raise ValueError(f"Unsupported Gemini TTS voice '{voice_id}'.")

    source = _get_env(env)
    api_key = source.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise GeminiTtsConfigError("GEMINI_API_KEY is not configured in backend/.env.")

    model = _resolve_model(spec["tier"], source)
    voice_name = spec["voiceName"]
    text_hash = hashlib.sha256(cleaned_text.encode("utf-8")).hexdigest()
    cache_key = (model, voice_name, text_hash)

    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    caller = api_caller if api_caller is not None else _call_gemini_tts
    wav_bytes = caller(cleaned_text, model, voice_name, api_key)
    _cache_set(cache_key, wav_bytes)
    return wav_bytes
