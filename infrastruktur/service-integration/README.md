# Service-Integrator und Hermes-Homelab-Plugin

Dieses Entwicklungsprojekt untersucht, wie sich selbst gehostete Dienste nachvollziehbar bereitstellen und in bestehende Infrastruktur einbinden lassen. Es besteht aus einem Python-Service-Integrator und einem nativen Plugin für [Hermes Agent](https://hermes-agent.nousresearch.com/docs/), ein Open-Source-Projekt von Nous Research.

## Service-Integrator

Der Integrator modelliert einen Dienst und die Schritte zur Anbindung an Reverse Proxy, DNS und Infrastrukturinventar. Ein Plan prüft bestehende Zustände und unterscheidet zwischen passender vorhandener Konfiguration, anzulegender Ressource und Konflikt. Für synthetische Tests steht eine isolierte Fixture-Umgebung zur Verfügung.

Der experimentelle Live-Pfad sieht getrennte Planung und ausdrücklich aktivierte Änderungen, Prüfungen vor einzelnen Schritten und anschließendes Rücklesen vor. Ein Journal dokumentiert den Ablauf und blockiert die unbedachte Wiederholung nach unklaren oder fehlgeschlagenen Vorgängen.

## Hermes-Homelab-Plugin

Das Plugin stellt typisierte Werkzeuge und Skills bereit, um ähnliche Abläufe in Hermes einzubinden. Seine Architektur umfasst Adapter für Proxmox, Vaultwarden, Caddy, AdGuard Home, Uptime Kuma und CircuitBreaker sowie feste Anwendungsrezepte. Geplant sind unter anderem Vorprüfung, Plan, Freigabe und schrittweise Ausführung mit Journal.

Eine konkrete Verbindung zwischen beiden Teilen besteht beim **Caddy-Adapter**: Er lädt Komponenten des Service-Integrators, um dessen Caddy-Integrationspfad zu verwenden. Die Nennung eines Adapters bedeutet nicht, dass die zugehörige Live-Integration vollständig geprüft oder freigegeben ist.

## Sicherheit und Entwicklungsstand

- Schreibende Vorgänge sind im Plugin standardmäßig deaktiviert und benötigen zusätzlich erfüllte Voraussetzungen und Freigaben.
- Prüfungen, Konflikterkennung und Readback reduzieren Risiken, ersetzen aber keine vollständige Absicherung gegen gleichzeitige unabhängige Änderungen.
- Es gibt keine systemübergreifende atomare Transaktion und keinen automatischen Rollback. Nach Fehlern oder Unterbrechungen ist eine Prüfung des tatsächlichen Zustands erforderlich.
- Die Integrationen und Tests sind unterschiedlich weit entwickelt. Das vollständige Deployment ist **nicht live als Ende-zu-Ende-Ablauf qualifiziert**; die Dokumentation nennt weitere Voraussetzungen und offene Prüfungen.
- Weder das Plugin noch der Integrator sind unabhängig sicherheitsgeprüft. Zugangsdaten, produktive Konfigurationen, Journale und Schlüssel gehören nicht in dieses Portfolio.

[Ausgewählte Quellcode-Bausteine mit Offline-Tests](source/README.md) sind enthalten. Produktive Betriebsdaten und der vollständige Integrator sind nicht veröffentlicht.
