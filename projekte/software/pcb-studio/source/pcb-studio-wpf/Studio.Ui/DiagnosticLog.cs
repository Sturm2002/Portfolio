using System.IO;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;

namespace Studio.Ui;

/// <summary>Bounded, best-effort diagnostic log. Never throws into application code.</summary>
public static class DiagnosticLog
{
    private static readonly object Gate = new();
    private static readonly string DirectoryPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PCB Studio", "logs");
    private const long MaxFileBytes = 2 * 1024 * 1024;
    private const int MaxArchives = 3;
    private const int MaxEntryChars = 24_000;
    [ThreadStatic] private static bool writing;
    public static string LogDirectory => DirectoryPath;

    public static void Info(string operation, string detail = "") => Write("INFO", operation, detail);
    public static void Error(string operation, Exception exception, string detail = "") => Write("ERROR", operation, detail + "\n" + exception);
    public static void Diagnostic(string operation, string diagnostic) => Write("ERROR", operation, diagnostic);

    private static void Write(string level, string operation, string detail)
    {
        if (writing) return;
        writing = true;
        try
        {
            var version = typeof(App).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion
                ?? typeof(App).Assembly.GetName().Version?.ToString() ?? "unknown";
            var now = DateTimeOffset.Now;
            var text = $"[{now:O} UTC={now.UtcDateTime:O}] {level} version={Sanitize(version)} pid={Environment.ProcessId} tid={Environment.CurrentManagedThreadId} operation={Sanitize(operation)}\n{Sanitize(detail)}\n";
            lock (Gate)
            {
                Directory.CreateDirectory(DirectoryPath);
                var active = Path.Combine(DirectoryPath, "studio.log");
                var bytes = Encoding.UTF8.GetBytes(text);
                if (File.Exists(active) && new FileInfo(active).Length + bytes.Length > MaxFileBytes)
                {
                    var oldest = Path.Combine(DirectoryPath, $"studio.{MaxArchives}.log");
                    if (File.Exists(oldest)) File.Delete(oldest);
                    for (var i = MaxArchives - 1; i >= 1; i--)
                    {
                        var previous = Path.Combine(DirectoryPath, $"studio.{i}.log");
                        var destination = Path.Combine(DirectoryPath, $"studio.{i + 1}.log");
                        if (File.Exists(previous)) File.Move(previous, destination);
                    }
                    File.Move(active, Path.Combine(DirectoryPath, "studio.1.log"));
                }
                using var stream = new FileStream(active, FileMode.Append, FileAccess.Write, FileShare.Read);
                stream.Write(bytes);
                stream.Flush(true);
            }
        }
        catch (Exception ex)
        {
            try { Console.Error.WriteLine("PCB Studio diagnostic logging unavailable: " + ex.GetType().Name); } catch { /* no safe output remains */ }
        }
        finally { writing = false; }
    }

    public static string Sanitize(string? input)
    {
        var value = input ?? "";
        value = Regex.Replace(value, @"(?i)\b(password|token|secret|api[_-]?key|authorization|credential)\s*[:=]\s*[^\s,;]+", "$1=[REDACTED]");
        value = Regex.Replace(value, @"(?i)(?:[a-z]:\\|/)(?:[^\s\""'<>|]+[/\\])*[^\s\""'<>|]+", "[PATH]");
        value = Regex.Replace(value, @"(?i)\b(?:bearer|basic)\s+[a-z0-9+/=_-]+", "[AUTH REDACTED]");
        if (value.Length > MaxEntryChars) value = value[..MaxEntryChars] + "\n[TRUNCATED]";
        return value;
    }
}
