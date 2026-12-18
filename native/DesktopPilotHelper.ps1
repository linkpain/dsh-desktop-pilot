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

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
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

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint count, INPUT[] inputs, int size);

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

    public static bool StopPressed()
    {
        return (GetAsyncKeyState(VK_F9) & 0x8001) != 0;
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
'@

[DesktopPilotNative]::SetProcessDPIAware() | Out-Null

function Write-Reply {
    param($Value)
    $json = $Value | ConvertTo-Json -Compress -Depth 8
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
}

$frameDir = Join-Path ([System.IO.Path]::GetTempPath()) 'dsh-desktop-pilot'

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $id = $null
    try {
        $req = $line | ConvertFrom-Json
        $id = $req.id
        $cmd = [string]$req.cmd
        switch ($cmd) {
            'ping' {
                $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
                $cursor = [System.Windows.Forms.Cursor]::Position
                Write-Reply @{
                    id = $id; ok = $true; version = 1;
                    screen = @{ x = $bounds.X; y = $bounds.Y; width = $bounds.Width; height = $bounds.Height };
                    cursor = @{ x = $cursor.X; y = $cursor.Y }
                }
            }
            'poll' {
                Write-Reply @{ id = $id; ok = $true; pressed = [DesktopPilotNative]::StopPressed() }
            }
            'capture' {
                if (-not (Test-Path -LiteralPath $frameDir)) {
                    New-Item -ItemType Directory -Path $frameDir -Force | Out-Null
                }
                $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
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
                $cursor = [System.Windows.Forms.Cursor]::Position
                Write-Reply @{
                    id = $id; ok = $true; path = $file; mime = 'image/jpeg';
                    width = $bounds.Width; height = $bounds.Height;
                    cursor = @{ x = $cursor.X; y = $cursor.Y }
                }
            }
            'move' {
                [DesktopPilotNative]::MoveTo([int]$req.x, [int]$req.y)
                Write-Reply @{ id = $id; ok = $true }
            }
            'click' {
                $button = if ($req.PSObject.Properties.Name -contains 'button') { [string]$req.button } else { 'left' }
                $count = if ($req.PSObject.Properties.Name -contains 'count') { [int]$req.count } else { 1 }
                [DesktopPilotNative]::Click([int]$req.x, [int]$req.y, $button, $count)
                Write-Reply @{ id = $id; ok = $true }
            }
            'drag' {
                $duration = if ($req.PSObject.Properties.Name -contains 'duration') { [int]$req.duration } else { 350 }
                [DesktopPilotNative]::Drag([int]$req.x1, [int]$req.y1, [int]$req.x2, [int]$req.y2, $duration)
                Write-Reply @{ id = $id; ok = $true }
            }
            'scroll' {
                if (($req.PSObject.Properties.Name -contains 'x') -and ($req.PSObject.Properties.Name -contains 'y')) {
                    [DesktopPilotNative]::MoveTo([int]$req.x, [int]$req.y)
                    Start-Sleep -Milliseconds 50
                }
                [DesktopPilotNative]::Wheel([int]$req.deltaY)
                Write-Reply @{ id = $id; ok = $true }
            }
            'type' {
                [DesktopPilotNative]::SendText([string]$req.text)
                Write-Reply @{ id = $id; ok = $true }
            }
            'key' {
                [DesktopPilotNative]::PressCombo([string]$req.keys)
                Write-Reply @{ id = $id; ok = $true }
            }
            'exit' {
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
