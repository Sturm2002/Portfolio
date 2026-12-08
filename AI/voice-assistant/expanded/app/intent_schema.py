# app/intent_schema.py
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, Optional, Literal

AllowedCmd = Literal[
    "light_on", "light_off", "light_toggle",
    "set_brightness", "set_color",
    "custom", "unknown"
]
AllowedRoom = Literal["wohnzimmer", "kueche", "schlafzimmer", "unknown"]

ALLOWED_CMDS = {
    "light_on", "light_off", "light_toggle",
    "set_brightness", "set_color",
    "custom", "unknown"
}
ALLOWED_ROOMS = {"wohnzimmer", "kueche", "schlafzimmer", "unknown"}


@dataclass
class Intent:
    v: int
    cmd: str
    target: Dict[str, Any]
    params: Dict[str, Any]
    reply: str
    confidence: float

    # optional debug/meta
    raw: str = ""
    node_id: Optional[int] = None
    room_hint: str = "unknown"


def clamp01(x: float) -> float:
    if x < 0.0:
        return 0.0
    if x > 1.0:
        return 1.0
    return x


def normalize_intent(obj: Dict[str, Any], *, raw: str, node_id: int, room_hint: str) -> Intent:
    # v
    v = int(obj.get("v", 1))

    # cmd
    cmd = str(obj.get("cmd", "unknown")).strip()
    if cmd not in ALLOWED_CMDS:
        cmd = "unknown"

    # target.room
    target = obj.get("target", {})
    if not isinstance(target, dict):
        target = {}
    room = str(target.get("room", "")).strip().lower()
    if not room:
        room = (room_hint or "unknown").strip().lower()
    if room not in ALLOWED_ROOMS:
        room = "unknown"
    target["room"] = room

    # params
    params = obj.get("params", {})
    if not isinstance(params, dict):
        params = {}

    # reply
    reply = obj.get("reply", "")
    if not isinstance(reply, str):
        reply = str(reply)

    # confidence
    conf = obj.get("confidence", 0.3)
    try:
        conf = float(conf)
    except Exception:
        conf = 0.3
    conf = clamp01(conf)

    return Intent(
        v=v,
        cmd=cmd,
        target=target,
        params=params,
        reply=reply.strip(),
        confidence=conf,
        raw=raw,
        node_id=node_id,
        room_hint=room_hint or "unknown",
    )


def is_actionable(intent: Intent) -> bool:
    # “actionable” = wir haben einen gültigen Befehl, der nicht unknown ist
    return intent.cmd in ALLOWED_CMDS and intent.cmd != "unknown"
