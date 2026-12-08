using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Studio.Ui;

public sealed record SettingDefinition(string Unit, string? Cli, JsonElement Default, double? Min, double? Max, string Status, string? Label);

public sealed class SettingsContract
{
    [JsonPropertyName("schema_version")]
    public int SchemaVersion { get; set; }
    public Dictionary<string, SettingDefinition> Settings { get; set; } = new();

    public SettingDefinition Require(string key) => Settings.TryGetValue(key, out var definition)
        ? definition : throw new InvalidDataException($"Unknown setting: {key}");

    public static SettingsContract Load()
    {
        using var stream = typeof(SettingsContract).Assembly.GetManifestResourceStream("Studio.Ui.SETTINGS_CONTRACT.json")
            ?? throw new InvalidDataException("Bundled settings contract missing");
        var contract = JsonSerializer.Deserialize<SettingsContract>(stream, new JsonSerializerOptions { PropertyNameCaseInsensitive = true })
            ?? throw new InvalidDataException("Settings contract empty");
        if (contract.SchemaVersion != 1) throw new InvalidDataException("Unsupported settings contract version");
        return contract;
    }
}
