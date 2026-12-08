# Hermes Agent – lokale und virtualisierte Umgebung

[Hermes Agent](https://hermes-agent.nousresearch.com/docs/) ist ein Open-Source-KI-Agentenframework von Nous Research, keine Eigenentwicklung dieses Portfolios. Es verbindet Sprachmodelle mit Werkzeugen für Recherche, Dateiverarbeitung und Entwicklung. Wiederverwendbare Skills, dauerhafte Erinnerungen und isolierte Unteragenten können Arbeitsabläufe und Kontext ergänzen; verfügbare Funktionen hängen von Installation und Berechtigungen ab.

## Lokale Installation

Auf dem Windows-Arbeitsplatz wird Hermes unter anderem über die Desktop-Oberfläche verwendet. Projektbezogene Skills und angepasste Werkzeuge unterstützen verschiedene Aufgaben. Der Zugriff auf Dateien und Systeme erfordert begrenzte Berechtigungen, sorgfältige Prüfung und bewusste Freigaben.

## Proxmox-Umgebung

Auf dem Proxmox-Host existiert daneben der Gast `hermes-01`: Proxmox führt ihn als **QEMU-VM**, nicht als LXC-Container. Der Gast meldete Ubuntu 24.04 LTS. In der geprüften Gastliste war kein eigener Hermes-LXC benannt; das schließt einen Anwendungscontainer innerhalb einer VM oder unter einem anderen Namen nicht aus. Der Gast war bei der Bestandsaufnahme gestartet; der tatsächliche Hermes-Anwendungszustand wurde dabei nicht gesondert bestätigt.

## Grenzen

Die Installation eines Agenten belegt für sich genommen keine autonome Zuverlässigkeit, sichere Ausführung oder die Richtigkeit generierter Ergebnisse. Besonders bei Infrastruktur und Hardware sind Zugriffsgrenzen, Tests und menschliche Entscheidungen wichtig. Persönliche Gesprächsinhalte und produktive Konfigurationen werden hier nicht veröffentlicht.
