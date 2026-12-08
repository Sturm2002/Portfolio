# CNC PCB Slicer / PCB Studio

PCB Studio ist ein Entwicklungsprojekt zur Vorbereitung von Leiterplattenfertigung auf einer CNC-Maschine. Es kombiniert eine Windows-Oberfläche auf Basis von C# und WPF mit einem separaten Python-CAM-Kern. Eingaben aus der Leiterplattenentwicklung, insbesondere Gerber- und Bohrdaten, dienen als Grundlage für Vorschau und die Berechnung von Fertigungskandidaten.

## Schwerpunkte

- Import und visuelle Prüfung von Leiterplatten-Layern und Werkzeugwegen.
- CAM-Verarbeitung für Isolationsfräsen und weitere vorbereitete Bearbeitungsschritte.
- Darstellung und Überprüfung von NC-Bewegungen, Werkzeugstufen und Bearbeitungsseiten.
- Experimentelle Vorschau beziehungsweise Ausgabe für Lötstopplack-Prozesse.
- Tests und Sicherheitsprüfungen als Teil des Entwicklungsprozesses.

## Status und Sicherheit

Das Projekt ist ein **Prototyp**, kein freigegebenes Fertigungssystem. Generierte Werkzeugwege sind Kandidaten zur Prüfung und keine Zusicherung kollisionsfreier oder maschinengeeigneter Bearbeitung. Werkzeug, Spannmittel, Nullpunkt, Material, Maschine und der vollständige Ablauf müssen unabhängig qualifiziert werden. Auch die Prozesskette für Lötstopplack ist separat zu verifizieren. Einzelne Funktionen können unvollständig oder nur im Prüfmodus verfügbar sein.

Der [kuratierte Quellcode-Snapshot](source/) enthält den Python-CAM-Kern und die WPF-Oberfläche. Private Boardbeispiele, Maschinenprofile, generierte NC-Dateien und lokale Betriebsdaten sind nicht enthalten. Die Auswahl ist unvollständig; die Integration von WPF, CAM und externen Abhängigkeiten wurde für diesen Export nicht vollständig geprüft. Abhängigkeiten stehen unter ihren jeweiligen Lizenzen; für den Snapshot wird keine gesonderte Lizenz erteilt.
