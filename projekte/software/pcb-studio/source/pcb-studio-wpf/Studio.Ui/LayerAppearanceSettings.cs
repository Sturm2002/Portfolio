using System.IO;
using System.Text.Json;
using System.Windows.Media;

namespace Studio.Ui;

public readonly record struct LayerAppearance(Color Color, int OpacityPercent)
{
    public byte Alpha => (byte)Math.Round(OpacityPercent * 255.0 / 100);
    public Color EffectiveColor => Color.FromArgb(Alpha, Color.R, Color.G, Color.B);
}

public sealed class LayerAppearanceSettings
{
    private readonly Dictionary<string, LayerAppearance> overrides = new(StringComparer.Ordinal);
    public IReadOnlyDictionary<string, LayerAppearance> Overrides => overrides;
    public event EventHandler? Changed;

    public LayerAppearance Get(string key)
    {
        if (string.IsNullOrWhiteSpace(key)) throw new ArgumentException("Layer ID is required", nameof(key));
        if (overrides.TryGetValue(key, out var appearance)) return appearance;
        var layer = key.Split(':').Last();
        var color = layer switch
        {
            "copper" => Color.FromRgb(218, 145, 67), "outline" => Colors.White,
            "uv" => Color.FromRgb(69, 174, 225), "drill" => Color.FromRgb(255, 113, 145),
            "rapid" => Color.FromRgb(255, 183, 77), "cut" or "isolation" => Color.FromRgb(88, 230, 171),
            "z" => Color.FromRgb(190, 133, 255), "silk" => Color.FromRgb(239, 210, 245),
            _ => Color.FromRgb(88, 230, 171)
        };
        return new LayerAppearance(color, layer == "copper" ? 35 : 100);
    }

    public void Set(string key, Color color, int opacityPercent)
    {
        if (string.IsNullOrWhiteSpace(key)) throw new ArgumentException("Layer ID is required", nameof(key));
        var appearance = new LayerAppearance(Color.FromRgb(color.R, color.G, color.B), Math.Clamp(opacityPercent, 0, 100));
        if (Get(key) == appearance) return;
        overrides[key] = appearance;
        Changed?.Invoke(this, EventArgs.Empty);
    }
}

public sealed class LayerAppearanceStore
{
    private readonly string file;
    public LayerAppearanceStore(string? directory = null)
    {
        directory ??= Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PCB Studio");
        file = Path.Combine(directory, "layer-appearance.json");
    }
    public LayerAppearanceSettings Load()
    {
        var settings = new LayerAppearanceSettings();
        if (!File.Exists(file)) return settings;
        try
        {
            var entries = JsonSerializer.Deserialize<Dictionary<string, StoredAppearance>>(File.ReadAllText(file));
            if (entries is not null)
                foreach (var (key, value) in entries)
                    if (!string.IsNullOrWhiteSpace(key) && value.Color is not null &&
                        ColorConverter.ConvertFromString(value.Color) is Color color)
                        settings.Set(key, color, value.OpacityPercent);
        }
        catch (Exception ex) when (ex is JsonException or FormatException or ArgumentException)
        {
            // Corrupt preferences must not prevent the editor from opening.
        }
        return settings;
    }
    public void Save(LayerAppearanceSettings settings)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        var entries = settings.Overrides.ToDictionary(pair => pair.Key, pair =>
            new StoredAppearance($"#{pair.Value.Color.R:X2}{pair.Value.Color.G:X2}{pair.Value.Color.B:X2}", pair.Value.OpacityPercent));
        var temporary = file + ".tmp";
        File.WriteAllText(temporary, JsonSerializer.Serialize(entries));
        File.Move(temporary, file, true);
    }
    private sealed record StoredAppearance(string Color, int OpacityPercent);
}
