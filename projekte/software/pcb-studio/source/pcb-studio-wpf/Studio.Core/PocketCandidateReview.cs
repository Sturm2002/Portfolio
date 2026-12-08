using System.Text.Json;

namespace Studio.Core;

public sealed record PocketCandidate(string Side, double AreaMm2);

public static class PocketCandidateReview
{
    public static IReadOnlyList<PocketCandidate> Read(string path, double minimumAreaMm2)
    {
        if (!double.IsFinite(minimumAreaMm2) || minimumAreaMm2 < .01 || minimumAreaMm2 > 1_000_000)
            throw new ArgumentOutOfRangeException(nameof(minimumAreaMm2), "Mindestfläche: 0,01–1.000.000 mm².");
        using var doc = JsonDocument.Parse(File.ReadAllText(path));
        var result = new List<PocketCandidate>();
        foreach (var target in doc.RootElement.GetProperty("targets").EnumerateArray())
        {
            var side = target.GetProperty("side").GetString();
            if (side is not ("top" or "bottom")) throw new InvalidDataException("Target side must be top or bottom");
            var vertices = target.GetProperty("polygon_mm").EnumerateArray().Select(point => point.EnumerateArray().Select(v => v.GetDouble()).ToArray()).ToArray();
            if (vertices.Length < 4 || vertices.Any(p => p.Length != 2 || p.Any(v => !double.IsFinite(v))) ||
                vertices[0][0] != vertices[^1][0] || vertices[0][1] != vertices[^1][1])
                throw new InvalidDataException("Target polygon must be finite and closed");
            double twiceArea = 0;
            for (var i = 1; i < vertices.Length; i++)
                twiceArea += vertices[i - 1][0] * vertices[i][1] - vertices[i][0] * vertices[i - 1][1];
            var area = Math.Abs(twiceArea) / 2;
            if (!double.IsFinite(area) || area <= 0) throw new InvalidDataException("Target polygon area invalid");
            if (area >= minimumAreaMm2) result.Add(new PocketCandidate(side!, area));
        }
        return result;
    }
}
