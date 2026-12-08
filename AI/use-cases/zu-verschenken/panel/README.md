# Kleinanzeigen-Scout: Panel und Daten-Brücke

Bereinigter Ausschnitt des Desktop-Panels und seiner Python-Datenbrücke. Er zeigt lokal bereitgestellte Suchstände und Bewertungen und führt diese zusammen. **Nicht enthalten** sind Websuche, Cronjob, Benachrichtigungssender, reale Anzeigen, persönliche Bewertungen oder produktive Konfigurationen. Diese Kopie ist kein vollständig installierbares Scout-System.

## Offline testen

```bash
python -m unittest -v test_kleinanzeigen_panel
```

Die Tests erzeugen synthetische Daten in temporären Ordnern. Für den direkten Betrieb muss `KLEINANZEIGEN_PANEL_DATA` explizit auf ein eigenes Datenverzeichnis gesetzt werden; die Brücke liest keine bestehende Installation automatisch ein. Die JavaScript-Oberfläche benötigt Hermes Desktop, dessen Plugin-SDK und React; eine Integration dieser bereinigten Kopie wurde nicht getestet.

## Grenzen

Die Brücke übernimmt Prüfflags aus der Eingabe: Diese behaupten eine externe Prüfung, führen sie aber nicht selbst durch. Ältere Daten können erhalten bleiben und veralten. Register und Suchstand werden einzeln atomar, aber nicht zusammen als Transaktion geschrieben; die UI-Bewertungen nutzen nicht dieselbe Synchronisationssperre. Der Code validiert Teile des Linkformats, prüft aber weder Verfügbarkeit noch Nutzungsrechte der Anzeigen. Plattformbedingungen, Datenschutz und Rechte Dritter sind vor einem Einsatz separat zu beachten.

Diese Veröffentlichung enthält keine ausdrückliche Lizenzvergabe für den Quellcode. Hermes und React sind Projekte Dritter und unterliegen ihren jeweiligen Bedingungen.
