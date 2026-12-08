# Loost – historisches Konsolen-Rollenspiel

Älteres Python-Lernprojekt mit zufällig erzeugten Karten, Inventar, Kämpfen und Speichern/Laden. Der Stand ist experimentell und nicht vollständig durchgetestet. Der ursprüngliche Quellcode wurde als Snapshot ohne Git-Historie übernommen. Die Herkunft der ursprünglichen ASCII-Titelgrafik ist ungeklärt; sie wurde in dieser Kopie durch Text ersetzt. Der Originalordner bleibt unverändert.

## Start

Python 3 und die Drittanbieter-Bibliothek `colorama` werden benötigt:

```bash
python -m pip install colorama
python Loost.py
```

Das Programm ist interaktiv und für eine Windows-Konsole geschrieben. Es liest beziehungsweise überschreibt beim Speichern **`07Save.json` im aktuellen Arbeitsverzeichnis**. Am besten in einem eigenen, leeren Arbeitsordner starten; keine fremden oder wichtigen Spielstände verwenden. Spielstände sind nicht im Repository enthalten.

## Teststand und Grenzen

Ein begrenzter Test öffnete das Hauptmenü und beendete es wieder; es liegt kein vollständiger Gameplay- oder Speichern/Laden-Nachweis vor. Ungültige Eingaben können zu Fehlern führen, einzelne Spielmechaniken sind unvollständig oder fehlerhaft, und manipulierte Speicherdateien werden nicht umfassend validiert. Der ursprüngliche Stil der Kommentare und Texte wurde ansonsten beibehalten.
