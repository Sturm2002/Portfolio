# Sprachassistent – erweiterter Quellcode-Snapshot

Dieser bereinigte Snapshot enthält mehrere Entwicklungsstände eines experimentellen Python-Sprachassistenten (`app`, `V2` und `Jarvis_App`). Er untersucht unter anderem Aktivierungswörter, Spracherkennung, Sprachmodell-Anbindung, Sprachausgabe und die Weitergabe von Befehlen. Es handelt sich nicht um ein einsatzfertig bereitgestelltes System.

Persönliche Pfade und lokale Zuordnungen wurden in dieser Kopie ersetzt; die Netzwerk-Vorgaben sind auf Loopback und leere Zuordnungen beschränkt. Keine Sprachaufnahmen, Transkripte, Logs, Zugangsdaten, Modellgewichte, ausführbaren Drittprogramme oder Audiodateien sind enthalten. Bibliotheken und Modelle wie Whisper, Piper und Ollama sind Projekte Dritter und separat zu installieren; ihre jeweiligen Lizenzbedingungen gelten.

**Datenschutz und Sicherheit:** Verarbeitung kann erkannte Sprache protokollieren, an einen konfigurierten Modelldienst senden und erzeugte Audiodateien speichern. Das UDP-Protokoll ist nicht authentifiziert oder verschlüsselt: nicht ohne zusätzliche Absicherung in einem Netzwerk oder zur Steuerung echter Geräte einsetzen. Ein vollständiger Audio- oder Ende-zu-Ende-Lauf wurde für diesen Export nicht geprüft. Für diesen Snapshot wird keine gesonderte Lizenz erteilt.
