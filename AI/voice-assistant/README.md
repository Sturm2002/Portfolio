# Sprachassistent – ausgewählte Kernbausteine

Zusätzlich ist ein [bereinigter Snapshot weiterer Sprachassistenten-Module](expanded/README.md) verfügbar. Dieser umfasst unter anderem Audio-, Modell- und Netzwerkkomponenten; die dort dokumentierten Datenschutz- und Sicherheitsgrenzen sind zu beachten.

## Inhalt

- `src/V2/wake.py`: textbasierte Alias-Suche; sie nutzt Teilzeichenfolgen und erwartet passend normalisierte Aliase.
- `src/V2/intent_schema.py`: Datenstruktur und einfache Normalisierung zulässiger Befehle und Räume.
- `tests/test_core.py`: nachträglich hinzugefügte Offline-Regressionstests mit der Python-Standardbibliothek.

Tests im Verzeichnis `voice-assistant` ausführen:

```bash
python -m unittest discover -s tests -v
```

**Grenzen:** Der Code ist ein historischer Prototyp. Die Normalisierung ist keine umfassende Eingabevalidierung, Authentifizierung oder Freigabe für Geräteaktionen. Beispielsweise werden ungültige Versionswerte nicht allgemein abgefangen und Gleitkomma-Sonderwerte nicht gesondert behandelt. Keine personenbezogenen Sprachdaten oder Konfigurationen sind enthalten. Für die Dateien wird hier keine gesonderte Open-Source-Lizenz festgelegt.
