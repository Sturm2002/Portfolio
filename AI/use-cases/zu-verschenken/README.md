# Zu verschenken – KI-gestützte Kleinanzeigen-Recherche

Ein zeitgesteuerter Hermes-Agent unterstützt bei der Suche nach kostenlosen und günstigen Kleinanzeigen. Der Workflow verbindet öffentliche Recherche mit einer auf persönliche Interessen abgestimmten Bewertung und stellt ausgewählte Funde in einer Desktop-Oberfläche bereit.

## Ablauf

1. Öffentliche Angebote nach Ort, Umkreis und Preis filtern und möglichst aktuelle Suchergebnisse prüfen.
2. Kandidaten einzeln anhand von Anzeige, Preis, Standort und Verfügbarkeit bewerten. Kostenlose Angebote und günstige Angebote werden nach unterschiedlichen Regeln behandelt; bei Letzteren ist der ursprüngliche Wert eine Schätzung, kein nachgewiesener Verkaufspreis.
3. Nützlichkeit für Interessen wie Elektronik, Audio, Werkzeug, Reparatur und Wiederverwendung einschätzen. Zustand, Abholung und erkennbare Sicherheitsrisiken fließen in die Beurteilung ein.
4. Nutzerbewertungen berücksichtigen und geprüfte Ergebnisse im Desktop-Panel anzeigen. Neue relevante Funde können über Desktop-Benachrichtigungen gemeldet werden; wiederholte Meldungen sollen vermieden werden.

Hermes Agent ist ein Projekt von Nous Research. Die hier beschriebene Leistung liegt in der Anpassung und Verbindung des Rechercheablaufs, der Bewertungskriterien und der lokalen Oberfläche – nicht in der Entwicklung des zugrunde liegenden Agenten oder der Anzeigenplattform.

## Betriebs- und Sicherheitsgrenzen

Der Job ist in der gesichteten lokalen Konfiguration für einen regelmäßigen, stündlichen Lauf vorgesehen. Ein dort verzeichneter erfolgreicher Lauf ist **kein Nachweis** für aktuelle Scheduler-Gesundheit, vollständige Suchabdeckung oder zugestellte Benachrichtigungen. Externe Seiten können sich ändern oder nicht erreichbar sein; Verfügbarkeit und Wertschätzungen können sich ändern oder falsch sein. Verkäufer werden nicht automatisch kontaktiert.

Es werden keine realen Suchergebnisse, privaten Bewertungen, Kontodaten, Sitzungsprotokolle, Zugangsdaten oder produktiven Job-Prompts veröffentlicht. Der [bereinigte Quellcode des Desktop-Panels und seiner Daten-Brücke](panel/README.md) ist mit synthetischen Offline-Tests enthalten. Der eigentliche Such- und Cronjob sowie Benachrichtigungsskripte sind nicht enthalten.
