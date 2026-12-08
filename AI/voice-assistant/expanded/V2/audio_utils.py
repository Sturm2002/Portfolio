import numpy as np

def rms_int16(pcm: np.ndarray) -> float:
    """RMS für int16 PCM."""
    if pcm.size == 0:
        return 0.0
    x = pcm.astype(np.float32)
    return float(np.sqrt(np.mean(x * x)))
