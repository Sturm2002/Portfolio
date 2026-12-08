# Hermes Agent – lokale und virtualisierte Umgebung

**Umgezogen:** Die aktuelle Beschreibung befindet sich im Bereich [AI / Hermes](../../AI/hermes/README.md).

[Hermes Agent](https://hermes-agent.nousresearch.com/docs/) ist ein Open-Source-KI-Agentenframework von Nous Research. Es verbindet Sprachmodelle mit Werkzeugen für Aufgaben wie Recherche, Dateiverarbeitung und Entwicklung. Wiederverwendbare Skills und dauerhafte Erinnerungen können dabei helfen, Arbeitsabläufe und Kontext über Sitzungen hinweg zu nutzen; welche Werkzeuge verfügbar sind, hängt von der jeweiligen Installation und ihren Berechtigungen ab.

## Lokale Installation

Auf dem Windows-Arbeitsplatz wird Hermes lokal verwendet, unter anderem über die Desktop-Oberfläche. Die Umgebung unterstützt werkzeuggestützte Arbeitsabläufe und kann Aufgaben an isolierte Unteragenten delegieren. Zugriff auf lokale Projekte und angebundene Werkzeuge bedeutet zugleich, dass Berechtigungen und sorgfältige Freigaben wichtig sind. Hermes selbst ist ein Projekt von Nous Research, keine Eigenentwicklung dieses Portfolios.

## Proxmox-Umgebung

Auf dem Proxmox-Host existiert daneben der Gast `hermes-01`: Proxmox führt ihn als **QEMU-VM**, nicht als LXC-Container. Der Gast meldet Ubuntu 24.04 LTS. In der geprüften Gastliste war kein eigener Hermes-LXC benannt; das schließt einen Anwendungscontainer innerhalb einer VM oder unter einem anderen Namen nicht aus. Der Gast war bei der Bestandsaufnahme gestartet; der tatsächliche Hermes-Anwendungszustand wurde nicht gesondert bestätigt.

Die VM bietet eine separate Umgebung für agentenbezogene Arbeitsabläufe im Homelab. Diese Beschreibung legt keine Zugangsdaten, Netzadressen, Konfigurationsdateien oder Gesprächsinhalte offen.
