using System.Text.Json;

namespace Studio.Core;

public sealed class MillSelectionStore(string directory)
{
    private string FilePath => Path.Combine(directory, "mill-selection.json");

    public IReadOnlyList<string> Load(IReadOnlyList<ToolEntry> inventory)
    {
        var eligible = inventory.Where(x => x.Operation == "mill").ToArray();
        var stored = File.Exists(FilePath) ? JsonSerializer.Deserialize<string[]>(File.ReadAllText(FilePath)) ?? [] : [];
        var selected = stored.Where(id => eligible.Any(x => x.Id.Equals(id, StringComparison.OrdinalIgnoreCase)))
            .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        return selected.Length is > 0 and <= 5 ? selected : eligible.Take(1).Select(x => x.Id).ToArray();
    }

    public void Save(IReadOnlyList<string> ids, IReadOnlyList<ToolEntry> inventory)
    {
        if (ids.Count is < 1 or > 5 || ids.Distinct(StringComparer.OrdinalIgnoreCase).Count() != ids.Count ||
            ids.Any(id => !inventory.Any(x => x.Operation == "mill" && x.Id.Equals(id, StringComparison.OrdinalIgnoreCase))))
            throw new ArgumentException("Select at least one distinct inventory milling bit", nameof(ids));
        Directory.CreateDirectory(directory);
        var temp = FilePath + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(ids));
        File.Move(temp, FilePath, true);
    }
}
