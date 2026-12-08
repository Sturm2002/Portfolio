from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Optional

import numpy as np

from . import config

try:
    from faster_whisper import WhisperModel  # type: ignore
except Exception:  # pragma: no cover
    WhisperModel = None  # type: ignore


@dataclass(slots=True)
class WhisperInfo:
    language: Optional[str] = None
    language_probability: Optional[float] = None
    no_speech_prob: Optional[float] = None
    duration: Optional[float] = None


class WhisperEngine:
    def __init__(self) -> None:
        self.model: Optional[Any] = None

    def load(self) -> None:
        if WhisperModel is None:
            raise RuntimeError(
                "faster-whisper ist nicht installiert. "
                "Installiere z.B. `pip install faster-whisper` (und ggf. ffmpeg), "
                "oder passe die STT-Engine an."
            )

        self.model = WhisperModel(
            config.WHISPER_MODEL,
            device=config.WHISPER_DEVICE,
            compute_type=config.WHISPER_COMPUTE,
        )

    def transcribe_int16(self, audio_i16: np.ndarray) -> str:
        if self.model is None:
            self.load()

        # int16 -> float32 [-1..1]
        audio_f = (audio_i16.astype(np.float32) / 32768.0).copy()

        segments, info = self.model.transcribe(
            audio_f,
            language=config.WHISPER_LANGUAGE,
            vad_filter=config.WHISPER_VAD_FILTER,
            vad_parameters={
                "min_speech_duration_ms": config.WHISPER_VAD_MIN_SPEECH_MS,
                "min_silence_duration_ms": config.WHISPER_VAD_MIN_SILENCE_MS,
                "speech_pad_ms": config.WHISPER_VAD_SPEECH_PAD_MS,
            },
            initial_prompt=config.WHISPER_INITIAL_PROMPT,
        )

        # no_speech safety
        try:
            if getattr(info, "no_speech_prob", 0.0) >= config.WHISPER_NO_SPEECH_PROB_DROP:
                return ""
        except Exception:
            pass

        parts: List[str] = []
        for seg in segments:
            s = (seg.text or "").strip()
            if s:
                parts.append(s)

        return " ".join(parts).strip()
