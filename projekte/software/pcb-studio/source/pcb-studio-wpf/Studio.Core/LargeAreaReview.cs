using System.Text.Json;

namespace Studio.Core;

public static class LargeAreaReview
{
    public static string Describe(string previewJson)
    {
        using var document = JsonDocument.Parse(previewJson);
        if (!document.RootElement.TryGetProperty("large_area_review", out var review) || review.ValueKind == JsonValueKind.Null)
            return "";
        if (review.GetProperty("operation").GetString() != "large_area_review_only" ||
            review.GetProperty("machine_ready").ValueKind != JsonValueKind.False)
            throw new InvalidDataException("Large-area diagnostic must be review-only");
        var targets = review.GetProperty("targets");
        if (targets.ValueKind != JsonValueKind.Array) throw new InvalidDataException("Invalid large-area targets");
        foreach (var target in targets.EnumerateArray())
        {
            if (target.GetProperty("machine_ready").ValueKind != JsonValueKind.False ||
                target.GetProperty("status").GetString() is not ("review_only" or "rejected_copper" or "rejected_keepout" or "rejected_no_tool_fit"))
                throw new InvalidDataException("Unexpected large-area target status");
        }
        return $"Review only: {targets.GetArrayLength()} target(s); requested areas are not removed. No clearing NC, entry route, or fixture clearance qualified.";
    }
}
