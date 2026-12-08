# tts.py
from __future__ import annotations

import os
import sys
import wave
import shutil
import tempfile
import threading
import uuid
import subprocess
from typing import Optional

from config import PiperConfig

try:
    import winsound  # type: ignore
except Exception:
    winsound = None


class TtsEngine:
    """
    Piper TTS Engine (winsound-only).
    - ruft piper als Prozess auf
    - erzeugt WAV in temp
    - spielt WAV mit winsound synchron ab
    """

    def __init__(self, enabled: bool = True, cfg: Optional[PiperConfig] = None):
        self.enabled = enabled
        self.cfg = cfg or PiperConfig()
        self._lock = threading.Lock()

        if not self.enabled:
            return

        if winsound is None or not sys.platform.startswith("win"):
            raise RuntimeError("winsound ist nur unter Windows verfügbar.")

        # piper binary check
        pbin = self.cfg.piper_bin
        ok_bin = os.path.isfile(pbin) or (shutil.which(pbin) is not None)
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

    def speak(self, text: str) -> None:
        if not self.enabled:
            return

        text = (text or "").strip()
        if not text:
            return

        # Lock: verhindert gleichzeitige Piper-Prozesse + Playback-Chaos
        with self._lock:
            wav_path = self._synthesize_to_wav(text)
            if not wav_path:
                return
            self._play_wav(wav_path)
            self._cleanup_wav(wav_path)

    def _synthesize_to_wav(self, text: str) -> Optional[str]:
        wav_path = os.path.join(self._tmp_dir, f"tts_{uuid.uuid4().hex}.wav")

        args = [
            self.cfg.piper_bin,
            "--model", self.cfg.model_path,
            "--output_file", wav_path,
            "--length_scale", str(self.cfg.length_scale),
            "--noise_scale", str(self.cfg.noise_scale),
            "--noise_w", str(self.cfg.noise_w),
        ]

        # Optional: espeak-data explizit
        espeak_data_path = getattr(self.cfg, "espeak_data_path", None)
        if espeak_data_path:
            args += ["--espeak_data", espeak_data_path]

        if self.cfg.speaker is not None:
            args += ["--speaker", str(self.cfg.speaker)]

        # wichtig: Piper im EXE-Ordner starten, damit espeak-ng-data relativ gefunden wird
        piper_cwd = os.path.dirname(os.path.abspath(self.cfg.piper_bin)) if os.path.isfile(self.cfg.piper_bin) else None

        if getattr(self.cfg, "debug", False):
            print("[TTS] piper cwd:", piper_cwd)
            print("[TTS] piper cmd:", " ".join(map(str, args)))

        try:
            proc = subprocess.run(
                args,
                input=text.encode("utf-8"),
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                check=False,
                cwd=piper_cwd,
            )
        except Exception as e:
            print("[TTS] Piper subprocess error:", e)
            return None

        out = proc.stdout.decode("utf-8", errors="replace").strip()
        err = proc.stderr.decode("utf-8", errors="replace").strip()

        if proc.returncode != 0:
            print("[TTS] Piper failed. rc=", proc.returncode)
            if out:
                print("[TTS] Piper stdout:", out)
            if err:
                print("[TTS] Piper stderr:", err)
            return None

        if not os.path.isfile(wav_path):
            print("[TTS] WAV wurde nicht erstellt:", wav_path)
            if err:
                print("[TTS] Piper stderr:", err)
            return None

        size = os.path.getsize(wav_path)
        if size < 44:
            print("[TTS] WAV zu klein/kaputt:", wav_path, "bytes=", size)
            if err:
                print("[TTS] Piper stderr:", err)
            return None

        # optionaler sanity check: ist WAV lesbar?
        try:
            with wave.open(wav_path, "rb") as wf:
                _ = wf.getnframes()
        except Exception as e:
            print("[TTS] WAV read check failed:", e)
            return None

        return wav_path

    def _play_wav(self, wav_path: str) -> None:
        # Stoppt evtl. noch laufenden Sound (selten nötig, aber robust)
        winsound.PlaySound(None, winsound.SND_PURGE)

        # SND_SYNC = blockierend, SND_NODEFAULT = kein System-Beep bei Fehler
        flags = winsound.SND_FILENAME | winsound.SND_SYNC | winsound.SND_NODEFAULT

        try:
            ok = winsound.PlaySound(wav_path, flags)
            if ok is False and getattr(self.cfg, "debug", False):
                print("[TTS] winsound.PlaySound returned False")
        except Exception as e:
            print("[TTS] winsound playback failed:", e)

    def _cleanup_wav(self, wav_path: str) -> None:
        # optional aus config steuerbar
        keep = bool(getattr(self.cfg, "keep_wavs", False))
        if keep:
            return
        try:
            os.remove(wav_path)
        except OSError:
            pass


# ----------------------------
# Globaler “Service”-Wrapper
# ----------------------------

_engine: Optional[TtsEngine] = None


def init(*, enabled: bool, cfg: PiperConfig) -> None:
    """Muss exakt 1x in deiner main.py aufgerufen werden."""
    global _engine
    _engine = TtsEngine(enabled=enabled, cfg=cfg)


def talk(text: str) -> None:
    """Danach überall benutzen: tts.talk('Hallo')"""
    if _engine is None:
        raise RuntimeError("TTS ist nicht initialisiert. Rufe zuerst tts.init(...) in main.py auf.")
    _engine.speak(text)


def is_ready() -> bool:
    return _engine is not None
