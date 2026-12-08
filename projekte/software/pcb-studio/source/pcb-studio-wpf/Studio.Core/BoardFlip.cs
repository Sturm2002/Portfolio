namespace Studio.Core;

/// <summary>Offline design-to-fixture transform for a Y-axis physical board turn.</summary>
public static class BoardFlip
{
    public static (double X, double Y) MirrorX(double x, double y, double xmin, double ymin, double xmax, double ymax)
    {
        if (!double.IsFinite(x) || !double.IsFinite(y) || !double.IsFinite(xmin) ||
            !double.IsFinite(ymin) || !double.IsFinite(xmax) || !double.IsFinite(ymax) ||
            xmax <= xmin || ymax <= ymin)
            throw new ArgumentOutOfRangeException(nameof(xmin), "Finite positive outline dimensions required");
        return (xmin + xmax - x, y);
    }
}
