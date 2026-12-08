# config.py
from __future__ import annotations
from dataclasses import dataclass
from typing import Optional

@dataclass(frozen=True)
class PiperConfig:
    piper_bin: str = "piper"
    model_path: str = "models/piper/voice.onnx"

    # NEU: wenn gesetzt, wird "--espeak_data <pfad>" übergeben
    espeak_data_path: Optional[str] = None

    speaker: Optional[int] = None
    length_scale: float = 1.0
    noise_scale: float = 0.667
    noise_w: float = 0.8

    debug: bool = False

    # Debug/Forensik
    keep_wavs: bool = False  # True: WAVs behalten
    cleanup_wavs: bool = True  # True: nach Playback löschen (wenn keep_wavs=False)

TTS_ENABLED: bool = True
TTS = PiperConfig(debug=True, keep_wavs=False, cleanup_wavs=True)
