using System.IO;
using System.Text.Json;

namespace Studio.Core;

// Machine coordinates are calibrated fixture coordinates, never inferred from Gerber bounds or G54.
public sealed record FixtureCalibration(double BracketMachineX, double BracketMachineY,
    double StockOffsetX, double StockOffsetY, double StockWidth, double StockHeight,
    double TravelX, double TravelY)
{
    public double StockMachineX => BracketMachineX + StockOffsetX;
    public double StockMachineY => BracketMachineY + StockOffsetY;
    public void Validate()
    {
        if (new[] { BracketMachineX, BracketMachineY, StockOffsetX, StockOffsetY, StockWidth, StockHeight, TravelX, TravelY }
            .Any(x => !double.IsFinite(x))) throw new InvalidDataException("Fixture dimensions must be finite measurements.");
        if (BracketMachineX < 0 || BracketMachineY < 0 || StockOffsetX < 0 || StockOffsetY < 0 ||
            StockWidth <= 0 || StockHeight <= 0 || TravelX <= 0 || TravelY <= 0 ||
            StockMachineX + StockWidth > TravelX || StockMachineY + StockHeight > TravelY)
            throw new InvalidDataException("Fixture and stock must fit measured machine travel.");
    }
}

public sealed class FixtureCalibrationStore(string directory)
{
    private string PathName => Path.Combine(directory, "fixture-calibration.json");
    public FixtureCalibration? Load()
    {
        if (!File.Exists(PathName)) return null;
        var value = JsonSerializer.Deserialize<FixtureCalibration>(File.ReadAllText(PathName))
            ?? throw new InvalidDataException("Fixture calibration is empty.");
        value.Validate(); return value;
    }
    public void Save(FixtureCalibration value)
    {
        value.Validate(); Directory.CreateDirectory(directory);
        File.WriteAllText(PathName, JsonSerializer.Serialize(value, new JsonSerializerOptions { WriteIndented = true }));
    }
}
