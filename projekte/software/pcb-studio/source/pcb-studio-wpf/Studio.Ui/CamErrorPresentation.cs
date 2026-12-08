using System.Text.RegularExpressions;

namespace Studio.Ui;

public sealed record CamErrorPresentation(string Summary, ToastSeverity Severity)
{
    private static readonly (string Pattern, string Message)[] Known =
    {
        ("No Excellon drill files|drill diameter missing", "Bohrdatei fehlt oder enthält keinen Werkzeugdurchmesser. Excellon-Export prüfen und erneut importieren."),
        ("No copper features|Empty (?:bottom )?isolation paths", "Keine nutzbaren Kupferdaten gefunden. Gerber-Kupferlage und Werkzeugdurchmesser prüfen."),
        ("Expected exactly one|expected (?:exactly )?one|matches|Layer .*: [02-9] matches", "Gerber-/Quelldateien fehlen oder sind mehrfach vorhanden. Archiv auf eindeutige Lagen prüfen."),
        ("Input must be directory or ZIP|Unsafe (?:ZIP|source ZIP) member|Archiv ist leer", "ZIP-Archiv ist ungültig oder enthält unsichere Pfade. Archiv neu exportieren."),
        ("Fine residual coverage and safe entry are not certified", "Grober und feiner Fräser: Restflächen und sicherer Einstieg sind nicht verifiziert; kein sicherer Maschinenpfad erzeugt. Der Zwei-Werkzeug-Pfad ist unabhängig von der Eintauchfähigkeit des Feinfräsers gesperrt. Mit einem Einzelwerkzeug erneut versuchen."),
        ("Non-plungeable mill:|Non-plungeable mill", "Fräser ist nicht eintauchfähig; kein sicherer seitlicher Einstieg gefunden. Eintauchfähiges Werkzeug wählen oder Geometrie ändern."),
        ("outline tabs|outline tab|tab count|tabs overlap|tabs require", "Haltelaschen passen nicht auf den Platinenumriss. Anzahl oder Breite verringern und Umriss prüfen."),
        ("(?:Unsupported|Invalid|Degenerate|disconnected|branching|closed).*outline|Outline .*closed|Invalid board outline", "Platinenumriss ist nicht als geschlossene, unterstützte Kontur nutzbar. Gerber-Umriss korrigieren."),
        ("Isolation diameter/tolerance/clearance|effective.*isolation|isolation compensation|Werkzeugdurchmesser", "Werkzeugdurchmesser, Toleranz oder Kupferabstand sind unzulässig. Werte und Werkzeugprofil prüfen."),
        ("(?:Parameters out of conservative|CAM parameters outside|must be finite and within|Invalid outline tab count|UV pad clearance|Invalid board dimensions|Board does not fit)", "CAM-Parameter liegen außerhalb des zulässigen Bereichs. Eingaben und Platinengröße prüfen."),
        ("unsupported (?:NC syntax|G[0-9]|M[0-9]|word)|unknown NC operation|ambiguous XY motion|invalid drill plunge|G21 G90 required", "NC-Datei enthält nicht unterstützte oder unsichere Befehle. NC-Export und Maschinenprofil prüfen."),
        ("UVtoolsCmd|uvtools.*(?:missing|not found)|Required executable or script missing", "UVtools oder CAM-Konverter fehlt. Installation und konfigurierte Programmpfade prüfen."),
        ("Input missing|Zuerst ein ZIP-Archiv auswählen|FileNotFoundError:.*(?:zip|gerber|drl)", "Quelldatei fehlt. ZIP-Archiv erneut auswählen und Dateipfade prüfen."),
        ("Output directory must be empty", "Ausgabeordner enthält bereits Dateien. Einen leeren Zielordner wählen."),
        ("Unsupported copper primitive|ArcPoly with unflattened arcs", "Gerber-Geometrie wird nicht unterstützt. Lage mit vereinfachten Konturen erneut exportieren."),
    };

    public static CamErrorPresentation FromDiagnostic(string diagnostic)
    {
        // Only recognize an actual terminal exception line, never arbitrary traceback source text.
        var lines = diagnostic.Replace("\r\n", "\n").Split('\n');
        var exception = lines.Reverse().Select(x => x.Trim()).FirstOrDefault(x =>
            Regex.IsMatch(x, @"^(?:[\w.]+\.)?(?:ValueError|FileNotFoundError|ArgumentException|ArgumentOutOfRangeException|InvalidOperationException|InvalidDataException):\s*"));
        var messageLine = exception ?? (lines.Length == 1 && !diagnostic.Contains("Traceback", StringComparison.OrdinalIgnoreCase) ? diagnostic : null);
        if (messageLine is not null)
            foreach (var (pattern, message) in Known)
                if (Regex.IsMatch(messageLine, pattern, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant))
                    return new(message, ToastSeverity.Error);
        return new("CAM fehlgeschlagen (technischer Fehler). Details anzeigen oder vollständige Fehlermeldung kopieren.", ToastSeverity.Error);
    }
}
