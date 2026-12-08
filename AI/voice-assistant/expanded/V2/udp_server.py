from __future__ import annotations

import json
import socket
import struct
import time
from dataclasses import dataclass
from typing import Dict, Optional

import numpy as np

from . import config
from .intent_handler import IntentHandler
from .llm_router import LlmRouter
from .node_state import NodeState
from .tts import TtsEngine
from .vad import utterance_duration_ms, vad_step
from .wake import contains_wakeword, trim_to_wakeword
from .whisper_stt import WhisperEngine


@dataclass(slots=True)
class FinalEvent:
    node_id: int
    room: str
    text: str
    ts: float


def _node_room(node_id: int) -> str:
    return config.NODE_ROOMS.get(node_id, f"node{node_id}")


def _cooldown_ok(node_id: int, now: float) -> bool:
    last = config.last_final_ts[node_id]
    if (now - last) * 1000.0 < config.COOLDOWN_MS:
        return False
    config.last_final_ts[node_id] = now
    return True


def handle_final_text(
    *,
    node_id: int,
    text: str,
    router: Optional[LlmRouter],
    handler: Optional[IntentHandler],
) -> Optional[FinalEvent]:
    room = _node_room(node_id)
    now = time.time()

    if not _cooldown_ok(node_id, now):
        print(f"[{room} | node {node_id}] (cooldown) drop: {text}")
        return None

    t = (text or "").strip()
    if not t:
        return None

    # Wakeword gate
    if config.WAKE_ENABLED:
        tl = t.lower().strip()
        if not contains_wakeword(tl, config.WAKE_ALIASES):
            print(f"[{room} | node {node_id}] (ignored, no wake): {t}")
            return None
        out = trim_to_wakeword(tl, config.WAKE_ALIASES)
        print(f"[{room} | node {node_id}] WAKE: {out}")
    else:
        out = t
        print(f"[{room} | node {node_id}] FINAL: {out}")

    event = FinalEvent(node_id=node_id, room=room, text=out, ts=now)
    print("EVENT_JSON:", json.dumps(event.__dict__, ensure_ascii=False))

    if not config.LLM_ENABLED or router is None or handler is None:
        return event

    res = router.parse_intent(room_hint=room, text=out, node_id=node_id)
    if not res.intent:
        print("LLM_ERROR:", res.error)
        if handler is not None:
            handler.tts.speak("Da ist etwas mit meinem Sprachhirn schiefgelaufen.")
        if res.llm_text:
            print("LLM_TEXT:", res.llm_text)
        return event

    # For debugging: print normalized intent
    print("LLM_INTENT_JSON:", json.dumps(res.intent.__dict__, ensure_ascii=False))

    handler.handle(res.intent)
    return event


def process_utterance(
    *,
    node_id: int,
    st: NodeState,
    whisper: WhisperEngine,
    router: Optional[LlmRouter],
    handler: Optional[IntentHandler],
) -> None:
    if not st.buf:
        return

    audio_i16 = np.fromiter(st.buf, dtype=np.int16)
    st.buf.clear()

    dur_ms = utterance_duration_ms(len(audio_i16))
    if dur_ms < config.MIN_UTTER_MS:
        return

    try:
        text = whisper.transcribe_int16(audio_i16)
    except Exception as e:
        room = _node_room(node_id)
        print(f"[{room} | node {node_id}] whisper error:", e)
        if handler is not None:
            handler.tts.speak("Beim Verstehen ist etwas schiefgelaufen.")
        return

    if text:
        handle_final_text(node_id=node_id, text=text, router=router, handler=handler)


def run_udp_whisper_server() -> None:
    whisper = WhisperEngine()
    whisper.load()

    tts = TtsEngine(enabled=True)
    router = LlmRouter() if config.LLM_ENABLED else None
    handler = IntentHandler(tts) if tts is not None else None

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.bind((config.LISTEN_IP, config.LISTEN_PORT))
    sock.settimeout(1.0)

    print(f"UDP server listening on {config.LISTEN_IP}:{config.LISTEN_PORT}")
    print(f"VAD start={config.VAD_RMS_START} stop={config.VAD_RMS_STOP} hangover={config.HANGOVER_MS}ms")
    print(f"Wake enabled={config.WAKE_ENABLED} aliases={config.WAKE_ALIASES}")
    print(f"LLM enabled={config.LLM_ENABLED} model={config.OLLAMA_MODEL}")

    nodes: Dict[int, NodeState] = {}

    last_stat = time.time()
    pkt_count = 0
    bad_count = 0

    while True:
        try:
            data, _addr = sock.recvfrom(2048)
        except socket.timeout:
            continue
        except KeyboardInterrupt:
            print("Stopping...")
            break

        pkt_count += 1

        if len(data) != config.PKT_BYTES:
            bad_count += 1
            continue

        magic, node_id, _seq, plen = struct.unpack_from("<HHHH", data, 0)
        if magic != config.MAGIC or plen != config.AUDIO_BYTES:
            bad_count += 1
            continue

        payload = data[8:]
        pcm = np.frombuffer(payload, dtype=np.int16)
        now = time.time()

        st = nodes.get(node_id)
        if st is None:
            st = NodeState(node_id)
            nodes[node_id] = st
            room = _node_room(node_id)
            print(f"[+] node {node_id} room={room}")

        decision = vad_step(st, pcm, now)
        if decision.ended:
            process_utterance(node_id=node_id, st=st, whisper=whisper, router=router, handler=handler)

        if now - last_stat > 2.0:
            print(f"stats: pkts/s~{pkt_count/2:.1f} bad={bad_count} nodes={list(nodes.keys())}")
            pkt_count = 0
            bad_count = 0
            last_stat = now
