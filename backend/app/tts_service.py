"""Offline neural Tamil TTS service powered by indic-tiny-tts-tamil ONNX."""

from __future__ import annotations

import importlib.util
import io
import sys
import threading
import wave
from pathlib import Path
from typing import Literal

from . import gemini_tts_service

MODEL_DIR = Path(__file__).resolve().parent.parent / "models" / "indic-tiny-tts-tamil"
ENGINE_NAME = "indic-tiny-tts-tamil"
REQUIRED_MODEL_FILES = (
    MODEL_DIR / "config.json",
    MODEL_DIR / "onnx" / "text_encoder.onnx",
    MODEL_DIR / "onnx" / "flow_decoder.onnx",
    MODEL_DIR / "onnx" / "vocoder.onnx",
)
TTS_VOICES = (
    {
        "id": "indic-tiny:female",
        "label": "Indic Tiny Tamil · Female (Offline Neural)",
        "lang": "ta-IN",
        "group": "local_neural",
    },
    {
        "id": "indic-tiny:male",
        "label": "Indic Tiny Tamil · Male (Offline Neural)",
        "lang": "ta-IN",
        "group": "local_neural",
    },
)

_LOCK = threading.Lock()
_TTS_INSTANCE = None

FLOW_TEMPERATURE = 0.50
FIXED_SEED = 0
TARGET_ACTIVE_RMS = 0.13
ACTIVE_SAMPLE_THRESHOLD = 0.015
MIN_ACTIVE_SAMPLES = 100
SILENCE_RMS_FLOOR = 0.005
SILENCE_PEAK_FLOOR = 0.03
MIN_GAIN = 0.35
MAX_GAIN = 7.5
SOFT_LIMIT_KNEE = 0.85
SOFT_LIMIT_CEILING = 0.95
EDGE_FADE_MS = 5.0


def is_available() -> tuple[bool, str | None]:
    """Check model directory and runtime dependencies without loading weights into RAM."""
    if not MODEL_DIR.is_dir():
        return False, f"Model directory not found: {MODEL_DIR}"
    if not (MODEL_DIR / "indic_tiny_tts").is_dir():
        return False, "Missing indic_tiny_tts package inside model directory."
    missing_files = [p.name for p in REQUIRED_MODEL_FILES if not p.is_file()]
    if missing_files:
        return False, f"Missing model files: {', '.join(missing_files)}"
    if importlib.util.find_spec("onnxruntime") is None:
        return False, "Python package 'onnxruntime' is not installed."
    if importlib.util.find_spec("numpy") is None:
        return False, "Python package 'numpy' is not installed."
    return True, None


def get_status() -> dict:
    """Return combined availability and voice metadata for local and cloud neural TTS."""
    local_available, local_error = is_available()
    gemini_available, gemini_error = gemini_tts_service.is_available()

    voices: list[dict] = []
    if local_available:
        voices.extend(TTS_VOICES)
    if gemini_available:
        voices.extend(gemini_tts_service.get_available_voices())

    available = local_available or gemini_available
    engine = (
        ENGINE_NAME
        if local_available
        else gemini_tts_service.ENGINE_NAME
        if gemini_available
        else ENGINE_NAME
    )
    error = None if available else (local_error or gemini_error)
    return {
        "available": available,
        "engine": engine,
        "voices": voices,
        "error": error,
    }


def _get_tts_instance():
    """Lazy-load and cache TinyTTSOnnx under _LOCK."""
    global _TTS_INSTANCE
    if _TTS_INSTANCE is not None:
        return _TTS_INSTANCE

    available, error = is_available()
    if not available:
        raise RuntimeError(error or "Local Tamil neural TTS model is unavailable.")

    model_dir_str = str(MODEL_DIR)
    if model_dir_str not in sys.path:
        sys.path.insert(0, model_dir_str)

    from indic_tiny_tts import TinyTTSOnnx

    tts = TinyTTSOnnx.from_pretrained(model_dir_str)
    # Lower flow ODE noise temperature slightly (default 0.667 -> 0.50) to reduce pitch swings.
    if hasattr(tts, "temperature"):
        try:
            tts.temperature = min(float(tts.temperature), FLOW_TEMPERATURE)
        except (TypeError, ValueError):
            tts.temperature = FLOW_TEMPERATURE
    _TTS_INSTANCE = tts
    return _TTS_INSTANCE


def normalize_loudness(samples, sample_rate: int = 24000):
    """Apply DC removal, active-speech RMS normalization, soft knee limiting, and edge fades."""
    import numpy as np

    waveform = np.asarray(samples, dtype=np.float32).copy()
    if waveform.size == 0:
        return waveform

    # (a) Remove DC offset.
    waveform = waveform - np.mean(waveform)

    # (b)+(c) Measure RMS on active speech frames and converge toward target RMS.
    # Skip boosting true near-silence/noise floor (rms < 0.005 or peak < 0.03).
    def _active_rms(arr):
        active = arr[np.abs(arr) > ACTIVE_SAMPLE_THRESHOLD]
        if active.size >= MIN_ACTIVE_SAMPLES:
            return float(np.sqrt(np.mean(active * active)))
        return float(np.sqrt(np.mean(arr * arr)))

    raw_peak = float(np.max(np.abs(waveform)))
    initial_rms = _active_rms(waveform)
    if initial_rms >= SILENCE_RMS_FLOOR and raw_peak >= SILENCE_PEAK_FLOOR:
        total_gain = 1.0
        for _ in range(3):
            current_rms = _active_rms(waveform * total_gain)
            if current_rms < SILENCE_RMS_FLOOR:
                break
            next_gain = float(
                np.clip(total_gain * (TARGET_ACTIVE_RMS / current_rms), MIN_GAIN, MAX_GAIN)
            )
            if abs(next_gain - total_gain) < 0.01:
                total_gain = next_gain
                break
            total_gain = next_gain
        waveform = waveform * total_gain

    # (d) Soft knee limiter above 0.85, asymptotically capped at 0.95 (linear below 0.85).
    abs_scaled = np.abs(waveform)
    headroom = SOFT_LIMIT_CEILING - SOFT_LIMIT_KNEE
    over_mask = abs_scaled > SOFT_LIMIT_KNEE
    if np.any(over_mask):
        limited_mag = SOFT_LIMIT_KNEE + headroom * np.tanh(
            (abs_scaled[over_mask] - SOFT_LIMIT_KNEE) / headroom
        )
        waveform[over_mask] = np.sign(waveform[over_mask]) * limited_mag

    waveform = np.clip(waveform, -SOFT_LIMIT_CEILING, SOFT_LIMIT_CEILING)

    # (e) Tiny 5 ms linear fade-in / fade-out to avoid clicks across chunk boundaries.
    fade_len = min(int(round(sample_rate * (EDGE_FADE_MS / 1000.0))), waveform.size // 2)
    if fade_len > 0:
        waveform[:fade_len] *= np.linspace(0.0, 1.0, fade_len, dtype=np.float32)
        waveform[-fade_len:] *= np.linspace(1.0, 0.0, fade_len, dtype=np.float32)

    return waveform.astype(np.float32, copy=False)


def synthesize_wav_bytes(
    text: str,
    voice: Literal["female", "male"] = "female",
    speed: float = 1.0,
) -> bytes:
    """Synthesize text into 16-bit mono PCM WAV bytes (or b'' when skipped/empty)."""
    if not isinstance(text, str):
        raise ValueError("Text must be a string.")
    cleaned_text = text.strip()
    if not cleaned_text:
        raise ValueError("Text must not be empty.")
    if voice not in ("female", "male"):
        raise ValueError(f"Unsupported voice '{voice}'. Choose 'female' or 'male'.")

    try:
        numeric_speed = float(speed)
    except (TypeError, ValueError) as exc:
        raise ValueError("Speed must be a valid number.") from exc

    clamped_speed = max(0.6, min(2.0, numeric_speed))

    with _LOCK:
        tts = _get_tts_instance()
        wav = tts.synthesize(
            cleaned_text,
            voice=voice,
            speed=clamped_speed,
            seed=FIXED_SEED,
        )
        sample_rate = int(getattr(tts, "sample_rate", 24000))

    if wav is None or len(wav) == 0:
        return b""

    waveform = normalize_loudness(wav, sample_rate=sample_rate)
    pcm16_bytes = (waveform * 32767.0).astype("<i2").tobytes()

    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(sample_rate)
        wav_file.writeframes(pcm16_bytes)

    return buffer.getvalue()
