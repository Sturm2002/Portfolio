using System.Diagnostics;
using System.Text.Json;

namespace Studio.Core;

public sealed record PocketDiscoveredCandidate(string Side, double AreaMm2, string PolygonWkbHex, double[][] PolygonMm)
{
    public override string ToString() => $"{Side}: {AreaMm2:0.###} mm²";
}

public static class PocketDiscovery
{
    public static IReadOnlyList<PocketDiscoveredCandidate> Discover(string python, string camScript, string archive, double diameter, double minimum)
        => DiscoverAsync(python, camScript, archive, diameter, minimum).GetAwaiter().GetResult();

    public static async Task<IReadOnlyList<PocketDiscoveredCandidate>> DiscoverAsync(string python, string camScript,
        string archive, double diameter, double minimum, CancellationToken cancellationToken = default)
    {
        var output = Path.Combine(Path.GetTempPath(), "pocket-review-" + Guid.NewGuid().ToString("N") + ".json");
        try
        {
            var start = new ProcessStartInfo(python) { UseShellExecute = false, RedirectStandardError = true, RedirectStandardOutput = true, CreateNoWindow = true };
            foreach (var arg in new[] { Path.Combine(Path.GetDirectoryName(camScript)!, "pocket_candidates.py"), archive, output,
                "--tool-dia", diameter.ToString("G17", System.Globalization.CultureInfo.InvariantCulture),
                "--min-area-mm2", minimum.ToString("G17", System.Globalization.CultureInfo.InvariantCulture) }) start.ArgumentList.Add(arg);
            using var process = WindowsJobProcess.Start(start);
            var stdout = process.StandardOutput.ReadToEndAsync();
            var stderr = process.StandardError.ReadToEndAsync();
            try { await process.WaitForExitAsync(cancellationToken); }
            catch (OperationCanceledException) { process.Terminate(); throw; }
            if (process.ExitCode != 0) throw new InvalidDataException("Gerber discovery failed: " + await stderr);
            _ = await stdout;
            using var document = await JsonDocument.ParseAsync(File.OpenRead(output), cancellationToken: cancellationToken);
            return document.RootElement.GetProperty("candidates").EnumerateArray().Select(item =>
            {
                var side = item.GetProperty("side").GetString();
                var hex = item.GetProperty("polygon_wkb_hex").GetString();
                var area = item.GetProperty("area_mm2").GetDouble();
                if (side is not ("top" or "bottom") || hex is null || !double.IsFinite(area) || area < minimum)
                    throw new InvalidDataException("Invalid candidate");
                return new PocketDiscoveredCandidate(side, area, hex, DecodePolygon(hex));
            }).ToArray();
        }
        finally { File.Delete(output); }
    }

    public static double[][] DecodePolygon(string hex)
    {
        var data = Convert.FromHexString(hex);
        if (data.Length < 13 || data[0] != 1 || BitConverter.ToUInt32(data, 1) != 3)
            throw new InvalidDataException("Expected little-endian polygon WKB");
        var rings = BitConverter.ToUInt32(data, 5);
        var count = BitConverter.ToUInt32(data, 9);
        if (rings != 1 || count < 4 || count > 100000 || data.Length != 13L + count * 16L)
            throw new InvalidDataException("Unsupported candidate WKB rings or length");
        var points = Enumerable.Range(0, (int)count).Select(i => new[] {
            BitConverter.ToDouble(data, 13 + i * 16), BitConverter.ToDouble(data, 21 + i * 16) }).ToArray();
        if (points.Any(p => p.Any(v => !double.IsFinite(v))) || !points[0].SequenceEqual(points[^1]))
            throw new InvalidDataException("Candidate polygon is not finite and closed");
        return points;
    }

    public static void WriteSelected(string path, IEnumerable<PocketDiscoveredCandidate> candidates)
    {
        var selected = candidates.Select(c => new { side = c.Side, polygon_mm = c.PolygonMm }).ToArray();
        if (selected.Length == 0) throw new InvalidOperationException("Select at least one candidate");
        var temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try { File.WriteAllText(temporary, JsonSerializer.Serialize(new { targets = selected })); File.Move(temporary, path, true); }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }
}
