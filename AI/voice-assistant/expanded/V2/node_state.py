from __future__ import annotations

from collections import deque

class NodeState:
    def __init__(self, node_id: int):
        self.node_id = node_id

        self.in_speech = False
        self.last_voice_ts = 0.0
        self.speech_start_ts = 0.0

        # wir sammeln int16 samples pro utterance
        self.buf = deque()
