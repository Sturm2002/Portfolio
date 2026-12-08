# CANKIT – modulares Fahrzeugelektronik-Projekt

CANKIT ist ein Entwicklungsprojekt für modulare, CAN-vernetzte Fahrzeugelektronik im Umfeld des Mazda MX-5/Miata. Es verbindet Elektronikentwurf, Embedded-Software und Bedienkonzepte. Das Projekt ist **Closed Source**: Dieses Portfolio beschreibt die Idee und ausgewählte Anwendungsfälle, veröffentlicht jedoch weder Quellcode noch Schaltpläne, Leiterplattendaten oder Kommunikationsdetails.

## Konzept

Statt sämtliche Funktionen in einem einzigen Gerät zusammenzufassen, verfolgt CANKIT einen modularen Ansatz: Eine gemeinsame CAN-basierte Plattform bildet die Grundlage für spezialisierte Hardwaremodule und deren Zusammenspiel. Dazu gehören Entwürfe für eine CAN-Basis, ein Bedienpanel und ein Winkmodul. Firmware, Framework und eine mobile Oberfläche sind als separate Projektbereiche angelegt; ihr vollständiger Funktionsumfang und Entwicklungsstand sind nicht unabhängig verifiziert.

## Beispielmodule und Bedienung

- **Winkmodul:** Die vorgesehenen Funktionen betreffen die Bewegung der Klappscheinwerfer, darunter seitenspezifisches Öffnen und Schließen, Stoppen und verschiedene Bewegungsabläufe.
- **Control Panel:** Ein Hardware-Bedienfeld stellt Eingaben für das modulare System bereit.
- **Mobile Bedienoberfläche:** Ein eigener Projektbereich adressiert die mobile Darstellung und Bedienung. Die tatsächliche Implementierung und unterstützte Funktionen sind nicht vollständig geprüft.

Für die Darstellung von Modulen und Funktionen existiert ein beschreibender Katalogansatz. Anzeigenamen sind dabei von den Fähigkeiten zu unterscheiden, die ein angeschlossenes Gerät tatsächlich meldet; eine Darstellung allein darf keine Berechtigung erteilen oder Sicherheitsprüfungen ersetzen.

## Entwicklungsstand und Grenzen

Die Beschreibung fasst Entwürfe und vorgesehene Funktionen zusammen und belegt weder einen vollständigen Produktumfang noch geprüfte Fahrzeugkompatibilität, Sicherheit oder eine Zulassung für den Straßenverkehr. Fahrzeugbezogene Elektronik und bewegliche Komponenten benötigen vor jeder praktischen Nutzung eigene elektrische, mechanische und sicherheitstechnische Prüfungen.

Interne Protokolle, Hardwaredesigns, Firmware, Zugangsdaten und private Repositories sind nicht Bestandteil dieses Portfolios.
