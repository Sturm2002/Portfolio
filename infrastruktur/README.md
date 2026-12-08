# Homelab und Infrastruktur

## Plattform

Ein selbst betriebener Proxmox-Host bildet die Grundlage für virtualisierte Dienste. Der Host meldet zwei Intel Xeon E5-2690 v4, insgesamt 28 physische Kerne und 56 logische CPUs sowie rund 756 GiB nutzbaren Arbeitsspeicher. Ein Dell PowerEdge R730 ist als Plattform vorgesehen; das genaue Servermodell wurde bei der aktuellen Abfrage nicht unabhängig bestätigt.

Proxmox meldete bei der Bestandsaufnahme drei virtuelle Maschinen und 13 LXC-Container, davon zwei VMs und zwölf Container laufend. Status und Umfang sind Momentaufnahmen; der Bestand umfasst auch ein gestopptes Fallback-System.

## Dienste und Aufgaben

Die Namen der Gäste weisen auf Datenbank- und KI-bezogene virtuelle Maschinen sowie containerisierte Dienste für Zusammenarbeit, Versionsverwaltung, Monitoring, Dokumentenverwaltung, Netzwerk und Infrastrukturverwaltung hin. Die Zuordnung beruht auf den Gastnamen und ist keine unabhängige Prüfung der jeweiligen Anwendung oder ihres Zustands.

## Service-Integration

Ein Python-Prototyp untersucht die abgestimmte Dokumentation und Integration von Diensten, darunter Reverse Proxy, DNS und Infrastrukturinventar. Er trennt lesende Planung von ausdrücklich aktivierten Änderungen und sieht Prüfungen und Rücklesen vor.

**Grenzen:** Experimenteller Stand, keine unabhängige Sicherheitsprüfung; systemübergreifende atomare Transaktionen und automatische Rücknahme sind nicht umgesetzt. Vor produktiven Änderungen sind gesonderte Prüfung und Freigabe erforderlich.

Aus Sicherheits- und Datenschutzgründen enthält diese öffentliche Übersicht keine Zugangsdaten, Adressen oder konkreten Konfigurationen.
