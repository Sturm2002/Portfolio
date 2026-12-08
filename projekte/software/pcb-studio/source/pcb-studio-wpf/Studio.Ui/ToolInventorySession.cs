using System.IO;
using Studio.Core;

namespace Studio.Ui;

public sealed class ToolInventorySession
{
    public static ToolInventorySession Shared { get; } = new(new ToolInventoryStore(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PCB Studio")));
    public ToolInventoryStore Store { get; }
    public MillSelectionStore MillSelections { get; }
    public IReadOnlyList<string> SelectedMillIds { get; private set; }
    public List<ToolEntry> Entries { get; private set; }
    public ToolEntry? Draft { get; private set; }
    public string? DraftId { get; private set; }
    public bool DraftInvalid { get; private set; }
    public event EventHandler? Changed;

    public ToolInventorySession(ToolInventoryStore store)
    {
        Store = store;
        Entries = store.Load().ToList();
        MillSelections = new MillSelectionStore(store.InventoryDirectory);
        SelectedMillIds = MillSelections.Load(Entries);
    }

    public void SelectMills(IReadOnlyList<string> ids)
    {
        MillSelections.Save(ids, Entries);
        SelectedMillIds = MillSelections.Load(Entries);
        Changed?.Invoke(this, EventArgs.Empty);
    }

    public void SetDraft(string? id, ToolEntry? draft)
    {
        DraftId = id;
        Draft = draft;
        DraftInvalid = id is not null && draft is null;
        Changed?.Invoke(this, EventArgs.Empty);
    }

    public ToolEntry? Effective(string? selectedId)
    {
        var saved = Entries.FirstOrDefault(x => x.Id.Equals(selectedId, StringComparison.OrdinalIgnoreCase));
        if (saved is null) return null;
        if (!saved.Id.Equals(DraftId, StringComparison.OrdinalIgnoreCase)) return saved;
        return DraftInvalid ? saved with { Plungeable = false } : Draft!;
    }

    public void Replace(IReadOnlyList<ToolEntry> entries)
    {
        Entries = entries.ToList();
        SelectedMillIds = MillSelections.Load(Entries);
        SetDraft(null, null);
    }

    public void Reload() => Replace(Store.Load());
}
