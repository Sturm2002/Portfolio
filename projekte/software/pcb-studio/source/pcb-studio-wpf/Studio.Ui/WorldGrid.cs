namespace Studio.Ui;

/// <summary>Viewport-local grid calculations in board millimetres (positive Y points up).</summary>
public static class WorldGrid
{
    public readonly record struct Tick(double World, double Pixel);

    public static double Step(double pixelsPerMm)
    {
        if (!double.IsFinite(pixelsPerMm) || pixelsPerMm <= 0) return 1;
        // Choose a pleasant 1/2/5 progression, maintaining at least 48 screen pixels.
        var target = 48 / pixelsPerMm;
        var decade = Math.Pow(10, Math.Floor(Math.Log10(target)));
        foreach (var multiplier in new[] { 1d, 2d, 5d, 10d })
            if (multiplier * decade >= target) return multiplier * decade;
        return 10 * decade;
    }

    public static IReadOnlyList<Tick> Ticks(double extent, double scale, double pan, double step, bool vertical = false)
    {
        var result = new List<Tick>();
        if (!double.IsFinite(extent) || !double.IsFinite(scale) || !double.IsFinite(pan) ||
            !double.IsFinite(step) || extent <= 0 || scale <= 0 || step <= 0) return result;
        var first = vertical ? Math.Ceiling((pan - extent) / scale / step) : Math.Ceiling(-pan / scale / step);
        var last = vertical ? Math.Floor(pan / scale / step) : Math.Floor((extent - pan) / scale / step);
        // Never walk an unbounded viewport at extreme scales.
        if (last - first > 300) return result;
        for (var index = first; index <= last; index++)
        {
            var world = index * step;
            var pixel = pan + (vertical ? -1 : 1) * world * scale;
            result.Add(new Tick(world == 0 ? 0 : world, pixel));
        }
        return result;
    }
}
