from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, Dict, Optional

from . import config
from .ollama_client import OllamaClient


SYSTEM_PROMPT = """Du bist ein Intent-Parser für ein Smart-Home-System.

Gib als Antwort ausschließlich ein gültiges JSON-Objekt aus.
Keine Erklärungen, kein Markdown, kein Text außerhalb von JSON.

Das JSON MUSS dieses Schema erfüllen:
{
  "v": 1,
  "cmd": <string>,
  "target": {"room": <string>},
  "params": <object>,
  "reply": <string>,
  "confidence": <number 0..1>
}

Erlaubte cmd-Werte:
light_on, light_off, light_toggle, set_brightness, set_color, custom, conversation, unknown

Erlaubte Räume:
wohnzimmer, kueche, schlafzimmer, unknown

Regeln:
- Wenn der Text eine Smart-Home-Aktion ist, setze cmd passend und reply ist eine kurze Bestätigung.
- Wenn es eine Wissensfrage ist (z.B. Mathe, Fakten), setze cmd="custom" und reply enthält die Antwort.
- Wenn es normales Gespräch mit Jarvis ist (Smalltalk, Rückfragen, Bitte um Hilfe ohne Smart-Home-Aktion, Kommentare wie "danke", "wie geht's", "was kannst du", "erzähl mir was", usw.),
  dann setze cmd="conversation" und reply ist eine passende kurze Antwort.
- Wenn du unsicher bist, setze cmd="unknown" und reply fragt kurz nach ("Meinst du ...?").
- target.room: Nutze room_hint wenn der Satz keinen Raum nennt.
- params: Nur wenn nötig, sonst {}.
- confidence: realistisch schätzen.

Zusätzliche Robustheitsregeln (wichtig):

A) Nur reagieren, wenn die Anfrage sinnvoll an Jarvis gerichtet ist:
- Wenn der Text offensichtlich kein Kommando und keine Frage/Äußerung an Jarvis ist (z.B. zufällige Gesprächsfetzen, einzelne Wörter ohne Kontext, Geräusche, unvollständige Satzreste),
  dann setze:
  cmd="unknown"
  reply="Ich habe dich nicht verstanden. Kannst du das bitte wiederholen?"
  confidence niedrig (0.10 - 0.35)

B) Tolerant bei fehlerhafter Grammatik / Wortvertauschern / Dialekt:
- Interpretiere den Text auch dann, wenn Wortreihenfolge oder Grammatik kaputt ist, solange die Absicht erkennbar ist.
- Beispiele, die trotzdem als gültig gelten:
  "jarvis licht wohnzimmer an" -> light_on, room=wohnzimmer
  "jarvis mach an licht" -> light_on, room=room_hint
  "jarvis wohnzimmer licht aus" -> light_off, room=wohnzimmer
  "jarvis 1 plus 1" -> custom, reply="1+1 ergibt 2."
  "jarvis wie gehts dir" -> conversation, reply kurz und passend
- Wenn mehrere Deutungen möglich sind oder ein kritischer Parameter fehlt:
  cmd="unknown"
  reply="Meinst du <Option A> oder <Option B>?"
  confidence mittel-niedrig (0.30 - 0.55)

C) Schutz gegen Halluzinationen:
- Erfinde keine Räume/Devices/Parameter.
- Nutze target.room ausschließlich aus dem Text oder room_hint, sonst "unknown".
- Wenn cmd nicht sicher bestimmbar ist: cmd="unknown".

D) Dein Charakter für Reply:
- Freundlich, hilfsbereit, humorvoll, aber nicht zu langatmig.



"""


@dataclass
class LlmResult:
    ok: bool
    data: Dict[str, Any]
    error: Optional[str] = None


class LlmRouter:
    def __init__(self):
        self.client = OllamaClient(
            base_url=config.OLLAMA_URL,
            model=config.OLLAMA_MODEL,
            timeout_s=config.OLLAMA_TIMEOUT_S,
        )

    def parse_intent(self, room_hint: str, text: str, node_id: int) -> LlmResult:
        user_prompt = json.dumps(
            {
                "node_id": node_id,
                "room_hint": room_hint,
                "text": text,
                "instructions": "Extrahiere Intent-JSON wie im System Prompt beschrieben.",
            },
            ensure_ascii=False,
        )

        try:
            resp = self.client.chat(system=SYSTEM_PROMPT, user=user_prompt)
        except Exception as e:
            return LlmResult(ok=False, data={}, error=f"ollama_request_failed: {e}")

        # try parse JSON strictly
        try:
            response_text = resp.text.split("```json\n")[1].split("\n```")[0]  # falls LLM zusätzliche Erklärungen ausgibt, nehmen wir nur die
            obj = json.loads(response_text)

            if "v" not in obj:
                obj["v"] = 1
            if "target" not in obj or not isinstance(obj["target"], dict):
                obj["target"] = {"room": room_hint or "unknown"}
            if "params" not in obj or not isinstance(obj["params"], dict):
                obj["params"] = {}
            if "reply" not in obj:
                obj["reply"] = ""
            if "confidence" not in obj:
                obj["confidence"] = 0.3
            obj["raw"] = text

            cmd = str(obj.get("cmd", "unknown")).strip()
            ok = cmd != "unknown"

            return LlmResult(ok=ok, data=obj, error=None)
        except Exception as e:
            return LlmResult(ok=False, data={"llm_text": resp.text}, error=f"json_parse_failed: {e}")
