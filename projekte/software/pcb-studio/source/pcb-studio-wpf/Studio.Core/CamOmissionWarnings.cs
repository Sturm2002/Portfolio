using System.Text.Json;

namespace Studio.Core;

public sealed record CamWarning(string Code, string Message, double OmittedAreaMm2, int Count);

public static class CamOmissionWarnings
{
    public static IReadOnlyList<CamWarning> Parse(JsonElement manifest)
    {
        if (!manifest.TryGetProperty("warnings", out var entries)) return Array.Empty<CamWarning>();
        if (entries.ValueKind != JsonValueKind.Array) throw new InvalidDataException("CAM warnings must be an array");
        var warnings = new List<CamWarning>();
        foreach (var entry in entries.EnumerateArray())
        {
            if (entry.ValueKind != JsonValueKind.Object ||
                !entry.TryGetProperty("code", out var code) || code.ValueKind != JsonValueKind.String ||
                !entry.TryGetProperty("message", out var message) || message.ValueKind != JsonValueKind.String ||
                !entry.TryGetProperty("count", out var count) || !count.TryGetInt32(out var n) || n < 0 ||
                !entry.TryGetProperty("omitted_area_mm2", out var area) || !area.TryGetDouble(out var mm2) || !double.IsFinite(mm2) || mm2 < 0)
                throw new InvalidDataException("CAM warning metadata invalid");
            warnings.Add(new CamWarning(code.GetString()!, message.GetString()!, mm2, n));
        }
        return warnings;
    }

    public static IReadOnlyList<CamWarning> FromRegions(JsonElement regions)
    {
        if (regions.ValueKind != JsonValueKind.Array) throw new InvalidDataException("Invalid omitted residuals");
        var area = 0d;
        foreach (var region in regions.EnumerateArray())
        {
            var value = region.GetProperty("area_mm2").GetDouble();
            if (!double.IsFinite(value) || value <= 0 || region.GetProperty("side").GetString() != "top")
                throw new InvalidDataException("Invalid omitted residual metadata");
            area += value;
        }
        return regions.GetArrayLength() == 0 ? Array.Empty<CamWarning>() :
            new[] { new CamWarning("omitted_inaccessible_regions", "No verified exterior entry", area, regions.GetArrayLength()) };
    }

    public static bool HasOmissions(IReadOnlyList<CamWarning> warnings) =>
        warnings.Any(x => x.Code == "omitted_inaccessible_regions" && x.Count > 0);
}
