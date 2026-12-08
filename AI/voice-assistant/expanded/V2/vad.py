from __future__ import annotations

from dataclasses import dataclass
import time
import numpy as np

from .audio_utils import rms_int16
from . import config
from .node_state import NodeState

@dataclass
class VadDecision:
    started: bool = False
    ended: bool = False
    energy: float = 0.0

def vad_step(st: NodeState, pcm_i16: np.ndarray, now: float) -> VadDecision:
    """
    Ein einfacher RMS-VAD: entscheidet Start/Ende einer Utterance.
    """
    e = rms_int16(pcm_i16)

    # START
    if not st.in_speech:
        if e >= config.VAD_RMS_START:
            st.in_speech = True
            st.speech_start_ts = now
            st.last_voice_ts = now
            st.buf.clear()
            st.buf.extend(pcm_i16.tolist())
            return VadDecision(started=True, energy=e)
        return VadDecision(energy=e)

    # IN SPEECH: sammeln
    st.buf.extend(pcm_i16.tolist())

    if e >= config.VAD_RMS_STOP:
        st.last_voice_ts = now

    # Hard limit
    dur_sec = (now - st.speech_start_ts)
    if dur_sec >= config.MAX_UTTER_SEC:
        st.last_voice_ts = now - (config.HANGOVER_MS / 1000.0) - 0.001

    # END
    if (now - st.last_voice_ts) * 1000.0 >= config.HANGOVER_MS:
        st.in_speech = False
        return VadDecision(ended=True, energy=e)

    return VadDecision(energy=e)

def utterance_duration_ms(num_samples: int) -> float:
    return (num_samples / config.SAMPLE_RATE) * 1000.0
