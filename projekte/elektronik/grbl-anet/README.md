# GRBL-Anpassung für Anet-Hardware

Dieses Embedded-Projekt untersucht, wie sich eine vorhandene GRBL-Firmwarebasis für eine CNC-Anwendung auf einem Anet3D-V1.7-Controller mit ATmega1284P anpassen lässt. Die Arbeit umfasst die Zuordnung von Achs-, Endschalter- und Steuerausgängen sowie dokumentierte Schritte für eine spätere Inbetriebnahme.

## Ausgangsbasis und eigener Fokus

Als Ausgangspunkt dient der bestehende Port [deHarro/GRBL_1284P](https://github.com/deHarro/GRBL_1284P). GRBL und dieser Port sind keine Eigenentwicklungen; der Projektfokus liegt auf der Anpassung an die konkrete Hardware und dem Umgang mit deren Grenzen.

Der dokumentierte Kandidat wurde kompiliert. Der vorgesehene Spindelausgang ist als digitaler Ein-/Ausgang beschrieben, **nicht als verifizierte PWM-Drehzahlregelung**. Ein Hardlimit-Interrupt ist im dokumentierten Stand nicht implementiert.

## Status und Sicherheit

**Nicht an der Platine getestet oder geflasht.** Ein erfolgreicher Build belegt weder korrekte Verdrahtung noch eine sichere Maschine. Vor einer tatsächlichen Inbetriebnahme sind unter anderem Firmware-Sicherung, elektrische Prüfung, unabhängige Notabschaltung und die Prüfung von Achsen, Endschaltern und Maschinenparametern erforderlich. Die Darstellung ist keine Betriebsfreigabe.

## Quellcode der Anpassung

Der [Änderungspatch](anet-v17.patch) enthält die Abweichungen zur Basisversion `0d345a32bc7c9d4613a0579b2d491894727ff897` von [deHarro/GRBL_1284P](https://github.com/deHarro/GRBL_1284P). Er wurde gegen einen sauberen Checkout dieser Basis mit `git apply --check` geprüft. Der Patch enthält Kontext aus dem GPLv3-basierten Upstream; die [GRBL-Urheber- und Lizenzhinweise](GRBL-COPYING) sind beigefügt. Er enthält keine lokalen Backups, Build-Ausgaben oder Zugangsdaten.

Das Prüfen oder Anwenden des Patches ist keine Maschinenfreigabe. Die oben genannten Einschränkungen zu Hardlimits, Spindelausgang und Hardwaretest gelten weiterhin.
