using System.Text;
using System.Text.Json;

namespace Studio.Core;

/// <summary>Quarantined notes: never consumed by the NC generator or sender.</summary>
public sealed class CustomGcodeStore(string directory)
{
    public static readonly string[] Contexts = ["start", "end", "tool-change", "side-change"];
    private string PathName => Path.Combine(directory, "custom-gcode-review.json");

    public Dictionary<string, string> Load()
    {
        var values = File.Exists(PathName)
            ? JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(PathName)) ?? throw new InvalidDataException("Empty custom G-code review")
            : new Dictionary<string, string>();
        Validate(values);
        return Contexts.ToDictionary(context => context, context => values.GetValueOrDefault(context) ?? "");
    }

    public void Save(IReadOnlyDictionary<string, string> values)
    {
        Validate(values);
        Directory.CreateDirectory(directory);
        var temp = PathName + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(Contexts.ToDictionary(context => context, context => values.GetValueOrDefault(context) ?? ""), new JsonSerializerOptions { WriteIndented = true }));
        File.Move(temp, PathName, true);
    }

    private static void Validate(IReadOnlyDictionary<string, string> values)
    {
        foreach (var (context, text) in values)
        {
            if (!Contexts.Contains(context, StringComparer.Ordinal)) throw new ArgumentException("Unknown custom G-code context: " + context);
            if (text is null || text.Length > 8192 || text.Any(c => char.IsControl(c) && c is not ('\r' or '\n' or '\t')))
                throw new ArgumentException("Invalid custom G-code review text: " + context);
        }
    }

    public static string RenderEventReview(IReadOnlyDictionary<string, string> values, IEnumerable<NcMarker> markers)
    {
        Validate(values);
        var output = new StringBuilder(RenderReview(values, ["start"]));
        foreach (var marker in markers.OrderBy(x => x.Index))
        {
            var context = marker.Kind switch { "tool" => "tool-change", "flip" => "side-change", _ => null };
            if (context is not null)
                output.Append("Checkpoint ").Append(marker.Index).Append(" · ").AppendLine(marker.Label)
                    .Append(RenderReview(values, [context]));
        }
        output.Append(RenderReview(values, ["end"]));
        return output.ToString();
    }

    public static string RenderReview(IReadOnlyDictionary<string, string> values, IEnumerable<string> events)
    {
        Validate(values);
        var output = new StringBuilder("REVIEW ONLY — NOT MACHINE NC. Snippets do NOT affect milling. Qualify every command independently; manual checkpoints, retract and fixture barriers remain mandatory.\n");
        foreach (var context in events)
        {
            if (!Contexts.Contains(context, StringComparer.Ordinal)) throw new ArgumentException("Unknown event: " + context);
            var text = values.GetValueOrDefault(context) ?? "";
            output.Append('[').Append(context).Append("] ").AppendLine(text.Length == 0 ? "(empty)" : text.Replace("\r", "").Replace("\n", "\n[" + context + "] "));
        }
        return output.ToString();
    }
}
