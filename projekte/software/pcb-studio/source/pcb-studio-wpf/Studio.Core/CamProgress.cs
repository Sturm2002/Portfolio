using System.Text.Json;

namespace Studio.Core;

public sealed record CamProgress(string Phase, int? Completed, int? Total, double? Percent)
{
    public static bool TryParse(string line, out CamProgress? progress)
    {
        progress = null;
        const string prefix = "PCB_PROGRESS ";
        if (!line.StartsWith(prefix, StringComparison.Ordinal)) return false;
        try
        {
            using var document = JsonDocument.Parse(line[prefix.Length..]);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("phase", out var phase) ||
                phase.ValueKind != JsonValueKind.String || string.IsNullOrWhiteSpace(phase.GetString())) return false;
            int? completed = root.TryGetProperty("completed", out var c) && c.ValueKind == JsonValueKind.Number ? c.GetInt32() : null;
            int? total = root.TryGetProperty("total", out var t) && t.ValueKind == JsonValueKind.Number ? t.GetInt32() : null;
            double? percent = root.TryGetProperty("percent", out var p) && p.ValueKind == JsonValueKind.Number ? p.GetDouble() : null;
            if (completed < 0 || total < 0 || (completed.HasValue != total.HasValue) ||
                (completed.HasValue && (total == 0 || completed > total)) ||
                (percent.HasValue && (!double.IsFinite(percent.Value) || percent < 0 || percent > 100))) return false;
            progress = new CamProgress(phase.GetString()!, completed, total, percent);
            return true;
        }
        catch (Exception ex) when (ex is JsonException or FormatException or OverflowException or InvalidOperationException) { return false; }
    }
}
