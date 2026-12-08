namespace Studio.Core;

/// <summary>Maps signed surplus over the required cutter-and-clearance radius to a heat bin.</summary>
public static class ClearanceHeatmap
{
    // Bin 15 is green at exact fit; deficits redden relative to required radius.
    // Bin 16 is reserved for paths without a meaningful copper margin (e.g. outline).
    public static int Bucket(double? marginMm, double? diameterMm, double toleranceMm, double clearanceMm)
    {
        if (marginMm is null || !double.IsFinite(marginMm.Value) ||
            diameterMm is null || !double.IsFinite(diameterMm.Value) ||
            !double.IsFinite(toleranceMm) || !double.IsFinite(clearanceMm) ||
            diameterMm <= 0 || toleranceMm < 0 || clearanceMm < 0)
            return 16;
        var requiredRadius = (diameterMm.Value + toleranceMm) / 2 + clearanceMm;
        // Ceiling preserves a visible deficit even immediately below the threshold.
        return marginMm.Value >= 0 ? 15 :
            Math.Min(14, (int)Math.Ceiling(Math.Clamp(1 + marginMm.Value / requiredRadius, 0, 1) * 15));
    }
}
