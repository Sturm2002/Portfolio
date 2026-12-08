# app/tts.py
from __future__ import annotations

import os
import sys
import time
import wave
import shutil
import tempfile
import threading
import subprocess
from dataclasses import dataclass
from typing import Optional

# Optional: schöneres Playback (empfohlen)
try:
    import simpleaudio as sa  # pip install simpleaudio
except Exception:
    sa = None

# Windows-Fallback ohne extra Abhängigkeiten
try:
    import winsound  # type: ignore
except Exception:
    winsound = None


@dataclass
class PiperConfig:
    # Pfad zum piper Binary (oder einfach "piper", wenn im PATH)
    piper_bin: str = "piper"

    # Pfad zum .onnx Modell
    model_path: str = r"models\piper\de_DE.onnx"

    # Optional: Speaker-ID (falls Multi-Speaker Modell)
    speaker: Optional[int] = None

    # Geschwindigkeit (1.0 normal; >1 schneller; <1 langsamer)
    length_scale: float = 1.0

    # Noise (Stimme “rauer/weicher” je nach Modell)
    noise_scale: float = 0.667

    # NoiseW (Prosodie)
    noise_w: float = 0.8

    # Ausgabe-Lautstärke (Playback)
    volume: float = 1.0

    # Debug
    debug: bool = False


class TtsEngine:
    """
    Piper TTS Engine.
    - ruft piper als Prozess auf
    - erzeugt WAV in temp
    - spielt WAV ab (simpleaudio bevorzugt, sonst winsound)
    """

    def __init__(self, enabled: bool = True, cfg: Optional[PiperConfig] = None):
        self.enabled = enabled
        self.cfg = cfg or PiperConfig()
        self._lock = threading.Lock()

        if not self.enabled:
            return

        # piper binary check
        pbin = self.cfg.piper_bin
        if os.path.isfile(pbin):
            ok_bin = True
        else:
            ok_bin = shutil.which(pbin) is not None

        if not ok_bin:
            raise RuntimeError(
                f"Piper Binary nicht gefunden: {pbin!r}. "
                f"Setze PiperConfig.piper_bin auf den vollen Pfad oder füge es zum PATH hinzu."
            )

        if not os.path.isfile(self.cfg.model_path):
            raise RuntimeError(
                f"Piper Modell nicht gefunden: {self.cfg.model_path!r}. "
                f"Setze PiperConfig.model_path korrekt (Pfad zum .onnx)."
            )

        # Temp dir für wav output
        self._tmp_dir = os.path.join(tempfile.gettempdir(), "jarvis_tts")
        os.makedirs(self._tmp_dir, exist_ok=True)

    def speak(self, text: str):
        if not self.enabled:
            return
        text = (text or "").strip()
        if not text:
            return

        with self._lock:
            wav_path = self._synthesize_to_wav(text)
            if not wav_path:
                return
            self._play_wav(wav_path)

    def _synthesize_to_wav(self, text: str) -> Optional[str]:
        """
        Returns path to generated wav.
        """
        # Unique filename per call (verhindert “zweites Mal kein Ton” durch File-Locks/Overwrite)
        ts = int(time.time() * 1000)
        wav_path = os.path.join(self._tmp_dir, f"tts_{ts}.wav")

        args = [
            self.cfg.piper_bin,
            "--model", self.cfg.model_path,
            "--output_file", wav_path,
            "--length_scale", str(self.cfg.length_scale),
            "--noise_scale", str(self.cfg.noise_scale),
            "--noise_w", str(self.cfg.noise_w),
        ]

        if self.cfg.speaker is not None:
            args += ["--speaker", str(self.cfg.speaker)]

        if self.cfg.debug:
            print("[TTS] piper cmd:", " ".join(map(str, args)))

        try:
            # Text -> stdin
            proc = subprocess.run(
                args,
                input=text.encode("utf-8"),
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                check=False,
            )
        except Exception as e:
            print("[TTS] Piper subprocess error:", e)
            return None

        if proc.returncode != 0:
            err = proc.stderr.decode("utf-8", errors="replace")
            print("[TTS] Piper failed:", err.strip() or f"returncode={proc.returncode}")
            return None

        if not os.path.isfile(wav_path) or os.path.getsize(wav_path) < 44:
            print("[TTS] Piper produced no/invalid wav.")
            return None

        return wav_path

    def _play_wav(self, wav_path: str):
        """
        Plays wav file (blocking).
        """
        # bevorzugt: simpleaudio
        if sa is not None:
            try:
                wave_obj = sa.WaveObject.from_wave_file(wav_path)
                play_obj = wave_obj.play()
                play_obj.wait_done()
                return
            except Exception as e:
                print("[TTS] simpleaudio playback failed:", e)

        # Windows fallback: winsound
        if winsound is not None and sys.platform.startswith("win"):
            try:
                winsound.PlaySound(wav_path, winsound.SND_FILENAME)
                return
            except Exception as e:
                print("[TTS] winsound playback failed:", e)

        print("[TTS] Kein Audio-Backend verfügbar. Installiere z.B.: pip install simpleaudio")
