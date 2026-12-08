using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Studio.Core;

public sealed record MachineParameters(int Version, string MachineId, Dictionary<string, string> Desired,
    Dictionary<string, string>? Live = null, string? Firmware = null, string? LiveIdentity = null)
{
    public IReadOnlyDictionary<string, (string? Live, string Desired)> Diff() => Desired
        .Where(pair => Live is null || !Live.TryGetValue(pair.Key, out var value) || value != pair.Value)
        .ToDictionary(pair => pair.Key, pair => (Live is not null && Live.TryGetValue(pair.Key, out var value) ? value : null, pair.Value));
}

public sealed class MachineParameterStore(string directory)
{
    public static string Validate(string key, string raw)
    {
        if (!MachineParameterCatalog.ByKey.TryGetValue(key, out var definition)) throw new ArgumentException("Unknown GRBL parameter", nameof(key));
        if (!double.TryParse(raw, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var number) ||
            !double.IsFinite(number) || number < definition.Minimum || number > definition.Maximum ||
            (definition.Kind != "float" && number != Math.Truncate(number)) ||
            (definition.Kind == "float" && number > float.MaxValue))
            throw new ArgumentException("Value outside firmware-compatible range or type", nameof(raw));
        return number.ToString("G9", CultureInfo.InvariantCulture);
    }

    private string PathFor(string id)
    {
        if (!Regex.IsMatch(id, "^[A-Za-z0-9_-]{1,64}$")) throw new ArgumentException("Invalid machine identity", nameof(id));
        return Path.Combine(directory, id + ".json");
    }

    public MachineParameters Load(string id)
    {
        var path = PathFor(id);
        if (!File.Exists(path)) return new MachineParameters(2, id, []);
        var model = JsonSerializer.Deserialize<MachineParameters>(File.ReadAllText(path)) ?? throw new InvalidDataException("Empty parameter cache");
        if (model.Version is not (1 or 2) || model.MachineId != id || model.Desired is null) throw new InvalidDataException("Unsupported or mismatched parameter cache");
        foreach (var (key, value) in model.Desired)
            if (Validate(key, value) != value) throw new InvalidDataException("Noncanonical parameter cache");
        // Persisted observations remain historical, including those from version 1.
        return model with { Version = 2 };
    }

    public MachineParameters Stage(MachineParameters model, string key, string raw)
    {
        var value = Validate(key, raw);
        var desired = new Dictionary<string, string>(model.Desired) { [key] = value };
        return model with { Desired = desired };
    }

    public void Save(MachineParameters model)
    {
        foreach (var (key, value) in model.Desired) Validate(key, value);
        if (model.Version != 2) throw new InvalidDataException("Unsupported cache version");
        Directory.CreateDirectory(directory);
        var path = PathFor(model.MachineId);
        var temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(temporary, JsonSerializer.Serialize(model));
            File.Move(temporary, path, true);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }
}

public interface IMachineParameterSession
{
    string Firmware { get; }
    string Identity { get; }
    bool Connected { get; }
    bool Alarm { get; }
    IReadOnlyDictionary<string, string> ReadSettings();
    void WriteSetting(string key, string value);
}

public sealed class MachineParameterSynchronizer
{
    private readonly Dictionary<IMachineParameterSession, string> verified = new();

    private static void Check(MachineParameters model, IMachineParameterSession session)
    {
        if (!session.Connected || session.Alarm || session.Identity != model.MachineId || !Regex.IsMatch(session.Firmware, "^Grbl 1\\.1[a-z]$", RegexOptions.IgnoreCase))
            throw new InvalidOperationException("Disconnected, alarmed, unidentified or unsupported firmware");
    }

    public MachineParameters Observe(MachineParameters model, IMachineParameterSession session)
    {
        Check(model, session);
        var live = new Dictionary<string, string>(session.ReadSettings());
        Check(model, session);
        verified.Remove(session);
        return model with { Live = live, Firmware = session.Firmware, LiveIdentity = session.Identity };
    }

    public MachineParameters Sync(MachineParameters model, IMachineParameterSession session, bool operatorApproved)
    {
        if (!operatorApproved) throw new InvalidOperationException("Explicit operator approval required");
        Check(model, session);
        if (model.Live is null || model.LiveIdentity != session.Identity || model.Firmware != session.Firmware)
            throw new InvalidOperationException("Fresh matching baseline read required");
        var baseline = session.ReadSettings();
        Check(model, session);
        foreach (var (key, value) in model.Live)
            if (!baseline.TryGetValue(key, out var current) || current != value) throw new InvalidOperationException("Baseline changed since observation");
        foreach (var (key, value) in model.Diff().OrderBy(x => x.Key))
        {
            MachineParameterStore.Validate(key, value.Desired);
            Check(model, session);
            session.WriteSetting(key, value.Desired);
            Check(model, session);
            var readback = session.ReadSettings();
            Check(model, session);
            if (!readback.TryGetValue(key, out var actual) || actual != value.Desired)
                throw new InvalidOperationException("EEPROM readback mismatch");
        }
        var final = Observe(model, session);
        if (final.Diff().Count != 0) throw new InvalidOperationException("Final settings mismatch");
        verified[session] = session.Identity;
        return final;
    }

    // Called only by a future sender at each job start. Never invoked on port discovery/connect.
    public MachineParameters PreflightJob(MachineParameters model, IMachineParameterSession session, bool operatorArmed)
    {
        verified.Remove(session);
        Check(model, session);
        var current = session.ReadSettings();
        Check(model, session);
        foreach (var (key, desired) in model.Desired)
        {
            MachineParameterStore.Validate(key, desired);
            if (!current.ContainsKey(key)) throw new InvalidOperationException("Desired setting absent from controller report");
        }
        if (!operatorArmed) throw new InvalidOperationException("Explicit per-job operator arming required");
        var baseline = model with { Live = new Dictionary<string, string>(current), Firmware = session.Firmware, LiveIdentity = session.Identity };
        return Sync(baseline, session, true);
    }

    public bool CanStart(MachineParameters model, IMachineParameterSession session)
    {
        if (!verified.TryGetValue(session, out var identity)) return false;
        try
        {
            Check(model, session);
            if (identity != model.MachineId || model.Live is null || model.Diff().Count != 0) return false;
            var current = session.ReadSettings();
            Check(model, session);
            return model.Desired.All(pair => current.TryGetValue(pair.Key, out var value) && value == pair.Value);
        }
        catch { verified.Remove(session); return false; }
    }
}
