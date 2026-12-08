using Studio.Core;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;

namespace Studio.Ui;

public sealed class LayerCanvas : FrameworkElement
{
    private DrawingGroup? activeCandidateDrawing;
    private readonly Dictionary<string, DrawingGroup> draftDrawings = new();
    public string DraftNotice => geometry?.ActiveCandidate is { } candidate
        ? $"Feinkonturen auf Zugang prüfen · {candidate.CheckedCount} geprüft · {(candidate.State == "rejected" ? "verworfen" : "in Prüfung")} · ungeprüft, keine NC"
        : geometry?.DraftPaths?.Values.Any(paths => paths.Count > 0) == true
            ? geometry?.Stage == "alternative_preview_only" ? "Offline-NC – ungeprüft, nicht ausführen" : "Entwurf – ungeprüft, keine NC" : string.Empty;
    private void BuildDraftDrawings(PreviewGeometry value)
    {
        draftDrawings.Clear();
        foreach (var (stage, paths) in value.DraftPaths ?? new Dictionary<string, List<double[][]>>())
        {
            var stream = new StreamGeometry();
            using (var ctx = stream.Open())
                foreach (var path in paths.Where(path => path.Length >= 2))
                {
                    ctx.BeginFigure(new Point(path[0][0], -path[0][1]), false, false);
                    ctx.PolyLineTo(path.Skip(1).Select(p => new Point(p[0], -p[1])).ToArray(), true, false);
                }
            stream.Freeze();
            var tint = stage.EndsWith("rough", StringComparison.Ordinal) ? Color.FromArgb(175, 255, 181, 55) : Color.FromArgb(175, 145, 111, 255);
            var pen = new Pen(new SolidColorBrush(tint), .18) { DashStyle = new DashStyle(new double[] { 3, 2 }, 0) };
            pen.Freeze();
            var drawing = new DrawingGroup(); drawing.Children.Add(new GeometryDrawing(null, pen, stream)); drawing.Freeze();
            draftDrawings[stage] = drawing;
        }
        activeCandidateDrawing = null;
        if (value.ActiveCandidate is { } active)
        {
            var stream = new StreamGeometry();
            using (var ctx = stream.Open())
            {
                ctx.BeginFigure(new Point(active.Path[0][0], -active.Path[0][1]), false, false);
                ctx.PolyLineTo(active.Path.Skip(1).Select(p => new Point(p[0], -p[1])).ToArray(), true, false);
            }
            stream.Freeze();
            var pen = new Pen(new SolidColorBrush(Color.FromRgb(255, 72, 175)), .28)
                { DashStyle = new DashStyle(new double[] { 2, 1 }, 0) };
            pen.Freeze();
            activeCandidateDrawing = new DrawingGroup();
            activeCandidateDrawing.Children.Add(new GeometryDrawing(null, pen, stream));
            activeCandidateDrawing.Freeze();
        }
    }
    private PreviewGeometry? geometry;
    private FixtureCalibration? fixture;
    public FixtureCalibration? Fixture
    {
        get => fixture;
        set { value?.Validate(); fixture = value; Reset(); }
    }
    public string WorkspaceCaption => fixture is { } f
        ? $"Configured workspace {f.TravelX:g} × {f.TravelY:g} mm (not measured/G54)" : "Workspace not configured";
    public Point MachineToPixel(double x, double y) => fixture is null || geometry is null
        ? throw new InvalidOperationException("No calibrated fixture and board")
        : BoardToPixel(geometry.Bounds[0][0] + x - fixture.StockMachineX,
            geometry.Bounds[0][1] + y - fixture.StockMachineY);
    private PreviewGeometry? retainedSource;
    private readonly Dictionary<string, DrawingGroup> retained = new();
    private LayerAppearanceSettings appearanceSettings = new LayerAppearanceStore().Load();
    public LayerAppearanceSettings AppearanceSettings
    {
        get => appearanceSettings;
        set
        {
            if (ReferenceEquals(appearanceSettings, value)) return;
            appearanceSettings.Changed -= AppearanceChanged;
            appearanceSettings = value ?? throw new ArgumentNullException(nameof(value));
            appearanceSettings.Changed += AppearanceChanged;
            AppearanceChanged(this, EventArgs.Empty);
        }
    }
    private void AppearanceChanged(object? sender, EventArgs e)
    {
        if (geometry is not null) SetGeometry(geometry, jobKey, rebuildAppearance: true);
        else InvalidateVisual();
    }
    private DrawingGroup? exposureDrawing;
    private DrawingGroup? gradientCut;
    private double? guideDiameter;
    private double guideTolerance, guideClearance;
    public void SetGuideTool(double? diameter, double tolerance, double clearance)
    {
        guideDiameter = diameter is > 0 ? diameter : null;
        guideTolerance = Math.Max(0, tolerance);
        guideClearance = Math.Max(0, clearance);
        if (geometry is not null)
        {
            var source = geometry;
            SetGeometry(source with { ToolDiameterMm = guideDiameter, ToolDiameterToleranceMm = guideTolerance,
                CopperClearanceMm = guideClearance }, jobKey, rebuildAppearance: true);
            BuildTheoreticalGuide(source);
        }
        InvalidateVisual();
    }
    private void BuildTheoreticalGuide(PreviewGeometry value)
    {
        if (!value.Layers.TryGetValue("theoretical_isolation", out var paths) ||
            value.TheoreticalGapWidthMm is not { } gaps || gaps.Count != paths.Count) return;
        var group = new DrawingGroup();
        var required = guideDiameter is double d ? d + guideTolerance + 2 * guideClearance : (double?)null;
        for (var bin = 0; bin < 16; bin++)
        {
            var part = new StreamGeometry();
            using (var ctx = part.Open())
                for (var i = 0; i < paths.Count; i++)
                {
                    if (paths[i].Length < 2) continue;
                    for (var segment = 0; segment < gaps[i].Length; segment++)
                    {
                        var ratio = required is double width ? gaps[i][segment] / width : 0;
                        var bucket = required is null ? 0 : ratio >= 1 ? 15 : Math.Clamp((int)(ratio * 15), 0, 14);
                        if (bucket != bin) continue;
                        ctx.BeginFigure(new Point(paths[i][segment][0], -paths[i][segment][1]), false, false);
                        ctx.LineTo(new Point(paths[i][segment + 1][0], -paths[i][segment + 1][1]), true, false);
                    }
                }
            part.Freeze();
            var fraction = bin / 15.0;
            var tint = required is null ? Colors.Gray : bin == 15 ? Color.FromRgb(0, 250, 35) :
                Color.FromRgb(255, (byte)(35 + 130 * fraction), 35);
            var pen = new Pen(new SolidColorBrush(tint), .12); pen.Freeze();
            group.Children.Add(new GeometryDrawing(null, pen, part));
        }
        group.Freeze(); retained["theoretical_isolation"] = group;
    }
    public string SelectedSide { get; set; } = "front";
    public IReadOnlyList<string> SideOrder { get; set; } = new[] { "front", "back" };
    public IReadOnlyList<string> BackLayerOrder { get; set; } = new[] { "drill", "cut", "rapid", "silk", "uv", "outline", "copper" };
    public IReadOnlyDictionary<string, IReadOnlyDictionary<string, bool>>? SideVisibility { get; set; }
    public IReadOnlyDictionary<string, bool>? OmittedRegionVisibility { get; set; }
    public bool BackTheoreticalIsolation { get; set; }
    private bool Enabled(string side, string key) => SideVisibility is { } states && states.TryGetValue(side, out var rows)
        ? rows.GetValueOrDefault(key) : key switch {
            "copper" => Copper, "outline" => Outline, "uv" => Uv, "silk" => Silk,
            "rapid" => Rapid, "cut" => Cut, "drill" => Drill, _ => false };
    public IReadOnlyList<string> VisibleLayerNames => (SelectedSide == "both" ? SideOrder : SelectedSide == "none" ? Array.Empty<string>() : new[] { SelectedSide })
        .SelectMany(side => (side == "back" ? BackLayerOrder : LayerOrder)
            .Select(name => side == "back" ? "back_" + name : name)
            .Where(name => geometry?.Layers.ContainsKey(name) == true && Enabled(side, name.StartsWith("back_") ? name[5..] : name))).ToArray();
    public IReadOnlyList<string> LayerOrder { get; set; } = new[] { "drill", "cut", "rapid", "silk", "uv", "outline", "copper" };
    public IReadOnlyList<CutToolPath> CutTools { get; set; } = Array.Empty<CutToolPath>();
    public PreviewGeometry? CurrentGeometry => geometry;
    public IReadOnlyDictionary<string, IReadOnlyDictionary<string, bool>>? CutToolVisibility { get; set; }
    private readonly Dictionary<string, DrawingGroup> toolDrawings = new();
    public bool CutGradient { get; set; }
    public bool TheoreticalIsolation { get; set; }
    private double scale = 1, panX, panY;
    private string? jobKey;
    private bool viewportFitted;
    public (double Scale, double PanX, double PanY) Viewport => (scale, panX, panY);
    // Display-only board coordinates; source geometry, NC and UV remain in their original frame.
    public Point BoardToPixel(double x, double y) => new(
        panX + (x - (geometry?.Bounds[0][0] ?? 0)) * scale,
        panY - (y - (geometry?.Bounds[0][1] ?? 0)) * scale);
    private Point? drag;
    public bool Copper { get; set; } = true;
    public bool Outline { get; set; } = true;
    public bool Drill { get; set; } = true;
    public bool Uv { get; set; } = true;
    public bool Silk { get; set; } = true;
    public bool Milling { get; set; } = true;
    public bool Rapid { get; set; } = true;
    public bool Cut { get; set; } = true;
    public int RetainedPathCount { get; private set; }
    public void SetGeometry(PreviewGeometry value, string? archiveKey = null, bool rebuildAppearance = false)
    {
        var preserve = geometry is not null && archiveKey is not null &&
            string.Equals(jobKey, archiveKey, StringComparison.OrdinalIgnoreCase);
        jobKey = archiveKey;
        geometry = value;
        BuildDraftDrawings(value);
        guideDiameter = value.ToolDiameterMm;
        guideTolerance = value.ToolDiameterToleranceMm;
        guideClearance = value.CopperClearanceMm;
        if (ReferenceEquals(retainedSource, value) && !rebuildAppearance)
        {
            if (preserve) InvalidateVisual(); else Reset();
            return;
        }
        retainedSource = value;
        retained.Clear(); gradientCut = null; RetainedPathCount = 0;
        var exposure = new StreamGeometry { FillRule = FillRule.EvenOdd };
        using (var context = exposure.Open())
            foreach (var polygon in value.Exposed ?? new List<double[][][]>())
                foreach (var ring in polygon)
                    if (ring.Length >= 3)
                    {
                        context.BeginFigure(new Point(ring[0][0], -ring[0][1]), true, true);
                        context.PolyLineTo(ring.Skip(1).Select(p => new Point(p[0], -p[1])).ToArray(), true, false);
                    }
        exposure.Freeze();
        var exposureBrush = new SolidColorBrush(Color.FromArgb(100, 69, 174, 225)); exposureBrush.Freeze();
        exposureDrawing = new DrawingGroup();
        exposureDrawing.Children.Add(new GeometryDrawing(exposureBrush, null, exposure)); exposureDrawing.Freeze();
        foreach (var (name, paths) in value.Layers)
        {
            var group = new DrawingGroup();
            var baseName = name.StartsWith("back_", StringComparison.Ordinal) ? name[5..] : name;
            var color = baseName == "cleared_travel" ? Color.FromRgb(150, 174, 184) :
                AppearanceSettings.Get($"{(name.StartsWith("back_", StringComparison.Ordinal) ? "back" : "front")}:{baseName}").Color;
            var brush = new SolidColorBrush(color); brush.Freeze();
            var pen = new Pen(brush, name == "outline" ? .14 : .075);
            if (baseName == "cleared_travel") pen.DashStyle = new DashStyle(new double[] { 5, 5 }, 0);
            pen.Freeze();
            var stream = new StreamGeometry();
            using (var ctx = stream.Open())
                foreach (var path in paths)
                {
                    if (path.Length == 0) continue;
                    RetainedPathCount++;
                    var first = new Point(path[0][0], -path[0][1]);
                    if (path.Length == 1) {
                        if (name == "drill" && value.DrillHoles is { Count: > 0 }) continue;
                        var radius = name == "z" ? .08 : .05;
                        ctx.BeginFigure(new Point(first.X + radius, first.Y), false, false);
                        ctx.ArcTo(new Point(first.X - radius, first.Y), new Size(radius, radius), 0, false, SweepDirection.Clockwise, true, false);
                        ctx.ArcTo(new Point(first.X + radius, first.Y), new Size(radius, radius), 0, false, SweepDirection.Clockwise, true, false);
                    } else {
                        ctx.BeginFigure(first, false, false);
                        ctx.PolyLineTo(path.Skip(1).Select(p => new Point(p[0], -p[1])).ToArray(), true, false);
                    }
                }
            stream.Freeze();
            if (name == "theoretical_isolation" && paths.Count > 0 && value.TheoreticalGapWidthMm?.Count == paths.Count)
            {
                BuildTheoreticalGuide(value); continue;
            }
            if (name is "cut" or "back_cut" && value.ToolDiameterMm is double diameter)
            {
                // WPF pens are world-space millimetres; the same transform scales both path and width.
                // Clearance is a planning buffer, not removed material. Tolerance is an uncertain edge.
                var uncertain = diameter + value.ToolDiameterToleranceMm;
                if (uncertain > diameter)
                {
                    var uncertaintyPen = new Pen(new SolidColorBrush(Color.FromArgb(65, 255, 209, 102)), uncertain)
                        { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round, LineJoin = PenLineJoin.Round };
                    uncertaintyPen.Freeze();
                    group.Children.Add(new GeometryDrawing(null, uncertaintyPen, stream));
                }
                var sweepPen = new Pen(new SolidColorBrush(Color.FromArgb(115, 88, 230, 171)), diameter)
                    { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round, LineJoin = PenLineJoin.Round };
                sweepPen.Freeze();
                group.Children.Add(new GeometryDrawing(null, sweepPen, stream));
            }
            if (name == "drill" && value.DrillHoles is { Count: > 0 })
            {
                foreach (var hole in value.DrillHoles)
                {
                    var center = new Point(hole.Xy[0], -hole.Xy[1]);
                    var circle = new EllipseGeometry(center, hole.DiameterMm / 2, hole.DiameterMm / 2);
                    circle.Freeze();
                    group.Children.Add(new GeometryDrawing(new SolidColorBrush(Color.FromArgb(100, 255, 113, 145)), pen, circle));
                }
            }
            if (name == "cut" && value.CutClearanceMarginMm is { } margins && margins.Count == paths.Count)
            {
                var gradient = new DrawingGroup();
                var bins = new StreamGeometry[17];
                for (var bin = 0; bin < bins.Length; bin++)
                {
                    var geometry = new StreamGeometry();
                    using var ctx = geometry.Open();
                    for (var i = 0; i < paths.Count; i++)
                    {
                        var margin = margins[i];
                        // Signed surplus beyond cutter radius, tolerance and requested copper clearance.
                        // Gray means outline or unknown margin.
                        var bucket = ClearanceHeatmap.Bucket(margin, value.ToolDiameterMm, value.ToolDiameterToleranceMm, value.CopperClearanceMm);
                        if (bucket != bin || paths[i].Length < 2) continue;
                        ctx.BeginFigure(new Point(paths[i][0][0], -paths[i][0][1]), false, false);
                        ctx.PolyLineTo(paths[i].Skip(1).Select(p => new Point(p[0], -p[1])).ToArray(), true, false);
                    }
                    geometry.Freeze(); bins[bin] = geometry;
                    var fraction = bin / 15.0;
                    var heatColor = bin == 16 ? Colors.Gray : Color.FromRgb((byte)(255 * (1 - fraction)), (byte)(70 + 160 * fraction), (byte)(55 + 55 * fraction));
                    var colored = new Pen(new SolidColorBrush(heatColor), .075); colored.Freeze();
                    gradient.Children.Add(new GeometryDrawing(null, colored, geometry));
                }
                gradient.Freeze(); gradientCut = gradient;
            }
            if (name is "copper" or "back_copper")
            {
                // Closed Gerber contours supply the copper region; open paths remain vectors only.
                var regions = new StreamGeometry { FillRule = FillRule.Nonzero };
                using (var ctx = regions.Open())
                    foreach (var path in paths.Where(p => p.Length >= 4 &&
                        p[0][0] == p[^1][0] && p[0][1] == p[^1][1]))
                    {
                        ctx.BeginFigure(new Point(path[0][0], -path[0][1]), true, true);
                        ctx.PolyLineTo(path.Skip(1).Select(p => new Point(p[0], -p[1])).ToArray(), true, false);
                    }
                regions.Freeze();
                var fill = new DrawingGroup();
                var translucentCopper = new SolidColorBrush(Color.FromRgb(color.R, color.G, color.B));
                translucentCopper.Freeze();
                fill.Children.Add(new GeometryDrawing(translucentCopper, null, regions)); fill.Freeze();
                retained[name + "_fill"] = fill;
            }
            if (name is not ("copper" or "back_copper")) group.Children.Add(new GeometryDrawing(null, pen, stream));
            group.Freeze();
            retained[name] = group;
        }
        if (preserve || rebuildAppearance) InvalidateVisual(); else Reset();
    }
    public void Reset()
    {
        if (geometry is not null && ActualWidth > 0 && ActualHeight > 0)
        {
            viewportFitted = true;
            var b = geometry.Bounds;
            scale = Math.Min((ActualWidth - 40) / (b[1][0] - b[0][0]), (ActualHeight - 40) / (b[1][1] - b[0][1]));
            scale = Math.Max(.001, scale);
            panX = (ActualWidth - (b[1][0] - b[0][0]) * scale) / 2;
            panY = (ActualHeight + (b[1][1] - b[0][1]) * scale) / 2;
            if (fixture is { } f)
            {
                scale = Math.Max(.001, Math.Min((ActualWidth - 60) / f.TravelX, (ActualHeight - 60) / f.TravelY));
                var origin = MachineToPixel(0, 0);
                panX += 30 - origin.X;
                panY += ActualHeight - 30 - origin.Y;
            }
        }
        NotifyViewportChanged();
    }
    public event EventHandler? ViewportChanged;
    private void NotifyViewportChanged() { InvalidateVisual(); ViewportChanged?.Invoke(this, EventArgs.Empty); }
    public void Refresh() => InvalidateVisual();
    public static double EffectiveOpacity(int percent, string side, IReadOnlyList<string> order, bool bothVisible)
    {
        var baseAlpha = Math.Clamp(percent, 0, 100) / 100.0;
        if (!bothVisible || order.Count < 2 || baseAlpha == 0) return baseAlpha;
        return side == order[0] ? baseAlpha + .30 * (1 - baseAlpha) : baseAlpha * .65;
    }
    private DrawingGroup ToolDrawing(CutToolPath tool)
    {
        var key = $"{tool.Side}:{tool.Id}:{tool.DiameterMm}:{AppearanceSettings.Get($"{tool.Side}:cut").Color}";
        if (toolDrawings.TryGetValue(key, out var cached)) return cached;
        var stream = new StreamGeometry();
        using (var ctx = stream.Open())
            foreach (var path in tool.Paths.Where(path => path.Length > 0))
            {
                ctx.BeginFigure(new Point(path[0][0], -path[0][1]), false, false);
                if (path.Length > 1) ctx.PolyLineTo(path.Skip(1).Select(p => new Point(p[0], -p[1])).ToArray(), true, false);
            }
        stream.Freeze();
        var cutColor = AppearanceSettings.Get($"{tool.Side}:cut").Color;
        var color = CutToolColors.ForTool(tool, CutTools.Where(t => t.Side == tool.Side).ToArray(), cutColor);
        var pen = new Pen(new SolidColorBrush(Color.FromArgb(190, color.R, color.G, color.B)), tool.DiameterMm)
            { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round, LineJoin = PenLineJoin.Round };
        pen.Freeze();
        var drawing = new DrawingGroup(); drawing.Children.Add(new GeometryDrawing(null, pen, stream)); drawing.Freeze();
        return toolDrawings[key] = drawing;
    }
    private Brush Chrome(string key) => TryFindResource(key) as Brush ?? Brushes.LightGray;
    public void RefreshChrome() => InvalidateVisual();
    protected override void OnRender(DrawingContext dc)
    {
        dc.DrawRectangle(Chrome("PreviewBackgroundBrush"), null, new Rect(RenderSize));
        if (geometry is null) {
            Label(dc, "Keine Gerber-/NC-Vorschau verfügbar", 18, new Point(12, 12)); return;
        }
        dc.PushClip(new RectangleGeometry(new Rect(RenderSize)));
        DrawWorldGrid(dc);
        DrawFixture(dc);
        dc.PushTransform(new MatrixTransform(scale, 0, 0, scale,
            panX - geometry.Bounds[0][0] * scale, panY + geometry.Bounds[0][1] * scale));
        foreach (var side in SelectedSide == "both" ? SideOrder.Reverse() : SelectedSide == "none" ? Array.Empty<string>() : new[] { SelectedSide })
        {
        var travelName = side == "back" ? "back_cleared_travel" : "cleared_travel";
        if (Enabled(side, "rapid") && retained.TryGetValue(travelName, out var travelDrawing))
        {
            dc.PushOpacity(EffectiveOpacity(AppearanceSettings.Get($"{side}:rapid").OpacityPercent, side, SideOrder, SelectedSide == "both"));
            dc.DrawDrawing(travelDrawing);
            dc.Pop();
        }
        foreach (var name in (side == "back" ? BackLayerOrder : LayerOrder).Reverse().Select(key => side == "back" ? "back_" + key : key))
        {
            var baseName = name.StartsWith("back_", StringComparison.Ordinal) ? name[5..] : name;
            var appearance = AppearanceSettings.Get($"{side}:{baseName}");
            dc.PushOpacity(EffectiveOpacity(appearance.OpacityPercent, side, SideOrder, SelectedSide == "both"));
            if (baseName == "uv" && Enabled(side, "uv") && side == "front" && exposureDrawing is not null) dc.DrawDrawing(exposureDrawing);
            if (baseName == "copper" && Enabled(side, "copper") && retained.TryGetValue(name + "_fill", out var copperFill)) dc.DrawDrawing(copperFill);
            if (baseName == "cut" && Enabled(side, "cut") && CutTools.Any(t => t.Side == side))
            {
                foreach (var tool in CutTools.Where(t => t.Side == side))
                    if (CutToolVisibility?.GetValueOrDefault(side)?.GetValueOrDefault(tool.Id, true) != false)
                        dc.DrawDrawing(ToolDrawing(tool));
            }
            else if (retained.TryGetValue(name, out var drawing) && Enabled(side, baseName))
                dc.DrawDrawing(name == "cut" && CutGradient && gradientCut is not null ? gradientCut : drawing);
            if (name == "cut" && Enabled(side, "cut") && Milling && retained.TryGetValue("z", out var markers)) dc.DrawDrawing(markers);
            if (name == "cut" && (side == "front" ? TheoreticalIsolation : BackTheoreticalIsolation) &&
                retained.TryGetValue(side == "front" ? "theoretical_isolation" : "back_theoretical_isolation", out var theory)) dc.DrawDrawing(theory);
            dc.Pop();
        }
        }
        foreach (var draft in draftDrawings)
        {
            var side = draft.Key.StartsWith("back_", StringComparison.Ordinal) ? "back" : "front";
            if ((SelectedSide == side || SelectedSide == "both") && Enabled(side, "cut"))
                dc.DrawDrawing(draft.Value);
        }
        if (activeCandidateDrawing is not null && (SelectedSide == "front" || SelectedSide == "both"))
            dc.DrawDrawing(activeCandidateDrawing);
        foreach (var side in SelectedSide == "both" ? SideOrder : SelectedSide == "none" ? Array.Empty<string>() : new[] { SelectedSide })
            foreach (var region in geometry.OmittedRegions ?? Array.Empty<PreviewOmittedRegion>())
                if (region.Side == side && OmittedRegionVisibility?.GetValueOrDefault(side, true) != false)
                    dc.DrawEllipse(null, new Pen(Brushes.Red, Math.Max(.08, 2 / scale)),
                        new Point(region.XMm, -region.YMm), region.RadiusMm, region.RadiusMm);
        dc.Pop(); dc.Pop();
        DrawWorldRuler(dc);
        if (DraftNotice.Length > 0) Label(dc, DraftNotice, 14, new Point(32, 32));
        // The interactive LegendControl is the sole preview overlay.
    }
    private void DrawFixture(DrawingContext dc)
    {
        if (fixture is null || geometry is null) return;
        var f = fixture;
        var workspaceTop = MachineToPixel(0, f.TravelY);
        var workspaceBottom = MachineToPixel(f.TravelX, 0);
        var workspacePen = new Pen(Chrome("PreviewFrameBrush"), 2); workspacePen.Freeze();
        dc.DrawRectangle(null, workspacePen, new Rect(workspaceTop, workspaceBottom));
        Label(dc, "Configured XY (0,0) · not G54", 11, new Point(workspaceTop.X + 4, workspaceBottom.Y - 19));
        Label(dc, WorkspaceCaption, 11, new Point(workspaceTop.X + 4, workspaceTop.Y + 4));
        var stock = MachineToPixel(f.StockMachineX, f.StockMachineY + f.StockHeight);
        var stockEnd = MachineToPixel(f.StockMachineX + f.StockWidth, f.StockMachineY);
        var corner = MachineToPixel(f.BracketMachineX, f.BracketMachineY);
        var pen = new Pen(Brushes.Gold, 2); pen.Freeze();
        var boardPen = new Pen(Chrome("PreviewFrameBrush"), 1); boardPen.Freeze();
        dc.DrawRectangle(null, boardPen, new Rect(stock, stockEnd));
        dc.DrawLine(pen, corner, MachineToPixel(f.BracketMachineX + f.StockOffsetX + f.StockWidth, f.BracketMachineY));
        dc.DrawLine(pen, corner, MachineToPixel(f.BracketMachineX, f.BracketMachineY + f.StockOffsetY + f.StockHeight));
        Label(dc, "PCB (0,0)", 12, new Point(stock.X + 4, stockEnd.Y - 18));
        Label(dc, "L bracket (configured XY)", 11, new Point(corner.X + 4, corner.Y + 3));
        Label(dc, $"Configured travel {f.TravelX:g} × {f.TravelY:g} mm", 11, new Point(30, 28));
    }
    private void DrawWorldGrid(DrawingContext dc)
    {
        var step = WorldGrid.Step(scale);
        var pen = new Pen(Chrome("PreviewGridBrush"), 1);
        pen.Freeze();
        foreach (var tick in WorldGrid.Ticks(RenderSize.Width, scale, panX, step))
            dc.DrawLine(pen, new Point(tick.Pixel, 0), new Point(tick.Pixel, RenderSize.Height));
        foreach (var tick in WorldGrid.Ticks(RenderSize.Height, scale, panY, step, vertical: true))
            dc.DrawLine(pen, new Point(0, tick.Pixel), new Point(RenderSize.Width, tick.Pixel));
    }
    private void DrawWorldRuler(DrawingContext dc)
    {
        if (RenderSize.Width < 70 || RenderSize.Height < 60) return;
        const double band = 24;
        var width = RenderSize.Width;
        var height = RenderSize.Height;
        var background = Chrome("PreviewRulerBrush");
        var tickPen = new Pen(Chrome("PreviewTickBrush"), 1);
        tickPen.Freeze();
        dc.DrawRectangle(background, null, new Rect(0, height - band, width, band));
        dc.DrawRectangle(background, null, new Rect(0, 0, band, height));
        var step = WorldGrid.Step(scale);
        var dpi = VisualTreeHelper.GetDpi(this).PixelsPerDip;
        foreach (var tick in WorldGrid.Ticks(width, scale, panX, step))
        {
            if (tick.Pixel < band || tick.Pixel > width - 35) continue;
            dc.DrawLine(tickPen, new Point(tick.Pixel, height - band), new Point(tick.Pixel, height - band + 5));
            var text = new FormattedText($"{tick.World:g}", System.Globalization.CultureInfo.InvariantCulture,
                FlowDirection.LeftToRight, new Typeface("Segoe UI"), 10, Chrome("PreviewLabelBrush"), dpi);
            dc.DrawText(text, new Point(tick.Pixel + 2, height - 17));
        }
        foreach (var tick in WorldGrid.Ticks(height, scale, panY, step, vertical: true))
        {
            if (tick.Pixel < 4 || tick.Pixel > height - band - 12) continue;
            dc.DrawLine(tickPen, new Point(band - 5, tick.Pixel), new Point(band, tick.Pixel));
            var text = new FormattedText($"{tick.World:g}", System.Globalization.CultureInfo.InvariantCulture,
                FlowDirection.LeftToRight, new Typeface("Segoe UI"), 9, Chrome("PreviewLabelBrush"), dpi);
            dc.DrawText(text, new Point(2, tick.Pixel + 2));
        }
        dc.DrawText(new FormattedText("XY", System.Globalization.CultureInfo.InvariantCulture,
            FlowDirection.LeftToRight, new Typeface("Segoe UI"), 9, Chrome("PreviewLabelBrush"), dpi),
            new Point(3, height - 17));
    }
    private void Label(DrawingContext dc, string text, double size, Point at) => dc.DrawText(
        new FormattedText(text, System.Globalization.CultureInfo.CurrentUICulture, FlowDirection.LeftToRight,
            new Typeface("Segoe UI"), size, Chrome("PreviewLabelBrush"), VisualTreeHelper.GetDpi(this).PixelsPerDip), at);
    protected override void OnMouseWheel(MouseWheelEventArgs e)
    {
        if (geometry is null) return;
        var point = e.GetPosition(this); var old = scale;
        scale = Math.Clamp(scale * (e.Delta > 0 ? 1.2 : 1 / 1.2), .001, 100000);
        panX = point.X - (point.X - panX) * scale / old;
        panY = point.Y - (point.Y - panY) * scale / old;
        viewportFitted = false;
        NotifyViewportChanged(); e.Handled = true;
    }
    protected override void OnMouseLeftButtonDown(MouseButtonEventArgs e) { drag = e.GetPosition(this); CaptureMouse(); }
    protected override void OnMouseLeftButtonUp(MouseButtonEventArgs e) { drag = null; ReleaseMouseCapture(); }
    protected override void OnMouseMove(MouseEventArgs e)
    {
        if (drag is not Point previous) return;
        var point = e.GetPosition(this); panX += point.X - previous.X; panY += point.Y - previous.Y;
        drag = point; viewportFitted = false; NotifyViewportChanged();
    }
    protected override void OnRenderSizeChanged(SizeChangedInfo sizeInfo)
    {
        base.OnRenderSizeChanged(sizeInfo);
        if (geometry is null) return;
        if (viewportFitted || sizeInfo.PreviousSize.Width <= 0 || sizeInfo.PreviousSize.Height <= 0) Reset();
        else
        {
            panX += (RenderSize.Width - sizeInfo.PreviousSize.Width) / 2;
            panY += (RenderSize.Height - sizeInfo.PreviousSize.Height) / 2;
            NotifyViewportChanged();
        }
    }
}
