using System.Diagnostics;
using System.Drawing;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;

namespace AsaLauncher;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        using var single = new Mutex(true, @"Local\AsaDesktopLauncher", out bool created);
        if (!created)
        {
            MessageBox.Show("Asa is already running in your system tray.", "Asa", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }

        ApplicationConfiguration.Initialize();
        Application.Run(new AsaContext());
    }
}

internal sealed class AsaContext : ApplicationContext
{
    private readonly NotifyIcon _tray;
    private readonly ToolStripMenuItem _statusItem;
    private readonly LogForm _logForm;
    private readonly Icon _icon;
    private readonly string _botDir;
    private readonly object _procLock = new();
    private JobObject? _job;
    private Process? _child;
    private bool _exiting;

    public AsaContext()
    {
        _icon = LoadEmbeddedIcon();
        _botDir = FindBotDir();

        _logForm = new LogForm(_icon);
        _statusItem = new ToolStripMenuItem("Asa — Starting...") { Enabled = false };

        var menu = new ContextMenuStrip();
        menu.Items.Add(_statusItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Show Logs", null, (_, _) => ShowLogs());
        menu.Items.Add("Restart Asa", null, (_, _) => RestartBot());
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Quit Asa", null, (_, _) => Quit());

        _tray = new NotifyIcon
        {
            Icon = _icon,
            Text = "Asa",
            ContextMenuStrip = menu,
            Visible = true
        };
        _tray.DoubleClick += (_, _) => ShowLogs();

        StartBot();
    }

    private static Icon LoadEmbeddedIcon()
    {
        var asm = Assembly.GetExecutingAssembly();
        using var stream = asm.GetManifestResourceStream("Asa.asa.ico");
        return stream != null ? new Icon(stream) : SystemIcons.Application;
    }

    private static string FindBotDir()
    {
        var baseDir = AppContext.BaseDirectory;
        var direct = Path.Combine(baseDir, "discord-local-ai");
        if (File.Exists(Path.Combine(direct, "src", "start.ts"))) return direct;
        var parent = Path.GetFullPath(Path.Combine(baseDir, "..", "discord-local-ai"));
        if (File.Exists(Path.Combine(parent, "src", "start.ts"))) return parent;
        return baseDir;
    }

    private void ShowLogs()
    {
        if (!_logForm.Visible) _logForm.Show();
        if (_logForm.WindowState == FormWindowState.Minimized) _logForm.WindowState = FormWindowState.Normal;
        _logForm.Activate();
    }

    private void SetStatus(string text)
    {
        void Apply()
        {
            _statusItem.Text = "Asa — " + text;
            _tray.Text = ("Asa: " + text).Length > 63 ? ("Asa: " + text)[..63] : "Asa: " + text;
        }
        if (_logForm.IsHandleCreated) _logForm.BeginInvoke(Apply);
        else Apply();
    }

    private void StartBot()
    {
        lock (_procLock)
        {
            StopBotInternal();
            if (!File.Exists(Path.Combine(_botDir, "src", "start.ts")))
            {
                _logForm.AppendLine($"Could not find discord-local-ai\\src\\start.ts from {_botDir}");
                SetStatus("Missing bot files");
                return;
            }

            SetStatus("Starting...");
            _job = new JobObject();

            var localNode = Path.Combine(_botDir, ".runtime", "node");
            var nodeExe = File.Exists(Path.Combine(localNode, "node.exe"))
                ? Path.Combine(localNode, "node.exe")
                : "node.exe";
            var ollamaDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Ollama");

            var psi = new ProcessStartInfo
            {
                FileName = nodeExe,
                Arguments = "--env-file=.env src/start.ts",
                WorkingDirectory = _botDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };

            var curPath = Environment.GetEnvironmentVariable("PATH") ?? "";
            var extra = new List<string>();
            if (Directory.Exists(localNode)) extra.Add(localNode);
            if (Directory.Exists(ollamaDir)) extra.Add(ollamaDir);
            if (extra.Count > 0) psi.Environment["PATH"] = string.Join(";", extra) + ";" + curPath;

            var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
            proc.OutputDataReceived += (_, e) =>
            {
                if (e.Data == null) return;
                _logForm.AppendLine(e.Data);
                if (e.Data.Contains("Ready as ", StringComparison.Ordinal)) SetStatus("Online");
            };
            proc.ErrorDataReceived += (_, e) =>
            {
                if (e.Data == null) return;
                _logForm.AppendLine(e.Data);
            };
            proc.Exited += (_, _) =>
            {
                if (!_exiting) SetStatus($"Stopped (exit {proc.ExitCode})");
            };

            proc.Start();
            _job.AddProcess(proc.Handle);
            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();
            _child = proc;
        }
    }

    private void RestartBot()
    {
        _logForm.AppendLine("--- Restarting Asa ---");
        StartBot();
    }

    private void StopBotInternal()
    {
        try { _child?.Kill(entireProcessTree: true); } catch { }
        try { _child?.Dispose(); } catch { }
        _child = null;
        try { _job?.Dispose(); } catch { }
        _job = null;
    }

    private void Quit()
    {
        _exiting = true;
        StopBotInternal();
        _tray.Visible = false;
        _tray.Dispose();
        _logForm.AllowClose = true;
        _logForm.Close();
        _icon.Dispose();
        ExitThread();
    }
}

internal sealed class LogForm : Form
{
    private readonly TextBox _box;
    public bool AllowClose { get; set; }

    public LogForm(Icon icon)
    {
        Text = "Asa";
        Icon = icon;
        Width = 860;
        Height = 520;
        BackColor = Color.FromArgb(24, 24, 28);
        ForeColor = Color.Gainsboro;
        StartPosition = FormStartPosition.CenterScreen;

        _box = new TextBox
        {
            Dock = DockStyle.Fill,
            Multiline = true,
            ReadOnly = true,
            ScrollBars = ScrollBars.Vertical,
            BorderStyle = BorderStyle.None,
            BackColor = Color.FromArgb(24, 24, 28),
            ForeColor = Color.Gainsboro,
            Font = new Font("Consolas", 9.5f),
            WordWrap = true
        };
        Controls.Add(_box);

        FormClosing += (_, e) =>
        {
            if (!AllowClose && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                Hide();
            }
        };
    }

    public void AppendLine(string line)
    {
        if (IsDisposed) return;
        if (InvokeRequired)
        {
            try { BeginInvoke(() => AppendLine(line)); } catch { }
            return;
        }
        if (_box.TextLength > 120_000)
        {
            _box.Text = _box.Text[^60_000..];
        }
        _box.AppendText(line + Environment.NewLine);
    }
}

internal sealed class JobObject : IDisposable
{
    private IntPtr _handle;

    public JobObject()
    {
        _handle = CreateJobObject(IntPtr.Zero, null);
        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            BasicLimitInformation = new JOBOBJECT_BASIC_LIMIT_INFORMATION
            {
                LimitFlags = 0x2000 // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            }
        };
        int length = Marshal.SizeOf<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>();
        IntPtr ptr = Marshal.AllocHGlobal(length);
        try
        {
            Marshal.StructureToPtr(info, ptr, false);
            SetInformationJobObject(_handle, 9, ptr, (uint)length);
        }
        finally
        {
            Marshal.FreeHGlobal(ptr);
        }
    }

    public void AddProcess(IntPtr processHandle)
    {
        if (_handle != IntPtr.Zero) AssignProcessToJobObject(_handle, processHandle);
    }

    public void Dispose()
    {
        if (_handle != IntPtr.Zero)
        {
            CloseHandle(_handle);
            _handle = IntPtr.Zero;
        }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string? lpName);

    [DllImport("kernel32.dll")]
    private static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);

    [DllImport("kernel32.dll")]
    private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr hObject);

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }
}
