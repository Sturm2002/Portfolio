from __future__ import annotations

from typing import List, Optional

def contains_wakeword(text: str, aliases: List[str]) -> bool:
    t = (text or "").lower().strip()
    return any(a in t for a in aliases)

def trim_to_wakeword(text: str, aliases: List[str]) -> str:
    """
    Schneidet Text ab dem frühesten vorkommenden Alias.
    Falls keiner gefunden: original (lower/strip).
    """
    t = (text or "").lower().strip()
    best_i: Optional[int] = None

    for a in aliases:
        i = t.find(a)
        if i != -1 and (best_i is None or i < best_i):
            best_i = i

    if best_i is None:
        return t
    return t[best_i:].strip()
