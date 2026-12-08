using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;

namespace Studio.Ui;

/// <summary>Draft values for settings; activation still requires an independently verified CAM contract.</summary>
public sealed class PlannedSettingValues
{
    private readonly Dictionary<string, string> values = new(StringComparer.Ordinal);
    public bool TryGetValue(string key, out string value) => values.TryGetValue(key, out value!);
    public void SetBoolean(string key, bool value) => values[key] = value ? "true" : "false";

    public string ExportProfile(SettingsContract contract) => JsonSerializer.Serialize(new { version = contract.SchemaVersion, values });

    public static PlannedSettingValues ImportProfile(string json, SettingsContract contract)
    {
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;
        if (!root.TryGetProperty("version", out var version) || version.GetInt32() != contract.SchemaVersion)
            throw new InvalidDataException("Unsupported profile version; migrate explicitly before import");
        if (root.EnumerateObject().Any(p => p.Name is not ("version" or "values")) ||
            !root.TryGetProperty("values", out var entries) || entries.ValueKind != JsonValueKind.Object)
            throw new InvalidDataException("Invalid profile structure");
        var candidate = new PlannedSettingValues();
        foreach (var property in entries.EnumerateObject())
        {
            var definition = contract.Require(property.Name);
            if (property.Value.ValueKind != JsonValueKind.String)
                throw new InvalidDataException("Invalid profile setting type");
            var text = property.Value.GetString()!;
            if (definition.Unit == "boolean")
            {
                if (text is not ("true" or "false")) throw new InvalidDataException("Invalid boolean setting");
                candidate.SetBoolean(property.Name, text == "true");
                continue;
            }
            if (definition.Min is null || definition.Max is null)
            {
                if (text != definition.Default.GetString()) throw new InvalidDataException("Invalid fixed setting");
                candidate.values[property.Name] = text;
                continue;
            }
            try { candidate.SetNumber(property.Name, text, definition.Min.Value, definition.Max.Value); }
            catch (ArgumentOutOfRangeException e) { throw new InvalidDataException("Invalid profile setting value", e); }
        }
        return candidate;
    }

    public double SetNumber(string key, string text, double min, double max)
    {
        if (!double.TryParse(text.Replace(',', '.'), NumberStyles.Float, CultureInfo.InvariantCulture, out var number)
            || !double.IsFinite(number) || number < min || number > max
            || key == "drill_peck_depth_mm" && number > 0 && number < .001)
            throw new ArgumentOutOfRangeException(key, $"{key}: Wert muss zwischen {min} und {max} liegen.");
        values[key] = number.ToString("G17", CultureInfo.InvariantCulture);
        return number;
    }

    public double GetNumber(string key, double fallback, double min, double max) =>
        values.TryGetValue(key, out var text) && double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var number)
            && double.IsFinite(number) && number >= min && number <= max ? number : fallback;

    public static PlannedSettingValues Load(string path)
    {
        var result = new PlannedSettingValues();
        if (!File.Exists(path)) return result;
        var stored = JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(path))
            ?? throw new InvalidDataException("Gespeicherte Einstellungen sind ungültig.");
        foreach (var (key, value) in stored) result.values[key] = value;
        return result;
    }

    public void Save(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
        var temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(temporary, JsonSerializer.Serialize(values));
            File.Move(temporary, path, true);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }

    // Known CamRequest member, not an activation claim: wait for SETTINGS_CONTRACT.json and backend test.
    public const string UvPadClearanceMm = nameof(UvPadClearanceMm);
}
