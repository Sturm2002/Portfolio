using System.Diagnostics;
using System.Text.Json;

namespace Studio.Core;

public sealed record PreviewZTransition(double[] Xy, double? FromZMm, double ToZMm, string Motion);
public sealed record PreviewDrillHole(double[] Xy, double DiameterMm, double DepthMm);
public sealed record PreviewGeometry(int Version, double[][] Bounds, Dictionary<string, List<double[][]>> Layers,
    List<double[][][]>? Exposed = null, string Stage = "source",
    List<PreviewZTransition>? ZTransitions = null, List<PreviewDrillHole>? DrillHoles = null,
    double? ToolDiameterMm = null, double ToolDiameterToleranceMm = 0, double CopperClearanceMm = 0,
    List<double?>? CutClearanceMarginMm = null, List<double[]>? TheoreticalGapWidthMm = null,
    IReadOnlyList<PreviewOmittedRegion>? OmittedRegions = null,
    Dictionary<string, List<double[][]>>? DraftPaths = null,
    PreviewActiveCandidate? ActiveCandidate = null);
public sealed record PreviewActiveCandidate(double[][] Path, long CheckedCount, string State);
public sealed record PreviewOmittedRegion(string Side, double XMm, double YMm, double RadiusMm, string Reason);

public static class GeometryBridge
{
    public static PreviewGeometry Parse(string json)
    {
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        if (!root.TryGetProperty("version", out var version) || version.GetInt32() is not (1 or 2))
            throw new InvalidDataException("Unsupported preview geometry version");
        if (root.GetProperty("units").GetString() != "mm" || root.GetProperty("coordinate_system").GetString() != "board_y_up")
            throw new InvalidDataException("Unsupported preview geometry coordinates");
        static double[] Point(JsonElement point)
        {
            var values = point.EnumerateArray().Select(v => v.GetDouble()).ToArray();
            if (values.Length != 2 || values.Any(v => !double.IsFinite(v))) throw new InvalidDataException("Invalid preview point");
            return values;
        }
        var bounds = root.GetProperty("bounds_mm").EnumerateArray().Select(Point).ToArray();
        if (bounds.Length != 2 || bounds[0][0] >= bounds[1][0] || bounds[0][1] >= bounds[1][1])
            throw new InvalidDataException("Invalid preview bounds");
        var layers = new Dictionary<string, List<double[][]>>();
        foreach (var layer in root.GetProperty("layers").EnumerateObject())
            layers[layer.Name] = layer.Value.EnumerateArray().Select(path => path.EnumerateArray().Select(Point).ToArray()).ToList();
        var drafts = new Dictionary<string, List<double[][]>>();
        if (root.TryGetProperty("draft_paths", out var draftValues))
        {
            if (draftValues.ValueKind != JsonValueKind.Object ||
                !root.TryGetProperty("preview_stage", out var draftStage) || draftStage.GetString() != "partial")
                throw new InvalidDataException("Draft paths require partial preview");
            var entries = draftValues.TryGetProperty("stage", out var draftName)
                ? new[] { (Name: draftName.GetString() ?? "", Paths: draftValues.GetProperty("paths")) }
                : draftValues.EnumerateObject().Select(entry => (Name: entry.Name, Paths: entry.Value));
            foreach (var entry in entries)
            {
                if (entry.Name is not ("rough" or "fine" or "back_rough" or "back_fine") ||
                    entry.Paths.ValueKind != JsonValueKind.Array)
                    throw new InvalidDataException("Invalid draft path stage");
                drafts[entry.Name] = entry.Paths.EnumerateArray().Select(path =>
                {
                    var points = path.EnumerateArray().Select(Point).ToArray();
                    if (points.Length < 2 || points.Any(p => Math.Abs(p[0] - bounds[0][0]) > 10000 ||
                        Math.Abs(p[1] - bounds[0][1]) > 10000))
                        throw new InvalidDataException("Invalid draft path coordinates");
                    return points;
                }).ToList();
            }
        }
        PreviewActiveCandidate? active = null;
        if (root.TryGetProperty("fine_access", out var fineAccess) && fineAccess.ValueKind == JsonValueKind.Object &&
            ((fineAccess.TryGetProperty("active_candidate", out var candidate) && candidate.ValueKind == JsonValueKind.Object) ||
             (fineAccess.TryGetProperty("checked_candidate", out candidate) && candidate.ValueKind == JsonValueKind.Object)))
        {
            if (!root.TryGetProperty("preview_stage", out var activeStage) || activeStage.GetString() != "partial" ||
                candidate.ValueKind != JsonValueKind.Object ||
                !candidate.TryGetProperty("geometry", out var activePath) || activePath.ValueKind != JsonValueKind.Array ||
                                !fineAccess.TryGetProperty("attempted", out var checkedValue) || !checkedValue.TryGetInt64(out var checkedCount) || checkedCount < 0 ||
                                !candidate.TryGetProperty("status", out var stateValue) || stateValue.GetString() is not ("provisional_access_check" or "prefilter_rejected" or "entry_prefilter_rejected" or "entry_prefilter_passed"))
                throw new InvalidDataException("Invalid active fine candidate");
            var points = activePath.EnumerateArray().Select(Point).ToArray();
            if (points.Length < 2 || points.Any(p => Math.Abs(p[0] - bounds[0][0]) > 10000 ||
                Math.Abs(p[1] - bounds[0][1]) > 10000))
                throw new InvalidDataException("Invalid active candidate coordinates");
            active = new PreviewActiveCandidate(points, checkedCount, stateValue.GetString() == "provisional_access_check" ? "checking" : "rejected");
        }
        var exposed = root.TryGetProperty("uv_exposed", out var polygons)
            ? polygons.EnumerateArray().Select(polygon => polygon.EnumerateArray()
                .Select(ring => ring.EnumerateArray().Select(Point).ToArray()).ToArray()).ToList()
            : new List<double[][][]>();
        var stage = root.TryGetProperty("preview_stage", out var stageValue) ? stageValue.GetString() ?? "source" : "source";
        var transitions = new List<PreviewZTransition>();
        if (root.TryGetProperty("z_transitions", out var zValues))
            foreach (var item in zValues.EnumerateArray())
            {
                var from = item.GetProperty("from_z_mm");
                var fromValue = from.ValueKind == JsonValueKind.Null ? (double?)null : from.GetDouble();
                var to = item.GetProperty("to_z_mm").GetDouble();
                var motion = item.GetProperty("motion").GetString() ?? "";
                if (fromValue is double f && !double.IsFinite(f) || !double.IsFinite(to) || motion is not ("rapid" or "cut"))
                    throw new InvalidDataException("Invalid Z transition");
                transitions.Add(new PreviewZTransition(Point(item.GetProperty("xy")), fromValue, to, motion));
            }
        var holes = new List<PreviewDrillHole>();
        if (root.TryGetProperty("drill_holes", out var holeValues))
            foreach (var item in holeValues.EnumerateArray())
            {
                var diameter = item.GetProperty("diameter_mm").GetDouble();
                var depth = item.GetProperty("depth_mm").GetDouble();
                if (!double.IsFinite(diameter) || diameter <= 0 || !double.IsFinite(depth) || depth >= 0)
                    throw new InvalidDataException("Invalid drill metadata");
                holes.Add(new PreviewDrillHole(Point(item.GetProperty("xy")), diameter, depth));
            }
        static double Metadata(JsonElement root, string key) => root.TryGetProperty(key, out var value) && value.ValueKind != JsonValueKind.Null ? value.GetDouble() : 0;
        var diameterMm = Metadata(root, "isolation_tool_dia_mm");
        var toleranceMm = Metadata(root, "isolation_tool_dia_tolerance_mm");
        var clearanceMm = Metadata(root, "isolation_copper_clearance_mm");
        if (!double.IsFinite(diameterMm) || diameterMm < 0 || !double.IsFinite(toleranceMm) || toleranceMm < 0 ||
            !double.IsFinite(clearanceMm) || clearanceMm < 0 || (diameterMm == 0 && (toleranceMm > 0 || clearanceMm > 0)))
            throw new InvalidDataException("Invalid cutter preview metadata");
        List<double?>? margins = null;
        if (root.TryGetProperty("cut_clearance_margin_mm", out var marginValues) && marginValues.ValueKind != JsonValueKind.Null)
        {
            margins = marginValues.EnumerateArray().Select(v => v.ValueKind == JsonValueKind.Null ? (double?)null : v.GetDouble()).ToList();
            if (margins.Count != layers.GetValueOrDefault("cut")?.Count || margins.Any(v => v is double d && !double.IsFinite(d)))
                throw new InvalidDataException("Invalid cut clearance margins");
        }
        List<double[]>? theoreticalWidths = null;
        if (root.TryGetProperty("theoretical_gap_width_mm", out var gapValues))
        {
            theoreticalWidths = gapValues.EnumerateArray().Select((v, i) => v.ValueKind == JsonValueKind.Number
                ? Enumerable.Repeat(v.GetDouble(), layers["theoretical_isolation"][i].Length - 1).ToArray()
                : v.EnumerateArray().Select(w => w.GetDouble()).ToArray()).ToList();
            if (theoreticalWidths.Count != layers.GetValueOrDefault("theoretical_isolation")?.Count ||
                theoreticalWidths.Where((v, i) => v.Length != layers["theoretical_isolation"][i].Length - 1)
                    .Any() || theoreticalWidths.SelectMany(v => v).Any(v => !double.IsFinite(v) || v <= 0))
                throw new InvalidDataException("Invalid theoretical gap widths");
        }
        var regions = new List<PreviewOmittedRegion>();
        if (root.TryGetProperty("omitted_regions", out var regionValues))
        {
            if (regionValues.ValueKind != JsonValueKind.Array) throw new InvalidDataException("Invalid omitted regions");
            foreach (var item in regionValues.EnumerateArray())
            {
                var side = item.GetProperty("side").GetString();
                var reason = item.GetProperty("reason").GetString();
                var x = item.GetProperty("x_mm").GetDouble();
                var y = item.GetProperty("y_mm").GetDouble();
                var radius = item.GetProperty("radius_mm").GetDouble();
                if (stage != "generated" || side is not ("front" or "back" or "top") || string.IsNullOrWhiteSpace(reason) ||
                    !double.IsFinite(x) || !double.IsFinite(y) || !double.IsFinite(radius) || radius <= 0 ||
                    x < bounds[0][0] || x > bounds[1][0] || y < bounds[0][1] || y > bounds[1][1])
                    throw new InvalidDataException("Invalid omitted region metadata");
                regions.Add(new PreviewOmittedRegion(side == "top" ? "front" : side, x, y, radius, reason));
            }
        }
        return new PreviewGeometry(version.GetInt32(), bounds, layers, exposed, stage, transitions, holes,
            diameterMm > 0 ? diameterMm : null, toleranceMm, clearanceMm, margins, theoreticalWidths, regions, drafts, active);
    }

    public static async Task<PreviewGeometry> ExportAsync(string python, string source, string input,
        string? destination = null, CancellationToken cancellationToken = default)
    {
        destination ??= Path.Combine(input, "preview.geometry.json");
        var start = new ProcessStartInfo(python) { RedirectStandardError = true, RedirectStandardOutput = true, UseShellExecute = false, CreateNoWindow = true };
        foreach (var arg in new[] { Path.Combine(source, "preview_export.py"), input, destination }) start.ArgumentList.Add(arg);
        using var process = WindowsJobProcess.Start(start);
        var stderr = process.StandardError.ReadToEndAsync(cancellationToken);
        var stdout = process.StandardOutput.ReadToEndAsync(cancellationToken);
        await process.WaitForExitAsync(cancellationToken);
        if (process.ExitCode != 0) throw new InvalidDataException($"Preview export failed: {await stderr} {await stdout}");
        return Parse(await File.ReadAllTextAsync(destination, cancellationToken));
    }
}
