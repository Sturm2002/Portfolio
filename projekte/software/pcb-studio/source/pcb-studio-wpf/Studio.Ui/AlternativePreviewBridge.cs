using Studio.Core;
using System.IO;
using System.Diagnostics;
using System.Text.Json;
using System.Globalization;

namespace Studio.Ui;

/// <summary>Offline review artifact handoff; never enables a sender or machine start.</summary>
public sealed record AlternativePreviewSettings(double ToolDiameterMm, double ToolDiameterToleranceMm,
    double CopperClearanceMm, double OverlapPercent, int IsolationContourCount, double MinimumAreaMm2, string Strategy,
    double DepthMm, string Side, IReadOnlyList<ToolEntry> Tools, double SafeZMm = 3,
    double FeedMmMin = 220, double MaxDepthMm = .1, double SacrificialCopperMinimumAreaMm2 = 0);

public sealed record AlternativePreviewVectors(
    Dictionary<string, List<double[][]>> Wall,
    Dictionary<string, List<double[][]>> Infill,
    IReadOnlyList<PreviewOmittedRegion> OmittedRegions, IReadOnlyDictionary<string, string>? NcFiles = null);

public static class AlternativePreviewBridge
{
    public static async Task<AlternativePreviewVectors> GenerateAsync(string python, string camRoot,
        string archive, string output, AlternativePreviewSettings settings,
        Action<string, int, int>? progress = null, CancellationToken cancellationToken = default)
    {
        var start = new ProcessStartInfo(python) { UseShellExecute = false, RedirectStandardError = true,
            RedirectStandardOutput = true, CreateNoWindow = true };
        start.ArgumentList.Add(Path.Combine(camRoot, "inverted_preview.py"));
        start.ArgumentList.Add(archive);
        start.ArgumentList.Add(output);
        start.ArgumentList.Add("--nc-only");
        void Add(string name, double value) { start.ArgumentList.Add(name); start.ArgumentList.Add(value.ToString("G17", CultureInfo.InvariantCulture)); }
        foreach (var tool in settings.Tools) Add("--tool-dia", tool.DiameterMm);
        start.ArgumentList.Add("--strategy"); start.ArgumentList.Add(settings.Strategy);
        if (settings.Side is "front" or "back")
        {
            start.ArgumentList.Add("--selected-side");
            start.ArgumentList.Add(settings.Side == "front" ? "top" : "bottom");
        }
        Add("--overlap-percent", settings.OverlapPercent);
        Add("--isolation-contour-count", settings.IsolationContourCount);
        Add("--margin-mm", settings.CopperClearanceMm);
        Add("--tolerance-mm", settings.ToolDiameterToleranceMm);
        Add("--min-area-mm2", settings.MinimumAreaMm2);
        Add("--sacrificial-copper-min-area-mm2", settings.SacrificialCopperMinimumAreaMm2);
        Add("--cut-depth-mm", -settings.DepthMm);
        Add("--max-depth-mm", settings.MaxDepthMm);
        Add("--safe-z-mm", settings.SafeZMm);
        Add("--feed-mm-min", settings.FeedMmMin);
        start.ArgumentList.Add("--memory-limit-bytes");
        start.ArgumentList.Add(WindowsJobProcess.CamMemoryLimitBytes.ToString(CultureInfo.InvariantCulture));
        using var process = WindowsJobProcess.Start(start);
        var stderr = process.StandardError.ReadToEndAsync();
        var stdout = Task.Run(async () =>
        {
            string? line;
            while ((line = await process.StandardOutput.ReadLineAsync(cancellationToken)) is not null)
            {
                if (!line.StartsWith("PCB_PROGRESS ", StringComparison.Ordinal)) continue;
                using var report = JsonDocument.Parse(line[13..]);
                var node = report.RootElement;
                progress?.Invoke(node.GetProperty("phase").GetString()!,
                    node.GetProperty("completed").GetInt32(), node.GetProperty("total").GetInt32());
            }
        }, cancellationToken);
        try { await process.WaitForExitAsync(cancellationToken); await stdout; }
        catch (OperationCanceledException) { process.Terminate(); throw; }
        if (process.ExitCode != 0)
        {
            if (process.WasMemoryLimitExceeded)
                throw new InvalidDataException("Offline-Planer beendet: Das feste 8-GiB-Speicherlimit für den gesamten CAM-Prozessbaum wurde erreicht.");
            throw new InvalidDataException("Offline planner failed: " + await stderr);
        }
        using var document = await Task.Run(() => JsonDocument.Parse(File.ReadAllText(output)), cancellationToken);
        var root = document.RootElement;
        if (root.GetProperty("machine_ready").GetBoolean() || root.GetProperty("status").GetString() is null)
            throw new InvalidDataException("Expected unverified review artifact");
        return await Task.Run(() => ParseVectors(root), cancellationToken);
    }

    private static AlternativePreviewVectors ParseVectors(JsonElement root)
    {
        var wall = new Dictionary<string, List<double[][]>>();
        var infill = new Dictionary<string, List<double[][]>>();
        var files = new Dictionary<string, string>();
        foreach (var side in root.GetProperty("sides").EnumerateObject())
        {
            if (side.Name is not ("top" or "bottom")) throw new InvalidDataException("Unknown side");
            var key = side.Name == "top" ? "front" : "back";
            static List<double[][]> Paths(JsonElement node) => node.EnumerateArray().Select(path =>
                path.EnumerateArray().Select(point => point.EnumerateArray().Select(v => v.GetDouble()).ToArray()).ToArray()).ToList();
            wall[key] = side.Value.TryGetProperty("wall", out var wallNode) ? Paths(wallNode) : new();
            infill[key] = side.Value.TryGetProperty("infill", out var infillNode) ? Paths(infillNode) : new();
            if (wall[key].Concat(infill[key]).SelectMany(path => path).Any(point => point.Length != 2 || point.Any(v => !double.IsFinite(v))))
                throw new InvalidDataException("Invalid review vector");
            var file = root.GetProperty("nc_files").GetProperty(side.Name).GetString() ?? throw new InvalidDataException("Missing NC");
            if (!File.Exists(file) || !File.ReadAllText(file).Contains("UNVERIFIED OFFLINE REVIEW ONLY"))
                throw new InvalidDataException("Missing review NC");
            files[key] = file;
        }
        return new AlternativePreviewVectors(wall, infill, Array.Empty<PreviewOmittedRegion>(), files);
    }

    public static PreviewGeometry Apply(PreviewGeometry source, AlternativePreviewVectors vectors)
    {
        return source with { Stage = "alternative_preview_only", DraftPaths = null,
            OmittedRegions = vectors.OmittedRegions };
    }
}
