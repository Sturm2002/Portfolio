using System.IO;
using System.Windows;
using System.Windows.Controls;
using Studio.Core;

namespace Studio.Ui;

public partial class ToolInventoryControl : UserControl
{
    private readonly ToolInventorySession session = ToolInventorySession.Shared;
    private ToolInventoryStore store => session.Store;
    private List<ToolEntry> entries => session.Entries;
    public ToolEntry? SelectedTool => session.Effective((ToolList.SelectedItem as ToolEntry)?.Id);
    public sealed class MillRow
    {
        public IReadOnlyList<ToolEntry> Available { get; set; } = [];
        public ToolEntry? Selected { get; set; }
    }
    private readonly List<MillRow> millRows = [];
    public IReadOnlyList<ToolEntry> SelectedMills => millRows.Count > 0 && millRows.All(x => x.Selected is not null) &&
        millRows.Select(x => x.Selected!.Id).Distinct(StringComparer.OrdinalIgnoreCase).Count() == millRows.Count
        ? millRows.Select(x => session.Effective(x.Selected!.Id)!).ToArray() : [];
    public int MillRowCount => millRows.Count;
    private bool refreshingMills;
    public event EventHandler? SelectedToolChanged;
    public ToolInventoryControl()
    {
        InitializeComponent();
        try { Refresh(null); session.Changed += (_, _) => Refresh(SelectedTool?.Id); }
        catch (Exception ex) { Message.Text = "Inventar nicht geladen: " + ex.Message; }
    }
    public void Reload() { try { session.Reload(); } catch (Exception ex) { Message.Text = "Inventar nicht geladen: " + ex.Message; } }
    private void Refresh(string? selectedId)
    {
        ToolList.ItemsSource = null;
        ToolList.ItemsSource = entries;
        ToolList.SelectedItem = entries.FirstOrDefault(x => x.Id == selectedId) ?? entries.FirstOrDefault();
        refreshingMills = true;
        var eligible = entries.Where(x => x.Operation == "mill").ToArray();
        string?[] ids = millRows.Count == 0 ? session.SelectedMillIds.Cast<string?>().ToArray() : millRows.Select(x => x.Selected?.Id).ToArray();
        millRows.Clear();
        foreach (var id in ids)
            millRows.Add(new MillRow { Available = eligible, Selected = eligible.FirstOrDefault(x => x.Id == id) });
        if (millRows.Count == 0) millRows.Add(new MillRow { Available = eligible, Selected = eligible.FirstOrDefault() });
        MillRows.ItemsSource = null;
        MillRows.ItemsSource = millRows.ToArray();
        refreshingMills = false;
    }
    public void AddMillRow()
    {
        if (millRows.Count >= 5) throw new InvalidOperationException("Maximal fünf Fräser auswählen.");
        millRows.Add(new MillRow { Available = entries.Where(x => x.Operation == "mill").ToArray() });
        MillRows.ItemsSource = null; MillRows.ItemsSource = millRows.ToArray();
        SelectedToolChanged?.Invoke(this, EventArgs.Empty);
    }
    public void RemoveMillRow(int index)
    {
        if (index <= 0 || index >= millRows.Count) return;
        millRows.RemoveAt(index);
        MillRows.ItemsSource = null; MillRows.ItemsSource = millRows.ToArray();
        PersistMillRows();
    }
    private void AddMill_Click(object sender, RoutedEventArgs e) => AddMillRow();
    private void RemoveMill_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { Tag: MillRow row }) RemoveMillRow(millRows.IndexOf(row));
    }
    private void MillRow_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (refreshingMills || sender is not ComboBox { DataContext: MillRow row } combo || !millRows.Contains(row)) return;
        row.Selected = combo.SelectedItem as ToolEntry;
        PersistMillRows();
    }
    private void PersistMillRows()
    {
        if (SelectedMills.Count == millRows.Count)
            session.SelectMills(millRows.Select(x => x.Selected!.Id).ToArray());
        SelectedToolChanged?.Invoke(this, EventArgs.Empty);
    }
    private void ToolList_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (Details is null) return;
        var tool = SelectedTool;
        Details.Text = tool is null ? "Kein Werkzeug gewählt" : $"{tool.Operation} · Ø {tool.DiameterMm} mm · Bestand {tool.StockCount}";
        SelectedToolChanged?.Invoke(this, EventArgs.Empty);
    }
    private void ChangeStock(int delta)
    {
        if (SelectedTool is not { } tool) return;
        try
        {
            var index = entries.FindIndex(x => x.Id == tool.Id);
            var next = entries.ToList();
            next[index] = entries[index] with { StockCount = checked(entries[index].StockCount + delta) };
            store.Save(next);
            session.Replace(next);
            Message.Text = "Bestand gespeichert.";
        }
        catch (Exception ex) { session.Reload(); Message.Text = "Bestand nicht gespeichert: " + ex.Message; }
    }
    private void Decrease_Click(object sender, RoutedEventArgs e) => ChangeStock(-1);
    private void Increase_Click(object sender, RoutedEventArgs e) => ChangeStock(1);
}
