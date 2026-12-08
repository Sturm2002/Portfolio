from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any, Dict, Optional

from . import config
from .intent_schema import Intent, normalize_intent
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


@dataclass(slots=True)
class LlmResult:
    ok: bool
    intent: Optional[Intent]
    error: Optional[str] = None
    llm_text: str = ""


_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.DOTALL)


def _extract_json(text: str) -> str:
    """Best-effort JSON extraction from LLM output.

    We accept:
    - raw JSON (starts with '{')
    - fenced code blocks ```json { ... } ```
    - 'helpful' extra text around JSON (we take the first {...} block)
    """
    if not text:
        return ""

    t = text.strip()

    m = _JSON_FENCE_RE.search(t)
    if m:
        return m.group(1).strip()

    # Raw JSON
    if t.startswith("{") and t.endswith("}"):
        return t

    # First object-ish block
    start = t.find("{")
    end = t.rfind("}")
    if start != -1 and end != -1 and end > start:
        return t[start : end + 1].strip()

    return ""


class LlmRouter:
    def __init__(self) -> None:
        self.client = OllamaClient(
            base_url=config.OLLAMA_URL,
            model=config.OLLAMA_MODEL,
            timeout_s=config.OLLAMA_TIMEOUT_S,
        )

    def parse_intent(self, *, room_hint: str, text: str, node_id: int) -> LlmResult:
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
            return LlmResult(ok=False, intent=None, error=f"ollama_request_failed: {e}")

        json_text = _extract_json(resp.text)
        if not json_text:
            return LlmResult(ok=False, intent=None, error="json_extract_failed", llm_text=resp.text)

        try:
            obj: Dict[str, Any] = json.loads(json_text)
        except Exception as e:
            return LlmResult(ok=False, intent=None, error=f"json_parse_failed: {e}", llm_text=resp.text)

        intent = normalize_intent(obj, raw=text, node_id=node_id, room_hint=room_hint)
        ok = intent.cmd != "unknown"
        return LlmResult(ok=ok, intent=intent, llm_text=resp.text)
