// For tests on Windows. See stand-in.mjs. Written for the compiler that is a part of Windows, which knows C# up to version 5.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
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

    [StructLayout(LayoutKind.Sequential)]
    struct StartupInfoEx { public StartupInfo info; public IntPtr attributes; }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern void GetStartupInfoW(out StartupInfo info);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessW(string program, StringBuilder line, IntPtr processSecurity, IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string folder, ref StartupInfoEx startup, out ProcessInformation started);
    [DllImport("kernel32.dll")] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll")] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetCommandLineW();
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObjectW(IntPtr security, string name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, int size);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out uint code);

    const uint NoWindow = 0x08000000, Extended = 0x00080000, KillOnClose = 0x2000, SilentBreakaway = 0x1000;

    /// What this program was given itself, and nothing that it has opened: a program that the script leaves behind would keep that too.
    static IntPtr[] Open(StartupInfo info)
    {
        List<IntPtr> all = new List<IntPtr> { info.stdInput, info.stdOutput, info.stdError };
        // How the C library, and Node, hand on what is open: a number, a letter for each, and each.
        int count = info.reserved2 == IntPtr.Zero || info.cbReserved2 < 4 ? 0 : Marshal.ReadInt32(info.reserved2);
        for (int i = 0; i < count; i++) all.Add(Marshal.ReadIntPtr(info.reserved2, 4 + count + i * IntPtr.Size));
        return all.Where(handle => (long)handle != 0 && (long)handle != -1 && (long)handle != -2).Distinct().ToArray();
    }

    /// Windows only keeps where these are, so they stay there until this program is over.
    static IntPtr Keep(IntPtr[] handles)
    {
        IntPtr place = Marshal.AllocHGlobal(Math.Max(1, handles.Length) * IntPtr.Size);
        Marshal.Copy(handles, 0, place, handles.Length);
        return place;
    }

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
        StartupInfoEx startup = new StartupInfoEx(); ProcessInformation started;
        GetStartupInfoW(out startup.info);
        startup.info.cb = Marshal.SizeOf(typeof(StartupInfoEx));
        IntPtr[] open = Open(startup.info);
        // The script ends with this program, and what the script has started does not: a test must see when Solum leaves that running.
        // It is in the job from its first moment. Put in after its start, it would stay for ever if this program was ended in between.
        JobLimits limits = new JobLimits();
        limits.limitFlags = KillOnClose | SilentBreakaway;
        IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
        SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(JobLimits)));
        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
        startup.attributes = Marshal.AllocHGlobal(size);
        InitializeProcThreadAttributeList(startup.attributes, 2, 0, ref size);
        UpdateProcThreadAttribute(startup.attributes, 0, (IntPtr)0x20002, Keep(open), (IntPtr)(open.Length * IntPtr.Size), IntPtr.Zero, IntPtr.Zero);
        UpdateProcThreadAttribute(startup.attributes, 0, (IntPtr)0x2000D, Keep(new[] { job }), (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero);
        if (!CreateProcessW(program, new StringBuilder("\"" + program + "\" \"" + script + "\"" + rest), IntPtr.Zero, IntPtr.Zero, true, NoWindow | Extended, IntPtr.Zero, null, ref startup, out started))
        {
            Console.Error.WriteLine("Windows does not start " + program + " (" + Marshal.GetLastWin32Error() + ")");
            return 127;
        }
        WaitForSingleObject(started.process, 0xFFFFFFFF);
        uint code;
        GetExitCodeProcess(started.process, out code);
        return unchecked((int)code);
    }
}
