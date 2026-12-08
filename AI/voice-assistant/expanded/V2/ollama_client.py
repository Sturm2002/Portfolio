from __future__ import annotations

import json
import urllib.request
from dataclasses import dataclass
from typing import Any, Dict, Optional

from . import config


@dataclass
class OllamaResponse:
    text: str
    raw: Dict[str, Any]


class OllamaClient:
    def __init__(self, base_url: str, model: str, timeout_s: int = 20):
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.timeout_s = timeout_s

    def chat(self, system: str, user: str) -> OllamaResponse:
        """
        Calls Ollama /api/chat (non-streaming).
        """
        url = f"{self.base_url}/api/chat"
        payload = {
            "model": self.model,
            "stream": False,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "options": {
                # Speed-ish defaults; tune as you like:
                "temperature": 0.1,
                "num_predict": 120,
            },
        }

        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=self.timeout_s) as resp:
            raw = json.loads(resp.read().decode("utf-8"))

        # /api/chat returns {"message":{"role":"assistant","content":"..."}...}
        text = (raw.get("message") or {}).get("content") or ""
        return OllamaResponse(text=text.strip(), raw=raw)
