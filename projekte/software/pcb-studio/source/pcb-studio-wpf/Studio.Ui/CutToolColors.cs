using System.Windows.Media;

namespace Studio.Ui;

// A cutter's role is only its relative diameter in the generated NC tool groups.
// Hue differentiates tools; it does not assert whether a segment removes new material.
internal static class CutToolColors
{
    public static Color ForTool(CutToolPath tool, IReadOnlyList<CutToolPath> tools, Color layerColor)
    {
        if (tools.Count < 2) return layerColor;
        var min = tools.Min(t => t.DiameterMm);
        var max = tools.Max(t => t.DiameterMm);
        if (min == max) return layerColor;
        // Preserve the user's chosen cut color for the broad cutter; use its
        // complementary hue for the fine cutter, with enough luminance for dark UI.
        if (tool.DiameterMm == max) return layerColor;
        if (tool.DiameterMm == min)
            return Color.FromRgb((byte)Math.Max(225, 255 - layerColor.R),
                (byte)Math.Min(105, 255 - layerColor.G),
                (byte)Math.Max(160, 255 - layerColor.B));
        return layerColor;
    }
}
