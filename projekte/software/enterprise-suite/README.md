# Enterprise Suite – mandantenfähige Geschäftsanwendung

Die Enterprise Suite ist ein Entwicklungsprojekt für eine gemeinsame, modular konfigurierbare Basis von Geschäftsanwendungen. Der aktuelle Stand umfasst einen lokalen Backend-Schnitt mit einem begrenzten browserbasierten Arbeitsbereich – **kein vollständiges ERP und keine Produktionsfreigabe**.

## Technischer Schwerpunkt

- **Backend:** NestJS und TypeScript mit PostgreSQL als Datenbank.
- **Mandantentrennung:** Zugriffskontrolle auf Anwendungsebene und PostgreSQL Row-Level Security als zusätzliche Trennung. Die Grenzen vertrauenswürdiger direkter Datenbankzugriffe müssen dabei gesondert berücksichtigt werden.
- **Identität und Berechtigungen:** Prüfung von Identitätstoken und serverseitige Mitgliedschafts- beziehungsweise Rollenprüfungen. Ein lokaler Browser-Arbeitsbereich verwendet eine separate Identity-Umgebung.
- **Nachvollziehbarkeit:** Transaktionales Audit und versionierte Geschäftsprozesse, darunter Entwürfe und interne Belegabläufe. Historische Daten und spätere Änderungen werden konzeptionell getrennt behandelt.
- **Migrationen:** Ein Migrations-Runner prüft Integrität und Reihenfolge angewandter SQL-Dateien, begrenzt parallele Ausführung und verbindet eine einzelne Migration transaktional mit ihrem Ledger-Eintrag.

## Prüfung und Grenzen

Die Projektdokumentation beschreibt Tests mit isolierten PostgreSQL-Datenbanken sowie ausgewählte Browser- und Identitätstests. Ein vorhandener Bericht dokumentiert unter anderem Konkurrenz, Timeouts, Rollback und Integritätsabweichungen bei Migrationen. Diese Nachweise stammen aus früheren Läufen; für diese Portfolioseite wurden die Tests nicht erneut ausgeführt und sie ersetzen keine unabhängige Sicherheitsprüfung.

Ein [kuratierter Quellcode-Snapshot](source/) umfasst Anwendung, Migrationen und Tests. Backups, Geschäftsdaten, Zugangsdaten, lokale Bereitstellungskonfiguration und interne Testberichte sind nicht enthalten. Die Tests setzen teilweise eine separat eingerichtete isolierte PostgreSQL-Datenbank voraus. Abhängigkeiten stehen unter ihren jeweiligen Lizenzen; für den Projekt-Snapshot wird keine gesonderte Lizenz erteilt.
