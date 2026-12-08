using System.Text.Json;

namespace Studio.Core;

public sealed record GeneratedCutTool(string Id, string Name, double DiameterMm, string Side, List<double[][]> Paths);

public static class CutToolPreviewContract
{
    // Generated geometry only: never infer a used cutter from the selected inventory.
    public static IReadOnlyList<GeneratedCutTool> Parse(string json)
    {
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;
        // cut_tools in the exporter is a per-segment metadata array, not grouped geometry.
        if (!root.TryGetProperty("cut_tool_groups", out var value)) return Array.Empty<GeneratedCutTool>();
        if (value.ValueKind != JsonValueKind.Array) throw new InvalidDataException("Invalid cut_tool_groups array");
        var result = new List<GeneratedCutTool>();
        var keys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var tool in value.EnumerateArray())
        {
            var id = tool.GetProperty("id").GetString() ?? "";
            var name = tool.GetProperty("name").GetString() ?? "";
            var side = tool.GetProperty("side").GetString() ?? "";
            var diameter = tool.GetProperty("diameter_mm").GetDouble();
            if (string.IsNullOrWhiteSpace(id) || string.IsNullOrWhiteSpace(name) ||
                side is not ("front" or "back") || !double.IsFinite(diameter) || diameter <= 0 ||
                !keys.Add(side + ":" + id)) throw new InvalidDataException("Invalid or duplicate cut tool");
            var paths = new List<double[][]>();
            foreach (var path in tool.GetProperty("paths").EnumerateArray())
            {
                var points = path.EnumerateArray().Select(point => point.EnumerateArray().Select(n => n.GetDouble()).ToArray()).ToArray();
                if (points.Length < 2 || points.Any(p => p.Length != 2 || p.Any(n => !double.IsFinite(n))))
                    throw new InvalidDataException("Invalid cut tool geometry");
                paths.Add(points);
            }
            if (paths.Count == 0) throw new InvalidDataException("Tool without generated cut paths");
            result.Add(new GeneratedCutTool(id, name, diameter, side, paths));
        }
        return result;
    }
}
