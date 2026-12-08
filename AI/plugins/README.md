# Plugins und Infrastrukturautomatisierung

## Hermes-Homelab-Plugin

Das native Plugin erweitert Hermes um typisierte Werkzeuge und Skills für die Planung und schrittweise Integration selbst gehosteter Dienste. Seine Architektur sieht unter anderem Adapter für Virtualisierung, DNS, Reverse Proxy, Monitoring, Inventar und einen Passwortmanager vor. Ein Journal, kontrollierte Schreibfreigaben und Prüfungen sollen Abläufe nachvollziehbar machen.

Eine konkrete Verbindung zum separat entwickelten Service-Integrator besteht beim Caddy-Adapter: Er lädt Komponenten des Integrators für dessen Reverse-Proxy-Pfad. Der vollständige Ablauf ist **nicht als durchgängiges Live-Deployment qualifiziert**. Schreibende Aktionen und produktive Inbetriebnahme benötigen gesonderte Voraussetzungen und Freigaben; es gibt keine systemübergreifende atomare Transaktion oder automatische Rücknahme.

[Ausführliche technische Einordnung](../../infrastruktur/service-integration/README.md)

## [LAN-Infrastruktur-Plugin](lan-infrastruktur/README.md)

Eine weitere Hermes-Erweiterung stellt Werkzeuge für Infrastrukturinventar, IP-Scan und Serviceplanung bereit. Bei der dokumentierten Prüfung war das Plugin auf lesende beziehungsweise planende Abläufe beschränkt; eine fehlende Ping-Antwort ist kein Nachweis, dass eine Adresse frei ist. Der historische Nachweis bestätigt nicht automatisch den aktuellen Zustand.

Diese Seite beschreibt Integrationsarbeit und Prototypen. Hermes selbst sowie die genannten Infrastrukturprodukte stammen von ihren jeweiligen Projekten. Quellcode-Ausschnitte sind für das LAN-Plugin und einen [isolierten Caddy-Prüfbaustein mit synthetischen Tests](caddy-screening/README.md) verfügbar. Produktive Konfigurationen und Zugangsdaten sind nicht enthalten.
