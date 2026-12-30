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

$nativeSource = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Drawing.Drawing2D;
using System.Windows.Forms;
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

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc proc, IntPtr extra);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hwnd, int mode);
    public static bool HostedCalculator(long handle)
    {
        if (ClassOf(handle) != "ApplicationFrameWindow" ||
            !String.Equals(WindowProcess(handle), "ApplicationFrameHost", StringComparison.OrdinalIgnoreCase)) return false;
        bool matches = false;
        EnumChildWindows(new IntPtr(handle), delegate(IntPtr w, IntPtr extra) {
            long child = w.ToInt64();
            if (ClassOf(child) == "Windows.UI.Core.CoreWindow" &&
                String.Equals(WindowProcess(child), "CalculatorApp", StringComparison.OrdinalIgnoreCase)) matches = true;
            return !matches;
        }, IntPtr.Zero);
        return matches;
    }
    public static long[] AppWindows(string name, string cls)
    {
        var found = new List<long>();
        EnumWindows(delegate(IntPtr w, IntPtr extra) {
            long h = w.ToInt64();
            if (IsWindowVisible(w) && ((String.Equals(ClassOf(h), cls, StringComparison.OrdinalIgnoreCase)
                && String.Equals(WindowProcess(h), name, StringComparison.OrdinalIgnoreCase))
                || (name == "CalculatorApp" && HostedCalculator(h))) && WindowTitle(h).Length > 0) found.Add(h);
            return true;
        }, IntPtr.Zero);
        return found.ToArray();
    }
    public static void Activate(long handle)
    {
        IntPtr w = new IntPtr(handle);
        if (IsIconic(w)) ShowWindowAsync(w, 9);
        SetForegroundWindow(w);
    }
    public static bool OnScreen(long handle, Rectangle screen)
    {
        RECT r;
        IntPtr w = new IntPtr(handle);
        return IsWindowVisible(w) && !IsIconic(w) && GetWindowRect(w, out r)
            && screen.Contains(r.Left + (r.Right-r.Left)/2, r.Top + (r.Bottom-r.Top)/2);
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
    // Keep the named handle alive across the watch session. The OS also
    // releases it on helper exit. No thread-affine mutex ownership is used.
    static Mutex sessionHandle;
    static void ClaimDesktop()
    {
        bool created;
        Mutex handle = new Mutex(false, @"Local\DesktopPilot.Watch.v3", out created);
        if (!created) {
            handle.Dispose();
            throw new InvalidOperationException("PILOT_DESKTOP_BUSY");
        }
        sessionHandle = handle;
    }

    static int targetFps = 8;
    static readonly AutoResetEvent refreshNow = new AutoResetEvent(false);

    // Only compare a small tile locally during idle periods. This tile
    // never reaches SaveLatest, the host, or a model.
    static Point? lastClick;
    static long lastClickAt;
    public static void ObserveClick(int x, int y)
    {
        lock (gate)
        {
            if (!running) return;
            lastClick = new Point(x, y);
            lastClickAt = Stopwatch.GetTimestamp();
        }
    }
    static bool PointerChanged(Rectangle screen)
    {
        Point pointer = System.Windows.Forms.Cursor.Position;
        if (TileChanged(screen, pointer)) return true;
        Point? click;
        lock (gate)
        {
            if (Stopwatch.GetTimestamp() - lastClickAt > 8L * Stopwatch.Frequency) lastClick = null;
            click = lastClick;
        }
        return click.HasValue && click.Value != pointer && TileChanged(screen, click.Value);
    }
    static bool TileChanged(Rectangle screen, Point p)
    {
        if (!screen.Contains(p)) return false;
        Rectangle tile = Rectangle.Intersect(screen, new Rectangle(p.X - 80, p.Y - 48, 160, 96));
        using (Bitmap sample = new Bitmap(tile.Width, tile.Height, PixelFormat.Format24bppRgb))
        {
            using (Graphics g = Graphics.FromImage(sample))
                g.CopyFromScreen(tile.Location, Point.Empty, tile.Size);
            lock (gate)
            {
                if (latest == null) return true;
                tile.Offset(-screen.X, -screen.Y);
                using (Bitmap old = latest.Clone(tile, PixelFormat.Format24bppRgb))
                    return HashBitmap(old) != HashBitmap(sample);
            }
        }
    }
    static int monitorIndex = 0;
    static string lastHash = "";
    static Exception lastError;

    public static bool IsRunning { get { return running; } }
    public static int Generation { get { lock (gate) { return generation; } } }
    public static int Width { get { lock (gate) { return width; } } }
    public static int Height { get { lock (gate) { return height; } } }
    public static string LastError { get { lock (gate) { return lastError == null ? "" : lastError.Message; } } }
    public static int Monitor { get { lock (gate) { return monitorIndex; } } }

    static string layout;
    static volatile bool invalidLayout;
    public static string Layout { get { return layout; } }

    public static Rectangle BoundsFor(int index)
    {
        DesktopPilot.Display screen;
        try { screen = DesktopPilot.Display.At(index); }
        catch {
            if (running) invalidLayout = true;
            throw;
        }
        if (running && (invalidLayout || screen.Key != layout)) {
            invalidLayout = true;
            throw new InvalidOperationException("DISPLAY_CHANGED");
        }
        return screen.Bounds;
    }

    public static void Start(int fps, int monitor, string expected)
    {
        string key = DesktopPilot.Display.At(monitor).Key;
        if ((!String.IsNullOrEmpty(expected) && key != expected) ||
            (running && (invalidLayout || layout != key))) throw new InvalidOperationException("DISPLAY_CHANGED");
        if (running && monitorIndex == monitor && targetFps == Math.Max(0, Math.Min(30, fps))) return;
        if (running) Stop();
        ClaimDesktop();
        layout = key;
        invalidLayout = false;
        targetFps = Math.Max(0, Math.Min(30, fps));
        monitorIndex = Math.Max(0, monitor);
        lastError = null;
        running = true;
        worker = new Thread(Loop);
        worker.IsBackground = true;
        worker.Name = "DesktopPilotWatcher";
        try { worker.Start(); }
        catch { Stop(); throw; }
    }

    public static void Stop()
    {
        running = false;
        refreshNow.Set();
        Thread t = worker;
        if (t != null)
        {
            try { t.Join(2000); } catch (Exception) { }
        }
        worker = null;
        lock (gate)
        {
            if (latest != null) { latest.Dispose(); latest = null; }
            lastClick = null;
            generation = 0;
            lastHash = "";
        }
        if (sessionHandle != null) { sessionHandle.Dispose(); sessionHandle = null; }
    }

    // A new capture can have the same content hash as the previous one.
    public static bool WaitForNextCapture(int timeoutMs)
    {
        long requested = Stopwatch.GetTimestamp();
        refreshNow.Set();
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
        DesktopPilot.Display.PhysicalPixels();
        Stopwatch idle = Stopwatch.StartNew();
        Stopwatch full = Stopwatch.StartNew();
        bool forced = false;
        while (running && Thread.CurrentThread == worker)
        {
            Stopwatch timer = Stopwatch.StartNew();
            try
            {
                Rectangle bounds = BoundsFor(monitorIndex);
                if (targetFps == 0 && !forced && idle.ElapsedMilliseconds >= 1200 &&
                    full.ElapsedMilliseconds < 250 && !PointerChanged(bounds))
                {
                    forced = refreshNow.WaitOne(80);
                    continue;
                }
                forced = false;
                full.Restart();
                long started = Stopwatch.GetTimestamp();
                Bitmap bitmap = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb);
                using (Graphics graphics = Graphics.FromImage(bitmap))
                {
                    graphics.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);
                }
                string hash = HashBitmap(bitmap);
                lock (gate)
                {
                    if (!running || Thread.CurrentThread != worker) { bitmap.Dispose(); break; }
                    if (hash != lastHash) { generation++; lastHash = hash; idle.Restart(); }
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
            int wait = (1000 / (targetFps == 0 ? 15 : targetFps)) - (int)timer.ElapsedMilliseconds;
            forced = refreshNow.WaitOne(Math.Max(0, wait));
        }
    }

    static string HashBitmap(Bitmap bitmap)
    {
        Rectangle rect = new Rectangle(0, 0, bitmap.Width, bitmap.Height);
        BitmapData data = bitmap.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
        try
        {
            int stride = Math.Abs(data.Stride);
            // Compare local strips. Bound scratch space even on 4K displays.
            int length = checked(stride * bitmap.Height);
            byte[] bytes = new byte[Math.Min(length, 65536)];
            ulong hash = 1469598103934665603UL;
            int step = 16;
            for (int offset = 0; offset < length; offset += bytes.Length)
            {
                int count = Math.Min(length - offset, bytes.Length);
                Marshal.Copy(IntPtr.Add(data.Scan0, offset), bytes, 0, count);
                for (int i = 0; i < count; i += step)
                {
                    for (int j = 0; j < 8 && i + j < count; j++) { hash ^= bytes[i + j]; hash *= 1099511628211UL; }
                }
            }
            Array.Clear(bytes, 0, bytes.Length);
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
'@
$displaySource = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'DesktopPilotDisplay.cs'))
# Share one compiler invocation without persisting code to a shared cache.
$overlaySource = @'
public static class DesktopPilotOverlay
{
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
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
                    try {
                        if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero)
                            SetThreadDpiAwarenessContext(new IntPtr(-3));
                    } catch (EntryPointNotFoundException) { }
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
        bool hasPoint, bool hasTarget, bool hasTo, int[] related)
    {
        Ensure();
        OverlayForm f = form;
        if (f == null || f.IsDisposed || !f.IsHandleCreated) return;
        try
        {
            f.Invoke(new Action(delegate()
            {
                f.Apply(kind, label, text, mode, action, x, y, toX, toY, step, tx, ty, tw, th, hasPoint, hasTarget, hasTo, related);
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
        private int[] comparisons;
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
            bool hp, bool ht, bool hto, int[] related)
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
            comparisons = related;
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
                if (comparisons != null)
                {
                    using (Pen edge = new Pen(cyan, 3f))
                    using (Pen outline = new Pen(ink, 6f))
                    for (int i=0; i+3<comparisons.Length && i<12; i+=4) {
                        Rectangle box=new Rectangle(comparisons[i],comparisons[i+1],comparisons[i+2],comparisons[i+3]);
                        g.DrawRectangle(outline,box);
                        g.DrawRectangle(edge,box);
                        if (hasPoint) DrawArrow(g,box.Left+box.Width/2,box.Top+box.Height/2,x,y,cyan,ink);
                        int badgeX = Clamp(box.Right-11, 0, Math.Max(0, W-22));
                        int badgeY = Clamp(box.Top>24 ? box.Top-23 : box.Bottom+1, 0, Math.Max(0, H-22));
                        using (SolidBrush fill = new SolidBrush(ink))
                        using (SolidBrush letters = new SolidBrush(cyan))
                        using (Font badge = new Font("Segoe UI", 10f, FontStyle.Bold))
                        using (StringFormat align = new StringFormat()) {
                            align.Alignment = align.LineAlignment = StringAlignment.Center;
                            g.FillEllipse(fill,badgeX,badgeY,22,22);
                            g.DrawString("ABC".Substring(i/4,1),badge,letters,new RectangleF(badgeX,badgeY,22,22),align);
                        }
                    }
                }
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
                if (kind == "guide" && action == "click")
                {
                    DrawArrow(g, toX, toY, x, y, yellow, ink);
                }
                else if (Math.Abs(toX - x) + Math.Abs(toY - y) > 20)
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
                // Keep guidance clear of the primary target and comparison boxes.
                if (kind == "guide" && hasTarget && tw > 0 && th > 0) {
                    Rectangle primary = new Rectangle(tx,ty,tw,th);
                    primary.Inflate(12,12);
                    Point[] choices = new Point[] {
                        new Point(cx,cy), new Point(cx,ty-chClamped-14),
                        new Point(tx+tw+14,ty), new Point(tx-cw-14,ty),
                        new Point(8,8), new Point(W-cw-8,8),
                        new Point(8,H-chClamped-8), new Point(W-cw-8,H-chClamped-8)
                    };
                    long best = long.MaxValue;
                    foreach (Point choice in choices) {
                        Rectangle card = new Rectangle(Clamp(choice.X,8,Math.Max(8,W-cw-8)),
                            Clamp(choice.Y,8,Math.Max(8,H-chClamped-8)),cw,chClamped);
                        Rectangle cut = Rectangle.Intersect(card,primary);
                        long cost = cut.IsEmpty ? 0 : 1000000000L + (long)cut.Width * cut.Height;
                        if (comparisons != null) {
                            for (int i=0; i+3<comparisons.Length && i<12; i+=4) {
                                Rectangle secondary = new Rectangle(comparisons[i],comparisons[i+1],comparisons[i+2],comparisons[i+3]);
                                secondary.Inflate(8,8);
                                Rectangle overlap = Rectangle.Intersect(card,secondary);
                                cost += (long)overlap.Width * overlap.Height;
                            }
                        }
                        if (cost < best) { best=cost; cx=card.X; cy=card.Y; }
                        if (cost==0) break;
                    }
                }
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
'@
Add-Type -TypeDefinition (@($nativeSource, $displaySource, $overlaySource) -join [Environment]::NewLine) -ReferencedAssemblies 'System.Drawing','System.Windows.Forms','System.Core'

[DesktopPilotNative]::SetProcessDPIAware() | Out-Null
[DesktopPilot.Display]::PhysicalPixels() | Out-Null

function Set-PilotPrivacy($config) {
    $apps = @()
    if ($config.PSObject.Properties.Name -contains 'apps') {
        foreach ($app in @($config.apps)) {
            $text = [string]$app
            if (-not [string]::IsNullOrWhiteSpace($text)) { $apps += $text }
        }
    }
    $script:sensitiveApps = $apps
    if ($config.PSObject.Properties.Name -contains 'redactPasswords') {
        $script:redactPasswords = [bool]$config.redactPasswords
    }
}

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
        $password = $true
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

# Keep the title local. Only an opaque, short-lived observation ID crosses IPC.
$script:browserView = $null
function Get-BrowserView($win) {
    # Reuse the opaque view field for document windows. Titles stay in this process.
    if ($win.process -notin @('chrome','msedge','excel','winword','powerpnt','code','wps','et','wpp','cursor','devenv')) { $script:browserView=$null; return $null }
    if (-not $script:browserView -or $script:browserView.hwnd -ne $win.hwnd -or
        $script:browserView.title -cne $win.title) {
        $script:browserView = @{ hwnd=$win.hwnd; title=$win.title; token=[guid]::NewGuid().ToString('N') }
    }
    return $script:browserView.token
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

function Find-VisibleUiRole {
    param($Root, $Type)
    $visible = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::IsOffscreenProperty, $false)
    $role = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $Type)
    $condition = [System.Windows.Automation.AndCondition]::new($role, $visible)
    # On hosted Windows apps the title bar itself reports the Window role.
    # Skip the OS caption and verified calculator content host only.
    # The descendant search still visits actual dialogs inside the host.
    if ($Type -eq [System.Windows.Automation.ControlType]::Window -and $Root.Current.ClassName -eq 'ApplicationFrameWindow') {
        $caption = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ClassNameProperty, 'ApplicationFrameTitleBarWindow')
        $condition = [System.Windows.Automation.AndCondition]::new($condition, [System.Windows.Automation.NotCondition]::new($caption))
        if ([DesktopPilotNative]::HostedCalculator($Root.Current.NativeWindowHandle)) {
            $core = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ClassNameProperty, 'Windows.UI.Core.CoreWindow')
            $condition = [System.Windows.Automation.AndCondition]::new($condition, [System.Windows.Automation.NotCondition]::new($core))
        }
    }
    return $Root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
}

# Browsers can open a dialog without changing HWND. Keep its identity local
# and report only its frame-relative rectangle to the planner.
function Get-UiScope {
    param($Screen, $Window, $Root, [switch]$DialogOnly)
    if ($null -eq $Window) { $Window = Get-ForegroundInfo }
    $scope = @{ window = $Window; root = $null; dialog = $null; document = $false }
    if (($Window.hwnd -eq 0) -or (Test-SensitiveWindow $Window.title $Window.process)) { return $scope }
    if ($null -eq $Root) { $Root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$Window.hwnd) }
    if ($null -eq $Root) { return $scope }
    $scope.root = $Root
    $pattern = $null
    if (($Window.className -eq '#32770') -or
        ($Root.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern, [ref]$pattern) -and $pattern.Current.IsModal)) {
        $modal = $Root
    } else {
        $modal = Find-VisibleUiRole $Root ([System.Windows.Automation.ControlType]::Window)
    }
    if ($null -ne $modal) {
        # An HTML dialog can own a second modal. Use the deepest enabled
        # window, and never fall back to the underlying page on ambiguity.
        for ($depth=0; $depth -lt 6; $depth++) {
            $inner = Find-VisibleUiRole $modal ([System.Windows.Automation.ControlType]::Window)
            if ($null -eq $inner) { break }
            $modal = $inner
        }
        if ($depth -eq 6 -or (-not $modal.Current.IsEnabled)) { throw 'UIA_DIALOG_UNAVAILABLE' }
        $box = Get-UiBounds $modal
        $id = $modal.GetRuntimeId() -join '.'
        if ((-not $id) -or ($null -eq $box) -or ($box.width -le 0) -or ($box.height -le 0)) { throw 'UIA_DIALOG_UNAVAILABLE' }
        $scope.root = $modal
        $scope.dialog = @{ id = $id; x = $box.x - $Screen.X; y = $box.y - $Screen.Y; width = $box.width; height = $box.height }
    } elseif (-not $DialogOnly) {
        $doc = Find-VisibleUiRole $Root ([System.Windows.Automation.ControlType]::Document)
        if ($null -ne $doc) { $scope.root = $doc; $scope.document = $true }
    }
    return $scope
}

# A point inside the rectangle is not sufficient: a retained background
# edit target or a transparent layer can belong to the underlying document.
function Test-DialogMember {
    param($Element, [string]$DialogId)
    if (-not $DialogId) { return $false }
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    for ($level = 0; ($null -ne $Element) -and ($level -lt 48); $level++) {
        if (($Element.GetRuntimeId() -join '.') -ceq $DialogId) { return $true }
        if ($Element.Current.ControlType -eq [System.Windows.Automation.ControlType]::Window) { break }
        $Element = $walker.GetParent($Element)
    }
    return $false
}

function Get-ControlCandidates {
    param($Screen, $Scope, [bool]$InspectState = $false)
    if ($null -eq $Scope) { $Scope = Get-UiScope $Screen }
    $window = $Scope.window
    $root = $Scope.root
    if ($null -eq $root) { return }
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    if ($Scope.document) {
        # Skip scrolled-off rows at the provider instead of spending the
        # bounded walk on them. Keep non-actionable containers in the view.
        $visible = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::IsOffscreenProperty, $false)
        $walker = [System.Windows.Automation.TreeWalker]::new($visible)
    }
    $queue = New-Object System.Collections.Queue
    $queue.Enqueue(@{ node = $root; clip = $Screen })
    $clock = [System.Diagnostics.Stopwatch]::StartNew()
    $visited = 0
    $found = 0
    while (($queue.Count -gt 0) -and ($visited -lt 120) -and ($clock.ElapsedMilliseconds -lt 250)) {
        $parent = $queue.Dequeue()
        $item = $walker.GetFirstChild($parent.node)
        while (($null -ne $item) -and ($visited -lt 120) -and ($clock.ElapsedMilliseconds -lt 250)) {
            $visited++
            $current = $item.Current
            if ((-not $current.IsOffscreen) -and $current.IsEnabled -and (-not $current.IsPassword)) {
                $clip = $parent.clip
                if ($Scope.document -or $Scope.dialog) {
                    # A partially visible row may still have its center outside
                    # the list. Retain ancestor scroll clips in desktop pixels.
                    $scroll = $null
                    if ($current.ControlType -eq [System.Windows.Automation.ControlType]::Document -or
                        $item.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern, [ref]$scroll)) {
                        $rect = Get-UiBounds $item
                        if ($null -ne $rect) {
                            $viewport = [System.Drawing.Rectangle]::new($rect.x, $rect.y, $rect.width, $rect.height)
                            $clip = [System.Drawing.Rectangle]::Intersect($clip, $viewport)
                        }
                    }
                }
                if ($clip.Width -gt 0 -and $clip.Height -gt 0) {
                    $queue.Enqueue(@{ node = $item; clip = $clip })
                }
                $role = $current.ControlType.ProgrammaticName
                if ($role -match '^ControlType\.(Button|Edit|CheckBox|RadioButton|ComboBox|TabItem|MenuItem|ListItem|Hyperlink|TreeItem)$') {
                    $box = Get-UiBounds $item
                    if (($null -ne $box) -and
                        $Screen.Contains([int]$box.x, [int]$box.y) -and
                        $Screen.Contains([int]($box.x + $box.width - 1), [int]($box.y + $box.height - 1))) {
                        $visibleBox = [System.Drawing.Rectangle]::Intersect($clip, [System.Drawing.Rectangle]::new($box.x,$box.y,$box.width,$box.height))
                        $info = Get-UiInfo $item
                        if (($visibleBox.Width -ge 6) -and ($visibleBox.Height -ge 6) -and ($null -ne $info) -and (-not $info.password) -and $info.runtimeId) {
                            if ($InspectState) {
                                try {
                                    $statePattern = $null
                                    if ($info.role -eq 'ControlType.CheckBox' -and $item.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern,[ref]$statePattern)) {
                                        $toggle = [string]$statePattern.Current.ToggleState
                                        if ($toggle -in @('On','Off')) { $info.checkedState = ($toggle -eq 'On') }
                                    }
                                    if ($info.role -eq 'ControlType.ComboBox' -and $item.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern,[ref]$statePattern)) {
                                        $expansion = [string]$statePattern.Current.ExpandCollapseState
                                        if ($expansion -in @('Expanded','Collapsed')) { $info.checkedState = ($expansion -eq 'Expanded') }
                                    }
                                    if ($info.role -in @('ControlType.ListItem','ControlType.TabItem','ControlType.RadioButton') -and $item.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern,[ref]$statePattern)) {
                                        $info.checkedState = [bool]$statePattern.Current.IsSelected
                                    }
                                } catch { }
                            }
                            # Names and identifiers stay at the Host for hit testing.
                            @{ ok = $true; window = $window; element = $info;
                               visibleBox = @{ x=$visibleBox.X; y=$visibleBox.Y; width=$visibleBox.Width; height=$visibleBox.Height } }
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
            if ($Request.PSObject.Properties.Name -notcontains $y -or
                [int]$Request.$x -lt 0 -or [int]$Request.$x -ge $Screen.Width -or
                [int]$Request.$y -lt 0 -or [int]$Request.$y -ge $Screen.Height) {
                throw 'DISPLAY_COORDINATE_OUT_OF_RANGE'
            }
            $Request.$x = [int]$Request.$x + $Screen.X
            $Request.$y = [int]$Request.$y + $Screen.Y
        }
    }
}

# Crop only the already redacted capture. Keep the monitor size in the reply
# for layout checks and return the cropped rectangle separately.
function Save-ReadRegion {
    param([string]$Path, [string]$Corner)
    if ($Corner -cnotin @('tl','tr','bl','br','ml','mr','tc','bc','cc','tq','bq')) { throw 'INVALID_REGION' }
    $source = [System.Drawing.Bitmap]::FromFile($Path)
    try {
        $w = [int][Math]::Floor($source.Width / 2)
        $h = [int][Math]::Floor($source.Height / 2)
        if ($Corner -in @('tq','bq')) {
            $w = $source.Width
            $h = [int][Math]::Floor($source.Height / 4)
        }
        if ($Corner -in @('tc','bc')) { $w = $source.Width }
        if ($Corner -in @('ml','mr')) { $h = $source.Height }
        $x = if ($Corner.EndsWith('r')) { $source.Width - $w } else { 0 }
        $y = if ($Corner.StartsWith('b')) { $source.Height - $h } else { 0 }
        if ($Corner -eq 'cc') {
            $x = [int][Math]::Floor(($source.Width - $w) / 2)
            $y = [int][Math]::Floor(($source.Height - $h) / 2)
        }
        $rect = [System.Drawing.Rectangle]::new($x,$y,$w,$h)
        $part = $source.Clone($rect, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    } finally { $source.Dispose() }
    try { $part.Save($Path, [System.Drawing.Imaging.ImageFormat]::Jpeg) }
    finally { $part.Dispose() }
    return @{ corner=$Corner; x=$x; y=$y; width=$w; height=$h }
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

# Resolve a decorative child before risk classification, and repeat exactly
# the same lookup at dispatch. Never act on a parent after a failed write.
function Resolve-UiClickTarget {
    param($Element, [int]$X, [int]$Y)
    if ($null -eq $Element) { return $null }
    try {
        $leaf = $Element.Current
        if ($leaf.ControlType.ProgrammaticName -notmatch '^ControlType\.(Text|Image)$') { return $Element }
        if ($leaf.IsPassword -or $leaf.IsOffscreen -or (-not $leaf.IsEnabled)) { return $Element }
        $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
        $node = $Element
        for ($level = 0; $level -lt 3; $level++) {
            $node = $walker.GetParent($node)
            if ($null -eq $node) { break }
            $parent = $node.Current
            if (($parent.ProcessId -ne $leaf.ProcessId) -or $parent.IsPassword -or
                $parent.IsOffscreen -or (-not $parent.IsEnabled)) { break }
            $role = $parent.ControlType.ProgrammaticName
            if ($role -match '^ControlType\.(Button|CheckBox|RadioButton|Hyperlink|MenuItem|TabItem)$') {
                $box = Get-UiBounds $node
                if (($null -eq $box) -or ($X -lt $box.x) -or ($Y -lt $box.y) -or
                    ($X -ge $box.x + $box.width) -or ($Y -ge $box.y + $box.height)) { break }
                # Never hide a risk-bearing leaf label behind a different parent.
                if ($leaf.Name -and ($leaf.Name -cne $parent.Name)) { break }
                return $node
            }
            if ($role -notmatch '^ControlType\.(Group|Pane|Custom)$') { break }
        }
    } catch { }
    return $Element
}

# One local, single-use reference binds a background write to the UIA
# observation that passed the host's safety checks (including after approval).
function Save-UiTarget {
    param($Info, [string]$Kind)
    $script:uiTarget = $null
    if (($null -eq $Info) -or (-not $Info.runtimeId) -or (-not $Info.processId)) { return }
    $ref = [Guid]::NewGuid().ToString('N')
    $script:uiTarget = @{ ref = $ref; info = $Info; kind = $Kind }
    return $ref
}

function Test-UiTarget {
    param($Element, [string]$TargetRef, [string]$Kind)
    $target = $script:uiTarget
    $script:uiTarget = $null
    if ((-not $TargetRef) -or ($null -eq $target) -or ($TargetRef -cne $target.ref) -or ($Kind -cne $target.kind)) { return $false }
    $now = Get-UiInfo $Element
    if (($null -eq $now) -or (-not $now.enabled) -or $now.offscreen -or $now.password) { return $false }
    foreach ($key in @('runtimeId','processId','role','automationId','name','password')) {
        if ($target.info[$key] -cne $now[$key]) { return $false }
    }
    foreach ($key in @('x','y','width','height')) {
        if ($target.info.bounds.$key -ne $now.bounds.$key) { return $false }
    }
    return $true
}

# Re-read the same pattern, never the focused element. Neither the previous
# value nor the text read back from the application is returned to the host.
function Confirm-UiChange {
    param($Element, $Pattern, [string]$Method, [string]$Expected)
    $crlf = "`r`n"
    $lf = "`n"
    # A form can first accept a value, then normalize or reject it from
    # an asynchronous handler. Require two successive matching samples.
    $previous = $null
    # Slow browser accessibility providers may publish the new value
    # after the initial UI tick. Only repeat reads on the bound element.
    foreach ($delay in @(0,60,120,200,60,300,450,120)) {
        if ($delay) { Start-Sleep -Milliseconds $delay }
        try {
            if ($Element.Current.IsPassword) { break }
            $verified = $null
            switch ($Method) {
                'value' {
                    $value = $Pattern.Current.Value
                    if (($null -ne $value) -and [string]::Equals($value.Replace($crlf, $lf), $Expected.Replace($crlf, $lf), [StringComparison]::Ordinal)) {
                        $verified = 'text-matched'
                    }
                }
                'toggle' {
                    $state = [string]$Pattern.Current.ToggleState
                    if ($state -ne $Expected) {
                        if ($state -eq 'On') { $verified = 'checked' }
                        if ($state -eq 'Off') { $verified = 'unchecked' }
                    }
                }
                'select' {
                    if ($Pattern.Current.IsSelected) { $verified = 'selected' }
                }
                'expand' {
                    if ([string]$Pattern.Current.ExpandCollapseState -eq $Expected) { $verified = $Expected.ToLowerInvariant() }
                }
            }
            if ($verified -and ($previous -ceq $verified)) {
                return @{ ok = $true; background = $true; method = $Method; verified = $verified; bounds = (Get-UiBounds $Element) }
            }
            $previous = $verified
        } catch { $previous = $null }
    }
    return @{ ok = $false; uncertain = $true; error = 'UIA_RESULT_UNVERIFIED' }
}

function Invoke-BackgroundClick {
    param([int]$X, [int]$Y, [string]$Button, [int]$Count, [string]$TargetRef, [string]$ExpectedToggle, [bool]$SelectOnly = $false)
    $script:lastBackgroundElement = $null
    if ($Button -ne 'left' -or $Count -ne 1) {
        return @{ ok = $false; error = 'background mode supports only single left clicks' }
    }
    # Give a browser time to retire a replaced element. Resolve the point
    # again, then consume the original single-use reference before dispatch.
    $element = Resolve-UiClickTarget (Get-UiElementAtPoint $X $Y) $X $Y
    $first = Get-UiInfo $element
    if ($first -and $first.role -match '^ControlType[.](Button|Hyperlink|MenuItem|ListItem)$') {
        Start-Sleep -Milliseconds 100
        $element = Resolve-UiClickTarget (Get-UiElementAtPoint $X $Y) $X $Y
        $second = Get-UiInfo $element
        if ((-not $second) -or ($first.runtimeId -cne $second.runtimeId) -or
            ($first.processId -ne $second.processId) -or (-not $first.enabled) -or
            $first.offscreen -or $first.password) {
            $script:uiTarget = $null
            return @{ ok = $false; error = 'UIA_TARGET_CHANGED' }
        }
    }
    if (-not (Test-UiTarget $element $TargetRef 'click')) {
        return @{ ok = $false; error = 'UIA_TARGET_CHANGED' }
    }
    # Prefer patterns with an observable state over a generic Invoke. Once
    # dispatched, a provider exception must never trigger another click.
    try {
        $pattern = $null
        $script:lastBackgroundElement = $element
        # Explorer selection must never fall through to Invoke or Toggle.
        if ($SelectOnly) {
            if ($element.Current.ControlType -ne [System.Windows.Automation.ControlType]::ListItem -or
                -not $element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
                return @{ ok=$false; error='UIA_TARGET_CHANGED' }
            }
            if (-not $pattern.Current.IsSelected) { $pattern.Select() }
            return Confirm-UiChange $element $pattern 'select' 'selected'
        }
        if ($ExpectedToggle -cin @('RadioOff','TabOff')) {
            $role = if ($ExpectedToggle -ceq 'TabOff') { [System.Windows.Automation.ControlType]::TabItem }
                    else { [System.Windows.Automation.ControlType]::RadioButton }
            if ($element.Current.ControlType -ne $role -or
                -not $element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
                return @{ ok=$false; error='UIA_TARGET_CHANGED' }
            }
            if (-not $pattern.Current.IsSelected) { $pattern.Select() }
            return Confirm-UiChange $element $pattern 'select' 'selected'
        }
        $hasToggle = $element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)
        if ($ExpectedToggle -and (-not $hasToggle -or $element.Current.ControlType -ne [System.Windows.Automation.ControlType]::CheckBox)) {
            return @{ ok=$false; error='UIA_TARGET_CHANGED' }
        }
        if ($hasToggle) {
            $before = [string]$pattern.Current.ToggleState
            if ($ExpectedToggle -and $before -cne $ExpectedToggle) { return @{ ok=$false; error='UIA_TARGET_CHANGED' } }
            $pattern.Toggle()
            return Confirm-UiChange $element $pattern 'toggle' $before
        }
        if ($element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
            $pattern.Select()
            return Confirm-UiChange $element $pattern 'select' 'selected'
        }
        if ($element.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) {
            $before = [string]$pattern.Current.ExpandCollapseState
            if ($before -eq 'Collapsed') {
                $pattern.Expand()
                return Confirm-UiChange $element $pattern 'expand' 'Expanded'
            }
            if ($before -eq 'Expanded') {
                $pattern.Collapse()
                return Confirm-UiChange $element $pattern 'expand' 'Collapsed'
            }
        }
        if ($element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
            $pattern.Invoke()
            return @{ ok = $true; background = $true; method = 'invoke'; bounds = (Get-UiBounds $element) }
        }
        # A UIA edit can be selected as the next background text target
        # without changing keyboard focus or clicking a parent.
        if ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern) -and
            ($element.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit)) {
            return @{ ok = $true; background = $true; method = 'text-target'; bounds = (Get-UiBounds $element) }
        }
        $hwnd = [DesktopPilotNative]::HwndAt($X, $Y)
        if (($hwnd -ne 0) -and ($hwnd -eq [long]$element.Current.NativeWindowHandle)) {
            $method = 'window_message'
            if ([DesktopPilotNative]::ClassOf($hwnd) -like '*BUTTON*') {
                [DesktopPilotNative]::ButtonClick($hwnd)
                $method = 'bm_click'
            } else {
                [DesktopPilotNative]::MessageLeftClick($hwnd, $X, $Y)
            }
            return @{ ok = $true; background = $true; method = $method; bounds = (Get-UiBounds $element) }
        }
    } catch {
        $script:lastBackgroundElement = $null
        return @{ ok = $false; uncertain = $true; error = 'UIA_DISPATCH_UNCERTAIN' }
    }
    $script:lastBackgroundElement = $null
    return @{ ok = $false; error = 'UIA_ACTION_UNSUPPORTED' }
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
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    $attempts = 0
    $dispatched = $false
    while (($null -ne $element) -and ($attempts -lt 16)) {
        try {
            $pattern = $null
            # Chromium omits some nested scrollers from ControlView. A
            # Document may advertise ScrollPattern yet have no vertical range.
            if ($element.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern, [ref]$pattern) -and
                $pattern.Current.VerticallyScrollable) {
                $before = $pattern.Current.VerticalScrollPercent
                if ((($DeltaY -gt 0) -and ($before -le 0)) -or (($DeltaY -lt 0) -and ($before -ge 100))) {
                    return @{ ok = $false; error = 'UIA_SCROLL_BOUNDARY' }
                }
                $amount = if ($DeltaY -gt 0) { [System.Windows.Automation.ScrollAmount]::SmallDecrement } else { [System.Windows.Automation.ScrollAmount]::SmallIncrement }
                $steps = [Math]::Min(10, [Math]::Abs($DeltaY))
                $view = $pattern.Current.VerticalViewSize
                $dispatched = $true
                if (($steps -gt 1) -and ($view -gt 0) -and ($view -lt 100)) {
                    # Chromium coalesces rapid SmallIncrement calls. Request a
                    # single relative movement with at least 20% page overlap.
                    $fraction = [Math]::Min(0.8, $steps * 0.16)
                    $change = 100 * $fraction * $view / (100 - $view)
                    if ($DeltaY -gt 0) { $change = -$change }
                    $target = [Math]::Max(0.0, [Math]::Min(100.0, ($before + $change)))
                    $pattern.SetScrollPercent([System.Windows.Automation.ScrollPattern]::NoScroll, $target)
                } else {
                    $pattern.Scroll([System.Windows.Automation.ScrollAmount]::NoAmount, $amount)
                }
                # Chrome publishes its accessibility update asynchronously.
                # Refresh the provider without dispatching a second action.
                foreach ($delay in @(25,60,120,240,400,500,600,750)) {
                    Start-Sleep -Milliseconds $delay
                    $updated = $element.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern)
                    $after = $updated.Current.VerticalScrollPercent
                    if (($after -ge 0) -and (($after - $before) * $DeltaY -lt 0)) {
                        return @{ ok = $true; background = $true; method = 'scroll'; verified = 'scrolled'; bounds = (Get-UiBounds $element) }
                    }
                }
                return @{ ok = $false; uncertain = $true; error = 'UIA_RESULT_UNVERIFIED' }
            }
        }
        catch {
            if ($dispatched) { return @{ ok = $false; uncertain = $true; error = 'UIA_DISPATCH_UNCERTAIN' } }
        }
        try {
            # Never bubble a scroll from a dialog to its underlying document.
            if ($element.Current.ControlType -eq [System.Windows.Automation.ControlType]::Window) { break }
            $element = $walker.GetParent($element)
        } catch { $element = $null }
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
    param([string]$Text, [string]$TargetRef)
    $element = Get-BackgroundTextTarget
    $script:lastBackgroundElement = $null
    if (-not (Test-UiTarget $element $TargetRef 'type')) {
        return @{ ok = $false; error = 'UIA_TARGET_CHANGED' }
    }
    try {
        $pattern = $null
        if (-not $element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern) -or
            $pattern.Current.IsReadOnly) {
            return @{ ok = $false; error = 'UIA_VALUE_UNAVAILABLE' }
        }
    } catch { return @{ ok = $false; error = 'UIA_VALUE_UNAVAILABLE' } }
    try {
        $pattern.SetValue($Text)
        return Confirm-UiChange $element $pattern 'value' $Text
    } catch {
        return @{ ok = $false; uncertain = $true; error = 'UIA_DISPATCH_UNCERTAIN' }
    }
}

# Resolve only fixed installed programs. Arguments and executable paths never
# come from the model. Do not send window names or other window lists upstream.
function Get-AppId($Window) {
    switch ($Window.process) {
        'notepad' { return 'notepad' }
        'explorer' { if ($Window.className -eq 'CabinetWClass') { return 'explorer' } }
        'chrome' { return 'chrome' }
        'msedge' { return 'edge' }
        # Office and VS Code require task-specific authorization in the engine.
        'excel' { return 'sheet' }
        'winword' { return 'document' }
        'wps' { return 'wps' }
        'et' { return 'wpsSheet' }
        'wpp' { return 'wpsSlides' }
        'powerpnt' { return 'slides' }
        'code' { return 'vscode' }
        'devenv' { return 'editor' }
        'cursor' { return 'editor' }
        'mspaint' { return 'paint' }
        'ApplicationFrameHost' { if ([DesktopPilotNative]::HostedCalculator($Window.hwnd)) { return 'calculator' } }
        'CalculatorApp' { return 'calculator' }
    }
    return ''
}
function Invoke-AppActivation($Request,$Screen) {
    $script:uiTarget = $null
    $script:lastBackgroundElement = $null
    $current = Get-ForegroundInfo
    if (-not $current.hwnd -or $current.hwnd -ne $Request.sourceHwnd -or
        (Test-SensitiveWindow $current.title $current.process) -or (Get-UiScope $Screen $current -DialogOnly).dialog) {
        return @{ ok=$false; error='APP_FOCUS' }
    }
    $sys = [Environment]::SystemDirectory
    $pf = [Environment]::GetFolderPath('ProgramFiles')
    $pf86 = [Environment]::GetFolderPath('ProgramFilesX86')
    $spec = switch -Exact -CaseSensitive ($Request.app) {
        'notepad' { @('notepad','Notepad',"$sys\notepad.exe") }
        'explorer' { @('explorer','CabinetWClass',"$env:SystemRoot\explorer.exe") }
        'chrome' { @('chrome','Chrome_WidgetWin_1',"$pf\Google\Chrome\Application\chrome.exe","$pf86\Google\Chrome\Application\chrome.exe") }
        'edge' { @('msedge','Chrome_WidgetWin_1',"$pf86\Microsoft\Edge\Application\msedge.exe","$pf\Microsoft\Edge\Application\msedge.exe") }
        'sheet' { @('EXCEL','XLMAIN',"$pf\Microsoft Office\root\Office16\EXCEL.EXE","$pf86\Microsoft Office\root\Office16\EXCEL.EXE") }
        'document' { @('WINWORD','OpusApp',"$pf\Microsoft Office\root\Office16\WINWORD.EXE","$pf86\Microsoft Office\root\Office16\WINWORD.EXE") }
        'slides' { @('POWERPNT','PPTFrameClass',"$pf\Microsoft Office\root\Office16\POWERPNT.EXE","$pf86\Microsoft Office\root\Office16\POWERPNT.EXE") }
        'vscode' { @('Code','Chrome_WidgetWin_1',"$pf\Microsoft VS Code\Code.exe","$pf86\Microsoft VS Code\Code.exe") }
        'paint' { @('mspaint','MSPaintApp',"$sys\mspaint.exe") }
        'calculator' { @('CalculatorApp','Windows.UI.Core.CoreWindow',"$sys\calc.exe") }
        default { return @{ ok=$false; error='APP_MISSING' } }
    }
    $started = $false
    $activated = 0
    $deadline = [DateTime]::UtcNow.AddSeconds(9)
    do {
        if ([DesktopPilotNative]::StopPressed()) { return @{ ok=$false; error='STOP_PRESSED' } }
        $windows = @([DesktopPilotNative]::AppWindows($spec[0],$spec[1]))
        $front = Get-ForegroundInfo
        $named = $null -ne $Request.exactTitle
        if ($named) {
            if ($Request.launch -or [string]::IsNullOrWhiteSpace($Request.exactTitle)) {
                return @{ ok=$false; error='APP_FOCUS' }
            }
            $windows = @($windows | Where-Object {
                $candidate = Get-WindowInfo $_
                [string]::Equals($candidate.title,$Request.exactTitle,[StringComparison]::Ordinal)
            })
            if ($windows.Count -ne 1) { return @{ ok=$false; error='APP_AMBIGUOUS' } }
            if ($activated -and $activated -ne $windows[0]) { return @{ ok=$false; error='APP_FOCUS' } }
        }
        $already = (Get-AppId $front) -ceq $Request.app
        if ($already -and ($windows -contains $front.hwnd -or $Request.app -in @('calculator','paint'))) {
            if ($named -and -not [string]::Equals($front.title,$Request.exactTitle,[StringComparison]::Ordinal)) { return @{ ok=$false; error='APP_FOCUS' } }
            if (Test-SensitiveWindow $front.title $front.process) { return @{ ok=$false; error='APP_FOCUS' } }
            if (-not [DesktopPilotNative]::OnScreen($front.hwnd,$Screen)) { return @{ ok=$false; error='APP_MONITOR' } }
            return @{ ok=$true; hwnd=$front.hwnd; app=$Request.app; method='foreground' }
        }
        if ($windows.Count -gt 1) { return @{ ok=$false; error='APP_AMBIGUOUS' } }
        if ($windows.Count -eq 1 -and -not $activated) {
            $target = Get-WindowInfo $windows[0]
            if ($named -and -not [string]::Equals($target.title,$Request.exactTitle,[StringComparison]::Ordinal)) { return @{ ok=$false; error='APP_FOCUS' } }
            if ((Get-AppId $target) -cne $Request.app -or (Test-SensitiveWindow $target.title $target.process)) {
                return @{ ok=$false; error='APP_FOCUS' }
            }
            if (-not $started -and $front.hwnd -ne $Request.sourceHwnd) { return @{ ok=$false; error='APP_FOCUS' } }
            if (-not [DesktopPilotNative]::IsIconic([IntPtr]::new([long]$target.hwnd)) -and
                -not [DesktopPilotNative]::OnScreen($target.hwnd,$Screen)) {
                return @{ ok=$false; error='APP_MONITOR' }
            }
            $activated = $target.hwnd
            [DesktopPilotNative]::Activate($activated)
            # Some hosted applications expose focus only through the UIA root.
            # Never type or send synthetic shortcuts to acquire foreground.
            if ((Get-ForegroundInfo).hwnd -eq $Request.sourceHwnd -and
                (Get-AppId (Get-WindowInfo $activated)) -ceq $Request.app -and
                -not [DesktopPilotNative]::StopPressed()) {
                try {
                    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new([long]$activated))
                    if ($root.Current.NativeWindowHandle -eq $activated -and $root.Current.IsEnabled) { $root.SetFocus() }
                } catch { }
            }
        } elseif (-not $started -and -not $activated) {
            if ($Request.launch -isnot [bool] -or -not $Request.launch) { return @{ ok=$false; error='APP_MISSING' } }
            $path = $spec | Select-Object -Skip 2 | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
            if (-not $path -and $Request.app -in @('sheet','document','slides','vscode')) {
                # Discover non-default machine installs, never launch a path provided by a model.
                $exeName = $spec[0] + '.exe'
                $installedKey = Get-Item -LiteralPath ("HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + $exeName) -ErrorAction SilentlyContinue
                if ($installedKey) {
                    $candidate = [string]$installedKey.GetValue('')
                    if ($candidate -match '^[A-Za-z]:\\' -and [IO.Path]::GetFileName($candidate) -ieq $exeName) {
                        $absolute = [IO.Path]::GetFullPath($candidate)
                        if (($absolute.StartsWith($pf+'\',[StringComparison]::OrdinalIgnoreCase) -or
                             $absolute.StartsWith($pf86+'\',[StringComparison]::OrdinalIgnoreCase)) -and
                            (Test-Path -LiteralPath $absolute -PathType Leaf)) { $path = $absolute }
                    }
                }
            }
            if (-not $path -and $Request.app -eq 'paint') {
                $installed = Get-AppxPackage -Name Microsoft.Paint -ErrorAction SilentlyContinue |
                    Where-Object { $_.PackageFamilyName -eq 'Microsoft.Paint_8wekyb3d8bbwe' } | Select-Object -First 1
                if ($installed.InstallLocation) {
                    $binary = Join-Path $installed.InstallLocation 'PaintApp\mspaint.exe'
                    if (Test-Path -LiteralPath $binary -PathType Leaf) { $path = $binary }
                }
            }
            if (-not $path) { return @{ ok=$false; error='APP_MISSING' } }
            if ($front.hwnd -ne $Request.sourceHwnd) { return @{ ok=$false; error='APP_FOCUS' } }
            $start = [Diagnostics.ProcessStartInfo]::new($path)
            $start.UseShellExecute = $false
            $start.WorkingDirectory = [IO.Path]::GetDirectoryName($path)
            $process = [Diagnostics.Process]::Start($start)
            $process.Dispose()
            $started = $true
        }
        Start-Sleep -Milliseconds 120
    } while ([DateTime]::UtcNow -lt $deadline)
    return @{ ok=$false; error='APP_FOCUS' }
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
        if ($cmd -in @('move','click','drag','scroll','type','key','app.activate','window.current','uia.info','uia.controls','overlay.show','frame')) {
            $screenBounds = [DesktopPilotWatcher]::BoundsFor([DesktopPilotWatcher]::Monitor)
            Convert-FrameCoordinates $req $screenBounds
        }
        switch ($cmd) {
            'ping' {
                $configured = $false
                if ($req.PSObject.Properties.Name -contains 'privacy') {
                    Set-PilotPrivacy $req.privacy
                    $configured = $true
                }
                $displays = [DesktopPilot.Display]::All()
                $bounds = $displays[0].Bounds
                $cursor = [System.Windows.Forms.Cursor]::Position
                $screens = @()
                foreach ($screen in $displays) {
                    $screens += @{
                        x = $screen.Bounds.X; y = $screen.Bounds.Y;
                        width = $screen.Bounds.Width; height = $screen.Bounds.Height;
                        primary = [bool]$screen.Primary; dpi = $screen.Dpi; displayKey = $screen.Key
                    }
                }
                Write-Reply @{
                    id = $id; ok = $true; version = 1; privacyApplied = $configured;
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
                $script:uiTarget = $null
                $fps = 8
                if ($req.PSObject.Properties.Name -contains 'fps') { $fps = [int]$req.fps }
                $monitor = 0
                if ($req.PSObject.Properties.Name -contains 'monitor') { $monitor = [int]$req.monitor }
                [DesktopPilotWatcher]::Start($fps, $monitor, [string]$req.displayKey)
                Write-Reply @{
                    id = $id; ok = $true; running = [DesktopPilotWatcher]::IsRunning;
                    generation = [DesktopPilotWatcher]::Generation;
                    width = [DesktopPilotWatcher]::Width; height = [DesktopPilotWatcher]::Height; fps = $fps;
                    monitor = [int][DesktopPilotWatcher]::Monitor; displayKey = [DesktopPilotWatcher]::Layout
                }
            }
            'watch.stop' {
                $script:lastBackgroundElement = $null
                $script:uiTarget = $null
                [DesktopPilotWatcher]::Stop()
                Write-Reply @{ id = $id; ok = $true; running = $false }
            }
            'frame' {
                if ($req.afterAction -or $req.force) {
                    if (-not [DesktopPilotWatcher]::WaitForNextCapture(2000)) {
                        throw 'No fresh capture after action'
                    }
                }
                $since = -1
                if ($req.PSObject.Properties.Name -contains 'since') { $since = [int]$req.since }
                $force = $false
                if ($req.PSObject.Properties.Name -contains 'force') { $force = [bool]$req.force }
                if (-not [DesktopPilotWatcher]::IsRunning) {
                    throw 'Watcher stopped; refusing to switch to the primary display'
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
                    $dialog = $null
                    if ($force) { $dialog = (Get-UiScope $screenBounds $privacy.window -DialogOnly).dialog }
                    $file = Join-Path $frameDir ('frame-' + [guid]::NewGuid().ToString('N') + '.jpg')
                    $checkedBounds = [DesktopPilotWatcher]::BoundsFor([DesktopPilotWatcher]::Monitor)
                    if (($checkedBounds.Width -ne $w) -or ($checkedBounds.Height -ne $h)) { throw 'DISPLAY_CHANGED' }
                    $savedGeneration = [DesktopPilotWatcher]::SaveLatest($file)
                    if ([DesktopPilotNative]::GetForegroundWindow().ToInt64() -ne $privacy.window.hwnd) {
                        Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue
                        throw 'FOREGROUND_CHANGED_DURING_CAPTURE'
                    }
                    $redacted = $false
                    if (($null -ne $privacy.regions) -and ($privacy.regions.Count -gt 0)) {
                        Protect-BitmapFile $file $privacy.regions $screenBounds
                        $redacted = $true
                    }
                    $region = $null
                    if ($req.PSObject.Properties.Name -contains 'readCorner') {
                        try { $region = Save-ReadRegion $file $req.readCorner }
                        catch { Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue; throw }
                    }
                    Write-Reply @{
                        id = $id; ok = $true; changed = $true; generation = $savedGeneration; region = $region;
                        path = $file; mime = 'image/jpeg'; width = $w; height = $h;
                        redacted = $redacted; browserView = (Get-BrowserView $privacy.window); app = (Get-AppId $privacy.window); foregroundHwnd = $privacy.window.hwnd; dialog = $dialog;
                        monitor = [DesktopPilotWatcher]::Monitor; displayKey = [DesktopPilotWatcher]::Layout;
                        cursor = @{ x = ($cursor.X - $screenBounds.X); y = ($cursor.Y - $screenBounds.Y) }
                    }
                }
                else {
                    Write-Reply @{
                        id = $id; ok = $true; changed = $false; generation = $gen;
                        monitor = [DesktopPilotWatcher]::Monitor; displayKey = [DesktopPilotWatcher]::Layout;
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
                    $result = Invoke-BackgroundClick ([int]$req.x) ([int]$req.y) $button $count ([string]$req.targetRef) ([string]$req.expectedToggle) ([bool]$req.selectOnly)
                    if ($result.ok) { [DesktopPilotWatcher]::ObserveClick([int]$req.x, [int]$req.y) }
                    Write-Reply (Merge-Reply @{ id = $id; mode = $mode } $result)
                }
                else {
                    Mark-AiInput
                    [DesktopPilotNative]::Click([int]$req.x, [int]$req.y, $button, $count)
                    [DesktopPilotWatcher]::ObserveClick([int]$req.x, [int]$req.y)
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
                    if ($result.ok -and $hasPoint) { [DesktopPilotWatcher]::ObserveClick($px, $py) }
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
                    $result = Type-Background ([string]$req.text) ([string]$req.targetRef)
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
                Set-PilotPrivacy $req
                Write-Reply @{ id = $id; ok = $true; apps = $script:sensitiveApps.Count; redactPasswords = [bool]$script:redactPasswords }
            }
            'privacy.status' {
                Write-Reply @{ id = $id; ok = $true; apps = $script:sensitiveApps.Count; redactPasswords = [bool]$script:redactPasswords }
            }
            'app.activate' {
                $result = Invoke-AppActivation $req $screenBounds
                $null = [DesktopPilotWatcher]::BoundsFor([DesktopPilotWatcher]::Monitor)
                $result.id = $id
                Write-Reply $result
            }
            'window.current' {
                $scope = Get-UiScope $screenBounds -DialogOnly
                Write-Reply @{ id = $id; ok = $true; hwnd = $scope.window.hwnd; dialog = $scope.dialog; browserView = (Get-BrowserView $scope.window) }
            }
            'uia.controls' {
                $scope = Get-UiScope $screenBounds
                $inspect = ($req.PSObject.Properties.Name -contains 'inspectState') -and ($req.inspectState -eq $true)
                $candidates = @(Get-ControlCandidates $screenBounds $scope $inspect)
                $current = Get-UiScope $screenBounds -DialogOnly
                Write-Reply @{ id = $id; ok = $true; hwnd = $current.window.hwnd; browserView = (Get-BrowserView $current.window); dialog = $current.dialog; controls = $candidates; origin = @{ x = $screenBounds.X; y = $screenBounds.Y } }
            }
            'uia.info' {
                $hasPoint = ($req.PSObject.Properties.Name -contains 'x') -and ($req.PSObject.Properties.Name -contains 'y')
                $px = if ($hasPoint) { [int]$req.x } else { $null }
                $py = if ($hasPoint) { [int]$req.y } else { $null }
                if ($hasPoint) {
                    $element = Get-UiElementAtPoint $px $py
                    if ($req.backgroundClick) { $element = Resolve-UiClickTarget $element $px $py }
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
                $inDialog = $false
                if ($req.dialogId) { $inDialog = Test-DialogMember $element $req.dialogId }
                $info = Get-UiInfo $element
                $onMonitor = $null
                if ((-not $hasPoint) -and ($null -ne $info.bounds)) {
                    $b = $info.bounds
                    $onMonitor = ($b.width -gt 0) -and ($b.height -gt 0) -and (-not $info.offscreen) -and
                        $screenBounds.Contains([int]($b.x + [Math]::Floor($b.width / 2)), [int]($b.y + [Math]::Floor($b.height / 2)))
                }
                $kind = if ($hasPoint) { 'click' } elseif ($req.backgroundText) { 'type' } else { 'other' }
                $targetRef = Save-UiTarget $info $kind
                Write-Reply @{
                    id = $id; ok = $true; point = if ($hasPoint) { @{ x = $px; y = $py } } else { $null };
                    element = $info; bounds = (Get-UiBounds $element); window = $window; targetRef = $targetRef; inDialog = $inDialog; onMonitor = $onMonitor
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
                [int[]]$related = @()
                if ($kind -eq 'guide' -and $req.PSObject.Properties.Name -contains 'related') {
                    foreach ($box in @($req.related | Select-Object -First 3)) {
                        if ($box.width -gt 0 -and $box.height -gt 0) {
                            $related += @(([int]$box.x-$virtual.X),([int]$box.y-$virtual.Y),[int]$box.width,[int]$box.height)
                        }
                    }
                }
                [DesktopPilotOverlay]::Show($kind, $label, $text, $mode, $action, $px, $py, $toX, $toY, $step, $tx, $ty, $tw, $th, [bool]$hasPoint, [bool]$hasTarget, [bool]$hasTo, $related)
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
