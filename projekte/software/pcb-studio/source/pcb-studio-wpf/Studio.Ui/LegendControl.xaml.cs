using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using System.Windows.Input;

namespace Studio.Ui;

public sealed record CutToolPath(string Id, string Name, double DiameterMm, string Side, List<double[][]> Paths);

public partial class LegendControl : UserControl
{
    public bool UvVisible { get => UvToggle.IsChecked == true; set => UvToggle.IsChecked = value; }
    public StackPanel TimeRows => NcEstimateRows;
    public void ShowTimeEstimates(bool visible) => EstimateColumn.Visibility = visible ? Visibility.Visible : Visibility.Collapsed;
    private List<CutToolPath> cutTools = new();
    private readonly Dictionary<string, Dictionary<string, ToggleButton>> cutToolRows = new();
    public IReadOnlyList<CutToolPath> VisibleCutTools(string side) => cutTools.Where(tool => tool.Side == side &&
        (!cutToolRows.TryGetValue(side, out var rows) || !rows.TryGetValue(tool.Id, out var toggle) || toggle.IsChecked == true)).ToArray();
    public void SetCutTools(IEnumerable<CutToolPath> tools)
    {
        cutTools = tools.ToList();
        foreach (var side in new[] { "front", "back" })
        {
            var existing = cutToolRows.GetValueOrDefault(side);
            var states = existing?.ToDictionary(x => x.Key, x => x.Value.IsChecked == true) ?? new Dictionary<string, bool>();
            var rows = Rows(side);
            if (existing is not null)
                foreach (var toggle in existing.Values) rows.Children.Remove(toggle);
            var replacements = new Dictionary<string, ToggleButton>();
            var sideTools = cutTools.Where(x => x.Side == side).ToArray();
            if (sideTools.Length >= 2)
            {
                var parent = rows.Children.OfType<FrameworkElement>().First(x => (string?)x.Tag == "cut");
                var index = rows.Children.IndexOf(parent) + 1;
                foreach (var tool in sideTools)
                {
                    var content = new StackPanel { Orientation = Orientation.Horizontal };
                    var color = CutToolColors.ForTool(tool, sideTools, AppearanceSettings.Get($"{side}:cut").Color);
                    content.Children.Add(new Border { Width = 9, Height = 9, Background = new SolidColorBrush(color), Margin = new Thickness(0, 0, 6, 0) });
                    content.Children.Add(new TextBlock { Text = tool.Name, Foreground = new SolidColorBrush(color) });
                    var toggle = new ToggleButton { Tag = "cut-tool:" + tool.Id, Content = content,
                        IsChecked = states.GetValueOrDefault(tool.Id, true), Margin = new Thickness(25, 0, 0, 0),
                        Style = (Style)FindResource("LayerRow") };
                    toggle.Checked += (_, _) => { if (IsLoaded) LayersChanged?.Invoke(this, EventArgs.Empty); };
                    toggle.Unchecked += (_, _) => { if (IsLoaded) LayersChanged?.Invoke(this, EventArgs.Empty); };
                    rows.Children.Insert(index++, toggle);
                    replacements[tool.Id] = toggle;
                }
            }
            cutToolRows[side] = replacements;
        }
        LayersChanged?.Invoke(this, EventArgs.Empty);
    }
    public event EventHandler? LayersChanged;
    public LayerAppearanceDialog? ActiveAppearanceEditor { get; private set; }
    public void CloseAppearanceEditor() { AppearanceHost.Children.Clear(); AppearanceHost.Visibility = Visibility.Collapsed; AppearanceScrim.Visibility = Visibility.Collapsed; ActiveAppearanceEditor = null; }
    private void AppearanceScrim_Click(object sender, MouseButtonEventArgs e) { CloseAppearanceEditor(); e.Handled = true; }
    private void OpenAppearanceEditor(string id) {
        CloseAppearanceEditor();
        var editor = new LayerAppearanceDialog(AppearanceSettings, id, AppearanceStore);
        editor.CloseRequested += (_, _) => CloseAppearanceEditor();
        ActiveAppearanceEditor = editor; AppearanceHost.Children.Add(editor);
        AppearanceScrim.Visibility = Visibility.Visible; AppearanceHost.Visibility = Visibility.Visible;
        editor.Focus();
    }
    public string SelectedSide { get; private set; } = "front";
    private static readonly LayerAppearanceStore DefaultAppearanceStore = new();
    private static readonly LayerAppearanceSettings DefaultAppearanceSettings = DefaultAppearanceStore.Load();
    private LayerAppearanceSettings appearanceSettings = DefaultAppearanceSettings;
    public LayerAppearanceStore AppearanceStore { get; set; } = DefaultAppearanceStore;
    public LayerAppearanceSettings AppearanceSettings
    {
        get => appearanceSettings;
        set
        {
            appearanceSettings.Changed -= AppearanceChanged;
            appearanceSettings = value ?? throw new ArgumentNullException(nameof(value));
            appearanceSettings.Changed += AppearanceChanged;
            RefreshAppearance();
        }
    }
    private void AppearanceChanged(object? sender, EventArgs e) => RefreshAppearance();
    private void RefreshAppearance()
    {
        if (LayerRows is null) return;
        foreach (var toggle in sideToggles.Values.SelectMany(x => x.Values)) UpdateRowColor(toggle);
        foreach (var side in new[] { "front", "back" })
            foreach (var tool in cutTools.Where(t => t.Side == side))
                if (cutToolRows.GetValueOrDefault(side)?.GetValueOrDefault(tool.Id) is { Content: StackPanel content })
                {
                    var color = CutToolColors.ForTool(tool, cutTools.Where(t => t.Side == side).ToArray(), AppearanceSettings.Get($"{side}:cut").Color);
                    ((Border)content.Children[0]).Background = new SolidColorBrush(color);
                    ((TextBlock)content.Children[1]).Foreground = new SolidColorBrush(color);
                }
        LayersChanged?.Invoke(this, EventArgs.Empty);
    }
    private readonly Dictionary<string, Dictionary<string, bool>> sideVisibility = new();
    private readonly Dictionary<string, ToggleButton> sideHeaders = new();
    public IReadOnlyList<string> SideOrder => SideGroups.Children.OfType<FrameworkElement>().Select(x => (string)x.Tag).ToArray();
    public bool IsSideVisible(string side) => sideHeaders[side].IsChecked == true;
    public void SetSideVisible(string side, bool visible) { sideHeaders[side].IsChecked = visible; UpdateSelection(); LayersChanged?.Invoke(this, EventArgs.Empty); }
    public void MoveSide(string side, int destination)
    {
        if (!sideHeaders.ContainsKey(side)) throw new ArgumentException("Unknown board side", nameof(side));
        if (destination < 0 || destination >= SideGroups.Children.Count) throw new ArgumentOutOfRangeException(nameof(destination));
        var host = SideGroups.Children.OfType<FrameworkElement>().First(x => (string)x.Tag == side);
        SideGroups.Children.Remove(host); SideGroups.Children.Insert(destination, host);
        RefreshAppearance();
    }
    private readonly Dictionary<string, StackPanel> groups = new();
    private readonly Dictionary<string, Dictionary<string, ToggleButton>> sideToggles = new();
    private readonly Dictionary<string, ToggleButton> omittedRows = new();
    private readonly Dictionary<string, int> cutModes = new() { ["front"] = 0, ["back"] = 0 };
    private StackPanel Rows(string side) => groups[side];
    public IReadOnlyList<string> BackLayerOrder => Order("back");
    private IReadOnlyList<string> Order(string side) => Rows(side).Children.OfType<FrameworkElement>()
        .Where(x => x.Tag is string key && Keys.Contains(key)).Select(x => (string)x.Tag).ToArray();
    public void MoveLayer(string side, string key, int destination)
    {
        if (!groups.ContainsKey(side)) throw new ArgumentException("Unknown board side", nameof(side));
        var rows = Rows(side);
        var row = rows.Children.OfType<FrameworkElement>().FirstOrDefault(x => (string?)x.Tag == key)
            ?? throw new ArgumentException("Unknown layer", nameof(key));
        if (destination < 0 || destination >= Keys.Length) throw new ArgumentOutOfRangeException(nameof(destination));
        var block = key == "uv" ? rows.Children.Cast<UIElement>().Skip(rows.Children.IndexOf(row)).Take(3).ToArray() :
            key == "cut" ? rows.Children.Cast<UIElement>().Skip(rows.Children.IndexOf(row)).Take(1 + (cutToolRows.GetValueOrDefault(side)?.Count ?? 0)).ToArray() : new UIElement[] { row };
        foreach (var item in block) rows.Children.Remove(item);
        var anchor = rows.Children.OfType<FrameworkElement>().Where(x => x.Tag is string key && Keys.Contains(key)).ElementAtOrDefault(destination);
        var index = anchor is null ? rows.Children.Count : rows.Children.IndexOf(anchor);
        foreach (var item in block) rows.Children.Insert(index++, item);
        RefreshAppearance();
    }
    private void UpdateSelection()
    {
        foreach (var (side, group) in groups) group.Opacity = IsSideVisible(side) ? 1 : .48;
    }
    public void SelectSide(string side)
    {
        if (side is not ("front" or "back" or "both")) throw new ArgumentException("Unknown board side", nameof(side));
        SetSideVisible("front", side != "back");
        SetSideVisible("back", side != "front");
        SelectedSide = side;
    }
    private static readonly string[] Keys = { "drill", "cut", "rapid", "silk", "uv", "outline", "copper" };
    // Top row is painted last (frontmost); bottom row is painted first.
    public IReadOnlyList<string> LayerOrder => LayerRows.Children.OfType<FrameworkElement>()
        .Where(x => x.Tag is string key && Keys.Contains(key)).Select(x => (string)x.Tag).ToArray();
    public void MoveLayer(string key, int destination)
    {
        var row = LayerRows.Children.OfType<FrameworkElement>().FirstOrDefault(x => (string?)x.Tag == key)
            ?? throw new ArgumentException("Unknown layer", nameof(key));
        if (destination < 0 || destination >= Keys.Length) throw new ArgumentOutOfRangeException(nameof(destination));
        var block = key == "uv" ? LayerRows.Children.Cast<UIElement>().Skip(LayerRows.Children.IndexOf(row)).Take(3).ToArray() :
            key == "cut" ? LayerRows.Children.Cast<UIElement>().Skip(LayerRows.Children.IndexOf(row)).Take(1 + (cutToolRows.GetValueOrDefault("front")?.Count ?? 0)).ToArray() : new UIElement[] { row };
        try
        {
            foreach (var item in block) LayerRows.Children.Remove(item);
            var anchor = LayerRows.Children.OfType<FrameworkElement>().Where(x => x.Tag is string key && Keys.Contains(key)).ElementAtOrDefault(destination);
            var index = anchor is null ? LayerRows.Children.Count : LayerRows.Children.IndexOf(anchor);
            foreach (var item in block) LayerRows.Children.Insert(index++, item);
            LayersChanged?.Invoke(this, EventArgs.Empty);
        }
        catch (Exception ex)
        {
            DiagnosticLog.Error("legend.move.failure", ex, $"source={key} destination={destination}");
            throw;
        }
    }
    private Point? dragStart;
    private string? dragKey;
    private FrameworkElement? dragged;
    private string? draggedSide;
    private bool dragging;
    private readonly Dictionary<FrameworkElement, Border> cues = new();
    private void StartDrag(object sender, MouseButtonEventArgs e)
    {
        if (dragStart is not null || dragging) return;
        dragged = (FrameworkElement)sender;
        dragKey = (string)dragged.Tag;
        draggedSide = Rows("back").Children.Contains(dragged.Parent as UIElement) ? "back" : "front";
        dragStart = e.GetPosition(this);
    }
    private void DragMotion(object sender, MouseEventArgs e)
    {
        if (dragStart is null || dragged is null || e.LeftButton != MouseButtonState.Pressed) return;
        var point = e.GetPosition(this);
        var delta = point.Y - dragStart.Value.Y;
        if (!dragging && Math.Abs(delta) < SystemParameters.MinimumVerticalDragDistance) return;
        dragging = true;
        var cue = (FrameworkElement)dragged.Parent;
        cue.RenderTransform = new TranslateTransform(0, delta);
        cue.SetValue(Panel.ZIndexProperty, 10);
        ClearCues();
        var target = Rows(draggedSide!).Children.OfType<Border>().FirstOrDefault(x => x != cue &&
            point.Y >= x.TranslatePoint(new Point(), this).Y && point.Y <= x.TranslatePoint(new Point(), this).Y + x.ActualHeight);
        if (target is not null) target.BorderThickness = point.Y < target.TranslatePoint(new Point(), this).Y + target.ActualHeight / 2
            ? new Thickness(0, 2, 0, 0) : new Thickness(0, 0, 0, 2);
    }
    private void EndDrag()
    {
        if (dragged is not null && dragging && draggedSide is not null && dragKey is not null)
        {
            var cue = (FrameworkElement)dragged.Parent;
            var point = Mouse.GetPosition(this);
            var target = Rows(draggedSide).Children.OfType<Border>().FirstOrDefault(x => x != cue &&
                point.Y >= x.TranslatePoint(new Point(), this).Y && point.Y <= x.TranslatePoint(new Point(), this).Y + x.ActualHeight);
            cue.RenderTransform = Transform.Identity; cue.ClearValue(Panel.ZIndexProperty);
            if (target is not null)
            {
                var order = Order(draggedSide);
                var source = Array.IndexOf(order.ToArray(), dragKey);
                var targetIndex = Array.IndexOf(order.ToArray(), (string)target.Tag);
                var before = point.Y < target.TranslatePoint(new Point(), this).Y + target.ActualHeight / 2;
                var insertion = targetIndex + (before ? 0 : 1);
                var destination = insertion > source ? insertion - 1 : insertion;
                if (destination != source)
                {
                    DiagnosticLog.Info("legend.drop", $"side={draggedSide} source={dragKey} target={target.Tag} destination={destination}");
                    MoveLayer(draggedSide, dragKey, destination);
                }
            }
        }
        CancelDrag();
    }
    private void CancelDrag()
    {
        if (dragged?.Parent is FrameworkElement cue) { cue.RenderTransform = Transform.Identity; cue.ClearValue(Panel.ZIndexProperty); }
        dragStart = null; dragKey = null; dragged = null; draggedSide = null; dragging = false; ClearCues();
    }
    private void ClearCues() { foreach (var cue in cues.Values) cue.BorderThickness = new Thickness(0); }

    // 0 = real NC, 1 = independent theoretical geometry, 2 = hidden.
    public int CutMode { get; private set; }
    private bool updatingCut;
    private void UpdateCutPresentation()
    {
        updatingCut = true;
        CutToggle.IsChecked = CutMode != 2;
        updatingCut = false;
        var row = (StackPanel)CutToggle.Content;
        ((TextBlock)row.Children[1]).Text = CutMode == 1 ? "Fräspfad / Theoretisch (kein NC)" : "Fräspfad / G1 XY";
        ((Border)row.Children[0]).Background = CutMode == 1 ? new SolidColorBrush(Color.FromRgb(255, 96, 64)) :
            new SolidColorBrush(Color.FromRgb(88, 230, 171));
        UpdateRowColor(CutToggle);
    }
    private void UpdateBackCutPresentation()
    {
        var toggle = sideToggles["back"]["cut"];
        var mode = cutModes["back"];
        toggle.IsChecked = mode != 2;
        ((TextBlock)((StackPanel)toggle.Content).Children[1]).Text = mode == 1 ? "Fräspfad / Theoretisch (kein NC)" : "Fräspfad / G1 XY";
        UpdateRowColor(toggle);
    }
    private void Cut_Click(object sender, RoutedEventArgs e)
    {
        CutMode = (CutMode + 1) % 3;
        UpdateCutPresentation();
        if (IsLoaded) LayersChanged?.Invoke(this, EventArgs.Empty);
    }

    public LegendControl()
    {
        InitializeComponent();
        CopperToggle.IsChecked = true;
        UvToggle.IsChecked = true;
        OutlineToggle.IsChecked = true;
        SilkToggle.IsChecked = true;
        RapidToggle.IsChecked = true;
        CutToggle.IsChecked = true;
        CutToggle.ToolTip = "Fräspfad: NC → theoretische Isolation → aus";
        DrillToggle.IsChecked = true;

        var toggles = new[] { CopperToggle, UvToggle, OutlineToggle, SilkToggle, RapidToggle, CutToggle, DrillToggle };
        foreach (var (toggle, key) in toggles.Zip(new[] { "copper", "uv", "outline", "silk", "rapid", "cut", "drill" }))
        {
            var row = new DockPanel { Tag = key, AllowDrop = true, Background = Brushes.Transparent,
                ToolTip = "Ebene zum Sortieren am Griff ziehen · oben = vorne" };
            var position = LayerRows.Children.IndexOf(toggle);
            LayerRows.Children.Remove(toggle);
            var cue = new Border { Tag = key, BorderBrush = Brushes.DeepSkyBlue, BorderThickness = new Thickness(0), Child = row, AllowDrop = true };
            cues[cue] = cue;
            var handle = new TextBlock { Text = "⠿", Foreground = Brushes.LightSteelBlue, Cursor = Cursors.SizeAll,
                Width = 19, VerticalAlignment = VerticalAlignment.Center, ToolTip = "Ebene ziehen" };
            DockPanel.SetDock(handle, Dock.Left);
            row.Children.Add(handle);
            row.Children.Add(toggle);
            handle.PreviewMouseLeftButtonDown += (_, e) => { StartDrag(row, e); handle.CaptureMouse(); e.Handled = true; };
            handle.MouseMove += (_, e) => DragMotion(row, e);
            handle.PreviewMouseLeftButtonUp += (_, _) => { EndDrag(); handle.ReleaseMouseCapture(); };
            handle.LostMouseCapture += (_, _) => CancelDrag();

            cue.PreviewMouseRightButtonDown += (_, e) =>
            {
                CancelDrag(); handle.ReleaseMouseCapture();
                OpenAppearanceEditor($"front:{key}");
                e.Handled = true;
            };


            LayerRows.Children.Insert(Math.Min(position, LayerRows.Children.Count), cue);
        }
        foreach (var toggle in toggles)
        {
            toggle.Loaded += (_, _) => UpdateRowColor(toggle);
            toggle.Checked += (_, _) => UpdateRowColor(toggle);
            toggle.Unchecked += (_, _) => UpdateRowColor(toggle);
        }
        var frontHost = new StackPanel();
        var backHost = new StackPanel();
        foreach (var (side, host) in new[] { ("front", frontHost), ("back", backHost) })
        {
            var headerContent = new StackPanel { Orientation = Orientation.Horizontal };
            var groupGrip = new TextBlock { Text = "⠿", Foreground = Brushes.LightSteelBlue,
                Cursor = Cursors.SizeAll, Width = 19 };
            headerContent.Children.Add(groupGrip);
            headerContent.Children.Add(new Border { Width = 12, Height = 12, Margin = new Thickness(0, 0, 6, 0),
                Background = Brushes.LightSteelBlue });
            var headerLabel = new TextBlock { Text = side == "front" ? "Front" : "Back", FontWeight = FontWeights.SemiBold };
            headerContent.Children.Add(headerLabel);
            var header = new ToggleButton { Content = headerContent, Tag = side,
                Style = (Style)FindResource("LayerRow"), IsChecked = side == "front",
                Margin = new Thickness(0, 6, 0, 2) };
            void UpdateHeader() {
                var active = header.IsChecked == true;
                ((Border)headerContent.Children[1]).Background = active ? Brushes.LightSteelBlue : Brushes.DimGray;
                groupGrip.Foreground = active ? Brushes.LightSteelBlue : Brushes.Gray;
                headerLabel.Foreground = active ? Brushes.LightSteelBlue : Brushes.Gray;
                headerLabel.TextDecorations = active ? null : TextDecorations.Strikethrough;
            }
            header.Checked += (_, _) => UpdateHeader();
            header.Unchecked += (_, _) => UpdateHeader();
            UpdateHeader();
            sideHeaders[side] = header;
            header.Click += (_, _) => { SelectedSide = IsSideVisible("front") && IsSideVisible("back") ? "both" : IsSideVisible("front") ? "front" : IsSideVisible("back") ? "back" : "none"; UpdateSelection(); LayersChanged?.Invoke(this, EventArgs.Empty); };
            var start = new Point(); bool pending = false, moving = false;
            header.PreviewMouseLeftButtonDown += (_, e) => {
                start = e.GetPosition(this); pending = true;
                header.CaptureMouse();
                // Own the gesture: ToggleButton otherwise takes capture in its class handler.
                e.Handled = true;
            };
            header.PreviewMouseMove += (_, e) => {
                if (!pending || e.LeftButton != MouseButtonState.Pressed) return;
                var delta = e.GetPosition(this).Y - start.Y;
                if (!moving && Math.Abs(delta) < SystemParameters.MinimumVerticalDragDistance) return;
                moving = true; host.RenderTransform = new TranslateTransform(0, delta); host.SetValue(Panel.ZIndexProperty, 10);
            };
            header.PreviewMouseLeftButtonUp += (_, e) => {
                if (moving) {
                    var target = SideGroups.Children.OfType<FrameworkElement>().FirstOrDefault(x => x != host &&
                        e.GetPosition(x).Y >= 0 && e.GetPosition(x).Y <= x.ActualHeight);
                    host.RenderTransform = Transform.Identity; host.ClearValue(Panel.ZIndexProperty);
                    if (target is not null) MoveSide(side, SideGroups.Children.IndexOf(target));
                }
                else if (pending) header.IsChecked = header.IsChecked != true;
                if (pending) {
                    SelectedSide = IsSideVisible("front") && IsSideVisible("back") ? "both" : IsSideVisible("front") ? "front" : IsSideVisible("back") ? "back" : "none";
                    UpdateSelection(); LayersChanged?.Invoke(this, EventArgs.Empty);
                }
                e.Handled = true;
                pending = moving = false; header.ReleaseMouseCapture();
            };
            header.LostMouseCapture += (_, _) => { pending = moving = false; host.RenderTransform = Transform.Identity; host.ClearValue(Panel.ZIndexProperty); };
            var rows = side == "front" ? LayerRows : new StackPanel();
            rows.Margin = new Thickness(19, 0, 0, 0);
            if (side == "front")
            {
                ((Panel)LayerRows.Parent).Children.Remove(LayerRows);
                frontHost.Children.Add(header);
                frontHost.Children.Add(LayerRows);
            }
            else
            {
                backHost.Children.Add(header);
                backHost.Children.Add(rows);
                foreach (var key in new[] { "copper", "uv", "outline", "silk", "rapid", "cut", "drill" })
                {
                    var source = toggles[Array.IndexOf(new[] { "copper", "uv", "outline", "silk", "rapid", "cut", "drill" }, key)];
                    var content = (StackPanel)source.Content;
                    var original = (Border)content.Children[0];
                    var label = (TextBlock)content.Children[1];
                    var swatch = new Border { Width = 12, Height = 12, Margin = new Thickness(0, 0, 6, 0), Background = original.Background };
                    var backLabel = new TextBlock { Text = label.Text };
                    var rowContent = new StackPanel { Orientation = Orientation.Horizontal };
                    rowContent.Children.Add(swatch); rowContent.Children.Add(backLabel);
                    var toggle = new ToggleButton { Content = rowContent, IsChecked = true, Style = (Style)FindResource("LayerRow") };
                    var dock = new DockPanel { Tag = key, Background = Brushes.Transparent, AllowDrop = true };
                    var cue = new Border { Tag = key, Child = dock, AllowDrop = true, BorderBrush = Brushes.DeepSkyBlue };
                    cues[cue] = cue;
                    var handle = new TextBlock { Text = "⠿", Foreground = Brushes.LightSteelBlue, Cursor = Cursors.SizeAll, Width = 19 };
                    dock.Children.Add(handle); dock.Children.Add(toggle);
                    handle.PreviewMouseLeftButtonDown += (_, e) => { StartDrag(dock, e); handle.CaptureMouse(); e.Handled = true; };
                    handle.MouseMove += (_, e) => DragMotion(dock, e);
                    handle.PreviewMouseLeftButtonUp += (_, _) => { EndDrag(); handle.ReleaseMouseCapture(); };
                    handle.LostMouseCapture += (_, _) => CancelDrag();
            handle.LostMouseCapture += (_, _) => CancelDrag();
          cue.DragLeave += (_, _) => ClearCues();
                    cue.PreviewMouseRightButtonDown += (_, e) => {
                        CancelDrag(); handle.ReleaseMouseCapture();
                        OpenAppearanceEditor($"back:{key}");
                        e.Handled = true;
                    };
                    toggle.Checked += Toggle_Changed; toggle.Unchecked += Toggle_Changed;
                    toggle.Checked += (_, _) => UpdateRowColor(toggle); toggle.Unchecked += (_, _) => UpdateRowColor(toggle);
                    if (key == "cut") toggle.Click += (_, _) => { cutModes["back"] = (cutModes["back"] + 1) % 3;
                        UpdateBackCutPresentation(); if (IsLoaded) LayersChanged?.Invoke(this, EventArgs.Empty); };
                    rows.Children.Add(cue);
                    if (key == "uv") foreach (var text in new[] { "belichtet", "unbelichtet" })
                        rows.Children.Add(new TextBlock { Text = text, Foreground = Brushes.LightSteelBlue, Margin = new Thickness(25, 2, 0, 2) });
                    UpdateRowColor(toggle);
                }
            }
            var omittedContent = new StackPanel { Orientation = Orientation.Horizontal };
            omittedContent.Children.Add(new Border { Width = 12, Height = 12, Margin = new Thickness(0, 0, 6, 0), Background = Brushes.Red });
            omittedContent.Children.Add(new TextBlock { Text = "Nicht bearbeitete Bereiche" });
            var omitted = new ToggleButton { Tag = "omitted-regions", Content = omittedContent, IsChecked = true,
                Margin = new Thickness(25, 2, 0, 2), Style = (Style)FindResource("LayerRow") };
            void UpdateOmittedRow() {
                var active = omitted.IsChecked == true;
                ((Border)omittedContent.Children[0]).Background = active ? Brushes.Red : Brushes.DimGray;
                var label = (TextBlock)omittedContent.Children[1];
                label.Foreground = active ? Brushes.LightSteelBlue : Brushes.Gray;
                label.TextDecorations = active ? null : TextDecorations.Strikethrough;
            }
            omitted.Checked += (_, _) => { UpdateOmittedRow(); LayersChanged?.Invoke(this, EventArgs.Empty); };
            omitted.Unchecked += (_, _) => { UpdateOmittedRow(); LayersChanged?.Invoke(this, EventArgs.Empty); };
            rows.Children.Add(omitted);
            omittedRows[side] = omitted;
            groups[side] = rows;
            sideToggles[side] = rows.Children.OfType<Border>().Where(x => x.Tag is string)
                .ToDictionary(x => (string)x.Tag, x => (ToggleButton)((DockPanel)x.Child).Children[1]);
            host.Tag = side;
            SideGroups.Children.Add(host);
        }
        UpdateSelection();
        appearanceSettings.Changed += AppearanceChanged;
        RefreshAppearance();
    }

    private void UpdateRowColor(ToggleButton toggle)
    {
        if (toggle.Content is not StackPanel row) return;
        var swatch = (Border)row.Children[0];
        var label = (TextBlock)row.Children[1];
        if (swatch.Tag is not SolidColorBrush original)
        {
            original = (SolidColorBrush)swatch.Background;
            swatch.Tag = original;
        }
        if (toggle.IsChecked == true)
        {
            var key = (string?)((DockPanel?)toggle.Parent)?.Tag;
            var side = groups.TryGetValue("back", out var backRows) && toggle.Parent is DockPanel dock && dock.Parent is Border cue && backRows.Children.Contains(cue) ? "back" : "front";
            LayerAppearance? appearance = key is null ? null : AppearanceSettings.Get($"{side}:{key}");
            var selected = appearance is { } a ? new SolidColorBrush(Color.FromArgb((byte)Math.Round(255 * LayerCanvas.EffectiveOpacity(a.OpacityPercent, side, SideOrder, IsSideVisible("front") && IsSideVisible("back"))), a.Color.R, a.Color.G, a.Color.B)) : original;
            swatch.Background = selected;
            swatch.BorderThickness = new Thickness(0);
            label.Foreground = selected;
            label.TextDecorations = null;
        }
        else
        {
            var c = original.Color;
            var gray = (byte)Math.Round(0.2126 * c.R + 0.7152 * c.G + 0.0722 * c.B);
            var muted = new SolidColorBrush(Color.FromRgb(gray, gray, gray));
            swatch.Background = new SolidColorBrush(Color.FromRgb(42, 42, 42));
            swatch.BorderBrush = muted;
            swatch.BorderThickness = new Thickness(1);
            label.Foreground = new SolidColorBrush(Color.FromRgb(105, 115, 122));
            label.TextDecorations = TextDecorations.Strikethrough;
        }
    }

    public void ApplyTo(LayerCanvas canvas)
    {
        canvas.AppearanceSettings = AppearanceSettings;
        canvas.CutTools = cutTools;
        canvas.CutToolVisibility = new Dictionary<string, IReadOnlyDictionary<string, bool>> {
            ["front"] = cutToolRows.GetValueOrDefault("front")?.ToDictionary(x => x.Key, x => x.Value.IsChecked == true) ?? new(),
            ["back"] = cutToolRows.GetValueOrDefault("back")?.ToDictionary(x => x.Key, x => x.Value.IsChecked == true) ?? new() };
        canvas.SelectedSide = IsSideVisible("front") && IsSideVisible("back") ? "both" : IsSideVisible("front") ? "front" : IsSideVisible("back") ? "back" : "none";
        canvas.SideOrder = SideOrder.ToArray();
        canvas.LayerOrder = LayerOrder.ToArray();
        canvas.BackLayerOrder = BackLayerOrder.ToArray();
        canvas.SideVisibility = sideToggles.ToDictionary(side => side.Key,
            side => (IReadOnlyDictionary<string, bool>)side.Value.ToDictionary(row => row.Key,
                row => row.Key == "cut" ? (side.Key == "front" ? CutMode == 0 : cutModes["back"] == 0) : row.Value.IsChecked == true));
        canvas.BackTheoreticalIsolation = cutModes["back"] == 1;
        canvas.OmittedRegionVisibility = omittedRows.ToDictionary(row => row.Key, row => row.Value.IsChecked == true);
        canvas.Copper = CopperToggle.IsChecked == true;
        canvas.Uv = UvToggle.IsChecked == true;
        canvas.Outline = OutlineToggle.IsChecked == true;
        canvas.Silk = SilkToggle.IsChecked == true;
        canvas.Rapid = RapidToggle.IsChecked == true;
        canvas.Cut = CutMode == 0;
        canvas.CutGradient = false;
        canvas.TheoreticalIsolation = CutMode == 1;
        canvas.Drill = DrillToggle.IsChecked == true;
        canvas.Refresh();
    }

    public void HideGeneratedLayers()
    {
        RapidToggle.IsChecked = false;
        CutMode = 2; UpdateCutPresentation();
        DrillToggle.IsChecked = false;
        foreach (var side in new[] { "front", "back" })
        {
            sideToggles[side]["rapid"].IsChecked = false;
            sideToggles[side]["drill"].IsChecked = false;
            omittedRows[side].IsChecked = false;
        }
        cutModes["back"] = 2; UpdateBackCutPresentation();
    }

    public void CopyLayoutFrom(LegendControl other)
    {
        if (!ReferenceEquals(AppearanceSettings, other.AppearanceSettings)) AppearanceSettings = other.AppearanceSettings;
        foreach (var side in new[] { "front", "back" }) SetSideVisible(side, other.IsSideVisible(side));
        MoveSide(other.SideOrder[0], 0);
        foreach (var side in new[] { "front", "back" })
            foreach (var (key, index) in other.Order(side).Select((key, index) => (key, index)).Reverse())
                MoveLayer(side, key, index);
    }

    public void CopyFrom(LegendControl other)
    {
        if (!ReferenceEquals(AppearanceSettings, other.AppearanceSettings)) AppearanceSettings = other.AppearanceSettings;
        foreach (var side in new[] { "front", "back" }) SetSideVisible(side, other.IsSideVisible(side));
        MoveSide(other.SideOrder[0], 0);
        CopperToggle.IsChecked = other.CopperToggle.IsChecked;
        UvToggle.IsChecked = other.UvToggle.IsChecked;
        OutlineToggle.IsChecked = other.OutlineToggle.IsChecked;
        SilkToggle.IsChecked = other.SilkToggle.IsChecked;
        RapidToggle.IsChecked = other.RapidToggle.IsChecked;
        CutMode = other.CutMode;
        UpdateCutPresentation();
        DrillToggle.IsChecked = other.DrillToggle.IsChecked;
        foreach (var side in new[] { "front", "back" })
        {
            omittedRows[side].IsChecked = other.omittedRows[side].IsChecked;
            foreach (var key in Keys.Where(x => x != "cut")) sideToggles[side][key].IsChecked = other.sideToggles[side][key].IsChecked;
            foreach (var (key, index) in other.Order(side).Select((key, index) => (key, index)).Reverse())
                MoveLayer(side, key, index);
        }
        cutModes["back"] = other.cutModes["back"];
        SetCutTools(other.cutTools);
        foreach (var side in new[] { "front", "back" })
            foreach (var (id, toggle) in cutToolRows[side])
                toggle.IsChecked = other.cutToolRows[side][id].IsChecked;
        UpdateBackCutPresentation();
    }

    private void Toggle_Changed(object sender, RoutedEventArgs e)
    {
        if (!updatingCut && IsLoaded) LayersChanged?.Invoke(this, EventArgs.Empty);
    }
}
