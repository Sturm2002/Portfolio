using System.Windows;
using System.IO;
using System.Windows.Threading;

namespace Studio.Ui;

/// <summary>
/// Interaction logic for App.xaml
/// </summary>
public partial class App : Application
{
    public static string ThemePath => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PCB Studio", "theme.txt");
    public static string CurrentTheme { get; private set; } = "Baseline";
    public static void ApplyTheme(string theme, bool persist = true)
    {
        if (theme is not ("Baseline" or "Cyberpunk")) throw new ArgumentOutOfRangeException(nameof(theme));
        var dictionaries = Current.Resources.MergedDictionaries;
        var previous = dictionaries.FirstOrDefault(d => d.Source?.OriginalString.Contains("Themes/Baseline.xaml") == true || d.Source?.OriginalString.Contains("Themes/Cyberpunk.xaml") == true);
        var next = new ResourceDictionary { Source = new Uri($"/Studio.Ui;component/Themes/{theme}.xaml", UriKind.Relative) };
        var index = previous is null ? 0 : dictionaries.IndexOf(previous);
        if (previous is not null) dictionaries.Remove(previous);
        dictionaries.Insert(index, next);
        CurrentTheme = theme;
        if (persist)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(ThemePath)!);
            File.WriteAllText(ThemePath, theme);
        }
    }
    public static string ReadTheme(string path)
    {
        try { var value = File.ReadAllText(path).Trim(); return value is "Cyberpunk" or "Baseline" ? value : "Baseline"; }
        catch (IOException) { return "Baseline"; }
        catch (UnauthorizedAccessException) { return "Baseline"; }
    }

    protected override void OnStartup(StartupEventArgs e)
    {
        DispatcherUnhandledException += OnDispatcherUnhandledException;
        AppDomain.CurrentDomain.UnhandledException += OnDomainUnhandledException;
        TaskScheduler.UnobservedTaskException += OnUnobservedTaskException;
        DiagnosticLog.Info("startup");
        ApplyTheme(ReadTheme(ThemePath), false);
        base.OnStartup(e);
    }

    protected override void OnExit(ExitEventArgs e)
    {
        DiagnosticLog.Info("shutdown", $"exitCode={e.ApplicationExitCode}");
        base.OnExit(e);
    }

    private static void OnDispatcherUnhandledException(object sender, DispatcherUnhandledExceptionEventArgs e)
    {
        DiagnosticLog.Error("DispatcherUnhandledException", e.Exception);
        // Keep WPF's default fatal behavior; logging does not make an unsafe state safe.
    }

    private static void OnDomainUnhandledException(object sender, UnhandledExceptionEventArgs e)
    {
        if (e.ExceptionObject is Exception exception)
            DiagnosticLog.Error("AppDomain.UnhandledException", exception, $"terminating={e.IsTerminating}");
        else DiagnosticLog.Diagnostic("AppDomain.UnhandledException", $"terminating={e.IsTerminating}; exceptionType={e.ExceptionObject?.GetType().FullName}");
    }

    private static void OnUnobservedTaskException(object? sender, UnobservedTaskExceptionEventArgs e)
    {
        DiagnosticLog.Error("TaskScheduler.UnobservedTaskException", e.Exception);
        // Do not mark observed; preserve runtime policy.
    }
}

