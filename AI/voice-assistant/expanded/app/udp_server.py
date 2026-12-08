from __future__ import annotations

import socket
import struct
import time
import json

import numpy as np

from . import config
from .node_state import NodeState
from .vad import vad_step, utterance_duration_ms
from .wake import contains_wakeword, trim_to_wakeword
from .whisper_stt import WhisperEngine

from .llm_router import LlmRouter

from .intent_handler import IntentHandler
from .tts import TtsEngine, PiperConfig

def handle_event(node_id: int, text: str, tts: "TtsEngine | None" = None):
    room = config.NODE_ROOMS.get(node_id, f"node{node_id}")
    now = time.time()

    # Cooldown pro node
    if (now - config.last_final_ts[node_id]) * 1000.0 < config.COOLDOWN_MS:
        print(f"[{room} | node {node_id}] (cooldown) drop: {text}")
        return
    config.last_final_ts[node_id] = now

    t = (text or "").strip()
    if not t:
        return

    if config.WAKE_ENABLED:
        tl = t.lower().strip()
        if not contains_wakeword(tl, config.WAKE_ALIASES):
            print(f"[{room} | node {node_id}] (ignored, no wake): {t}")
            return
        out = trim_to_wakeword(tl, config.WAKE_ALIASES)
        print(f"[{room} | node {node_id}] WAKE: {out}")
    else:
        out = t
        print(f"[{room} | node {node_id}] FINAL: {out}")

    event = {"node_id": node_id, "room": room, "text": out, "ts": now}
    print("EVENT_JSON:", json.dumps(event, ensure_ascii=False))

    # LLM Intent Parsing
    if config.LLM_ENABLED:
        # room_hint = node-room default
        room_hint = room

        # Singleton Router (ok)
        if not hasattr(handle_event, "_llm"):
            handle_event._llm = LlmRouter()

        res = handle_event._llm.parse_intent(room_hint=room_hint, text=out, node_id=node_id)
    
        if res.ok:
            print("LLM_INTENT_JSON:", json.dumps(res.data, ensure_ascii=False))

            # ✅ HIER: TTS sprechen
            reply = (res.data.get("reply") or "").strip()
            if reply and tts is not None:
                tts.speak(reply)

        else:
            print("LLM_ERROR:", res.error)
            if "llm_text" in res.data:
                print("LLM_TEXT:", res.data["llm_text"])
            if tts is not None:
                tts.speak("Da ist etwas mit meinem Sprachhirn schiefgelaufen.")



def process_utterance(node_id: int, st: NodeState, whisper: WhisperEngine, tts):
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
        room = config.NODE_ROOMS.get(node_id, f"node{node_id}")
        print(f"[{room} | node {node_id}] whisper error:", e)
        if tts is not None:
            tts.speak("Beim Verstehen ist etwas schiefgelaufen.")
        return

    if text:
        handle_event(node_id, text, tts=tts)



def run_udp_whisper_server():
    whisper = WhisperEngine()
    whisper.load()

    tts = TtsEngine(enabled=True)  # ✅ einmalig

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.bind((config.LISTEN_IP, config.LISTEN_PORT))
    sock.settimeout(1.0)

    print(f"UDP server listening on {config.LISTEN_IP}:{config.LISTEN_PORT}")
    print(f"VAD start={config.VAD_RMS_START} stop={config.VAD_RMS_STOP} hangover={config.HANGOVER_MS}ms")
    print(f"Wake enabled={config.WAKE_ENABLED} aliases={config.WAKE_ALIASES}")

    nodes: dict[int, NodeState] = {}

    last_stat = time.time()
    pkt_count = 0
    bad_count = 0

    while True:
        try:
            data, addr = sock.recvfrom(2048)
        except socket.timeout:
            continue
        except KeyboardInterrupt:
            print("Stopping...")
            break

        pkt_count += 1

        if len(data) != config.PKT_BYTES:
            bad_count += 1
            continue

        magic, node_id, seq, plen = struct.unpack_from("<HHHH", data, 0)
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
            room = config.NODE_ROOMS.get(node_id, f"node{node_id}")
            print(f"[+] node {node_id} room={room}")

        decision = vad_step(st, pcm, now)
        if decision.ended:
            process_utterance(node_id, st, whisper, tts)

        if now - last_stat > 2.0:
            print(f"stats: pkts/s~{pkt_count/2:.1f} bad={bad_count} nodes={list(nodes.keys())}")
            pkt_count = 0
            bad_count = 0
            last_stat = now
