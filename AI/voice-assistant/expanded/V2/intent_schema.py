from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, Literal, Optional

AllowedCmd = Literal[
    "light_on",
    "light_off",
    "light_toggle",
    "set_brightness",
    "set_color",
    "custom",
    "conversation",
    "unknown",
]

AllowedRoom = Literal["wohnzimmer", "kueche", "schlafzimmer", "unknown"]

ALLOWED_CMDS: set[str] = {
    "light_on",
    "light_off",
    "light_toggle",
    "set_brightness",
    "set_color",
    "custom",
    "conversation",
    "unknown",
}

ALLOWED_ROOMS: set[str] = {"wohnzimmer", "kueche", "schlafzimmer", "unknown"}


@dataclass(slots=True)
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
    return 0.0 if x < 0.0 else 1.0 if x > 1.0 else x


def normalize_intent(obj: Dict[str, Any], *, raw: str, node_id: int, room_hint: str) -> Intent:
    v = int(obj.get("v", 1))

    cmd = str(obj.get("cmd", "unknown")).strip()
    if cmd not in ALLOWED_CMDS:
        cmd = "unknown"

    target = obj.get("target", {})
    if not isinstance(target, dict):
        target = {}

    room = str(target.get("room", "")).strip().lower()
    if not room:
        room = (room_hint or "unknown").strip().lower()
    if room not in ALLOWED_ROOMS:
        room = "unknown"
    target["room"] = room

    params = obj.get("params", {})
    if not isinstance(params, dict):
        params = {}

    reply = obj.get("reply", "")
    if not isinstance(reply, str):
        reply = str(reply)

    conf = obj.get("confidence", 0.3)
    try:
        conf_f = float(conf)
    except Exception:
        conf_f = 0.3

    return Intent(
        v=v,
        cmd=cmd,
        target=target,
        params=params,
        reply=reply.strip(),
        confidence=clamp01(conf_f),
        raw=raw,
        node_id=node_id,
        room_hint=room_hint or "unknown",
    )


def is_actionable(intent: Intent) -> bool:
    return intent.cmd in {
        "light_on",
        "light_off",
        "light_toggle",
        "set_brightness",
        "set_color",
    }
