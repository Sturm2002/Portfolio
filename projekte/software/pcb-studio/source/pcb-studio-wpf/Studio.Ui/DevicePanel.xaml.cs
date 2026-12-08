using System.Globalization;
using System.IO;
using System.IO.Ports;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;
using Studio.Core;

namespace Studio.Ui;

public partial class DevicePanel : UserControl
{
    private readonly MachineParameterStore machineStore = new(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PCBStudio", "machine-parameters"));
    private MachineParameters? machineParameters;
    private sealed record ParameterRow(string Key, string Group, string Name, string Unit, string Kind, string Desired, string Observed, string Changed);

    private void LoadMachineParameters_Click(object sender, RoutedEventArgs e)
    {
        try { machineParameters = machineStore.Load(MachineIdField.Text.Trim()); RenderMachineParameters(); MachineParameterStatus.Text = "Lokaler Cache geladen; keine Live-Verbindung."; }
        catch (Exception ex) { MachineParameterStatus.Text = "Cache abgelehnt: " + ex.Message; }
    }

    private void SaveMachineParameter_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var id = MachineIdField.Text.Trim();
            var current = machineParameters is not null && machineParameters.MachineId == id ? machineParameters : machineStore.Load(id);
            var staged = machineStore.Stage(current, ParameterKeyField.Text.Trim(), ParameterValueField.Text.Trim());
            machineStore.Save(staged);
            machineParameters = staged;
            RenderMachineParameters();
            MachineParameterStatus.Text = "Nur lokal gespeichert; EEPROM unverändert.";
        }
        catch (Exception ex) { MachineParameterStatus.Text = "Entwurf abgelehnt: " + ex.Message; }
    }

    private void RenderMachineParameters()
    {
        if (machineParameters is null) return;
        ParameterDirtyCount.Text = $"{machineParameters.Desired.Count} lokale Entwürfe";
        ParameterLastRead.Text = machineParameters.Live is null ? "Letztes Lesen: unbekannt" : "Früheres Lesen: Zeitpunkt unbekannt";
        var selected = (ParameterRows.SelectedItem as ParameterRow)?.Key ?? ParameterKeyField.Text;
        ParameterRows.ItemsSource = MachineParameterCatalog.All.Select(def => new ParameterRow(
            def.Key, def.Group, def.Name, def.Unit, def.Kind,
            machineParameters.Desired.GetValueOrDefault(def.Key) ?? "—",
            machineParameters.Live?.GetValueOrDefault(def.Key) ?? "—",
            machineParameters.Desired.TryGetValue(def.Key, out var desired) ?
                machineParameters.Live?.GetValueOrDefault(def.Key) is string observed ?
                    desired == observed ? "Historisch gleich" : "Abweichung" : "Nicht verglichen" : "Kein Entwurf")).ToList();
        ParameterRows.SelectedItem = ParameterRows.Items.Cast<ParameterRow>().FirstOrDefault(row => row.Key == selected);
        UnknownParameterPreview.Text = machineParameters.Live is null ? "Keine historische $$-Momentaufnahme." :
            string.Join(" · ", machineParameters.Live.Where(x => !MachineParameterCatalog.ByKey.ContainsKey(x.Key)).OrderBy(x => x.Key).Select(x => $"{x.Key}={x.Value}"));
        ParameterDirtyBadge.Text = machineParameters.Live is null ? "Offline-Entwurf · kein Live-Abgleich · EEPROM unbekannt" :
            machineParameters.Diff().Count > 0 ? "Abweichung zum letzten Lesen · nicht live verifiziert" : "Letztes Lesen gleich · aktuell nicht live verifiziert";
        ParameterDiffPreview.Text = machineParameters.Desired.Count == 0 ? "Keine Parameter hinterlegt." :
            string.Join("\n", machineParameters.Desired.OrderBy(x => x.Key).Select(x =>
                $"{x.Key}: gewünscht {x.Value} · zuletzt gelesen {(machineParameters.Live is not null && machineParameters.Live.TryGetValue(x.Key, out var live) ? live : "unbekannt")}"));
    }

    private void ParameterRows_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (ParameterRows.SelectedItem is not ParameterRow row) return;
        ParameterKeyField.Text = row.Key;
        ParameterDescription.Text = $"{row.Group} · {row.Name} ({row.Kind})" + (MachineParameterCatalog.ByKey[row.Key].Risky ? " · physisch prüfen" : "");
        ParameterUnit.Text = row.Unit;
        ParameterValueField.Text = row.Desired == "—" ? "" : row.Desired;
    }

    private readonly ToolInventorySession session = ToolInventorySession.Shared;
    private readonly CustomGcodeStore customGcode = new(ToolInventorySession.Shared.Store.InventoryDirectory);
    private List<ToolEntry> entries => session.Entries;
    private ToolInventoryStore store => session.Store;

    public DevicePanel() { InitializeComponent(); machineParameters = new MachineParameters(2, "default", []); RenderMachineParameters(); try { Reload(); LoadCustomGcode(); } catch (Exception ex) { ProfileStatus.Text = ex.Message; } }

    private void LoadCustomGcode()
    {
        var values = customGcode.Load();
        StartGcode.Text = values["start"];
        EndGcode.Text = values["end"];
        ToolChangeGcode.Text = values["tool-change"];
        SideChangeGcode.Text = values["side-change"];
        RefreshCustomPreview();
    }

    private void SaveCustomGcode_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            customGcode.Save(new Dictionary<string, string> {
                ["start"] = StartGcode.Text, ["end"] = EndGcode.Text,
                ["tool-change"] = ToolChangeGcode.Text, ["side-change"] = SideChangeGcode.Text });
            RefreshCustomPreview();
            CustomGcodeStatus.Text = "Review-Notizen gespeichert; keine Änderung an Maschinen-NC.";
        }
        catch (Exception ex) { CustomGcodeStatus.Text = "Review-Notizen abgelehnt: " + ex.Message; }
    }

    private void RefreshCustomPreview()
    {
        var values = customGcode.Load();
        CustomGcodePreview.Text = CustomGcodeStore.RenderReview(values, CustomGcodeStore.Contexts);
    }

    public void ShowCustomGcodeEvents(IEnumerable<NcMarker> markers)
    {
        CustomGcodePreview.Text = CustomGcodeStore.RenderEventReview(customGcode.Load(), markers);
    }

    private void RefreshPorts_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var names = SerialPort.GetPortNames().OrderBy(x => x, StringComparer.OrdinalIgnoreCase).ToArray();
            Ports.ItemsSource = names;
            PortStatus.Text = names.Length == 0 ? "Keine seriellen Ports gefunden; weiterhin getrennt." : $"{names.Length} Port(s) gefunden; weiterhin getrennt.";
        }
        catch (Exception ex) { PortStatus.Text = "Portsuche fehlgeschlagen; weiterhin getrennt: " + ex.Message; }
    }

    public void ImportInventory()
    {
        var dialog = new OpenFileDialog { Filter = "Werkzeuginventar (*.json)|*.json" };
        if (dialog.ShowDialog() != true) return;
        try { store.Import(File.ReadAllText(dialog.FileName)); Reload(); ProfileStatus.Text = "Inventar importiert; bestehende IDs unverändert."; }
        catch (Exception ex) { ProfileStatus.Text = "Import abgelehnt: " + ex.Message; }
    }
    public void ExportInventory()
    {
        var dialog = new SaveFileDialog { Filter = "Werkzeuginventar (*.json)|*.json", FileName = "tool-inventory.json" };
        if (dialog.ShowDialog() != true) return;
        try { File.WriteAllText(dialog.FileName, store.Export()); ProfileStatus.Text = "Inventar exportiert."; }
        catch (Exception ex) { ProfileStatus.Text = "Export fehlgeschlagen: " + ex.Message; }
    }
    private void Reload()
    {
        session.Reload();
        RefreshList();
    }
    private void Remove_Click(object sender, RoutedEventArgs e)
    {
        if (Profiles.SelectedItem is not Studio.Core.ToolEntry selected) { ProfileStatus.Text = "Zum Entfernen zuerst ein Profil auswählen."; return; }
        var next = entries.Where(x => x.Id != selected.Id).ToList(); store.Save(next); session.Replace(next); RefreshList(); ProfileStatus.Text = "Profil in JSON entfernt.";
    }

    private void Upsert_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var id = IdField.Text.Trim();
            var previous = entries.FirstOrDefault(x => x.Id.Equals(id, StringComparison.OrdinalIgnoreCase));
            var item = new Studio.Core.ToolEntry { Id = id, DiameterMm = Number(DiameterField.Text, .01, 20), Operation = (OperationField.SelectedItem as ComboBoxItem)?.Content?.ToString() ?? "", StockCount = Integer(StockField.Text, 0, 1000000), ToolLengthMm = Optional(LengthField.Text, .01, 100), MaxDepthMm = Optional(DepthField.Text, .01, 20), FeedMmMin = Optional(FeedField.Text, 1, 1000), MaxFeedMmMin = Optional(MaxFeedField.Text, 1, 1000), PlungeMmMin = Optional(PlungeField.Text, 1, 500), MaxPlungeMmMin = Optional(MaxPlungeField.Text, 1, 500), SpindleRpm = string.IsNullOrWhiteSpace(RpmField.Text) ? null : Integer(RpmField.Text, 100, 30000), StepoverMm = Optional(StepoverField.Text, .001, 6), Plungeable = PlungeableField.IsChecked == true, IsDemo = false, Notes = previous?.Notes ?? "Unverified tool; confirm physical stock and cutting parameters." };
            item.Validate();
            if (item.ToolLengthMm is double length && item.MaxDepthMm > length) throw new InvalidDataException("Max. Tiefe überschreitet Werkzeuglänge.");
            var index = entries.FindIndex(x => x.Id.Equals(item.Id, StringComparison.OrdinalIgnoreCase));
            var next = entries.ToList();
            if (index < 0) next.Add(item); else next[index] = item;
            store.Save(next); session.Replace(next);
            RefreshList(); Profiles.SelectedItem = item;
            ProfileStatus.Text = "Profil in JSON gespeichert.";
        }
        catch (Exception ex) { ProfileStatus.Text = "Profil abgelehnt: " + ex.Message; }
    }

    private void Profiles_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (Profiles.SelectedItem is not Studio.Core.ToolEntry x) return;
        IdField.Text = x.Id; DiameterField.Text = Format(x.DiameterMm); StockField.Text = x.StockCount.ToString(CultureInfo.InvariantCulture);
        FeedField.Text = Format(x.FeedMmMin); PlungeField.Text = Format(x.PlungeMmMin); RpmField.Text = x.SpindleRpm?.ToString(CultureInfo.InvariantCulture) ?? "";
        DepthField.Text = Format(x.MaxDepthMm); LengthField.Text = x.ToolLengthMm is double length ? Format(length) : "";
        MaxFeedField.Text = Format(x.MaxFeedMmMin); MaxPlungeField.Text = Format(x.MaxPlungeMmMin);
        StepoverField.Text = x.StepoverMm is double stepover ? Format(stepover) : "";
        OperationField.SelectedIndex = x.Operation == "mill" ? 1 : 0;
        PlungeableField.IsChecked = x.Plungeable;
        UpdateDraft();
    }

    private void UpdateDraft()
    {
        if (Profiles is null || IdField is null || DiameterField is null || StockField is null || PlungeableField is null) return;
        if (Profiles.SelectedItem is not ToolEntry selected) { session.SetDraft(null, null); return; }
        try
        {
            var draft = new ToolEntry { Id = IdField.Text.Trim(), DiameterMm = Number(DiameterField.Text, .01, 20), Operation = (OperationField.SelectedItem as ComboBoxItem)?.Content?.ToString() ?? "", StockCount = Integer(StockField.Text, 0, 1000000), ToolLengthMm = Optional(LengthField.Text, .01, 100), MaxDepthMm = Optional(DepthField.Text, .01, 20), FeedMmMin = Optional(FeedField.Text, 1, 1000), MaxFeedMmMin = Optional(MaxFeedField.Text, 1, 1000), PlungeMmMin = Optional(PlungeField.Text, 1, 500), MaxPlungeMmMin = Optional(MaxPlungeField.Text, 1, 500), SpindleRpm = string.IsNullOrWhiteSpace(RpmField.Text) ? null : Integer(RpmField.Text, 100, 30000), StepoverMm = Optional(StepoverField.Text, .001, 6), Plungeable = PlungeableField.IsChecked == true, Notes = selected.Notes };
            draft.Validate();
            if (draft.Id != selected.Id || draft.ToolLengthMm is double length && draft.MaxDepthMm > length) throw new InvalidDataException("Invalid draft identity or depth");
            session.SetDraft(selected.Id, draft);
        }
        catch { session.SetDraft(selected.Id, null); }
    }

    private void Draft_Changed(object sender, RoutedEventArgs e) => UpdateDraft();

    private void Profiles_SizeChanged(object sender, SizeChangedEventArgs e)
    {
        // Keep the identifying name and stock readable before showing optional parameters.
        FeedColumn.Visibility = Visibility.Visible;
        DepthColumn.Visibility = Visibility.Visible;
        PlungeColumn.Visibility = Profiles.ActualWidth >= 780 ? Visibility.Visible : Visibility.Collapsed;
        RpmColumn.Visibility = Profiles.ActualWidth >= 850 ? Visibility.Visible : Visibility.Collapsed;
    }

    private void RefreshList() { Profiles.ItemsSource = null; Profiles.ItemsSource = entries.ToArray(); }
    private static string Format(double? value) => value?.ToString("G", CultureInfo.InvariantCulture) ?? "";
    private static double Number(string text, double min, double max)
    {
        if (!double.TryParse(text.Replace(',', '.'), NumberStyles.Float, CultureInfo.InvariantCulture, out var value) || !double.IsFinite(value) || value < min || value > max)
            throw new InvalidDataException($"Zahl muss zwischen {min} und {max} liegen.");
        return value;
    }
    private static double? Optional(string text, double min, double max) => string.IsNullOrWhiteSpace(text) ? null : Number(text, min, max);
    private static int Integer(string text, int min, int max)
    {
        if (!int.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out var value) || value < min || value > max)
            throw new InvalidDataException($"Ganzzahl muss zwischen {min} und {max} liegen.");
        return value;
    }
}
