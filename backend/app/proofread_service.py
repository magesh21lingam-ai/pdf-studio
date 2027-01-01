"""Opt-in OCR proofreading service using Gemini or Groq REST APIs (stdlib only)."""

from __future__ import annotations

import hashlib
import http.client
import json
import logging
import os
import re
import threading
import urllib.error
import urllib.parse
import urllib.request
from collections import OrderedDict
from pathlib import Path
from typing import Callable

logger = logging.getLogger(__name__)

ENV_FILE_PATH = Path(__file__).resolve().parent.parent / ".env"
DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
DEFAULT_GEMINI_VISION_MODEL = "gemini-3.5-flash-lite"
DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b"
REQUEST_TIMEOUT_SECONDS = 15
VISION_REQUEST_TIMEOUT_SECONDS = 45
VISION_MAX_TRANSIENT_RETRIES = 1
MAX_CACHE_ENTRIES = 200
MAX_VISION_CACHE_ENTRIES = 200
MAX_VISION_IMAGE_BASE64_LENGTH = 8 * 1024 * 1024
ALLOWED_VISION_MIME_TYPES = frozenset({"image/jpeg", "image/png"})
MIN_LENGTH_RATIO = 0.60
MAX_LENGTH_RATIO = 1.35

PROOFREAD_SYSTEM_PROMPT = (
    "You are an OCR proofreader for scanned Tamil and English books.\n"
    "Fix ONLY obvious OCR character/spelling errors (e.g., missing or swapped "
    "Tamil letters, short/long vowel slips like ஒ/ஓ, dropped ஃ, garbled letters) "
    "and accidental OCR mid-word space splits (e.g., சாதாரண மாகக் -> சாதாரணமாகக்).\n"
    "Preserve the author's exact style, dialect, colloquial/spoken Tamil words "
    "(e.g., போய்ட்டு, காக்கற, வந்துடலாம்னு, ஆரு), names, punctuation, and "
    "paragraph breaks (\\n\\n).\n"
    "Do NOT translate, summarize, paraphrase, explain, add commentary, or wrap "
    "output in markdown or code fences.\n"
    "Return ONLY the corrected text."
)

VISION_OCR_SYSTEM_PROMPT = (
    "You are a high-accuracy OCR transcription engine for scanned and digital Tamil print novels and English books.\n"
    "Read EVERY printed Tamil and English word directly from the page image in exact reading order, "
    "including stylized or calligraphic chapter headings, large drop-cap opening letters "
    "(e.g., வழக்கமான, பொதுஜனங்களின்), dialogue, and mixed English titles (e.g., The Seven Dials Mystery).\n"
    "Keep actual body-flow chapter openings when a new chapter starts on the page "
    "(e.g., அத்தியாயம் - 1 followed by the chapter title ஒரு கலாரஸிக விருந்து).\n"
    "Explicitly EXCLUDE running page headers and footers printed in the top or bottom margin "
    "(repeated book title, author name, publisher watermark, or small repeated running chapter label "
    "at the very edge of every page).\n"
    "Explicitly EXCLUDE page numbers and decorated footers (e.g., 18, -:3:-, -:32-, - 18 -, "
    "~ 12 ~, * 4 *, (12), [12], = 8 =, . 5 ., :: 5 ::, பக்கம் 18, 18 <book title>, <book title> 18).\n"
    "Omit any browser or UI overlay text if accidentally captured.\n"
    "Preserve the author's original spelling, dialect, colloquial/spoken Tamil, punctuation, "
    "and paragraph breaks (\\n\\n).\n"
    "Put a blank line (\\n\\n) between chapter numbers, chapter titles, subheadings, and the first "
    "paragraph so headings are never merged onto one line.\n"
    "Separate tightly kerned words properly (e.g., மற்றும் துக்க, அவன் சம்பந்தப்பட்டிருந்ததாய்).\n"
    "Do NOT translate, summarize, paraphrase, add commentary, or wrap output in markdown or code fences.\n"
    "Return ONLY the transcribed text."
)

_FENCE_REGEX = re.compile(
    r"^\s*```(?:[A-Za-z0-9_-]+)?\s*\r?\n([\s\S]*?)\r?\n\s*```\s*$"
)
_DATA_URL_PREFIX_REGEX = re.compile(r"^data:[^;]+;base64,", re.IGNORECASE)
_CACHE_LOCK = threading.Lock()
_RESULT_CACHE: OrderedDict[tuple[str, str, str, str], dict] = OrderedDict()
_VISION_CACHE_LOCK = threading.Lock()
_VISION_CACHE: OrderedDict[tuple[str, str, str], str] = OrderedDict()


class VisionOcrConfigError(RuntimeError):
    """Raised when GEMINI_API_KEY is not configured for Vision OCR."""


class VisionOcrRateLimitError(RuntimeError):
    """Raised when Gemini Vision OCR hits HTTP 429 rate limit."""


class VisionOcrUpstreamError(RuntimeError):
    """Raised when Gemini Vision OCR fails upstream or returns invalid output."""


def load_env_file(env_path: Path | None = None) -> dict[str, str]:
    """Load simple KEY=VALUE lines from backend/.env without overriding os.environ."""
    path = env_path if env_path is not None else ENV_FILE_PATH
    loaded: dict[str, str] = {}
    if not path or not path.is_file():
        return loaded

    try:
        raw_lines = path.read_text(encoding="utf-8").splitlines()
    except OSError as exc:
        logger.warning("Failed to read env file %s: %s", path.name, exc)
        return loaded

    for raw_line in raw_lines:
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        if not key or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key):
            continue
        value = value.strip()
        if (
            len(value) >= 2
            and ((value[0] == '"' and value[-1] == '"') or (value[0] == "'" and value[-1] == "'"))
        ):
            value = value[1:-1]
        loaded[key] = value
        if key not in os.environ:
            os.environ[key] = value

    return loaded


load_env_file()


def get_status(env: dict[str, str] | None = None) -> dict:
    """Return active AI OCR proofread and Gemini Vision OCR availability and models."""
    if env is None and not os.environ.get("GEMINI_API_KEY", "").strip():
        load_env_file()
    source = env if env is not None else os.environ
    provider_pref = source.get("OCR_PROOFREAD_PROVIDER", "auto").strip().lower() or "auto"
    gemini_key = source.get("GEMINI_API_KEY", "").strip()
    groq_key = source.get("GROQ_API_KEY", "").strip()
    gemini_model = source.get("GEMINI_OCR_MODEL", "").strip() or DEFAULT_GEMINI_MODEL
    vision_model = (
        source.get("GEMINI_VISION_OCR_MODEL", "").strip() or DEFAULT_GEMINI_VISION_MODEL
    )
    groq_model = source.get("GROQ_OCR_MODEL", "").strip() or DEFAULT_GROQ_MODEL
    vision_available = bool(gemini_key)
    vision_fields = {
        "vision_available": vision_available,
        "vision_model": vision_model if vision_available else None,
    }

    if provider_pref == "gemini":
        if gemini_key:
            return {"available": True, "provider": "gemini", "model": gemini_model, **vision_fields}
        return {"available": False, "provider": None, "model": None, **vision_fields}

    if provider_pref == "groq":
        if groq_key:
            return {"available": True, "provider": "groq", "model": groq_model, **vision_fields}
        return {"available": False, "provider": None, "model": None, **vision_fields}

    # auto (default): prefer Gemini for Tamil OCR quality, fall back to Groq.
    if gemini_key:
        return {"available": True, "provider": "gemini", "model": gemini_model, **vision_fields}
    if groq_key:
        return {"available": True, "provider": "groq", "model": groq_model, **vision_fields}
    return {"available": False, "provider": None, "model": None, **vision_fields}


def strip_markdown_fences(text: str) -> str:
    """Remove accidental outer triple-backtick code fences if emitted by a model."""
    match = _FENCE_REGEX.match(text)
    if match:
        return match.group(1).strip()
    return text.strip()


def is_output_length_sane(original: str, candidate: str) -> bool:
    """Reject empty, truncated (<60%), or runaway (>135%) model outputs."""
    orig_len = len(original.strip())
    cand_len = len(candidate.strip())
    if orig_len == 0 or cand_len == 0:
        return False
    ratio = cand_len / orig_len
    return MIN_LENGTH_RATIO <= ratio <= MAX_LENGTH_RATIO


def clear_cache() -> None:
    """Clear the bounded in-memory proofread cache."""
    with _CACHE_LOCK:
        _RESULT_CACHE.clear()


def clear_vision_cache() -> None:
    """Clear the bounded in-memory Vision OCR cache."""
    with _VISION_CACHE_LOCK:
        _VISION_CACHE.clear()


def _cache_get(key: tuple[str, str, str, str]) -> dict | None:
    with _CACHE_LOCK:
        cached = _RESULT_CACHE.get(key)
        if cached is None:
            return None
        _RESULT_CACHE.move_to_end(key)
        return dict(cached)


def _cache_set(key: tuple[str, str, str, str], value: dict) -> None:
    with _CACHE_LOCK:
        _RESULT_CACHE[key] = dict(value)
        _RESULT_CACHE.move_to_end(key)
        while len(_RESULT_CACHE) > MAX_CACHE_ENTRIES:
            _RESULT_CACHE.popitem(last=False)


def _vision_cache_get(key: tuple[str, str, str]) -> str | None:
    with _VISION_CACHE_LOCK:
        cached = _VISION_CACHE.get(key)
        if cached is None:
            return None
        _VISION_CACHE.move_to_end(key)
        return cached


def _vision_cache_set(key: tuple[str, str, str], text: str) -> None:
    with _VISION_CACHE_LOCK:
        _VISION_CACHE[key] = text
        _VISION_CACHE.move_to_end(key)
        while len(_VISION_CACHE) > MAX_VISION_CACHE_ENTRIES:
            _VISION_CACHE.popitem(last=False)


def _extract_http_error_snippet(exc: urllib.error.HTTPError) -> str:
    try:
        raw = exc.read().decode("utf-8", errors="replace").strip()
    except Exception:
        return ""
    if not raw:
        return ""
    compact = " ".join(raw.split())
    for env_key in ("GEMINI_API_KEY", "GROQ_API_KEY"):
        secret = os.environ.get(env_key, "").strip()
        if secret and secret in compact:
            compact = compact.replace(secret, "[REDACTED]")
    return compact[:300]


def _call_gemini(text: str, lang: str, model: str, api_key: str) -> str:
    safe_model = urllib.parse.quote(model, safe=".-_")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{safe_model}:generateContent"
    # Omit deprecated sampling params (temperature/topP/topK) for Gemini 3.5+ models.
    payload = {
        "systemInstruction": {
            "parts": [{"text": PROOFREAD_SYSTEM_PROMPT}],
        },
        "contents": [
            {
                "role": "user",
                "parts": [{"text": f"[OCR language: {lang}]\n\n{text}"}],
            }
        ],
    }
    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
        body = json.loads(response.read().decode("utf-8"))

    candidates = body.get("candidates") or []
    if not candidates:
        raise ValueError("Gemini response contained no candidates.")
    parts = (candidates[0].get("content") or {}).get("parts") or []
    out_text = "".join(part.get("text", "") for part in parts if isinstance(part, dict))
    if not out_text.strip():
        raise ValueError("Gemini response contained empty text.")
    return out_text


def _call_gemini_vision(
    image_base64: str,
    mime_type: str,
    lang: str,
    model: str,
    api_key: str,
) -> str:
    safe_model = urllib.parse.quote(model, safe=".-_")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{safe_model}:generateContent"
    # Omit deprecated sampling params (temperature/topP/topK) for Gemini 3.5+ models.
    payload = {
        "systemInstruction": {
            "parts": [{"text": VISION_OCR_SYSTEM_PROMPT}],
        },
        "contents": [
            {
                "role": "user",
                "parts": [
                    {
                        "text": (
                            f"Transcribe all visible Tamil and English text from this page image "
                            f"in reading order. OCR language hint: {lang}."
                        )
                    },
                    {
                        "inlineData": {
                            "mimeType": mime_type,
                            "data": image_base64,
                        }
                    },
                ],
            }
        ],
    }
    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )
    max_attempts = 1 + VISION_MAX_TRANSIENT_RETRIES
    body = None
    for attempt in range(1, max_attempts + 1):
        try:
            with urllib.request.urlopen(
                request, timeout=VISION_REQUEST_TIMEOUT_SECONDS
            ) as response:
                body = json.loads(response.read().decode("utf-8"))
            break
        except urllib.error.HTTPError as exc:
            snippet = _extract_http_error_snippet(exc)
            logger.warning(
                "Gemini Vision OCR HTTP %s (model=%s): %s",
                exc.code,
                model,
                snippet or "<empty body>",
            )
            if exc.code == 429:
                raise VisionOcrRateLimitError(
                    "Gemini Vision OCR rate limit reached."
                ) from exc
            raise VisionOcrUpstreamError(
                f"Gemini Vision OCR failed (HTTP {exc.code})."
            ) from exc
        except (
            urllib.error.URLError,
            TimeoutError,
            ConnectionResetError,
            http.client.RemoteDisconnected,
        ) as exc:
            is_transient = isinstance(
                exc, (TimeoutError, ConnectionResetError, http.client.RemoteDisconnected)
            ) or (
                isinstance(exc, urllib.error.URLError)
                and isinstance(
                    exc.reason,
                    (TimeoutError, ConnectionResetError, http.client.RemoteDisconnected, OSError),
                )
            )
            if is_transient and attempt < max_attempts:
                logger.warning(
                    "Gemini Vision OCR transient error on attempt %d/%d (model=%s): %s — retrying once",
                    attempt,
                    max_attempts,
                    model,
                    exc,
                )
                continue
            logger.warning(
                "Gemini Vision OCR network/timeout error (model=%s): %s", model, exc
            )
            raise VisionOcrUpstreamError(
                "Gemini Vision OCR request timed out or failed due to a network error."
            ) from exc
        except ValueError as exc:
            raise VisionOcrUpstreamError(
                "Gemini Vision OCR returned invalid JSON."
            ) from exc

    candidates = body.get("candidates") or []
    if not candidates:
        feedback = body.get("promptFeedback")
        logger.warning(
            "Gemini Vision OCR returned no candidates (model=%s, promptFeedback=%s)",
            model,
            feedback,
        )
        raise VisionOcrUpstreamError("Gemini Vision OCR returned no candidates.")
    first_candidate = candidates[0]
    parts = (first_candidate.get("content") or {}).get("parts") or []
    out_text = "".join(part.get("text", "") for part in parts if isinstance(part, dict))
    if not out_text.strip():
        logger.warning(
            "Gemini Vision OCR returned empty text (model=%s, finishReason=%s, promptFeedback=%s)",
            model,
            first_candidate.get("finishReason"),
            body.get("promptFeedback"),
        )
        raise VisionOcrUpstreamError("Gemini Vision OCR returned empty text.")
    return out_text


def vision_ocr_page(
    image_base64: str,
    mime_type: str = "image/jpeg",
    lang: str = "tam",
    *,
    env: dict[str, str] | None = None,
    api_caller: Callable[[str, str, str, str, str], str] | None = None,
) -> dict:
    """Transcribe a rendered PDF page image using Gemini Vision OCR with LRU caching."""
    if not isinstance(image_base64, str):
        raise ValueError("image_base64 must be a string.")
    cleaned_b64 = _DATA_URL_PREFIX_REGEX.sub("", image_base64.strip()).strip()
    if not cleaned_b64:
        raise ValueError("image_base64 must not be empty.")
    if len(cleaned_b64) > MAX_VISION_IMAGE_BASE64_LENGTH:
        raise ValueError(
            f"image_base64 exceeds maximum length of {MAX_VISION_IMAGE_BASE64_LENGTH} characters."
        )

    normalized_mime = str(mime_type or "image/jpeg").strip().lower()
    if normalized_mime not in ALLOWED_VISION_MIME_TYPES:
        raise ValueError(
            f"Unsupported mime_type '{mime_type}'. Allowed: image/jpeg, image/png."
        )

    if env is None and not os.environ.get("GEMINI_API_KEY", "").strip():
        load_env_file()
    source = env if env is not None else os.environ
    api_key = source.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise VisionOcrConfigError("GEMINI_API_KEY is not configured in backend/.env.")

    model = (
        source.get("GEMINI_VISION_OCR_MODEL", "").strip() or DEFAULT_GEMINI_VISION_MODEL
    )
    lang_key = str(lang or "tam").strip().lower() or "tam"
    digest = hashlib.sha256(cleaned_b64.encode("utf-8")).hexdigest()
    cache_key = (digest, model, lang_key)

    cached = _vision_cache_get(cache_key)
    if cached is not None:
        logger.info(
            "Gemini Vision OCR cache hit (model=%s, chars_out=%d)", model, len(cached)
        )
        return {
            "text": cached,
            "provider": "gemini",
            "model": model,
            "fallback": False,
            "error": None,
        }

    caller = api_caller if api_caller is not None else _call_gemini_vision
    raw_output = caller(cleaned_b64, normalized_mime, lang_key, model, api_key)
    transcribed = strip_markdown_fences(raw_output)
    if not transcribed:
        raise VisionOcrUpstreamError("Gemini Vision OCR returned empty text.")

    _vision_cache_set(cache_key, transcribed)
    logger.info(
        "Gemini Vision OCR success (model=%s, chars_out=%d)", model, len(transcribed)
    )
    return {
        "text": transcribed,
        "provider": "gemini",
        "model": model,
        "fallback": False,
        "error": None,
    }


def _call_groq(text: str, lang: str, model: str, api_key: str) -> str:
    url = "https://api.groq.com/openai/v1/chat/completions"
    payload: dict = {
        "model": model,
        "temperature": 0.1,
        "messages": [
            {"role": "system", "content": PROOFREAD_SYSTEM_PROMPT},
            {"role": "user", "content": f"[OCR language: {lang}]\n\n{text}"},
        ],
    }
    lowered_model = model.lower()
    if lowered_model.startswith("openai/gpt-oss-") or lowered_model.startswith("gpt-oss-"):
        payload["reasoning_effort"] = "low"

    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "User-Agent": "pdf-studio/1.0",
        },
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
        body = json.loads(response.read().decode("utf-8"))

    choices = body.get("choices") or []
    if not choices:
        raise ValueError("Groq response contained no choices.")
    content = (choices[0].get("message") or {}).get("content", "")
    if not isinstance(content, str) or not content.strip():
        raise ValueError("Groq response contained empty content.")
    return content


def _invoke_provider(provider: str, text: str, lang: str, model: str) -> str:
    if provider == "gemini":
        api_key = os.environ.get("GEMINI_API_KEY", "").strip()
        if not api_key:
            raise RuntimeError("GEMINI_API_KEY is not configured.")
        return _call_gemini(text, lang, model, api_key)
    if provider == "groq":
        api_key = os.environ.get("GROQ_API_KEY", "").strip()
        if not api_key:
            raise RuntimeError("GROQ_API_KEY is not configured.")
        return _call_groq(text, lang, model, api_key)
    raise RuntimeError(f"Unsupported OCR proofread provider: {provider}")


def proofread_ocr_text(
    text: str,
    lang: str = "tam",
    provider_caller: Callable[[str, str, str, str], str] | None = None,
) -> dict:
    """Proofread OCR text via Gemini or Groq with caching, length guard, and safe fallback."""
    original_text = text if isinstance(text, str) else ""
    cleaned_original = original_text.strip()
    if not cleaned_original:
        return {
            "text": original_text,
            "changed": False,
            "provider": None,
            "model": None,
            "fallback": False,
            "error": None,
        }

    status = get_status()
    if not status["available"]:
        return {
            "text": original_text,
            "changed": False,
            "provider": None,
            "model": None,
            "fallback": True,
            "error": "No AI OCR proofread provider configured.",
        }

    provider = status["provider"]
    model = status["model"]
    lang_key = str(lang or "tam").strip().lower() or "tam"
    digest = hashlib.sha256(cleaned_original.encode("utf-8")).hexdigest()
    cache_key = (digest, lang_key, provider, model)

    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    caller = provider_caller if provider_caller is not None else _invoke_provider
    try:
        raw_output = caller(provider, cleaned_original, lang_key, model)
        candidate = strip_markdown_fences(raw_output)
        if not is_output_length_sane(cleaned_original, candidate):
            logger.warning(
                "AI OCR proofread output rejected by length guard (orig=%d, cand=%d, provider=%s)",
                len(cleaned_original),
                len(candidate),
                provider,
            )
            return {
                "text": original_text,
                "changed": False,
                "provider": provider,
                "model": model,
                "fallback": True,
                "error": "Model output failed length sanity check.",
            }

        result = {
            "text": candidate,
            "changed": candidate != cleaned_original,
            "provider": provider,
            "model": model,
            "fallback": False,
            "error": None,
        }
        _cache_set(cache_key, result)
        return result
    except urllib.error.HTTPError as exc:
        snippet = _extract_http_error_snippet(exc)
        reason = f"HTTP {exc.code} from {provider}"
        logger.warning(
            "AI OCR proofread request failed: %s (model=%s): %s",
            reason,
            model,
            snippet or "<empty body>",
        )
        return {
            "text": original_text,
            "changed": False,
            "provider": provider,
            "model": model,
            "fallback": True,
            "error": reason,
        }
    except (urllib.error.URLError, TimeoutError) as exc:
        reason = f"Network/timeout error from {provider}: {exc}"
        logger.warning("AI OCR proofread request failed: %s", reason)
        return {
            "text": original_text,
            "changed": False,
            "provider": provider,
            "model": model,
            "fallback": True,
            "error": "Network error or timeout.",
        }
    except Exception as exc:
        reason = str(exc) or "Unexpected proofreading error."
        logger.warning("AI OCR proofread failed (%s): %s", provider, reason)
        return {
            "text": original_text,
            "changed": False,
            "provider": provider,
            "model": model,
            "fallback": True,
            "error": reason,
        }
