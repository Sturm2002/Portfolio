using Studio.Core;
using System.Collections.Immutable;

namespace Studio.Ui;

public enum NcGpuSide : byte { Common, Front, Back }
public enum NcGpuPathKind : byte { Rapid, Feed, Infill, Wall, Isolation, Drill }

public readonly record struct NcGpuSegment(float X0, float Y0, float X1, float Y1, int InstructionIndex,
    NcGpuPathKind Kind, NcGpuSide Side);
public readonly record struct NcGpuDrawRange(int Start, int Count, NcGpuPathKind Kind, NcGpuSide Side,
    float MinX, float MinY, float MaxX, float MaxY);

/// <summary>Immutable compact CPU upload buffer. Coordinates are machine millimetres, Y-up.</summary>
public sealed class NcGpuSegmentBuffer
{
    public ImmutableArray<NcGpuSegment> Segments { get; }
    public ImmutableArray<NcGpuDrawRange> DrawRanges { get; }
    public float[] PackedVertices { get; }
    public int SegmentCount => Segments.Length;
    private NcGpuSegmentBuffer(ImmutableArray<NcGpuSegment> segments)
    {
        // Stable semantic packing avoids submitting every segment to every pass;
        // instruction indices remain attached so chronological seek stays exact.
        Segments = segments.OrderBy(s => s.Side).ThenBy(s => s.Kind).ToImmutableArray();
        var ranges = ImmutableArray.CreateBuilder<NcGpuDrawRange>();
        for (var start = 0; start < Segments.Length;)
        {
            var first = Segments[start]; var end = start + 1;
            while (end < Segments.Length && end - start < 4096 && Segments[end].Side == first.Side && Segments[end].Kind == first.Kind) end++;
            var minX = float.PositiveInfinity; var minY = float.PositiveInfinity;
            var maxX = float.NegativeInfinity; var maxY = float.NegativeInfinity;
            for (var i = start; i < end; i++)
            {
                var s = Segments[i]; minX = Math.Min(minX, Math.Min(s.X0, s.X1)); minY = Math.Min(minY, Math.Min(s.Y0, s.Y1));
                maxX = Math.Max(maxX, Math.Max(s.X0, s.X1)); maxY = Math.Max(maxY, Math.Max(s.Y0, s.Y1));
            }
            ranges.Add(new NcGpuDrawRange(start, end - start, first.Kind, first.Side, minX, minY, maxX, maxY)); start = end;
        }
        DrawRanges = ranges.ToImmutable();
        PackedVertices = new float[Segments.Length * 7];
        for (var i = 0; i < Segments.Length; i++)
        {
            var s = Segments[i]; var at = i * 7;
            PackedVertices[at] = s.X0; PackedVertices[at + 1] = s.Y0;
            PackedVertices[at + 2] = s.X1; PackedVertices[at + 3] = s.Y1;
            PackedVertices[at + 4] = s.InstructionIndex; PackedVertices[at + 5] = (float)s.Kind; PackedVertices[at + 6] = (float)s.Side;
        }
    }

    public static NcGpuSegmentBuffer Build(IReadOnlyList<NcInstruction> instructions)
    {
        var result = ImmutableArray.CreateBuilder<NcGpuSegment>();
        for (var n = 0; n < instructions.Count; n++)
        {
            var item = instructions[n];
            if (item.Motion is null || item.DistanceMm <= 0) continue;
            var drill = item.Operation == "drilling" && item.Position.Z < item.Before.Z;
            var kind = drill ? NcGpuPathKind.Drill : item.Motion == "rapid" ? NcGpuPathKind.Rapid : item.PathKind switch
            {
                "wall" => NcGpuPathKind.Wall,
                "isolation" => NcGpuPathKind.Isolation,
                "infill" => NcGpuPathKind.Infill,
                _ => NcGpuPathKind.Feed
            };
            var side = item.Operation switch { "front" => NcGpuSide.Front, "back" => NcGpuSide.Back, _ => NcGpuSide.Common };
            var x1 = (float)item.Position.X; var y1 = (float)item.Position.Y;
            var x0 = (float)item.Before.X; var y0 = (float)item.Before.Y;
            if (x0 == x1 && y0 == y1) x1 += .08f;
            result.Add(new NcGpuSegment(x0, y0, x1, y1, item.Index, kind, side));
        }
        return new NcGpuSegmentBuffer(result.ToImmutable());
    }

    public IEnumerable<NcGpuSegment> Visible(string side, int executed) => Segments.Where(segment =>
        segment.InstructionIndex < executed && (segment.Side == NcGpuSide.Common || side == "both" ||
            side == "front" && segment.Side == NcGpuSide.Front || side == "back" && segment.Side == NcGpuSide.Back));
}
