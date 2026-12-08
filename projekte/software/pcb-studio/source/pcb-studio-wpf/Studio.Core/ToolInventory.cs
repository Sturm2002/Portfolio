using System.Text.Json;
using System.Text.Json.Serialization;

namespace Studio.Core;

public sealed record ToolEntry
{
    public string Id { get; init; } = "";
    public string Operation { get; init; } = "";
    public bool IsDemo { get; init; }
    public bool Plungeable { get; init; }
    public double DiameterMm { get; init; }
    public int StockCount { get; init; }
    public double? ToolLengthMm { get; init; }
    public double? MaxDepthMm { get; init; }
    public double? FeedMmMin { get; init; }
    public double? MaxFeedMmMin { get; init; }
    public double? PlungeMmMin { get; init; }
    public double? MaxPlungeMmMin { get; init; }
    public int? SpindleRpm { get; init; }
    public double? StepoverMm { get; init; }
    public string Notes { get; init; } = "";

    public void Validate()
    {
        if (string.IsNullOrWhiteSpace(Id) || (Operation != "drill" && Operation != "mill") || !double.IsFinite(DiameterMm) || DiameterMm <= 0 || DiameterMm > 20 || StockCount < 0)
            throw new ArgumentException("Invalid tool identity, operation, diameter or stock");
        foreach (var value in new[] { ToolLengthMm, MaxDepthMm, FeedMmMin, MaxFeedMmMin, PlungeMmMin, MaxPlungeMmMin, StepoverMm })
            if (value is double number && (!double.IsFinite(number) || number <= 0)) throw new ArgumentException("Tool parameters must be positive and finite");
        if (SpindleRpm is <= 0 || FeedMmMin > MaxFeedMmMin || PlungeMmMin > MaxPlungeMmMin || (Operation == "drill" && StepoverMm is not null) || (StepoverMm is double step && step > DiameterMm))
            throw new ArgumentException("Inconsistent tool limits or operation");
        // Legacy IsDemo is migrated on load; edits use the same validation as other profiles.
    }
}

public sealed class ToolInventoryStore(string directory)
{
    public string InventoryDirectory => directory;
    private static readonly JsonSerializerOptions Json = new() { WriteIndented = true, PropertyNameCaseInsensitive = true, Converters = { new JsonStringEnumConverter() } };
    private string FilePath => Path.Combine(directory, "tool-inventory.json");
    public IReadOnlyList<ToolEntry> Load()
    {
        var entries = File.Exists(FilePath) ? JsonSerializer.Deserialize<List<ToolEntry>>(File.ReadAllText(FilePath), Json) ?? throw new InvalidDataException("Empty inventory") : new List<ToolEntry>();
        Validate(entries);
        var changed = false;
        for (var i = 0; i < entries.Count; i++)
            if (entries[i].IsDemo) { entries[i] = entries[i] with { IsDemo = false }; changed = true; }
        var existing = new HashSet<string>(entries.Select(x => x.Id), StringComparer.OrdinalIgnoreCase);
        foreach (var profile in DefaultEntries())
            if (existing.Add(profile.Id)) { entries.Add(profile); changed = true; }
        if (changed) Save(entries);
        return entries;
    }
    public string Export() => JsonSerializer.Serialize(Load(), Json);
    public IReadOnlyList<ToolEntry> Import(string content)
    {
        var incoming = JsonSerializer.Deserialize<List<ToolEntry>>(content, Json) ?? throw new InvalidDataException("Empty inventory");
        Validate(incoming);
        var existing = Load().ToList();
        var known = new HashSet<string>(existing.Select(x => x.Id), StringComparer.OrdinalIgnoreCase);
        foreach (var entry in incoming)
            if (known.Add(entry.Id)) existing.Add(entry with { IsDemo = false });
        Save(existing);
        return existing;
    }
    public void Save(IReadOnlyList<ToolEntry> entries)
    {
        Validate(entries);
        System.IO.Directory.CreateDirectory(directory);
        var temp = FilePath + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(entries, Json));
        File.Move(temp, FilePath, true);
    }
    private static void Validate(IReadOnlyList<ToolEntry> entries)
    {
        foreach (var entry in entries) entry.Validate();
        if (entries.Select(x => x.Id).Distinct(StringComparer.OrdinalIgnoreCase).Count() != entries.Count) throw new ArgumentException("Duplicate tool ID");
    }
    private static List<ToolEntry> DefaultEntries() =>
    [
        new() { Id = "DEMO-DRILL-0.8", Operation = "drill", DiameterMm = .8, Notes = "Reference only; verify physical stock, length and cutting data before CAM." },
        new() { Id = "DEMO-MILL-0.8", Operation = "mill", DiameterMm = .8, Notes = "Reference only; no verified spindle, feeds, depth or stepover." },
        new() { Id = "DEMO-MILL-0.05", Operation = "mill", DiameterMm = .05, Notes = "Demo candidate only; zero stock and no verified cutting data. A 0.15 mm gap requires measured clearance." },
        new() { Id = "DEMO-MILL-0.10", Operation = "mill", DiameterMm = .10, Notes = "Demo candidate only; zero stock and no verified cutting data." },
        new() { Id = "DEMO-MILL-0.15", Operation = "mill", DiameterMm = .15, Notes = "Nominal 0.15 mm gap means zero clearance; not a safe-fit claim. Zero stock; no verified cutting data." },
        new() { Id = "DEMO-MILL-0.20", Operation = "mill", DiameterMm = .20, Notes = "Too wide for a nominal 0.15 mm gap. Zero stock; no verified cutting data." }
    ];
}
