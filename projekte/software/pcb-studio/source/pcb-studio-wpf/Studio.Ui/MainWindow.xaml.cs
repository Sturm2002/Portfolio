using System.Text;
using System.IO;
using Path = System.IO.Path;
using System.IO.Compression;
using System.Globalization;
using System.Diagnostics;
using Microsoft.Win32;
using Studio.Core;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Navigation;
using System.Windows.Shapes;
using System.Windows.Threading;

namespace Studio.Ui;

public enum ToastSeverity { Warning, Error, Blocker }

/// <summary>
/// Interaction logic for MainWindow.xaml
/// </summary>
public partial class MainWindow : Window
{
    private string? archive;
    private readonly FixtureCalibrationStore fixtureStore = new(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PCB Studio"));
    private FixtureCalibration? calibratedFixture;
    private void SaveFixture_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var boxes = new[] { BracketX, BracketY, StockOffsetX, StockOffsetY, StockWidth, StockHeight, TravelX, TravelY };
            var values = boxes.Select(box => Number(box, 0, 100000, box.Name)).ToArray();
            var value = new FixtureCalibration(values[0], values[1], values[2], values[3], values[4], values[5], values[6], values[7]);
            value.Validate(); fixtureStore.Save(value); calibratedFixture = value;
            PreviewCanvas.Fixture = value; PrepareCanvas.Fixture = value;
            FixtureStatus.Text = "Kalibrierung gespeichert; Maschinenposition nicht verifiziert.";
        }
        catch (Exception ex) { calibratedFixture = null; PreviewCanvas.Fixture = null; PrepareCanvas.Fixture = null; FixtureStatus.Text = "Kalibrierung ungültig: " + ex.Message; }
    }

    private NcTimeline? reviewTimeline;
    private bool offlineReview;
    private ManualReviewSession? manualReview;
    private string? reviewDirectory;
    private void NcMarkerTrack_SizeChanged(object sender, SizeChangedEventArgs e) => RenderNcMarkers();
    private void RenderNcMarkers()
    {
        if (NcMarkerTrack is null) return;
        NcMarkerTrack.Children.Clear();
        if (reviewTimeline is null || reviewTimeline.Count == 0 || NcMarkerTrack.ActualWidth <= 20) return;
        foreach (var marker in reviewTimeline.Markers)
        {
            var flag = new TextBlock { Text = marker.Kind == "flip" ? "◆" : "▲", FontSize = 19,
                Foreground = marker.Kind == "flip" ? Brushes.DeepSkyBlue : Brushes.Gold,
                ToolTip = $"{marker.Label} · NC-Anweisung {marker.Index}" };
            System.Windows.Automation.AutomationProperties.SetName(flag, $"{marker.Label} · NC-Anweisung {marker.Index}");
            Canvas.SetLeft(flag, 10 + marker.Index * (NcMarkerTrack.ActualWidth - 20) / reviewTimeline.Count);
            NcMarkerTrack.Children.Add(flag);
        }
    }
    private void OpenOfflineNc_Click(object sender, RoutedEventArgs e)
    {
        if (OfflineNcFiles.SelectedItem is not ComboBoxItem { Tag: string path } || !File.Exists(path)) return;
        Process.Start(new ProcessStartInfo(path) { UseShellExecute = true });
    }
    private void OfflineNcFiles_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (OfflineNcFiles is null) return;
        // Selecting a program seeks the visual timeline; NC text stays on disk.
        if (offlineReview && reviewTimeline is not null && OfflineNcFiles.SelectedItem is ComboBoxItem { Tag: string selected })
        {
            var first = reviewTimeline.Instructions.FirstOrDefault(i => i.FileName == Path.GetFileName(selected));
            if (first is not null) NcScrubber.Value = first.Index;
        }
    }
    private void ShowOfflineNc(IReadOnlyDictionary<string, string>? files)
    {
        if (files is null || files.Count == 0) throw new InvalidDataException("Keine Offline-NC-Dateien verfügbar.");
        foreach (var (side, path) in files.OrderBy(x => x.Key))
        {
            if (!File.Exists(path)) throw new FileNotFoundException("Offline-NC fehlt", path);
            OfflineNcFiles.Items.Add(new ComboBoxItem { Content = $"{side}: {path}", Tag = path });
        }
        OfflineNcPanel.Visibility = Visibility.Visible;
        OfflineNcPanel.IsExpanded = false;
        OfflineNcFiles.SelectedIndex = 0;
    }
    public void ClearReviewTimeline()
    {
        offlineReview = false;
        reviewTimeline = null;
        manualReview = null; reviewDirectory = null;
        ManualReviewRows.Children.Clear();
        OfflineNcFiles.Items.Clear();
        OfflineNcPanel.Visibility = Visibility.Collapsed;
        NcScrubber.IsEnabled = false;
        NcScrubber.Maximum = 1;
        NcScrubber.Value = 0;
        NcMotion.SetTimeline(null);
        PreviewLegend.TimeRows.Children.Clear();
        PreviewLegend.TimeRows.Children.Add(new TextBlock { Text = "Keine geprüften NC-Daten", Foreground = Brushes.White });
        RenderNcMarkers();
        NcPositionLabel.Text = "Keine geprüften NC-Anweisungen verfügbar";
        StartWorkButton.IsEnabled = false;
        StartWorkReason.Text = "Gesperrt: kein geprüfter Auftrag; keine verifizierte Maschinenverbindung; Sender-/Arming-Interlocks fehlen.";
    }
    public void LoadReviewTimeline(string outputDirectory)
    {
        ClearReviewTimeline();
        var timeline = NcTimeline.FromManifest(outputDirectory);
        using (var manifest = System.Text.Json.JsonDocument.Parse(File.ReadAllText(Path.Combine(outputDirectory, "manifest.json"))))
        {
            var origin = manifest.RootElement.GetProperty("cnc_origin_mm");
            NcMotion.OriginX = origin[0].GetDouble();
            NcMotion.OriginY = origin[1].GetDouble();
        }
        NcMotion.SetTimeline(timeline);
        reviewTimeline = timeline;
        reviewDirectory = outputDirectory;
        manualReview = new ManualReviewSession(outputDirectory, timeline);
        RenderManualReviewRows();
        DeviceProfiles.ShowCustomGcodeEvents(timeline.Markers);
        PreviewLegend.ShowTimeEstimates(true);
        RenderNcMarkers();
        NcScrubber.Maximum = timeline.Count;
        NcScrubber.IsEnabled = timeline.Count > 0;
        var NcEstimateRows = PreviewLegend.TimeRows;
        NcEstimateRows.Children.Clear();
        NcEstimateRows.Children.Add(new TextBlock { Text = $"Vorschub gesamt ≥ {timeline.Estimates.Sum(x => x.FeedMinutes):F2} min", Foreground = Brushes.White, FontWeight = FontWeights.SemiBold });
        if (plannedValues.TryGetValue("review_estimates_by_operation", out var grouping) && grouping == "true")
        {
            foreach (var group in timeline.Estimates.Where(x => x.Operation != "manual checkpoint").GroupBy(x => x.Operation))
                NcEstimateRows.Children.Add(new TextBlock { Text = $"{group.Key}: ≥ {group.Sum(x => x.FeedMinutes):F2} min", Foreground = Brushes.White });
        }
        else
        {
            foreach (var group in timeline.Estimates.Where(x => x.Operation != "drilling" && x.Operation != "manual checkpoint").GroupBy(x => x.Tool))
                NcEstimateRows.Children.Add(new TextBlock { Text = $"{group.Key}: ≥ {group.Sum(x => x.FeedMinutes):F2} min", Foreground = Brushes.White });
            foreach (var group in timeline.Estimates.Where(x => x.Operation == "drilling").GroupBy(x => x.Tool))
                NcEstimateRows.Children.Add(new TextBlock { Text = $"Bohrungen · {group.Key}: ≥ {group.Sum(x => x.FeedMinutes):F2} min", Foreground = Brushes.White });
        }
        NcEstimateRows.Children.Add(new TextBlock { Text = "Eilgang / Einrichten: unbekannt · nicht enthalten", Foreground = Brushes.LightGray, FontSize = 11 });
        StartWorkReason.Text = "Gesperrt: keine verifizierte Maschinenverbindung; qualifizierter Sender und Arming-Interlocks fehlen.";
        NcScrubber_Changed(this, new RoutedPropertyChangedEventArgs<double>(0, 0));
    }
    private void RenderManualReviewRows()
    {
        ManualReviewRows.Children.Clear();
        if (manualReview is null || reviewTimeline is null || reviewDirectory is null) return;
        ManualReviewRows.Children.Add(new TextBlock { Text = $"Manuelle NC-Prüfung · Auftrag SHA-256 {manualReview.JobHash} · keine Bestätigung eines physischen Werkzeug-/Seitenwechsels", TextWrapping = TextWrapping.Wrap });
        for (int ordinal = 0; ordinal < manualReview.Checkpoints.Count; ordinal++)
        {
            var index = ordinal;
            var checkpoint = manualReview.Checkpoints[index];
            var button = new Button { Content = $"Prüfung bestätigen: {checkpoint.Label} · Anweisung {checkpoint.Index}",
                ToolTip = "Nur Prüfung dieser NC-Markierung; kein Maschinenzustand und keine Bewegung",
                IsEnabled = !manualReview.IsAcknowledged(index) && index == manualReview.Checkpoints.TakeWhile((_, i) => manualReview.IsAcknowledged(i)).Count(),
                HorizontalAlignment = HorizontalAlignment.Left };
            button.Click += (_, _) =>
            {
                if (manualReview is null || reviewTimeline is null || reviewDirectory is null ||
                    !manualReview.TryAcknowledge(reviewDirectory, reviewTimeline, manualReview.JobHash, index, checkpoint.Index))
                { ClearReviewTimeline(); return; }
                RenderManualReviewRows();
            };
            ManualReviewRows.Children.Add(button);
            if (manualReview.IsAcknowledged(index))
                ManualReviewRows.Children.Add(new TextBlock { Text = "NC-Prüfung bestätigt · physischer Zustand unbekannt" });
        }
    }
    private void NcScrubber_Changed(object sender, RoutedPropertyChangedEventArgs<double> e)
    {
        if (NcPositionLabel is null || NcScrubber is null) return;
        if (reviewTimeline is null) { NcPositionLabel.Text = "Keine geprüften NC-Anweisungen verfügbar"; return; }
        var count = Math.Clamp((int)Math.Round(NcScrubber.Value), 0, reviewTimeline.Count);
        NcMotion.Seek(count);
        if (offlineReview)
        {
            var active = count == 0 ? null : reviewTimeline.Instructions[count - 1];
            NcPositionLabel.Text = $"Offline-NC {count} / {reviewTimeline.Count} · " +
                (active is null ? "Start · keine Bewegung" : $"{active.Operation} · {active.FileName}:{active.Line} · {active.Motion ?? "Zustand"} · {active.Source}");
            return;
        }
        var current = count == 0 ? "Startposition · keine Anweisung ausgeführt" :
            $"{reviewTimeline.Instructions[count - 1].FileName}:{reviewTimeline.Instructions[count - 1].Line} · {reviewTimeline.Instructions[count - 1].Source}";
        NcPositionLabel.Text = $"NC-Anweisung {count} / {reviewTimeline.Count} · {current}";
    }

    private readonly CamService service = new();
    private bool operationBusy;
    public async Task RunProgressOperationAsync(string phase, Func<Task> action)
    {
        if (operationBusy) throw new InvalidOperationException("Ein Vorgang läuft bereits.");
        operationBusy = true;
        PrepareButton.IsEnabled = false;
        OperationPhase.Text = phase;
        OperationProgress.IsIndeterminate = false;
        OperationProgress.Value = 0;
        OperationProgress.Visibility = Visibility.Collapsed;
        OperationPhase.Text += " · Fortschritt derzeit nicht messbar";
        OperationProgressPanel.Visibility = Visibility.Visible;
        try { await action(); }
        finally
        {
            OperationProgressPanel.Visibility = Visibility.Collapsed;
            OperationProgress.Visibility = Visibility.Collapsed;
            operationBusy = false;
            PrepareButton.IsEnabled = true;
        }
    }
    private void SetOperationPhase(string phase)
    {
        OperationPhase.Text = phase + " · Fortschritt derzeit nicht messbar";
        OperationProgress.Visibility = Visibility.Collapsed;
    }
    public Action<string, int, int>? ObserveAlternativeProgress { get; set; }
    private readonly object alternativeProgressLock = new();
    private (string Phase, int Completed, int Total)? pendingAlternativeProgress;
    private bool alternativeProgressScheduled;
    private readonly DispatcherTimer alternativeProgressTimer = new(System.Windows.Threading.DispatcherPriority.Input)
        { Interval = TimeSpan.FromMilliseconds(150) };
    private void BeginAlternativeProgress()
    {
        lock (alternativeProgressLock)
        {
            pendingAlternativeProgress = null;
            alternativeProgressScheduled = false;
        }
        alternativeProgressTimer.Stop();
    }
    private void EndAlternativeProgress()
    {
        alternativeProgressTimer.Stop();
        lock (alternativeProgressLock)
        {
            pendingAlternativeProgress = null;
            alternativeProgressScheduled = false;
        }
    }
    public void ReportAlternativeProgress(string phase, int completed, int total)
    {
        ObserveAlternativeProgress?.Invoke(phase, completed, total);
        if (total < 0 || completed < 0 || completed > total) return;
        if (Dispatcher.CheckAccess()) { ShowAlternativeProgress(phase, completed, total); return; }
        bool schedule;
        lock (alternativeProgressLock)
        {
            pendingAlternativeProgress = (phase, completed, total);
            schedule = !alternativeProgressScheduled;
            alternativeProgressScheduled = true;
        }
        if (schedule) Dispatcher.BeginInvoke(() =>
        {
            if (!operationBusy) return;
            if (!alternativeProgressTimer.IsEnabled)
            {
                alternativeProgressTimer.Tick -= FlushAlternativeProgress;
                alternativeProgressTimer.Tick += FlushAlternativeProgress;
                alternativeProgressTimer.Start();
            }
            FlushAlternativeProgress(this, EventArgs.Empty);
        }, System.Windows.Threading.DispatcherPriority.Input);
    }
    private void FlushAlternativeProgress(object? sender, EventArgs e)
    {
        (string Phase, int Completed, int Total)? update;
        lock (alternativeProgressLock)
        {
            update = pendingAlternativeProgress;
            pendingAlternativeProgress = null;
            if (!operationBusy) alternativeProgressScheduled = false;
        }
        if (update is { } current && operationBusy)
            ShowAlternativeProgress(current.Phase, current.Completed, current.Total);
        if (!operationBusy) alternativeProgressTimer.Stop();
    }
    private void ShowAlternativeProgress(string phase, int completed, int total)
    {
        if (!operationBusy) return;
        var side = phase.EndsWith("_top", StringComparison.Ordinal) ? "Vorderseite · " :
            phase.EndsWith("_bottom", StringComparison.Ordinal) ? "Rückseite · " : "";
        var stage = phase.StartsWith("walls_", StringComparison.Ordinal) ? "Wandpfade" :
            phase.StartsWith("infill_", StringComparison.Ordinal) ? "Füllpfade" :
            phase.StartsWith("links_", StringComparison.Ordinal) ? "Verbindungen" :
            phase.StartsWith("components_", StringComparison.Ordinal) ? "Komponenten" :
            phase.StartsWith("sweep_", StringComparison.Ordinal) ? "Werkzeugfläche vereinigen" :
            phase.StartsWith("side_", StringComparison.Ordinal) ? "Werkzeuge" :
            phase.StartsWith("gerber_", StringComparison.Ordinal) ? "Gerber-Objekte" : phase;
        OperationPhase.Text = total > 0 ? $"{side}{stage} · {completed}/{total}" : $"{side}{stage}…";
        OperationProgress.Visibility = Visibility.Collapsed;
        OperationProgress.IsIndeterminate = false;
    }
    public void ReportCamProgress(CamProgress progress)
    {
        if (!operationBusy) return;
        if (!Dispatcher.CheckAccess()) { Dispatcher.BeginInvoke(() => ReportCamProgress(progress)); return; }
        if (progress.Percent is double percent)
        {
            // Python's completion signal is not verification of the returned artifacts.
            OperationProgress.Value = Math.Max(OperationProgress.Value, Math.Min(percent, 99));
            OperationProgress.Visibility = Visibility.Visible;
            var stageLabel = progress.Phase switch
            {
                "staged_geometry" => "Stufengeometrie vorbereiten",
                "staged_geometry_contours" => "Schruppkonturen ausschneiden",
                "staged_geometry_clearance" => "Schruppsegmente auf Kupferabstand prüfen",
                "staged_geometry_sweep" => "Werkzeugbahnen und Restflächen berechnen",
                "staged_geometry_candidates" => "Feinkonturen auf Zugang prüfen",
                "staged_geometry_nc" => "NC-Prüfdateien erstellen",
                _ => progress.Phase
            };
            OperationPhase.Text = $"{stageLabel} · {progress.Completed}/{progress.Total} · {OperationProgress.Value:0.#} %";
        }
        else SetOperationPhase(progress.Phase);
    }
    // Test-only observation point: invoked before CAM; exceptions retain fail-closed handling.
    public Action<CamRequest>? ObserveCamRequest { get; set; }
    private readonly DispatcherTimer gapToastTimer = new() { Interval = TimeSpan.FromSeconds(18) };
    private string gapToastDiagnostic = "";
    public void ShowCamError(string diagnostic)
    {
        var presentation = CamErrorPresentation.FromDiagnostic(diagnostic);
        ShowGapToast(presentation.Summary, presentation.Severity);
        gapToastDiagnostic = diagnostic;
        GapToastDetails.Text = diagnostic;
        GapToastDetailsPanel.Visibility = Visibility.Visible;
        GapToastDetailsPanel.IsExpanded = false;
    }
    public void ShowCamOmissionWarning(IReadOnlyList<CamWarning> warnings, string diagnostic)
    {
        if (!CamOmissionWarnings.HasOmissions(warnings)) return;
        var count = warnings.Where(w => w.Code == "omitted_inaccessible_regions").Sum(w => w.Count);
        ShowGapToast($"WARNUNG: {count} Bereiche zu klein oder nicht erreichbar; diese Bereiche wurden nicht bearbeitet. Rot markierte Stellen in der Vorschau prüfen.", ToastSeverity.Warning);
        gapToastDiagnostic = diagnostic;
        GapToastDetails.Text = diagnostic;
        GapToastDetailsPanel.Visibility = Visibility.Visible;
        GapToastDetailsPanel.IsExpanded = false;
    }
    public static ToastSeverity GapRiskSeverity => ToastSeverity.Warning;

    public void ShowGapToast(string message, ToastSeverity severity = ToastSeverity.Warning)
    {
        gapToastTimer.Stop();
        DisablePocketAndPrepareButton.Visibility = Visibility.Collapsed;
        gapToastDiagnostic = message;
        GapToastDetailsPanel.Visibility = Visibility.Collapsed;
        GapToastDetailsPanel.IsExpanded = false;
        GapToastText.Text = message;
        var color = severity == ToastSeverity.Warning ? Color.FromArgb(0xD0, 0xAD, 0x82, 0x15) : Color.FromArgb(0xD0, 0xA5, 0x30, 0x35);
        GapToast.Background = new SolidColorBrush(color);
        GapToast.BorderBrush = new SolidColorBrush(severity == ToastSeverity.Warning ? Color.FromRgb(255, 220, 112) : Color.FromRgb(255, 130, 130));
        GapToast.Visibility = Visibility.Visible;
        if (severity != ToastSeverity.Error) gapToastTimer.Start();
    }
    private void CopyGapToast_Click(object sender, RoutedEventArgs e)
    {
        try { Clipboard.SetText(gapToastDiagnostic); }
        catch (System.Runtime.InteropServices.ExternalException) { StatusLabel.Text = "Zwischenablage belegt · Bitte erneut kopieren."; }
    }
    private void DismissGapToast_Click(object sender, RoutedEventArgs e) => HideGapToast();
    private void HideGapToast() { gapToastTimer.Stop(); GapToast.Visibility = Visibility.Collapsed; }
    private readonly string source = System.IO.Path.GetFullPath(System.IO.Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "pcb-cam-mask"));
    private string PocketDiscoverySource => source;
    private readonly string alternativePreviewModePath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PCB Studio", "alternative-preview-mode.txt");
    public Action<AlternativePreviewSettings>? ObserveAlternativePreviewSettings { get; set; }
    public Func<string, AlternativePreviewSettings, Task<AlternativePreviewVectors?>>? RequestAlternativePreviewVectors { get; set; }
    private void AlternativePreviewMode_Changed(object sender, RoutedEventArgs e)
    {
        if (AlternativePreviewMode is null) return;
        Directory.CreateDirectory(Path.GetDirectoryName(alternativePreviewModePath)!);
        File.WriteAllText(alternativePreviewModePath, AlternativePreviewMode.IsChecked == true ? "1" : "0");
        if (PrepareButton is not null) PrepareButton.Content = "Neue Berechnung starten";
    }
    private readonly string settingsModePath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PCB Studio", "settings-mode.txt");
    private readonly string plannedValuesPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PCB Studio", "cam-settings.json");
    private readonly SettingsContract settingsContract = SettingsContract.Load();
    private PlannedSettingValues plannedValues = new();
    private readonly Dictionary<string, TextBox> activeSettings = new(StringComparer.Ordinal);
    private readonly Dictionary<string, CheckBox> activeSwitches = new(StringComparer.Ordinal);
    private double ActiveNumber(string key, double fallback, double min, double max)
    {
        if (settingsContract.Settings.TryGetValue(key, out var definition))
        {
            fallback = definition.Default.GetDouble();
            min = definition.Min ?? min;
            max = definition.Max ?? max;
        }
        var value = plannedValues.SetNumber(key, activeSettings[key].Text, min, max);
        plannedValues.Save(plannedValuesPath);
        return value;
    }
    private void SettingsMode_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (SettingsMode is null || SettingsMode.SelectedIndex < 0) return;
        foreach (var setting in SettingsModeEntries())
            setting.Visibility = int.Parse((string)setting.Tag, CultureInfo.InvariantCulture) <= SettingsMode.SelectedIndex ? Visibility.Visible : Visibility.Collapsed;
        if (PlannedSettingsHost is not null)
            foreach (var section in PlannedSettingsHost.Children.OfType<Expander>())
            {
                var content = (Panel)section.Content;
                foreach (var row in content.Children.OfType<StackPanel>())
                    row.Visibility = (int)row.Tag <= SettingsMode.SelectedIndex ? Visibility.Visible : Visibility.Collapsed;
                section.Visibility = content.Children.OfType<StackPanel>().Any(row => row.Visibility == Visibility.Visible)
                    ? Visibility.Visible : Visibility.Collapsed;
            }
        if (!IsLoaded) return;
        Directory.CreateDirectory(Path.GetDirectoryName(settingsModePath)!);
        File.WriteAllText(settingsModePath, SettingsMode.SelectedIndex.ToString(CultureInfo.InvariantCulture));
    }
    private void BuildPlannedSettings()
    {
        // SETTINGS_CONTRACT.json in the CAM repository must independently verify each mapping
        // before a placeholder may be enabled or forwarded to CamRequest.
        // Disabled documentation controls never enter CamRequest.
        var sections = new (string Title, (string Label, string Default, string Bounds, int Tier)[] Rows)[]
        {
            ("Isolation / Fräsbahnen · NC nur Review", new[] {
                ("Violette Konturen je Werkzeugstufe", "1", "1–8", 1),
                ("Isolationsbahnen je Seite", "1", "1–8", 1), ("Radialer Bahnabstand (mm)", "0.15", "0.01–2", 2),
                ("Restmaterial vor Schlichtgang (mm)", "0", "0–0.3", 2), ("Schlichtgang Wiederholungen", "0", "0–2", 2) }),
            ("Feinplanung · NC nur Review", new[] {
                ("Feinkontur Optimierung: maximale Punkte", "512", "3–1024; nur zwei Fräser; 512=Bestand", 2) }),
            ("Flächenräumung · explizite Zielpolygone, NC nur Review", new[] {
                ("Räumung nur für explizites Zielpolygon", "Nein", "Ja/Nein", 2),
                ("Seitlicher Überlapp (% Werkzeugdurchmesser)", "40", "10–80", 2),
                ("Mindestfläche für Verkleinerung der größeren Kupferfläche (mm²)", "0", "0=aus; 0.01–1000000", 2),
                ("Maximale Räumtiefe je Zustellung (mm)", "0.1", "0.01–0.5", 2) }),
            ("Geschwindigkeit / Spindel · teilweise aktiv", new[] {
                ("Kontur-Vorschub (mm/min)", "220", "1–750", 1), ("Bohr-Vorschub Z (mm/min)", "40", "1–500", 1),
                ("Schlicht-Vorschub XY (mm/min)", "100", "1–750", 2), ("Spindel-Anlaufzeit (s)", "0", "0–15", 2) }),
            ("Eintauchen / Bohren · Peck aktiv (nur Review, keine Maschinenfreigabe)", new[] {
                ("Zustelltiefe je Konturpass (mm)", "0.2", "0.02–1", 1),
                ("Rampenwinkel (°; Eintrittsfreigabe erforderlich)", "0", "0–5", 2),
                ("Bohr-Rückzug über Oberfläche (mm)", "2", "0,5–10; nur Peck; ≥ Sicherheits-Z; Z=0 Platinenoberfläche", 2),
                ("Bohr-Peck-Tiefe (mm)", "0", "0=aus; sonst 0,001–2; nur Review, keine Maschinenfreigabe", 2) }),
            ("UV / Maske · aktiv", new[] {
                ("Pad-Aussparung zusätzlich (mm)", "0", "0–2", 1), ("Mindestabstand zum Bildrand (mm; Passprüfung, keine Verschiebung)", "2", "0–15", 2),
                ("Spiegelung X", "Nein", "Ja/Nein", 2) }),
            ("Aufspannung / Prüfung · Hindernis-Zugabe aktiv (nur Review)", new[] {
                ("Hindernis-Sicherheitszugabe XY (mm)", "0", "0–5", 2),
                ("Werkzeugwechsel-Bestätigung", "Manuell", "nur manuell", 2),
                ("NC-Validierung Toleranz (mm)", "0.01", "0.001–0.1", 2),
                ("Zeitschätzung nach Arbeitsgang gruppieren", "Nein", "Ja/Nein; nur Anzeige", 2) })
        };
        foreach (var (title, rows) in sections)
        {
            var content = new StackPanel { Margin = new Thickness(8) };
            // Empty categories are hidden by SettingsMode_Changed until their tier is selected.
            foreach (var (label, defaultValue, bounds, tier) in rows)
            {
                var heading = new StackPanel { Orientation = Orientation.Horizontal };
                heading.Children.Add(new TextBlock { Text = "●", Foreground = tier == 1 ? System.Windows.Media.Brushes.Gold : System.Windows.Media.Brushes.IndianRed, Margin = new Thickness(0, 0, 6, 0) });
                var key = label switch {
                    "Violette Konturen je Werkzeugstufe" => "isolation_contour_count",
                    "Isolationsbahnen je Seite" => "isolation_passes_per_side", "Radialer Bahnabstand (mm)" => "isolation_radial_step_mm",
                    "Restmaterial vor Schlichtgang (mm)" => "isolation_finish_allowance_mm", "Schlichtgang Wiederholungen" => "isolation_finish_repeats",
                    "Feinkontur Optimierung: maximale Punkte" => "fine_optimizer_max_contour_points",
                    "Räumung nur für explizites Zielpolygon" => "pocket_explicit_polygon_only", "Seitlicher Überlapp (% Werkzeugdurchmesser)" => "pocket_overlap_percent",
                    "Mindestfläche für Verkleinerung der größeren Kupferfläche (mm²)" => "sacrificial_copper_min_area_mm2",
                    "Maximale Räumtiefe je Zustellung (mm)" => "pocket_max_depth_mm",
                    "Kontur-Vorschub (mm/min)" => "outline_feed_mm_min", "Bohr-Vorschub Z (mm/min)" => "drill_feed_z_mm_min",
                    "Schlicht-Vorschub XY (mm/min)" => "finish_feed_xy_mm_min",
                    "Spindel-Anlaufzeit (s)" => "spindle_spinup_s", "Hindernis-Sicherheitszugabe XY (mm)" => "fixture_obstacle_allowance_xy_mm",
                    "Pad-Aussparung zusätzlich (mm)" => "uv_pad_clearance_mm", "Mindestabstand zum Bildrand (mm; Passprüfung, keine Verschiebung)" => "uv_mask_margin_mm",
                    "Spiegelung X" => "uv_flip_x", "Zeitschätzung nach Arbeitsgang gruppieren" => "review_estimates_by_operation", "Bohr-Peck-Tiefe (mm)" => "drill_peck_depth_mm",
                    "Bohr-Rückzug über Oberfläche (mm)" => "drill_retract_above_surface_mm",
                    "Zustelltiefe je Konturpass (mm)" => "outline_pass_depth_mm", "NC-Validierung Toleranz (mm)" => "nc_validation_tolerance_mm", _ => null };
                heading.Children.Add(new TextBlock { Text = $"{label} ({bounds}) · {(key is null ? "geplant – ohne Wirkung" : key is "isolation_contour_count" or "isolation_passes_per_side" or "isolation_radial_step_mm" or "isolation_finish_allowance_mm" or "isolation_finish_repeats" or "pocket_explicit_polygon_only" or "pocket_overlap_percent" or "pocket_max_depth_mm" or "sacrificial_copper_min_area_mm2" ? "aktiv · NC nur Review; keine Maschinenfreigabe" : key is "review_estimates_by_operation" ? "aktiv · nur Darstellung; NC und Gesamtzeit unverändert" : key is "nc_validation_tolerance_mm" ? "aktiv · nur Diagnose nahe Kupfer; feste Kollisionsgrenze unverändert, keine Maschinenfreigabe" : key is "outline_pass_depth_mm" ? "aktiv · abweichender Wert: mehrstufige Kontur-NC nur Review; Aufspannung und Kupferabstand unqualifiziert" : key is "outline_feed_mm_min" or "drill_feed_z_mm_min" ? "aktiv · Standard: bisheriger Vorschub; abweichender Wert überschreibt NC" : key is "finish_feed_xy_mm_min" ? "aktiv · nur zweites Werkzeug; Standard: unveränderte NC" : key is "spindle_spinup_s" ? "aktiv · G4 P Zeitverzögerung, keine Drehzahl-Rückmeldung; nur NC-Review" : key is "fixture_obstacle_allowance_xy_mm" ? "aktiv · nur bei gemessener Aufspannung; Jog-Reihenfolge, keine Maschinenfreigabe" : key is "drill_peck_depth_mm" or "drill_retract_above_surface_mm" ? "aktiv · ausschließlich NC-Review; Maschine und Aufspannung nicht qualifiziert" : "aktiv · UV-Ausgabe")}", TextWrapping = TextWrapping.Wrap, MaxWidth = 330 });
                var row = new StackPanel { Tag = tier, Margin = new Thickness(0, 4, 0, 4) };
                System.Windows.Automation.AutomationProperties.SetAutomationId(row, key ?? (label == "Rampenwinkel (°; Eintrittsfreigabe erforderlich)" ? "ramp_angle_deg" : "tool_change_confirmation"));
                row.Children.Add(heading);
                if (key is "uv_flip_x" or "pocket_explicit_polygon_only" or "review_estimates_by_operation")
                {
                    var toggle = new CheckBox { IsChecked = plannedValues.TryGetValue(key, out var saved) ? saved == "true" : false, Content = key == "uv_flip_x" ? "X spiegeln" : key == "review_estimates_by_operation" ? "Nach Arbeitsgang gruppieren" : "Explizite Zielpolygone räumen (NC nur Review; Maschinenstart gesperrt)" };
                    toggle.Checked += (_, _) => { plannedValues.SetBoolean(key, true); plannedValues.Save(plannedValuesPath); };
                    toggle.Unchecked += (_, _) => { plannedValues.SetBoolean(key, false); plannedValues.Save(plannedValuesPath); };
                    activeSwitches[key] = toggle;
                    row.Children.Add(toggle);
                }
                else
                {
                    var box = new TextBox { Text = key is null ? defaultValue : plannedValues.TryGetValue(key, out var saved) ? saved : defaultValue,
                        IsEnabled = key is not null, ToolTip = key is null ? $"{bounds}; geplant – ohne Wirkung; nicht in CAM-Anfrage oder NC" : $"{bounds}; aktiv" };
                    if (key is not null)
                    {
                        activeSettings[key] = box;
                        var settingKey = key;
                        box.LostFocus += (_, _) =>
                        {
                            var limits = settingKey switch {
                                "isolation_contour_count" => (1d, 8d),
                                "isolation_passes_per_side" => (1d, 8d), "isolation_radial_step_mm" => (.01d, 2d),
                                "isolation_finish_allowance_mm" => (0d, .3d), "isolation_finish_repeats" => (0d, 2d),
                                "pocket_overlap_percent" => (10d, 80d), "pocket_max_depth_mm" => (.01d, .5d),
                                "sacrificial_copper_min_area_mm2" => (0d, 1000000d),
                                "outline_feed_mm_min" => (settingsContract.Require(settingKey).Min!.Value, settingsContract.Require(settingKey).Max!.Value), "drill_feed_z_mm_min" => (settingsContract.Require(settingKey).Min!.Value, settingsContract.Require(settingKey).Max!.Value),
                                "finish_feed_xy_mm_min" => (1d, 750d), "fine_optimizer_max_contour_points" => (3d, 1024d), "spindle_spinup_s" => (0d, 15d), "fixture_obstacle_allowance_xy_mm" => (0d, 5d),
                                "uv_pad_clearance_mm" => (0d, 2d), "drill_peck_depth_mm" => (0d, 2d),
                                "drill_retract_above_surface_mm" => (.5d, 10d), "outline_pass_depth_mm" => (.02d, 1d), "nc_validation_tolerance_mm" => (.001d, .1d), _ => (0d, 15d) };
                            try { plannedValues.SetNumber(settingKey, box.Text, limits.Item1, limits.Item2); plannedValues.Save(plannedValuesPath); }
                            catch (ArgumentOutOfRangeException) { /* Preserve invalid input for Prepare validation. */ }
                        };
                    }
                    row.Children.Add(box);
                }
                content.Children.Add(row);
            }
            PlannedSettingsHost.Children.Add(new Expander { Header = title, Content = content, IsExpanded = true, Margin = new Thickness(0, 3, 0, 3) });
        }
    }

    private IEnumerable<FrameworkElement> SettingsModeEntries()
    {
        foreach (var name in new[] { "Thickness", "Diameter", "CutDepth", "Feed", "SafeZ", "OutlineTabCount", "OutlineTabWidth", "DiameterTolerance", "CopperClearance", "PixelSize", "Exposure", "BracketX", "BracketY", "StockOffsetX", "StockOffsetY", "StockWidth", "StockHeight", "TravelX", "TravelY" })
            yield return (FrameworkElement)FindName(name + "Setting");
    }
    private void Theme_Click(object sender, RoutedEventArgs e)
    {
        App.ApplyTheme(ReferenceEquals(sender, CyberpunkThemeItem) ? "Cyberpunk" : "Baseline");
        PrepareCanvas.RefreshChrome();
        PreviewCanvas.RefreshChrome();
        RefreshThemeMenu();
    }
    private void RefreshThemeMenu()
    {
        BaselineThemeItem.IsChecked = App.CurrentTheme == "Baseline";
        CyberpunkThemeItem.IsChecked = App.CurrentTheme == "Cyberpunk";
    }
    private void MinimizeWindow_Click(object sender, RoutedEventArgs e) => WindowState = WindowState.Minimized;
    private void MaximizeWindow_Click(object sender, RoutedEventArgs e) => WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;
    private void CloseWindow_Click(object sender, RoutedEventArgs e) => Close();

    public MainWindow()
    {
        InitializeComponent();
        AlternativePreviewMode.IsChecked = !File.Exists(alternativePreviewModePath) || File.ReadAllText(alternativePreviewModePath).Trim() != "0";
        RefreshThemeMenu();
        plannedValues = PlannedSettingValues.Load(plannedValuesPath);
        if (plannedValues.TryGetValue("pocket_candidate_min_area_mm2", out var storedPocketArea)) PocketMinimumArea.Text = storedPocketArea;
        if (plannedValues.TryGetValue("pocket_pattern_index", out var storedPattern) && int.TryParse(storedPattern, out var patternIndex) && patternIndex is >= 0 and <= 1) PocketPattern.SelectedIndex = patternIndex;
        BuildPlannedSettings();
        SettingsMode.SelectedIndex = File.Exists(settingsModePath) && int.TryParse(File.ReadAllText(settingsModePath), out var savedMode) && savedMode is >= 0 and <= 2 ? savedMode : 0;
        Loaded += (_, _) => SettingsMode_Changed(SettingsMode, null!);
        gapToastTimer.Tick += (_, _) => HideGapToast();
        try
        {
            calibratedFixture = fixtureStore.Load();
            if (calibratedFixture is { } f)
            {
                var boxes = new[] { BracketX, BracketY, StockOffsetX, StockOffsetY, StockWidth, StockHeight, TravelX, TravelY };
                var values = new[] { f.BracketMachineX, f.BracketMachineY, f.StockOffsetX, f.StockOffsetY, f.StockWidth, f.StockHeight, f.TravelX, f.TravelY };
                for (var i = 0; i < boxes.Length; i++) boxes[i].Text = values[i].ToString("G17", CultureInfo.InvariantCulture);
                PreviewCanvas.Fixture = f; PrepareCanvas.Fixture = f;
                FixtureStatus.Text = "Gespeicherte Kalibrierung geladen; Maße vor Verwendung erneut prüfen.";
            }
        }
        catch (Exception ex) { FixtureStatus.Text = "Kalibrierung ungültig: " + ex.Message; }
        foreach (var box in new[] { BracketX, BracketY, StockOffsetX, StockOffsetY, StockWidth, StockHeight, TravelX, TravelY })
            box.TextChanged += (_, _) => { calibratedFixture = null; PreviewCanvas.Fixture = null; PrepareCanvas.Fixture = null; FixtureStatus.Text = "Änderungen nicht geprüft · Vorbereiten gesperrt"; };
        ToolInventory.SelectedToolChanged += (_, _) =>
        {
            if (ToolInventory.SelectedTool is not { } tool) { RefreshGuideTool(); return; }
            Diameter.Text = tool.DiameterMm.ToString("G17", CultureInfo.InvariantCulture);
            ValidationLabel.Text = $"{tool.Id}: Ø {tool.DiameterMm:G} mm übernommen.";
            RefreshGuideTool();
        };
        Diameter.TextChanged += (_, _) => RefreshGuideTool();
        DiameterTolerance.TextChanged += (_, _) => RefreshGuideTool();
        CopperClearance.TextChanged += (_, _) => RefreshGuideTool();
        NcMotion.BoardCanvas = PreviewCanvas;
        PreviewCanvas.ViewportChanged += (_, _) => NcMotion.InvalidateVisual();
        PreviewLegend.LayersChanged += Layer_Changed;
        PrepareLegend.LayersChanged += Layer_Changed;
        PreviewLegend.HideGeneratedLayers();
        // Review starts with serialized NC only; UV Gerber remains available via its toggle.
        PreviewLegend.UvVisible = false;
        PreviewLegend.ApplyTo(PreviewCanvas);
        PrepareLegend.ApplyTo(PrepareCanvas);
        foreach (var combo in new[] { MaterialProfile, ToolProfile, UvProfile }) { combo.Items.Add("Standard (manuelle Parameter)"); combo.SelectedIndex = 0; }
    }
    private void RefreshGuideTool()
    {
        if (PreviewCanvas is null || PrepareCanvas is null || Diameter is null || DiameterTolerance is null || CopperClearance is null) return;
        double? Read(TextBox box) => double.TryParse(box.Text.Replace(',', '.'), NumberStyles.Float,
            CultureInfo.InvariantCulture, out var value) && double.IsFinite(value) ? value : null;
        var diameter = Read(Diameter);
        var tolerance = Read(DiameterTolerance);
        var clearance = Read(CopperClearance);
        var valid = diameter is > 0 and < 5 && tolerance is >= 0 and <= .5 && clearance is >= 0 and <= .5 &&
            diameter + tolerance + 2 * clearance < 5;
        PreviewCanvas.SetGuideTool(valid ? diameter : null, tolerance ?? 0, clearance ?? 0);
        PrepareCanvas.SetGuideTool(valid ? diameter : null, tolerance ?? 0, clearance ?? 0);
    }
    private void Open_Click(object sender, RoutedEventArgs e) { var picker = new OpenFileDialog { Filter = "PCB-Archiv (*.zip)|*.zip" }; if (picker.ShowDialog() == true) LoadArchive(picker.FileName); }
    private async void LoadArchive(string path)
    {
        if (operationBusy) return;
        try
        {
            await RunProgressOperationAsync("Archiv prüfen und Gerber-Vorschau laden…", async () =>
            {
            using var zip = ZipFile.OpenRead(path);
            var entries = zip.Entries.Where(x => !string.IsNullOrEmpty(x.Name)).ToArray();
            if (entries.Length == 0) throw new InvalidDataException("Archiv ist leer.");
            archive = path; ClearReviewTimeline(); ZipPath.Text = path;
            InventoryLabel.Text = $"{entries.Length} Dateien · " + string.Join(", ", entries.Take(5).Select(x => x.Name));
            StatusLabel.Text = "Archiv geprüft · Vorschau wird vorbereitet; keine Maschinenverbindung.";
            var temp = Path.Combine(Path.GetTempPath(), "pcb-preview-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(temp);
            try
            {
                await Task.Run(() =>
                {
                    for (var i = 0; i < entries.Length; i++)
                    {
                        var entry = entries[i];
                        var destination = Path.GetFullPath(Path.Combine(temp, entry.FullName));
                        if (!destination.StartsWith(Path.GetFullPath(temp) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                            throw new InvalidDataException("Archiv enthält einen ungültigen Dateipfad.");
                        Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
                        entry.ExtractToFile(destination);
                        var completed = i + 1;
                        Dispatcher.BeginInvoke(() =>
                        {
                            OperationPhase.Text = $"Archiv entpacken · {completed}/{entries.Length} Dateien";
                            OperationProgress.Value = 100.0 * completed / entries.Length;
                            OperationProgress.Visibility = Visibility.Visible;
                        });
                    }
                });
                SetOperationPhase("Gerber-Vorschau laden…");
                var python = Path.Combine(source, ".venv", "Scripts", "python.exe");
                var geometry = await GeometryBridge.ExportAsync(python, source, temp);
                if (archive == path) { sourceGeometry = geometry; ++previewGeneration; PreviewLegend.SetCutTools(Array.Empty<CutToolPath>()); PrepareLegend.SetCutTools(Array.Empty<CutToolPath>()); PreviewCanvas.SetGeometry(geometry, path); PrepareCanvas.SetGeometry(geometry, path); RefreshGuideTool(); StatusLabel.Text = "Gerber-Quellvorschau geladen · NC erst nach CAM; keine Maschinenverbindung."; }
            }
            finally { Directory.Delete(temp, true); }
            });
        }
        catch (Exception ex) { DiagnosticLog.Error("preview.load-archive", ex, "archive=[selected]"); StatusLabel.Text = "ZIP konnte nicht geöffnet werden: " + ex.Message; }
    }
    private void Window_DragOver(object sender, DragEventArgs e) { e.Effects = e.Data.GetDataPresent(DataFormats.FileDrop) && ((string[])e.Data.GetData(DataFormats.FileDrop)!).Any(x => x.EndsWith(".zip", StringComparison.OrdinalIgnoreCase)) ? DragDropEffects.Copy : DragDropEffects.None; e.Handled = true; }
    private void Window_Drop(object sender, DragEventArgs e) { if (e.Data.GetData(DataFormats.FileDrop) is string[] files && files.FirstOrDefault(x => x.EndsWith(".zip", StringComparison.OrdinalIgnoreCase)) is string path) LoadArchive(path); }
    private bool syncingLayers;
    private void Layer_Changed(object? sender, EventArgs e)
    {
        if (syncingLayers) return;
        syncingLayers = true;
        try
        {
            // Visibility belongs to each tab; only ordering, sides and appearance are shared.
            var source = sender == PrepareLegend ? PrepareLegend : PreviewLegend;
            var target = source == PrepareLegend ? PreviewLegend : PrepareLegend;
            target.CopyLayoutFrom(source);
            PreviewLegend.ApplyTo(PreviewCanvas);
            PrepareLegend.ApplyTo(PrepareCanvas);
            NcMotion.SelectedSide = PreviewCanvas.SelectedSide == "none" ? "front" : PreviewCanvas.SelectedSide;
            if (reviewTimeline is not null) NcMotion.Seek(Math.Min((int)NcScrubber.Value, reviewTimeline.Count));
        }
        finally { syncingLayers = false; }
    }
    private void ResetView_Click(object sender, RoutedEventArgs e) { PreviewCanvas.Reset(); PrepareCanvas.Reset(); }
    private void ImportTools_Click(object sender, RoutedEventArgs e) { DeviceProfiles.ImportInventory(); }
    private void ExportTools_Click(object sender, RoutedEventArgs e) => DeviceProfiles.ExportInventory();
    private void ImportSettings_Click(object sender, RoutedEventArgs e)
    {
        var dialog = new Microsoft.Win32.OpenFileDialog { Filter = "PCB Studio Einstellungen (*.json)|*.json" };
        if (dialog.ShowDialog(this) != true) return;
        try
        {
            var candidate = PlannedSettingValues.ImportProfile(File.ReadAllText(dialog.FileName), settingsContract);
            candidate.Save(plannedValuesPath);
            plannedValues = candidate;
            activeSettings.Clear();
            activeSwitches.Clear();
            PlannedSettingsHost.Children.Clear();
            BuildPlannedSettings();
            SettingsMode_Changed(SettingsMode, null!);
            StatusLabel.Text = "Einstellungsprofil importiert · Maschinenstart bleibt gesperrt.";
        }
        catch (Exception ex) when (ex is IOException or System.Text.Json.JsonException or ArgumentException or InvalidOperationException)
        { StatusLabel.Text = $"Einstellungsprofil abgelehnt: {ex.Message}"; }
    }
    private void ExportSettings_Click(object sender, RoutedEventArgs e)
    {
        var dialog = new Microsoft.Win32.SaveFileDialog { Filter = "PCB Studio Einstellungen (*.json)|*.json", FileName = "pcb-studio-settings.json" };
        if (dialog.ShowDialog(this) != true) return;
        try { File.WriteAllText(dialog.FileName, plannedValues.ExportProfile(settingsContract)); StatusLabel.Text = "Einstellungsprofil exportiert."; }
        catch (IOException ex) { StatusLabel.Text = $"Export fehlgeschlagen: {ex.Message}"; }
    }
    private void Exit_Click(object sender, RoutedEventArgs e) => Close();
    private void Profiles_Click(object sender, RoutedEventArgs e) { var directory = Path.Combine(source, "profiles"); if (Directory.Exists(directory)) Process.Start(new ProcessStartInfo(directory) { UseShellExecute = true }); else StatusLabel.Text = "Kein Profilordner vorhanden; Standardparameter verwenden."; }
    private void Profile_Changed(object sender, SelectionChangedEventArgs e) { if (ValidationLabel is not null) ValidationLabel.Text = "Profil gewählt."; }
    private static double Number(TextBox box, double min, double max, string name)
    {
        if (!double.TryParse(box.Text.Replace(',', '.'), NumberStyles.Float, CultureInfo.InvariantCulture, out var value) || !double.IsFinite(value) || value < min || value > max) throw new ArgumentOutOfRangeException(name, $"{name}: Wert muss zwischen {min} und {max} liegen.");
        return value;
    }
    private PreviewGeometry? sourceGeometry;
    private long previewGeneration;
    private long displayedPreviewSequence;
    private PreviewGeometry? sourceBeforeCam;
    private string? sourceBeforeCamArchive;
    private PreviewGeometry? displayedBeforeCam;
    private IReadOnlyList<CutToolPath> toolsBeforeCam = Array.Empty<CutToolPath>();

    private void ApplyCamGeometry(PreviewGeometry geometry, string archiveKey, string json, int millCount)
    {
        var tools = GeneratedCutIntegration.Map(geometry, json, millCount);
        PreviewCanvas.SetGeometry(geometry, archiveKey); PrepareCanvas.SetGeometry(geometry, archiveKey);
        PreviewLegend.SetCutTools(tools); PrepareLegend.SetCutTools(tools);
        PreviewLegend.ApplyTo(PreviewCanvas); PrepareLegend.ApplyTo(PrepareCanvas);
        RefreshGuideTool();
    }

    private async Task ShowPartialPreviewAsync(CamPreview preview, long generation, string archiveKey)
    {
        try
        {
            var prepared = await Task.Run(async () =>
            {
                var info = new FileInfo(preview.Path);
                if (info.LinkTarget is not null || info.Length is <= 0 or > 100_000_000) return null;
                var json = preview.SnapshotJson ?? await File.ReadAllTextAsync(preview.Path);
                using var document = System.Text.Json.JsonDocument.Parse(json);
                var root = document.RootElement;
                if (root.GetProperty("preview_stage").GetString() != "partial" ||
                    root.GetProperty("partial_stage").GetString() != preview.Stage ||
                    root.GetProperty("sequence").GetInt64() != preview.Sequence) return null;
                return GeometryBridge.Parse(json);
            });
            if (prepared is null) return;
            var geometry = prepared;
            if (geometry.Layers.Any(layer =>
                    (layer.Key is "cut" or "isolation" or "rapid" or "outline_cut" or "back_cut" or "back_isolation" or "back_rapid") && layer.Value.Count > 0)) return;
            if (preview.Stage == "copper" && geometry.DraftPaths?.Values.Any(paths => paths.Count > 0) == true) return;
            if (preview.Stage == "rough" && geometry.DraftPaths?.Keys.Any(key => key.EndsWith("fine", StringComparison.Ordinal)) == true) return;
            if (generation != previewGeneration || archive != archiveKey || preview.Sequence <= displayedPreviewSequence) return;
            // Partial contours are drafts, not verified NC toolpaths.
            PreviewCanvas.SetGeometry(geometry, archiveKey); PrepareCanvas.SetGeometry(geometry, archiveKey);
            PreviewLegend.SetCutTools(Array.Empty<CutToolPath>()); PrepareLegend.SetCutTools(Array.Empty<CutToolPath>());
            PreviewLegend.ApplyTo(PreviewCanvas); PrepareLegend.ApplyTo(PrepareCanvas);
            RefreshGuideTool();
            displayedPreviewSequence = preview.Sequence;
            StatusLabel.Text = geometry.ActiveCandidate is { } candidate
                ? $"Feinkonturen auf Zugang prüfen · {candidate.CheckedCount} geprüft · {(candidate.State == "rejected" ? "verworfen" : "in Prüfung")} · Entwurf, keine NC · keine Maschinenfreigabe."
                : $"Vorläufige Vorschau · {preview.Stage}: " +
                    (preview.Stage == "copper" ? "Kupfer gültig; NC noch nicht geprüft" : "Entwurf – ungeprüft, keine NC") +
                    " · keine Maschinenfreigabe.";
        }
        catch (Exception ex) when (ex is IOException or System.Text.Json.JsonException or InvalidDataException or KeyNotFoundException or ArgumentException)
        {
            DiagnosticLog.Error("cam.partial-preview", ex, "invalid interim snapshot");
        }
    }

    private async Task DrainPartialPreviewsAsync(PreviewMailbox mailbox, long generation, string archiveKey, CancellationToken token)
    {
        while (!token.IsCancellationRequested)
        {
            await Task.Delay(120, token);
            var preview = mailbox.Take();
            if (preview is not null) await ShowPartialPreviewAsync(preview, generation, archiveKey);
        }
    }

    private void SavePocketPlanning_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var minimum = Number(PocketMinimumArea, .01, 1_000_000, "Pocket-Mindestfläche");
            if (PocketPattern.SelectedIndex is < 0 or > 1) throw new InvalidOperationException("Fräsrichtung auswählen.");
            plannedValues.SetNumber("pocket_candidate_min_area_mm2", minimum.ToString("R", CultureInfo.InvariantCulture), .01, 1_000_000);
            plannedValues.SetNumber("pocket_pattern_index", PocketPattern.SelectedIndex.ToString(CultureInfo.InvariantCulture), 0, 1);
            plannedValues.Save(plannedValuesPath);
            PocketCandidateStatus.Text = "Planung gespeichert; Auswahl erneut prüfen.";
            ConfirmPocketCandidates.IsChecked = false;
            reviewedPocketSignature = null;
        }
        catch (ArgumentException ex) { PocketCandidateStatus.Text = ex.Message; }
        catch (InvalidOperationException ex) { PocketCandidateStatus.Text = ex.Message; }
    }

    private string? reviewedPocketSignature;
    private string? discoveredArchiveSignature;

    private async void ReviewPocketCandidates_Click(object sender, RoutedEventArgs e)
        => await ReviewPocketCandidatesAsync();

    private async Task ReviewPocketCandidatesAsync()
    {
        ConfirmPocketCandidates.IsChecked = false;
        ConfirmPocketCandidates.IsEnabled = false;
        reviewedPocketSignature = null;
        try
        {
            var minimum = Number(PocketMinimumArea, .01, 1_000_000, "Pocket-Mindestfläche");
            if (archive is null) throw new InvalidOperationException("Gerber-ZIP auswählen.");
            PocketCandidateList.ItemsSource = null;
            discoveredArchiveSignature = null;
            reviewedPocketSignature = null;
            var mills = ToolInventory.SelectedMills.OrderByDescending(m => m.DiameterMm).ToArray();
            if (mills.Length == 0) throw new InvalidOperationException("Fräser auswählen.");
            PocketCandidateStatus.Text = "Gerber-Kandidaten werden im Hintergrund geprüft…";
            var candidates = await PocketDiscovery.DiscoverAsync(Path.Combine(source, ".venv", "Scripts", "python.exe"),
                            Path.Combine(PocketDiscoverySource, "pcb_cam_mask.py"), archive, mills[0].DiameterMm, minimum);
            PocketCandidateList.ItemsSource = candidates;
            PocketCandidateStatus.Text = candidates.Count == 0 ? "Keine eingeschlossenen, werkzeuggeeigneten Kandidaten." :
                $"{candidates.Count} Kandidaten; Teilmenge auswählen und ausdrücklich bestätigen. Keine automatische Räumung.";
            if (candidates.Count == 0) return;
            discoveredArchiveSignature = PocketReviewSignature(archive, minimum);
            ConfirmPocketCandidates.IsEnabled = true;
        }
        catch (Exception ex) when (ex is IOException or System.Text.Json.JsonException or InvalidDataException or ArgumentException or InvalidOperationException or System.ComponentModel.Win32Exception)
        {
            PocketCandidateStatus.Text = "Kandidatenprüfung fehlgeschlagen: " + ex.Message;
        }
    }

    private static string PocketReviewSignature(string path, double minimum) =>
        Path.GetFullPath(path) + "|" + Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(path))) + "|" + minimum.ToString("R", CultureInfo.InvariantCulture);

    private void AttestEmptyPocketFixture_Click(object sender, RoutedEventArgs e)
    {
        if (AttestEmptyPocketFixture.IsChecked != true) return;
        var path = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "PCBStudio", "pocket-fixture-attested-" + Guid.NewGuid().ToString("N") + ".json");
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, "{\"polygons_mm\":[]}");
        PocketFixturePath.Text = path;
        AttestEmptyPocketFixture.IsChecked = false;
        PocketCandidateStatus.Text = "Leeres Hindernisinventar nach ausdrücklicher Prüfung erstellt; keine Maschinenfreigabe.";
    }

    private void ChooseLargeAreaTargets_Click(object sender, RoutedEventArgs e)
    {
        var picker = new OpenFileDialog { Filter = "Review-Ziele (*.json)|*.json" };
        if (picker.ShowDialog() == true) LargeAreaTargetsPath.Text = picker.FileName;
    }

    private void DisablePocketAndPrepare_Click(object sender, RoutedEventArgs e)
    {
        if (operationBusy || activeSwitches["pocket_explicit_polygon_only"].IsChecked != true) return;
        activeSwitches["pocket_explicit_polygon_only"].IsChecked = false; // Explicit user choice persists via toggle handler.
        HideGapToast();
        Prepare_Click(sender, e);
    }

    private async void Prepare_Click(object sender, RoutedEventArgs e)
    {
        if (AlternativePreviewMode.IsChecked == true)
        {
            if (operationBusy) return;
            try
            {
                operationBusy = true;
                BeginAlternativeProgress();
                PrepareButton.IsEnabled = false;
                OperationProgressPanel.Visibility = Visibility.Visible;
                OperationProgress.Visibility = Visibility.Visible;
                OperationProgress.IsIndeterminate = true;
                OperationPhase.Text = "Gerber einlesen…";
                if (archive is null || sourceGeometry is null) throw new InvalidOperationException("Zuerst Gerber-Quellvorschau laden.");
                var tools = ToolInventory.SelectedMills.OrderByDescending(t => t.DiameterMm).ToArray();
                if (tools.Length == 0) throw new InvalidOperationException("Mindestens einen Fräser auswählen.");
                var settings = new AlternativePreviewSettings(tools[0].DiameterMm,
                    Number(DiameterTolerance, 0, .5, "Werkzeugdurchmesser-Toleranz"),
                    Number(CopperClearance, 0, .5, "Zusätzlicher Kupferabstand"),
                    ActiveNumber("pocket_overlap_percent", 40, 10, 80),
                    checked((int)ActiveNumber("isolation_contour_count", 1, 1, 8)),
                    Number(PocketMinimumArea, .01, 1_000_000, "Pocket-Mindestfläche"),
                    PocketPattern.SelectedIndex == 1 ? "concentric" : "snake",
                    Number(CutDepth, .01, 10, "Frästiefe"), PrepareCanvas.SelectedSide, tools,
                    Number(SafeZ, .01, 29.99, "Sicherheits-Z"), Number(Feed, .01, 750, "Vorschub"),
                    ActiveNumber("pocket_max_depth_mm", .1, .01, .5),
                    ActiveNumber("sacrificial_copper_min_area_mm2", 0, 0, 1_000_000));
                ObserveAlternativePreviewSettings?.Invoke(settings);
                ClearReviewTimeline();
                ++previewGeneration;
                PreviewLegend.SetCutTools(Array.Empty<CutToolPath>());
                PrepareLegend.SetCutTools(Array.Empty<CutToolPath>());
                var reviewOutput = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
                    "PCB Studio Outputs", "alternative-review-" + DateTime.UtcNow.ToString("yyyyMMdd-HHmmss-fff", CultureInfo.InvariantCulture) + ".json");
                Directory.CreateDirectory(Path.GetDirectoryName(reviewOutput)!);
                var vectors = RequestAlternativePreviewVectors is null
                    ? await Task.Run(() => AlternativePreviewBridge.GenerateAsync(
                        Path.Combine(source, ".venv", "Scripts", "python.exe"), source, archive,
                        reviewOutput, settings, ReportAlternativeProgress))
                    : await RequestAlternativePreviewVectors(archive, settings);
                if (vectors is null) throw new InvalidDataException("Keine Offline-NC berechnet.");
                OperationPhase.Text = "NC-Anweisungen prüfen…";
                Console.WriteLine("alternative stage vectors ready " + System.Diagnostics.Stopwatch.GetTimestamp());
                OperationProgress.IsIndeterminate = true;
                var offlineTimeline = await Task.Run(() => NcTimeline.FromOfflineFiles(vectors.NcFiles ??
                    throw new InvalidDataException("Offline-NC fehlt"), settings.ToolDiameterMm));
                var stageClock = System.Diagnostics.Stopwatch.StartNew();
                ShowOfflineNc(vectors.NcFiles);
                Console.WriteLine("alternative stage ShowOfflineNc " + stageClock.Elapsed);
                var preview = AlternativePreviewBridge.Apply(sourceGeometry, vectors);
                PreviewCanvas.SetGeometry(preview, archive);
                Console.WriteLine("alternative stage PreviewCanvas " + stageClock.Elapsed);
                PrepareCanvas.SetGeometry(preview, archive);
                Console.WriteLine("alternative stage PrepareCanvas " + stageClock.Elapsed);
                PreviewLegend.ApplyTo(PreviewCanvas);
                PrepareLegend.ApplyTo(PrepareCanvas);
                reviewTimeline = offlineTimeline;
                offlineReview = true;
                NcMotion.OriginX = NcMotion.OriginY = 0;
                NcMotion.ToolDiameterMm = settings.ToolDiameterMm;
                OperationPhase.Text = "NC-Puffer wird im Hintergrund aufgebaut…";
                await Task.Yield();
                NcMotion.SetTimeline(offlineTimeline);
                NcScrubber.Maximum = offlineTimeline.Count;
                NcScrubber.IsEnabled = offlineTimeline.Count > 0;
                RenderNcMarkers();
                OperationPhase.Text = "NC-Puffer wird im Hintergrund aufgebaut…";
                await NcMotion.WaitForBufferReadyAsync(offlineTimeline);
                Console.WriteLine("alternative stage NcMotion " + stageClock.Elapsed);
                Console.WriteLine("alternative stage markers " + stageClock.Elapsed);
                NcScrubber.Value = offlineTimeline.Count;
                NcScrubber_Changed(this, new RoutedPropertyChangedEventArgs<double>(0, NcScrubber.Value));
                StartWorkButton.IsEnabled = false;
                StartWorkReason.Text = "Gesperrt: ungeprüfte Offline-NC; keine Maschinenfreigabe.";
                MainTabs.SelectedItem = ReviewTab;
                ValidationLabel.Text = StatusLabel.Text = "Invertierte Planung: UNGEPRÜFTE Offline-NC, NICHT AUSFÜHREN. " +
                    "Review: " + reviewOutput + " · " + string.Join(" · ", vectors.NcFiles?.Values ?? (IEnumerable<string>)Array.Empty<string>());
                OperationProgress.IsIndeterminate = false;
                OperationProgress.Value = 100;
            }
            catch (Exception ex) { ValidationLabel.Text = StatusLabel.Text = "Vorschau fehlgeschlagen: " + ex.Message; }
            finally { EndAlternativeProgress(); operationBusy = false; PrepareButton.IsEnabled = true; OperationProgressPanel.Visibility = Visibility.Collapsed; }
            return;
        }
        if (operationBusy) return;
        try
        {
            await RunProgressOperationAsync("Parameter prüfen…", async () =>
            {
            if (calibratedFixture is null) throw new InvalidOperationException("Kalibrierte L-Anlage und Arbeitsfläche erforderlich; Maße prüfen und speichern.");
            calibratedFixture.Validate();
            if (archive is null) throw new InvalidOperationException("Zuerst ein ZIP-Archiv auswählen.");
            var safe = Number(SafeZ, .01, 29.99, "Sicherheits-Z"); var feed = Number(Feed, .01, 750, "Vorschub");
            var thickness = Number(Thickness, .1, 10, "Materialstärke"); var diameter = Number(Diameter, .01, 4.99, "Werkzeugdurchmesser");
            var tolerance = Number(DiameterTolerance, 0, .5, "Werkzeugdurchmesser-Toleranz");
            var clearance = Number(CopperClearance, 0, .5, "Zusätzlicher Kupferabstand");
            if (!int.TryParse(OutlineTabCount.Text, NumberStyles.Integer, CultureInfo.InvariantCulture, out var tabCount) || tabCount < 0 || tabCount > 24)
                throw new ArgumentOutOfRangeException(nameof(OutlineTabCount), "Haltelaschen-Anzahl muss zwischen 0 und 24 liegen.");
            var tabWidth = Number(OutlineTabWidth, .1, 20, "Haltelaschen-Breite");
            // The pickers identify selected profiles; CAM stages run wide rough to narrow fine.
            var mills = ToolInventory.SelectedMills.OrderByDescending(x => x.DiameterMm).ToArray();
            if (mills.Length is < 1 or > 5 || ToolInventory.MillRowCount != mills.Length) throw new InvalidOperationException("Ein bis fünf unterschiedliche Fräser auswählen; alle Reihen müssen belegt sein.");
            if (!mills[0].Plungeable) throw new InvalidOperationException("Grober Fräser muss eintauchfähig sein; feiner nicht eintauchfähiger Fräser nur mit geprüftem seitlichem Einstieg für jede Kontur.");
            diameter = mills[0].DiameterMm;
            if (diameter + tolerance + 2 * clearance >= 5)
                throw new ArgumentOutOfRangeException(nameof(Diameter), "Effektive Isolationsbreite muss unter 5 mm liegen.");
            var cut = Number(CutDepth, .01, 10, "Frästiefe"); var exposure = Number(Exposure, .01, 120, "Belichtung"); Number(PixelSize, 10, 500, "Pixelgröße");
            var isolationPasses = ActiveNumber("isolation_passes_per_side", 1, 1, 8);
            var isolationStep = ActiveNumber("isolation_radial_step_mm", .15, .01, 2);
            var isolationAllowance = ActiveNumber("isolation_finish_allowance_mm", 0, 0, .3);
            var isolationRepeats = ActiveNumber("isolation_finish_repeats", 0, 0, 2);
            if (isolationPasses != Math.Truncate(isolationPasses) || isolationRepeats != Math.Truncate(isolationRepeats)) throw new ArgumentOutOfRangeException("Isolation counts must be integers");
            if ((isolationPasses != 1 || isolationAllowance != 0 || isolationRepeats != 0) && mills.Length != 1) throw new InvalidOperationException("Zusätzliche Isolationsbahnen erfordern genau einen Fräser.");
            var minimumPocketArea = Number(PocketMinimumArea, .01, 1_000_000, "Pocket-Mindestfläche");
            if (PocketPattern.SelectedIndex is < 0 or > 1) throw new InvalidOperationException("Fräsrichtung muss Gerade oder Konzentrisch sein.");
            var pocketClear = activeSwitches["pocket_explicit_polygon_only"].IsChecked == true;
            if (pocketClear && (PocketCandidateList.ItemsSource is null || discoveredArchiveSignature != PocketReviewSignature(archive, minimumPocketArea)))
            {
                await ReviewPocketCandidatesAsync();
                var warning = PocketCandidateList.ItemsSource is null
                    ? "Räumung nicht gestartet: " + PocketCandidateStatus.Text + " Räumung ausdrücklich deaktivieren und normal vorbereiten."
                    : PocketCandidateList.Items.Count == 0
                        ? "Räumung nicht gestartet: Keine geeigneten Kandidaten gefunden; Räumung ausdrücklich deaktivieren und normal vorbereiten."
                        : "Räumung nicht gestartet: Gerber-Kandidaten auswählen und bestätigen; Aufspannung in Maschinen-XY für Werkstück, Klemmen, Halter und L-Anlage prüfen.";
                ValidationLabel.Text = warning; StatusLabel.Text = warning;
                ShowGapToast(warning, ToastSeverity.Error);
                DisablePocketAndPrepareButton.Visibility = Visibility.Visible;
                return;
            }
            if (pocketClear && PocketCandidateList.ItemsSource is not null)
            {
                if (archive is null || ConfirmPocketCandidates.IsChecked != true ||
                    discoveredArchiveSignature != PocketReviewSignature(archive, minimumPocketArea))
                    throw new InvalidOperationException("Gerber-Kandidaten erneut prüfen und bestätigen.");
                var selected = PocketCandidateList.SelectedItems.Cast<PocketDiscoveredCandidate>().ToArray();
                if (selected.Length == 0) throw new InvalidOperationException("Mindestens einen Kandidaten auswählen.");
                var targetPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "PCBStudio", "pocket-targets-" + Guid.NewGuid().ToString("N") + ".json");
                Directory.CreateDirectory(Path.GetDirectoryName(targetPath)!);
                PocketDiscovery.WriteSelected(targetPath, selected);
                LargeAreaTargetsPath.Text = targetPath;
                reviewedPocketSignature = PocketReviewSignature(targetPath, minimumPocketArea);
            }
            if (pocketClear && !string.IsNullOrWhiteSpace(LargeAreaTargetsPath.Text) &&
                (ConfirmPocketCandidates.IsChecked != true || reviewedPocketSignature != PocketReviewSignature(LargeAreaTargetsPath.Text.Trim(), minimumPocketArea)))
                throw new InvalidOperationException("Pocket-Kandidaten erneut prüfen und ausdrücklich bestätigen; Datei oder Mindestfläche wurde geändert.");
            var pocketOverlap = ActiveNumber("pocket_overlap_percent", 40, 10, 80);
            var pocketDepth = ActiveNumber("pocket_max_depth_mm", .1, .01, .5);
            if (pocketClear && string.IsNullOrWhiteSpace(PocketFixturePath.Text))
            {
                var warning = "Räumung nicht gestartet: Aufspannung prüfen: alle Klemmen und L-Anlage als gemessene Hindernisse erfassen oder ausdrücklich bestätigen, dass keine Hindernisse im Räumbereich liegen.";
                ValidationLabel.Text = warning; StatusLabel.Text = warning;
                ShowGapToast(warning, ToastSeverity.Error);
                DisablePocketAndPrepareButton.Visibility = Visibility.Visible;
                return;
            }
            var outlineFeed = ActiveNumber("outline_feed_mm_min", 220, 1, 750);
            var outlinePassDepth = ActiveNumber("outline_pass_depth_mm", .2, .02, 1);
            var drillFeed = ActiveNumber("drill_feed_z_mm_min", 40, 1, 500);
            var finishFeed = ActiveNumber("finish_feed_xy_mm_min", 100, 1, 750);
            var finePointLimit = ActiveNumber("fine_optimizer_max_contour_points", 512, 3, 1024);
            if (finePointLimit != Math.Truncate(finePointLimit) || finePointLimit != 512 && mills.Length != 2)
                throw new InvalidOperationException("Feinkontur-Punktgrenze erfordert zwei Fräser und eine ganze Zahl.");
            // A finish feed belongs only to a two-mill stage. Persisted expert
            // settings must not make an otherwise valid one-mill review fail.
            var applicableFinishFeed = mills.Length == 2 && finishFeed != 100 ? finishFeed : (double?)null;
            var spindleSpinup = ActiveNumber("spindle_spinup_s", 0, 0, 15);
            var fixtureAllowance = ActiveNumber("fixture_obstacle_allowance_xy_mm", 0, 0, 5);
            if (fixtureAllowance > 0 && string.IsNullOrWhiteSpace(JogFixturePath.Text))
                throw new InvalidOperationException("Aufspann-Hindernisabstand erfordert eine gemessene Aufspann-Datei.");
            var peck = ActiveNumber("drill_peck_depth_mm", 0, 0, 2);
            if (peck > 0 && peck < .001) throw new ArgumentOutOfRangeException("drill_peck_depth_mm", "Peck-Tiefe: 0 oder 0,001–2 mm.");
            var retract = ActiveNumber("drill_retract_above_surface_mm", 2, .5, 10);
            if (retract != 2 && (peck == 0 || retract < safe))
                throw new ArgumentOutOfRangeException("drill_retract_above_surface_mm", "Bohr-Rückzug erfordert Peck und mindestens Sicherheits-Z.");
            var ncDiagnosticTolerance = ActiveNumber("nc_validation_tolerance_mm", .01, .001, .1);
            var uvPad = ActiveNumber("uv_pad_clearance_mm", 0, 0, 2);
            var maskMargin = ActiveNumber("uv_mask_margin_mm", 2, 0, 15);
            var uvFlip = activeSwitches["uv_flip_x"].IsChecked == true;
            var python = Path.Combine(source, ".venv", "Scripts", "python.exe");
            var script = Path.Combine(source, "pcb_cam_mask.py");
            MainTabs.SelectedItem = ReviewTab;
            SetOperationPhase("UVtools prüfen…");
            var uvtools = await UvtoolsResolver.ResolveAsync(python, source);
            var output = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "PCB Studio Outputs", DateTime.Now.ToString("yyyyMMdd-HHmmss-fff"));
            ValidationLabel.Text = "CAM läuft…"; ClearReviewTimeline(); StatusLabel.Text = "CAM-Dienst arbeitet; keine Maschinenverbindung.";
            var preparingArchive = archive;
            var request = new CamRequest(1, preparingArchive, output, python, script, uvtools, ToolDiameterMm: diameter, SelectedToolId: mills[0].Id, SafeZMm: safe, CutZMm: -Math.Min(cut, thickness), DrillZMm: -Math.Min(cut, thickness), FeedMmMin: feed, ExposureSeconds: exposure, ToolDiameterToleranceMm: tolerance, CopperClearanceMm: clearance, OutlineTabCount: tabCount, OutlineTabWidthMm: tabWidth, MillPlungeable: mills[0].Plungeable, SelectedMills: mills, Fixture: calibratedFixture, JogFixtureFile: string.IsNullOrWhiteSpace(JogFixturePath.Text) ? null : JogFixturePath.Text.Trim(), LargeAreaTargetsFile: string.IsNullOrWhiteSpace(LargeAreaTargetsPath.Text) ? null : LargeAreaTargetsPath.Text.Trim(), OutlineFeedMmMin: outlineFeed == 220 ? null : outlineFeed, DrillFeedMmMin: drillFeed == 40 ? null : drillFeed, FinishFeedMmMin: applicableFinishFeed, SpindleSpinupS: spindleSpinup, FixtureObstacleAllowanceXyMm: fixtureAllowance, UvPadClearanceMm: uvPad, MaskMarginMm: maskMargin, UvFlipX: uvFlip, DrillPeckDepthMm: peck, DrillRetractAboveSurfaceMm: retract == 2 ? null : retract, OutlinePassDepthMm: outlinePassDepth == .2 ? null : outlinePassDepth, NcDiagnosticToleranceMm: ncDiagnosticTolerance, IsolationPassesPerSide: (int)isolationPasses, IsolationRadialStepMm: isolationStep, IsolationFinishAllowanceMm: isolationAllowance, IsolationFinishRepeats: (int)isolationRepeats, PocketClear: pocketClear, PocketOverlapPercent: pocketOverlap, PocketMaxDepthMm: pocketDepth, PocketFixtureFile: pocketClear ? PocketFixturePath.Text.Trim() : null, PocketStrategy: PocketPattern.SelectedIndex == 1 ? "concentric" : "straight", FineOptimizerMaxContourPoints: (int)finePointLimit);
            ObserveCamRequest?.Invoke(request);
            SetOperationPhase("CAM und UV-Maske erzeugen…");
            var generation = ++previewGeneration;
            displayedPreviewSequence = 0;
            sourceBeforeCam = sourceGeometry;
            sourceBeforeCamArchive = preparingArchive;
            displayedBeforeCam = PreviewCanvas.CurrentGeometry;
            toolsBeforeCam = PreviewCanvas.CutTools;
            var mailbox = new PreviewMailbox();
            using var previewLifetime = new CancellationTokenSource();
            var previewPump = DrainPartialPreviewsAsync(mailbox, generation, preparingArchive, previewLifetime.Token);
            CamResult result;
            try
            {
                result = await service.GenerateAsync(request, progress: new Progress<CamProgress>(ReportCamProgress),
                    previews: mailbox);
            }
            finally
            {
                previewLifetime.Cancel();
                try { await previewPump; } catch (OperationCanceledException) { }
            }
            ++previewGeneration;
            SetOperationPhase("NC und Gerber-Vorschau laden…");
            var geometry = await GeometryBridge.ExportAsync(python, source, output);
            var exportedJson = await File.ReadAllTextAsync(Path.Combine(output, "preview.geometry.json"));
            var largeAreaDescription = LargeAreaReview.Describe(exportedJson);
            if (request.LargeAreaTargetsFile is not null && largeAreaDescription.Length == 0)
                throw new InvalidDataException("Large-area review missing from generated preview");
            var generatedTools = GeneratedCutIntegration.Map(geometry, exportedJson, mills.Length);
            if (Path.GetFullPath(result.ManifestPath) != Path.GetFullPath(Path.Combine(output, "manifest.json")) || result.Outputs.Count == 0 ||
                result.Outputs.Any(artifact => !File.Exists(artifact.Path) || new FileInfo(artifact.Path).Length != artifact.SizeBytes))
                throw new InvalidDataException("CAM manifest artifacts changed before final preview");
            if (CamOmissionWarnings.HasOmissions(result.Warnings ?? Array.Empty<CamWarning>()) &&
                geometry.OmittedRegions?.Count != result.Warnings!.Where(w => w.Code == "omitted_inaccessible_regions").Sum(w => w.Count))
                throw new InvalidDataException("CAM omission preview does not match manifest; cannot disclose unmarked omitted regions");
            if (archive != preparingArchive) return;
            SetOperationPhase("Unabhängige NC-Diagnose prüfen…");
            var ncDiagnostic = await CamService.AuditNcAsync(request);
            LoadReviewTimeline(output);
            PreviewCanvas.SetGeometry(geometry, preparingArchive); PrepareCanvas.SetGeometry(geometry, preparingArchive);
            PreviewLegend.SetCutTools(generatedTools); PrepareLegend.SetCutTools(generatedTools);
            PreviewLegend.ApplyTo(PreviewCanvas); PrepareLegend.ApplyTo(PrepareCanvas);
            RefreshGuideTool();
            var inventory = ToolInventorySession.Shared.Entries;
            var gapAdvice = GapRecommendation.Describe(diameter, result.MinimumCopperIslandGapMm, tolerance, clearance,
                inventory, ToolInventory.SelectedTool?.Id);
            ValidationLabel.Text = $"CAM abgeschlossen: {result.Outputs.Count} geprüfte Artefakte · Effektive Isolationsbreite {diameter + tolerance + 2 * clearance:G} mm (Ø + Toleranz + 2 × Kupferabstand) · Blockierte Kupferspalte: {result.BlockedCopperGapCount}. {gapAdvice} {result.IsolationWarning} · {output} · {largeAreaDescription} · NC-Diagnose nahe Kupfer (≤ {ncDiagnostic.Diagnostic_Tolerance_Mm:G} mm): {ncDiagnostic.Near_Copper_Count} Bewegungen; feste Kollisionsprüfung unverändert, keine Maschinenfreigabe.";
            if (result.MinimumCopperIslandGapMm is double gap && diameter + tolerance + 2 * clearance >= gap)
                ShowGapToast(GapRecommendation.DescribeToast(diameter, result.MinimumCopperIslandGapMm, tolerance, clearance,
                    inventory, ToolInventory.SelectedTool?.Id), GapRiskSeverity);
            else if (CamOmissionWarnings.HasOmissions(result.Warnings ?? Array.Empty<CamWarning>()))
                ShowCamOmissionWarning(result.Warnings!, await File.ReadAllTextAsync(result.ManifestPath));
            StatusLabel.Text = "Gerber-/NC-Vektoren geladen · XY-Prüfansicht, keine Maschinenverbindung.";
            OperationProgress.Value = 100;
            OperationProgress.Visibility = Visibility.Visible;
            OperationPhase.Text = "CAM-Artefakte geprüft · 100 %";
            });
        }
        catch (Exception ex) { ClearReviewTimeline(); ++previewGeneration; if (archive == sourceBeforeCamArchive && (displayedBeforeCam ?? sourceBeforeCam) is PreviewGeometry previous) { PreviewCanvas.SetGeometry(previous, archive); PrepareCanvas.SetGeometry(previous, archive); PreviewLegend.SetCutTools(toolsBeforeCam); PrepareLegend.SetCutTools(toolsBeforeCam); PreviewLegend.ApplyTo(PreviewCanvas); PrepareLegend.ApplyTo(PrepareCanvas); RefreshGuideTool(); } var diagnostic = ex.ToString(); DiagnosticLog.Error("cam.prepare", ex, "phase=generate-or-preview archive=[selected]"); var presentation = CamErrorPresentation.FromDiagnostic(diagnostic); ValidationLabel.Text = presentation.Summary; StatusLabel.Text = presentation.Summary; ShowCamError(diagnostic); }
    }
}