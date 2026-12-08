using System.Text.Json;

namespace Studio.Core;

public sealed record CamPreview(string Path, string Stage, long Sequence)
{
    public string? SnapshotJson { get; init; }

    public CamPreview Capture()
    {
        using var stream = new FileStream(Path, FileMode.Open, FileAccess.Read,
            FileShare.ReadWrite | FileShare.Delete);
        if (stream.Length is <= 0 or > 100_000_000) throw new InvalidDataException("Invalid partial preview size");
        using var reader = new StreamReader(stream);
        return this with { SnapshotJson = reader.ReadToEnd() };
    }

    public static bool TryParse(string line, string outputDirectory, out CamPreview? preview)
    {
        preview = null;
        const string prefix = "PCB_PREVIEW ";
        if (!line.StartsWith(prefix, StringComparison.Ordinal)) return false;
        try
        {
            using var document = JsonDocument.Parse(line[prefix.Length..]);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object ||
                !root.TryGetProperty("path", out var pathValue) || pathValue.ValueKind != JsonValueKind.String ||
                !root.TryGetProperty("stage", out var stageValue) || stageValue.ValueKind != JsonValueKind.String ||
                !root.TryGetProperty("sequence", out var sequenceValue) || sequenceValue.ValueKind != JsonValueKind.Number ||
                !sequenceValue.TryGetInt64(out var sequence) || sequence < 1) return false;
            var path = pathValue.GetString()!;
            var stage = stageValue.GetString()!;
            if (string.IsNullOrWhiteSpace(path) || stage is not ("copper" or "rough" or "fine")) return false;
            var directory = System.IO.Path.GetFullPath(outputDirectory).TrimEnd(System.IO.Path.DirectorySeparatorChar) + System.IO.Path.DirectorySeparatorChar;
            var fullPath = System.IO.Path.GetFullPath(System.IO.Path.Combine(directory, path));
            if (!fullPath.StartsWith(directory, StringComparison.OrdinalIgnoreCase) ||
                !string.Equals(System.IO.Path.GetFileName(fullPath), "preview_partial.json", StringComparison.OrdinalIgnoreCase) ||
                !string.Equals(System.IO.Path.GetDirectoryName(fullPath)?.TrimEnd(System.IO.Path.DirectorySeparatorChar),
                    directory.TrimEnd(System.IO.Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase)) return false;
            preview = new CamPreview(fullPath, stage, sequence);
            return true;
        }
        catch (Exception ex) when (ex is JsonException or IOException or ArgumentException or NotSupportedException or UnauthorizedAccessException or KeyNotFoundException) { return false; }
    }
}
