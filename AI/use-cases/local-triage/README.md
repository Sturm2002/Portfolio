# Lokale KI-Triage – Integrationsskripte

Diese beiden Skripte ergänzen eine lokale Installation von [jev-local](https://github.com/us/jev-local) um einen Windows-Hintergrundstarter und einen aufrufenden Client. Sie konfigurieren ein lokales Qwen-Modell für begrenzte Klassifikations- und Bewertungsaufgaben und verlangen Offline-Betrieb nach vorhandener Modellinstallation. Das Grundprojekt, Modell, Bibliotheken und Gewichte sind Drittsoftware; sie sind hier nicht enthalten und unterliegen ihren jeweiligen Lizenzen.

## Inhalt und Voraussetzungen

- `local_client.py` validiert eine JSON-Anfrage mit den Modellen der installierten `jevlocal`-Bibliothek, prüft den lokalen Dienst, startet ihn bei Bedarf und sendet die Anfrage an dessen Loopback-Schnittstelle. Ein unerwarteter Modellname wird abgelehnt.
- `background_server.pyw` startet einen lokalen Dienst auf `127.0.0.1:8766` und schreibt `server.log` im Projektordner. Die exklusive Socket-Option und der Start sind Windows-spezifisch.

Die Dateien sind ein Integrationsausschnitt, kein eigenständiges Installationspaket. Erwartet werden eine passende `jevlocal`-Installation, Python-Umgebung, Modell und Abhängigkeiten. Logs, Modellgewichte, private Anfragen und Ergebnisse sind nicht enthalten. Keine vertraulichen Inhalte ohne eigene Risikoprüfung verarbeiten; obwohl der Client einen Offline-Modus setzt, hängt tatsächliche Datensicherheit auch von der Umgebung ab.

Modellergebnisse sind unkalibrierte Entscheidungshilfen und weder Tatsachennachweis noch Berechtigung für automatisierte Handlungen. Für diesen Ausschnitt wird keine gesonderte Lizenz erteilt.
