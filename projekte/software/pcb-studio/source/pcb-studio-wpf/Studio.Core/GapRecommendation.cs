using System.Globalization;

namespace Studio.Core;

public static class GapRecommendation
{
    public static string DescribeToast(double selectedDiameter, double? minimumGap, double tolerance, double clearance,
        IEnumerable<ToolEntry> inventory, string? selectedId)
    {
        if (minimumGap is not double gap || !double.IsFinite(gap) || gap <= 0)
            return Describe(selectedDiameter, minimumGap, tolerance, clearance, inventory, selectedId);
        var bound = gap - tolerance - 2 * clearance;
        string F(double value) => value.ToString("0.###", CultureInfo.GetCultureInfo("de-DE"));
        var candidate = inventory.Where(x => x.Operation == "mill" && !x.IsDemo && x.StockCount > 0 &&
            double.IsFinite(x.DiameterMm) && x.DiameterMm > 0 && x.DiameterMm < bound)
            .OrderByDescending(x => x.DiameterMm).FirstOrDefault();
        var suggestion = candidate is null ? "kein passender Fräser vorrätig" : $"vorrätig: {candidate.Id} (Ø {F(candidate.DiameterMm)} mm)";
        return $"Fräser Ø {F(selectedDiameter)} mm zu groß. Maximal Ø < {F(bound)} mm; {suggestion}.";
    }

    public static string Describe(double selectedDiameter, double? minimumGap, double tolerance, double clearance,
        IEnumerable<ToolEntry> inventory, string? selectedId)
    {
        if (minimumGap is not double gap || !double.IsFinite(gap) || gap <= 0)
            return "Kleinster Kupferspalt unbekannt; keine Werkzeug-Passform ableitbar.";
        var bound = gap - tolerance - 2 * clearance;
        string F(double value) => value.ToString("0.###", CultureInfo.GetCultureInfo("de-DE"));
        var selected = inventory.FirstOrDefault(x => x.Id == selectedId);
        var stock = selected is { IsDemo: false, StockCount: > 0 } ? "" : " Gewähltes Werkzeug: Bestand 0 oder nicht nachgewiesen.";
        if (selectedDiameter + tolerance + 2 * clearance < gap)
            return $"Gemessener minimaler Kupferspalt {F(gap)} mm; gewählter Ø passt rechnerisch nur zwischen diesen Kupferinseln. Andere Zugänge nicht geprüft.{stock}";
        var candidate = inventory.Where(x => x.Operation == "mill" && !x.IsDemo && x.StockCount > 0 &&
            double.IsFinite(x.DiameterMm) && x.DiameterMm > 0 && x.DiameterMm < bound)
            .OrderByDescending(x => x.DiameterMm).FirstOrDefault();
        var advice = candidate is null
            ? $"Kein vorrätiger geeigneter Fräser nachgewiesen; benötigt Ø kleiner als {F(bound)} mm (höchstens {F(bound)} mm ist ohne Reserve nicht ausreichend)."
            : $"Vorrätiger Kandidat: {candidate.Id}, Ø {F(candidate.DiameterMm)} mm; Passform nur für diesen gemessenen Inselspalt rechnerisch geprüft.";
        return $"WARNUNG: Ø {F(selectedDiameter)} mm zu groß für gemessenen Kupferspalt {F(gap)} mm; Toleranz {F(tolerance)} mm und radialer Zusatzabstand {F(clearance)} mm ergeben Ø-Grenze {F(bound)} mm. {advice}{stock} Andere Zugänge nicht geprüft.";
    }
}
