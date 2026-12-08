from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, Optional

from .intent_schema import Intent, is_actionable
from .tts import TtsEngine


@dataclass(slots=True)
class HandleResult:
    ok: bool
    spoken: str
    executed_cmd: str
    details: Dict[str, Any]


class CommandExecutor:
    """Hier landet später HomeAssistant/MQTT/whatever.

    Aktuell ist das nur ein Stub, aber die Trennung sorgt dafür,
    dass die Voice-Pipeline nicht überall 'TODO mqtt.publish()' hat.
    """

    def execute(self, intent: Intent) -> Dict[str, Any]:
        room = intent.target.get("room", "unknown")

        if intent.cmd in ("light_on", "light_off", "light_toggle"):
            # TODO: echte Smart-Home-Integration
            return {"room": room}

        if intent.cmd == "set_brightness":
            return {"room": room, "value": intent.params.get("value")}

        if intent.cmd == "set_color":
            return {"room": room, "value": intent.params.get("value")}

        return {"room": room}


class IntentHandler:
    def __init__(self, tts: TtsEngine, executor: Optional[CommandExecutor] = None) -> None:
        self.tts = tts
        self.executor = executor or CommandExecutor()

    def handle(self, intent: Intent) -> HandleResult:
        spoken = (intent.reply or "").strip()

        # Unknown
        if intent.cmd == "unknown":
            if not spoken:
                spoken = "Ich habe dich nicht verstanden. Kannst du das bitte wiederholen?"
            self.tts.speak(spoken)
            return HandleResult(ok=False, spoken=spoken, executed_cmd="unknown", details={"intent": intent.__dict__})

        # Speak-only modes
        if intent.cmd in {"custom", "conversation"}:
            if not spoken:
                spoken = "Okay."
            self.tts.speak(spoken)
            return HandleResult(ok=True, spoken=spoken, executed_cmd=intent.cmd, details={"intent": intent.__dict__})

        # Action commands
        if not is_actionable(intent):
            if not spoken:
                spoken = "Ich bin mir nicht sicher, was ich tun soll."
            self.tts.speak(spoken)
            return HandleResult(ok=False, spoken=spoken, executed_cmd="unknown", details={"intent": intent.__dict__})

        details = self.executor.execute(intent)

        if not spoken:
            room = intent.target.get("room", "unknown")
            spoken = f"Okay, {intent.cmd} in {room}."

        self.tts.speak(spoken)
        return HandleResult(ok=True, spoken=spoken, executed_cmd=intent.cmd, details={**details, "intent": intent.__dict__})
