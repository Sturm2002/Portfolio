# app/intent_handler.py
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, Optional, Callable

from .tts import TtsEngine


@dataclass
class Intent:
    # Minimal-Schema (passt zu deinem LLM-JSON)
    v: int
    cmd: str
    target: Dict[str, Any]          # z.B. {"room": "wohnzimmer"}
    params: Dict[str, Any]          # z.B. {"brightness": 60}
    reply: str
    confidence: float

    # optional helpful fields
    raw: str = ""
    node_id: int = 0
    room_hint: str = "unknown"


class IntentHandler:
    """
    Führt Intents aus und gibt TTS-Reply aus.
    """

    def __init__(self, tts: TtsEngine):
        self.tts = tts

        # Command dispatch table
        self._dispatch: Dict[str, Callable[[Intent], bool]] = {
            "light_on": self._cmd_light_on,
            "light_off": self._cmd_light_off,
            "light_toggle": self._cmd_light_toggle,
            "set_brightness": self._cmd_set_brightness,
            "set_color": self._cmd_set_color,
            "custom": self._cmd_custom,
            "conversation": self._cmd_conversation,
            "unknown": self._cmd_unknown,
        }

    def handle(self, intent: Any) -> bool:
        """
        intent kann ein Intent sein oder dict-ähnlich (falls normalize_intent dict liefert).
        Gibt True zurück, wenn irgendwas verarbeitet wurde.
        """
        it = self._coerce_intent(intent)

        fn = self._dispatch.get((it.cmd or "").strip().lower(), self._cmd_unknown)

        ok = False
        try:
            ok = fn(it)
        except Exception as e:
            print("[IntentHandler] ERROR executing cmd:", it.cmd, "err=", e)
            ok = False

        # TTS: IMMER reply sprechen (wenn vorhanden),
        # egal ob execute ok war (du willst Feedback)
        self._speak_reply(it)

        return ok

    # -------- helpers --------

    def _speak_reply(self, it: Intent) -> None:
        text = (it.reply or "").strip()
        if text:
            try:
                self.tts.speak(text)
            except Exception as e:
                print("[IntentHandler] TTS ERROR:", e)

    def _coerce_intent(self, obj: Any) -> Intent:
        """
        Erlaubt sowohl Intent als auch dict.
        """
        if isinstance(obj, Intent):
            return obj

        if isinstance(obj, dict):
            return Intent(
                v=int(obj.get("v", 1) or 1),
                cmd=str(obj.get("cmd", "unknown") or "unknown"),
                target=dict(obj.get("target") or {"room": obj.get("room", "unknown")}),
                params=dict(obj.get("params") or {}),
                reply=str(obj.get("reply", "") or ""),
                confidence=float(obj.get("confidence", 0.0) or 0.0),
                raw=str(obj.get("raw", "") or ""),
                node_id=int(obj.get("node_id", 0) or 0),
                room_hint=str(obj.get("room_hint", "unknown") or "unknown"),
            )

        # Fallback: komplett unknown
        return Intent(
            v=1,
            cmd="unknown",
            target={"room": "unknown"},
            params={},
            reply="Ich habe dich nicht verstanden.",
            confidence=0.1,
        )

    def _room(self, it: Intent) -> str:
        room = (it.target or {}).get("room")
        if isinstance(room, str) and room.strip():
            return room.strip().lower()
        # fallback: room_hint
        if it.room_hint:
            return str(it.room_hint).strip().lower()
        return "unknown"

    # -------- command implementations (placeholders) --------

    def _cmd_light_on(self, it: Intent) -> bool:
        room = self._room(it)
        # TODO: hier echte Ausführung (HomeAssistant/MQTT/etc.)
        print(f"[IntentHandler] LIGHT_ON room={room} params={it.params}")
        return True

    def _cmd_light_off(self, it: Intent) -> bool:
        room = self._room(it)
        print(f"[IntentHandler] LIGHT_OFF room={room} params={it.params}")
        return True

    def _cmd_light_toggle(self, it: Intent) -> bool:
        room = self._room(it)
        print(f"[IntentHandler] LIGHT_TOGGLE room={room} params={it.params}")
        return True

    def _cmd_set_brightness(self, it: Intent) -> bool:
        room = self._room(it)
        brightness = it.params.get("brightness")
        print(f"[IntentHandler] SET_BRIGHTNESS room={room} brightness={brightness} params={it.params}")
        return True

    def _cmd_set_color(self, it: Intent) -> bool:
        room = self._room(it)
        color = it.params.get("color")
        print(f"[IntentHandler] SET_COLOR room={room} color={color} params={it.params}")
        return True

    def _cmd_custom(self, it: Intent) -> bool:
        # “Wissensfrage / custom Antwort” -> reply wird gesprochen
        print(f"[IntentHandler] CUSTOM raw={it.raw!r}")
        return True

    def _cmd_conversation(self, it: Intent) -> bool:
        # Normales Gespräch -> reply wird gesprochen
        print(f"[IntentHandler] CONVERSATION raw={it.raw!r}")
        return True

    def _cmd_unknown(self, it: Intent) -> bool:
        print(f"[IntentHandler] UNKNOWN raw={it.raw!r}")
        return True
