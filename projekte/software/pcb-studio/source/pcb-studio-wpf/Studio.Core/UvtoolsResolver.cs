using System.Diagnostics;

namespace Studio.Core;

public static class UvtoolsResolver
{
    // Test seam for request propagation only; production still requires a verified converter.
    public static Func<string, string, CancellationToken, Task<string>>? TestResolver { get; set; }

    public static async Task<string> ResolveAsync(string python, string moduleDirectory, CancellationToken cancellationToken = default)
    {
        if (TestResolver is { } resolver) return await resolver(python, moduleDirectory, cancellationToken);
        if (!File.Exists(python) || !File.Exists(Path.Combine(moduleDirectory, "pwma_export.py")))
            throw new InvalidOperationException("Python or pwma_export.py unavailable; UVtools cannot be verified.");
        var start = new ProcessStartInfo(python) { WorkingDirectory = moduleDirectory, UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
        start.ArgumentList.Add("-c");
        start.ArgumentList.Add("from pwma_export import resolve_uvtools_cmd; print(resolve_uvtools_cmd())");
        using var process = new Process { StartInfo = start };
        process.Start();
        var stdout = process.StandardOutput.ReadToEndAsync(cancellationToken);
        var stderr = process.StandardError.ReadToEndAsync(cancellationToken);
        await process.WaitForExitAsync(cancellationToken);
        var path = (await stdout).Trim();
        if (process.ExitCode != 0 || !File.Exists(path))
            throw new InvalidOperationException("UVtools resolver failed: " + (await stderr).Trim());
        return path;
    }
}
