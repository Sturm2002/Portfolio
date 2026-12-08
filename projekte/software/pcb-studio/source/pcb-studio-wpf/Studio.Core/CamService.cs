using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;

namespace Studio.Core;

public sealed record CamRequest(int ProtocolVersion, string InputPath, string OutputDirectory, string PythonExecutable,
    string CamScript, string UvtoolsExecutable, double ToolDiameterMm = 0.2, double SafeZMm = 2,
    double CutZMm = -0.05, double DrillZMm = -1.8, double FeedMmMin = 100, double PlungeMmMin = 40,
    int SpindleRpm = 10000, double ExposureSeconds = 15, int UvPowerPercent = 50,
    double UvPadClearanceMm = 0, string? SelectedToolId = null,
    double ToolDiameterToleranceMm = 0, double CopperClearanceMm = 0,
    int OutlineTabCount = 0, double OutlineTabWidthMm = 2, bool MillPlungeable = false,
    IReadOnlyList<ToolEntry>? SelectedMills = null, FixtureCalibration? Fixture = null, string? JogFixtureFile = null,
    string? LargeAreaTargetsFile = null, double? OutlineFeedMmMin = null, double? DrillFeedMmMin = null,
    double MaskMarginMm = 2, bool UvFlipX = false, double DrillPeckDepthMm = 0,
    double? DrillRetractAboveSurfaceMm = null, double? FinishFeedMmMin = null,
    double SpindleSpinupS = 0, double FixtureObstacleAllowanceXyMm = 0,
    double? OutlinePassDepthMm = null, double RampAngleDeg = 0, double NcDiagnosticToleranceMm = .01,
    int IsolationPassesPerSide = 1, double IsolationRadialStepMm = .15, double IsolationFinishAllowanceMm = 0,
    int IsolationFinishRepeats = 0, bool PocketClear = false, double PocketOverlapPercent = 40,
    double PocketMaxDepthMm = .1, string? PocketFixtureFile = null,
    int FineOptimizerMaxContourPoints = 512, string PocketStrategy = "straight");
public sealed record CamArtifact(string Path, long SizeBytes, string Sha256);
public sealed record PwmaMetadata(string Path, int Layers, int[] Resolution, double ExposureSeconds, string Verification);
public sealed record CamResult(int ProtocolVersion, string ManifestPath, string Status, IReadOnlyList<CamArtifact> Outputs,
    PwmaMetadata? Pwma, string PreviewLimitation = "Raster mask preview only; NC paths are generated from Gerber geometry; no machine or printer verification.",
    int BlockedCopperGapCount = 0, string IsolationWarning = "", double? MinimumCopperIslandGapMm = null,
    IReadOnlyList<CamWarning>? Warnings = null);

public sealed class CamService
{
    public static async Task<NcDiagnosticReport> AuditNcAsync(CamRequest request, CancellationToken cancellationToken = default)
    {
        if (!double.IsFinite(request.NcDiagnosticToleranceMm) || request.NcDiagnosticToleranceMm < .001 || request.NcDiagnosticToleranceMm > .1)
            throw new ArgumentOutOfRangeException(nameof(request), "Diagnostic tolerance must be 0.001–0.1 mm");
        var script = Path.Combine(Path.GetDirectoryName(Path.GetFullPath(request.CamScript))!, "audit_real_board_nc.py");
        if (!File.Exists(script) || !File.Exists(Path.Combine(request.OutputDirectory, "manifest.json")))
            throw new FileNotFoundException("NC review requires completed CAM artifacts and independent audit script", script);
        var start = new ProcessStartInfo(request.PythonExecutable) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
        foreach (var arg in new[] { script, request.OutputDirectory, "--diagnostic-tolerance-mm", request.NcDiagnosticToleranceMm.ToString("G17", System.Globalization.CultureInfo.InvariantCulture), "--json" }) start.ArgumentList.Add(arg);
        start.ArgumentList.Add("--memory-limit-bytes"); start.ArgumentList.Add(WindowsJobProcess.CamMemoryLimitBytes.ToString(System.Globalization.CultureInfo.InvariantCulture));
        using var process = WindowsJobProcess.Start(start);
        var stdout = process.StandardOutput.ReadToEndAsync(cancellationToken);
        var stderr = process.StandardError.ReadToEndAsync(cancellationToken);
        await process.WaitForExitAsync(cancellationToken);
        if (process.ExitCode != 0) throw new InvalidDataException("Independent NC audit failed: " + await stderr);
        return JsonSerializer.Deserialize<NcDiagnosticReport>(await stdout, new JsonSerializerOptions { PropertyNameCaseInsensitive = true })
            ?? throw new InvalidDataException("NC audit report missing");
    }

    public async Task<CamResult> GenerateAsync(CamRequest request, CancellationToken cancellationToken = default, IProgress<CamProgress>? progress = null, IProgress<CamPreview>? previews = null)
    {
        if (!double.IsFinite(request.NcDiagnosticToleranceMm) || request.NcDiagnosticToleranceMm < .001 || request.NcDiagnosticToleranceMm > .1)
            throw new ArgumentOutOfRangeException(nameof(request), "Diagnostic tolerance must be 0.001–0.1 mm");
        if (!double.IsFinite(request.DrillPeckDepthMm) || request.DrillPeckDepthMm < 0 || request.DrillPeckDepthMm > 2 ||
            request.DrillPeckDepthMm > 0 && request.DrillPeckDepthMm < .001)
            throw new ArgumentOutOfRangeException(nameof(request), "Drill peck depth must be 0 or 0.001–2 mm");
        if (request.DrillRetractAboveSurfaceMm is double retract &&
            (!double.IsFinite(retract) || retract < .5 || retract > 10 || retract < request.SafeZMm || request.DrillPeckDepthMm == 0))
            throw new ArgumentOutOfRangeException(nameof(request), "Drill retract requires peck and height 0.5–10 mm at or above safe Z");
        if (request.FinishFeedMmMin is double finish &&
            (!double.IsFinite(finish) || finish < 1 || finish > 750 || request.SelectedMills?.Count != 2))
            throw new ArgumentOutOfRangeException(nameof(request), "Fine-stage feed requires two cutters and 1–750 mm/min");
        if (request.FineOptimizerMaxContourPoints is < 3 or > 1024 ||
            request.FineOptimizerMaxContourPoints != 512 && request.SelectedMills?.Count != 2)
            throw new ArgumentOutOfRangeException(nameof(request), "Fine contour point limit requires two cutters and 3–1024 vertices");
        if (!double.IsFinite(request.SpindleSpinupS) || request.SpindleSpinupS < 0 || request.SpindleSpinupS > 15)
            throw new ArgumentOutOfRangeException(nameof(request), "Spindle dwell must be 0–15 s");
        if (!double.IsFinite(request.FixtureObstacleAllowanceXyMm) || request.FixtureObstacleAllowanceXyMm < 0 || request.FixtureObstacleAllowanceXyMm > 5 ||
            (request.FixtureObstacleAllowanceXyMm > 0 && string.IsNullOrWhiteSpace(request.JogFixtureFile)))
            throw new ArgumentOutOfRangeException(nameof(request), "Fixture allowance requires measured fixture and 0–5 mm");
        if (request.IsolationPassesPerSide is < 1 or > 8 || request.IsolationFinishRepeats is < 0 or > 2 ||
            !double.IsFinite(request.IsolationRadialStepMm) || request.IsolationRadialStepMm < .01 || request.IsolationRadialStepMm > 2 ||
            !double.IsFinite(request.IsolationFinishAllowanceMm) || request.IsolationFinishAllowanceMm < 0 || request.IsolationFinishAllowanceMm > .3 ||
            ((request.IsolationPassesPerSide != 1 || request.IsolationFinishAllowanceMm != 0 || request.IsolationFinishRepeats != 0) && request.SelectedMills?.Count == 2))
            throw new ArgumentOutOfRangeException(nameof(request), "Isolation offsets require one cutter and bounded values");
        if (!double.IsFinite(request.PocketOverlapPercent) || request.PocketOverlapPercent < 10 || request.PocketOverlapPercent > 80 ||
            request.PocketStrategy is not ("straight" or "concentric") ||
            !double.IsFinite(request.PocketMaxDepthMm) || request.PocketMaxDepthMm < .01 || request.PocketMaxDepthMm > .5 ||
            request.PocketClear && (string.IsNullOrWhiteSpace(request.LargeAreaTargetsFile) || string.IsNullOrWhiteSpace(request.PocketFixtureFile)))
            throw new ArgumentOutOfRangeException(nameof(request), "Explicit pocket requires side-tagged target file and measured fixture");
        if (request.ProtocolVersion != 1) throw new ArgumentException("Unsupported CAM protocol version");
        request.Fixture?.Validate();
        var mills = request.SelectedMills;
        if (mills is not null)
        {
            if (mills.Count is < 1 or > 5 || mills.Any(x => x.Operation != "mill") ||
                mills.Select(x => x.Id).Distinct(StringComparer.OrdinalIgnoreCase).Count() != mills.Count)
                throw new ArgumentException("Select one to five distinct milling profiles");
            foreach (var mill in mills) mill.Validate();
            if (!mills[0].Plungeable)
                throw new InvalidOperationException("Rough mill must be plungeable; select a plungeable rough mill. Fine non-plungeable mills require verified exterior side entry for every contour.");
            if (mills.Zip(mills.Skip(1)).Any(pair => pair.First.DiameterMm <= pair.Second.DiameterMm))
                throw new ArgumentException("Staged isolation requires strictly descending mill diameters");
        }
        if (mills?.Count > 2)
            throw new NotSupportedException("CAM backend currently supports at most two mills; all selected profiles are retained. Generate only after five-stage CAM support is available.");
        var diameter = mills is null ? request.ToolDiameterMm : mills[0].DiameterMm;
        var plungeable = mills is null ? request.MillPlungeable : mills[0].Plungeable;
        if (!Directory.Exists(request.InputPath) && !File.Exists(request.InputPath)) throw new ArgumentException("Input missing");
        foreach (var file in new[] { request.PythonExecutable, request.CamScript, request.UvtoolsExecutable })
            if (!File.Exists(file)) throw new FileNotFoundException("Required executable or script missing", file);
        if (!double.IsFinite(diameter) || diameter <= 0 || diameter >= 5 ||
            !double.IsFinite(request.SafeZMm) || request.SafeZMm <= 0 || request.SafeZMm >= 30 ||
            !double.IsFinite(request.CutZMm) || request.CutZMm >= 0 ||
            !double.IsFinite(request.DrillZMm) || request.DrillZMm >= 0 ||
            !double.IsFinite(request.FeedMmMin) || request.FeedMmMin <= 0 || request.FeedMmMin > 750 ||
            !double.IsFinite(request.PlungeMmMin) || request.PlungeMmMin <= 0 || request.PlungeMmMin > 750 ||
            request.SpindleRpm < 550 || request.SpindleRpm > 12000 ||
            !double.IsFinite(request.ExposureSeconds) || request.ExposureSeconds <= 0 || request.ExposureSeconds > 120 ||
            request.UvPowerPercent < 0 || request.UvPowerPercent > 100 ||
            !double.IsFinite(request.UvPadClearanceMm) || request.UvPadClearanceMm < 0 || request.UvPadClearanceMm > 2 ||
            request.OutlineFeedMmMin is double outlineFeed && (!double.IsFinite(outlineFeed) || outlineFeed < 1 || outlineFeed > 750) ||
            request.DrillFeedMmMin is double drillFeed && (!double.IsFinite(drillFeed) || drillFeed < 1 || drillFeed > 500) ||
            request.OutlinePassDepthMm is double passDepth && (!double.IsFinite(passDepth) || passDepth < .02 || passDepth > 1) ||
            !double.IsFinite(request.RampAngleDeg) || request.RampAngleDeg != 0 ||
            !double.IsFinite(request.MaskMarginMm) || request.MaskMarginMm < 0 || request.MaskMarginMm > 15 ||
            !double.IsFinite(request.ToolDiameterToleranceMm) || request.ToolDiameterToleranceMm < 0 || request.ToolDiameterToleranceMm > .5 ||
            !double.IsFinite(request.CopperClearanceMm) || request.CopperClearanceMm < 0 || request.CopperClearanceMm > .5 ||
            diameter + request.ToolDiameterToleranceMm + 2 * request.CopperClearanceMm >= 5 ||
            request.OutlineTabCount < 0 || request.OutlineTabCount > 24 ||
            !double.IsFinite(request.OutlineTabWidthMm) || request.OutlineTabWidthMm < .1 || request.OutlineTabWidthMm > 20)
            throw new ArgumentOutOfRangeException(nameof(request), "CAM parameters outside conservative bounds");
        var output = Path.GetFullPath(request.OutputDirectory);
        if (Directory.Exists(output) && Directory.EnumerateFileSystemEntries(output).Any())
            throw new ArgumentException("Output directory must be empty to prevent stale artifact acceptance");
        Directory.CreateDirectory(output);
        var start = new ProcessStartInfo(request.PythonExecutable) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
        foreach (var arg in new[] { request.CamScript, request.InputPath, output, "--uvtools-cmd", request.UvtoolsExecutable,
            "--memory-limit-bytes", WindowsJobProcess.CamMemoryLimitBytes.ToString(System.Globalization.CultureInfo.InvariantCulture),
            "--tool-dia", F(diameter), "--safe-z", F(request.SafeZMm), "--cut-z", F(request.CutZMm),
            "--drill-z", F(request.DrillZMm), "--feed", F(request.FeedMmMin), "--plunge", F(request.PlungeMmMin),
            "--rpm", request.SpindleRpm.ToString(), "--exposure-s", F(request.ExposureSeconds), "--uv-power", request.UvPowerPercent.ToString(),
            "--uv-pad-clearance-mm", F(request.UvPadClearanceMm),
            "--tool-dia-tolerance-mm", F(request.ToolDiameterToleranceMm),
            "--copper-clearance-mm", F(request.CopperClearanceMm),
            "--outline-tab-count", request.OutlineTabCount.ToString(System.Globalization.CultureInfo.InvariantCulture),
            "--outline-tab-width-mm", F(request.OutlineTabWidthMm) }) start.ArgumentList.Add(arg);
        if (request.OutlineFeedMmMin is double outline) { start.ArgumentList.Add("--outline-feed"); start.ArgumentList.Add(F(outline)); }
        if (request.OutlinePassDepthMm is double depth) { start.ArgumentList.Add("--outline-pass-depth-mm"); start.ArgumentList.Add(F(depth)); }
        start.ArgumentList.Add("--ramp-angle-deg"); start.ArgumentList.Add(F(request.RampAngleDeg));
        if (request.DrillFeedMmMin is double drill) { start.ArgumentList.Add("--drill-feed"); start.ArgumentList.Add(F(drill)); }
        if (request.FinishFeedMmMin is double fineFeed) { start.ArgumentList.Add("--finish-feed"); start.ArgumentList.Add(F(fineFeed)); }
        if (request.FineOptimizerMaxContourPoints != 512) { start.ArgumentList.Add("--fine-optimizer-max-contour-points"); start.ArgumentList.Add(request.FineOptimizerMaxContourPoints.ToString(System.Globalization.CultureInfo.InvariantCulture)); }
        if (request.SpindleSpinupS > 0) { start.ArgumentList.Add("--spindle-spinup-s"); start.ArgumentList.Add(F(request.SpindleSpinupS)); }
        if (request.FixtureObstacleAllowanceXyMm > 0) { start.ArgumentList.Add("--fixture-obstacle-allowance-xy-mm"); start.ArgumentList.Add(F(request.FixtureObstacleAllowanceXyMm)); }
        if (request.DrillPeckDepthMm > 0) { start.ArgumentList.Add("--drill-peck-depth-mm"); start.ArgumentList.Add(F(request.DrillPeckDepthMm)); }
        if (request.DrillRetractAboveSurfaceMm is double retractHeight) { start.ArgumentList.Add("--drill-retract-above-surface-mm"); start.ArgumentList.Add(F(retractHeight)); }
        foreach (var arg in new[] { "--isolation-passes-per-side", request.IsolationPassesPerSide.ToString(System.Globalization.CultureInfo.InvariantCulture),
            "--isolation-radial-step-mm", F(request.IsolationRadialStepMm), "--isolation-finish-allowance-mm", F(request.IsolationFinishAllowanceMm),
            "--isolation-finish-repeats", request.IsolationFinishRepeats.ToString(System.Globalization.CultureInfo.InvariantCulture) }) start.ArgumentList.Add(arg);
        if (request.PocketClear)
        {
            if (!File.Exists(request.PocketFixtureFile)) throw new FileNotFoundException("Pocket fixture missing", request.PocketFixtureFile);
            start.ArgumentList.Add("--pocket-clear");
            start.ArgumentList.Add("--pocket-strategy"); start.ArgumentList.Add(request.PocketStrategy);
            start.ArgumentList.Add("--pocket-overlap-percent"); start.ArgumentList.Add(F(request.PocketOverlapPercent));
            start.ArgumentList.Add("--pocket-max-depth-mm"); start.ArgumentList.Add(F(request.PocketMaxDepthMm));
            start.ArgumentList.Add("--pocket-fixture"); start.ArgumentList.Add(Path.GetFullPath(request.PocketFixtureFile!));
        }
        if (request.MaskMarginMm != 2) { start.ArgumentList.Add("--mask-margin"); start.ArgumentList.Add(F(request.MaskMarginMm)); }
        if (request.UvFlipX) start.ArgumentList.Add("--flip-x");
        if (plungeable) start.ArgumentList.Add("--mill-plungeable");
        if (request.JogFixtureFile is { } fixtureFile)
        {
            if (!File.Exists(fixtureFile)) throw new FileNotFoundException("Measured jog fixture JSON missing", fixtureFile);
            start.ArgumentList.Add("--jog-fixture"); start.ArgumentList.Add(Path.GetFullPath(fixtureFile));
        }
        if (request.LargeAreaTargetsFile is { } targetsFile)
        {
            if (!File.Exists(targetsFile)) throw new FileNotFoundException("Large-area review JSON missing", targetsFile);
            start.ArgumentList.Add("--large-area-targets"); start.ArgumentList.Add(Path.GetFullPath(targetsFile));
        }
        if (mills?.Count == 2)
        {
            start.ArgumentList.Add("--fine-tool-dia"); start.ArgumentList.Add(F(mills[1].DiameterMm));
            if (mills[1].Plungeable) start.ArgumentList.Add("--fine-mill-plungeable");
        }
        using var process = WindowsJobProcess.Start(start);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromMinutes(8));
        var stdoutLines = new System.Text.StringBuilder();
        long lastPreviewSequence = 0;
        var stdout = Task.Run(async () =>
        {
            string? line;
            while ((line = await process.StandardOutput.ReadLineAsync()) is not null)
            {
                stdoutLines.AppendLine(line);
                if (CamProgress.TryParse(line, out var update) && update!.Phase != "complete") progress?.Report(update);
                if (previews is not null && CamPreview.TryParse(line, output, out var snapshot) && snapshot!.Sequence > lastPreviewSequence)
                {
                    lastPreviewSequence = snapshot.Sequence;
                    try { previews.Report(snapshot.Capture()); }
                    catch (IOException) { /* Superseded or transiently unavailable snapshot. */ }
                }
            }
        });
        var stderr = process.StandardError.ReadToEndAsync();
        try { await process.WaitForExitAsync(timeout.Token); await Task.WhenAll(stdout, stderr); }
        catch { process.Terminate(); await Task.WhenAll(stdout, stderr); throw; }
        if (process.ExitCode != 0)
        {
            var errorOutput = await stderr;
            var standardOutput = stdoutLines.ToString();
            if (process.WasMemoryLimitExceeded)
                throw new InvalidOperationException("CAM wurde beendet: Das feste 8-GiB-Speicherlimit für den gesamten Prozessbaum wurde erreicht.");
            throw new InvalidOperationException($"CAM failed ({process.ExitCode}):\n{errorOutput}\n{standardOutput}");
        }
        var manifestPath = Path.Combine(output, "manifest.json");
        using var manifest = JsonDocument.Parse(await File.ReadAllTextAsync(manifestPath, cancellationToken));
        var root = manifest.RootElement;
        var warnings = CamOmissionWarnings.Parse(root);
        if (mills?.Count == 2 && root.GetProperty("multi_tool").TryGetProperty("omitted_residuals", out var omitted) && omitted.ValueKind == JsonValueKind.Array && omitted.GetArrayLength() > 0)
            warnings = CamOmissionWarnings.FromRegions(omitted);
        if (root.GetProperty("outline_tab_count").GetInt32() != request.OutlineTabCount ||
            (request.OutlinePassDepthMm is double requestedDepth && root.GetProperty("outline_pass_depth_mm").GetDouble() != requestedDepth) ||
            root.GetProperty("ramp_angle_deg").GetDouble() != request.RampAngleDeg ||
            root.GetProperty("outline_tab_width_mm").GetDouble() != request.OutlineTabWidthMm ||
            root.GetProperty("outline_uncut_intervals_mm").GetArrayLength() != request.OutlineTabCount)
            throw new InvalidDataException("CAM outline tabs manifest mismatch");
        if (root.GetProperty("isolation_tool_dia_mm").GetDouble() != diameter ||
            root.GetProperty("isolation_tool_dia_tolerance_mm").GetDouble() != request.ToolDiameterToleranceMm ||
            root.GetProperty("isolation_copper_clearance_mm").GetDouble() != request.CopperClearanceMm ||
            Math.Abs(root.GetProperty("isolation_effective_dia_mm").GetDouble() -
                     (diameter + request.ToolDiameterToleranceMm + 2 * request.CopperClearanceMm)) > 1e-9)
            throw new InvalidDataException("CAM isolation compensation manifest mismatch");
        if (root.GetProperty("isolation_passes_per_side").GetInt32() != request.IsolationPassesPerSide ||
                    root.GetProperty("isolation_radial_step_mm").GetDouble() != request.IsolationRadialStepMm ||
                    root.GetProperty("isolation_finish_allowance_mm").GetDouble() != request.IsolationFinishAllowanceMm ||
                    root.GetProperty("isolation_finish_repeats").GetInt32() != request.IsolationFinishRepeats)
            throw new InvalidDataException("Isolation controls manifest mismatch");
        if (request.PocketClear && !root.TryGetProperty("explicit_pocket", out _))
            throw new InvalidDataException("Pocket audit manifest missing");
        var staged = root.GetProperty("multi_tool");
        // Bind stage metadata to the selected inventory identities, never to diameter.
        if (mills is not null)
        {
            using var mutable = JsonDocument.Parse(await File.ReadAllTextAsync(manifestPath, cancellationToken));
            var node = System.Text.Json.Nodes.JsonNode.Parse(mutable.RootElement.GetRawText())!;
            var stages = node["multi_tool"]?["stages"]?.AsArray();
            if (stages is not null)
                for (var i = 0; i < stages.Count; i++)
                {
                    var stage = stages[i]!;
                    var role = stage["tool_id"]?.GetValue<string>();
                    if (role != (i == 0 ? "rough" : "fine") || i >= mills.Count)
                        throw new InvalidDataException("Unexpected staged tool identity");
                    stage["tool_display_name"] = mills[i].Id;
                    stage["inventory_tool_id"] = mills[i].Id;
                }
            else
            {
                node["isolation_tool_display_name"] = mills[0].Id;
                node["isolation_inventory_tool_id"] = mills[0].Id;
            }
            await File.WriteAllTextAsync(manifestPath, node.ToJsonString(new JsonSerializerOptions { WriteIndented = true }), cancellationToken);
        }
        if (mills?.Count == 2)
        {
            if (staged.ValueKind != JsonValueKind.Object || staged.GetProperty("automatic_resume").GetBoolean() ||
                staged.GetProperty("stages").GetArrayLength() != 2 ||
                staged.GetProperty("stages")[0].GetProperty("tool_diameter_mm").GetDouble() != diameter ||
                staged.GetProperty("stages")[1].GetProperty("tool_diameter_mm").GetDouble() != mills[1].DiameterMm ||
                staged.GetProperty("stages")[0].GetProperty("plungeable").GetBoolean() != mills[0].Plungeable ||
                staged.GetProperty("stages")[1].GetProperty("plungeable").GetBoolean() != mills[1].Plungeable ||
                staged.GetProperty("tool_offset_probe_verified").GetBoolean())
                throw new InvalidDataException("Staged isolation manifest mismatch");
            foreach (var name in new[] { "top_isolation_rough_REVIEW.nc", "top_isolation_fine_REVIEW.nc", "manual_toolchange_checkpoint_REVIEW.nc" })
                if (!File.Exists(Path.Combine(output, name)) || new FileInfo(Path.Combine(output, name)).Length == 0)
                    throw new InvalidDataException($"Missing staged artifact: {name}");
        }
        else if (staged.ValueKind != JsonValueKind.Null) throw new InvalidDataException("Unexpected staged isolation");
        var blockedGapCount = root.GetProperty("blocked_copper_gap_count").GetInt32();
        if (blockedGapCount < 0 || root.GetProperty("blocked_copper_gaps").GetArrayLength() != blockedGapCount)
            throw new InvalidDataException("CAM blocked-gap report invalid");
        var gapElement = root.GetProperty("minimum_copper_island_gap_mm");
        double? minimumGap = gapElement.ValueKind == JsonValueKind.Null ? null : gapElement.GetDouble();
        if (minimumGap is double measured && (!double.IsFinite(measured) || measured <= 0 ||
            root.GetProperty("blocked_copper_gaps").EnumerateArray().Any(x => x.GetProperty("minimum_gap_mm").GetDouble() < measured - 1e-8)))
            throw new InvalidDataException("CAM minimum copper gap invalid");
        var isolationWarning = root.GetProperty("isolation_warning").GetString()!;
        if (string.IsNullOrWhiteSpace(isolationWarning)) throw new InvalidDataException("CAM gap warning missing");
        var twoSided = root.GetProperty("two_sided");
        var hasBottom = root.GetProperty("files").GetProperty("bottom_copper").ValueKind == JsonValueKind.String;
        if (twoSided.GetProperty("automatic_resume").GetBoolean() ||
            twoSided.GetProperty("flip_axis").GetString() != "X" ||
            string.IsNullOrWhiteSpace(twoSided.GetProperty("registration").GetString()) ||
            (hasBottom && (twoSided.GetProperty("bottom_isolation_contours").GetInt32() <= 0 ||
                           !(mills?.Count == 2
                               ? new[] { "bottom_isolation_rough_REVIEW.nc", "bottom_isolation_fine_REVIEW.nc", "manual_bottom_toolchange_checkpoint_REVIEW.nc" }
                               : new[] { "bottom_isolation_REVIEW.nc" }).All(name =>
                                   File.Exists(Path.Combine(output, name)) && new FileInfo(Path.Combine(output, name)).Length > 0))))
            throw new InvalidDataException("Bottom-side manual registration artifact invalid");
        var pwma = root.GetProperty("mask").GetProperty("pwma");
        var pwmaPath = Path.GetFullPath(pwma.GetProperty("path").GetString()!);
        if (!pwmaPath.Equals(Path.Combine(output, "mask_top_mono4k.pwma"), StringComparison.OrdinalIgnoreCase) ||
            pwma.GetProperty("layers").GetInt32() != 1 ||
            pwma.GetProperty("resolution").EnumerateArray().Select(x => x.GetInt32()).SequenceEqual(new[] { 3840, 2400 }) == false ||
            !pwma.GetProperty("verification").GetString()!.Contains("reopened", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("PWMA reopen metadata invalid");
        var required = mills?.Count == 2
            ? new[] { "manifest.json", "mask_settings.json", "mask_top_mono4k_PREVIEW.png", "mask_top_mono4k.pwma", "top_isolation_rough_REVIEW.nc", "top_isolation_fine_REVIEW.nc", "manual_toolchange_checkpoint_REVIEW.nc" }
            : new[] { "manifest.json", "mask_settings.json", "mask_top_mono4k_PREVIEW.png", "mask_top_mono4k.pwma", "top_isolation_REVIEW.nc" };
        foreach (var name in required)
            if (!File.Exists(Path.Combine(output, name)) || new FileInfo(Path.Combine(output, name)).Length == 0)
                throw new InvalidDataException($"Missing or empty CAM artifact: {name}");
        var artifacts = Directory.EnumerateFiles(output, "*", SearchOption.TopDirectoryOnly)
            .Where(x => required.Contains(Path.GetFileName(x)) || x.EndsWith(".nc", StringComparison.OrdinalIgnoreCase))
            .Select(x => new CamArtifact(x, new FileInfo(x).Length, Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(x))).ToLowerInvariant())).ToArray();
        progress?.Report(new CamProgress("complete", 1, 1, 100));
        return new CamResult(1, manifestPath, root.GetProperty("status").GetString()!, artifacts,
            new PwmaMetadata(pwmaPath, 1, new[] { 3840, 2400 }, pwma.GetProperty("exposure_seconds").GetDouble(), pwma.GetProperty("verification").GetString()!),
            BlockedCopperGapCount: blockedGapCount, IsolationWarning: isolationWarning, MinimumCopperIslandGapMm: minimumGap,
            Warnings: warnings);
    }
    private static string F(double value) => value.ToString("G17", System.Globalization.CultureInfo.InvariantCulture);
}

public sealed record NcDiagnosticHit(string Tool_Id, int Line, double Margin_Mm);
public sealed record NcDiagnosticReport(double Diagnostic_Tolerance_Mm, int Near_Copper_Count, int Omission_Count);
