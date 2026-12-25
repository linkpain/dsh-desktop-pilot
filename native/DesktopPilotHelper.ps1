# DSH Desktop Pilot native helper.
# Persistent JSON-lines process: reads one request per line on stdin and writes
# one response per line on stdout. Windows PowerShell 5.1 compatible; ASCII only.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'

[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName WindowsBase

$script:sensitiveApps = @('password', 'credential', 'payment', 'checkout', 'bank', 'wallet', 'security', 'sign in', 'login')
$script:redactPasswords = $true

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class DesktopPilotNative
{
    [DllImport("user32.dll")]
    public static extern bool SetProcessDPIAware();

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extra);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

    [DllImport("user32.dll")]
    public static extern uint MapVirtualKey(uint code, uint mapType);

    [DllImport("user32.dll")]
    public static extern short GetAsyncKeyState(int vk);

    [DllImport("user32.dll")]
    static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint count, INPUT[] inputs, int size);

    [DllImport("user32.dll")]
    public static extern IntPtr WindowFromPoint(POINT pt);

    [DllImport("user32.dll")]
    static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);

    public static long RootWindow(long hwnd)
    {
        return GetAncestor(new IntPtr(hwnd), 2).ToInt64(); // GA_ROOT
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int maxCount);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll")]
    static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    static extern int GetWindowLong(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll")]
    static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("user32.dll")]
    public static extern bool ScreenToClient(IntPtr hWnd, ref POINT pt);

    [DllImport("user32.dll")]
    public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern IntPtr PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct LASTINPUTINFO
    {
        public uint cbSize;
        public uint dwTime;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct HARDWAREINPUT
    {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct INPUTUNION
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT
    {
        public uint type;
        public INPUTUNION U;
    }

    const uint LEFTDOWN = 0x0002;
    const uint LEFTUP = 0x0004;
    const uint RIGHTDOWN = 0x0008;
    const uint RIGHTUP = 0x0010;
    const uint WHEEL = 0x0800;
    const uint KEYUP = 0x0002;
    const uint EXTENDED = 0x0001;
    const uint UNICODE = 0x0004;
    const int VK_F9 = 0x78;

    static readonly Dictionary<string, byte> NamedKeys = new Dictionary<string, byte> {
        {"enter", 0x0D}, {"tab", 0x09}, {"esc", 0x1B}, {"space", 0x20},
        {"backspace", 0x08}, {"delete", 0x2E}, {"up", 0x26}, {"down", 0x28},
        {"left", 0x25}, {"right", 0x27}, {"home", 0x24}, {"end", 0x23},
        {"pageup", 0x21}, {"pagedown", 0x22},
        {"ctrl", 0x11}, {"alt", 0x12}, {"shift", 0x10}, {"win", 0x5B}
    };
    static readonly HashSet<byte> ExtendedKeys = new HashSet<byte> {
        0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E
    };

    static int VirtualKey(string token)
    {
        string key = token.Trim().ToLowerInvariant();
        if (key.Length == 1)
        {
            char c = key[0];
            if (c >= 'a' && c <= 'z') return 0x41 + (c - 'a');
            if (c >= '0' && c <= '9') return 0x30 + (c - '0');
        }
        byte named;
        if (NamedKeys.TryGetValue(key, out named)) return named;
        if (key.Length >= 2 && key[0] == 'f' && key[1] >= '1' && key[1] <= '9')
        {
            int number;
            if (int.TryParse(key.Substring(1), out number) && number >= 1 && number <= 12)
                return 0x6F + number;
        }
        throw new Exception("Unsupported key: " + key);
    }

    static void KeyEvent(int vk, bool up)
    {
        uint flags = up ? KEYUP : 0;
        if (ExtendedKeys.Contains((byte)vk)) flags |= EXTENDED;
        uint scan = MapVirtualKey((uint)vk, 0);
        keybd_event((byte)vk, (byte)scan, flags, UIntPtr.Zero);
    }

    static bool escDown;
    static int lastEscTick;

    public static bool StopPressed()
    {
        if ((GetAsyncKeyState(VK_F9) & 0x8001) != 0) return true;
        short esc = GetAsyncKeyState(0x1B);
        bool down = (esc & 0x8000) != 0;
        if (down && !escDown)
        {
            int now = Environment.TickCount;
            if (lastEscTick != 0 && unchecked(now - lastEscTick) <= 650)
            {
                lastEscTick = 0;
                escDown = true;
                return true;
            }
            lastEscTick = now;
        }
        escDown = down;
        return false;
    }

    /// <summary>Screen rectangles of visible Win32 password edit controls under a window.</summary>
    public static int[][] PasswordRects(long hwnd)
    {
        List<int[]> found = new List<int[]>();
        EnumChildWindows(new IntPtr(hwnd), delegate(IntPtr child, IntPtr lParam)
        {
            if (!IsWindowVisible(child)) return true;
            if ((GetWindowLong(child, -16) & 0x20) == 0) return true;
            RECT rect;
            if (!GetWindowRect(child, out rect)) return true;
            if (rect.Right > rect.Left && rect.Bottom > rect.Top)
                found.Add(new int[] { rect.Left, rect.Top, rect.Right - rect.Left, rect.Bottom - rect.Top });
            return true;
        }, IntPtr.Zero);
        return found.ToArray();
    }

    /// <summary>Whether a window handle is a password edit control.</summary>
    public static bool IsPasswordHandle(long hwnd)
    {
        if (hwnd == 0) return false;
        return (GetWindowLong(new IntPtr(hwnd), -16) & 0x20) != 0;
    }

    /// <summary>Whether the window under a screen point is a password edit control.</summary>
    public static bool IsPasswordAt(int x, int y)
    {
        POINT point = new POINT();
        point.X = x;
        point.Y = y;
        IntPtr hwnd = WindowFromPoint(point);
        if (hwnd == IntPtr.Zero) return false;
        return IsPasswordHandle(hwnd.ToInt64());
    }

    public static string WindowTitle(long hwnd)
    {
        StringBuilder text = new StringBuilder(512);
        GetWindowText(new IntPtr(hwnd), text, text.Capacity);
        return text.ToString();
    }

    public static string WindowProcess(long hwnd)
    {
        try
        {
            uint pid;
            GetWindowThreadProcessId(new IntPtr(hwnd), out pid);
            if (pid == 0) return "";
            using (Process process = Process.GetProcessById((int)pid))
                return process.ProcessName;
        }
        catch (Exception) { return ""; }
    }

    public static uint LastInputTick()
    {
        LASTINPUTINFO info = new LASTINPUTINFO();
        info.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
        if (!GetLastInputInfo(ref info)) return 0;
        return info.dwTime;
    }

    public static long HwndAt(int x, int y)
    {
        POINT point = new POINT();
        point.X = x;
        point.Y = y;
        return WindowFromPoint(point).ToInt64();
    }

    public static string ClassOf(long hwnd)
    {
        StringBuilder text = new StringBuilder(256);
        GetClassName(new IntPtr(hwnd), text, text.Capacity);
        return text.ToString();
    }

    public static void ButtonClick(long hwnd)
    {
        SendMessage(new IntPtr(hwnd), 0x00F5, IntPtr.Zero, IntPtr.Zero);
    }

    public static void MessageLeftClick(long hwnd, int screenX, int screenY)
    {
        POINT point = new POINT();
        point.X = screenX;
        point.Y = screenY;
        ScreenToClient(new IntPtr(hwnd), ref point);
        IntPtr lParam = new IntPtr((point.Y << 16) | (point.X & 0xFFFF));
        PostMessage(new IntPtr(hwnd), 0x0201, new IntPtr(1), lParam);
        PostMessage(new IntPtr(hwnd), 0x0202, IntPtr.Zero, lParam);
    }

    public static void MoveTo(int x, int y)
    {
        if (!SetCursorPos(x, y)) throw new Exception("SetCursorPos failed");
    }

    public static void Click(int x, int y, string button, int count)
    {
        MoveTo(x, y);
        Thread.Sleep(35);
        string name = (button ?? "left").ToLowerInvariant();
        uint down = name == "right" ? RIGHTDOWN : LEFTDOWN;
        uint up = name == "right" ? RIGHTUP : LEFTUP;
        for (int i = 0; i < count; i++)
        {
            mouse_event(down, 0, 0, 0, UIntPtr.Zero);
            Thread.Sleep(35);
            mouse_event(up, 0, 0, 0, UIntPtr.Zero);
            if (i + 1 < count) Thread.Sleep(70);
        }
        Thread.Sleep(40);
    }

    public static void Drag(int x1, int y1, int x2, int y2, int duration)
    {
        MoveTo(x1, y1);
        Thread.Sleep(60);
        mouse_event(LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
        Thread.Sleep(60);
        int steps = Math.Max(12, duration / 20);
        int delay = Math.Max(5, duration / steps);
        try
        {
            for (int i = 1; i <= steps; i++)
            {
                double t = (double)i / steps;
                int x = (int)Math.Round(x1 + (x2 - x1) * t);
                int y = (int)Math.Round(y1 + (y2 - y1) * t);
                SetCursorPos(x, y);
                Thread.Sleep(delay);
            }
        }
        finally
        {
            Thread.Sleep(60);
            mouse_event(LEFTUP, 0, 0, 0, UIntPtr.Zero);
        }
        Thread.Sleep(60);
    }

    public static void Wheel(int notches)
    {
        int amount = Math.Abs(notches);
        int delta = notches > 0 ? 120 : -120;
        for (int i = 0; i < amount; i++)
        {
            mouse_event(WHEEL, 0, 0, delta, UIntPtr.Zero);
            Thread.Sleep(25);
        }
    }

    public static void PressCombo(string chord)
    {
        string[] parts = chord.Trim().ToLowerInvariant().Split('+');
        if (parts.Length == 0) throw new Exception("Empty key chord");
        List<int> modifiers = new List<int>();
        int keyVk = 0;
        foreach (string part in parts)
        {
            string token = part.Trim();
            if (token == "ctrl" || token == "alt" || token == "shift" || token == "win")
                modifiers.Add(VirtualKey(token));
            else
            {
                if (keyVk != 0) throw new Exception("Only one main key is allowed");
                keyVk = VirtualKey(token);
            }
        }
        if (keyVk == 0) throw new Exception("Missing main key");
        foreach (int vk in modifiers)
        {
            KeyEvent(vk, false);
            Thread.Sleep(12);
        }
        KeyEvent(keyVk, false);
        Thread.Sleep(35);
        KeyEvent(keyVk, true);
        for (int i = modifiers.Count - 1; i >= 0; i--)
        {
            Thread.Sleep(12);
            KeyEvent(modifiers[i], true);
        }
        Thread.Sleep(35);
    }

    static INPUT UnicodeKey(ushort scan, bool up)
    {
        INPUT input = new INPUT();
        input.type = 1;
        input.U.ki.wVk = 0;
        input.U.ki.wScan = scan;
        input.U.ki.dwFlags = UNICODE | (up ? KEYUP : 0);
        input.U.ki.time = 0;
        input.U.ki.dwExtraInfo = IntPtr.Zero;
        return input;
    }

    public static void SendText(string text)
    {
        if (text == null) throw new Exception("Missing text");
        int size = Marshal.SizeOf(typeof(INPUT));
        int position = 0;
        while (position < text.Length)
        {
            if (StopPressed()) throw new Exception("STOP_PRESSED");
            int take = Math.Min(48, text.Length - position);
            INPUT[] batch = new INPUT[take * 2];
            for (int i = 0; i < take; i++)
            {
                ushort unit = text[position + i];
                batch[i * 2] = UnicodeKey(unit, false);
                batch[i * 2 + 1] = UnicodeKey(unit, true);
            }
            uint sent = SendInput((uint)batch.Length, batch, size);
            if (sent != batch.Length)
                throw new Exception("SendInput sent " + sent + " of " + batch.Length + " keyboard events");
            position += take;
            Thread.Sleep(15);
        }
        Thread.Sleep(40);
    }
}

public static class DesktopPilotWatcher
{
    static Thread worker;
    static volatile bool running;
    static readonly object gate = new object();
    static Bitmap latest;
    static long latestStart;
    static int generation;
    static int width;
    static int height;
    static int targetFps = 8;
    static int monitorIndex = 0;
    static string lastHash = "";
    static Exception lastError;

    public static bool IsRunning { get { return running; } }
    public static int Generation { get { lock (gate) { return generation; } } }
    public static int Width { get { lock (gate) { return width; } } }
    public static int Height { get { lock (gate) { return height; } } }
    public static string LastError { get { lock (gate) { return lastError == null ? "" : lastError.Message; } } }
    public static int Monitor { get { lock (gate) { return monitorIndex; } } }

    public static Rectangle BoundsFor(int index)
    {
        System.Windows.Forms.Screen primary = System.Windows.Forms.Screen.PrimaryScreen;
        if (index <= 0 || primary == null) return primary.Bounds;
        int current = 1;
        foreach (System.Windows.Forms.Screen screen in System.Windows.Forms.Screen.AllScreens)
        {
            if (screen.Primary) continue;
            if (current == index) return screen.Bounds;
            current++;
        }
        throw new ArgumentOutOfRangeException("index", "Selected monitor is unavailable");
    }

    public static void Start(int fps, int monitor)
    {
        BoundsFor(monitor);
        if (running && monitorIndex == monitor && targetFps == Math.Max(1, Math.Min(30, fps))) return;
        if (running) Stop();
        targetFps = Math.Max(1, Math.Min(30, fps));
        monitorIndex = Math.Max(0, monitor);
        lastError = null;
        running = true;
        worker = new Thread(Loop);
        worker.IsBackground = true;
        worker.Name = "DesktopPilotWatcher";
        worker.Start();
    }

    public static void Stop()
    {
        running = false;
        Thread t = worker;
        if (t != null)
        {
            try { t.Join(2000); } catch (Exception) { }
        }
        worker = null;
        lock (gate)
        {
            if (latest != null) { latest.Dispose(); latest = null; }
            generation = 0;
            lastHash = "";
        }
    }

    // A new capture can have the same content hash as the previous one.
    public static bool WaitForNextCapture(int timeoutMs)
    {
        long requested = Stopwatch.GetTimestamp();
        Stopwatch elapsed = Stopwatch.StartNew();
        lock (gate)
        {
            while (running && latestStart <= requested)
            {
                int remaining = timeoutMs - (int)elapsed.ElapsedMilliseconds;
                if (remaining <= 0) return false;
                System.Threading.Monitor.Wait(gate, remaining);
            }
            return running;
        }
    }

    static void Loop()
    {
        while (running)
        {
            Stopwatch timer = Stopwatch.StartNew();
            try
            {
                Rectangle bounds = BoundsFor(monitorIndex);
                long started = Stopwatch.GetTimestamp();
                Bitmap bitmap = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb);
                using (Graphics graphics = Graphics.FromImage(bitmap))
                {
                    graphics.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);
                }
                string hash = HashBitmap(bitmap);
                lock (gate)
                {
                    if (!running) { bitmap.Dispose(); break; }
                    if (hash != lastHash) { generation++; lastHash = hash; }
                    if (latest != null) latest.Dispose();
                    latest = bitmap;
                    latestStart = started;
                    System.Threading.Monitor.PulseAll(gate);
                    width = bounds.Width;
                    height = bounds.Height;
                }
            }
            catch (Exception error)
            {
                lock (gate) { lastError = error; }
                Thread.Sleep(250);
            }
            int wait = (1000 / targetFps) - (int)timer.ElapsedMilliseconds;
            if (wait > 0) Thread.Sleep(wait);
        }
    }

    static string HashBitmap(Bitmap bitmap)
    {
        Rectangle rect = new Rectangle(0, 0, bitmap.Width, bitmap.Height);
        BitmapData data = bitmap.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
        try
        {
            int stride = Math.Abs(data.Stride);
            byte[] bytes = new byte[stride * bitmap.Height];
            Marshal.Copy(data.Scan0, bytes, 0, bytes.Length);
            ulong hash = 1469598103934665603UL;
            int step = 16;
            for (int i = 0; i + 7 < bytes.Length; i += step)
            {
                for (int j = 0; j < 8; j++) { hash ^= bytes[i + j]; hash *= 1099511628211UL; }
            }
            return hash.ToString("x16");
        }
        finally { bitmap.UnlockBits(data); }
    }

    public static int SaveLatest(string path)
    {
        lock (gate)
        {
            if (latest == null) throw new Exception("No frame captured yet");
            latest.Save(path, ImageFormat.Jpeg);
            return generation;
        }
    }
}
'@ -ReferencedAssemblies 'System.Drawing','System.Windows.Forms','System.Core'

Add-Type -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class DesktopPilotOverlay
{
    private static readonly object Gate = new object();
    private static OverlayForm form;
    private static Thread thread;
    private static readonly ManualResetEvent ready = new ManualResetEvent(false);

    public static void Ensure()
    {
        lock (Gate)
        {
            if (form != null && !form.IsDisposed)
            {
                ready.WaitOne(5000);
                return;
            }
            ready.Reset();
            form = null;
            thread = new Thread(delegate()
            {
                try
                {
                    OverlayForm f = new OverlayForm();
                    f.Load += delegate(object s, EventArgs e) { ready.Set(); };
                    f.FormClosed += delegate(object s, FormClosedEventArgs e) { ready.Set(); };
                    form = f;
                    Application.Run(f);
                }
                catch
                {
                    ready.Set();
                }
            });
            thread.IsBackground = true;
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
        }
        ready.WaitOne(5000);
    }

    public static void Show(string kind, string label, string text, string mode, string action,
        int x, int y, int toX, int toY, int step,
        int tx, int ty, int tw, int th,
        bool hasPoint, bool hasTarget, bool hasTo)
    {
        Ensure();
        OverlayForm f = form;
        if (f == null || f.IsDisposed || !f.IsHandleCreated) return;
        try
        {
            f.Invoke(new Action(delegate()
            {
                f.Apply(kind, label, text, mode, action, x, y, toX, toY, step, tx, ty, tw, th, hasPoint, hasTarget, hasTo);
            }));
        }
        catch { }
    }

    public static void Hide()
    {
        OverlayForm f = form;
        if (f == null || f.IsDisposed || !f.IsHandleCreated) return;
        try
        {
            f.Invoke(new Action(delegate() { f.Clear(); }));
        }
        catch { }
    }

    public static bool IsReady()
    {
        OverlayForm f = form;
        return f != null && !f.IsDisposed && f.IsHandleCreated;
    }

    public static bool IsActive()
    {
        OverlayForm f = form;
        return f != null && !f.IsDisposed && f.IsActive;
    }

    public static void Shutdown()
    {
        OverlayForm f = form;
        form = null;
        if (f != null && !f.IsDisposed && f.IsHandleCreated)
        {
            try { f.BeginInvoke(new Action(delegate() { f.Close(); })); }
            catch { }
        }
    }

    private sealed class OverlayForm : Form
    {
        [DllImport("user32.dll")]
        private static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint affinity);

        private readonly System.Windows.Forms.Timer timer;
        private bool active;
        private string kind = "";
        private string label = "";
        private string text = "";
        private string mode = "";
        private string action = "";
        private int x;
        private int y;
        private int toX;
        private int toY;
        private int step;
        private int tx;
        private int ty;
        private int tw;
        private int th;
        private bool hasPoint;
        private bool hasTarget;
        private bool hasTo;

        public bool IsActive
        {
            get { return active; }
        }

        public OverlayForm()
        {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            TopMost = true;
            Bounds = SystemInformation.VirtualScreen;
            BackColor = Color.Lime;
            TransparencyKey = Color.Lime;
            DoubleBuffered = true;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);
            timer = new System.Windows.Forms.Timer();
            timer.Tick += delegate(object s, EventArgs e)
            {
                timer.Stop();
                Clear();
            };
            this.Load += delegate(object s, EventArgs e)
            {
                try
                {
                    if (!SetWindowDisplayAffinity(this.Handle, 0x11))
                    {
                        SetWindowDisplayAffinity(this.Handle, 0x01);
                    }
                }
                catch { }
            };
        }

        protected override bool ShowWithoutActivation
        {
            get { return true; }
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ExStyle |= 0x00000020 | 0x00000080 | 0x08000000;
                return cp;
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x0084)
            {
                m.Result = (IntPtr)(-1);
                return;
            }
            base.WndProc(ref m);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && timer != null)
            {
                timer.Dispose();
            }
            base.Dispose(disposing);
        }

        public void Apply(string kindValue, string labelValue, string textValue, string modeValue, string actionValue,
            int px, int py, int qx, int qy, int stepValue,
            int bx, int by, int bw, int bh,
            bool hp, bool ht, bool hto)
        {
            kind = kindValue ?? "";
            label = labelValue ?? "";
            text = textValue ?? "";
            mode = modeValue ?? "";
            action = actionValue ?? "";
            x = px;
            y = py;
            toX = qx;
            toY = qy;
            step = stepValue;
            tx = bx;
            ty = by;
            tw = bw;
            th = bh;
            hasPoint = hp;
            hasTarget = ht;
            hasTo = hto;
            active = true;
            timer.Stop();
            int ms = 4000;
            if (kind == "guide") ms = 120000;
            else if (kind == "answer") ms = 12000;
            else if (kind == "question") ms = 20000;
            timer.Interval = ms;
            timer.Start();
            Invalidate();
        }

        public void Clear()
        {
            active = false;
            timer.Stop();
            Invalidate();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.Clear(BackColor);
            if (!active || !hasPoint && !hasTarget && string.IsNullOrEmpty(label) && string.IsNullOrEmpty(text) && step <= 0)
            {
                return;
            }
            g.SmoothingMode = SmoothingMode.None;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
            int W = ClientSize.Width;
            int H = ClientSize.Height;
            Color ink = Color.FromArgb(255, 12, 20, 28);
            Color cyan = Color.FromArgb(255, 0, 200, 255);
            Color yellow = Color.FromArgb(255, 255, 200, 0);

            if (hasTarget && tw > 0 && th > 0)
            {
                Rectangle r = new Rectangle(tx, ty, tw, th);
                r.Inflate(4, 4);
                using (Pen outer = new Pen(ink, 7f))
                {
                    g.DrawRectangle(outer, r);
                }
                using (Pen bright = new Pen(kind == "guide" ? yellow : cyan, 3f))
                {
                    g.DrawRectangle(bright, r);
                }
            }

            if (kind == "guide")
            {
                Rectangle r = Rectangle.Empty;
                if (hasTarget && tw > 0 && th > 0)
                {
                    r = new Rectangle(tx, ty, tw, th);
                    r.Inflate(10, 10);
                }
                else if (hasPoint)
                {
                    r = new Rectangle(x - 28, y - 28, 56, 56);
                }
                if (!r.IsEmpty)
                {
                    using (Pen outer = new Pen(ink, 7f))
                    {
                        g.DrawEllipse(outer, r);
                    }
                    using (Pen bright = new Pen(yellow, 3f))
                    {
                        g.DrawEllipse(bright, r);
                    }
                }
            }

            if (hasPoint && hasTarget && tw > 0 && th > 0)
            {
                int cxp = tx + tw / 2;
                int cyp = ty + th / 2;
                if (Math.Abs(cxp - x) + Math.Abs(cyp - y) > 30)
                {
                    DrawArrow(g, x, y, cxp, cyp, cyan, ink);
                }
            }
            if (hasPoint && hasTo)
            {
                if (Math.Abs(toX - x) + Math.Abs(toY - y) > 20)
                {
                    DrawArrow(g, x, y, toX, toY, cyan, ink);
                }
            }

            if (step > 0)
            {
                int anchorX = hasTarget && tw > 0 && th > 0 ? tx : x;
                int anchorY = hasTarget && tw > 0 && th > 0 ? ty : y;
                int bx = Clamp(anchorX - 26, 4, W - 30);
                int by = Clamp(anchorY - 26, 4, H - 30);
                using (SolidBrush b = new SolidBrush(cyan))
                {
                    g.FillEllipse(b, bx, by, 26, 26);
                }
                using (Pen p = new Pen(ink, 2f))
                {
                    g.DrawEllipse(p, bx, by, 26, 26);
                }
                using (Font f = new Font("Segoe UI", 10f, FontStyle.Bold))
                using (SolidBrush wb = new SolidBrush(Color.White))
                using (StringFormat sf = new StringFormat())
                {
                    sf.Alignment = StringAlignment.Center;
                    sf.LineAlignment = StringAlignment.Center;
                    g.DrawString(step.ToString(), f, wb, new RectangleF(bx, by, 26, 26), sf);
                }
            }

            if (kind == "answer" || kind == "question")
            {
                string title = kind == "answer" ? "Answer" : "Confirm";
                int cw = Math.Min(480, Math.Max(120, W - 40));
                int ch = Math.Min(Math.Max(40, H - 40), CardHeight(g, title, text, cw));
                int cx = Math.Max(20, (W - cw) / 2);
                int cy = 20;
                DrawCard(g, title, text, kind == "question" ? yellow : cyan, cx, cy, cw);
            }
            else if (!string.IsNullOrEmpty(label))
            {
                int cw = Math.Min(380, Math.Max(120, W - 16));
                int ch = CardHeight(g, "Desktop Pilot", label, cw);
                int chClamped = Math.Min(Math.Max(40, H - 16), ch);
                int cx = hasPoint ? x - cw / 2 : W - cw - 16;
                int cy = hasTarget && th > 0 ? ty + th + 14 : y + 30;
                if (cy + chClamped > H - 8)
                {
                    cy = hasTarget && th > 0 ? ty - chClamped - 14 : y - chClamped - 14;
                }
                cx = Clamp(cx, 8, Math.Max(8, W - cw - 8));
                cy = Clamp(cy, 8, Math.Max(8, H - chClamped - 8));
                DrawCard(g, "Desktop Pilot", label, cyan, cx, cy, cw);
            }

            if (hasPoint)
            {
                using (Pen p = new Pen(ink, 5f))
                {
                    g.DrawEllipse(p, x - 16, y - 16, 32, 32);
                }
                using (Pen p = new Pen(cyan, 3f))
                {
                    g.DrawEllipse(p, x - 12, y - 12, 24, 24);
                }
                Point[] pts = new Point[]
                {
                    new Point(x, y),
                    new Point(x + 3, y + 17),
                    new Point(x + 7, y + 13),
                    new Point(x + 11, y + 21),
                    new Point(x + 15, y + 19),
                    new Point(x + 11, y + 11),
                    new Point(x + 18, y + 11)
                };
                using (SolidBrush b = new SolidBrush(Color.White))
                {
                    g.FillPolygon(b, pts);
                }
                using (Pen p = new Pen(ink, 2f))
                {
                    g.DrawPolygon(p, pts);
                }
            }
        }

        private static int CardHeight(Graphics g, string title, string body, int width)
        {
            using (Font tf = new Font("Microsoft YaHei UI", 9f, FontStyle.Bold))
            using (Font bf = new Font("Microsoft YaHei UI", 10f, FontStyle.Regular))
            {
                SizeF ts = g.MeasureString(title, tf, width - 24);
                SizeF bs = string.IsNullOrEmpty(body) ? SizeF.Empty : g.MeasureString(body, bf, width - 24);
                return Math.Max(40, (int)Math.Ceiling(ts.Height + bs.Height) + 30);
            }
        }

        private static void DrawCard(Graphics g, string title, string body, Color accent, int cx, int cy, int cw)
        {
            int ch = CardHeight(g, title, body, cw);
            Rectangle r = new Rectangle(cx, cy, cw, ch);
            using (SolidBrush bg = new SolidBrush(Color.FromArgb(255, 16, 24, 34)))
            {
                g.FillRectangle(bg, r);
            }
            using (Pen p = new Pen(accent, 1f))
            {
                g.DrawRectangle(p, r.X, r.Y, r.Width - 1, r.Height - 1);
            }
            using (Font tf = new Font("Microsoft YaHei UI", 9f, FontStyle.Bold))
            using (Font bf = new Font("Microsoft YaHei UI", 10f, FontStyle.Regular))
            {
                using (SolidBrush tb = new SolidBrush(accent))
                {
                    g.DrawString(title, tf, tb, r.X + 12, r.Y + 8);
                }
                RectangleF br = new RectangleF(r.X + 12, r.Y + 28, r.Width - 24, r.Height - 34);
                using (SolidBrush bb = new SolidBrush(Color.White))
                {
                    g.DrawString(body ?? "", bf, bb, br);
                }
            }
        }

        private static void DrawArrow(Graphics g, int x1, int y1, int x2, int y2, Color color, Color outline)
        {
            double dx = x2 - x1;
            double dy = y2 - y1;
            double len = Math.Sqrt(dx * dx + dy * dy);
            if (len < 24) return;
            float ux = (float)(dx / len);
            float uy = (float)(dy / len);
            int ex = (int)(x2 - ux * 12);
            int ey = (int)(y2 - uy * 12);
            using (Pen p = new Pen(outline, 7f))
            {
                p.StartCap = LineCap.Round;
                p.EndCap = LineCap.Round;
                g.DrawLine(p, x1, y1, ex, ey);
            }
            using (Pen p = new Pen(color, 3f))
            {
                p.StartCap = LineCap.Round;
                p.EndCap = LineCap.Round;
                g.DrawLine(p, x1, y1, ex, ey);
            }
            float px = -uy;
            float py = ux;
            PointF[] pts = new PointF[]
            {
                new PointF(x2, y2),
                new PointF(x2 - ux * 16 + px * 8, y2 - uy * 16 + py * 8),
                new PointF(x2 - ux * 16 - px * 8, y2 - uy * 16 - py * 8)
            };
            using (SolidBrush b = new SolidBrush(color))
            {
                g.FillPolygon(b, pts);
            }
            using (Pen p = new Pen(outline, 2f))
            {
                g.DrawPolygon(p, pts);
            }
        }

        private static int Clamp(int value, int min, int max)
        {
            if (value < min) return min;
            if (value > max) return max;
            return value;
        }
    }
}
'@ -ReferencedAssemblies 'System.Drawing','System.Windows.Forms','System.Core'

[DesktopPilotNative]::SetProcessDPIAware() | Out-Null

function Write-Reply {
    param($Value)
    $json = $Value | ConvertTo-Json -Compress -Depth 8
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
}

$frameDir = Join-Path ([System.IO.Path]::GetTempPath()) 'dsh-desktop-pilot'
$script:lastInputTick = $null
$script:aiInputUntil = 0
$script:lastBackgroundElement = $null

function Get-RequestMode {
    param($Request)
    if ($Request.PSObject.Properties.Name -contains 'mode') {
        return ([string]$Request.mode).ToLowerInvariant()
    }
    return 'drive'
}

function Mark-AiInput {
    $script:aiInputUntil = [Environment]::TickCount + 1200
}

function Get-UiElementAtPoint {
    param([int]$X, [int]$Y)
    try {
        return [System.Windows.Automation.AutomationElement]::FromPoint((New-Object System.Windows.Point($X, $Y)))
    }
    catch { return $null }
}

function Get-UiBounds {
    param($Element)
    if ($null -eq $Element) { return $null }
    try {
        $rect = $Element.Current.BoundingRectangle
        if ($rect.IsEmpty) { return $null }
        return @{ x = [int]$rect.X; y = [int]$rect.Y; width = [int]$rect.Width; height = [int]$rect.Height }
    }
    catch { return $null }
}

function Get-UiInfo {
    param($Element)
    if ($null -eq $Element) { return $null }
    try {
        $name = [string]$Element.Current.Name
        $password = $false
        try { $password = [bool]$Element.Current.IsPassword } catch { }
        try {
            $nativeHandle = [long]$Element.Current.NativeWindowHandle
            if (($nativeHandle -ne 0) -and [DesktopPilotNative]::IsPasswordHandle($nativeHandle)) {
                $password = $true
            }
        }
        catch { }
        if ($password) { $name = '[password field]' }
        $runtimeId = ''
        try { $runtimeId = $Element.GetRuntimeId() -join '.' } catch { }
        return @{
            name = $name
            runtimeId = $runtimeId
            processId = [int]$Element.Current.ProcessId
            enabled = [bool]$Element.Current.IsEnabled
            offscreen = [bool]$Element.Current.IsOffscreen
            role = [string]$Element.Current.ControlType.ProgrammaticName
            automationId = [string]$Element.Current.AutomationId
            bounds = (Get-UiBounds $Element)
            password = $password
        }
    }
    catch { return $null }
}

function Get-ForegroundInfo {
    return Get-WindowInfo ([long][DesktopPilotNative]::GetForegroundWindow())
}

function Get-WindowInfo {
    param([long]$handle)
    if ($handle -eq 0) {
        return @{ hwnd = 0; title = ''; process = ''; className = '' }
    }
    return @{
        hwnd = $handle
        title = [string][DesktopPilotNative]::WindowTitle($handle)
        process = [string][DesktopPilotNative]::WindowProcess($handle)
        className = [string][DesktopPilotNative]::ClassOf($handle)
    }
}

function Test-SensitiveWindow {
    param([string]$Title, [string]$Process)
    $haystack = (($Title + ' ' + $Process).ToLowerInvariant())
    foreach ($needle in $script:sensitiveApps) {
        $text = [string]$needle
        if ([string]::IsNullOrWhiteSpace($text)) { continue }
        if ($haystack.Contains($text.ToLowerInvariant())) { return $true }
    }
    return $false
}

function Get-PrivacyAssessment {
    $info = Get-ForegroundInfo
    if (Test-SensitiveWindow $info.title $info.process) {
        return @{ blocked = $true; reason = 'sensitive-app'; regions = @(); window = $info }
    }
    $regions = @()
    if ($script:redactPasswords -and ($info.hwnd -ne 0)) {
        try {
            $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$info.hwnd)
            if ($null -ne $root) {
                $condition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::IsPasswordProperty, $true)
                $fields = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
                for ($i = 0; $i -lt $fields.Count; $i++) {
                    $bounds = Get-UiBounds $fields.Item($i)
                    if ($null -ne $bounds) {
                        if (($bounds.width -gt 0) -and ($bounds.height -gt 0)) { $regions += $bounds }
                    }
                }
            }
        }
        catch { }
        try {
            $nativeRects = [DesktopPilotNative]::PasswordRects([long]$info.hwnd)
            foreach ($rect in $nativeRects) {
                if (($null -ne $rect) -and ($rect.Length -ge 4)) {
                    $candidate = @{ x = [int]$rect[0]; y = [int]$rect[1]; width = [int]$rect[2]; height = [int]$rect[3] }
                    $duplicate = $false
                    foreach ($existing in $regions) {
                        if (($existing.x -eq $candidate.x) -and ($existing.y -eq $candidate.y) -and
                            ($existing.width -eq $candidate.width) -and ($existing.height -eq $candidate.height)) {
                            $duplicate = $true
                            break
                        }
                    }
                    if (-not $duplicate) { $regions += $candidate }
                }
            }
        }
        catch { }
    }
    return @{ blocked = $false; reason = ''; regions = $regions; window = $info }
}

function Get-ControlCandidates {
    param($Screen)
    $window = Get-ForegroundInfo
    if (($window.hwnd -eq 0) -or (Test-SensitiveWindow $window.title $window.process)) { return }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$window.hwnd)
    if ($null -eq $root) { return }
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $queue = New-Object System.Collections.Queue
    $queue.Enqueue($root)
    $clock = [System.Diagnostics.Stopwatch]::StartNew()
    $visited = 0
    $found = 0
    while (($queue.Count -gt 0) -and ($visited -lt 120) -and ($clock.ElapsedMilliseconds -lt 250)) {
        $item = $walker.GetFirstChild($queue.Dequeue())
        while (($null -ne $item) -and ($visited -lt 120) -and ($clock.ElapsedMilliseconds -lt 250)) {
            $visited++
            $current = $item.Current
            if ((-not $current.IsOffscreen) -and $current.IsEnabled -and (-not $current.IsPassword)) {
                $queue.Enqueue($item)
                $role = $current.ControlType.ProgrammaticName
                if ($role -match '^ControlType\.(Button|Edit|CheckBox|RadioButton|ComboBox|TabItem|MenuItem|ListItem|Hyperlink|TreeItem)$') {
                    $box = Get-UiBounds $item
                    if (($null -ne $box) -and $Screen.Contains([int]$box.x, [int]$box.y) -and
                        $Screen.Contains([int]($box.x + $box.width - 1), [int]($box.y + $box.height - 1))) {
                        $info = Get-UiInfo $item
                        if (($null -ne $info) -and (-not $info.password) -and $info.runtimeId) {
                            # Names and identifiers stay at the Host for hit testing.
                            @{ ok = $true; window = $window; element = $info }
                            $found++
                            if ($found -ge 32) { return }
                        }
                    }
                }
            }
            $item = $walker.GetNextSibling($item)
        }
    }
}

function Convert-FrameCoordinates {
    param($Request, $Screen)
    foreach ($suffix in @('', '1', '2')) {
        $x = 'x' + $suffix
        $y = 'y' + $suffix
        if ($Request.PSObject.Properties.Name -contains $x) {
            $Request.$x = [int]$Request.$x + $Screen.X
            $Request.$y = [int]$Request.$y + $Screen.Y
        }
    }
}

function Protect-BitmapFile {
    param([string]$Path, $Regions, $Screen)
    if (($null -eq $Regions) -or ($Regions.Count -eq 0)) { return }
    $source = [System.Drawing.Bitmap]::FromFile($Path)
    $copy = New-Object System.Drawing.Bitmap($source)
    $source.Dispose()
    try {
        $graphics = [System.Drawing.Graphics]::FromImage($copy)
        $brush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::Black)
        try {
            foreach ($region in $Regions) {
                $graphics.FillRectangle($brush, [int]($region.x - $Screen.X), [int]($region.y - $Screen.Y), [int]$region.width, [int]$region.height)
            }
        }
        finally {
            $brush.Dispose()
            $graphics.Dispose()
        }
        $copy.Save($Path, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    }
    finally { $copy.Dispose() }
}

function Invoke-BackgroundClick {
    param([int]$X, [int]$Y, [string]$Button, [int]$Count)
    if ($Button -ne 'left' -or $Count -ne 1) {
        return @{ ok = $false; error = 'background mode supports only single left clicks' }
    }
    $element = Get-UiElementAtPoint $X $Y
    $script:lastBackgroundElement = $element
    $first = $element
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $attempts = 0
    while (($null -ne $element) -and ($attempts -lt 6)) {
        try {
            $pattern = $null
            if ($element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
                $pattern.Invoke()
                $script:lastBackgroundElement = $element
                return @{ ok = $true; background = $true; method = 'invoke'; bounds = (Get-UiBounds $element); element = (Get-UiInfo $element) }
            }
            if ($element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
                $pattern.Select()
                $script:lastBackgroundElement = $element
                return @{ ok = $true; background = $true; method = 'select'; bounds = (Get-UiBounds $element); element = (Get-UiInfo $element) }
            }
            if ($element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
                $pattern.Toggle()
                $script:lastBackgroundElement = $element
                return @{ ok = $true; background = $true; method = 'toggle'; bounds = (Get-UiBounds $element); element = (Get-UiInfo $element) }
            }
            if ($element.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) {
                if ($pattern.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Collapsed) {
                    $pattern.Expand()
                }
                else {
                    $pattern.Collapse()
                }
                $script:lastBackgroundElement = $element
                return @{ ok = $true; background = $true; method = 'expand'; bounds = (Get-UiBounds $element); element = (Get-UiInfo $element) }
            }
        }
        catch { }
        try { $element = $walker.GetParent($element) } catch { $element = $null }
        $attempts += 1
    }
    $hwnd = [DesktopPilotNative]::HwndAt($X, $Y)
    if ($hwnd -ne 0) {
        $className = [DesktopPilotNative]::ClassOf($hwnd)
        $bounds = if ($null -ne $first) { Get-UiBounds $first } else { $null }
        $info = if ($null -ne $first) { Get-UiInfo $first } else { @{ name = ''; role = $className; automationId = ''; bounds = $bounds } }
        if ($className -like '*BUTTON*') {
            [DesktopPilotNative]::ButtonClick($hwnd)
            return @{ ok = $true; background = $true; method = 'bm_click'; bounds = $bounds; element = $info }
        }
        [DesktopPilotNative]::MessageLeftClick($hwnd, $X, $Y)
        return @{ ok = $true; background = $true; method = 'window_message'; bounds = $bounds; element = $info }
    }
    if ($null -ne $first) {
        try {
            $first.SetFocus()
            $script:lastBackgroundElement = $first
            return @{ ok = $true; background = $true; method = 'focus'; bounds = (Get-UiBounds $first); element = (Get-UiInfo $first) }
        }
        catch { }
    }
    return @{ ok = $false; error = 'no UIA element with a background action at this point' }
}

function Scroll-Background {
    param([int]$X, [int]$Y, [int]$DeltaY, [bool]$HasPoint)
    $element = $null
    if ($HasPoint) {
        $element = Get-UiElementAtPoint $X $Y
    }
    else {
        try { $element = [System.Windows.Automation.AutomationElement]::FocusedElement } catch { $element = $null }
    }
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $attempts = 0
    while (($null -ne $element) -and ($attempts -lt 6)) {
        try {
            $pattern = $null
            if ($element.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern, [ref]$pattern)) {
                $amount = if ($DeltaY -gt 0) { [System.Windows.Automation.ScrollAmount]::SmallDecrement } else { [System.Windows.Automation.ScrollAmount]::SmallIncrement }
                $steps = [Math]::Min(10, [Math]::Abs($DeltaY))
                for ($i = 0; $i -lt $steps; $i++) {
                    $pattern.Scroll([System.Windows.Automation.ScrollAmount]::NoAmount, $amount)
                }
                return @{ ok = $true; background = $true; method = 'scroll'; bounds = (Get-UiBounds $element); element = (Get-UiInfo $element) }
            }
        }
        catch { }
        try { $element = $walker.GetParent($element) } catch { $element = $null }
        $attempts += 1
    }
    return @{ ok = $false; error = 'no scrollable UIA element at this point' }
}

function Get-BackgroundTextTarget {
    $element = $script:lastBackgroundElement
    if ($null -eq $element) {
        try { $element = [System.Windows.Automation.AutomationElement]::FocusedElement } catch { $element = $null }
    }
    return $element
}

function Type-Background {
    param([string]$Text)
    $element = Get-BackgroundTextTarget
    $script:lastBackgroundElement = $null
    if ($null -ne $element) {
        try {
            $pattern = $null
            if ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
                $pattern.SetValue($Text)
                return @{ ok = $true; background = $true; method = 'value'; bounds = (Get-UiBounds $element); element = (Get-UiInfo $element) }
            }
        }
        catch { }
    }
    return @{ ok = $false; error = 'Background text target does not support ValuePattern. No keyboard input was sent.' }
}

function Merge-Reply {
    param([hashtable]$Reply, [hashtable]$Extra)
    foreach ($key in $Extra.Keys) { $Reply[$key] = $Extra[$key] }
    return $Reply
}

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $id = $null
    try {
        $req = $line | ConvertFrom-Json
        $id = $req.id
        $cmd = [string]$req.cmd
        if ($cmd -in @('move','click','drag','scroll','uia.info','uia.controls','overlay.show','frame')) {
            $screenBounds = [DesktopPilotWatcher]::BoundsFor([DesktopPilotWatcher]::Monitor)
            Convert-FrameCoordinates $req $screenBounds
        }
        switch ($cmd) {
            'ping' {
                $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
                $cursor = [System.Windows.Forms.Cursor]::Position
                $screens = @()
                foreach ($screen in (@([System.Windows.Forms.Screen]::PrimaryScreen) + @([System.Windows.Forms.Screen]::AllScreens | Where-Object { -not $_.Primary }))) {
                    $screens += @{
                        x = $screen.Bounds.X; y = $screen.Bounds.Y;
                        width = $screen.Bounds.Width; height = $screen.Bounds.Height;
                        primary = [bool]$screen.Primary
                    }
                }
                Write-Reply @{
                    id = $id; ok = $true; version = 1;
                    screen = @{ x = $bounds.X; y = $bounds.Y; width = $bounds.Width; height = $bounds.Height };
                    screens = $screens; monitor = [int][DesktopPilotWatcher]::Monitor;
                    cursor = @{ x = $cursor.X; y = $cursor.Y }
                }
            }
            'poll' {
                $tick = [DesktopPilotNative]::LastInputTick()
                $now = [Environment]::TickCount
                $userInput = $false
                if ($tick -ne 0) {
                    if ($null -eq $script:lastInputTick) {
                        $script:lastInputTick = $tick
                    }
                    elseif ($tick -ne $script:lastInputTick) {
                        $script:lastInputTick = $tick
                        if ($now -gt $script:aiInputUntil) { $userInput = $true }
                    }
                }
                Write-Reply @{ id = $id; ok = $true; pressed = [DesktopPilotNative]::StopPressed(); userInput = $userInput }
            }
            'watch.start' {
                $script:lastBackgroundElement = $null
                $fps = 8
                if ($req.PSObject.Properties.Name -contains 'fps') { $fps = [int]$req.fps }
                $monitor = 0
                if ($req.PSObject.Properties.Name -contains 'monitor') { $monitor = [int]$req.monitor }
                [DesktopPilotWatcher]::Start($fps, $monitor)
                Write-Reply @{
                    id = $id; ok = $true; running = [DesktopPilotWatcher]::IsRunning;
                    generation = [DesktopPilotWatcher]::Generation;
                    width = [DesktopPilotWatcher]::Width; height = [DesktopPilotWatcher]::Height; fps = $fps;
                    monitor = [int][DesktopPilotWatcher]::Monitor
                }
            }
            'watch.stop' {
                $script:lastBackgroundElement = $null
                [DesktopPilotWatcher]::Stop()
                Write-Reply @{ id = $id; ok = $true; running = $false }
            }
            'frame' {
                if (($req.PSObject.Properties.Name -contains 'afterAction') -and $req.afterAction) {
                    if (-not [DesktopPilotWatcher]::WaitForNextCapture(2000)) {
                        throw 'No fresh capture after action'
                    }
                }
                $since = -1
                if ($req.PSObject.Properties.Name -contains 'since') { $since = [int]$req.since }
                $force = $false
                if ($req.PSObject.Properties.Name -contains 'force') { $force = [bool]$req.force }
                if (-not [DesktopPilotWatcher]::IsRunning) {
                    [DesktopPilotWatcher]::Start(8, 0)
                }
                $waited = 0
                while (([DesktopPilotWatcher]::Generation -eq 0) -and ($waited -lt 2000)) {
                    Start-Sleep -Milliseconds 50
                    $waited += 50
                }
                if ([DesktopPilotWatcher]::Generation -eq 0) {
                    $watchError = [DesktopPilotWatcher]::LastError
                    if ($watchError -eq '') { $watchError = 'continuous capture did not produce a frame' }
                    throw $watchError
                }
                $gen = [DesktopPilotWatcher]::Generation
                $w = [DesktopPilotWatcher]::Width
                $h = [DesktopPilotWatcher]::Height
                $cursor = [System.Windows.Forms.Cursor]::Position
                $privacy = Get-PrivacyAssessment
                if ($privacy.blocked) {
                    Write-Reply @{
                        id = $id; ok = $true; changed = $false; sensitive = $true; blocked = $true;
                        reason = $privacy.reason; generation = $gen; width = $w; height = $h;
                        cursor = @{ x = $cursor.X; y = $cursor.Y }
                    }
                }
                elseif ($force -or ($since -lt 0) -or ($gen -ne $since)) {
                    if (-not (Test-Path -LiteralPath $frameDir)) {
                        New-Item -ItemType Directory -Path $frameDir -Force | Out-Null
                    }
                    $file = Join-Path $frameDir ('frame-' + [guid]::NewGuid().ToString('N') + '.jpg')
                    $savedGeneration = [DesktopPilotWatcher]::SaveLatest($file)
                    $redacted = $false
                    if (($null -ne $privacy.regions) -and ($privacy.regions.Count -gt 0)) {
                        Protect-BitmapFile $file $privacy.regions $screenBounds
                        $redacted = $true
                    }
                    Write-Reply @{
                        id = $id; ok = $true; changed = $true; generation = $savedGeneration;
                        path = $file; mime = 'image/jpeg'; width = $w; height = $h;
                        redacted = $redacted; foregroundHwnd = $privacy.window.hwnd;
                        cursor = @{ x = ($cursor.X - $screenBounds.X); y = ($cursor.Y - $screenBounds.Y) }
                    }
                }
                else {
                    Write-Reply @{
                        id = $id; ok = $true; changed = $false; generation = $gen;
                        width = $w; height = $h; cursor = @{ x = $cursor.X; y = $cursor.Y }
                    }
                }
            }
            'capture' {
                if (-not (Test-Path -LiteralPath $frameDir)) {
                    New-Item -ItemType Directory -Path $frameDir -Force | Out-Null
                }
                $monitor = 0
                if ($req.PSObject.Properties.Name -contains 'monitor') { $monitor = [int]$req.monitor }
                $bounds = [DesktopPilotWatcher]::BoundsFor($monitor)
                $cursor = [System.Windows.Forms.Cursor]::Position
                $privacy = Get-PrivacyAssessment
                if ($privacy.blocked) {
                    Write-Reply @{
                        id = $id; ok = $true; sensitive = $true; blocked = $true;
                        reason = $privacy.reason; width = $bounds.Width; height = $bounds.Height;
                        cursor = @{ x = $cursor.X; y = $cursor.Y }
                    }
                }
                else {
                    $file = Join-Path $frameDir ('frame-' + [guid]::NewGuid().ToString('N') + '.jpg')
                    $bitmap = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
                    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
                    try {
                        $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
                        $bitmap.Save($file, [System.Drawing.Imaging.ImageFormat]::Jpeg)
                    }
                    finally {
                        $graphics.Dispose()
                        $bitmap.Dispose()
                    }
                    $redacted = $false
                    if (($null -ne $privacy.regions) -and ($privacy.regions.Count -gt 0)) {
                        Protect-BitmapFile $file $privacy.regions $bounds
                        $redacted = $true
                    }
                    Write-Reply @{
                        id = $id; ok = $true; path = $file; mime = 'image/jpeg';
                        width = $bounds.Width; height = $bounds.Height; monitor = $monitor;
                        redacted = $redacted;
                        cursor = @{ x = $cursor.X; y = $cursor.Y }
                    }
                }
            }
            'move' {
                $mode = Get-RequestMode $req
                if (($mode -eq 'guide') -or ($mode -eq 'dry-run')) {
                    Write-Reply @{ id = $id; ok = $true; skipped = $true; mode = $mode }
                }
                elseif ($mode -eq 'background') {
                    Write-Reply @{ id = $id; ok = $true; background = $true; virtual = $true; mode = $mode }
                }
                else {
                    Mark-AiInput
                    [DesktopPilotNative]::MoveTo([int]$req.x, [int]$req.y)
                    Mark-AiInput
                    Write-Reply @{ id = $id; ok = $true; mode = $mode }
                }
            }
            'click' {
                $mode = Get-RequestMode $req
                $button = if ($req.PSObject.Properties.Name -contains 'button') { [string]$req.button } else { 'left' }
                $count = if ($req.PSObject.Properties.Name -contains 'count') { [int]$req.count } else { 1 }
                if (($mode -eq 'guide') -or ($mode -eq 'dry-run')) {
                    Write-Reply @{ id = $id; ok = $true; skipped = $true; mode = $mode }
                }
                elseif ($mode -eq 'background') {
                    $result = Invoke-BackgroundClick ([int]$req.x) ([int]$req.y) $button $count
                    Write-Reply (Merge-Reply @{ id = $id; mode = $mode } $result)
                }
                else {
                    Mark-AiInput
                    [DesktopPilotNative]::Click([int]$req.x, [int]$req.y, $button, $count)
                    Mark-AiInput
                    Write-Reply @{ id = $id; ok = $true; mode = $mode }
                }
            }
            'drag' {
                $mode = Get-RequestMode $req
                if (($mode -eq 'guide') -or ($mode -eq 'dry-run')) {
                    Write-Reply @{ id = $id; ok = $true; skipped = $true; mode = $mode }
                }
                elseif ($mode -eq 'background') {
                    Write-Reply @{ id = $id; ok = $false; error = 'background mode does not support drag; use drive mode'; mode = $mode }
                }
                else {
                    $duration = if ($req.PSObject.Properties.Name -contains 'duration') { [int]$req.duration } else { 350 }
                    Mark-AiInput
                    [DesktopPilotNative]::Drag([int]$req.x1, [int]$req.y1, [int]$req.x2, [int]$req.y2, $duration)
                    Mark-AiInput
                    Write-Reply @{ id = $id; ok = $true; mode = $mode }
                }
            }
            'scroll' {
                $mode = Get-RequestMode $req
                if (($mode -eq 'guide') -or ($mode -eq 'dry-run')) {
                    Write-Reply @{ id = $id; ok = $true; skipped = $true; mode = $mode }
                }
                elseif ($mode -eq 'background') {
                    $hasPoint = ($req.PSObject.Properties.Name -contains 'x') -and ($req.PSObject.Properties.Name -contains 'y')
                    $px = if ($hasPoint) { [int]$req.x } else { 0 }
                    $py = if ($hasPoint) { [int]$req.y } else { 0 }
                    $result = Scroll-Background $px $py ([int]$req.deltaY) $hasPoint
                    Write-Reply (Merge-Reply @{ id = $id; mode = $mode } $result)
                }
                else {
                    if (($req.PSObject.Properties.Name -contains 'x') -and ($req.PSObject.Properties.Name -contains 'y')) {
                        Mark-AiInput
                        [DesktopPilotNative]::MoveTo([int]$req.x, [int]$req.y)
                        Start-Sleep -Milliseconds 50
                    }
                    Mark-AiInput
                    [DesktopPilotNative]::Wheel([int]$req.deltaY)
                    Mark-AiInput
                    Write-Reply @{ id = $id; ok = $true; mode = $mode }
                }
            }
            'type' {
                $mode = Get-RequestMode $req
                if (($mode -eq 'guide') -or ($mode -eq 'dry-run')) {
                    Write-Reply @{ id = $id; ok = $true; skipped = $true; mode = $mode }
                }
                elseif ($mode -eq 'background') {
                    $result = Type-Background ([string]$req.text)
                    Write-Reply (Merge-Reply @{ id = $id; mode = $mode } $result)
                }
                else {
                    Mark-AiInput
                    [DesktopPilotNative]::SendText([string]$req.text)
                    Mark-AiInput
                    Write-Reply @{ id = $id; ok = $true; mode = $mode }
                }
            }
            'key' {
                $script:lastBackgroundElement = $null
                $mode = Get-RequestMode $req
                if (($mode -eq 'guide') -or ($mode -eq 'dry-run')) {
                    Write-Reply @{ id = $id; ok = $true; skipped = $true; mode = $mode }
                }
                else {
                    Mark-AiInput
                    [DesktopPilotNative]::PressCombo([string]$req.keys)
                    Mark-AiInput
                    Write-Reply @{ id = $id; ok = $true; mode = $mode }
                }
            }
            'privacy.configure' {
                $apps = @()
                if ($req.PSObject.Properties.Name -contains 'apps') {
                    foreach ($app in @($req.apps)) {
                        $text = [string]$app
                        if (-not [string]::IsNullOrWhiteSpace($text)) { $apps += $text }
                    }
                }
                $script:sensitiveApps = $apps
                if ($req.PSObject.Properties.Name -contains 'redactPasswords') {
                    $script:redactPasswords = [bool]$req.redactPasswords
                }
                Write-Reply @{ id = $id; ok = $true; apps = $apps.Count; redactPasswords = [bool]$script:redactPasswords }
            }
            'privacy.status' {
                Write-Reply @{ id = $id; ok = $true; apps = $script:sensitiveApps.Count; redactPasswords = [bool]$script:redactPasswords }
            }
            'window.current' {
                Write-Reply @{ id = $id; ok = $true; hwnd = [long][DesktopPilotNative]::GetForegroundWindow() }
            }
            'uia.controls' {
                $candidates = @(Get-ControlCandidates $screenBounds)
                Write-Reply @{ id = $id; ok = $true; controls = $candidates; origin = @{ x = $screenBounds.X; y = $screenBounds.Y } }
            }
            'uia.info' {
                $hasPoint = ($req.PSObject.Properties.Name -contains 'x') -and ($req.PSObject.Properties.Name -contains 'y')
                $px = if ($hasPoint) { [int]$req.x } else { $null }
                $py = if ($hasPoint) { [int]$req.y } else { $null }
                if ($hasPoint) {
                    $element = Get-UiElementAtPoint $px $py
                    $handle = [DesktopPilotNative]::RootWindow([DesktopPilotNative]::HwndAt($px, $py))
                    $window = Get-WindowInfo $handle
                }
                elseif (($req.PSObject.Properties.Name -contains 'backgroundText') -and $req.backgroundText) {
                    $element = Get-BackgroundTextTarget
                    $window = Get-ForegroundInfo
                    try {
                        $target = $element
                        while ($null -ne $target) {
                            $handle = [long]$target.Current.NativeWindowHandle
                            if ($handle -ne 0) {
                                $window = Get-WindowInfo ([DesktopPilotNative]::RootWindow($handle))
                                break
                            }
                            $target = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($target)
                        }
                    } catch { }
                }
                else {
                    try { $element = [System.Windows.Automation.AutomationElement]::FocusedElement } catch { $element = $null }
                    $window = Get-ForegroundInfo
                }
                Write-Reply @{
                    id = $id; ok = $true; point = if ($hasPoint) { @{ x = $px; y = $py } } else { $null };
                    element = (Get-UiInfo $element); bounds = (Get-UiBounds $element); window = $window
                }
            }
            'overlay.show' {
                $kind = if ($req.PSObject.Properties.Name -contains 'kind') { [string]$req.kind } else { 'action' }
                $label = if ($req.PSObject.Properties.Name -contains 'label') { [string]$req.label } else { '' }
                $text = if ($req.PSObject.Properties.Name -contains 'text') { [string]$req.text } else { '' }
                $mode = if ($req.PSObject.Properties.Name -contains 'mode') { [string]$req.mode } else { 'background' }
                $action = if ($req.PSObject.Properties.Name -contains 'action') { [string]$req.action } else { '' }
                $hasPoint = ($req.PSObject.Properties.Name -contains 'x') -and ($req.PSObject.Properties.Name -contains 'y')
                $px = if ($hasPoint) { [int]$req.x } else { 0 }
                $py = if ($hasPoint) { [int]$req.y } else { 0 }
                $hasTo = ($req.PSObject.Properties.Name -contains 'toX') -and ($req.PSObject.Properties.Name -contains 'toY')
                $toX = if ($hasTo) { [int]$req.toX } else { 0 }
                $toY = if ($hasTo) { [int]$req.toY } else { 0 }
                $hasTarget = ($req.PSObject.Properties.Name -contains 'target') -and ($null -ne $req.target)
                $tx = 0
                $ty = 0
                $tw = 0
                $th = 0
                if ($hasTarget) {
                    $tx = [int]$req.target.x
                    $ty = [int]$req.target.y
                    $tw = [int]$req.target.width
                    $th = [int]$req.target.height
                    if (($tw -le 0) -or ($th -le 0)) { $hasTarget = $false }
                }
                $step = if ($req.PSObject.Properties.Name -contains 'step') { [int]$req.step } else { 0 }
                $virtual = [System.Windows.Forms.SystemInformation]::VirtualScreen
                $toX += $screenBounds.X
                $toY += $screenBounds.Y
                $px -= $virtual.X
                $py -= $virtual.Y
                $toX -= $virtual.X
                $toY -= $virtual.Y
                $tx -= $virtual.X
                $ty -= $virtual.Y
                [DesktopPilotOverlay]::Show($kind, $label, $text, $mode, $action, $px, $py, $toX, $toY, $step, $tx, $ty, $tw, $th, [bool]$hasPoint, [bool]$hasTarget, [bool]$hasTo)
                Write-Reply @{ id = $id; ok = $true; shown = [bool][DesktopPilotOverlay]::IsActive(); ready = [bool][DesktopPilotOverlay]::IsReady(); kind = $kind }
            }
            'overlay.hide' {
                [DesktopPilotOverlay]::Hide()
                Write-Reply @{ id = $id; ok = $true }
            }
            'overlay.status' {
                Write-Reply @{ id = $id; ok = $true; ready = [bool][DesktopPilotOverlay]::IsReady(); active = [bool][DesktopPilotOverlay]::IsActive() }
            }
            'exit' {
                [DesktopPilotWatcher]::Stop()
                [DesktopPilotOverlay]::Shutdown()
                Write-Reply @{ id = $id; ok = $true }
                break
            }
            default {
                Write-Reply @{ id = $id; ok = $false; error = ('Unknown command: ' + $cmd) }
            }
        }
    }
    catch {
        $message = $_.Exception.Message
        if ($message -eq $null) { $message = 'helper error' }
        Write-Reply @{ id = $id; ok = $false; error = [string]$message }
    }
    if ($cmd -eq 'exit') { break }
}

[DesktopPilotWatcher]::Stop()
