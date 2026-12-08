from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Dict, Any, List

import numpy as np
from faster_whisper import WhisperModel

from . import config


@dataclass
class WhisperInfo:
    language: Optional[str] = None
    language_probability: Optional[float] = None
    no_speech_prob: Optional[float] = None
    duration: Optional[float] = None


class WhisperEngine:
    def __init__(self):
        self.model: Optional[WhisperModel] = None

    def load(self) -> WhisperModel:
        if self.model is None:
            print("Loading Whisper model...")
            self.model = WhisperModel(
                config.WHISPER_MODEL,
                device=config.WHISPER_DEVICE,
                compute_type=config.WHISPER_COMPUTE,
            )
            print(
                f"Whisper loaded: {config.WHISPER_MODEL} "
                f"device={config.WHISPER_DEVICE} compute={config.WHISPER_COMPUTE}"
            )
        return self.model

    def transcribe_int16(self, audio_i16: np.ndarray) -> str:
        """
        Transkribiert int16 mono PCM @ 16kHz.
        Nutzt die eingebaute VAD-Funktion von faster-whisper (Silero VAD),
        damit Stille/Noise weniger oft zu Halluzinationen führt.
        """
        model = self.load()

        if audio_i16 is None or audio_i16.size == 0:
            return ""

        # int16 -> float32 [-1, 1]
        audio = audio_i16.astype(np.float32) / 32768.0

        # ===== VAD via faster-whisper =====
        # Wichtig: vad_filter schneidet Stille/Non-Speech weg.
        # vad_parameters sind optional; gute Startwerte:
        vad_filter = getattr(config, "WHISPER_VAD_FILTER", True)

        vad_params: Dict[str, Any] = {
            # Entfernt sehr kurze Blips
            "min_speech_duration_ms": getattr(config, "WHISPER_VAD_MIN_SPEECH_MS", 250),
            # Wie viel Stille als Trenner gilt (größer = weniger harte Cuts)
            "min_silence_duration_ms": getattr(config, "WHISPER_VAD_MIN_SILENCE_MS", 200),
            # Optional: padding an Sprachsegmenten, damit Wortanfänge nicht fehlen
            "speech_pad_ms": getattr(config, "WHISPER_VAD_SPEECH_PAD_MS", 200),
        }

        # Optionaler "Anti-Halluzination" Filter (Whisper-intern)
        no_speech_threshold = getattr(config, "NO_SPEECH_THRESHOLD", None)

        segments, info = model.transcribe(
            audio,
            language=getattr(config, "WHISPER_LANGUAGE", "de"),
            initial_prompt=getattr(config, "WHISPER_INITIAL_PROMPT", None),
            beam_size=getattr(config, "WHISPER_BEAM_SIZE", 1),
            temperature=getattr(config, "WHISPER_TEMPERATURE", 0.0),
            condition_on_previous_text=getattr(config, "WHISPER_COND_PREV_TEXT", False),

            # === VAD an/aus ===
            vad_filter=vad_filter,
            vad_parameters=vad_params,

            # Optional (wenn du’s nutzt)
            no_speech_threshold=no_speech_threshold,
        )

        # Wenn VAD aktiv ist und quasi nichts übrig bleibt -> leer zurückgeben
        # (segments ist ein Generator; wir konsumieren ihn einmal sauber)
        texts: List[str] = []
        for seg in segments:
            s = (seg.text or "").strip()
            if s:
                texts.append(s)

        if not texts:
            return ""

        # Zusätzlicher Safety-Check über no_speech_prob, falls verfügbar
        # (bei manchen Builds/Settings kann das None sein)
        try:
            nsp = getattr(info, "no_speech_prob", None)
            if nsp is not None:
                # typisch: 0.6..0.8 ist "sehr wahrscheinlich keine Sprache"
                thr = getattr(config, "WHISPER_NO_SPEECH_PROB_DROP", 0.75)
                if nsp >= thr:
                    return ""
        except Exception:
            pass

        return " ".join(texts).strip()
