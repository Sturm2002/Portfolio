using System.IO;
using Studio.Core;

namespace Studio.Ui;

public static class GeneratedCutIntegration
{
    public static IReadOnlyList<CutToolPath> Map(PreviewGeometry geometry, string exportedJson, int selectedMillCount)
    {
        if (geometry.Stage != "generated") return Array.Empty<CutToolPath>();
        var tools = CutToolPreviewContract.Parse(exportedJson);
        if (selectedMillCount > 0 && tools.Count == 0 &&
            (geometry.Layers.GetValueOrDefault("isolation")?.Count > 0 ||
             geometry.Layers.GetValueOrDefault("back_isolation")?.Count > 0 || selectedMillCount > 1))
            throw new InvalidDataException("Generated CAM preview has no validated per-tool cut paths");
        return tools.Select(tool => new CutToolPath(tool.Id, tool.Name, tool.DiameterMm, tool.Side, tool.Paths)).ToArray();
    }
}
