using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace Studio.Core;

public readonly record struct JobMemoryAccounting(long CurrentJobMemoryBytes, long PeakJobMemoryBytes,
    long JobMemoryLimitBytes, uint ActiveProcesses);

/// <summary>Starts a process suspended, assigns its complete descendant tree to a fail-closed Windows Job, then resumes it.</summary>
public sealed class WindowsJobProcess : IDisposable
{
    public const long CamMemoryLimitBytes = 8L * 1024 * 1024 * 1024;
    private static readonly object SharedJobLock = new();
    private static nint sharedJob;
    private static nint sharedCompletionPort;
    private static long sharedJobLimitBytes;
    private static long memoryLimitEvents;
    private static readonly object CompletionPortLock = new();
    private readonly nint job;
    private readonly Process process;
    private readonly long memoryLimitEventsAtStart;
    private bool disposed;

    public StreamReader StandardOutput { get; }
    public StreamReader StandardError { get; }
    public int ProcessId => process.Id;
    public int ExitCode => process.ExitCode;
    public bool HasExited => process.HasExited;
    /// <summary>Shared aggregate-job violation count. Any concurrent wrapper can cause a violation.</summary>
    public long MemoryLimitViolationCount { get { DrainJobEvents(0); return Interlocked.Read(ref memoryLimitEvents); } }
    public bool WasMemoryLimitExceeded
    {
        get
        {
            if (!process.HasExited || process.ExitCode == 0) return false;
            DrainJobEvents(0);
            return Interlocked.Read(ref memoryLimitEvents) > memoryLimitEventsAtStart;
        }
    }

    private WindowsJobProcess(nint job, Process process, StreamReader output, StreamReader error)
    {
        this.job = job;
        this.process = process;
        memoryLimitEventsAtStart = Interlocked.Read(ref memoryLimitEvents);
        StandardOutput = output;
        StandardError = error;
    }

    public static WindowsJobProcess Start(ProcessStartInfo info, long jobMemoryLimitBytes = CamMemoryLimitBytes)
        => Start(info.FileName, info.ArgumentList, jobMemoryLimitBytes, info.WorkingDirectory);

    public static WindowsJobProcess Start(string executable, IEnumerable<string> arguments, long jobMemoryLimitBytes,
        string? workingDirectory = null)
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException("Windows Job Objects require Windows.");
        if (jobMemoryLimitBytes <= 0) throw new ArgumentOutOfRangeException(nameof(jobMemoryLimitBytes));
        var job = GetOrCreateSharedJob(jobMemoryLimitBytes);
        nint stdoutRead = 0, stdoutWrite = 0, stderrRead = 0, stderrWrite = 0;
        PROCESS_INFORMATION pi = default;
        try
        {
            var security = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf<SECURITY_ATTRIBUTES>(), bInheritHandle = true };
            if (!CreatePipe(out stdoutRead, out stdoutWrite, ref security, 0) ||
                !CreatePipe(out stderrRead, out stderrWrite, ref security, 0))
                throw Error("CAM-Ausgabekanäle konnten nicht erstellt werden");
            SetHandleInformation(stdoutRead, HANDLE_FLAG_INHERIT, 0);
            SetHandleInformation(stderrRead, HANDLE_FLAG_INHERIT, 0);
            var startup = new STARTUPINFO
            {
                cb = Marshal.SizeOf<STARTUPINFO>(), dwFlags = STARTF_USESTDHANDLES,
                hStdOutput = stdoutWrite, hStdError = stderrWrite, hStdInput = GetStdHandle(STD_INPUT_HANDLE)
            };
            var command = new StringBuilder(string.Join(" ", new[] { Quote(executable) }.Concat(arguments.Select(Quote))));
            if (!CreateProcessW(executable, command, 0, 0, true, CREATE_SUSPENDED | CREATE_NO_WINDOW,
                    0, string.IsNullOrWhiteSpace(workingDirectory) ? null : workingDirectory, ref startup, out pi))
                throw Error("CAM-Prozess konnte nicht angehalten gestartet werden");
            CloseHandle(stdoutWrite); stdoutWrite = 0;
            CloseHandle(stderrWrite); stderrWrite = 0;
            if (!AssignProcessToJobObject(job, pi.hProcess))
                throw Error("CAM-Prozess konnte keinem 8-GiB-Speicherjob zugewiesen werden; Berechnung wurde sicher abgebrochen");
            if (ResumeThread(pi.hThread) == uint.MaxValue)
                throw Error("CAM-Prozess konnte nach Speicherbegrenzung nicht fortgesetzt werden");
            CloseHandle(pi.hThread); pi.hThread = 0;
            var process = Process.GetProcessById((int)pi.dwProcessId);
            CloseHandle(pi.hProcess); pi.hProcess = 0;
            var output = new StreamReader(new FileStream(new Microsoft.Win32.SafeHandles.SafeFileHandle(stdoutRead, true), FileAccess.Read), Encoding.UTF8); stdoutRead = 0;
            var error = new StreamReader(new FileStream(new Microsoft.Win32.SafeHandles.SafeFileHandle(stderrRead, true), FileAccess.Read), Encoding.UTF8); stderrRead = 0;
            return new WindowsJobProcess(job, process, output, error);
        }
        catch
        {
            if (pi.hProcess != 0) TerminateProcess(pi.hProcess, 1);
            CloseIfSet(pi.hThread); CloseIfSet(pi.hProcess); CloseIfSet(stdoutRead); CloseIfSet(stdoutWrite); CloseIfSet(stderrRead); CloseIfSet(stderrWrite);
            throw;
        }
    }

    private static nint GetOrCreateSharedJob(long limitBytes)
    {
        lock (SharedJobLock)
        {
            if (sharedJob != 0)
            {
                if (sharedJobLimitBytes != limitBytes)
                    throw new InvalidOperationException($"CAM job already has aggregate limit {sharedJobLimitBytes}, requested {limitBytes}");
                return sharedJob;
            }
            var job = CreateJobObjectW(0, null);
            if (job == 0) throw Error("CAM-Speicherjob konnte nicht erstellt werden");
            try
            {
                var limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION
                {
                    BasicLimitInformation = new JOBOBJECT_BASIC_LIMIT_INFORMATION
                    {
                        LimitFlags = JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                    },
                    JobMemoryLimit = (nuint)limitBytes
                };
                var size = Marshal.SizeOf<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>();
                var buffer = Marshal.AllocHGlobal(size);
                try
                {
                    Marshal.StructureToPtr(limits, buffer, false);
                    if (!SetInformationJobObject(job, 9, buffer, (uint)size))
                        throw Error("8-GiB-CAM-Speicherlimit konnte nicht gesetzt werden");
                }
                finally { Marshal.FreeHGlobal(buffer); }
                var port = CreateIoCompletionPort(new nint(-1), 0, 0, 1);
                if (port == 0) throw Error("CAM-Job-Ereigniskanal konnte nicht erstellt werden");
                var association = new JOBOBJECT_ASSOCIATE_COMPLETION_PORT { CompletionKey = job, CompletionPort = port };
                var associationSize = Marshal.SizeOf<JOBOBJECT_ASSOCIATE_COMPLETION_PORT>();
                var associationBuffer = Marshal.AllocHGlobal(associationSize);
                try
                {
                    Marshal.StructureToPtr(association, associationBuffer, false);
                    if (!SetInformationJobObject(job, 7, associationBuffer, (uint)associationSize))
                        throw Error("CAM-Job-Ereigniskanal konnte nicht verbunden werden");
                }
                finally { Marshal.FreeHGlobal(associationBuffer); }
                sharedJob = job;
                sharedCompletionPort = port;
                sharedJobLimitBytes = limitBytes;
                AppDomain.CurrentDomain.ProcessExit += (_, _) =>
                {
                    if (sharedJob != 0) CloseHandle(sharedJob);
                    if (sharedCompletionPort != 0) CloseHandle(sharedCompletionPort);
                };
                return job;
            }
            catch { CloseHandle(job); throw; }
        }
    }

    private static void DrainJobEvents(uint waitMilliseconds)
    {
        lock (CompletionPortLock)
        {
            if (sharedCompletionPort == 0) return;
            var wait = waitMilliseconds;
            while (GetQueuedCompletionStatus(sharedCompletionPort, out var message, out _, out _, wait))
            {
                if (message == JOB_OBJECT_MSG_JOB_MEMORY_LIMIT) Interlocked.Increment(ref memoryLimitEvents);
                wait = 0;
            }
        }
    }

    public async Task WaitForExitAsync(CancellationToken cancellationToken = default)
    {
        await process.WaitForExitAsync(cancellationToken);
        // Completion-port delivery can trail process signalling. Pump it at the
        // operation boundary instead of racing an unrelated background task.
        if (process.ExitCode != 0)
            for (var i = 0; i < 20 && Interlocked.Read(ref memoryLimitEvents) == memoryLimitEventsAtStart; i++)
                DrainJobEvents(25);
        DrainJobEvents(0);
    }

    public JobMemoryAccounting QueryMemoryAccounting()
    {
        var size = Marshal.SizeOf<JOBOBJECT_MEMORY_USAGE_INFORMATION>();
        var buffer = Marshal.AllocHGlobal(size);
        try
        {
            if (!QueryInformationJobObject(job, 28, buffer, (uint)size, out _)) throw Error("CAM-Job-Speicherstand konnte nicht gelesen werden");
            var value = Marshal.PtrToStructure<JOBOBJECT_MEMORY_USAGE_INFORMATION>(buffer);
            return new((long)value.JobMemory, (long)value.PeakJobMemoryUsed, sharedJobLimitBytes, QueryActiveProcesses(job));
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    private static uint QueryActiveProcesses(nint job)
    {
        var size = Marshal.SizeOf<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>();
        var buffer = Marshal.AllocHGlobal(size);
        try
        {
            if (!QueryInformationJobObject(job, 1, buffer, (uint)size, out _)) throw Error("CAM-Job-Prozessstand konnte nicht gelesen werden");
            return Marshal.PtrToStructure<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>(buffer).ActiveProcesses;
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    public void Terminate()
    {
        if (!disposed && !process.HasExited) process.Kill(entireProcessTree: true);
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        if (!process.HasExited) process.Kill(entireProcessTree: true);
        process.Dispose();
    }

    private static string Quote(string value) => "\"" + value.Replace("\"", "\\\"") + "\"";
    private static Win32Exception Error(string message) => new(Marshal.GetLastWin32Error(), message);
    private static void CloseIfSet(nint handle) { if (handle != 0) CloseHandle(handle); }

    private const uint CREATE_SUSPENDED = 0x4, CREATE_NO_WINDOW = 0x08000000;
    private const uint JOB_OBJECT_MSG_JOB_MEMORY_LIMIT = 10;
    private const uint JOB_OBJECT_LIMIT_JOB_MEMORY = 0x200, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
    private const uint STARTF_USESTDHANDLES = 0x100, HANDLE_FLAG_INHERIT = 1;
    private const int STD_INPUT_HANDLE = -10;

    [StructLayout(LayoutKind.Sequential)] private struct SECURITY_ATTRIBUTES { public int nLength; public nint lpSecurityDescriptor; [MarshalAs(UnmanagedType.Bool)] public bool bInheritHandle; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] private struct STARTUPINFO { public int cb; public string? lpReserved, lpDesktop, lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute; public uint dwFlags; public short wShowWindow, cbReserved2; public nint lpReserved2, hStdInput, hStdOutput, hStdError; }
    [StructLayout(LayoutKind.Sequential)] private struct PROCESS_INFORMATION { public nint hProcess, hThread; public uint dwProcessId, dwThreadId; }
    [StructLayout(LayoutKind.Sequential)] private struct IO_COUNTERS { public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount; }
    [StructLayout(LayoutKind.Sequential)] private struct JOBOBJECT_BASIC_LIMIT_INFORMATION { public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags; public nuint MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit; public nuint Affinity; public uint PriorityClass, SchedulingClass; }
    [StructLayout(LayoutKind.Sequential)] private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION { public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation; public IO_COUNTERS IoInfo; public nuint ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed; }
    [StructLayout(LayoutKind.Sequential)] private struct JOBOBJECT_MEMORY_USAGE_INFORMATION { public ulong JobMemory, PeakJobMemoryUsed; }
    [StructLayout(LayoutKind.Sequential)] private struct JOBOBJECT_BASIC_ACCOUNTING_INFORMATION { public long TotalUserTime, TotalKernelTime, ThisPeriodTotalUserTime, ThisPeriodTotalKernelTime; public uint TotalPageFaultCount, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses; }
    [StructLayout(LayoutKind.Sequential)] private struct JOBOBJECT_ASSOCIATE_COMPLETION_PORT { public nint CompletionKey, CompletionPort; }

    [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)] private static extern nint CreateJobObjectW(nint attributes, string? name);
    [DllImport("kernel32", SetLastError = true)] private static extern bool SetInformationJobObject(nint job, int infoClass, nint info, uint length);
    [DllImport("kernel32", SetLastError = true)] private static extern bool QueryInformationJobObject(nint job, int infoClass, nint info, uint length, out uint returned);
    [DllImport("kernel32", SetLastError = true)] private static extern bool AssignProcessToJobObject(nint job, nint process);
    [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool CreateProcessW(string application, StringBuilder command, nint processAttributes, nint threadAttributes, bool inheritHandles, uint flags, nint environment, string? directory, ref STARTUPINFO startup, out PROCESS_INFORMATION process);
    [DllImport("kernel32", SetLastError = true)] private static extern bool CreatePipe(out nint read, out nint write, ref SECURITY_ATTRIBUTES attributes, uint size);
    [DllImport("kernel32", SetLastError = true)] private static extern bool SetHandleInformation(nint handle, uint mask, uint flags);
    [DllImport("kernel32")] private static extern nint GetStdHandle(int handle);
    [DllImport("kernel32", SetLastError = true)] private static extern uint ResumeThread(nint thread);
    [DllImport("kernel32", SetLastError = true)] private static extern bool TerminateProcess(nint process, uint code);
    [DllImport("kernel32", SetLastError = true)] private static extern bool TerminateJobObject(nint job, uint code);
    [DllImport("kernel32", SetLastError = true)] private static extern bool CloseHandle(nint handle);
    [DllImport("kernel32", SetLastError = true)] private static extern nint CreateIoCompletionPort(nint fileHandle, nint existingCompletionPort, nuint completionKey, uint concurrentThreads);
    [DllImport("kernel32", SetLastError = true)] private static extern bool GetQueuedCompletionStatus(nint completionPort, out uint bytesTransferred, out nuint completionKey, out nint overlapped, uint milliseconds);
}
