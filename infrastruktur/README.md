# Homelab und Infrastruktur

## Plattform

Ein selbst betriebener Proxmox-Host bildet die Grundlage für virtualisierte Dienste. Der Host meldet zwei Intel Xeon E5-2690 v4, insgesamt 28 physische Kerne und 56 logische CPUs sowie rund 756 GiB nutzbaren Arbeitsspeicher. Ein Dell PowerEdge R730 ist als Plattform vorgesehen; das genaue Servermodell wurde bei der aktuellen Abfrage nicht unabhängig bestätigt.

Proxmox meldete bei der Bestandsaufnahme drei virtuelle Maschinen und 13 LXC-Container, davon zwei VMs und zwölf Container laufend. Status und Umfang sind Momentaufnahmen; der Bestand umfasst auch ein gestopptes Fallback-System.

## Dienste und Aufgaben

Die Bestandsaufnahme vom 8. Dezember 2026 zeigt die folgenden Gäste. Der angegebene Status ist eine Momentaufnahme des Proxmox-Gastzustands, kein Nachweis für die Funktionsfähigkeit der Anwendungen. Die Zweckbeschreibungen beruhen überwiegend auf Gastnamen und dem üblichen Einsatz der jeweiligen Software; die tatsächliche Konfiguration wurde nicht für jeden Dienst überprüft.

### Virtuelle Maschinen

| ID | Gast | Status | Zweck |
|---:|---|---|---|
| 100 | `pmx-dc-manager-01` | Gestoppt | Vorgesehen für Proxmox Datacenter Manager zur übergeordneten Verwaltung von Proxmox-Umgebungen; der Einrichtungsstand ist nicht geprüft. |
| 101 | `mssql-ubuntu-01` | Läuft | Ubuntu-VM für Microsoft SQL Server 2025; virtuelle Laufwerke für System und SQL-Daten sind getrennt konfiguriert. |
| 102 | `hermes-01` | Läuft | Eigenständige VM für die Hermes- beziehungsweise KI-Agenten-Umgebung; die konkrete Anwendungskonfiguration wurde nicht geprüft. |

### LXC-Container

| ID | Gast | Status | Zweck |
|---:|---|---|---|
| 201 | `omniroute-01` | Läuft | Vermittlungs- und Verwaltungsschicht für KI-Modell- beziehungsweise API-Anfragen; konkrete Anbieter und Nutzung sind nicht geprüft. |
| 202 | `nextcloud-01` | Läuft | Selbst gehostete Plattform für Dateien und Zusammenarbeit. |
| 203 | `pihole-01` | Läuft | DNS-basierte Filterung, beispielsweise von Werbe- und Tracking-Domains. |
| 204 | `forgejo-01` | Läuft | Selbst gehostete Git-Plattform für Repositories und Zusammenarbeit. |
| 205 | `uptime-kuma-01` | Läuft | Überwachung der Erreichbarkeit von Diensten; konkrete Checks und Benachrichtigungen sind nicht geprüft. |
| 206 | `paperless-01` | Läuft | Digitale Dokumentenverwaltung zum Sammeln, Organisieren und Durchsuchen von Dokumenten. |
| 207 | `netbox-01` | Läuft | Dokumentation von Infrastruktur, etwa Geräten, virtuellen Maschinen, Netzwerken und Diensten. |
| 208 | `adguard-01` | Läuft | DNS-Auflösung und Filterung; überschneidet sich funktional teilweise mit Pi-hole. Die tatsächliche Nutzung beider Dienste ist nicht geprüft. |
| 209 | `caddy-01` | Läuft | Webserver beziehungsweise Reverse Proxy für die Bereitstellung von Webdiensten und HTTPS. |
| 210 | `vaultwarden-01` | Läuft | Selbst gehosteter, Bitwarden-kompatibler Passwortmanager-Server. |
| 211 | `frigate-01` | Läuft | Netzwerk-Videorekorder für Kameraüberwachung und, je nach Einrichtung, Objekterkennung. |
| 212 | `CircuitBreaker` | Läuft | Laut Gastname und Tags Dienst zur Infrastrukturvisualisierung; Funktionsumfang und Datenquellen sind nicht geprüft. |
| 401 | `omniroute-failback-401` | Gestoppt | Abgeschalteter Failback-Klon von OmniRoute mit getrenntem Netzwerk; kein unabhängiges externes Backup. |

## [Hermes Agent: lokal und auf Proxmox](../AI/hermes/README.md)

Die lokale Windows-Installation und eine separate Ubuntu-VM im Homelab werden dort näher beschrieben.

## [Service-Integrator und Hermes-Homelab-Plugin](service-integration/README.md)

Ein Python-Prototyp untersucht die abgestimmte Dokumentation und Integration von Diensten, darunter Reverse Proxy, DNS und Infrastrukturinventar. Er trennt lesende Planung von ausdrücklich aktivierten Änderungen und sieht Prüfungen und Rücklesen vor.

**Grenzen:** Experimenteller Stand, keine unabhängige Sicherheitsprüfung; systemübergreifende atomare Transaktionen und automatische Rücknahme sind nicht umgesetzt. Vor produktiven Änderungen sind gesonderte Prüfung und Freigabe erforderlich.

Aus Sicherheits- und Datenschutzgründen enthält diese öffentliche Übersicht keine Zugangsdaten, Adressen oder konkreten Konfigurationen.
