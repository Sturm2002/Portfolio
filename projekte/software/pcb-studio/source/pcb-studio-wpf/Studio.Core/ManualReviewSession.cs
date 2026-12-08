using System.Security.Cryptography;
using System.Text;

namespace Studio.Core;

/// <summary>Ephemeral acknowledgment of NC review, never evidence of machine state.</summary>
public sealed class ManualReviewSession
{
    public string JobHash { get; }
    public IReadOnlyList<NcMarker> Checkpoints { get; }
    private readonly HashSet<int> acknowledged = new();
    public ManualReviewSession(string directory, NcTimeline timeline)
    {
        Checkpoints = timeline.Markers.Where(m => m.Kind is "tool" or "flip")
            .OrderBy(m => m.Index).ThenBy(m => m.Kind, StringComparer.Ordinal).ToArray();
        JobHash = ComputeHash(directory, timeline);
    }
    public bool IsAcknowledged(int ordinal) => acknowledged.Contains(ordinal);
    public bool Complete => acknowledged.Count == Checkpoints.Count;
    public bool TryAcknowledge(string directory, NcTimeline timeline, string hash, int ordinal, int position)
    {
        if (hash != JobHash || ComputeHash(directory, timeline) != JobHash || ordinal < 0 || ordinal >= Checkpoints.Count ||
            ordinal != acknowledged.Count || position != Checkpoints[ordinal].Index) return false;
        return acknowledged.Add(ordinal);
    }
    private static string ComputeHash(string directory, NcTimeline timeline)
    {
        using var stream = new MemoryStream();
        void Append(string text)
        {
            var bytes = Encoding.UTF8.GetBytes(text);
            stream.Write(BitConverter.GetBytes(bytes.Length)); stream.Write(bytes);
        }
        Append(File.ReadAllText(Path.Combine(directory, "manifest.json")));
        foreach (var name in timeline.Instructions.Select(i => i.FileName).Distinct(StringComparer.Ordinal))
        {
            Append(name);
            var bytes = File.ReadAllBytes(Path.Combine(directory, name));
            stream.Write(BitConverter.GetBytes(bytes.Length)); stream.Write(bytes);
        }
        return Convert.ToHexString(SHA256.HashData(stream.ToArray()));
    }
}
