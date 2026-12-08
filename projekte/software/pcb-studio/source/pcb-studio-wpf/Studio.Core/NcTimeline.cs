using System.Collections.ObjectModel;
using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Studio.Core;

public sealed record NcJob(string FileName, string Tool, string Operation, string? Content, bool ManualCheckpoint = false,
    string? SourcePath = null);
public readonly record struct NcPoint(double X, double Y, double Z);
public sealed record NcInstruction(int Index, string FileName, int Line, string Source, string Tool, string Operation,
    NcPoint Before, NcPoint Position, string? Motion, bool SpindleOn, double? FeedMmPerMinute, double DistanceMm, double FeedMinutes, bool UnknownDuration,
    string? PathKind = null);
public sealed record NcFrame(int ExecutedCount, NcPoint Position, IReadOnlyList<NcInstruction> Executed);
public sealed record NcEstimate(string FileName, string Tool, string Operation, double FeedMinutes, double RapidDistanceMm,
    double FeedDistanceMm, bool HasUnknownDuration, int InstructionCount);
public sealed record NcMarker(int Index, string Kind, string Label);

/// <summary>Review simulation only. Each file is a separate machine setup; unknown syntax rejects the entire timeline.</summary>
public sealed class NcTimeline
{
    private readonly ReadOnlyCollection<NcInstruction> instructions;
    public IReadOnlyList<NcInstruction> Instructions => instructions;
    public IReadOnlyList<NcEstimate> Estimates { get; }
    public IReadOnlyList<NcMarker> Markers { get; }
    public int Count => instructions.Count;
    private NcTimeline(List<NcInstruction> items, List<NcEstimate> estimates, List<NcMarker> markers)
    { instructions = items.AsReadOnly(); Estimates = estimates.AsReadOnly(); Markers = markers.AsReadOnly(); }
    public NcFrame At(int executedCount)
    {
        if (executedCount < 0 || executedCount > Count) throw new ArgumentOutOfRangeException(nameof(executedCount));
        return new NcFrame(executedCount, executedCount == 0 ? default : instructions[executedCount - 1].Position,
            new ReadOnlyCollection<NcInstruction>(instructions.Take(executedCount).ToArray()));
    }
    public static NcTimeline FromManifest(string directory)
    {
        using var document = JsonDocument.Parse(File.ReadAllText(Path.Combine(directory, "manifest.json")));
        var root = document.RootElement;
        var actual = Directory.GetFiles(directory, "*.nc").Select(Path.GetFileName).ToHashSet(StringComparer.OrdinalIgnoreCase);
        string Label(JsonElement entry, string property, string fallback) => entry.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(value.GetString()) ? value.GetString()! : fallback;
        var names = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (root.TryGetProperty("multi_tool", out var namedMulti) && namedMulti.TryGetProperty("stages", out var namedStages))
            foreach (var stage in namedStages.EnumerateArray())
                names[stage.GetProperty("nc_file").GetString()!] = Label(stage, "tool_display_name", "Unbekanntes Werkzeug");
        var order = new List<string>();
        void AddStages(JsonElement group, bool front)
        {
            var entries = group.GetProperty("stages").EnumerateArray().ToArray();
            var pauses = group.TryGetProperty("checkpoints", out var array) && array.ValueKind == JsonValueKind.Array
                ? array.EnumerateArray().Select(x => x.GetString()!).ToArray()
                : group.TryGetProperty("checkpoint", out var single) ? new[] { single.GetString()! } : [];
            for (var i = 0; i < entries.Length; i++)
            {
                var entry = entries[i];
                var file = entry.GetProperty("nc_file").GetString()!;
                names[file] = Label(entry, "tool_display_name", entry.GetProperty("tool_id").GetString()!);
                order.Add(file);
                if (i < entries.Length - 1)
                {
                    if (i >= pauses.Length)
                    {
                        if (entries.Length != 2) throw new InvalidDataException("Missing manual tool-change checkpoint");
                        order.Add(front ? "manual_toolchange_checkpoint_REVIEW.nc" : "manual_bottom_toolchange_checkpoint_REVIEW.nc");
                    }
                    else order.Add(pauses[i]);
                }
            }
        }
        if (root.TryGetProperty("multi_tool", out var topMulti) && topMulti.ValueKind == JsonValueKind.Object)
            AddStages(topMulti, true);
        else order.Add("top_isolation_REVIEW.nc");
        order.AddRange(new[] { "board_outline_REVIEW.nc", "drill_0.4000mm.nc", "drill_0.7510mm.nc", "drill_1.1010mm.nc" });
        if (root.TryGetProperty("two_sided", out var bottomInfo) && bottomInfo.ValueKind == JsonValueKind.Object)
        {
            if (bottomInfo.TryGetProperty("pause_checkpoint", out var flipFile) && flipFile.ValueKind == JsonValueKind.String)
                order.Add(flipFile.GetString()!);
            if (bottomInfo.TryGetProperty("bottom_multi_tool", out var bottomMulti) && bottomMulti.ValueKind == JsonValueKind.Object)
                AddStages(bottomMulti, false);
            else order.Add("bottom_isolation_REVIEW.nc");
        }
        static bool IsPause(string name) => name.StartsWith("manual_", StringComparison.OrdinalIgnoreCase) || name.Contains("pause", StringComparison.OrdinalIgnoreCase) || name.Equals("flip.nc", StringComparison.OrdinalIgnoreCase);
        var jobs = order.Where(actual.Contains).Select(name => new NcJob(name, names.GetValueOrDefault(name) ??
            (name.StartsWith("drill_", StringComparison.OrdinalIgnoreCase) ? Label(root, "drill_tool_display_name", "Unbekannter Bohrer") : name.StartsWith("board_") ? Label(root, "outline_tool_display_name", "Unbekanntes Werkzeug") : name.StartsWith("bottom_") ? Label(root, "isolation_tool_display_name", "Unbekanntes Werkzeug") : IsPause(name) ? "Manueller Halt" : Label(root, "isolation_tool_display_name", "Unbekanntes Werkzeug")), 
            name.StartsWith("drill_") ? "drilling" : IsPause(name) ? "manual checkpoint" : name.StartsWith("board_") ? "outline" : "isolation",
            File.ReadAllText(Path.Combine(directory, name)), IsPause(name))).ToArray();
        if (jobs.Length != actual.Count) throw new InvalidDataException("Unordered NC program in manifest");
        var timeline = Parse(jobs);
        var markers = timeline.Markers.ToList();
        foreach (var pair in jobs.Zip(jobs.Skip(1)))
        {
            if (!pair.First.ManualCheckpoint || pair.Second.ManualCheckpoint || pair.Second.Operation != "isolation") continue;
            var start = timeline.Instructions.FirstOrDefault(i => i.FileName == pair.Second.FileName);
            if (start is not null && !markers.Any(m => m.Index == start.Index && m.Kind == "tool"))
                markers.Add(new NcMarker(start.Index, "tool", $"Werkzeugwechsel · {pair.Second.Tool} · Z-Null prüfen"));
        }
        // A flip is shown only when the manifest explicitly stages its checkpoint.
        if (root.TryGetProperty("two_sided", out var two) && two.ValueKind == JsonValueKind.Object &&
            two.TryGetProperty("pause_checkpoint", out var flip) && flip.ValueKind == JsonValueKind.String)
        {
            var checkpoint = flip.GetString();
            if (checkpoint is not null && actual.Contains(checkpoint))
            {
                var at = timeline.Instructions.FirstOrDefault(i => i.FileName.Equals(checkpoint, StringComparison.OrdinalIgnoreCase));
                if (at is not null) markers.Add(new NcMarker(at.Index, "flip", "Platine wenden · manueller Halt"));
                if (two.TryGetProperty("bottom_multi_tool", out var bottom) && bottom.ValueKind == JsonValueKind.Object)
                {
                    var first = bottom.GetProperty("stages")[0].GetProperty("nc_file").GetString()!;
                    var entry = timeline.Instructions.FirstOrDefault(i => i.FileName.Equals(first, StringComparison.OrdinalIgnoreCase));
                    if (entry is not null && !markers.Any(m => m.Index == entry.Index && m.Kind == "tool")) markers.Add(new NcMarker(entry.Index, "tool", "Werkzeug zurücksetzen · erste Unterseitenfräse · Z-Null prüfen"));
                }
            }
        }
        return new NcTimeline(timeline.instructions.ToList(), timeline.Estimates.ToList(), markers);
    }
    public static NcTimeline FromOfflineFiles(IReadOnlyDictionary<string, string> files, double toolDiameterMm)
    {
        if (files.Count == 0 || !double.IsFinite(toolDiameterMm) || toolDiameterMm <= 0 ||
            files.Keys.Any(side => side is not ("front" or "back")))
            throw new InvalidDataException("Invalid offline NC sides or tool diameter");
        var jobs = new[] { "front", "back" }.Where(files.ContainsKey).Select(side =>
            new NcJob(Path.GetFileName(files[side]), $"Fräser Ø {toolDiameterMm:G} mm", side,
                null, SourcePath: files[side])).ToArray();
        var timeline = Parse(jobs);
        var markers = timeline.Markers.ToList();
        if (jobs.Length == 2)
        {
            var back = timeline.Instructions.FirstOrDefault(i => i.FileName == jobs[1].FileName);
            if (back is not null) markers.Add(new NcMarker(back.Index, "flip", "Unterseite · separater Offline-Aufbau"));
        }
        return new NcTimeline(timeline.instructions.ToList(), timeline.Estimates.ToList(), markers);
    }
    public static NcTimeline Parse(IEnumerable<NcJob> jobs)
    {
        var all = new List<NcInstruction>(); var estimates = new List<NcEstimate>(); var markers = new List<NcMarker>();
        NcJob? previous = null;
        foreach (var job in jobs)
        {
            if (previous is not null && !job.ManualCheckpoint && !previous.ManualCheckpoint && previous.Tool != job.Tool)
                markers.Add(new NcMarker(all.Count, "tool", $"Werkzeugwechsel · {job.Tool}"));
            previous = job;
            var point = new NcPoint(); var known = new[] { false, false, false };
            bool metric = true, absolute = true, spindle = false, ended = false, stop = false;
            int? motion = null, currentEmbeddedTool = null; double? feed = null; double feedMinutes = 0, rapidDistance = 0, feedDistance = 0; string? pathKind = null;
            var lines = job.SourcePath is null
                ? (job.Content ?? throw new InvalidDataException($"{job.FileName}: missing NC source")).Split('\n')
                : File.ReadLines(job.SourcePath);
            int start = all.Count;
            var line = 0;
            foreach (var rawLine in lines)
            {
                line++;
                var source = rawLine.TrimEnd((char)13);
                var embeddedTool = Regex.Match(source,
                    @"^\s*\(TOOL\s+(\d+)\s+DIAMETER\s+([0-9]+(?:\.[0-9]+)?)\s+MM\s+-\s+MANUAL CHANGE REQUIRED\)\s*$",
                    RegexOptions.IgnoreCase);
                if (embeddedTool.Success)
                {
                    var tool = int.Parse(embeddedTool.Groups[1].Value, CultureInfo.InvariantCulture);
                    if (currentEmbeddedTool.HasValue && tool != currentEmbeddedTool.Value)
                        markers.Add(new NcMarker(all.Count, "tool",
                            $"Werkzeugwechsel · Fräser Ø {embeddedTool.Groups[2].Value} mm · Z-Null prüfen"));
                    currentEmbeddedTool = tool;
                }
                var pathMatch = Regex.Match(source, @"^\s*[;(]\s*PATH\s+(WALL|ISOLATION|INFILL)\s*\)?", RegexOptions.IgnoreCase);
                if (pathMatch.Success) pathKind = pathMatch.Groups[1].Value.ToLowerInvariant();
                var text = Regex.Replace(source, @"\([^()]*\)", "");
                text = text.Split(';')[0];
                if (string.IsNullOrWhiteSpace(text)) continue;
                if (ended) throw new InvalidDataException($"{job.FileName}:{line}: commands after M2");
                var matches = Regex.Matches(text, @"([A-Za-z])\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))");
                if (string.Concat(matches.Select(m => m.Value)).Replace(" ", "") != Regex.Replace(text, @"\s+", ""))
                    throw new InvalidDataException($"{job.FileName}:{line}: malformed NC word");
                var words = new Dictionary<char, double>(); var gs = new List<int>(); int? mCode = null;
                foreach (Match match in matches)
                {
                    char key = char.ToUpperInvariant(match.Groups[1].Value[0]);
                    double value = double.Parse(match.Groups[2].Value, CultureInfo.InvariantCulture);
                    if (!double.IsFinite(value)) throw new InvalidDataException("Nonfinite NC word");
                    if (key == 'G') { if (value != Math.Truncate(value)) throw new InvalidDataException("Unsupported fractional G code"); gs.Add((int)value); }
                    else if (key == 'M') { if (mCode.HasValue || value != Math.Truncate(value)) throw new InvalidDataException("Unsupported M code"); mCode = (int)value; }
                    else if (!"XYZFS".Contains(key) || !words.TryAdd(key, value)) throw new InvalidDataException($"{job.FileName}:{line}: unsupported/duplicate {key}");
                }
                if (gs.Count(g => g is >= 0 and <= 3) > 1 || gs.Count(g => g is 20 or 21) > 1 || gs.Count(g => g is 90 or 91) > 1)
                    throw new InvalidDataException("Conflicting modal codes");
                foreach (int g in gs)
                {
                    switch (g)
                    {
                        case 0: case 1: motion = g; break;
                        case 20: metric = false; break;
                        case 21: metric = true; break;
                        case 90: absolute = true; break;
                        case 91: absolute = false; break;
                        case 17: case 94: break;
                        default: throw new InvalidDataException($"{job.FileName}:{line}: unsupported G{g}");
                    }
                }
                if (words.TryGetValue('F', out var f)) { if (f <= 0) throw new InvalidDataException("Nonpositive feed"); feed = f * (metric ? 1 : 25.4); }
                if (words.ContainsKey('S') && (!mCode.HasValue || mCode != 3 || words['S'] <= 0)) throw new InvalidDataException("Unsupported spindle speed word");
                if (mCode.HasValue)
                {
                    switch (mCode.Value) { case 0: stop = true; break; case 2: ended = true; break; case 3: spindle = true; break; case 5: spindle = false; break; default: throw new InvalidDataException($"Unsupported M{mCode}"); }
                }
                var before = point; double distance = 0; double minutes = 0; string? kind = null; bool unknown = false;
                if (words.Keys.Any(c => c is 'X' or 'Y' or 'Z'))
                {
                    if (!motion.HasValue) throw new InvalidDataException("Axis move without motion mode");
                    var coords = new[] { point.X, point.Y, point.Z };
                    for (int axis = 0; axis < 3; axis++)
                    {
                        if (!words.TryGetValue("XYZ"[axis], out var v)) continue;
                        v *= metric ? 1 : 25.4;
                        coords[axis] = absolute ? v : coords[axis] + v;
                        known[axis] = true;
                    }
                    point = new NcPoint(coords[0], coords[1], coords[2]);
                    distance = Math.Sqrt(Math.Pow(point.X - before.X, 2) + Math.Pow(point.Y - before.Y, 2) + Math.Pow(point.Z - before.Z, 2));
                    kind = motion == 0 ? "rapid" : "feed";
                    if (motion == 0) { rapidDistance += distance; unknown = distance > 0; }
                    else { if (!feed.HasValue) throw new InvalidDataException("Feed move without F"); minutes = distance / feed.Value; feedMinutes += minutes; feedDistance += distance; }
                    // The initial position is not known from NC. Its first absolute move cannot be timed.
                    if (known.All(x => x) == false && absolute && all.Count == start) unknown = true;
                }
                if (mCode is 0 or 3 or 5) unknown = true;
                if (job.ManualCheckpoint) unknown = true;
                all.Add(new NcInstruction(all.Count, job.FileName, line, source, job.Tool, job.Operation,
                    before, point, kind, spindle, feed, distance, minutes, unknown, pathKind));
            }
            if (!ended) throw new InvalidDataException($"{job.FileName}: missing M2 end");
            estimates.Add(new NcEstimate(job.FileName, job.Tool, job.Operation, feedMinutes, rapidDistance, feedDistance,
                all.Skip(start).Any(i => i.UnknownDuration) || stop || job.ManualCheckpoint, all.Count - start));
        }
        return new NcTimeline(all, estimates, markers);
    }
}
