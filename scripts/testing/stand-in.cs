// For tests on Windows. See stand-in.mjs. Written for the compiler that is a part of Windows, which knows C# up to version 5.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

static class StandIn
{
    [StructLayout(LayoutKind.Sequential)]
    struct StartupInfo
    {
        public int cb;
        public IntPtr reserved, desktop, title;
        public int x, y, xSize, ySize, xCountChars, yCountChars, fillAttribute, flags;
        public short showWindow, cbReserved2;
        public IntPtr reserved2, stdInput, stdOutput, stdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInformation { public IntPtr process, thread; public int processId, threadId; }

    [StructLayout(LayoutKind.Sequential)]
    struct JobLimits
    {
        public long perProcessUserTime, perJobUserTime;
        public uint limitFlags;
        public UIntPtr minimumWorkingSet, maximumWorkingSet;
        public uint activeProcesses;
        public UIntPtr affinity;
        public uint priorityClass, schedulingClass;
        public ulong readOperations, writeOperations, otherOperations, readBytes, writtenBytes, otherBytes;
        public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern void GetStartupInfoW(out StartupInfo info);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessW(string program, StringBuilder line, IntPtr processSecurity, IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string folder, ref StartupInfo startup, out ProcessInformation started);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetCommandLineW();
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObjectW(IntPtr security, string name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, int size);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out uint code);

    const uint Suspended = 0x4, NoWindow = 0x08000000, KillOnClose = 0x2000, SilentBreakaway = 0x1000;

    static int Main()
    {
        string script = Path.ChangeExtension(System.Reflection.Assembly.GetExecutingAssembly().Location, null), first;
        try { using (StreamReader reader = new StreamReader(script, Encoding.UTF8)) first = reader.ReadLine() ?? ""; }
        catch (IOException error) { Console.Error.WriteLine(error.Message); return 127; }
        if (!first.StartsWith("#!", StringComparison.Ordinal)) { Console.Error.WriteLine("No program is named in the first line of " + script); return 127; }
        string program = first.Substring(2).Trim();

        // What it was given goes on as it is, with the same quotes. The first word is the name of this program.
        string line = Marshal.PtrToStringUni(GetCommandLineW()) ?? "";
        int end = line.StartsWith("\"", StringComparison.Ordinal) ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
        string rest = end <= 0 || end >= line.Length ? "" : line.Substring(end);

        // Also the input, the output and what else is open, and the environment and the folder.
        StartupInfo startup; ProcessInformation started;
        GetStartupInfoW(out startup);
        if (!CreateProcessW(program, new StringBuilder("\"" + program + "\" \"" + script + "\"" + rest), IntPtr.Zero, IntPtr.Zero, true, Suspended | NoWindow, IntPtr.Zero, null, ref startup, out started))
        {
            Console.Error.WriteLine("Windows does not start " + program + " (" + Marshal.GetLastWin32Error() + ")");
            return 127;
        }
        // The script ends with this program, and what the script has started does not: a test must see when Solum leaves that running.
        JobLimits limits = new JobLimits();
        limits.limitFlags = KillOnClose | SilentBreakaway;
        IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
        SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(JobLimits)));
        AssignProcessToJobObject(job, started.process);
        ResumeThread(started.thread);
        WaitForSingleObject(started.process, 0xFFFFFFFF);
        uint code;
        GetExitCodeProcess(started.process, out code);
        return unchecked((int)code);
    }
}
